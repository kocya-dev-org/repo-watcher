import { getRepoKey } from './repositories';

/** GitHub Actions の監視対象ワークフロー。 */
export type WatchTargetWorkflow = {
  owner: string;
  name: string;
  workflowId: number;
  workflowName: string;
  path: string;
};

export type WorkflowConclusion =
  | 'success'
  | 'failure'
  | 'neutral'
  | 'cancelled'
  | 'skipped'
  | 'timed_out'
  | 'action_required'
  | 'startup_failure'
  | 'stale'
  | null;

/** 監視対象ワークフローの最新実行結果。 */
export type WorkflowRunResult = {
  workflowId: number;
  workflowName: string;
  conclusion: WorkflowConclusion;
  status: string;
  htmlUrl: string;
  workflowHtmlUrl: string;
  owner: string;
  repo: string;
};

/** conclusion が失敗としてバッジに加算される状態か判定する。 */
export function isWorkflowFailure(conclusion: WorkflowConclusion): boolean {
  return (
    conclusion === 'failure' ||
    conclusion === 'timed_out' ||
    conclusion === 'startup_failure' ||
    conclusion === 'action_required'
  );
}

/**
 * 実行結果を popup に表示するときの i18n 翻訳キーと色を返す。
 *
 * 「失敗」と表示するのは、バッジに数える結果だけにする。
 * @param conclusion 実行結果。実行中や待機中は null
 * @returns 翻訳キーと配色名
 */
export function getWorkflowResultDisplay(conclusion: WorkflowConclusion): {
  labelKey: string;
  color: 'success' | 'danger' | 'fgMuted';
} {
  if (isWorkflowFailure(conclusion)) {
    return { labelKey: 'workflows.resultFailure', color: 'danger' };
  }

  switch (conclusion) {
    case 'success':
      return { labelKey: 'workflows.resultSuccess', color: 'success' };
    case null:
      return { labelKey: 'workflows.resultInProgress', color: 'fgMuted' };
    case 'cancelled':
      return { labelKey: 'workflows.resultCancelled', color: 'fgMuted' };
    case 'skipped':
      return { labelKey: 'workflows.resultSkipped', color: 'fgMuted' };
    default:
      return { labelKey: 'workflows.resultOther', color: 'fgMuted' };
  }
}

/**
 * ワークフローを比べるためのキーを返す。
 * @param owner 所有者名
 * @param repo リポジトリ名
 * @param workflowId ワークフロー ID
 * @returns 比較用のキー
 */
export function getWorkflowKey(owner: string, repo: string, workflowId: number): string {
  return `${getRepoKey(owner, repo)}/${workflowId}`;
}
