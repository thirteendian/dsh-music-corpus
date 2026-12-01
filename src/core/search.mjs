// Low-level n-gram recall + weighted-DP search over the frozen Index surface (§4.8/§5).
// Only imports core modules; never node:sqlite or store.mjs.
//
// Interface notes (reported back to the contract owner):
// - query shape is `{ bass: number[], upper?: number[] }` (bare MIDI, no spelling,
//   durations or metric positions), so §5's canonical_key_strict/loose sha1 cannot be
//   recomputed for a query. `canonical` is therefore derived structurally: same length
//   plus identical adjacent-semi sequence => exact; same length plus identical adjacent
//   semi intervals mod 12 => approx. See delivery notes.

import { tokensOf, guessDiatonicDelta } from './ngram.mjs';
import {
  normalizeQuery,
  alignBassToEvents,
  citeOrThrow,
  slicesForEvent,
  midiToName,
} from './counterpoint.mjs';

const EPS = 1e-9;
const NGRAM_NS = [6, 5, 4, 3];
const MAX_CANDIDATES = 200;

function isInt(value) {
  return Number.isInteger(value);
}

function firstTokenN(token) {
  if (typeof token !== 'string') return null;
  const head = token.split(';')[0];
  if (head === '') return null;
  const n = head.split(',').length + 1;
  return n >= 3 && n <= 6 ? n : null;
}

function pseudoEvents(bass) {
  return bass.map((midi, index) => {
    const delta = index === 0 ? 0 : midi - bass[index - 1];
    return {
      midi,
      seq: index,
      dur_q: 1,
      metric_bucket: 0,
      interval_prev: index === 0 ? null : { semi: delta, dia: guessDiatonicDelta(delta) },
    };
  });
}

function queryTransitions(bass) {
  const deltas = [];
  for (let i = 1; i < bass.length; i += 1) deltas.push(bass[i] - bass[i - 1]);
  return deltas;
}

/**
 * Structural canonical tier (§4.4 semantics adapted to a spelling-less query).
 * 'exact'  : same length + identical adjacent semitone sequence (pure transposition)
 * 'approx' : same length + identical adjacent semitone sequence modulo 12
 * 'none'   : otherwise (subsequence / different shape, incl. different lengths)
 */
export function classifyCanonical(bass, exampleEvents) {
  if (!Array.isArray(bass) || !Array.isArray(exampleEvents)) return 'none';
  if (exampleEvents.length !== bass.length || bass.length < 2) return 'none';
  const exampleMidis = exampleEvents.map((event) => (event && isInt(event.midi) ? event.midi : null));
  if (exampleMidis.some((midi) => midi === null)) return 'none';
  const qDeltas = queryTransitions(bass);
  const eDeltas = queryTransitions(exampleMidis);
  let exact = true;
  let approx = true;
  for (let i = 0; i < qDeltas.length; i += 1) {
    if (qDeltas[i] !== eDeltas[i]) exact = false;
    if (((qDeltas[i] % 12) + 12) % 12 !== ((eDeltas[i] % 12) + 12) % 12) approx = false;
  }
  if (exact) return 'exact';
  if (approx) return 'approx';
  return 'none';
}

function intervalMatchesQuery(pack, event, qIndex, query) {
  if (!query.upper) return true;
  const expected = query.upper[qIndex] - query.bass[qIndex];
  const slices = slicesForEvent(pack, event);
  if (slices.length === 0) return false;
  const normalizedExpected = ((expected % 12) + 12) % 12;
  return slices.some((slice) => {
    const semi = slice && slice.interval ? slice.interval.semitones : null;
    return Number.isFinite(semi) && (((semi % 12) + 12) % 12) === normalizedExpected;
  });
}

function postingExampleId(entry) {
  // §5 冻结：getNgramPostings(n, token) → [{ example_id, start_seq, end_seq }]。
  // 兼容只返回 id 字符串的轻量 Index 实现，但绝不把整行对象塞进候选集合。
  if (typeof entry === 'string') return entry === '' ? null : entry;
  if (entry && typeof entry === 'object' && typeof entry.example_id === 'string') return entry.example_id;
  return null;
}

function recallCandidates(index, bass) {
  const queryEvents = pseudoEvents(bass);
  const queryTokens = tokensOf(queryEvents);
  const lengths = new Set(queryTokens.map((token) => firstTokenN(token.token)).filter(Boolean));
  if (lengths.size === 0 && bass.length >= 3) lengths.add(Math.min(3, bass.length));

  const candidates = new Set();
  if (lengths.size > 0 && typeof index.getNgramPostings === 'function') {
    const sortedLengths = [...lengths].sort((a, b) => b - a);
    const longTokens = queryTokens.filter((token) => firstTokenN(token.token) === sortedLengths[0]);
    const shortLength = sortedLengths.find((length) => length < sortedLengths[0]) ?? null;
    const shortTokens = shortLength
      ? queryTokens.filter((token) => firstTokenN(token.token) === shortLength)
      : [];
    const postings = shortLength && shortTokens.length > 0
      ? [...longTokens, ...shortTokens]
      : longTokens;
    for (const token of postings) {
      const rows = index.getNgramPostings(firstTokenN(token.token), token.token);
      if (rows && typeof rows[Symbol.iterator] === 'function') {
        for (const row of rows) {
          const exampleId = postingExampleId(row);
          if (exampleId !== null) candidates.add(exampleId);
        }
      }
    }
  }

  if (candidates.size === 0) {
    // Frozen-index gap: query tokens use bucket=0 and best-effort dia, which may not hit
    // real postings. Fall back to the full event scan (bounded by MAX_CANDIDATES).
    const rows = typeof index.getAllBassEvents === 'function' ? index.getAllBassEvents() : [];
    for (const row of Array.isArray(rows) ? rows : []) {
      if (row && row.example_id !== undefined) candidates.add(row.example_id);
    }
  }
  return [...candidates].sort().slice(0, MAX_CANDIDATES);
}

function exampleEventMap(events) {
  const map = new Map();
  for (const event of events) {
    if (event && isInt(event.seq)) map.set(event.seq, event);
  }
  return map;
}

function makeHit(index, exampleId, normalized, tier) {
  const pack = index.getExample(exampleId);
  if (!pack) throw { code: 'E_INTERNAL', message: `example not found: ${exampleId}` };
  const events = Array.isArray(pack.events) ? pack.events : index.getAllEventsForExample(exampleId);
  if (!Array.isArray(events) || events.length === 0) return null;
  const upperActive = Boolean(normalized.upper && normalized.upper.length === normalized.bass.length);
  const result = alignBassToEvents(normalized.bass, events, {
    // §4.8: upper 与 bass 等长时同时约束音程。把“该位置是否有相符的上方音程”计入 DP，
    // 否则并列最优的对齐会先落到没有 slice 的事件上，仅靠事后再筛会误杀例子。
    penalizeMatch: upperActive
      ? (qIndex, event) => (intervalMatchesQuery(pack, event, qIndex, normalized) ? 0 : 100)
      : null,
  });
  const perLength = result.mean;
  if (perLength > result.tau + EPS) return null;
  if (!upperSatisfiedSafe(pack, events, result.alignment, normalized)) return null;
  const cite = citeOrThrow(pack); // fail-closed: no hit without resolvable provenance
  const bySeq = exampleEventMap(events);
  const alignment = result.alignment.map((entry) => {
    const event = entry.bass_seq === null ? null : bySeq.get(entry.bass_seq);
    return {
      q_index: entry.q_index,
      bass_seq: entry.bass_seq,
      cost: Number(entry.cost.toFixed(6)),
      midi: event && isInt(event.midi) ? event.midi : null,
      note: event && typeof event.note === 'string' ? event.note : null,
    };
  });
  return {
    example_id: exampleId,
    canonical: tier,
    match: tier === 'exact' ? 'exact_canonical' : tier === 'approx' ? 'approx_canonical' : 'approximate',
    cost: Number(perLength.toFixed(6)),
    alignment,
    synthetic: Boolean(pack.synthetic),
    cite,
    meta: pack.meta ? { key: pack.meta.key ?? null, time: pack.meta.time ?? null } : null,
    key: `[${normalized.bass.map((midi) => midiToName(midi)).join(' ')}]`,
  };
}

function upperSatisfiedSafe(pack, events, alignment, normalized) {
  if (!normalized.upper) return true;
  if (normalized.upper.length !== normalized.bass.length) return true; // 长度不同不约束
  const bySeq = exampleEventMap(events);
  for (const entry of alignment) {
    if (entry.bass_seq === null) return false;
    const event = bySeq.get(entry.bass_seq);
    if (!event) return false;
    if (!intervalMatchesQuery(pack, event, entry.q_index, normalized)) return false;
  }
  return true;
}

function sortHits(a, b) {
  const rank = { exact: 0, approx: 1, none: 2 };
  return (rank[a.canonical] - rank[b.canonical])
    || (a.cost - b.cost)
    || (gapCount(a.alignment) - gapCount(b.alignment))
    || a.example_id.localeCompare(b.example_id);
}

function gapCount(alignment) {
  return alignment.filter((entry) => entry.bass_seq === null).length;
}

/**
 * searchBass(index, query, opts) -> hits sorted exact_canonical -> approx_canonical ->
 * approximate (§5). maxHits default 5, includeSynthetic default true.
 */
export function searchBass(index, query, opts) {
  const options = opts || {};
  const maxHits = options.maxHits === undefined ? 5 : options.maxHits;
  if (!isInt(maxHits) || maxHits < 1) {
    throw { code: 'E_BAD_REQUEST', message: 'maxHits must be a positive integer' };
  }
  const includeSynthetic = options.includeSynthetic === undefined ? true : options.includeSynthetic;
  if (typeof includeSynthetic !== 'boolean') {
    throw { code: 'E_BAD_REQUEST', message: 'includeSynthetic must be a boolean' };
  }
  if (!index || typeof index.getExample !== 'function') {
    throw { code: 'E_INTERNAL', message: 'searchBass requires a frozen Index instance' };
  }
  const normalized = normalizeQuery(query);

  // Recall pass (examples that share the query's bass n-grams; plus postings fallback).
  const candidates = recallCandidates(index, normalized.bass);
  const hits = [];
  for (const exampleId of candidates) {
    const pack = index.getExample(exampleId);
    if (!pack) continue;
    if (!includeSynthetic && pack.synthetic) continue;
    const events = Array.isArray(pack.events) ? pack.events : index.getAllEventsForExample(exampleId);
    if (!Array.isArray(events) || events.length === 0) continue;
    const tier = classifyCanonical(normalized.bass, events);
    const hit = makeHit(index, exampleId, normalized, tier);
    if (hit) hits.push(hit);
  }

  // The recall pass is an optimization only: top hits whose n-grams were lost to the
  // bucket=0/dia gap must still be findable. Fill from a full scan until maxHits.
  if (hits.length < maxHits && typeof index.getAllBassEvents === 'function') {
    const seen = new Set(hits.map((hit) => hit.example_id));
    const rows = index.getAllBassEvents();
    const allIds = [...new Set((Array.isArray(rows) ? rows : []).map((row) => row && row.example_id))]
      .filter((id) => id !== undefined && id !== null)
      .sort()
      .slice(0, MAX_CANDIDATES);
    for (const exampleId of allIds) {
      if (hits.length >= maxHits) break;
      if (seen.has(exampleId)) continue;
      const pack = index.getExample(exampleId);
      if (!pack) continue;
      if (!includeSynthetic && pack.synthetic) continue;
      const events = Array.isArray(pack.events) ? pack.events : index.getAllEventsForExample(exampleId);
      if (!Array.isArray(events) || events.length === 0) continue;
      const tier = classifyCanonical(normalized.bass, events);
      const hit = makeHit(index, exampleId, normalized, tier);
      if (hit) {
        hits.push(hit);
        seen.add(exampleId);
      }
    }
  }

  hits.sort(sortHits);
  return hits.slice(0, maxHits).map((hit) => {
    const result = { ...hit };
    result.alignment = hit.alignment.map((entry) => ({
      q_index: entry.q_index,
      bass_seq: entry.bass_seq,
      cost: entry.cost,
    }));
    return result;
  });
}

// Re-exported so `import { searchBass, counterpointAt } from './search.mjs'` works.
export { counterpointAt } from './counterpoint.mjs';
