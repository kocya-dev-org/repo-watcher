import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  clearEncryptedPat,
  loadDecryptedPat,
  rotateEncryptedPatForStartup,
  saveEncryptedPat,
} from '../../src/shared/patStorage';
import { GatedBrowser, type Context } from './gatedChrome';
import { loadTraces } from './itf';

/** pat_replay.qnt の状態のうち、突き合わせに使うもの。 */
type State = {
  act: { name: string; pat: number };
  stored: { enc: { pat: number; key: number }; cur: number; prev: number };
  clock: number;
  saving: { phase: string };
  reading: { phase: string };
  rotating: { phase: string };
  result: { value: number };
};

// 暗号は、同じ鍵でだけ復号できる記号に置き換える(CR-A01)。実際の暗号は test/patStorage.spec.ts が確かめる。
vi.mock('../../src/background/security', () => ({
  encryptPat: async (pat: string, key: string) => ({
    version: 1,
    ciphertext: pat,
    iv: '',
    salt: key,
    iterations: 1,
    encryptedAt: '',
  }),
  decryptPat: async (payload: { ciphertext: string; salt: string }, key: string) => {
    if (payload.salt !== key) {
      throw new Error('decrypt failed');
    }
    return payload.ciphertext;
  },
}));

const EPOCH = Date.UTC(2026, 0, 1);
const toKey = (iso: unknown) => (typeof iso === 'string' ? new Date(iso).getTime() - EPOCH : 0);

describe('pat.qnt のトレースを patStorage のコードで再生する', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: EPOCH });
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(loadTraces<State>('pat'))('$name', async ({ states }) => {
    const browser = new GatedBrowser();
    const context: Context = browser.createContext('extension');
    let result: string | null = null;

    for (let index = 1; index < states.length; index += 1) {
      const { act, ...state } = states[index];
      // 新しい鍵の元は、この遷移の前の clock の値になる
      vi.setSystemTime(EPOCH + states[index - 1].clock);
      const history = states
        .slice(1, index + 1)
        .map((item) => item.act.name)
        .join(' → ');

      switch (act.name) {
        case 'saveRead':
          await browser.run(context, 'save', () => void saveEncryptedPat(`pat${act.pat}`));
          await browser.release(context, 'save', 'local.get');
          break;
        case 'saveKey':
        case 'saveWrite':
          await browser.release(context, 'save', 'local.set');
          break;
        case 'clear':
          await browser.run(context, 'clear', () => void clearEncryptedPat());
          await browser.release(context, 'clear', 'local.set');
          break;
        case 'readRead':
          await browser.run(context, 'read', () => void loadDecryptedPat().then((pat) => (result = pat)));
          await browser.release(context, 'read', 'local.get');
          break;
        case 'readWrite':
          await browser.release(context, 'read', 'local.set');
          break;
        case 'rotateStart':
          // 復号できない場合の例外は、呼び出し元が記録するだけである(CR-T10)
          await browser.run(context, 'rotate', () => void rotateEncryptedPatForStartup().catch(() => {}));
          break;
        case 'rotateRead':
          await browser.release(context, 'rotate', 'local.get');
          break;
        case 'rotateWrite':
          await browser.release(context, 'rotate', 'local.set');
          break;
        default:
          throw new Error(`再生できない遷移: ${act.name}`);
      }

      const { encryptedPat, patCurrentStartupAt, patPreviousStartupAt } = browser.store.local as {
        encryptedPat?: { ciphertext: string; salt: string } | null;
        patCurrentStartupAt?: string;
        patPreviousStartupAt?: string;
      };
      expect(
        {
          enc: { pat: Number(encryptedPat?.ciphertext.slice(3) ?? 0), key: toKey(encryptedPat?.salt) },
          cur: toKey(patCurrentStartupAt),
          prev: toKey(patPreviousStartupAt),
          result,
        },
        history,
      ).toEqual({ ...state.stored, result: state.result.value === 0 ? null : `pat${state.result.value}` });
      // 終わった動作に、余分な操作が残っていないこと
      expect(context.pending.map((op) => op.flow).sort(), history).toEqual(
        [
          state.reading.phase !== 'idle' && 'read',
          state.rotating.phase !== 'idle' && 'rotate',
          state.saving.phase !== 'idle' && 'save',
        ].filter(Boolean),
      );
    }
  });
});
