export type WatchTargetRepo = {
  owner: string;
  name: string;
  color?: string;
};

export const DEFAULT_REPO_COLOR = '#0969da';

/**
 * owner / name が有効な文字列である監視対象リポジトリかどうかを判定する。
 * @param repo 判定対象。storage 由来の不定値も受け付ける
 * @returns owner と name が非空文字列なら true
 */
export function isValidRepo(repo: unknown): repo is WatchTargetRepo {
  return (
    typeof repo === 'object' &&
    repo !== null &&
    typeof (repo as WatchTargetRepo).owner === 'string' &&
    (repo as WatchTargetRepo).owner.length > 0 &&
    typeof (repo as WatchTargetRepo).name === 'string' &&
    (repo as WatchTargetRepo).name.length > 0
  );
}

/**
 * リポジトリを比べるためのキーを返す。GitHub と同じく大文字と小文字を区別しない。
 * @param owner 所有者名
 * @param name リポジトリ名
 * @returns 比較用のキー
 */
export function getRepoKey(owner: string, name: string): string {
  return `${owner}/${name}`.toLowerCase();
}

/**
 * `owner/repo` 形式の入力を解析する。
 * @param text 入力された文字列
 * @returns 所有者名とリポジトリ名。形式に合わない場合は null
 */
export function parseRepoText(text: string): { owner: string; name: string } | null {
  const match = /^([A-Za-z0-9_-]+)\/([A-Za-z0-9._-]+)$/.exec(text.trim());
  return match ? { owner: match[1], name: match[2] } : null;
}
