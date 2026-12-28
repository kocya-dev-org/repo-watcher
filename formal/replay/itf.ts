import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * ITF(Quint が出力するトレースの形式)の値を JavaScript の値へ変換する。
 * @param value ITF の値
 * @returns 整数は number、集合は Set、対応表は Map にした値
 */
function decode(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(decode);
  }
  if (value === null || typeof value !== 'object') {
    return value;
  }

  const record = value as Record<string, unknown>;
  if ('#bigint' in record) {
    return Number(record['#bigint']);
  }
  if ('#set' in record) {
    return new Set((record['#set'] as unknown[]).map(decode));
  }
  if ('#map' in record) {
    return new Map((record['#map'] as [unknown, unknown][]).map(([key, item]) => [decode(key), decode(item)]));
  }
  return Object.fromEntries(Object.entries(record).map(([key, item]) => [key, decode(item)]));
}

export type Trace<State> = { name: string; states: State[] };

/**
 * `formal/run.mjs` が作ったトレースを読み込む。
 * @param model モデルの名前(`watch` または `pat`)
 * @returns ファイル名の順に並べたトレース
 */
export function loadTraces<State>(model: string): Trace<State>[] {
  const directory = join(import.meta.dirname, '..', '.traces', model);
  const files = readdirSync(directory).filter((file) => file.endsWith('.itf.json'));
  if (files.length === 0) {
    throw new Error(`トレースがありません: ${directory}`);
  }

  return files.sort().map((file) => {
    const { states } = JSON.parse(readFileSync(join(directory, file), 'utf8')) as { states: Record<string, unknown>[] };
    return {
      name: file.replace('.itf.json', ''),
      states: states.map(
        (state) =>
          Object.fromEntries(
            Object.entries(state)
              .filter(([key]) => key !== '#meta')
              // 変数名の前に付くモジュール名を除く
              .map(([key, value]) => [key.split('::').at(-1), decode(value)]),
          ) as State,
      ),
    };
  });
}
