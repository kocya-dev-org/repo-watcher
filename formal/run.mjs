/**
 * 形式検証を実行する。
 *
 * - `node formal/run.mjs model`: モデルの型検査、再現手順の確認、TLC による全状態の検査(Java が必要)
 * - `node formal/run.mjs replay`: モデルからトレースを作り、実際のコードで再生する
 *
 * 環境変数 `FORMAL_SEED` と `FORMAL_TRACES` で、無作為に作るトレースの種と本数を変えられる。
 */
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join, resolve as resolvePath } from 'node:path';

const formalDirectory = import.meta.dirname;
const require = createRequire(import.meta.url);
const quint = join(dirname(require.resolve('@informalsystems/quint/package.json')), 'dist/src/cli.js');
const vitest = join(dirname(require.resolve('vitest/package.json')), 'vitest.mjs');

const seed = process.env.FORMAL_SEED ?? '1';
const traceCount = process.env.FORMAL_TRACES ?? '100';

/** 検査器。Quint の版を上げるときは、`quint verify --help` にある既定の版に合わせる。 */
const APALACHE_VERSION = '0.62.4';
const APALACHE_SHA256 = '8ac8488422c30d552735bae11b92a2d014d8e02e8608702acc08f9a2d8a9abb2';

/** 検査器の置き場所。Quint は `formal/` で動かすため、相対パスが同じ場所を指すよう絶対パスにして渡す。 */
const quintHome = resolvePath(process.env.QUINT_HOME ?? join(homedir(), '.quint'));

/** TLC で、到達できる全状態を調べる組み合わせ。 */
const EXHAUSTIVE_CHECKS = [
  { main: 'watch_mc', step: 'stepNotifications', invariant: 'safety' },
  { main: 'watch_mc', step: 'stepBadge', invariant: 'safety' },
  { main: 'pat_mc', step: 'step', invariant: 'crI01' },
  { main: 'pat_mc', step: 'stepSequential', invariant: 'sequentialSafety' },
];

/** 無作為なトレースの作り方。 */
const REPLAYS = [
  { model: 'watch', invariant: 'safety', steps: 60 },
  { model: 'pat', invariant: 'crI01', steps: 30 },
];

/**
 * Node.js のスクリプトを実行し、失敗したら出力を付けて例外にする。
 * @param {string} script 実行するスクリプト
 * @param {string[]} args 引数
 * @param {{ inherit?: boolean }} [options] `inherit` が真なら、出力をそのまま表示する
 * @returns {Promise<string>} 出力
 */
function run(script, args, { inherit = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...args], {
      cwd: formalDirectory,
      env: { ...process.env, QUINT_HOME: quintHome },
      stdio: inherit ? 'inherit' : ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout?.on('data', (chunk) => (output += chunk));
    child.stderr?.on('data', (chunk) => (output += chunk));
    child.on('error', reject);
    child.on('close', (code) =>
      code === 0 ? resolve(output) : reject(new Error(`失敗: ${args.join(' ')}\n${output.slice(-6000)}`)),
    );
  });
}

/**
 * 検査器を Quint が探す場所へ入れる。
 *
 * Quint にも取得の処理はあるが、脆弱性のある tar 7 を前提にしている。package.json の overrides で tar 8 に
 * 替えており、その処理は動かないため、ここでハッシュを確かめてから OS の tar で展開する。
 */
async function installApalache() {
  const target = join(quintHome, `apalache-dist-${APALACHE_VERSION}`);
  if (existsSync(join(target, 'apalache'))) {
    return;
  }

  const url = `https://github.com/apalache-mc/apalache/releases/download/v${APALACHE_VERSION}/apalache.tgz`;
  console.log(`検査器を取得する: ${url}`);
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`検査器を取得できない: HTTP ${response.status}`);
  }
  const archive = Buffer.from(await response.arrayBuffer());
  const sha256 = createHash('sha256').update(archive).digest('hex');
  if (sha256 !== APALACHE_SHA256) {
    throw new Error(`検査器のハッシュが違う: ${sha256}`);
  }

  const work = `${target}.installing-${process.pid}`;
  mkdirSync(work, { recursive: true });
  try {
    writeFileSync(join(work, 'apalache.tgz'), archive);
    execFileSync('tar', ['-xzf', 'apalache.tgz'], { cwd: work });
    rmSync(join(work, 'apalache.tgz'));
    rmSync(target, { recursive: true, force: true });
    renameSync(work, target);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

async function checkExhaustively({ main, step, invariant }, port) {
  const startedAt = Date.now();
  const output = await run(quint, [
    'verify',
    '--backend=tlc',
    `--apalache-version=${APALACHE_VERSION}`,
    `--server-endpoint=localhost:${port}`,
    `--main=${main}`,
    `--step=${step}`,
    `--invariant=${invariant}`,
    `${main}.qnt`,
  ]);
  const states = /(\d+) distinct states found, 0 states left/.exec(output)?.[1];
  if (!states) {
    throw new Error(`全状態を調べ終えていない: ${main} ${step}\n${output.slice(-6000)}`);
  }
  console.log(`ok ${main} ${step} ${invariant}: ${states} 状態、${Math.round((Date.now() - startedAt) / 1000)} 秒`);
}

async function checkModels() {
  await installApalache();
  for (const model of ['watch', 'pat']) {
    await run(quint, ['typecheck', `${model}_mc.qnt`]);
    await run(quint, ['test', '--backend=typescript', `${model}_replay.qnt`], { inherit: true });
  }

  // 検査器は起動時に出力先を作る。同時に作ろうとすると片方が失敗するので、先に作っておく
  mkdirSync(join(formalDirectory, '_apalache-out', 'server'), { recursive: true });

  // 2 件ずつ並行に調べる。変換に使うサーバーが重ならないよう、ポートを分ける
  const queue = [...EXHAUSTIVE_CHECKS];
  const worker = async (port) => {
    for (let check = queue.shift(); check; check = queue.shift()) {
      await checkExhaustively(check, port);
    }
  };
  await Promise.all([worker(8822), worker(8823)]);
}

async function replayTraces() {
  for (const { model, invariant, steps } of REPLAYS) {
    const directory = join(formalDirectory, '.traces', model);
    rmSync(directory, { recursive: true, force: true });
    mkdirSync(directory, { recursive: true });

    const source = `${model}_replay.qnt`;
    await run(quint, ['test', '--backend=typescript', `--out-itf=${directory}/{test}.itf.json`, source]);
    await run(quint, [
      'run',
      '--backend=typescript',
      '--init=initR',
      '--step=stepR',
      `--invariant=${invariant}`,
      `--seed=${seed}`,
      `--max-samples=${traceCount}`,
      `--n-traces=${traceCount}`,
      `--max-steps=${steps}`,
      `--out-itf=${directory}/random_{seq}.itf.json`,
      source,
    ]);
  }
  await run(vitest, ['run', '--config', 'vitest.config.mts'], { inherit: true });
}

const commands = { model: checkModels, replay: replayTraces };
const command = commands[process.argv[2]];
if (!command) {
  console.error('使い方: node formal/run.mjs <model|replay>');
  process.exit(2);
}

try {
  await command();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
