// Fake in-memory Index implementing the FROZEN §5 surface for unit tests.
// It never touches SQLite; it builds n-gram postings with the real tokensOf() so the
// recall path is exercised end-to-end against hand-built fixtures.

import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { tokensOf } from '../../../src/core/ngram.mjs';

const FIXTURE_DIR = path.dirname(fileURLToPath(import.meta.url));

function readJsonl(file) {
  return readFileSync(file, 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line));
}

function parseExample(file, exampleId) {
  const lines = readJsonl(file);
  const meta = lines.find((line) => line.type === 'meta') || { example_id: exampleId };
  const events = lines.filter((line) => line.type === 'bass_event');
  const slices = lines.filter((line) => line.type === 'slice');
  events.sort((a, b) => a.seq - b.seq);
  const slicesByEvent = new Map();
  for (const slice of slices) {
    if (!slicesByEvent.has(slice.bass_event_id)) slicesByEvent.set(slice.bass_event_id, []);
    slicesByEvent.get(slice.bass_event_id).push(slice);
  }
  return {
    exampleId: meta.example_id ?? exampleId,
    meta,
    events,
    slices,
    slicesByEvent,
    cite: meta.cite ?? null,
    synthetic: Boolean(meta.synthetic),
  };
}

export function loadFixtures(dir = FIXTURE_DIR) {
  const files = readdirSync(dir).filter((name) => name.endsWith('.jsonl'));
  const byId = new Map();
  for (const name of files) {
    const full = path.join(dir, name);
    const lines = readJsonl(full);
    const meta = lines.find((line) => line.type === 'meta');
    const exampleId = meta ? meta.example_id : name.replace(/\.jsonl$/, '');
    byId.set(exampleId, parseExample(full, exampleId));
  }
  return byId;
}

/**
 * createFakeIndex({ patches }) -> frozen Index-like object for tests.
 * patches: { [exampleId]: { cite?, synthetic? } } lets a test simulate a missing or
 * broken citation without editing fixture files.
 */
export function createFakeIndex({ dir = FIXTURE_DIR, patches = {} } = {}) {
  const fixtures = loadFixtures(dir);
  const calls = { getExample: 0, getNgramPostings: 0 };

  const events = [];
  const postings = new Map(); // n -> Map(token -> Set(exampleId))
  const groups = new Map(); // strict key -> [exampleId]

  for (const pack of fixtures.values()) {
    const patch = patches[pack.exampleId] || {};
    const synthetic = patch.synthetic === undefined ? pack.synthetic : patch.synthetic;
    const cite = patch.cite === undefined ? pack.cite : patch.cite;
    pack.synthetic = synthetic;
    pack.cite = cite;
    if (pack.events.length > 0) {
      const strict = pack.events[0].canonical_key_strict;
      if (!groups.has(strict)) groups.set(strict, []);
      groups.get(strict).push(pack.exampleId);
    }
    for (const event of pack.events) {
      events.push({
        score_id: pack.meta.collection ?? 'demo',
        seq: event.seq,
        bass_key_strict: event.canonical_key_strict,
        canonical_key_loose: event.canonical_key_loose,
        example_id: pack.exampleId,
        tonic_pc: event.local_tonic_pc ?? 0,
        mode: event.mode ?? 'major',
      });
    }
    for (const token of tokensOf(pack.events)) {
      const n = token.n;
      if (!postings.has(n)) postings.set(n, new Map());
      const byToken = postings.get(n);
      if (!byToken.has(token.token)) byToken.set(token.token, new Set());
      byToken.get(token.token).add(pack.exampleId);
    }
  }

  const index = {
    getAllBassEvents() {
      return events.map((row) => ({ ...row }));
    },
    getCanonicalGroups() {
      const map = new Map();
      for (const [key, ids] of groups) map.set(key, ids.slice());
      return map;
    },
    getNgramPostings(n, token) {
      calls.getNgramPostings += 1;
      const byToken = postings.get(n);
      if (!byToken) return [];
      const ids = byToken.get(token);
      // 与 §5 冻结 Index 同形：返回行对象而不是裸 id
      return ids ? [...ids].map((example_id) => ({ example_id, start_seq: 0, end_seq: 2 })) : [];
    },
    getExample(exampleId) {
      calls.getExample += 1;
      const pack = fixtures.get(exampleId);
      if (!pack) return null;
      return {
        exampleId: pack.exampleId,
        meta: pack.meta,
        events: pack.events,
        slices: pack.slices,
        slicesByEvent: pack.slicesByEvent,
        cite: pack.cite,
        synthetic: pack.synthetic,
      };
    },
    getAllEventsForExample(exampleId) {
      const pack = fixtures.get(exampleId);
      return pack ? pack.events : [];
    },
    getNeighbors(exampleId) {
      return { left: null, right: null, exampleId };
    },
    health() {
      return { ok: true, examples: fixtures.size, events: events.length, calls: { ...calls } };
    },
    close() {},
    // test helpers (not part of the frozen interface)
    _calls: calls,
    _fixtures: fixtures,
    _exampleIds: () => [...fixtures.keys()].sort(),
  };
  return index;
}
