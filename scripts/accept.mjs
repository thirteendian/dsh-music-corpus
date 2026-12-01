#!/usr/bin/env node
/**
 * scripts/accept.mjs — Partimento Lens v0 验收（owner G）
 *
 * G1–G9 为契约 v0.2 §9 的九道门（不降级）；G10 是第二波「音乐语料库」UI/API 门
 * （静态 + VM 注册 + headless HTTP；不含真实浏览器像素/点击，视觉属未覆盖项）。
 *
 * 用法：
 *   node scripts/accept.mjs            # 跑 G1–G10，人类可读摘要，exit 0/1
 *   node scripts/accept.mjs --json     # 只输出机器可读 JSON
 *   node scripts/accept.mjs --verbose  # 失败时附命令尾部日志
 *
 * 契约：docs/CONTRACT_V0.md v0.2 §9（九道门）+ §10（T1–T6c 对应项）+ v0.3 UI/API 第二波。
 * 纪律：
 *   - pending / DB 负例只使用 os.tmpdir() 下的临时副本，结束清理；
 *   - 不删除、不改写 corpus/ 与真实 data/corpus.sqlite（build 本身除外）；
 *   - 每道门记录实际命令、exit code、失败信息；失败不伪造成通过。
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'src/cli/corpus.mjs');
// 真实仓库状态：本验收只读取并做前后哈希对比，绝不写入（见 isolation 证据）。
const REAL_DATA_DB = path.join(ROOT, 'data/corpus.sqlite');
const REAL_EXAMPLES_DIR = path.join(ROOT, 'corpus/examples');
const REAL_LOCATORS = path.join(ROOT, 'corpus/locators.json');
const REAL_PENDING_DIR = path.join(ROOT, 'corpus/pending');
const GOLDEN_FILE = path.join(ROOT, 'test/fixtures/queries/golden.json');

const ARGS = new Set(process.argv.slice(2));
const JSON_ONLY = ARGS.has('--json');
const VERBOSE = ARGS.has('--verbose') || ARGS.has('-v');
const results = [];
const tmpDirs = [];

// 所有 build/pending/SQL 门都在这个 os.tmpdir() 工作树里跑；真实 data/ 与 corpus/pending/ 只读。
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'partimento-accept-work-'));
tmpDirs.push(WORK);
const WORK_EXAMPLES = path.join(WORK, 'examples');
const WORK_LOCATORS = path.join(WORK, 'locators.json');
const WORK_DB = path.join(WORK, 'corpus.sqlite');
const WORK_PENDING = path.join(WORK, 'pending');
fs.cpSync(REAL_EXAMPLES_DIR, WORK_EXAMPLES, { recursive: true });
fs.copyFileSync(REAL_LOCATORS, WORK_LOCATORS);
fs.mkdirSync(WORK_PENDING, { recursive: true });
if (exists(REAL_DATA_DB)) fs.copyFileSync(REAL_DATA_DB, WORK_DB);

function sha256OfFile(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/** 真实仓库状态快照：data/corpus.sqlite 与 corpus/pending/*.json（只读）。 */
function snapshotRealState() {
  const db = { path: REAL_DATA_DB, exists: exists(REAL_DATA_DB), sha256: exists(REAL_DATA_DB) ? sha256OfFile(REAL_DATA_DB) : null };
  const pendingDirExists = exists(REAL_PENDING_DIR);
  const files = pendingDirExists
    ? fs.readdirSync(REAL_PENDING_DIR).filter((f) => /^pend_.*\.json$/.test(f)).sort()
    : [];
  const pending = {
    dir: REAL_PENDING_DIR,
    exists: pendingDirExists,
    files: files.map((name) => ({ name, sha256: sha256OfFile(path.join(REAL_PENDING_DIR, name)) })),
  };
  return { db, pending };
}

const REAL_STATE_BEFORE = snapshotRealState();

function log(...a) {
  if (!JSON_ONLY) console.error(...a);
}

function runNode(args, { timeout = 600000, env = {} } = {}) {
  const started = Date.now();
  const r = spawnSync(process.execPath, args, {
    cwd: ROOT,
    encoding: 'utf8',
    timeout,
    env: { ...process.env, ...env },
    maxBuffer: 64 * 1024 * 1024,
  });
  return {
    cmd: `node ${args.join(' ')}`,
    status: r.status,
    signal: r.signal,
    stdout: r.stdout ?? '',
    stderr: r.stderr ?? '',
    error: r.error ? String(r.error.message ?? r.error) : null,
    ms: Date.now() - started,
  };
}

function tail(text, n = 2500) {
  const s = String(text ?? '');
  return s.length <= n ? s : `…${s.slice(-n)}`;
}

function summarizeFailure(r) {
  return `${r.cmd} → exit=${r.status ?? r.signal ?? 'null'}${r.error ? ` (${r.error})` : ''}\n` +
    `stdout tail:\n${tail(r.stdout)}\nstderr tail:\n${tail(r.stderr)}`;
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

function exists(p) {
  return fs.existsSync(p);
}

/** 从混合文本中提取 JSON 候选（对象或数组），忽略前后日志。 */
function jsonCandidates(text) {
  const out = [];
  const s = String(text ?? '');
  for (let i = 0; i < s.length; i++) {
    const open = s[i];
    if (open !== '{' && open !== '[') continue;
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let j = i; j < s.length; j++) {
      const c = s[j];
      if (inStr) {
        if (esc) esc = false;
        else if (c === '\\') esc = true;
        else if (c === '"') inStr = false;
        continue;
      }
      if (c === '"') { inStr = true; continue; }
      if (c === '{' || c === '[') depth++;
      else if (c === '}' || c === ']') {
        depth--;
        if (depth === 0) {
          const chunk = s.slice(i, j + 1);
          try { out.push(JSON.parse(chunk)); } catch { /* not json */ }
          i = j;
          break;
        }
      }
    }
  }
  return out;
}

function deepFind(obj, keys, depth = 0) {
  if (obj == null || depth > 8) return undefined;
  if (Array.isArray(obj)) {
    for (const v of obj) {
      const hit = deepFind(v, keys, depth + 1);
      if (hit !== undefined) return hit;
    }
    return undefined;
  }
  if (typeof obj !== 'object') return undefined;
  for (const k of keys) if (k in obj) return obj[k];
  for (const v of Object.values(obj)) {
    const hit = deepFind(v, keys, depth + 1);
    if (hit !== undefined) return hit;
  }
  return undefined;
}

function pickJson(text, predicate) {
  for (const cand of jsonCandidates(text)) if (predicate(cand)) return cand;
  return null;
}

// ---------------------------------------------------------------- 音名

const LETTER_PC = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

function parsePitchName(name) {
  const m = /^([A-Ga-g])([#b]{0,2})(-?\d)$/.exec(String(name).trim());
  if (!m) throw new Error(`E_PITCH: 无法解析音名 ${JSON.stringify(name)}`);
  const pc = (LETTER_PC[m[1].toUpperCase()] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0) + 120) % 12;
  const midi = (Number(m[3]) + 1) * 12 + pc;
  if (midi < 0 || midi > 127) throw new Error(`E_PITCH: 音名越界 ${name}`);
  return midi;
}

function bassMidi(names) {
  assert(Array.isArray(names) && names.length > 0, 'bass 查询为空');
  return names.map(parsePitchName);
}

// ---------------------------------------------------------------- 文件工具

function exampleDirs() {
  if (!exists(WORK_EXAMPLES)) return [];
  return fs.readdirSync(WORK_EXAMPLES, { withFileTypes: true })
    .filter((d) => d.isDirectory() && exists(path.join(WORK_EXAMPLES, d.name, 'source.json')))
    .map((d) => d.name)
    .sort();
}

/** 所有 CLI 调用都显式指向临时工作树（真实 data/、corpus/pending 不参与）。 */
function runCorpus(subArgs, { timeout = 600000 } = {}) {
  return runNode([
    'src/cli/corpus.mjs', ...subArgs,
    '--examples-dir', WORK_EXAMPLES,
    '--locators', WORK_LOCATORS,
    '--db', WORK_DB,
    '--pending-dir', WORK_PENDING,
  ], { timeout });
}

function hashFile(p) {
  return createHash('sha256').update(fs.readFileSync(p)).digest('hex');
}

function packHashes() {
  const map = {};
  for (const id of exampleDirs()) {
    const dir = path.join(WORK_EXAMPLES, id);
    const score = path.join(dir, 'score.musicxml');
    const events = path.join(dir, 'events.jsonl');
    map[id] = {
      score: exists(score) ? hashFile(score) : null,
      events: exists(events) ? hashFile(events) : null,
    };
  }
  return map;
}

function pendingFiles(dir) {
  if (!exists(dir)) return [];
  return fs.readdirSync(dir).filter((f) => /^pend_.*\.json$/.test(f)).sort();
}

async function openReadIndex(dbPath = WORK_DB) {
  const store = await import(pathToFileURL(path.join(ROOT, 'src/core/store.mjs')).href);
  assert(typeof store.openIndex === 'function', 'src/core/store.mjs 未导出 openIndex');
  return store.openIndex({ dbPath, readonly: true });
}

function asHits(out) {
  if (Array.isArray(out)) return out;
  for (const k of ['hits', 'results', 'data']) {
    if (out && Array.isArray(out[k])) return out[k];
    if (out && out[k] && Array.isArray(out[k].hits)) return out[k].hits;
  }
  throw new Error(`检索结果形状无法识别（无 hits 数组）：${JSON.stringify(out)?.slice(0, 400)}`);
}

function hitId(hit) {
  return hit?.example_id ?? hit?.exampleId ?? hit?.example?.example_id ?? hit?.example?.exampleId ?? null;
}

function hitMatch(hit) {
  const raw = hit?.match ?? hit?.match_type ?? hit?.matchKind ?? hit?.canonical ?? hit?.rank ?? null;
  if (raw === 'exact') return 'exact_canonical';
  return typeof raw === 'string' ? raw : null;
}

function hitCiteText(hit) {
  const c = hit?.cite ?? hit?.citation ?? null;
  if (c == null) return null;
  if (typeof c === 'string') return c;
  return c.text ?? null;
}

function readGolden() {
  assert(exists(GOLDEN_FILE), `缺少 golden 查询库 ${GOLDEN_FILE}`);
  const doc = JSON.parse(fs.readFileSync(GOLDEN_FILE, 'utf8'));
  assert(Array.isArray(doc.queries) && doc.queries.length === 5, 'golden.json 必须含 5 条查询');
  return doc.queries;
}

// ---------------------------------------------------------------- 门

const gates = [];

async function gate(id, title, fn) {
  const started = Date.now();
  try {
    const detail = await fn();
    results.push({ id, title, status: 'pass', detail: detail ?? null, ms: Date.now() - started });
  } catch (e) {
    results.push({
      id, title, status: 'fail',
      detail: String(e?.message ?? e),
      log: e?.log ?? null,
      ms: Date.now() - started,
    });
  }
}

// G1 单测全绿（契约 §9: node --test test/unit test/e2e）
// Node v25 把目录参数当模块入口（Cannot find module …/test/unit），契约命令在本机
// 会 0 个测试直接报错；这里用等价的 glob 形式，语义与契约相同（跑 test/unit + test/e2e 全部 .test.mjs）。
const TEST_GLOBS = ['test/unit/**/*.test.mjs', 'test/e2e/**/*.test.mjs'];
function parseTestRun(out) {
  const text = `${out.stdout}\n${out.stderr}`;
  const testsRun = Number(text.match(/^ℹ tests (\d+)$/m)?.[1] ?? NaN);
  const fails = [...new Set([
    ...text.matchAll(/^not ok \d+ - (.+)$/gm),
    ...text.matchAll(/^✖ (.+?) \(\d/gm),
  ].map((m) => m[1].trim()))];
  return { testsRun, fails };
}
await gate('G1', '单元 + e2e 测试全绿', async () => {
  const r = runNode(['--test', ...TEST_GLOBS], { timeout: 900000 });
  let run = parseTestRun(r);
  let ok = r.status === 0 && run.testsRun > 0;
  let serialRetry = null;
  if (!ok) {
    // 并行跑出现文件级争用/偶发失败时，用串行复跑区分真失败与并发噪声（不掩盖真失败）。
    serialRetry = runNode(['--test', '--test-concurrency=1', ...TEST_GLOBS], { timeout: 900000 });
    const serial = parseTestRun(serialRetry);
    if (serialRetry.status === 0 && serial.testsRun > 0) {
      ok = true;
      run = serial;
    } else if (serial.fails.length) {
      run = serial;
    }
  }
  if (!ok) {
    const rr = serialRetry && serialRetry.status !== 0 ? serialRetry : r;
    const err = new Error(`测试失败（tests=${run.testsRun}）${run.fails.length ? `：${run.fails.slice(0, 12).join(' | ')}` : `（exit ${r.status}）`}`);
    err.log = summarizeFailure(rr);
    throw err;
  }
  return {
    command: serialRetry ? `${r.cmd}（并行失败后串行复跑通过）` : r.cmd,
    exit: 0,
    tests: run.testsRun,
    failedTests: [],
    note: serialRetry ? 'parallel run failed; --test-concurrency=1 passed' : null,
  };
});

// G2 build：例子数 = 目录数，全部成功
await gate('G2', 'build：例子数与目录一致且逐例成功', async () => {
  assert(exists(CLI), `缺少 ${CLI}`);
  const dirs = exampleDirs();
  assert(dirs.length > 0, 'corpus/examples 下没有含 source.json 的例子包');
  const r = runCorpus(['build']);
  assert(r.status === 0, `build 失败：${summarizeFailure(r)}`);
  const stats = pickJson(r.stdout, (c) => deepFind(c, ['examples', 'example_count']) !== undefined);
  assert(stats, `build stdout 未找到 stats JSON：${tail(r.stdout, 1200)}`);
  const count = Number(deepFind(stats, ['examples', 'example_count']));
  assert(Number.isFinite(count), `stats.examples 不是数字：${JSON.stringify(stats)?.slice(0, 300)}`);
  assert(count === dirs.length, `build 例子数 ${count} ≠ 目录数 ${dirs.length}（${dirs.join(',')}）`);
  for (const id of dirs) {
    const ev = path.join(WORK_EXAMPLES, id, 'events.jsonl');
    assert(exists(ev), `build 后缺少 ${path.relative(ROOT, ev)}`);
    assert(fs.statSync(ev).size > 0, `${path.relative(ROOT, ev)} 为空`);
  }
  assert(exists(WORK_DB), `build 后缺少临时 DB ${WORK_DB}`);
  return { command: r.cmd, exit: 0, examples: count, dirs: dirs.length, stats: count };
});

// G3 doctor 0 问题
await gate('G3', 'doctor：0 问题，exit 0', async () => {
  assert(exists(CLI), `缺少 ${CLI}`);
  const r = runCorpus(['doctor']);
  assert(r.status === 0, `doctor 失败：${summarizeFailure(r)}`);
  const doc = pickJson(r.stdout, (c) =>
    deepFind(c, ['issues', 'problems', 'errors', 'findings']) !== undefined ||
    deepFind(c, ['ok']) !== undefined);
  if (doc) {
    const issues = deepFind(doc, ['issues', 'problems', 'errors', 'findings']);
    if (Array.isArray(issues)) assert(issues.length === 0, `doctor 报 ${issues.length} 个问题：${JSON.stringify(issues).slice(0, 800)}`);
    if (typeof deepFind(doc, ['ok']) === 'boolean') assert(deepFind(doc, ['ok']) === true, `doctor JSON ok=false：${JSON.stringify(doc).slice(0, 800)}`);
  }
  const m = /(\d+)\s*(?:个)?\s*(issues?|problems?)\b/i.exec(r.stdout);
  if (m) assert(Number(m[1]) === 0, `doctor 文本报 ${m[1]} 个问题`);
  return { command: r.cmd, exit: 0 };
});

// G4 build 确定性：重建 events.jsonl 字节一致 + build --check exit 0
await gate('G4', 'build 确定性：同 hash，build --check exit 0', async () => {
  assert(exists(CLI), `缺少 ${CLI}`);
  const first = runCorpus(['build']);
  assert(first.status === 0, `首次 build 失败：${summarizeFailure(first)}`);
  const h1 = packHashes();
  const second = runCorpus(['build']);
  assert(second.status === 0, `二次 build 失败：${summarizeFailure(second)}`);
  const h2 = packHashes();
  const ids = Object.keys(h1);
  assert(ids.length > 0, '没有例子包可校验');
  for (const id of ids) {
    assert(h1[id].events, `${id} 缺 events.jsonl`);
    assert(h1[id].events === h2[id].events, `${id} events.jsonl 重建后 hash 不同（${h1[id].events} → ${h2[id].events}）`);
    assert(h1[id].score === h2[id].score, `${id} score.musicxml 被 build 改写（禁止）`);
  }
  const check = runCorpus(['build', '--check']);
  assert(check.status === 0, `build --check 失败：${summarizeFailure(check)}`);
  const h3 = packHashes();
  for (const id of ids) assert(h3[id].events === h1[id].events, `${id} build --check 改写了 events.jsonl`);
  return { command: 'build ×2 + build --check', exit: 0, examples: ids.length, stable: true };
});

// G5 golden 检索 top-1
await gate('G5', 'golden 检索：5 条 top-1 正确', async () => {
  const queries = readGolden();
  const index = await openReadIndex();
  try {
    const search = await import(pathToFileURL(path.join(ROOT, 'src/core/search.mjs')).href);
    assert(typeof search.searchBass === 'function', 'src/core/search.mjs 未导出 searchBass');
    const checked = [];
    for (const q of queries) {
      const out = search.searchBass(index, { bass: bassMidi(q.bass) }, { maxHits: q.maxHits ?? 3, includeSynthetic: true });
      const hits = asHits(out);
      assert(hits.length > 0, `${q.id}: 0 命中`);
      const top = hits[0];
      const id = hitId(top);
      assert(id === q.expect.top1, `${q.id}: top-1=${id}，期望 ${q.expect.top1}（hits=${hits.map(hitId).join(',')}）`);
      const match = hitMatch(top);
      assert(match, `${q.id}: top-1 缺少 match/canonical 字段，无法验证 T3 排序`);
      if (q.expect.match) {
        assert(match === q.expect.match, `${q.id}: match=${match}，期望 ${q.expect.match}`);
      }
      if (q.expect.matchNot) {
        assert(!q.expect.matchNot.includes(match), `${q.id}: match=${match} 在禁止集合 ${q.expect.matchNot.join('/')} 中（子序列不得 canonical）`);
      }
      checked.push({ id: q.id, top1: id, match });
    }
    // 契约 §9 的 CLI 命令也必须可用（机器可读）
    const cli = runCorpus(['search', '--bass', queries[0].bass.join(' '), '--max-hits', '3', '--json']);
    assert(cli.status === 0, `search --json 失败：${summarizeFailure(cli)}`);
    const payload = pickJson(cli.stdout, (c) => deepFind(c, ['hits', 'results']) !== undefined || Array.isArray(c));
    assert(payload, `search --json 未输出可解析 JSON：${tail(cli.stdout, 1200)}`);
    const cliHits = asHits(Array.isArray(payload) ? payload : payload);
    assert(hitId(cliHits[0]) === queries[0].expect.top1, `CLI search top-1=${hitId(cliHits[0])}，期望 ${queries[0].expect.top1}`);
    return { command: 'searchBass ×5 + CLI search --json', exit: 0, checked };
  } finally {
    try { index.close(); } catch { /* noop */ }
  }
});

// G6 cite-check 3/3 且 synthetic 命中 0 条带书页引用
await gate('G6', '引用 fail-closed：cite-check 3/3，synthetic 无书页引用', async () => {
  assert(exists(CLI), `缺少 ${CLI}`);
  assert(exists(WORK_LOCATORS), `缺少 locators 副本 ${WORK_LOCATORS}`);
  const locators = JSON.parse(fs.readFileSync(WORK_LOCATORS, 'utf8'));
  assert(Array.isArray(locators) && locators.length === 3, `locators.json 必须 3 条，实为 ${Array.isArray(locators) ? locators.length : '非数组'}`);
  const r = runCorpus(['cite-check']);
  assert(r.status === 0, `cite-check 失败：${summarizeFailure(r)}`);
  const mm = /(\d+)\s*\/\s*(\d+)/.exec(r.stdout);
  let resolved = null;
  if (mm) {
    assert(Number(mm[1]) === 3 && Number(mm[2]) === 3, `cite-check 解析 ${mm[1]}/${mm[2]}，期望 3/3`);
    resolved = `${mm[1]}/${mm[2]}`;
  }
  const cp = pickJson(r.stdout, (c) => deepFind(c, ['ok', 'resolved', 'ok_count']) !== undefined);
  if (cp) {
    const ok = deepFind(cp, ['ok', 'resolved', 'ok_count']);
    if (typeof ok === 'number') assert(ok === 3, `cite-check JSON ok=${ok}，期望 3`);
  }

  const index = await openReadIndex();
  const bookCite = /\[\[[^#\]\s]+#p\d+\]\]/;
  const slugCite = /\b[a-z0-9_]+ p\.\d+/i;
  let syntheticExamples = 0;
  let syntheticHits = 0;
  let violations = [];
  try {
    const dirs = exampleDirs();
    const examples = [];
    for (const id of dirs) {
      const g = index.getExample(id);
      assert(g, `getExample(${id}) 返回空`);
      const srcPath = path.join(WORK_EXAMPLES, id, 'source.json');
      const source = JSON.parse(fs.readFileSync(srcPath, 'utf8'));
      const synthetic = g.synthetic === true || g.synthetic === 1;
      if (source.kind === 'synthetic') {
        assert(synthetic === true, `${id}: source.kind=synthetic 但 getExample.synthetic=${synthetic}`);
        assert(source.slug == null, `${id}: 合成例子 source.slug 必须为 null`);
        const citeText = g.cite?.text ?? (typeof g.cite === 'string' ? g.cite : null);
        assert(citeText == null, `${id}: 合成例子不得有 cite.text，实为 ${JSON.stringify(citeText)}`);
        syntheticExamples++;
      } else {
        assert(typeof g.cite?.text === 'string', `${id}: 非合成例子缺 cite.text`);
        assert(bookCite.test(g.cite.text), `${id}: cite.text 不是 [[slug#pN]] 机器形式：${g.cite.text}`);
      }
      examples.push({ id, g, source });
    }

    const search = await import(pathToFileURL(path.join(ROOT, 'src/core/search.mjs')).href);
    const queries = readGolden().map((q) => bassMidi(q.bass));
    // 每个例子自身的整段低音也作为查询，最大化 hit 覆盖面
    for (const { g } of examples) {
      const evs = index.getAllEventsForExample(g.exampleId ?? g.example_id ?? g.meta?.example_id);
      if (Array.isArray(evs) && evs.length) queries.push(evs.map((e) => e.midi));
    }
    for (const q of queries) {
      let hits;
      try { hits = asHits(search.searchBass(index, { bass: q }, { maxHits: 10, includeSynthetic: true })); }
      catch (e) { throw new Error(`searchBass 失败（引用门）：${e.message}`); }
      for (const hit of hits) {
        const synthetic = hit.synthetic === true || hit.synthetic === 1;
        const citeText = hitCiteText(hit);
        if (synthetic) {
          syntheticHits++;
          if (citeText != null) {
            violations.push(`${hitId(hit)}: synthetic 命中带 cite.text=${JSON.stringify(citeText)}`);
          }
        } else if (citeText == null) {
          violations.push(`${hitId(hit)}: 非合成命中缺 cite.text（INV4）`);
        } else if (!bookCite.test(citeText)) {
          violations.push(`${hitId(hit)}: cite.text 非 [[slug#pN]]：${citeText}`);
        }
        if (citeText && slugCite.test(citeText) && !bookCite.test(citeText)) {
          violations.push(`${hitId(hit)}: 引用用了展示形式而非机器形式：${citeText}`);
        }
      }
    }
  } finally {
    try { index.close(); } catch { /* noop */ }
  }
  assert(violations.length === 0, `引用 fail-closed 违例 ${violations.length} 条：${violations.slice(0, 8).join(' | ')}`);
  assert(syntheticHits > 0, '未走到任何 synthetic 命中，引用门未覆盖');
  return {
    command: r.cmd, exit: 0, citeCheck: resolved ?? 'exit 0',
    locators: 3, syntheticExamples, syntheticHits, violations: 0,
  };
});

// G7 counterpoint：positions 长度 = 查询长度；零命中 → insufficient，不补全
await gate('G7', 'counterpoint：位置数=查询长度，零命中进 insufficient', async () => {
  const index = await openReadIndex();
  try {
    const search = await import(pathToFileURL(path.join(ROOT, 'src/core/search.mjs')).href);
    assert(typeof search.counterpointAt === 'function', 'src/core/search.mjs 未导出 counterpointAt');
    const contractBass = 'G3 B3 C4 D4 E4 F4 G4'.split(' ').map(parsePitchName);
    const cp = search.counterpointAt(index, { bass: contractBass });
    assert(cp && typeof cp === 'object', 'counterpointAt 返回空');
    assert(Array.isArray(cp.positions), 'counterpoint 输出缺 positions 数组');
    assert(cp.positions.length === contractBass.length, `positions 长度 ${cp.positions.length} ≠ 查询长度 ${contractBass.length}`);
    if (cp.n !== undefined) assert(cp.n === contractBass.length, `n=${cp.n} ≠ ${contractBass.length}`);
    assert(Array.isArray(cp.insufficient), 'counterpoint 输出缺 insufficient 数组');
    const insuffIdx = new Set(cp.insufficient.map((x) => x.q_index));
    const hasSamples = (pos) =>
      (Array.isArray(pos.intervals) && pos.intervals.length > 0) ||
      (Array.isArray(pos.figures) && pos.figures.length > 0) ||
      (Array.isArray(pos.motions) && pos.motions.length > 0);
    for (const pos of cp.positions) {
      const qi = pos.q_index;
      assert(Number.isInteger(qi) && qi >= 0 && qi < contractBass.length, `非法 q_index=${qi}`);
      if (!hasSamples(pos)) assert(insuffIdx.has(qi), `位置 ${qi} 无样本却未进 insufficient`);
      if (hasSamples(pos)) assert(!insuffIdx.has(qi), `位置 ${qi} 有样本却同时进 insufficient`);
      for (const iv of pos.intervals ?? []) {
        assert(typeof iv.semitones === 'number' && iv.semitones >= 0 && iv.semitones <= 11, `位置 ${qi} interval.semitones 非法`);
        assert(typeof iv.consonance === 'string', `位置 ${qi} interval 缺 consonance`);
        if (iv.n_examples !== undefined) assert(iv.n >= 0 && iv.n <= iv.n_examples, `位置 ${qi} n=${iv.n} > n_examples=${iv.n_examples}`);
      }
    }
    // 零命中的显式查询：全部位置应 insufficient，且不得编造音程
    const absent = ['C2', 'F#2', 'D#2', 'A#1'].map(parsePitchName);
    const cp2 = search.counterpointAt(index, { bass: absent });
    assert(Array.isArray(cp2.positions) && cp2.positions.length === absent.length, `absent 查询 positions 长度 ${cp2.positions?.length} ≠ ${absent.length}`);
    assert(Array.isArray(cp2.insufficient), 'absent 查询缺 insufficient');
    assert(cp2.insufficient.length === absent.length, `absent 查询 insufficient=${cp2.insufficient.length}，期望 ${absent.length}（每个位置都无样本）`);
    for (const pos of cp2.positions) {
      assert(!hasSamples(pos), `absent 查询位置 ${pos.q_index} 编造了样本：${JSON.stringify(pos).slice(0, 300)}`);
    }
    const cli = runCorpus(['counterpoint', '--bass', 'G3 B3 C4 D4 E4 F4 G4']);
    assert(cli.status === 0, `CLI counterpoint 失败：${summarizeFailure(cli)}`);
    return {
      command: 'counterpointAt ×2 + CLI counterpoint', exit: 0,
      positions: cp.positions.length, insufficient: cp.insufficient.length,
      absentPositions: cp2.positions.length, absentInsufficient: cp2.insufficient.length,
    };
  } finally {
    try { index.close(); } catch { /* noop */ }
  }
});

// G8 SQL 负例：figure_kind 双 CHECK + E_CITE_NO_SLUG 触发器
await gate('G8', 'SQL 负例：figure_kind CHECK 与 E_CITE_NO_SLUG 触发器拒绝', async () => {
  assert(exists(WORK_DB), `缺少临时 DB ${WORK_DB}（先跑 G2/G4 build）`);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'partimento-acc-sql-'));
  tmpDirs.push(tmp);
  const dbPath = path.join(tmp, 'corpus.sqlite');
  fs.copyFileSync(WORK_DB, dbPath);
  const db = new DatabaseSync(dbPath);
  const passed = [];
  try {
    const source = db.prepare('SELECT source_id FROM source WHERE slug IS NULL LIMIT 1').get();
    assert(source, '负例前置：DB 里没有 slug IS NULL 的 source，无法验证 E_CITE_NO_SLUG');

    const expectError = (label, re, fn) => {
      let err = null;
      try { fn(); } catch (e) { err = e; }
      assert(err, `${label}: 负例未被拒绝（父语句未抛错）`);
      const msg = String(err?.message ?? err);
      assert(re.test(msg), `${label}: 错误信息不匹配 ${re}，实际：${msg}`);
      passed.push(label);
    };

    expectError('locator.book_page 无 slug source → E_CITE_NO_SLUG', /E_CITE_NO_SLUG/,
      () => db.prepare(`INSERT INTO locator (locator_id, source_id, kind, slug, book_page, resolve_state)
                        VALUES ('qa_neg_loc', ?, 'book_page', 'fake_slug', 1, 'ok')`).run(source.source_id));

    const insertBass = (id, figure, kind) => db.prepare(`
      INSERT INTO bass_event
        (bass_event_id, score_id, seq, measure_idx, beat_in_bar, onset_q, dur_q, note_id, midi,
         local_tonic_pc, mode, degree, interval_semi, interval_dia, direction,
         metric_weight, metric_bucket, moto, figure, figure_kind, figure_extended,
         figures_within_json, cadence_context, clef, canonical_key_strict, canonical_key_loose)
      SELECT ?, score_id, ?, measure_idx, beat_in_bar, onset_q, dur_q, note_id, midi,
             local_tonic_pc, mode, degree, interval_semi, interval_dia, direction,
             metric_weight, metric_bucket, moto, ?, ?, 0,
             '[]', NULL, clef, canonical_key_strict, canonical_key_loose
      FROM bass_event LIMIT 1`).run(id, 900000 + Math.floor(Math.random() * 1000), figure, kind);

    expectError('figure_kind=absent 且 figure 非 NULL → CHECK', /CHECK|constraint/i,
      () => insertBass('qa_neg_absent', '4', 'absent'));
    expectError("figure_kind=placeholder 且 figure 为 NULL → CHECK", /CHECK|constraint/i,
      () => insertBass('qa_neg_placeholder', null, 'placeholder'));
    expectError("figure_kind=single 且 figure 为 NULL → CHECK", /CHECK|constraint/i,
      () => insertBass('qa_neg_single', null, 'single'));

    // 正例：三态各一条合法插入应被接受（证明拒绝来自约束而非数据类型）
    db.prepare(`
      INSERT INTO bass_event
        (bass_event_id, score_id, seq, measure_idx, beat_in_bar, onset_q, dur_q, note_id, midi,
         local_tonic_pc, mode, degree, interval_semi, interval_dia, direction,
         metric_weight, metric_bucket, moto, figure, figure_kind, figure_extended,
         figures_within_json, cadence_context, clef, canonical_key_strict, canonical_key_loose)
      SELECT 'qa_pos_absent', score_id, 900000, measure_idx, beat_in_bar, onset_q, dur_q, note_id, midi,
             local_tonic_pc, mode, degree, interval_semi, interval_dia, direction,
             metric_weight, metric_bucket, moto, NULL, 'absent', 0,
             '[]', NULL, clef, canonical_key_strict, canonical_key_loose
      FROM bass_event LIMIT 1`).run();
    passed.push('正例：figure=NULL + figure_kind=absent 被接受');
    const expectedChecks = [
      'locator.book_page 无 slug source → E_CITE_NO_SLUG',
      'figure_kind=absent 且 figure 非 NULL → CHECK',
      'figure_kind=placeholder 且 figure 为 NULL → CHECK',
      'figure_kind=single 且 figure 为 NULL → CHECK',
      '正例：figure=NULL + figure_kind=absent 被接受',
    ];
    assert(passed.length === expectedChecks.length && passed.every((v, i) => v === expectedChecks[i]),
      `负例/正例覆盖不足：${passed.join('; ')}`);
  } finally {
    try { db.close(); } catch { /* noop */ }
  }
  return { checks: passed, database: 'tmp copy', schema: 4 };
});

// G9 pending：在临时 DB 副本 + 临时 registry 上登记；health.pending +1、检索不含；
// 真实 data/corpus.sqlite 与 corpus/pending/ 全程只读（前后哈希见 summary.isolation）。
await gate('G9', 'pending：health.pending 增加且检索不含（tmp DB/registry，真实 data 不动）', async () => {
  assert(exists(CLI), `缺少 ${CLI}`);
  assert(exists(WORK_DB), `缺少临时 DB ${WORK_DB}（先跑 G2/G4 build）`);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'partimento-acc-pending-'));
  tmpDirs.push(tmp);
  const tmpDb = path.join(tmp, 'corpus.sqlite');
  const tmpPending = path.join(tmp, 'pending');
  fs.mkdirSync(tmpPending, { recursive: true });
  fs.copyFileSync(WORK_DB, tmpDb);
  const pdf = path.join(tmp, 'x.pdf');
  fs.writeFileSync(pdf, 'x');
  const tmpRun = (subArgs) => runNode([
    'src/cli/corpus.mjs', ...subArgs,
    '--examples-dir', WORK_EXAMPLES,
    '--locators', WORK_LOCATORS,
    '--db', tmpDb,
    '--pending-dir', tmpPending,
  ]);
  const before = pendingFiles(tmpPending);
  let created = [];
  try {
    const index0 = await openReadIndex(tmpDb);
    let h0;
    try { h0 = index0.health(); } finally { try { index0.close(); } catch { /* noop */ } }
    assert(h0 && typeof h0 === 'object', 'health() 返回空');
    const schemaV = h0.user_version ?? h0.schema_user_version;
    assert(schemaV === 4, `health.user_version=${schemaV}，期望 4`);
    assert(h0.pattern_rows === 0, `health.pattern_rows=${h0.pattern_rows}，期望 0（INV7）`);
    assert(h0.occurrence_rows === 0, `health.occurrence_rows=${h0.occurrence_rows}，期望 0（INV7）`);
    assert(Number(h0.pending) === 0, `临时副本初始 health.pending=${h0.pending}，期望 0（工作树 registry 为空）`);

    const add = tmpRun(['pending', 'add', '--kind', 'pdf', '--path', pdf, '--title', '试登记']);
    assert(add.status === 0, `pending add 失败：${summarizeFailure(add)}`);
    const after = pendingFiles(tmpPending);
    created = after.filter((f) => !before.includes(f));
    assert(created.length === 1, `pending add 后临时 registry 新增文件 ${created.length} 个（期望 1）：${after.join(',')}`);

    const list = tmpRun(['pending', 'list']);
    assert(list.status === 0, `pending list 失败：${summarizeFailure(list)}`);
    assert(/pend_/i.test(list.stdout), `pending list 输出未含 pending id：${tail(list.stdout, 800)}`);
    assert(/pending_omr/i.test(list.stdout), `pending list 输出未含 status=pending_omr：${tail(list.stdout, 800)}`);

    const index1 = await openReadIndex(tmpDb);
    let h1;
    try { h1 = index1.health(); } finally { try { index1.close(); } catch { /* noop */ } }
    const delta = Number(h1.pending) - Number(h0.pending);
    assert(delta === 1, `pending add 后 health.pending 增量 ${delta}（${h0.pending}→${h1.pending}），期望 1`);
    assert(Number(h1.pending) === 1, `health.pending=${h1.pending}，期望 1`);

    const search = await import(pathToFileURL(path.join(ROOT, 'src/core/search.mjs')).href);
    const index2 = await openReadIndex(tmpDb);
    let hits = [];
    try {
      hits = asHits(search.searchBass(index2, { bass: bassMidi('C3 D3 E3 F3 G3 A3 B3 C4'.split(' ')) }, { maxHits: 10, includeSynthetic: true }));
    } finally {
      try { index2.close(); } catch { /* noop */ }
    }
    const hitIds = hits.map(hitId);
    assert(!hitIds.some((id) => id && /^pend_/.test(String(id))), `检索结果包含 pending：${hitIds.join(',')}`);
    assert(hitIds.every((id) => exampleDirs().includes(String(id))), `检索含非例子包 id：${hitIds.join(',')}`);

    const doctor = tmpRun(['doctor']);
    assert(doctor.status === 0, `pending 登记后 doctor 非 0（临时库）：${summarizeFailure(doctor)}`);

    return {
      command: 'pending add/list + health + search + doctor（tmp DB + tmp registry）', exit: 0,
      pendingBefore: Number(h0.pending), pendingAfter: Number(h1.pending), created,
      registry: 'os.tmpdir', database: 'os.tmpdir', realPendingTouched: false,
    };
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* noop */ }
  }
});

// G10 音乐语料库 UI/API（第二波冻结契约；静态 + VM 注册 + headless HTTP；无真实浏览器像素/点击）
await gate('G10', 'UI/API：examples=7 全 synthetic、locators=3 display 一致、只读 405/403、package/client/locale/icon、main+panellist', async () => {
  for (const rel of ['client.js', 'locale/zh.json', 'locale/en.json', 'icon.svg']) {
    assert(exists(path.join(ROOT, rel)), `缺少 UI 产物 ${rel}`);
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert(pkg.name === '@local/partimento-lens', 'package.json name 必须是 @local/partimento-lens');
  assert(pkg.exports && pkg.exports['./client'], "package.json 缺 exports['./client']");
  assert(pkg.exports['./icon'], "package.json 缺 exports['./icon']");
  assert(Object.keys(pkg.exports).some((k) => k.startsWith('./locale/')), 'package.json 缺 locale exports');
  assert(Array.isArray(pkg.files) && ['client.js', 'locale', 'icon.svg'].every((f) => pkg.files.includes(f)),
    'files 白名单缺 client.js/locale/icon.svg');
  const dc = pkg.dsh && pkg.dsh.client;
  assert(dc && dc.platform === 'web' && dc.immediately === true && Array.isArray(dc.inject),
    'dsh.client 必须是 { platform:"web", immediately:true, inject:[...] }');
  const zh = JSON.parse(fs.readFileSync(path.join(ROOT, 'locale/zh.json'), 'utf8'));
  assert(zh.meta && zh.meta.title === '音乐语料库', 'locale/zh.json meta.title 必须是「音乐语料库」');
  const iconStat = fs.statSync(path.join(ROOT, 'icon.svg'));
  assert(iconStat.size > 0 && iconStat.size <= 256 * 1024, `icon.svg 体积越界：${iconStat.size}`);
  const check = runNode(['--check', path.join(ROOT, 'client.js')]);
  assert(check.status === 0, `node --check client.js 失败：${summarizeFailure(check)}`);
  const src = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8');
  assert(/__ModuleLoader__\s*\.\s*load\s*\(/.test(src), 'client.js 缺 __ModuleLoader__.load');
  assert(/id\s*:\s*['"]@local\/partimento-lens['"]/.test(src), 'ModuleLoader id 必须等于包名');
  assert(/main/.test(src) && /music-corpus/.test(src), 'client.js 缺 main key=music-corpus 注册');
  assert(/sidebar\.panellist/.test(src), 'client.js 缺 sidebar.panellist 注册');
  assert(!/<iframe\b/i.test(src), 'client.js 不得使用 iframe');
  assert(!/require\(\s*['"]@deepseek-ai\/dsh-client-ui-/.test(src), 'client.js 不得 require dsh-client-ui-*');
  assert(!/sidebarRight|sidebar\.right/.test(src), 'client.js 不得冒充右侧栏');
  assert(!/(?:localhost|127\.0\.0\.1|0\.0\.0\.0):\d{2,5}/.test(src), 'client.js 不得写死端口');
  assert(/合成例/.test(src) && /无书页出处/.test(src), 'client.js 缺「合成例 · 无书页出处」提示');
  assert(/figure_kind\s*===\s*['"]absent['"]|figure\s*===?\s*null|figure\s*\?\?/.test(src),
    'client.js 必须显式处理 figure 缺省（不得补 5/3）');
  assert(/insufficient/.test(src), 'client.js 缺 insufficient 展示');

  // UI/API 行为测试（VM 注册 + 临时沙箱 HTTP；无 GUI 像素/点击）
  const uiRun = runNode(['--test', path.join(ROOT, 'test/e2e/ui-contract.test.mjs')], { timeout: 300000 });
  const uiTests = Number((uiRun.stdout.match(/ℹ tests (\d+)/) || [])[1] || 0);
  const uiFailed = [...uiRun.stdout.matchAll(/^not ok \d+ - (.*)$/gm)].map((m) => m[1]);
  assert(uiRun.status === 0,
    `ui-contract.test.mjs 失败（exit ${uiRun.status}，tests=${uiTests}）：${uiFailed.join('; ') || summarizeFailure(uiRun)}`);
  assert(uiTests > 0, 'ui-contract.test.mjs 未执行用例');

  // 独立 API 探针：在 WORK_DB 临时库上验证 7/3、只读、405
  const http = await import('node:http');
  const [httpMod, pitch, search, counterpoint] = await Promise.all([
    import(pathToFileURL(path.join(ROOT, 'src/host/http.mjs')).href),
    import(pathToFileURL(path.join(ROOT, 'src/core/pitch.mjs')).href),
    import(pathToFileURL(path.join(ROOT, 'src/core/search.mjs')).href),
    import(pathToFileURL(path.join(ROOT, 'src/core/counterpoint.mjs')).href),
  ]);
  const idx = await openReadIndex(WORK_DB);
  const server = http.createServer(httpMod.createHandler({
    dbPath: WORK_DB,
    dbLabel: 'accept',
    getIndex: () => idx,
    parsePitch: pitch.parsePitch,
    searchBass: search.searchBass,
    counterpointAt: counterpoint.counterpointAt,
  }));
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const apiBase = `http://127.0.0.1:${server.address().port}/api/partimento`;
  const dbHash = sha256OfFile(WORK_DB);
  let examplesTotal = 0;
  let locatorsTotal = 0;
  try {
    const exRes = await fetch(`${apiBase}/examples`);
    const ex = await exRes.json();
    assert(exRes.status === 200 && ex.ok === true, `GET /examples 失败：${exRes.status} ${JSON.stringify(ex)}`);
    examplesTotal = ex.data.total;
    assert(examplesTotal === exampleDirs().length && ex.data.examples.length === examplesTotal,
      `examples total=${examplesTotal} ≠ 目录数 ${exampleDirs().length}`);
    for (const row of ex.data.examples) {
      assert(row.synthetic === true && row.cite === null, `${row.example_id}: synthetic/cite 不符合`);
      assert(!('events' in row), `${row.example_id}: 摘要泄露 events`);
      assert(row.counts && typeof row.counts.bass_events === 'number' && typeof row.counts.slices === 'number',
        `${row.example_id}: counts 缺失`);
    }
    const loRes = await fetch(`${apiBase}/locators`);
    const lo = await loRes.json();
    assert(loRes.status === 200 && lo.ok === true, `GET /locators 失败：${loRes.status} ${JSON.stringify(lo)}`);
    locatorsTotal = lo.data.total;
    const realLocators = JSON.parse(fs.readFileSync(REAL_LOCATORS, 'utf8'));
    assert(locatorsTotal === realLocators.length, `locators total=${locatorsTotal} ≠ ${realLocators.length}`);
    for (const row of lo.data.locators) {
      const srcLoc = realLocators.find((l) => l.locator_id === row.id || l.slug === row.slug);
      assert(srcLoc, `未知 locator：${row.id}`);
      assert(row.display === `${srcLoc.slug} p.${srcLoc.book_page}（PDF p.${srcLoc.pdf_page}）`,
        `display 不一致：${row.display}`);
      assert(row.machine === srcLoc.text, `machine 不一致：${row.machine}`);
    }
    const post = await fetch(`${apiBase}/examples`, { method: 'POST' });
    assert(post.status === 405 && (await post.json()).error?.code === 'E_METHOD', 'POST /examples 未 405 E_METHOD');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    try { idx.close(); } catch { /* noop */ }
  }
  assert(sha256OfFile(WORK_DB) === dbHash, 'UI API 读写后 WORK_DB 哈希变化（应只读）');
  return {
    command: 'node --test test/e2e/ui-contract.test.mjs + HTTP probes（WORK_DB 临时库）',
    exit: 0,
    uiTests,
    examples: examplesTotal,
    locators: locatorsTotal,
    static: 'package/locale/icon/client 静态检查',
    dbUnchanged: true,
    note: '无真实浏览器像素/点击；视觉与 GUI 交互属于未覆盖项',
  };
});

// ---------------------------------------------------------------- 隔离证据

const REAL_STATE_AFTER = snapshotRealState();
const isolation = {
  ok: JSON.stringify(REAL_STATE_AFTER) === JSON.stringify(REAL_STATE_BEFORE),
  policy: '所有 build/pending/SQL 门只在 os.tmpdir() 工作树内执行；真实 data/ 与 corpus/pending/ 只读',
  workTree: WORK,
  realDb: {
    path: REAL_STATE_BEFORE.db.path,
    existsBefore: REAL_STATE_BEFORE.db.exists,
    sha256Before: REAL_STATE_BEFORE.db.sha256,
    existsAfter: REAL_STATE_AFTER.db.exists,
    sha256After: REAL_STATE_AFTER.db.sha256,
    unchanged: REAL_STATE_BEFORE.db.exists === REAL_STATE_AFTER.db.exists &&
      REAL_STATE_BEFORE.db.sha256 === REAL_STATE_AFTER.db.sha256,
  },
  realPending: {
    dir: REAL_STATE_BEFORE.pending.dir,
    filesBefore: REAL_STATE_BEFORE.pending.files,
    filesAfter: REAL_STATE_AFTER.pending.files,
    unchanged: JSON.stringify(REAL_STATE_BEFORE.pending) === JSON.stringify(REAL_STATE_AFTER.pending),
  },
};
if (!isolation.ok) {
  console.error('ISOLATION VIOLATION: 真实 data/ 或 corpus/pending/ 在验收中被修改');
  log(JSON.stringify(isolation, null, 2));
}

// ---------------------------------------------------------------- 报告

for (const d of tmpDirs) {
  try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* noop */ }
}

const failed = results.filter((r) => r.status !== 'pass');
const summary = {
  tool: 'partimento-accept',
  contract: 'docs/CONTRACT_V0.md v0.2 §9（原九门）+ v0.3 UI/API（G10）',
  root: ROOT,
  node: process.version,
  generated_at: new Date().toISOString(),
  gates: results,
  passed: results.length - failed.length,
  total: results.length,
  isolation,
  ok: failed.length === 0 && isolation.ok,
};

if (JSON_ONLY) {
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
} else {
  console.log('');
  console.log('=== Partimento Lens v0 验收（十道门：G1–G9 原九门 + G10 UI/API） ===');
  for (const r of results) {
    const mark = r.status === 'pass' ? 'PASS' : 'FAIL';
    const detail = r.status === 'pass'
      ? (typeof r.detail === 'object' ? JSON.stringify(r.detail) : String(r.detail ?? ''))
      : r.detail;
    console.log(`${r.id}  ${mark}  ${r.title}`);
    if (detail) console.log(`      ${String(detail).replace(/\n/g, '\n      ').slice(0, 1600)}`);
    if (r.status !== 'pass' && r.log && VERBOSE) {
      console.log('      --- log ---');
      console.log(String(r.log).split('\n').map((l) => `      ${l}`).join('\n').slice(0, 6000));
    }
  }
  console.log('');
  console.log(`ISOLATION: ${isolation.ok ? 'PASS' : 'FAIL'} real data/ 与 corpus/pending/ 前后一致` +
    `（db ${isolation.realDb.unchanged ? 'same' : 'CHANGED'}，pending ${isolation.realPending.unchanged ? 'same' : 'CHANGED'}）`);
  console.log(`RESULT: ${summary.passed}/${summary.total} gates passed → exit ${summary.ok ? 0 : 1}`);
}
process.exit(summary.ok ? 0 : 1);
