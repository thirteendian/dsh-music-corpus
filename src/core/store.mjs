// src/core/store.mjs — the ONLY module allowed to touch node:sqlite for the corpus.
//
// Contract v0.2 §5: openIndex / buildIndex and the frozen Index interface.
// Directory packs (corpus/examples/<id>/) are the only truth; data/corpus.sqlite is
// a deterministic, disposable derivation. buildIndex always rebuilds from scratch.
//
// Seam note: buildIndex accepts an optional `deps` object (test seam only):
//   deps.tokensOf(events) -> [{n,startSeq,token,bassSeq}]
// Production default imports ngram.mjs (owner C); if that file is absent a clearly
// warned provisional tokenizer is used so the CLI can still be exercised early.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

import {
  citeError,
  citeFromLocator,
  requireResolvedCite,
  formatCiteText,
  CITE_MISSING,
  CITE_NO_SLUG,
  CITE_UNRESOLVED,
} from './cite.mjs';

export const SCHEMA_USER_VERSION = 4;
export const BUILDER_VERSION = '0.1.0';
export const INDEX_EMPTY = 'E_INDEX_EMPTY';
export const INTERVAL_DRIFT = 'E_INTERVAL_DRIFT';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..');
const SQL_SCHEMA = path.join(REPO_ROOT, 'sql', '01_schema.sql');
const SQL_VIEWS = path.join(REPO_ROOT, 'sql', '02_views.sql');

export function storeError(code, message, detail) {
  const err = new Error(message);
  err.code = code;
  if (detail !== undefined) err.detail = detail;
  return err;
}

function assert(cond, code, message, detail) {
  if (!cond) throw storeError(code, message, detail);
}

function sha256(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function fileSha256(filePath) {
  return sha256(fs.readFileSync(filePath));
}

function rmDbFiles(dbPath) {
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    try {
      fs.rmSync(dbPath + suffix, { force: true });
    } catch {
      /* ignore */
    }
  }
}

function loadSql(filePath) {
  assert(fs.existsSync(filePath), 'E_SQL_MISSING', `SQL file not found: ${filePath}`);
  return fs.readFileSync(filePath, 'utf8');
}

function readJsonFile(filePath, code = 'E_SOURCE_SHAPE') {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (err) {
    throw storeError(code, `invalid JSON ${filePath}: ${err.message}`);
  }
}

function listDirs(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
    .map((d) => d.name)
    .sort();
}

function listJsonFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isFile() && d.name.endsWith('.json') && !d.name.startsWith('.'))
    .map((d) => d.name)
    .sort();
}

// ---------------------------------------------------------------------------
// Event-pack ingest (contract §2.1/§2.2)
// ---------------------------------------------------------------------------

/** Parse a deterministic events.jsonl produced by build (owner B) or a fixture. */
export function parseEventsJsonl(text) {
  assert(typeof text === 'string', 'E_EVENTS_SHAPE', 'events.jsonl must be a string');
  if (!text.endsWith('\n')) {
    throw storeError('E_EVENTS_SHAPE', 'events.jsonl must end with a newline');
  }
  const lines = text.slice(0, -1).split('\n');
  assert(lines.length >= 1 && lines[0] !== '', 'E_EVENTS_SHAPE', 'events.jsonl is empty');
  const objs = [];
  for (let i = 0; i < lines.length; i += 1) {
    let obj;
    try {
      obj = JSON.parse(lines[i]);
    } catch (err) {
      throw storeError('E_EVENTS_SHAPE', `events.jsonl line ${i + 1}: ${err.message}`);
    }
    assert(obj && typeof obj === 'object', 'E_EVENTS_SHAPE', `line ${i + 1} is not an object`);
    objs.push(obj);
  }
  const meta = objs[0];
  assert(meta.type === 'meta', 'E_EVENTS_SHAPE', 'first events.jsonl line must be meta');
  assert(meta.schema === 'partimento.events/v0', 'E_EVENTS_SHAPE', `bad events schema: ${meta.schema}`);
  const bassEvents = [];
  const slices = [];
  let seenSlice = false;
  for (let i = 1; i < objs.length; i += 1) {
    const o = objs[i];
    if (o.type === 'bass_event') {
      assert(!seenSlice, 'E_EVENTS_SHAPE', 'bass_event lines must precede slice lines');
      bassEvents.push(o);
    } else if (o.type === 'slice') {
      seenSlice = true;
      slices.push(o);
    } else {
      throw storeError('E_EVENTS_SHAPE', `line ${i + 1}: unknown type ${JSON.stringify(o.type)}`);
    }
  }
  bassEvents.sort((a, b) => a.seq - b.seq);
  for (let i = 0; i < bassEvents.length; i += 1) {
    assert(bassEvents[i].seq === i, 'E_EVENTS_SHAPE', `bass_event seq must be 0-based dense (got ${bassEvents[i].seq} at ${i})`);
    assert(bassEvents[i].id === `b${bassEvents[i].seq}`, 'E_EVENTS_SHAPE', `bass_event id mismatch at seq ${i}`);
  }
  return { meta, bassEvents, slices };
}

/** Read one example pack directly from disk (directory truth). */
export function readExamplePackForBuild(dir) {
  const id = path.basename(dir);
  const sourcePath = path.join(dir, 'source.json');
  assert(fs.existsSync(sourcePath), 'E_SOURCE_SHAPE', `missing source.json in ${dir}`);
  const source = readJsonFile(sourcePath);
  assert(source.example_id === id, 'E_SOURCE_SHAPE', `source.example_id ${source.example_id} != directory ${id}`);
  assert(typeof source.score_rel_path === 'string' && source.score_rel_path.length > 0,
    'E_SOURCE_SHAPE', `source.score_rel_path missing in ${id}`);
  const scorePath = path.join(dir, source.score_rel_path);
  assert(fs.existsSync(scorePath), 'E_SOURCE_SHAPE', `missing score file ${scorePath}`);
  const eventsPath = path.join(dir, 'events.jsonl');
  assert(fs.existsSync(eventsPath), 'E_EVENTS_SHAPE', `missing events.jsonl in ${dir} (run build after generating it)`);
  const scoreBytes = fs.readFileSync(scorePath);
  const eventsBytes = fs.readFileSync(eventsPath);
  const parsed = parseEventsJsonl(eventsBytes.toString('utf8'));
  assert(parsed.meta.example_id === id, 'E_EVENTS_SHAPE', `meta.example_id ${parsed.meta.example_id} != ${id}`);
  const contentHash = sha256(Buffer.concat([scoreBytes, Buffer.from('\n'), eventsBytes]));
  return {
    exampleId: id,
    dir,
    source,
    meta: parsed.meta,
    bassEvents: parsed.bassEvents,
    slices: parsed.slices,
    scoreBytes,
    eventsBytes,
    scorePath,
    eventsPath,
    contentHash,
    scoreSha256: sha256(scoreBytes),
  };
}

/** packHash(bundle) frozen formula (contract §4.7) applied to raw bytes. */
export function packHashBytes(scoreBytes, eventsBytes) {
  return sha256(Buffer.concat([scoreBytes, Buffer.from('\n'), eventsBytes]));
}

/**
 * Keep the directory pack self-contained: events.jsonl is a build artifact of
 * buildIndex (contract §2.2). Regenerate it from source.json + score.musicxml
 * via owner B's frozen builder when it is missing or its score_sha256 is stale.
 * @returns {'reused'|'generated'}
 */
export async function ensureEventsJsonlForPack(dir) {
  const sourcePath = path.join(dir, 'source.json');
  assert(fs.existsSync(sourcePath), 'E_SOURCE_SHAPE', `missing source.json in ${dir}`);
  const source = readJsonFile(sourcePath);
  const scoreRel = source.score_rel_path;
  assert(typeof scoreRel === 'string' && scoreRel.length > 0,
    'E_SOURCE_SHAPE', `source.score_rel_path missing in ${dir}`);
  const scorePath = path.join(dir, scoreRel);
  assert(fs.existsSync(scorePath), 'E_SOURCE_SHAPE', `missing score file ${scorePath}`);
  const scoreBytes = fs.readFileSync(scorePath);
  const expectedScoreSha = sha256(scoreBytes);
  const eventsPath = path.join(dir, 'events.jsonl');
  if (fs.existsSync(eventsPath)) {
    try {
      const parsed = parseEventsJsonl(fs.readFileSync(eventsPath, 'utf8'));
      if (parsed.meta.example_id === path.basename(dir) && parsed.meta.score_sha256 === expectedScoreSha) {
        return 'reused';
      }
    } catch {
      /* stale/corrupt -> regenerate below */
    }
  }
  const eventsModPath = path.join(HERE, 'events.mjs');
  assert(fs.existsSync(eventsModPath), 'E_DEP_MISSING',
    `cannot generate events.jsonl for ${dir}: src/core/events.mjs (owner B) is not present`);
  const mod = await import(pathToUrl(eventsModPath));
  assert(typeof mod.buildExample === 'function' && typeof mod.serializeEventsJsonl === 'function',
    'E_DEP_MISSING', 'events.mjs must export buildExample() and serializeEventsJsonl()');
  const built = mod.buildExample({ sourceJson: source, xmlText: scoreBytes.toString('utf8') });
  const text = mod.serializeEventsJsonl(built.meta, built.bassEvents, built.slices);
  fs.writeFileSync(eventsPath, text);
  return 'generated';
}

// ---------------------------------------------------------------------------
// buildIndex
// ---------------------------------------------------------------------------

function normalizeFigureDensity(meta, bassEvents) {
  if (['absent', 'sparse', 'explicit'].includes(meta.figure_density)) return meta.figure_density;
  if (!bassEvents.length) return 'absent';
  const withFigure = bassEvents.filter((e) => e.figure_kind && e.figure_kind !== 'absent').length;
  if (withFigure === 0) return 'absent';
  return withFigure / bassEvents.length >= 0.3 ? 'explicit' : 'sparse';
}

function parseVoiceId(voiceId) {
  const m = /^P(\d+)\.S(\d+)\.V(\d+)$/.exec(String(voiceId ?? ''));
  if (!m) return { partIdx: 1, staff: 1, voice: 1 };
  return { partIdx: Number(m[1]), staff: Number(m[2]), voice: Number(m[3]) };
}

function fallbackTokensOf(events) {
  // Provisional tokenizer used ONLY when src/core/ngram.mjs (owner C) is absent.
  // It is deterministic so build/doctor tests run; production must use owner C.
  const out = [];
  const seqs = events.map((e, i) => (Number.isInteger(e.seq) ? e.seq : i));
  for (const n of [3, 4, 5, 6]) {
    for (let s = 0; s + n <= events.length; s += 1) {
      const parts = [];
      for (let i = s; i < s + n; i += 1) {
        const iv = events[i].interval_prev;
        const semi = iv ? iv.semi : 0;
        const dia = iv ? iv.dia : 0;
        parts.push(`${semi},${dia},${events[i].metric_bucket ?? 0}`);
      }
      out.push({
        n,
        startSeq: seqs[s],
        token: parts.join('|'),
        bassSeq: seqs.slice(s, s + n).join(','),
      });
    }
  }
  return out;
}

async function defaultTokensOf(events) {
  const ngramPath = path.join(HERE, 'ngram.mjs');
  if (!fs.existsSync(ngramPath)) {
    return { tokens: fallbackTokensOf(events), source: 'fallback' };
  }
  const mod = await import(pathToUrl(ngramPath));
  assert(typeof mod.tokensOf === 'function', 'E_DEP_MISSING', 'ngram.mjs must export tokensOf()');
  return { tokens: mod.tokensOf(events), source: 'ngram.mjs' };
}

function pathToUrl(p) {
  return new URL(`file://${p.split(path.sep).join('/')}`).href;
}

/**
 * Build the derived SQLite index from directory packs (full, idempotent rebuild).
 * @param {{examplesDir?:string, locatorsPath?:string, dbPath?:string, pendingDir?:string,
 *          deps?:{tokensOf?:Function}}} opts
 */
export async function buildIndex({
  examplesDir = path.join(REPO_ROOT, 'corpus', 'examples'),
  locatorsPath = path.join(REPO_ROOT, 'corpus', 'locators.json'),
  dbPath = path.join(REPO_ROOT, 'data', 'corpus.sqlite'),
  pendingDir = null,
  deps = {},
} = {}) {
  const warnings = [];
  assert(fs.existsSync(examplesDir), 'E_EXAMPLES_MISSING', `examples directory not found: ${examplesDir}`);
  const pendingRoot = pendingDir ?? path.join(path.dirname(examplesDir), 'pending');
  const exampleDirs = listDirs(examplesDir);
  for (const id of exampleDirs) {
    const dir = path.join(examplesDir, id);
    try {
      const state = await ensureEventsJsonlForPack(dir);
      if (state === 'generated') {
        warnings.push({
          code: 'E_EVENTS_REGENERATED',
          message: `${id}: events.jsonl missing/stale, regenerated from source.json + score via events.mjs`,
        });
      }
    } catch (err) {
      if (err.code === 'E_DEP_MISSING' && fs.existsSync(path.join(dir, 'events.jsonl'))) {
        warnings.push({ code: 'E_DEP_MISSING', message: `${id}: cannot verify events.jsonl freshness (${err.message})` });
      } else {
        throw err;
      }
    }
  }
  const packs = exampleDirs.map((id) => readExamplePackForBuild(path.join(examplesDir, id)));
  const seenIds = new Set();
  for (const pack of packs) {
    assert(!seenIds.has(pack.exampleId), 'E_DUPLICATE_EXAMPLE', `duplicate example_id ${pack.exampleId}`);
    seenIds.add(pack.exampleId);
  }

  // Deterministic token function (owner C) or provisional fallback.
  let tokensOf = deps.tokensOf;
  let tokenSource = 'deps';
  if (!tokensOf) {
    const resolved = await defaultTokensOf([]);
    tokenSource = resolved.source;
    if (tokenSource === 'fallback') {
      warnings.push({
        code: 'E_NGRAM_FALLBACK',
        message: 'src/core/ngram.mjs absent: provisional n-gram tokens used; rerun build once owner C lands',
      });
    }
    tokensOf = (events) => (tokenSource === 'fallback' ? fallbackTokensOf(events) : defaultTokensOfSyncUnavailable());
  }

  const builtAt = new Date().toISOString();

  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  rmDbFiles(dbPath);
  const db = new DatabaseSync(dbPath);
  let stats;
  try {
    db.exec('PRAGMA foreign_keys = ON;');
    db.exec(loadSql(SQL_SCHEMA));
    db.exec(loadSql(SQL_VIEWS));
    const version = db.prepare('PRAGMA user_version').get().user_version;
    assert(version === SCHEMA_USER_VERSION, 'E_SCHEMA_VERSION', `schema user_version=${version}, expected 4`);

    db.exec('BEGIN');
    try {
      // ---- 1) example sources -------------------------------------------------
      const sourceBySlug = new Map();
      const sourceByExample = new Map();
      const insertSource = db.prepare(
        `INSERT INTO source (source_id, slug, kind, status, title, composer, work, trust, rights, notes, meta_json)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      );
      for (const pack of packs) {
        const s = pack.source;
        assert(['book', 'pdf', 'image', 'mscz', 'synthetic'].includes(s.kind),
          'E_SOURCE_SHAPE', `${pack.exampleId}: bad source.kind ${s.kind}`);
        assert(['synthetic', 'parsed', 'reviewed', 'published'].includes(s.status),
          'E_SOURCE_SHAPE', `${pack.exampleId}: bad source.status ${s.status}`);
        if (s.kind === 'synthetic') {
          assert(s.slug == null, 'E_SOURCE_SHAPE', `${pack.exampleId}: synthetic example must have slug=null`);
          assert(s.status === 'synthetic', 'E_SOURCE_SHAPE', `${pack.exampleId}: synthetic status must be 'synthetic'`);
        } else {
          assert(typeof s.slug === 'string' && s.slug.length > 0,
            CITE_NO_SLUG, `${pack.exampleId}: non-synthetic source requires slug`);
        }
        assert(s.key && Number.isInteger(s.key.local_tonic_pc) && s.key.local_tonic_pc >= 0
          && s.key.local_tonic_pc <= 11, 'E_SOURCE_SHAPE', `${pack.exampleId}: bad key.local_tonic_pc`);
        assert(['major', 'minor'].includes(s.key.mode), 'E_SOURCE_SHAPE', `${pack.exampleId}: bad key.mode`);
        const sourceId = s.slug ? `src_${s.slug}` : `src_${pack.exampleId}`;
        if (s.slug && sourceBySlug.has(s.slug)) {
          throw storeError('E_SOURCE_SHAPE', `duplicate source slug ${s.slug}`);
        }
        const trust = s.kind === 'synthetic' ? 'user_transcription' : 'primary_source';
        insertSource.run(
          sourceId, s.slug ?? null, s.kind, s.status, s.title ?? pack.exampleId,
          s.composer ?? null, s.work ?? null, trust, s.rights ?? null, s.notes ?? null,
          JSON.stringify(s),
        );
        if (s.slug) sourceBySlug.set(s.slug, sourceId);
        sourceByExample.set(pack.exampleId, sourceId);
      }

      // ---- 2) locators (corpus/locators.json) --------------------------------
      let locatorCount = 0;
      let locators = [];
      if (fs.existsSync(locatorsPath)) {
        const raw = readJsonFile(locatorsPath, 'E_LOCATORS_SHAPE');
        assert(Array.isArray(raw), 'E_LOCATORS_SHAPE', 'locators.json must be an array');
        locators = raw;
      } else {
        warnings.push({ code: 'E_LOCATORS_MISSING', message: `locators file not found: ${locatorsPath}` });
      }
      const insertLocatorSource = db.prepare(
        `INSERT OR IGNORE INTO source (source_id, slug, kind, status, title, trust, meta_json)
         VALUES (?,?,?,?,?,?,?)`,
      );
      const insertLocator = db.prepare(
        `INSERT INTO locator (locator_id, text, source_id, asset_id, kind, slug, book_page, pdf_page,
                              anchor_label, anchor_sha256, bbox_json, resolve_state, notes)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      );
      const locatorBySlugPage = new Map();
      for (let i = 0; i < locators.length; i += 1) {
        const loc = locators[i] ?? {};
        const where = `locators[${i}]`;
        assert(typeof loc.locator_id === 'string' && loc.locator_id.length > 0,
          'E_LOCATORS_SHAPE', `${where}: locator_id required`);
        assert(typeof loc.slug === 'string' && loc.slug.length > 0,
          CITE_NO_SLUG, `${where}: slug required for book_page locator`);
        const bookPage = Number(loc.book_page);
        assert(Number.isInteger(bookPage) && bookPage > 0,
          'E_LOCATORS_SHAPE', `${where}: book_page must be a positive integer`);
        const text = loc.text ?? formatCiteText({ slug: loc.slug, bookPage });
        assert(text === formatCiteText({ slug: loc.slug, bookPage }),
          'E_LOCATORS_SHAPE', `${where}: text must equal [[slug#pN]]`);
        let sourceId = sourceBySlug.get(loc.slug);
        if (!sourceId) {
          sourceId = `src_${loc.slug}`;
          insertLocatorSource.run(sourceId, loc.slug, 'book', 'raw', loc.slug, 'primary_source', '{}');
          sourceBySlug.set(loc.slug, sourceId);
        }
        const state = loc.resolve_state ?? 'ok';
        assert(['ok', 'pending', 'missing'].includes(state),
          'E_LOCATORS_SHAPE', `${where}: bad resolve_state ${state}`);
        insertLocator.run(
          loc.locator_id, text, sourceId, null, 'book_page', loc.slug, bookPage,
          Number.isInteger(loc.pdf_page) ? loc.pdf_page : null,
          loc.anchor_label ?? null, loc.anchor_sha256 ?? null, null, state, null,
        );
        locatorCount += 1;
        locatorBySlugPage.set(`${loc.slug}\u0000${bookPage}`, loc.locator_id);
        locatorBySlugPage.set(`${loc.slug}\u0000pdf:${loc.pdf_page ?? ''}`, loc.locator_id);
      }

      // ---- 3) pending registry ----------------------------------------------
      const pendingFiles = listJsonFiles(pendingRoot);
      for (const name of pendingFiles) {
        const pending = readJsonFile(path.join(pendingRoot, name), 'E_PENDING_SHAPE');
        insertPendingRows(db, pending);
      }

      // ---- 4) per-example derived rows --------------------------------------
      let bassEventCount = 0;
      let sliceCount = 0;
      let ngramCount = 0;
      for (const pack of packs) {
        const { exampleId, source, meta, bassEvents, slices, contentHash, scoreSha256, scorePath } = pack;
        const sourceId = sourceByExample.get(exampleId);
        const assetId = `ast_${exampleId}`;
        db.prepare(
          `INSERT INTO asset (asset_id, source_id, role, path, sha256, bytes, page_no, pdf_page, status)
           VALUES (?,?,?,?,?,?,?,?,?)`,
        ).run(
          assetId, sourceId, 'score', `${exampleId}/${source.score_rel_path}`, scoreSha256,
          fs.statSync(scorePath).size,
          Number.isInteger(source.page_no) ? source.page_no : null,
          Number.isInteger(source.pdf_page) ? source.pdf_page : null,
          'parsed',
        );

        let locatorId = null;
        if (source.kind !== 'synthetic' && source.slug) {
          locatorId = locatorBySlugPage.get(`${source.slug}\u0000${source.page_no}`)
            ?? locatorBySlugPage.get(`${source.slug}\u0000pdf:${source.pdf_page ?? ''}`)
            ?? null;
          if (!locatorId) {
            warnings.push({
              code: 'E_LOCATOR_UNATTACHED',
              message: `${exampleId}: source ${source.slug}#p${source.page_no} has no locator entry`,
            });
          }
        }

        const key = source.key;
        const density = normalizeFigureDensity(meta, bassEvents);
        const bassVoice = source.bass_voice ?? meta.bass_voice ?? 'P1.S1.V1';
        db.prepare(
          `INSERT INTO score (score_id, source_id, locator_id, example_id, content_hash, key_label,
             local_tonic_pc, mode, beats_per_bar, beat_type, divisions, figure_density,
             bass_conflict, bass_voice, builder_version, built_at, meta_json)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        ).run(
          exampleId, sourceId, locatorId, exampleId, contentHash,
          key.label ?? `${key.mode} pc${key.local_tonic_pc}`,
          key.local_tonic_pc, key.mode,
          meta.time?.beats_per_bar ?? null, meta.time?.beat_type ?? null, meta.divisions ?? null,
          density, source.bass_conflict ? 1 : 0, bassVoice, meta.builder_version ?? BUILDER_VERSION,
          builtAt, JSON.stringify(meta),
        );

        // parts
        const partInfo = new Map();
        for (const voiceId of [bassVoice, ...slices.map((s) => s.voice_id)]) {
          const info = parseVoiceId(voiceId);
          const prev = partInfo.get(info.partIdx) ?? { nStaves: 1, role: 'unknown' };
          prev.nStaves = Math.max(prev.nStaves, info.staff);
          if (voiceId === bassVoice) prev.role = 'bass';
          partInfo.set(info.partIdx, prev);
        }
        for (const [partIdx, info] of [...partInfo.entries()].sort((a, b) => a[0] - b[0])) {
          db.prepare(
            `INSERT INTO part (part_id, score_id, idx, name, n_staves, role) VALUES (?,?,?,?,?,?)`,
          ).run(`part_${exampleId}_${partIdx}`, exampleId, partIdx, `P${partIdx}`, info.nStaves, info.role);
        }

        // measures + note events (bass + slices). note_event is the recompute source.
        const measureOnset = new Map();
        const insertNote = db.prepare(
          `INSERT INTO note_event (note_id, score_id, part_id, part_idx, voice_id, staff, seq, onset_q,
             dur_q, pitch, midi, is_rest, chord_seq, measure_idx, beat_in_bar)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        );
        const noteIds = new Set();
        const insertBassNote = (b, seq) => {
          const info = parseVoiceId(bassVoice);
          const noteId = `ne_${exampleId}_${b.id}`;
          assert(!noteIds.has(noteId), 'E_EVENTS_SHAPE', `duplicate note_id ${noteId}`);
          noteIds.add(noteId);
          insertNote.run(
            noteId, exampleId, `part_${exampleId}_${info.partIdx}`, info.partIdx, bassVoice, info.staff,
            seq, b.onset_q, b.dur_q, b.note, b.midi, 0, null, b.measure ?? null, b.beat ?? null,
          );
          const m = b.measure ?? 1;
          const cur = measureOnset.get(m);
          measureOnset.set(m, cur === undefined ? b.onset_q : Math.min(cur, b.onset_q));
          return noteId;
        };
        const insertSliceNote = (s, seq, onsetQ, durQ, measureIdx, beatInBar) => {
          const info = parseVoiceId(s.voice_id);
          const noteId = `ne_${exampleId}_${s.id}`;
          assert(!noteIds.has(noteId), 'E_EVENTS_SHAPE', `duplicate note_id ${noteId}`);
          noteIds.add(noteId);
          insertNote.run(
            noteId, exampleId, `part_${exampleId}_${info.partIdx}`, info.partIdx, s.voice_id,
            s.staff ?? info.staff, seq, onsetQ, durQ, s.note, s.midi, 0, null, measureIdx, beatInBar,
          );
          return noteId;
        };

        const bassRows = [];
        for (let i = 0; i < bassEvents.length; i += 1) {
          const b = bassEvents[i];
          assert(Number.isInteger(b.seq), 'E_EVENTS_SHAPE', `${exampleId}: bass_event seq must be integer`);
          assert(typeof b.note === 'string' && Number.isInteger(b.midi),
            'E_EVENTS_SHAPE', `${exampleId} ${b.id}: note/midi required`);
          const noteId = insertBassNote(b, i);
          const prev = bassEvents[i - 1] ?? null;
          const interval = b.interval_prev ?? null;
          const degree = Number.isInteger(b.degree) ? b.degree : null;
          assert(['absent', 'placeholder', 'single', 'accidental', 'compound', 'extended']
            .includes(b.figure_kind), 'E_EVENTS_SHAPE', `${exampleId} ${b.id}: bad figure_kind`);
          bassRows.push({
            id: `${exampleId}:${b.id}`,
            rawId: b.id,
            seq: b.seq,
            noteId,
            midi: b.midi,
            note: b.note,
            interval,
            direction: b.direction ?? null,
            metricWeight: b.metric_weight,
            metricBucket: b.metric_bucket,
            figure: b.figure ?? null,
            figureKind: b.figure_kind,
            figureExtended: b.figure_extended ? 1 : 0,
            figuresWithin: JSON.stringify(b.figures_within ?? []),
            cadence: b.cadence_context ?? null,
            clef: b.clef ?? null,
            strict: b.canonical_key_strict,
            loose: b.canonical_key_loose,
            tonic: b.local_tonic_pc ?? key.local_tonic_pc,
            mode: b.mode ?? key.mode,
            degree,
            measure: b.measure ?? 1,
            beat: b.beat ?? 1,
            onset: b.onset_q,
            dur: b.dur_q,
            prevNoteId: prev ? `ne_${exampleId}_${prev.id}` : null,
          });
        }

        // slice note rows need onset; derive onset from bass onset + offset.
        const sliceRows = [];
        let sliceIdx = 0;
        for (const s of slices) {
          const bass = bassRows.find((b) => b.rawId === s.bass_event_id);
          assert(bass, 'E_EVENTS_SHAPE', `${exampleId} ${s.id}: unknown bass_event_id ${s.bass_event_id}`);
          const info = parseVoiceId(s.voice_id);
          const noteId = insertSliceNote(
            s, bassEvents.length + sliceIdx,
            bass.onset + (s.offset_q ?? 0), bass.dur, bass.measure, bass.beat,
          );
          const iv = s.interval ?? {};
          assert(Number.isInteger(iv.semitones) && iv.semitones >= 0 && iv.semitones <= 11,
            'E_EVENTS_SHAPE', `${exampleId} ${s.id}: interval.semitones must be 0..11`);
          assert(iv.consonance === undefined, 'E_EVENTS_SHAPE', 'unexpected interval.consonance');
          sliceRows.push({
            id: `${exampleId}:${s.id}`,
            bassEventId: `${exampleId}:${s.bass_event_id}`,
            noteId,
            midi: s.midi,
            offset: s.offset_q ?? 0,
            voice: s.voice_id,
            staff: s.staff ?? info.staff,
            semi: iv.semitones,
            dia: iv.diatonic,
            octaves: iv.octaves,
            compound: iv.compound ? 1 : 0,
            quality: iv.quality,
            consonance: s.consonance,
            motion: s.motion ?? null,
            prevSemi: s.prev_interval?.semitones ?? null,
            prevDia: s.prev_interval?.diatonic ?? null,
            dissonance: s.dissonance_type ?? null,
            prep: s.prep == null ? null : JSON.stringify(s.prep),
            res: s.res == null ? null : JSON.stringify(s.res),
            texture: s.texture ?? 'two_voice',
            imitation: s.imitation_id ?? null,
          });
          sliceIdx += 1;
        }

        for (const [bar, onset] of [...measureOnset.entries()].sort((a, b) => a[0] - b[0])) {
          db.prepare('INSERT INTO measure (score_id, bar, onset_q) VALUES (?,?,?)').run(exampleId, bar, onset);
        }

        const runId = `run_${exampleId}`;
        const paramsJson = '{}';
        db.prepare(
          `INSERT INTO analysis_run (run_id, score_id, engine, engine_version, params_json, params_hash,
             input_hash, status, started_at, finished_at, n_events, n_slices)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
        ).run(
          runId, exampleId, 'bass_derive', BUILDER_VERSION, paramsJson,
          sha256(paramsJson), contentHash, 'ok', builtAt, builtAt,
          bassEvents.length, slices.length,
        );

        const lastRow = bassRows[bassRows.length - 1] ?? null;
        const strict = bassRows[0]?.strict ?? lastRow?.strict ?? '';
        const loose = bassRows[0]?.loose ?? lastRow?.loose ?? '';
        for (const b of bassRows) {
          db.prepare(
            `INSERT INTO bass_event (bass_event_id, score_id, seq, measure_idx, beat_in_bar, onset_q, dur_q,
               note_id, midi, local_tonic_pc, mode, degree, interval_semi, interval_dia, direction,
               metric_weight, metric_bucket, moto, figure, figure_kind, figure_extended,
               figures_within_json, cadence_context, clef, canonical_key_strict, canonical_key_loose)
             VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          ).run(
            b.id, exampleId, b.seq, b.measure, b.beat, b.onset, b.dur,
            b.noteId, b.midi, b.tonic, b.mode, b.degree,
            b.interval?.semi ?? null, b.interval?.dia ?? null, b.direction,
            b.metricWeight, b.metricBucket, null,
            b.figure, b.figureKind, b.figureExtended, b.figuresWithin,
            b.cadence, b.clef, b.strict ?? strict, b.loose ?? loose,
          );
        }
        bassEventCount += bassRows.length;

        for (const s of sliceRows) {
          db.prepare(
            `INSERT INTO slice (slice_id, bass_event_id, score_id, offset_q, voice_id, staff, note_id, midi,
               interval_semi, interval_dia, octaves, compound, quality, consonance, motion,
               prev_interval_semi, prev_interval_dia, dissonance_type, prep_json, res_json, texture, imitation_id)
             VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          ).run(
            s.id, s.bassEventId, exampleId, s.offset, s.voice, s.staff, s.noteId, s.midi,
            s.semi, s.dia, s.octaves, s.compound, s.quality, s.consonance, s.motion,
            s.prevSemi, s.prevDia, s.dissonance, s.prep, s.res, s.texture, s.imitation,
          );
        }
        sliceCount += sliceRows.length;

        // n-grams from owner C's frozen tokenizer (or provisional fallback)
        let tokens;
        if (deps.tokensOf) {
          tokens = deps.tokensOf(bassEvents);
        } else if (tokenSource === 'fallback') {
          tokens = fallbackTokensOf(bassEvents);
        } else {
          const mod = await import(pathToUrl(path.join(HERE, 'ngram.mjs')));
          tokens = mod.tokensOf(bassEvents);
        }
        assert(Array.isArray(tokens), 'E_NGRAM_SHAPE', `${exampleId}: tokensOf must return an array`);
        const insertNgram = db.prepare(
          `INSERT INTO ngram (score_id, n, start_seq, token, bass_seq, canonical_key_strict, canonical_key_loose)
           VALUES (?,?,?,?,?,?,?)`,
        );
        for (const t of tokens) {
          assert(Number.isInteger(t.n) && t.n >= 3 && t.n <= 6,
            'E_NGRAM_SHAPE', `${exampleId}: bad n-gram n ${t.n}`);
          assert(typeof t.token === 'string' && t.token.length > 0,
            'E_NGRAM_SHAPE', `${exampleId}: bad n-gram token`);
          insertNgram.run(
            exampleId, t.n, t.startSeq ?? 0, t.token, String(t.bassSeq ?? ''),
            strict, loose,
          );
          ngramCount += 1;
        }
      }

      db.exec('COMMIT');
      stats = {
        examples: packs.length,
        bass_events: bassEventCount,
        slices: sliceCount,
        ngrams: ngramCount,
        locators: locatorCount,
        pending: countPendingLocators(db),
        index_hash: hashExampleHashes(new Map(packs.map((p) => [p.exampleId, p.contentHash]))),
        db: dbPath,
        built_at: builtAt,
      };
      if (tokenSource === 'fallback') stats.ngram_fallback = true;
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        /* ignore */
      }
      throw err;
    }
  } finally {
    try {
      db.close();
    } catch {
      /* ignore */
    }
  }
  return { stats, warnings };
}

function defaultTokensOfSyncUnavailable() {
  throw storeError('E_DEP_MISSING', 'ngram tokenizer not available');
}

function countPendingLocators(db) {
  return db.prepare(`SELECT COUNT(*) AS n FROM locator WHERE resolve_state = 'pending'`).get().n;
}

function hashExampleHashes(map) {
  const lines = [...map.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([id, h]) => `${id}\u0000${h}`);
  return sha256(lines.join('\n'));
}

// ---------------------------------------------------------------------------
// pending registry (contract §2.4)
// ---------------------------------------------------------------------------

export function pendingIdFor({ kind, path: filePath, title }) {
  return `pend_${sha256(`${kind}\u0000${path.resolve(filePath)}\u0000${title}`).slice(0, 12)}`;
}

function insertPendingRows(db, pending) {
  const kind = pending.kind;
  assert(['pdf', 'image', 'mscz'].includes(kind), 'E_PENDING_SHAPE', `bad pending.kind ${kind}`);
  assert(typeof pending.pending_id === 'string' && pending.pending_id.length > 0,
    'E_PENDING_SHAPE', 'pending_id required');
  let sourceId = `pend_src_${pending.pending_id}`;
  if (pending.slug) {
    const existing = db.prepare('SELECT source_id FROM source WHERE slug = ?').get(pending.slug);
    if (existing) sourceId = existing.source_id;
  }
  db.prepare(
    `INSERT OR IGNORE INTO source (source_id, slug, kind, status, title, trust, meta_json)
     VALUES (?,?,?,?,?,?,?)`,
  ).run(
    sourceId, pending.slug ?? null, kind, 'raw', pending.title ?? pending.pending_id,
    'user_transcription', JSON.stringify(pending),
  );
  const assetId = `pend_ast_${pending.pending_id}`;
  db.prepare(
    `INSERT OR IGNORE INTO asset (asset_id, source_id, role, path, status, page_no, pdf_page)
     VALUES (?,?,?,?,?,?,?)`,
  ).run(
    assetId, sourceId, kind, pending.path ?? null, 'raw',
    Number.isInteger(pending.page_no) ? pending.page_no : null,
    Number.isInteger(pending.pdf_page) ? pending.pdf_page : null,
  );
  const locatorId = `pend_loc_${pending.pending_id}`;
  let locKind;
  let bbox = null;
  let pdfPage = null;
  if (kind === 'pdf') {
    locKind = 'pdf_page';
    pdfPage = Number.isInteger(pending.pdf_page) ? pending.pdf_page : 1;
  } else if (kind === 'image') {
    locKind = 'image_region';
    bbox = pending.bbox_json ?? '[]';
  } else {
    locKind = 'synthetic';
  }
  db.prepare(
    `INSERT OR IGNORE INTO locator (locator_id, text, source_id, asset_id, kind, slug, book_page,
       pdf_page, anchor_label, anchor_sha256, bbox_json, resolve_state, notes)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    locatorId, null, sourceId, assetId, locKind, null, null, pdfPage,
    null, null, bbox, 'pending', pending.reason ?? null,
  );
  return { sourceId, assetId, locatorId };
}

/**
 * Register a pending PDF/image/mscz item: writes corpus/pending/<id>.json (truth)
 * and, when the DB already exists, upserts the derived rows (health.pending).
 */
export async function registerPending({
  pendingDir = path.join(REPO_ROOT, 'corpus', 'pending'),
  dbPath = path.join(REPO_ROOT, 'data', 'corpus.sqlite'),
  kind,
  path: filePath,
  title,
  slug = null,
  pageNo = null,
  pdfPage = null,
  reason = '本轮无 OMR；等待人工转写或 Audiveris 接入',
} = {}) {
  assert(['pdf', 'image', 'mscz'].includes(kind), 'E_BAD_REQUEST', `--kind must be pdf|image|mscz (got ${kind})`);
  assert(typeof filePath === 'string' && filePath.length > 0, 'E_BAD_REQUEST', '--path required');
  const abs = path.resolve(filePath);
  assert(fs.existsSync(abs), 'E_BAD_REQUEST', `file not found: ${abs}`);
  assert(typeof title === 'string' && title.length > 0, 'E_BAD_REQUEST', '--title required');
  const pending = {
    pending_id: pendingIdFor({ kind, path: abs, title }),
    kind,
    path: abs,
    title,
    slug: slug ?? null,
    page_no: pageNo ?? null,
    pdf_page: pdfPage ?? null,
    status: 'pending_omr',
    reason,
    created_at: new Date().toISOString(),
  };
  fs.mkdirSync(pendingDir, { recursive: true });
  fs.writeFileSync(path.join(pendingDir, `${pending.pending_id}.json`), `${JSON.stringify(pending, null, 2)}\n`);
  const result = { pending, warning: null };
  if (fs.existsSync(dbPath)) {
    let db;
    try {
      db = new DatabaseSync(dbPath);
      db.exec('PRAGMA foreign_keys = ON;');
      const version = db.prepare('PRAGMA user_version').get().user_version;
      if (version !== SCHEMA_USER_VERSION) {
        result.warning = `DB user_version=${version}; pending not mirrored (run build)`;
      } else {
        db.exec('BEGIN');
        try {
          insertPendingRows(db, pending);
          db.exec('COMMIT');
        } catch (err) {
          db.exec('ROLLBACK');
          throw err;
        }
      }
    } finally {
      if (db) {
        try {
          db.close();
        } catch {
          /* ignore */
        }
      }
    }
  }
  return result;
}

export function listPending(pendingDir = path.join(REPO_ROOT, 'corpus', 'pending')) {
  const out = [];
  for (const name of listJsonFiles(pendingDir)) {
    try {
      out.push(readJsonFile(path.join(pendingDir, name), 'E_PENDING_SHAPE'));
    } catch {
      out.push({ pending_id: name, error: 'invalid JSON' });
    }
  }
  return out.sort((a, b) => String(a.pending_id).localeCompare(String(b.pending_id)));
}

// ---------------------------------------------------------------------------
// openIndex — frozen Index interface (§5)
// ---------------------------------------------------------------------------

function rowToBassEvent(row) {
  return {
    ...row,
    id: row.bass_event_id,
    example_id: row.example_id ?? row.score_id,
    bass_key_strict: row.canonical_key_strict,
    interval_prev: row.interval_semi == null && row.interval_dia == null
      ? null
      : { semi: row.interval_semi, dia: row.interval_dia },
    figures_within: row.figures_within_json ? JSON.parse(row.figures_within_json) : [],
  };
}

function rowToSlice(row) {
  return {
    ...row,
    interval: {
      semitones: row.interval_semi,
      diatonic: row.interval_dia,
      octaves: row.octaves,
      compound: row.compound === 1,
      quality: row.quality,
    },
    prev_interval: row.prev_interval_semi == null && row.prev_interval_dia == null
      ? null
      : { semitones: row.prev_interval_semi, diatonic: row.prev_interval_dia },
    prep: row.prep_json ? JSON.parse(row.prep_json) : null,
    res: row.res_json ? JSON.parse(row.res_json) : null,
    dissonance_type: row.dissonance_type,
  };
}

export function openIndex({ dbPath = path.join(REPO_ROOT, 'data', 'corpus.sqlite'), readonly = true } = {}) {
  if (!fs.existsSync(dbPath)) {
    throw storeError(INDEX_EMPTY, `index database not found: ${dbPath} (run: node src/cli/corpus.mjs build)`, { dbPath });
  }
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: readonly });
    db.exec('PRAGMA foreign_keys = ON;');
  } catch (err) {
    throw storeError(INDEX_EMPTY, `cannot open index ${dbPath}: ${err.message}`, { dbPath });
  }
  const stmt = (sql) => db.prepare(sql);

  const exampleRow = (exampleId) => {
    const row = stmt(
      `SELECT sc.*, s.slug AS source_slug, s.kind AS source_kind, s.title AS source_title,
              s.trust AS source_trust,
              l.locator_id, l.kind AS locator_kind, l.slug AS locator_slug,
              l.book_page, l.pdf_page, l.anchor_label, l.anchor_sha256, l.resolve_state
       FROM score sc
       JOIN source s ON s.source_id = sc.source_id
       LEFT JOIN locator l ON l.locator_id = sc.locator_id
       WHERE sc.example_id = ?`,
    ).get(exampleId);
    return row ?? null;
  };

  const loadEvents = (exampleId) => {
    const rows = stmt('SELECT * FROM bass_event WHERE score_id = ? ORDER BY seq').all(exampleId);
    const slices = stmt(
      `SELECT s.*, ne.pitch AS note
       FROM slice s JOIN note_event ne ON ne.note_id = s.note_id
       WHERE s.score_id = ?
       ORDER BY s.bass_event_id, s.offset_q, s.voice_id, s.midi`,
    ).all(exampleId);
    const slicesByEvent = new Map();
    for (const s of slices) {
      const arr = slicesByEvent.get(s.bass_event_id) ?? [];
      arr.push(rowToSlice(s));
      slicesByEvent.set(s.bass_event_id, arr);
    }
    return { events: rows.map(rowToBassEvent), slicesByEvent };
  };

  const index = {
    getAllBassEvents() {
      return stmt(
        `SELECT b.score_id, sc.example_id, b.seq, b.canonical_key_strict AS bass_key_strict,
                b.canonical_key_strict, b.canonical_key_loose, b.local_tonic_pc AS tonic_pc,
                b.mode, b.midi, b.onset_q, b.dur_q, b.metric_weight, b.metric_bucket,
                b.interval_semi, b.interval_dia, b.direction, b.degree, b.figure_kind
         FROM bass_event b JOIN score sc ON sc.score_id = b.score_id
         ORDER BY b.score_id, b.seq`,
      ).all();
    },
    getCanonicalGroups() {
      const rows = stmt(
        `SELECT DISTINCT b.canonical_key_strict, sc.example_id
         FROM bass_event b JOIN score sc ON sc.score_id = b.score_id
         ORDER BY b.canonical_key_strict, sc.example_id`,
      ).all();
      const groups = new Map();
      for (const row of rows) {
        const arr = groups.get(row.canonical_key_strict) ?? [];
        arr.push(row.example_id);
        groups.set(row.canonical_key_strict, arr);
      }
      return groups;
    },
    getNgramPostings(n, token) {
      return stmt(
        `SELECT sc.example_id, g.start_seq, g.start_seq + g.n - 1 AS end_seq, g.bass_seq
         FROM ngram g JOIN score sc ON sc.score_id = g.score_id
         WHERE g.n = ? AND g.token = ?
         ORDER BY sc.example_id, g.start_seq`,
      ).all(n, token);
    },
    getExample(exampleId) {
      const row = exampleRow(exampleId);
      if (!row) return null;
      const synthetic = row.source_kind === 'synthetic' || row.locator_kind === 'synthetic';
      let cite = null;
      if (!synthetic) {
        if (!row.locator_id) {
          throw citeError(CITE_MISSING,
            `example ${exampleId}: non-synthetic hit has no locator (INV4)`, { exampleId });
        }
        cite = citeFromLocator({
          locator_id: row.locator_id,
          kind: row.locator_kind,
          slug: row.locator_slug,
          book_page: row.book_page,
          pdf_page: row.pdf_page,
          anchor_label: row.anchor_label,
          resolve_state: row.resolve_state,
        });
        requireResolvedCite(cite);
      }
      const { events, slicesByEvent } = loadEvents(exampleId);
      let meta = {};
      try {
        meta = JSON.parse(row.meta_json ?? '{}');
      } catch {
        meta = {};
      }
      return { exampleId, meta, events, slicesByEvent, cite, synthetic };
    },
    getAllEventsForExample(exampleId) {
      return loadEvents(exampleId).events;
    },
    getNeighbors(exampleId, seq, window = 2) {
      const row = exampleRow(exampleId);
      if (!row) return [];
      const ownKey = stmt(
        `SELECT b.canonical_key_strict AS key FROM bass_event b
         WHERE b.score_id = ? ORDER BY b.seq LIMIT 1`,
      ).get(row.score_id)?.key;
      if (!ownKey) return [];
      const others = stmt(
        `SELECT DISTINCT sc.example_id AS example_id FROM bass_event b
         JOIN score sc ON sc.score_id = b.score_id
         WHERE b.canonical_key_strict = ? AND sc.example_id <> ?
         ORDER BY sc.example_id LIMIT 5`,
      ).all(ownKey, exampleId);
      const ids = [exampleId, ...others.map((r) => r.example_id)];
      const out = [];
      for (const id of ids) {
        const events = stmt(
          `SELECT b.* FROM bass_event b JOIN score sc ON sc.score_id = b.score_id
           WHERE sc.example_id = ? AND b.seq BETWEEN ? AND ? ORDER BY b.seq`,
        ).all(id, Math.max(0, seq - window), seq + window);
        if (events.length) out.push({ exampleId: id, events: events.map(rowToBassEvent) });
      }
      return out;
    },
    listExamples() {
      const rows = stmt(
        `SELECT sc.example_id, sc.key_label, sc.mode,
                s.kind AS source_kind, s.title AS source_title, s.composer, s.work,
                s.meta_json AS source_meta_json,
                l.locator_id, l.kind AS locator_kind, l.slug AS locator_slug,
                l.book_page, l.pdf_page, l.anchor_label, l.anchor_sha256, l.resolve_state,
                (SELECT COUNT(*) FROM bass_event b WHERE b.score_id = sc.score_id) AS bass_events,
                (SELECT COUNT(*) FROM slice sl WHERE sl.score_id = sc.score_id) AS slices
         FROM score sc
         JOIN source s ON s.source_id = sc.source_id
         LEFT JOIN locator l ON l.locator_id = sc.locator_id
         ORDER BY sc.example_id`,
      ).all();
      return rows.map((row) => {
        const synthetic = row.source_kind === 'synthetic' || row.locator_kind === 'synthetic';
        let features = [];
        try {
          const meta = JSON.parse(row.source_meta_json ?? '{}');
          if (Array.isArray(meta.features)) {
            features = meta.features.filter((item) => typeof item === 'string');
          }
        } catch {
          features = [];
        }
        let cite = null;
        if (!synthetic && row.locator_id) {
          cite = citeFromLocator({
            locator_id: row.locator_id,
            kind: row.locator_kind,
            slug: row.locator_slug,
            book_page: row.book_page,
            pdf_page: row.pdf_page,
            anchor_label: row.anchor_label,
            resolve_state: row.resolve_state,
          });
        }
        return {
          example_id: row.example_id,
          title: row.source_title ?? null,
          composer: row.composer ?? null,
          work: row.work ?? null,
          key: row.key_label ?? null,
          mode: row.mode ?? null,
          kind: row.source_kind ?? null,
          synthetic,
          cite,
          counts: {
            bass_events: Number(row.bass_events) || 0,
            slices: Number(row.slices) || 0,
          },
          features,
        };
      });
    },
    listLocators() {
      const rows = stmt(
        `SELECT locator_id, text, slug, kind, book_page, pdf_page, anchor_label, resolve_state
         FROM locator ORDER BY locator_id`,
      ).all();
      return rows.map((row) => {
        const cite = citeFromLocator(row);
        const page = (value) => (Number.isInteger(value) ? value : Number.isFinite(Number(value)) ? Number(value) : null);
        return {
          id: row.locator_id,
          slug: row.slug ?? null,
          book_page: page(row.book_page),
          pdf_page: page(row.pdf_page),
          anchor_label: row.anchor_label ?? null,
          resolve_state: row.resolve_state ?? null,
          display: cite.display,
          machine: row.text ?? cite.text ?? null,
        };
      });
    },
    health() {
      const scalar = (sql) => stmt(sql).get().n;
      const builtAt = stmt('SELECT MAX(built_at) AS t FROM score').get().t;
      const hasTable = (name) => stmt(
        `SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name=?`,
      ).get(name).n > 0;
      return {
        examples: scalar('SELECT COUNT(*) AS n FROM score'),
        bass_events: scalar('SELECT COUNT(*) AS n FROM bass_event'),
        slices: scalar('SELECT COUNT(*) AS n FROM slice'),
        ngrams: scalar('SELECT COUNT(*) AS n FROM ngram'),
        locators: scalar('SELECT COUNT(*) AS n FROM locator'),
        pending: scalar(`SELECT COUNT(*) AS n FROM locator WHERE resolve_state='pending'`),
        pattern_rows: hasTable('pattern') ? scalar('SELECT COUNT(*) AS n FROM pattern') : 0,
        occurrence_rows: hasTable('occurrence') ? scalar('SELECT COUNT(*) AS n FROM occurrence') : 0,
        user_version: stmt('PRAGMA user_version').get().user_version,
        built_at: builtAt ?? null,
      };
    },
    close() {
      db.close();
    },
  };
  return index;
}

// ---------------------------------------------------------------------------
// Doctor — independent recomputation from note_event (INV2)
// ---------------------------------------------------------------------------

const LETTERS = { C: 0, D: 1, E: 2, F: 3, G: 4, A: 5, B: 6 };
const LETTER_PC = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const SHARP_SPELL = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

function pitchParts(name, midi) {
  const m = /^([A-G])(#{1,2}|b{1,2})?(-?\d+)$/.exec(String(name ?? ''));
  if (m) {
    const alter = m[2] ? (m[2][0] === '#' ? m[2].length : -m[2].length) : 0;
    const octave = Number(m[3]);
    return { step: m[1], alter, octave, midi, letterNumber: octave * 7 + LETTERS[m[1]] };
  }
  const pc = ((midi % 12) + 12) % 12;
  const step = SHARP_SPELL[pc][0];
  const octave = Math.floor(midi / 12) - 1;
  return { step, alter: SHARP_SPELL[pc].length - 1, octave, midi, letterNumber: octave * 7 + LETTERS[step] };
}

function signedIntervalOf(prev, cur) {
  const semi = cur.midi - prev.midi;
  const dia = cur.letterNumber - prev.letterNumber;
  const direction = semi > 0 ? 'up' : semi < 0 ? 'down' : 'same';
  return { semi, dia, direction };
}

function intervalOf(lower, upper) {
  const rawSemi = upper.midi - lower.midi;
  const simpleSemi = ((rawSemi % 12) + 12) % 12;
  const octaves = Math.floor(rawSemi / 12);
  const rawDia = upper.letterNumber - lower.letterNumber;
  let diatonic = ((rawDia % 7) + 7) % 7;
  if (diatonic === 0 && rawDia !== 0) diatonic = 7; // octave / compound octave
  const compound = octaves > 0;
  // Keyed by simple diatonic degree: 0 unison, 1 second, 2 third, 3 fourth,
  // 4 fifth, 5 sixth, 6 seventh.
  const PERFECT_BASE = { 0: 0, 3: 5, 4: 7, 7: 0 };
  const MAJOR_BASE = { 1: 2, 2: 4, 5: 9, 6: 11 };
  let quality = null;
  if (Object.hasOwn(PERFECT_BASE, diatonic)) {
    const delta = simpleSemi - PERFECT_BASE[diatonic];
    quality = { 0: 'P', 1: 'A', 2: 'AA', '-1': 'd', '-2': 'dd' }[delta] ?? null;
  } else if (Object.hasOwn(MAJOR_BASE, diatonic)) {
    const delta = simpleSemi - MAJOR_BASE[diatonic];
    quality = { 0: 'M', 1: 'A', 2: 'AA', '-1': 'm', '-2': 'd', '-3': 'dd' }[delta] ?? null;
  }
  const consonance = [0, 7].includes(simpleSemi)
    ? 'perfect'
    : [3, 4, 8, 9].includes(simpleSemi)
      ? 'imperfect'
      : 'dissonant';
  return { semi: simpleSemi, dia: diatonic, octaves, compound, quality, consonance };
}

function motionOf(bassPrevMidi, bassMidi, upPrevMidi, upMidi) {
  if (bassPrevMidi == null || upPrevMidi == null) return null;
  const bd = bassMidi - bassPrevMidi;
  const ud = upMidi - upPrevMidi;
  if (bd === 0 || ud === 0) return 'oblique';
  if (Math.sign(bd) !== Math.sign(ud)) return 'contrary';
  return Math.abs(bd) === Math.abs(ud) ? 'parallel' : 'similar';
}

function tonicLetter(localTonicPc) {
  return SHARP_SPELL[((localTonicPc % 12) + 12) % 12][0];
}

function degreeOf(pitch, localTonicPc) {
  const letter = LETTERS[pitch.step];
  const tonic = LETTERS[tonicLetter(localTonicPc)];
  return ((letter - tonic + 7) % 7) + 1;
}

const DIGEST_TABLES = {
  source: ['source_id', 'slug', 'kind', 'status', 'title', 'composer', 'work', 'trust', 'rights', 'notes', 'meta_json'],
  asset: ['asset_id', 'source_id', 'role', 'path', 'sha256', 'bytes', 'page_no', 'pdf_page', 'status', 'meta_json'],
  locator: ['locator_id', 'text', 'source_id', 'asset_id', 'kind', 'slug', 'book_page', 'pdf_page',
    'anchor_label', 'anchor_sha256', 'bbox_json', 'resolve_state', 'notes'],
  score: ['score_id', 'source_id', 'locator_id', 'example_id', 'content_hash', 'key_label',
    'local_tonic_pc', 'mode', 'beats_per_bar', 'beat_type', 'divisions', 'figure_density',
    'bass_conflict', 'bass_voice', 'builder_version', 'meta_json'],
  part: ['part_id', 'score_id', 'idx', 'name', 'n_staves', 'role'],
  measure: ['score_id', 'bar', 'onset_q', 'dur_q', 'xml_number', 'n_parts'],
  note_event: ['note_id', 'score_id', 'part_id', 'part_idx', 'voice_id', 'staff', 'seq', 'onset_q',
    'dur_q', 'pitch', 'midi', 'is_rest', 'tie_start', 'tie_stop', 'grace', 'chord_seq', 'measure_idx', 'beat_in_bar'],
  analysis_run: ['run_id', 'score_id', 'engine', 'engine_version', 'params_json', 'params_hash',
    'input_hash', 'status', 'n_events', 'n_slices'],
  bass_event: ['bass_event_id', 'score_id', 'seq', 'measure_idx', 'beat_in_bar', 'onset_q', 'dur_q',
    'note_id', 'midi', 'local_tonic_pc', 'mode', 'degree', 'interval_semi', 'interval_dia', 'direction',
    'metric_weight', 'metric_bucket', 'moto', 'figure', 'figure_kind', 'figure_extended',
    'figures_within_json', 'cadence_context', 'clef', 'canonical_key_strict', 'canonical_key_loose'],
  slice: ['slice_id', 'bass_event_id', 'score_id', 'offset_q', 'voice_id', 'staff', 'note_id', 'midi',
    'interval_semi', 'interval_dia', 'octaves', 'compound', 'quality', 'consonance', 'motion',
    'prev_interval_semi', 'prev_interval_dia', 'dissonance_type', 'prep_json', 'res_json', 'texture', 'imitation_id'],
  ngram: ['score_id', 'n', 'start_seq', 'token', 'bass_seq', 'canonical_key_strict', 'canonical_key_loose'],
};

// Pending items are an audit trail registered outside the build (T6c), not
// pack-derived index content: a stale mirror row must not make build --check
// look nondeterministic.  Packs themselves are still compared bit-for-bit via
// score.content_hash and the frozen tables below.
const PENDING_MIRROR = {
  source: (row) => !String(row.source_id).startsWith('pend_'),
  asset: (row) => !String(row.source_id).startsWith('pend_'),
  locator: (row) => !String(row.locator_id).startsWith('pend_') && row.resolve_state !== 'pending',
};

function dbDigest(db) {
  const hash = crypto.createHash('sha256');
  for (const [table, cols] of Object.entries(DIGEST_TABLES)) {
    const order = cols.map((_, i) => i + 1).join(',');
    const rows = db.prepare(`SELECT ${cols.join(',')} FROM ${table} ORDER BY ${order}`).all();
    const keep = PENDING_MIRROR[table];
    for (const row of rows) {
      if (keep && !keep(row)) continue;
      hash.update(JSON.stringify(cols.map((c) => row[c])));
      hash.update('\n');
    }
  }
  return hash.digest('hex');
}

function collectDrift(errors, code, message, field, stored, recomputed, ref, extra = {}) {
  errors.push({
    code,
    severity: 'error',
    message,
    field,
    stored,
    recomputed,
    ref,
    ...extra,
  });
}

export async function doctorIndex({
  dbPath = path.join(REPO_ROOT, 'data', 'corpus.sqlite'),
  examplesDir = path.join(REPO_ROOT, 'corpus', 'examples'),
  locatorsPath = path.join(REPO_ROOT, 'corpus', 'locators.json'),
  deps = {},
} = {}) {
  const errors = [];
  const warnings = [];
  const checks = [];
  if (!fs.existsSync(dbPath)) {
    throw storeError(INDEX_EMPTY, `index database not found: ${dbPath} (run: node src/cli/corpus.mjs build)`, { dbPath });
  }
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const version = db.prepare('PRAGMA user_version').get().user_version;
    checks.push({ name: 'user_version', ok: version === SCHEMA_USER_VERSION, value: version });
    if (version !== SCHEMA_USER_VERSION) {
      errors.push({ code: 'E_SCHEMA_VERSION', severity: 'error', message: `user_version=${version} != 4` });
    }
    for (const view of ['v_bass_current', 'v_voice', 'v_backlink']) {
      const ok = db.prepare(`SELECT COUNT(*) AS n FROM sqlite_master WHERE type='view' AND name=?`).get(view).n > 0;
      checks.push({ name: `view:${view}`, ok });
      if (!ok) errors.push({ code: 'E_VIEW_MISSING', severity: 'error', message: `missing view ${view}` });
    }
    const fk = db.prepare('PRAGMA foreign_key_check').all();
    checks.push({ name: 'foreign_keys', ok: fk.length === 0, violations: fk.length });
    for (const v of fk) {
      errors.push({ code: 'E_FOREIGN_KEY', severity: 'error', message: `FK violation in ${v.table}`, ref: v.rowid });
    }

    // ---- INV1 figure tri-state -------------------------------------------------
    const figBad = db.prepare(
      `SELECT COUNT(*) AS n FROM bass_event
       WHERE (figure_kind='absent') <> (figure IS NULL)
          OR (figure_kind='placeholder') <> (figure = '')
          OR (figure_kind IN ('single','accidental','compound','extended')) <> (figure IS NOT NULL AND figure <> '')`,
    ).get().n;
    checks.push({ name: 'figure_tristate', ok: figBad === 0, violations: figBad });
    if (figBad > 0) {
      errors.push({ code: 'E_FIGURE_DRIFT', severity: 'error', message: `${figBad} bass_event figure invariants violated` });
    }

    // ---- INV2 bass intervals/degree recomputed from note_event ---------------
    const bassRows = db.prepare(
      `SELECT b.bass_event_id, b.score_id, b.seq, b.midi, b.interval_semi, b.interval_dia,
              b.direction, b.degree, b.local_tonic_pc, b.metric_weight, b.metric_bucket,
              ne.pitch
       FROM bass_event b JOIN note_event ne ON ne.note_id = b.note_id
       ORDER BY b.score_id, b.seq`,
    ).all();
    let bassDrift = 0;
    const byScore = new Map();
    for (const row of bassRows) {
      const list = byScore.get(row.score_id) ?? [];
      list.push(row);
      byScore.set(row.score_id, list);
    }
    for (const list of byScore.values()) {
      for (let i = 0; i < list.length; i += 1) {
        const row = list[i];
        const cur = pitchParts(row.pitch, row.midi);
        if (i === 0) {
          if (row.interval_semi != null || row.interval_dia != null || row.direction != null) {
            collectDrift(errors, INTERVAL_DRIFT,
              `bass_event ${row.bass_event_id}: first event must have no interval_prev`,
              'interval_prev', { semi: row.interval_semi, dia: row.interval_dia }, null, row.bass_event_id);
            bassDrift += 1;
          }
        } else {
          const prev = list[i - 1];
          const prevParts = pitchParts(prev.pitch, prev.midi);
          const rec = signedIntervalOf(prevParts, cur);
          if (row.interval_semi !== rec.semi || row.interval_dia !== rec.dia || row.direction !== rec.direction) {
            collectDrift(errors, INTERVAL_DRIFT,
              `bass_event ${row.bass_event_id}: interval drift`,
              'interval_prev',
              { semi: row.interval_semi, dia: row.interval_dia, direction: row.direction },
              rec, row.bass_event_id);
            bassDrift += 1;
          }
        }
        if (Number.isInteger(row.degree)) {
          const deg = degreeOf(cur, row.local_tonic_pc);
          if (deg !== row.degree) {
            collectDrift(errors, INTERVAL_DRIFT,
              `bass_event ${row.bass_event_id}: degree drift`, 'degree', row.degree, deg, row.bass_event_id);
            bassDrift += 1;
          }
        }
        const bucket = { 1: 0, 0.75: 1, 0.5: 2, 0.25: 3 }[row.metric_weight];
        if (bucket !== row.metric_bucket) {
          collectDrift(errors, INTERVAL_DRIFT,
            `bass_event ${row.bass_event_id}: metric bucket drift`, 'metric_bucket',
            row.metric_bucket, bucket, row.bass_event_id);
          bassDrift += 1;
        }
      }
    }
    checks.push({ name: 'bass_intervals', ok: bassDrift === 0, violations: bassDrift });

    // ---- INV2 slice intervals/consonance (and motion when stored) ------------
    const sliceRows = db.prepare(
      `SELECT s.slice_id, s.score_id, s.bass_event_id, s.interval_semi, s.interval_dia, s.octaves,
              s.compound, s.quality, s.consonance, s.motion, s.voice_id, s.offset_q,
              nu.midi AS upper_midi, nu.pitch AS upper_pitch,
              nb.midi AS bass_midi, b.seq AS bass_seq, b.onset_q AS bass_onset_q, nb.pitch AS bass_pitch
       FROM slice s
       JOIN bass_event b ON b.bass_event_id = s.bass_event_id
       JOIN note_event nb ON nb.note_id = b.note_id
       JOIN note_event nu ON nu.note_id = s.note_id
       ORDER BY s.score_id, s.bass_event_id, s.offset_q, s.voice_id, s.midi`,
    ).all();
    const voiceNotes = db.prepare(
      `SELECT score_id, voice_id, onset_q, midi, pitch FROM note_event
       WHERE is_rest = 0 ORDER BY score_id, voice_id, onset_q, midi`,
    ).all();
    const voiceSeries = new Map();
    for (const n of voiceNotes) {
      const key = `${n.score_id}\u0000${n.voice_id}`;
      const arr = voiceSeries.get(key) ?? [];
      arr.push(n);
      voiceSeries.set(key, arr);
    }
    const bassByScore = new Map();
    for (const row of bassRows) {
      const list = bassByScore.get(row.score_id) ?? [];
      list.push(row);
      bassByScore.set(row.score_id, list);
    }
    let sliceDrift = 0;
    for (const row of sliceRows) {
      // INV2 is defined over the sounding pair, lower pitch first: a slice may
      // cross its bass voice (the upper voice sounds below the bass), and the
      // frozen JSONL interval still describes the simple interval min -> max.
      const bassPart = pitchParts(row.bass_pitch, row.bass_midi);
      const upperPart = pitchParts(row.upper_pitch, row.upper_midi);
      const [lower, upper] = bassPart.midi <= upperPart.midi ? [bassPart, upperPart] : [upperPart, bassPart];
      const rec = intervalOf(lower, upper);
      const ref = row.slice_id;
      if (row.interval_semi !== rec.semi) {
        collectDrift(errors, INTERVAL_DRIFT, `slice ${ref}: interval_semi drift`, 'interval_semi', row.interval_semi, rec.semi, ref);
        sliceDrift += 1;
      }
      if (row.interval_dia !== rec.dia) {
        collectDrift(errors, INTERVAL_DRIFT, `slice ${ref}: interval_dia drift`, 'interval_dia', row.interval_dia, rec.dia, ref);
        sliceDrift += 1;
      }
      if (row.octaves !== rec.octaves) {
        collectDrift(errors, INTERVAL_DRIFT, `slice ${ref}: octaves drift`, 'octaves', row.octaves, rec.octaves, ref);
        sliceDrift += 1;
      }
      if (row.compound !== (rec.compound ? 1 : 0)) {
        collectDrift(errors, INTERVAL_DRIFT, `slice ${ref}: compound drift`, 'compound', row.compound, rec.compound, ref);
        sliceDrift += 1;
      }
      if (rec.quality != null && row.quality !== rec.quality) {
        collectDrift(errors, INTERVAL_DRIFT, `slice ${ref}: quality drift`, 'quality', row.quality, rec.quality, ref);
        sliceDrift += 1;
      }
      if (row.consonance !== rec.consonance) {
        collectDrift(errors, INTERVAL_DRIFT, `slice ${ref}: consonance drift`, 'consonance', row.consonance, rec.consonance, ref);
        sliceDrift += 1;
      }
      if (row.motion != null) {
        const series = voiceSeries.get(`${row.score_id}\u0000${row.voice_id}`) ?? [];
        const absOnset = (row.bass_onset_q ?? 0) + row.offset_q;
        const idx = series.findIndex((n) => n.onset_q === absOnset && n.midi === row.upper_midi);
        const prevUp = idx > 0 ? series[idx - 1] : null;
        const scoreBass = bassByScore.get(row.score_id) ?? [];
        // Motion compares the previous distinct onset against the onset under
        // audit; when that onset belongs to the same bass event the bass is
        // stationary (oblique), not the previous bass event.
        const prevBass = prevUp == null
          ? null
          : scoreBass
            .filter((b) => b.onset_q <= prevUp.onset_q)
            .reduce((best, b) => (best == null || b.onset_q > best.onset_q ? b : best), null);
        const recMotion = prevUp && prevBass
          ? motionOf(prevBass.midi, row.bass_midi, prevUp.midi, row.upper_midi)
          : null;
        if (recMotion != null && recMotion !== row.motion) {
          collectDrift(errors, INTERVAL_DRIFT, `slice ${ref}: motion drift`, 'motion', row.motion, recMotion, ref);
          sliceDrift += 1;
        }
      }
    }
    checks.push({ name: 'slice_intervals', ok: sliceDrift === 0, violations: sliceDrift });

    // ---- cite invariants (INV3/INV4) -----------------------------------------
    const citeRows = db.prepare(
      `SELECT v.bass_event_id, v.score_id, s.kind AS source_kind, s.slug AS source_slug,
              v.locator_id, l.kind AS locator_kind, l.slug AS locator_slug, v.resolve_state
       FROM v_bass_current v
       JOIN score sc ON sc.score_id = v.score_id
       JOIN source s ON s.source_id = sc.source_id
       LEFT JOIN locator l ON l.locator_id = v.locator_id`,
    ).all();
    let citeErrors = 0;
    for (const row of citeRows) {
      if (row.source_kind === 'synthetic') {
        if (row.locator_kind === 'book_page') {
          errors.push({
            code: CITE_NO_SLUG, severity: 'error',
            message: `synthetic example ${row.score_id} carries a book_page locator`,
            ref: row.score_id,
          });
          citeErrors += 1;
        }
        continue;
      }
      if (!row.locator_id) {
        errors.push({
          code: CITE_MISSING, severity: 'error',
          message: `non-synthetic example ${row.score_id} has no locator (INV4)`,
          ref: row.score_id,
        });
        citeErrors += 1;
        continue;
      }
      if (row.locator_kind === 'book_page' && !row.locator_slug) {
        errors.push({
          code: CITE_NO_SLUG, severity: 'error',
          message: `book_page locator without slug on ${row.score_id}`,
          ref: row.locator_id,
        });
        citeErrors += 1;
      }
      if (row.resolve_state !== 'ok') {
        errors.push({
          code: CITE_UNRESOLVED, severity: 'error',
          message: `citation ${row.locator_id} is ${row.resolve_state}`,
          ref: row.locator_id,
        });
        citeErrors += 1;
      }
    }
    checks.push({ name: 'cite_invariants', ok: citeErrors === 0, violations: citeErrors });

    // ---- directory truth vs derived hash -------------------------------------
    if (fs.existsSync(examplesDir)) {
      const expected = new Map();
      for (const id of listDirs(examplesDir)) {
        try {
          const pack = readExamplePackForBuild(path.join(examplesDir, id));
          expected.set(pack.exampleId, pack.contentHash);
        } catch (err) {
          errors.push({
            code: 'E_EVENTS_SHAPE', severity: 'error',
            message: `cannot read pack ${id}: ${err.message}`, ref: id,
          });
        }
      }
      const stored = new Map(
        db.prepare('SELECT example_id, content_hash FROM score').all().map((r) => [r.example_id, r.content_hash]),
      );
      let stale = 0;
      for (const [id, hash] of expected) {
        if (!stored.has(id)) {
          errors.push({ code: 'E_INDEX_STALE', severity: 'error', message: `example ${id} missing from index (run build)`, ref: id });
          stale += 1;
        } else if (stored.get(id) !== hash) {
          errors.push({ code: 'E_INDEX_STALE', severity: 'error', message: `example ${id} content_hash differs from pack (run build)`, ref: id });
          stale += 1;
        }
      }
      for (const id of stored.keys()) {
        if (!expected.has(id)) {
          errors.push({ code: 'E_INDEX_STALE', severity: 'error', message: `example ${id} in index but not on disk`, ref: id });
          stale += 1;
        }
      }
      checks.push({ name: 'pack_hashes', ok: stale === 0, violations: stale });
    } else {
      warnings.push({ code: 'E_EXAMPLES_MISSING', message: `examples directory not found: ${examplesDir}` });
    }

    // ---- pending registry / empty pattern tables ------------------------------
    const pending = db.prepare(`SELECT COUNT(*) AS n FROM locator WHERE resolve_state='pending'`).get().n;
    if (pending > 0) {
      warnings.push({ code: 'W_PENDING', message: `${pending} pending item(s) registered; never returned by search` });
    }
    const hasPattern = db.prepare(`SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name='pattern'`).get().n;
    checks.push({ name: 'no_pattern_tables', ok: hasPattern === 0, pattern_rows: 0, occurrence_rows: 0 });

    const counts = {
      examples: db.prepare('SELECT COUNT(*) AS n FROM score').get().n,
      bass_events: db.prepare('SELECT COUNT(*) AS n FROM bass_event').get().n,
      slices: db.prepare('SELECT COUNT(*) AS n FROM slice').get().n,
      ngrams: db.prepare('SELECT COUNT(*) AS n FROM ngram').get().n,
      locators: db.prepare('SELECT COUNT(*) AS n FROM locator').get().n,
      pending,
      pattern_rows: 0,
      occurrence_rows: 0,
      user_version: version,
      built_at: db.prepare('SELECT MAX(built_at) AS t FROM score').get().t ?? null,
    };
    return { ok: errors.length === 0, errors, warnings, checks, counts };
  } finally {
    db.close();
  }
}

// ---------------------------------------------------------------------------
// build --check: stale detection + deterministic rebuild digest
// ---------------------------------------------------------------------------

export async function checkIndex({
  dbPath = path.join(REPO_ROOT, 'data', 'corpus.sqlite'),
  examplesDir = path.join(REPO_ROOT, 'corpus', 'examples'),
  locatorsPath = path.join(REPO_ROOT, 'corpus', 'locators.json'),
  pendingDir = null,
  deps = {},
} = {}) {
  const errors = [];
  const warnings = [];
  if (!fs.existsSync(dbPath)) {
    return {
      ok: false,
      errors: [{ code: INDEX_EMPTY, message: `index database not found: ${dbPath} (run build)` }],
      warnings,
      index_hash: null,
      db_index_hash: null,
    };
  }
  const expected = new Map();
  if (fs.existsSync(examplesDir)) {
    for (const id of listDirs(examplesDir)) {
      const pack = readExamplePackForBuild(path.join(examplesDir, id));
      expected.set(pack.exampleId, pack.contentHash);
    }
  }
  const expectedHash = hashExampleHashes(expected);
  const db = new DatabaseSync(dbPath, { readOnly: true });
  let dbHash;
  let digestBefore;
  try {
    const stored = new Map(
      db.prepare('SELECT example_id, content_hash FROM score').all()
        .map((r) => [r.example_id, r.content_hash]),
    );
    dbHash = hashExampleHashes(stored);
    const pendingInDb = db.prepare(
      "SELECT locator_id FROM locator WHERE resolve_state = 'pending' ORDER BY locator_id",
    ).all().map((r) => r.locator_id);
    if (pendingDir) {
      const registry = new Set(
        listPending(pendingDir).flatMap((item) => [`pend_loc_${item.pending_id}`, `pend_loc_${item.pendingId}`]),
      );
      const extra = pendingInDb.filter((id) => !registry.has(id));
      if (extra.length) {
        warnings.push({
          code: 'W_PENDING_MIRROR',
          message: `${extra.length} pending mirror row(s) in DB no longer in registry (run build to refresh): ${extra.join(', ')}`,
        });
      }
    }
    if (expectedHash !== dbHash) {
      const ids = new Set([...expected.keys(), ...stored.keys()]);
      for (const id of ids) {
        if (expected.get(id) !== stored.get(id)) {
          errors.push({
            code: 'E_INDEX_STALE',
            message: `example ${id}: ${stored.has(id) ? 'content_hash differs' : 'missing from index'}; run build`,
            ref: id,
          });
        }
      }
    }
    digestBefore = dbDigest(db);
  } finally {
    db.close();
  }

  const tmpDb = path.join(os.tmpdir(), `corpus-check-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.sqlite`);
  try {
    await buildIndex({ examplesDir, locatorsPath, dbPath: tmpDb, pendingDir, deps });
    const rebuilt = new DatabaseSync(tmpDb, { readOnly: true });
    let digestAfter;
    try {
      digestAfter = dbDigest(rebuilt);
    } finally {
      rebuilt.close();
    }
    if (digestBefore !== digestAfter) {
      errors.push({
        code: 'E_INDEX_NONDETERMINISTIC',
        message: 'rebuild digest differs from stored index (directory packs changed or builder not deterministic)',
        before: digestBefore,
        after: digestAfter,
      });
    }
  } catch (err) {
    errors.push({ code: err.code ?? 'E_REBUILD_FAILED', message: `rebuild failed: ${err.message}` });
  } finally {
    rmDbFiles(tmpDb);
  }
  return {
    ok: errors.length === 0,
    errors,
    warnings,
    index_hash: expectedHash,
    db_index_hash: dbHash,
    rebuild_digest: digestBefore,
  };
}
