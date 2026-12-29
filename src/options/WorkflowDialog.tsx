import React, { useEffect, useState } from 'react';

import { fetchRepositoryWorkflows } from '../shared/githubWorkflows';
import { COLORS } from '../shared/colors';
import { getMessage } from '../shared/i18n';
import { loadDecryptedPat } from '../shared/patStorage';
import { getRepoKey, type WatchTargetRepo } from '../shared/repositories';
import { getWorkflowKey, type WatchTargetWorkflow } from '../shared/workflows';
import { primaryButtonStyle, secondaryButtonStyle } from './buttonStyles';
import { repositoryGroupHeaderButtonStyle, repositoryGroupHeaderStyle } from '../shared/repositoryGroupHeaderStyles';

type WorkflowDialogProps = {
  repos: WatchTargetRepo[];
  workflows: WatchTargetWorkflow[];
  onOk: (workflows: WatchTargetWorkflow[]) => void;
  onCancel: () => void;
};

const toKey = (workflow: WatchTargetWorkflow) => getWorkflowKey(workflow.owner, workflow.name, workflow.workflowId);

const WorkflowDialog: React.FC<WorkflowDialogProps> = ({ repos, workflows, onOk, onCancel }) => {
  const t = getMessage;
  const [available, setAvailable] = useState<WatchTargetWorkflow[]>([]);
  const [selected, setSelected] = useState<WatchTargetWorkflow[]>(workflows);
  const [collapsedRepos, setCollapsedRepos] = useState<Set<string>>(new Set());
  const [failedRepoKeys, setFailedRepoKeys] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const pat = await loadDecryptedPat();
        if (!pat) {
          if (active) setError(t('workflows.errorPat'));
          return;
        }
        const results = await Promise.allSettled(repos.map((repo) => fetchRepositoryWorkflows(repo, pat)));
        if (active) {
          const availableWorkflows = results.flatMap((result) => (result.status === 'fulfilled' ? result.value : []));
          const failedKeys = new Set(
            repos
              .filter((_, index) => results[index].status === 'rejected')
              .map((repo) => getRepoKey(repo.owner, repo.name)),
          );
          setAvailable(availableWorkflows);
          setFailedRepoKeys(failedKeys);
          const availableKeys = new Set(availableWorkflows.map(toKey));
          // 一覧を取得できなかったリポジトリの選択は、確かめられないのでそのまま残す
          setSelected((current) =>
            current.filter(
              (workflow) =>
                availableKeys.has(toKey(workflow)) || failedKeys.has(getRepoKey(workflow.owner, workflow.name)),
            ),
          );
        }
      } catch {
        if (active) setError(t('workflows.error'));
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [repos, t]);

  const toggle = (workflow: WatchTargetWorkflow) => {
    const key = toKey(workflow);
    setSelected((current) =>
      current.some((item) => toKey(item) === key)
        ? current.filter((item) => toKey(item) !== key)
        : [...current, workflow],
    );
  };

  const toggleRepository = (repositoryKey: string) => {
    setCollapsedRepos((current) => {
      const next = new Set(current);
      if (next.has(repositoryKey)) {
        next.delete(repositoryKey);
      } else {
        next.add(repositoryKey);
      }
      return next;
    });
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="workflow-dialog-title"
      style={{
        position: 'fixed',
        inset: 0,
        display: 'flex',
        alignItems: 'flex-start',
        justifyContent: 'center',
        paddingTop: 140,
        backgroundColor: 'rgba(0, 0, 0, 0.3)',
        zIndex: 1300,
      }}
    >
      <div
        style={{
          width: 'min(560px, calc(100% - 32px))',
          maxHeight: 680,
          overflowY: 'auto',
          padding: 16,
          backgroundColor: COLORS.bgDefault,
          borderRadius: 6,
          boxSizing: 'border-box',
          fontSize: 13,
        }}
      >
        <h2 id="workflow-dialog-title" style={{ fontSize: 16, margin: '0 0 12px' }}>
          {t('workflows.dialogTitle')}
        </h2>
        {loading ? (
          <p>{t('workflows.loading')}</p>
        ) : error ? (
          <p role="alert" style={{ color: COLORS.danger }}>
            {error}
          </p>
        ) : available.length === 0 && failedRepoKeys.size === 0 ? (
          <p>{t('workflows.empty')}</p>
        ) : (
          repos.map((repo) => {
            const repositoryKey = `${repo.owner}/${repo.name}`;
            const isExpanded = !collapsedRepos.has(repositoryKey);
            const workflowsId = `workflow-list-${encodeURIComponent(repositoryKey)}`;
            const repoWorkflows = available.filter(
              (workflow) => workflow.owner === repo.owner && workflow.name === repo.name,
            );
            if (failedRepoKeys.has(getRepoKey(repo.owner, repo.name))) {
              return (
                <section key={repositoryKey} style={{ margin: '8px 0' }}>
                  <div style={repositoryGroupHeaderStyle}>{repositoryKey}</div>
                  <p role="alert" style={{ color: COLORS.danger }}>
                    {t('workflows.error')}
                  </p>
                </section>
              );
            }
            if (repoWorkflows.length === 0) return null;
            return (
              <section key={repositoryKey} style={{ margin: '8px 0' }}>
                <button
                  type="button"
                  aria-expanded={isExpanded}
                  aria-controls={workflowsId}
                  onClick={() => toggleRepository(repositoryKey)}
                  style={repositoryGroupHeaderButtonStyle}
                >
                  <span>{repositoryKey}</span>
                  <span aria-hidden="true" style={{ fontSize: '10px', color: COLORS.fgMuted }}>
                    {isExpanded ? '▲' : '▼'}
                  </span>
                </button>
                <div id={workflowsId}>
                  {isExpanded &&
                    repoWorkflows.map((workflow) => {
                      const checked = selected.some(
                        (item) =>
                          item.owner === workflow.owner &&
                          item.name === workflow.name &&
                          item.workflowId === workflow.workflowId,
                      );
                      return (
                        <label key={workflow.workflowId} style={{ display: 'block', padding: '3px 8px' }}>
                          <input type="checkbox" checked={checked} onChange={() => toggle(workflow)} />{' '}
                          {workflow.workflowName}
                        </label>
                      );
                    })}
                </div>
              </section>
            );
          })
        )}
        <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
          <span style={{ flex: 1 }} />
          <button type="button" onClick={onCancel} style={secondaryButtonStyle}>
            {t('workflows.cancel')}
          </button>
          <button
            type="button"
            onClick={() => onOk(selected)}
            disabled={loading || Boolean(error)}
            style={primaryButtonStyle}
          >
            {t('workflows.ok')}
          </button>
        </div>
      </div>
    </div>
  );
};

export default WorkflowDialog;
