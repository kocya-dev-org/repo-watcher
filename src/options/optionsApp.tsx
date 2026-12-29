import React, { useCallback, useEffect, useState } from 'react';
import InfoOutlined from '@mui/icons-material/InfoOutlined';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import CardHeader from '@mui/material/CardHeader';
import Tooltip from '@mui/material/Tooltip';

import { COLORS } from '../shared/colors';
import { getMessage } from '../shared/i18n';
import { clearEncryptedPat, hasReadablePat, saveEncryptedPat } from '../shared/patStorage';
import { setStorage } from '../shared/chromeStorage';
import { withStoreLock } from '../shared/notificationStore';
import { getRepoKey } from '../shared/repositories';
import { MIN_INTERVAL_MINUTES } from '../shared/settings';
import { loadSyncSettings, SYNC_SETTINGS_DEFAULTS, type SyncSettings } from '../shared/syncSettings';
import RepositoryDialog from './RepositoryDialog';
import WorkflowDialog from './WorkflowDialog';
import { primaryButtonStyle, secondaryButtonStyle } from './buttonStyles';

/** 設定画面で編集する設定。一時停止は popup だけが変更する。 */
type EditableSettings = Omit<SyncSettings, 'isWatchPaused'>;

type SettingsForm = EditableSettings & { pat: string };

/**
 * 保存できる値に整える。
 * @param settings 入力された設定
 * @returns 下限などを満たす設定
 */
function normalizeSettings(settings: EditableSettings): EditableSettings {
  return {
    ...settings,
    intervalMinutes: Math.max(MIN_INTERVAL_MINUTES, Number(settings.intervalMinutes) || MIN_INTERVAL_MINUTES),
    notifyAssignedIssuesOnly: settings.notifyIssues && settings.notifyAssignedIssuesOnly,
    expiredRetentionDays: Math.max(1, Number(settings.expiredRetentionDays) || 1),
  };
}

/**
 * 2 つの設定で値が異なる項目を返す。
 * @param base 比較元の設定
 * @param next 比較先の設定
 * @returns 値が異なる項目だけを持つ、比較先の設定
 */
function pickChangedSettings(base: EditableSettings, next: EditableSettings): Partial<EditableSettings> {
  return Object.fromEntries(
    Object.entries(next).filter(
      ([key, value]) => JSON.stringify(value) !== JSON.stringify(base[key as keyof EditableSettings]),
    ),
  );
}

/**
 * 保存を待つ間に編集されなかった項目について、保存した値を返す。
 * @param submitted 保存を押した時点のフォーム
 * @param current 現在のフォーム
 * @param saved 保存した設定
 * @returns 編集されなかった項目だけを持つ、保存した設定
 */
function pickUneditedSettings(
  submitted: SettingsForm,
  current: SettingsForm,
  saved: EditableSettings,
): Partial<EditableSettings> {
  return Object.fromEntries(
    Object.entries(saved).filter(([key]) => {
      const field = key as keyof EditableSettings;
      return current[field] === submitted[field];
    }),
  );
}

/**
 * sync storage から、設定画面で編集する設定を読み込む。
 * @returns 現在の設定
 */
async function loadEditableSettings(): Promise<EditableSettings> {
  const { isWatchPaused: _isWatchPaused, ...settings } = await loadSyncSettings();
  return settings;
}

/** 説明文の共通スタイル */
const descriptionStyle: React.CSSProperties = { margin: '4px 0', color: COLORS.fgNeutral };

/**
 * ISO8601 文字列を options 画面表示用の日時文字列へ整形する。
 * @param value local storage に保存された `lastCheckedAt`
 * @returns `YYYY/MM/DD HH:mm:ss` 形式、または null
 */
function formatLastCheckedAt(value: string | null): string | null {
  if (!value) {
    return null;
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return null;
  }

  const pad = (part: number) => String(part).padStart(2, '0');
  return (
    [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join('/') +
    ` ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  );
}

/**
 * オプションページのルートコンポーネント。
 *
 * - sync storage から通常設定を読み込みフォームへ反映
 * - PAT は local storage へ暗号化して保存
 * - 監視対象リポジトリ設定を sync storage から読み込む
 */
const OptionsApp: React.FC = () => {
  const t = getMessage;
  const [form, setForm] = useState<SettingsForm>({ ...SYNC_SETTINGS_DEFAULTS, pat: '' });
  /** 画面に読み込んだ時点の設定。読み込みが終わるまでは null で、保存できない。 */
  const [loadedSettings, setLoadedSettings] = useState<EditableSettings | null>(null);
  const [hasLoadError, setHasLoadError] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [hasSavedPat, setHasSavedPat] = useState(false);
  const [lastCheckedAt, setLastCheckedAt] = useState<string | null>(null);
  const [isRepositoryDialogOpen, setIsRepositoryDialogOpen] = useState(false);
  const [isWorkflowDialogOpen, setIsWorkflowDialogOpen] = useState(false);

  const loadPatStatus = () => hasReadablePat();

  /**
   * local storage から最終チェック日時を読み込む。
   * @returns 保存済み `lastCheckedAt`
   */
  const loadLastCheckedAt = () =>
    new Promise<string | null>((resolve) => {
      chrome.storage.local.get({ lastCheckedAt: null }, (items: { lastCheckedAt?: unknown }) => {
        resolve(typeof items.lastCheckedAt === 'string' ? items.lastCheckedAt : null);
      });
    });

  /** 設定をフォームへ読み込む。失敗したら、保存できないまま再試行を促す。 */
  const loadForm = useCallback(async () => {
    setHasLoadError(false);
    try {
      const settings = await loadEditableSettings();
      setLoadedSettings(settings);
      setForm((prev) => ({ ...settings, pat: prev.pat }));
    } catch (error) {
      console.error('設定の読み込みに失敗しました:', error);
      setHasLoadError(true);
    }
  }, []);

  useEffect(() => {
    let isActive = true;

    void loadPatStatus().then((status) => {
      if (isActive) {
        setHasSavedPat(status);
      }
    });

    void loadLastCheckedAt().then((value) => {
      if (isActive) {
        setLastCheckedAt(value);
      }
    });

    queueMicrotask(() => {
      if (isActive) {
        void loadForm();
      }
    });

    return () => {
      isActive = false;
    };
  }, [loadForm]);

  /**
   * フォーム状態を部分的に更新する。
   * @param patch 変更したいフィールドだけを含むパッチ
   */
  const handleChange = (patch: Partial<SettingsForm>) => {
    setForm((prev) => ({ ...prev, ...patch }));
  };

  /**
   * 設定フォームの送信ハンドラ。
   *
   * - 通常設定のうち、この画面で変えた項目だけを sync storage に保存
   * - 入力された PAT があれば暗号化して local storage に保存
   * - 保存完了メッセージを一時的に表示
   */
  const handleSubmit: React.FormEventHandler = (e) => {
    e.preventDefault();
    if (!loadedSettings) {
      return;
    }
    void (async () => {
      setIsSaving(true);
      setSaveMessage(null);
      setSaveError(null);
      try {
        const { pat, ...input } = form;
        const changes = pickChangedSettings(loadedSettings, normalizeSettings(input));
        const current = await loadEditableSettings();
        const next = { ...current, ...changes };
        // ほかの画面での変更と合わさっても、担当だけの設定が単独で残らないようにする
        next.notifyAssignedIssuesOnly &&= next.notifyIssues;
        // 監視から外したリポジトリのワークフローは、一緒に外す
        const repoKeys = new Set(next.repos.map((repo) => getRepoKey(repo.owner, repo.name)));
        next.workflows = next.workflows.filter(({ owner, name }) => repoKeys.has(getRepoKey(owner, name)));

        const writes = pickChangedSettings(current, next);
        if (Object.keys(writes).length > 0) {
          await setStorage('sync', writes);
        }
        // ほかの画面で変わった項目も含め、保存した結果を表示する
        setLoadedSettings(next);
        setForm((prev) => ({ ...prev, ...pickUneditedSettings(form, prev, next) }));

        if (pat.trim().length > 0) {
          await saveEncryptedPat(pat.trim());
        }

        setHasSavedPat(await loadPatStatus());
        setForm((prev) => (prev.pat === pat ? { ...prev, pat: '' } : prev));
        setSaveMessage(t('save.success'));
        setTimeout(() => setSaveMessage(null), 2000);
      } catch (error) {
        console.error('保存に失敗しました:', error);
        setSaveError(t('save.error'));
        setTimeout(() => setSaveError(null), 4000);
      } finally {
        setIsSaving(false);
      }
    })();
  };

  const handleClearPat = () => {
    void (async () => {
      if (!window.confirm(t('pat.deleteConfirm'))) {
        return;
      }

      setIsSaving(true);
      setSaveMessage(null);
      setSaveError(null);
      try {
        await withStoreLock(clearEncryptedPat);
        setHasSavedPat(await loadPatStatus());
        setForm((prev) => ({ ...prev, pat: '' }));
        setSaveMessage(t('pat.deleteSuccess'));
        setTimeout(() => setSaveMessage(null), 2000);
      } catch (error) {
        console.error('PAT の削除に失敗しました:', error);
        setSaveError(t('pat.deleteError'));
        setTimeout(() => setSaveError(null), 4000);
      } finally {
        setIsSaving(false);
      }
    })();
  };

  /**
   * 保存済みの最終チェック日時をクリアする。
   */
  const handleResetLastCheckedAt = () => {
    void (async () => {
      await setStorage('local', { lastCheckedAt: null });
      setLastCheckedAt(null);
    })();
  };

  return (
    <div
      style={{
        maxWidth: '640px',
        margin: '0 auto',
        padding: '16px',
        fontFamily: "system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
        fontSize: '13px',
      }}
    >
      <h1 style={{ fontSize: '18px', marginBottom: '12px' }}>{t('appTitle')}</h1>
      <form onSubmit={handleSubmit}>
        <Card sx={{ mb: 2 }}>
          <CardHeader
            titleTypographyProps={{ fontSize: '14px', fontWeight: 600 }}
            title={
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                {t('pat.heading')}
                <Tooltip
                  title={
                    <div>
                      <p style={{ margin: 0 }}>{t('pat.description1')}</p>
                      <p style={{ margin: 0 }}>{t('pat.description2')}</p>
                      <p style={{ margin: 0 }}>{t('pat.description3')}</p>
                    </div>
                  }
                >
                  <InfoOutlined fontSize="small" style={{ color: COLORS.fgNeutral, cursor: 'help' }} />
                </Tooltip>
              </span>
            }
          />
          <CardContent>
            <p style={{ margin: '4px 0', color: hasSavedPat ? COLORS.success : COLORS.fgMuted }}>
              {t('pat.status', hasSavedPat ? t('pat.statusConfigured') : t('pat.statusNotConfigured'))}
            </p>
            <input
              type="password"
              value={form.pat}
              onChange={(e) => handleChange({ pat: e.target.value })}
              style={{ width: '100%', padding: '6px', boxSizing: 'border-box' }}
              placeholder={hasSavedPat ? t('pat.placeholderChange') : t('pat.placeholderEnter')}
            />
            <div style={{ marginTop: '8px' }}>
              <button
                type="button"
                onClick={handleClearPat}
                disabled={isSaving || !hasSavedPat}
                style={{ ...secondaryButtonStyle, cursor: hasSavedPat ? 'pointer' : 'not-allowed' }}
              >
                {t('pat.clearButton')}
              </button>
            </div>
          </CardContent>
        </Card>

        <Card sx={{ mb: 2 }}>
          <CardHeader
            titleTypographyProps={{ fontSize: '14px', fontWeight: 600 }}
            title={t('notifySettings.heading')}
          />
          <CardContent>
            <label>
              <input
                type="checkbox"
                checked={form.notifyDraftPr}
                onChange={(e) => handleChange({ notifyDraftPr: e.target.checked })}
              />{' '}
              {t('notifySettings.draftLabel')}
            </label>
            <p style={descriptionStyle}>{t('notifySettings.draftDescription')}</p>
            <label>
              <input
                type="checkbox"
                checked={form.autoRemoveClosed}
                onChange={(e) => handleChange({ autoRemoveClosed: e.target.checked })}
              />{' '}
              {t('notifySettings.autoRemoveClosedLabel')}
            </label>
            <p style={descriptionStyle}>{t('notifySettings.autoRemoveClosedDescription')}</p>
            <label>
              <input
                type="checkbox"
                checked={form.notifyIssues}
                onChange={(e) =>
                  handleChange(
                    e.target.checked
                      ? { notifyIssues: true }
                      : { notifyIssues: false, notifyAssignedIssuesOnly: false },
                  )
                }
              />{' '}
              {t('notifySettings.notifyIssuesLabel')}
            </label>
            <p style={descriptionStyle}>{t('notifySettings.notifyIssuesDescription')}</p>
            <label style={{ marginLeft: '20px' }}>
              <input
                type="checkbox"
                checked={form.notifyAssignedIssuesOnly}
                disabled={!form.notifyIssues}
                onChange={(e) => handleChange({ notifyAssignedIssuesOnly: e.target.checked })}
              />{' '}
              {t('notifySettings.assignedIssuesOnlyLabel')}
            </label>
            <p style={{ ...descriptionStyle, marginLeft: '20px' }}>
              {t('notifySettings.assignedIssuesOnlyDescription')}
            </p>
            <label>
              <input
                type="checkbox"
                checked={form.autoRemoveExpired}
                onChange={(e) => handleChange({ autoRemoveExpired: e.target.checked })}
              />{' '}
              {t('notifySettings.autoRemoveExpiredLabel')}
            </label>
            <p style={descriptionStyle}>{t('notifySettings.autoRemoveExpiredDescription')}</p>
            <input
              type="number"
              min={1}
              aria-label={t('notifySettings.expiredRetentionDaysLabel')}
              value={form.expiredRetentionDays}
              disabled={!form.autoRemoveExpired}
              onChange={(e) => handleChange({ expiredRetentionDays: Number(e.target.value) || 1 })}
              style={{ width: '80px', padding: '4px' }}
            />{' '}
            {t('notifySettings.expiredRetentionDaysUnit')}
          </CardContent>
        </Card>

        <Card sx={{ mb: 2 }}>
          <CardHeader titleTypographyProps={{ fontSize: '14px', fontWeight: 600 }} title={t('repos.heading')} />
          <CardContent>
            <p style={descriptionStyle}>{t('repos.description')}</p>
            <button
              type="button"
              onClick={() => setIsRepositoryDialogOpen(true)}
              style={{ ...secondaryButtonStyle, cursor: 'pointer' }}
            >
              {t('repos.settingsButton')}
            </button>
            <button
              type="button"
              onClick={() => setIsWorkflowDialogOpen(true)}
              style={{ ...secondaryButtonStyle, cursor: 'pointer', marginLeft: '8px' }}
            >
              {t('workflows.settingsButton')}
            </button>
            <div
              aria-label={t('repos.listAriaLabel')}
              style={{ whiteSpace: 'pre-line', marginTop: '8px', minHeight: '20px' }}
            >
              {form.repos.map((repo) => `${repo.owner}/${repo.name}`).join('\n')}
            </div>
          </CardContent>
        </Card>

        <Card sx={{ mb: 2 }}>
          <CardHeader titleTypographyProps={{ fontSize: '14px', fontWeight: 600 }} title={t('interval.heading')} />
          <CardContent>
            <p style={descriptionStyle}>{t('interval.description')}</p>
            <input
              type="number"
              min={MIN_INTERVAL_MINUTES}
              aria-label={t('interval.heading')}
              value={form.intervalMinutes}
              onChange={(e) => handleChange({ intervalMinutes: Number(e.target.value) || 1 })}
              style={{ width: '80px', padding: '4px' }}
            />{' '}
            {t('interval.unit')}
          </CardContent>
        </Card>

        <Card sx={{ mb: 2 }}>
          <CardHeader titleTypographyProps={{ fontSize: '14px', fontWeight: 600 }} title={t('lastChecked.heading')} />
          <CardContent>
            <p style={descriptionStyle}>{t('lastChecked.description')}</p>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span aria-label="lastCheckedAt">{formatLastCheckedAt(lastCheckedAt) ?? t('lastChecked.unset')}</span>
              <button
                type="button"
                onClick={handleResetLastCheckedAt}
                disabled={isSaving}
                style={{
                  ...secondaryButtonStyle,
                  cursor: isSaving ? 'default' : 'pointer',
                }}
              >
                {t('lastChecked.reset')}
              </button>
            </div>
          </CardContent>
        </Card>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <button type="submit" disabled={isSaving || !loadedSettings} style={primaryButtonStyle}>
            {t('save.submit')}
          </button>
          {hasLoadError && (
            <>
              <span role="alert" style={{ color: COLORS.danger }}>
                {t('load.error')}
              </span>
              <button type="button" onClick={() => void loadForm()} style={secondaryButtonStyle}>
                {t('load.retry')}
              </button>
            </>
          )}
          {saveMessage && <span style={{ color: COLORS.success }}>{saveMessage}</span>}
          {saveError && <span style={{ color: COLORS.danger }}>{saveError}</span>}
        </div>
      </form>
      {isRepositoryDialogOpen && (
        <RepositoryDialog
          repos={form.repos}
          onOk={(repos) => {
            handleChange({ repos });
            setIsRepositoryDialogOpen(false);
          }}
          onCancel={() => setIsRepositoryDialogOpen(false)}
        />
      )}
      {isWorkflowDialogOpen && (
        <WorkflowDialog
          repos={form.repos}
          workflows={form.workflows}
          onOk={(workflows) => {
            handleChange({ workflows });
            setIsWorkflowDialogOpen(false);
          }}
          onCancel={() => setIsWorkflowDialogOpen(false)}
        />
      )}
    </div>
  );
};

export default OptionsApp;
