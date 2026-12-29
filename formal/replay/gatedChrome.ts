import { act } from 'react';

type Area = 'local' | 'sync';
type StorageItems = Record<string, unknown>;
type Callback = (items: StorageItems) => void;
type ChangeListener = (changes: Record<string, unknown>, area: Area) => void;
type Port = { name: string; onDisconnect: { addListener: (listener: () => void) => void }; disconnect: () => void };
type MessageListener = (message: unknown, sender: unknown, sendResponse: (response: unknown) => void) => boolean | void;

/** 実行を保留している Chrome API の呼び出し。 */
type PendingOp = { flow: string; label: string; run: (fail: boolean) => void };

/**
 * background または popup の実行環境 1 つ分。
 *
 * 保存領域の操作は `pending` に溜まり、`GatedBrowser.release` で 1 つずつ進む。
 */
export class Context {
  alive = true;
  pending: PendingOp[] = [];
  /** いま動いている処理の名前。処理の中から出た操作は、同じ名前を引き継ぐ。 */
  flow = '';
  changeListeners: ChangeListener[] = [];
  messageListeners: MessageListener[] = [];
  alarmListeners: ((alarm: { name: string }) => void)[] = [];
  connectListeners: ((port: Port) => void)[] = [];
  /** この環境(popup)がつないだ接続の名前。 */
  portName: string | null = null;
  /** この環境(background)が受けた接続。popup の側の環境ごとに、切断を受け取る処理を持つ。 */
  ports = new Map<Context, (() => void)[]>();

  constructor(readonly name: string) {}

  /** 保留中の操作を `処理名:操作名` の列で返す。 */
  labels(): string[] {
    return this.pending.map((op) => `${op.flow}:${op.label}`);
  }
}

/** ロックを取って変更する決まりの項目(ST-D08)。 */
const LOCKED_KEYS = [
  'notifications',
  'readNotificationIds',
  'badgeCount',
  'workflowRuns',
  'lastCheckedAt',
  'processedUpdates',
];

/**
 * 保存領域の操作を任意の順序で進められる Chrome の模擬。
 *
 * コードは大域の `chrome` を参照するため、`run` の間だけ対象の環境に切り替える。
 * 操作はすべて保留されるので、`run` が終わった時点でその環境に動ける処理は残らない。
 */
export class GatedBrowser {
  readonly store: Record<Area, StorageItems> = { local: {}, sync: {} };
  badgeText = '';
  private contexts: Context[] = [];
  private lastError: { message: string } | undefined;
  /** 保存状態のロックを持つ環境。 */
  private lockHolder: Context | null = null;
  /** ロックを取らずに、{@link LOCKED_KEYS} を書いた記録。 */
  readonly unlockedWrites: string[] = [];

  /** 操作を保留せず、すぐに実行する読み取り。モデルで扱わない、最新版の表示のためのもの。 */
  private static isUngated(query: unknown): boolean {
    return typeof query === 'object' && query !== null && Object.keys(query).every((key) => key.startsWith('latest'));
  }

  createContext(name: string): Context {
    const context = new Context(name);
    this.contexts.push(context);
    return context;
  }

  /** 環境を止める。保留中の操作は実行されず、以後の呼び出しも効果を持たない。 */
  kill(context: Context) {
    context.alive = false;
    context.pending = [];
    this.contexts = this.contexts.filter((item) => item !== context);
  }

  /**
   * 指定した環境でコードを動かし、保留されるところまで進める。
   * @param context 実行環境
   * @param flow 処理の名前
   * @param body 動かすコード
   */
  async run(context: Context, flow: string, body: () => unknown): Promise<void> {
    context.flow = flow;
    (globalThis as { chrome?: unknown }).chrome = this.chromeFor(context);
    Object.defineProperty(navigator, 'locks', { configurable: true, value: this.locksFor(context) });
    await act(async () => {
      await body();
      for (let turn = 0; turn < 3; turn += 1) {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    });
  }

  /**
   * 処理の先頭で保留されている操作を 1 つ実行する。
   * @param context 実行環境
   * @param flow 処理の名前
   * @param label 期待する操作名。違っていれば、モデルと実装の手順が食い違っている
   * @param fail 真なら、書き込みを失敗させる
   */
  async release(context: Context, flow: string, label: string, fail = false): Promise<void> {
    const op = context.pending.find((item) => item.flow === flow);
    if (op?.label !== label) {
      throw new Error(
        `${context.name} の ${flow} で ${label} を待っていたが、保留中は [${context.labels().join(', ')}]`,
      );
    }
    context.pending.splice(context.pending.indexOf(op), 1);
    await this.run(context, flow, () => op.run(fail));
  }

  /**
   * 処理が待っているロックを与え、ロックを放すところまで進める。
   *
   * ほかの環境はその間に保存状態を変えられないので、モデルの 1 つの遷移に当たる。
   * 同じ処理が重ねて待っていれば、すべて進める。
   * @param context 実行環境
   * @param flow 処理の名前
   * @param failWrite 真なら、書き込みを失敗させる
   */
  async runLocked(context: Context, flow: string, failWrite = false): Promise<void> {
    do {
      await this.release(context, flow, 'lock');
      while (this.lockHolder) {
        // 同じ処理が次のロックも待っていることがあるので、ロックの待ちは飛ばす
        const op = context.pending.find((item) => item.flow === flow && item.label !== 'lock');
        if (!op) {
          throw new Error(`${context.name} の ${flow} が、ロックを放さずに止まっている`);
        }
        context.pending.splice(context.pending.indexOf(op), 1);
        await this.run(context, flow, () => op.run(failWrite && op.label === 'local.set'));
      }
    } while (context.pending.some((item) => item.flow === flow && item.label === 'lock'));
  }

  /** 開いている popup の接続を、起動した background に届ける。つなぎ直しまでの時間は扱わない。 */
  async connectPort(background: Context, popup: Context): Promise<void> {
    if (popup.portName === null) {
      throw new Error('popup が background につないでいない');
    }
    const listeners: (() => void)[] = [];
    const port: Port = {
      name: popup.portName,
      onDisconnect: { addListener: (listener) => void listeners.push(listener) },
      disconnect: () => {},
    };
    background.ports.set(popup, listeners);
    await this.run(background, 'connect', () => background.connectListeners.forEach((listener) => listener(port)));
  }

  /** popup が閉じて接続が切れたことを、background に届ける。 */
  async disconnectPort(background: Context, popup: Context): Promise<void> {
    const listeners = background.ports.get(popup) ?? [];
    background.ports.delete(popup);
    await this.run(background, 'prune', () => listeners.forEach((listener) => listener()));
  }

  private locksFor(context: Context) {
    return {
      request: (_name: string, body: () => Promise<unknown>) =>
        new Promise((resolve, reject) => {
          if (!context.alive) {
            return;
          }
          const run = () => {
            if (this.lockHolder) {
              throw new Error(`ロックは ${this.lockHolder.name} が持っている`);
            }
            this.lockHolder = context;
            void body()
              .finally(() => (this.lockHolder = null))
              .then(resolve, reject);
          };
          context.pending.push({ flow: context.flow, label: 'lock', run });
        }),
    };
  }

  /** sync の値を、設定画面が保存したように書き換える。 */
  async writeSync(items: StorageItems): Promise<void> {
    Object.assign(this.store.sync, structuredClone(items));
    await this.emitChange(items, 'sync');
  }

  private async emitChange(items: StorageItems, area: Area) {
    const changes = Object.fromEntries(Object.entries(items).map(([key, newValue]) => [key, { newValue }]));
    for (const context of [...this.contexts]) {
      await this.run(context, 'settings', () => context.changeListeners.forEach((listener) => listener(changes, area)));
    }
  }

  private chromeFor(context: Context) {
    const enqueue = (label: string, run: PendingOp['run']) => {
      if (context.alive) {
        context.pending.push({ flow: context.flow, label, run });
      }
    };
    const areaFor = (area: Area) => ({
      get: (query: StorageItems, callback: Callback) => {
        const read = () => callback(structuredClone({ ...query, ...pick(this.store[area], Object.keys(query)) }));
        if (GatedBrowser.isUngated(query)) {
          read();
          return;
        }
        enqueue(`${area}.get`, read);
      },
      set: (items: StorageItems, callback?: () => void) => {
        const written = structuredClone(items);
        const lockedKeys = Object.keys(items).filter((key) => area === 'local' && LOCKED_KEYS.includes(key));
        if (lockedKeys.length > 0 && context.alive && this.lockHolder !== context) {
          this.unlockedWrites.push(`${context.name}: ${lockedKeys.join(', ')}`);
        }
        enqueue(`${area}.set`, (fail) => {
          if (fail) {
            this.lastError = { message: 'QUOTA_BYTES quota exceeded' };
          } else {
            Object.assign(this.store[area], written);
          }
          callback?.();
          this.lastError = undefined;
        });
      },
    });
    const listen = <T>(listeners: T[]) => ({
      addListener: (listener: T) => void listeners.push(listener),
      removeListener: (listener: T) => void listeners.splice(listeners.indexOf(listener), 1),
    });
    const lastError = () => this.lastError;

    return {
      storage: { local: areaFor('local'), sync: areaFor('sync'), onChanged: listen(context.changeListeners) },
      action: {
        setBadgeText: ({ text }: { text: string }) => {
          if (context.alive) {
            this.badgeText = text;
          }
        },
        setBadgeBackgroundColor: () => {},
      },
      alarms: { clear: () => {}, create: () => {}, onAlarm: listen(context.alarmListeners) },
      runtime: {
        get lastError() {
          return lastError();
        },
        getManifest: () => ({ version: '1.0.0' }),
        getURL: (path: string) => path,
        onInstalled: listen([]),
        onStartup: listen([]),
        onConnect: listen(context.connectListeners),
        connect: ({ name }: { name: string }) => {
          context.portName = name;
          return { name, onDisconnect: listen([]), disconnect: () => {} };
        },
        onMessage: listen(context.messageListeners),
        sendMessage: (message: unknown, callback: (response: unknown) => void) => {
          this.outbox.push({ message, callback });
        },
      },
      i18n: { getMessage: (key: string) => key, getUILanguage: () => 'ja' },
    };
  }

  /** popup が送り、まだ background に届けていないメッセージ。 */
  readonly outbox: { message: unknown; callback: (response: unknown) => void }[] = [];
}

/** 記録から、存在するキーだけを取り出す。 */
function pick(items: StorageItems, keys: string[]): StorageItems {
  return Object.fromEntries(keys.filter((key) => key in items).map((key) => [key, items[key]]));
}
