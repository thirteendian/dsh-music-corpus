/**
 * test/e2e/helpers.mjs — shared, side-effect-safe helpers for owner G's e2e tests.
 *
 * All heavy work happens inside a fresh os.tmpdir() sandbox:
 *   - corpus/examples + corpus/locators.json are copied there,
 *   - buildIndex() writes the sandbox SQLite DB,
 *   - the real data/corpus.sqlite is never written by e2e tests.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const EXAMPLES_DIR = path.join(ROOT, 'corpus/examples');
export const LOCATORS_PATH = path.join(ROOT, 'corpus/locators.json');
export const PENDING_DIR = path.join(ROOT, 'corpus/pending');
export const DATA_DB = path.join(ROOT, 'data/corpus.sqlite');
export const GOLDEN_PATH = path.join(ROOT, 'test/fixtures/queries/golden.json');
export const API_CORE = '/api/partimento';

export function exists(p) {
  return fs.existsSync(p);
}

export function exampleIds() {
  if (!exists(EXAMPLES_DIR)) return [];
  return fs.readdirSync(EXAMPLES_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory() && exists(path.join(EXAMPLES_DIR, d.name, 'source.json')))
    .map((d) => d.name)
    .sort();
}

export function readSource(id) {
  return JSON.parse(fs.readFileSync(path.join(EXAMPLES_DIR, id, 'source.json'), 'utf8'));
}

export function runCli(args, { timeout = 300000, env = {} } = {}) {
  const started = Date.now();
  const r = spawnSync(process.execPath, ['src/cli/corpus.mjs', ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout,
    env: { ...process.env, ...env },
    maxBuffer: 32 * 1024 * 1024,
  });
  return {
    cmd: `node src/cli/corpus.mjs ${args.join(' ')}`,
    status: r.status,
    stdout: r.stdout ?? '',
    stderr: r.stderr ?? '',
    error: r.error ? String(r.error.message ?? r.error) : null,
    ms: Date.now() - started,
  };
}

export function tail(text, n = 2000) {
  const s = String(text ?? '');
  return s.length <= n ? s : `…${s.slice(-n)}`;
}

export function failureText(r) {
  return `${r.cmd} → exit=${r.status}${r.error ? ` (${r.error})` : ''}\nstdout:\n${tail(r.stdout)}\nstderr:\n${tail(r.stderr)}`;
}

const LETTER_PC = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/** Local, dependency-free pitch-name → midi (acceptance must not trust code under test). */
export function parsePitchName(name) {
  const m = /^([A-Ga-g])([#b]{0,2})(-?\d)$/.exec(String(name).trim());
  if (!m) throw new Error(`E_PITCH: 无法解析音名 ${JSON.stringify(name)}`);
  const alter = (m[2].match(/#/g)?.length ?? 0) - (m[2].match(/b/g)?.length ?? 0);
  const pc = (((LETTER_PC[m[1].toUpperCase()] + alter) % 12) + 12) % 12;
  const midi = (Number(m[3]) + 1) * 12 + pc;
  if (midi < 0 || midi > 127) throw new Error(`E_PITCH: 音名越界 ${name}`);
  return midi;
}

export function toMidi(names) {
  return names.map(parsePitchName);
}

export function sha256File(p) {
  return createHash('sha256').update(fs.readFileSync(p)).digest('hex');
}

export function eventsHashes(examplesDir = EXAMPLES_DIR) {
  const out = {};
  for (const id of fs.readdirSync(examplesDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)) {
    const p = path.join(examplesDir, id, 'events.jsonl');
    out[id] = exists(p) ? sha256File(p) : null;
  }
  return out;
}

export async function importCore(rel) {
  return import(pathToFileURL(path.join(ROOT, rel)).href);
}

export function readGolden() {
  const doc = JSON.parse(fs.readFileSync(GOLDEN_PATH, 'utf8'));
  if (!Array.isArray(doc.queries) || doc.queries.length !== 5) throw new Error('golden.json 必须含 5 条查询');
  return doc.queries;
}

export function asHits(out) {
  if (Array.isArray(out)) return out;
  for (const k of ['hits', 'results', 'data']) {
    if (out && Array.isArray(out[k])) return out[k];
    if (out && out[k] && Array.isArray(out[k].hits)) return out[k].hits;
  }
  throw new Error(`检索结果形状无法识别（无 hits 数组）：${JSON.stringify(out)?.slice(0, 400)}`);
}

export function hitId(hit) {
  return hit?.example_id ?? hit?.exampleId ?? hit?.example?.example_id ?? hit?.example?.exampleId ?? null;
}

export function hitMatch(hit) {
  const raw = hit?.match ?? hit?.match_type ?? hit?.matchKind ?? hit?.canonical ?? hit?.rank ?? null;
  if (raw === 'exact') return 'exact_canonical';
  return typeof raw === 'string' ? raw : null;
}

export function hitCiteText(hit) {
  const c = hit?.cite ?? hit?.citation ?? null;
  if (c == null) return null;
  if (typeof c === 'string') return c;
  return c.text ?? null;
}

/**
 * Create an isolated sandbox: temp dir + copied corpus + fresh SQLite DB + open Index.
 * Caller MUST call cleanup().
 */
export async function makeSandbox({ withLocators = true } = {}) {
  if (!exists(EXAMPLES_DIR)) throw new Error(`缺少 ${EXAMPLES_DIR}`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'partimento-e2e-'));
  const examplesDir = path.join(dir, 'examples');
  fs.cpSync(EXAMPLES_DIR, examplesDir, { recursive: true });
  const locatorsPath = path.join(dir, 'locators.json');
  if (withLocators && exists(LOCATORS_PATH)) {
    fs.copyFileSync(LOCATORS_PATH, locatorsPath);
  } else {
    fs.writeFileSync(locatorsPath, '[]\n');
  }
  const dbPath = path.join(dir, 'corpus.sqlite');

  const store = await importCore('src/core/store.mjs');
  if (typeof store.buildIndex !== 'function' || typeof store.openIndex !== 'function') {
    fs.rmSync(dir, { recursive: true, force: true });
    throw new Error('src/core/store.mjs 必须导出 buildIndex/openIndex（CONTRACT §5）');
  }

  const sandbox = {
    dir,
    examplesDir,
    locatorsPath,
    dbPath,
    stats: null,
    index: null,
    async rebuild() {
      // Fixture preparation only: (re)generate events.jsonl from MusicXML when the
      // CLI build has not run yet, using owner B's frozen builder. The official
      // CLI build path is exercised by scripts/accept.mjs (G2/G4/G5).
      const eventsMod = await importCore('src/core/events.mjs');
      for (const id of fs.readdirSync(examplesDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)) {
        const dir = path.join(examplesDir, id);
        const eventsPath = path.join(dir, 'events.jsonl');
        if (exists(eventsPath)) continue;
        const sourceJson = JSON.parse(fs.readFileSync(path.join(dir, 'source.json'), 'utf8'));
        const scorePath = path.join(dir, sourceJson.score_rel_path ?? 'score.musicxml');
        if (!exists(scorePath)) throw new Error(`${id}: 缺 ${sourceJson.score_rel_path ?? 'score.musicxml'}`);
        const bundle = eventsMod.buildExample({
          sourceJson,
          xmlText: fs.readFileSync(scorePath, 'utf8'),
        });
        fs.writeFileSync(eventsPath, eventsMod.serializeEventsJsonl(bundle.meta, bundle.bassEvents, bundle.slices));
      }
      sandbox.stats = await store.buildIndex({ examplesDir, locatorsPath, dbPath });
      return sandbox.stats;
    },
    async open() {
      if (sandbox.index) {
        try { sandbox.index.close(); } catch { /* noop */ }
      }
      sandbox.index = await store.openIndex({ dbPath, readonly: true });
      return sandbox.index;
    },
    cleanup() {
      if (sandbox.index) {
        try { sandbox.index.close(); } catch { /* noop */ }
      }
      sandbox.index = null;
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };

  await sandbox.rebuild();
  await sandbox.open();
  return sandbox;
}
