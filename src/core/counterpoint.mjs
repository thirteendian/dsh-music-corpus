// Bass-sequence alignment + per-position counterpoint summary (CONTRACT v0.2 §4.8, §7.3).
//
// This module only sees the frozen Index surface (§5): getAllBassEvents/getExample.
// It never imports node:sqlite or store.mjs.
//
// Alignment cost (CONTRACT §5): 1.0·|Δsemi|/12 + 0.5·|Δdia|/7 + 0.3·|Δdur|/4 + 0.2·|Δbucket|/3.
// The query shape is `{ bass: number[], upper?: number[] }` (bare midi), i.e. it carries
// no spelling, no durations and no metric positions. Therefore, for query-vs-example
// alignment, Δdur and Δbucket are unobservable and contribute 0; Δdia is compared against
// the example's stored Δdia using a best-effort spelling guess for the query. For
// note-to-note cost we compare *transitions* (query interval vs example interval), which
// makes the cost transposition-invariant, matching canonical.mjs semantics.
// This is reported as an interface issue in the task delivery.

import { guessDiatonicDelta } from './ngram.mjs';

const EPS = 1e-9;
const EVIDENCE_MAX_STEP_COST = 0.15; // descriptive-evidence gate for counterpointAt (not frozen by §5)

function isInt(value) {
  return Number.isInteger(value);
}

function midiOf(event) {
  return event && isInt(event.midi) ? event.midi : null;
}

function tauFor(length) {
  return Math.max(2, Math.round(0.15 * length));
}

export function midiToName(midi) {
  if (!isInt(midi) || midi < 0 || midi > 127) return null;
  const names = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  return `${names[midi % 12]}${Math.floor(midi / 12) - 1}`;
}

/**
 * Normalize/validate a query object. `upper` is optional; when its length differs from
 * bass it is echoed but cannot constrain intervals (§4.8: "upper 与 bass 等长时同时约束音程").
 */
export function normalizeQuery(query) {
  if (!query || typeof query !== 'object' || Array.isArray(query)) {
    throw { code: 'E_BAD_REQUEST', message: 'query must be an object { bass, upper? }' };
  }
  const bass = query.bass;
  if (!Array.isArray(bass) || bass.length === 0) {
    throw { code: 'E_BAD_REQUEST', message: 'query.bass must be a non-empty midi array' };
  }
  for (const note of bass) {
    if (!isInt(note) || note < 0 || note > 127) {
      throw { code: 'E_BAD_REQUEST', message: `query.bass contains an invalid midi value: ${String(note)}` };
    }
  }
  let upper = null;
  if (query.upper !== undefined && query.upper !== null) {
    if (!Array.isArray(query.upper)) {
      throw { code: 'E_BAD_REQUEST', message: 'query.upper must be a midi array when provided' };
    }
    for (const note of query.upper) {
      if (!isInt(note) || note < 0 || note > 127) {
        throw { code: 'E_BAD_REQUEST', message: `query.upper contains an invalid midi value: ${String(note)}` };
      }
    }
    upper = query.upper.slice();
  }
  return { bass: bass.slice(), upper };
}

/**
 * Note-to-note cost for matching query index `qi` to example event `ej`, given the
 * example event `ep` matched by the previous query note. First note is a free
 * transposition anchor (cost 0).
 */
function pairCost(bass, qi, events, ej, ep) {
  if (qi === 0) return 0;
  const qDelta = bass[qi] - bass[qi - 1];
  const eDelta = midiOf(events[ej]) - midiOf(events[ep]);
  const dSemi = Math.abs(qDelta - eDelta);
  const qDia = guessDiatonicDelta(qDelta);
  const eDia = events[ej] && events[ej].interval_prev && isInt(events[ej].interval_prev.dia)
    ? events[ej].interval_prev.dia
    : guessDiatonicDelta(eDelta);
  const dDia = Math.abs(qDia - eDia);
  // Δdur / Δbucket: query carries no duration or metric position -> 0.
  return dSemi / 12 + (0.5 * dDia) / 7;
}

/**
 * Weighted DP alignment of a query midi sequence to one example's bass events.
 * Returns { alignment, total, mean, tau, gapCost } where alignment has exactly
 * query.length entries: { q_index, bass_seq, cost }. Unmatched positions have
 * bass_seq=null and cost=tau+1 (CONTRACT §5).
 */
export function alignBassToEvents(bass, events, options = {}) {
  if (!Array.isArray(bass) || bass.length === 0) {
    throw { code: 'E_BAD_REQUEST', message: 'alignBassToEvents: bass must be a non-empty array' };
  }
  const evs = Array.isArray(events) ? events : [];
  const penalizeMatch = typeof options.penalizeMatch === 'function' ? options.penalizeMatch : null;
  const m = bass.length;
  const k = evs.length;
  const tau = tauFor(m);
  const gapCost = tau + 1;
  const result = (alignment, total) => ({
    alignment,
    total,
    mean: total / m,
    tau,
    gapCost,
  });

  if (k === 0) {
    return result(
      bass.map((_, i) => ({ q_index: i, bass_seq: null, cost: gapCost })),
      m * gapCost,
    );
  }

  // M[i][j]: query note i (1-based) matched to example event j (0-based), all
  // previous query notes matched monotonically. Mp stores the previous event index.
  const M = Array.from({ length: m + 1 }, () => new Array(k).fill(Infinity));
  const Mp = Array.from({ length: m + 1 }, () => new Array(k).fill(-1));
  for (let j = 0; j < k; j += 1) M[1][j] = penalizeMatch ? penalizeMatch(0, evs[j]) : 0;
  for (let i = 2; i <= m; i += 1) {
    for (let j = 1; j < k; j += 1) {
      let best = Infinity;
      let bestP = -1;
      for (let p = 0; p < j; p += 1) {
        if (!Number.isFinite(M[i - 1][p])) continue;
        const cost = M[i - 1][p] + pairCost(bass, i - 1, evs, j, p)
          + (penalizeMatch ? penalizeMatch(i - 1, evs[j]) : 0);
        if (cost < best - EPS) {
          best = cost;
          bestP = p;
        }
      }
      M[i][j] = best;
      Mp[i][j] = bestP;
    }
  }

  // P[i][j]: query notes 1..i aligned within example events 0..j-1; a query note may
  // stay unmatched (cost gapCost) when the example has no corresponding event.
  const P = Array.from({ length: m + 1 }, () => new Array(k + 1).fill(Infinity));
  const choice = Array.from({ length: m + 1 }, () => new Array(k + 1).fill(null));
  for (let j = 0; j <= k; j += 1) P[0][j] = 0;
  for (let i = 1; i <= m; i += 1) {
    P[i][0] = i * gapCost;
    choice[i][0] = 'skipQ';
    for (let j = 1; j <= k; j += 1) {
      let best = Number.isFinite(M[i][j - 1]) ? M[i][j - 1] : Infinity;
      let pick = best === Infinity ? null : 'match';
      const skipE = P[i][j - 1];
      if (skipE < best - EPS) {
        best = skipE;
        pick = 'skipE';
      }
      const skipQ = P[i - 1][j] + gapCost;
      if (skipQ < best - EPS) {
        best = skipQ;
        pick = 'skipQ';
      }
      P[i][j] = best;
      choice[i][j] = pick;
    }
  }

  // Backtrack. `match` chains are reconstructed through Mp; the chain is pure matches
  // because M only ever extends matched prefixes.
  const alignment = new Array(m);
  let i = m;
  let j = k;
  while (i > 0) {
    if (j === 0) {
      for (let t = i; t >= 1; t -= 1) alignment[t - 1] = { q_index: t - 1, bass_seq: null, cost: gapCost };
      break;
    }
    const pick = choice[i][j];
    if (pick === 'skipE') {
      j -= 1;
    } else if (pick === 'skipQ' || pick === null) {
      if (pick === 'skipQ') {
        alignment[i - 1] = { q_index: i - 1, bass_seq: null, cost: gapCost };
        i -= 1;
        continue;
      }
      // Defensive: should not happen for reachable states.
      alignment[i - 1] = { q_index: i - 1, bass_seq: null, cost: gapCost };
      i -= 1;
    } else {
      let chainI = i;
      let chainJ = j - 1;
      while (chainI >= 1) {
        const ev = evs[chainJ];
        const seq = ev && isInt(ev.seq) ? ev.seq : chainJ;
        const cost = chainI === 1 ? 0 : pairCost(bass, chainI - 1, evs, chainJ, Mp[chainI][chainJ]);
        alignment[chainI - 1] = { q_index: chainI - 1, bass_seq: seq, cost };
        if (chainI === 1) break;
        chainJ = Mp[chainI][chainJ];
        chainI -= 1;
      }
      break;
    }
  }
  for (let t = 0; t < m; t += 1) {
    if (!alignment[t]) alignment[t] = { q_index: t, bass_seq: null, cost: gapCost };
  }
  alignment.sort((a, b) => a.q_index - b.q_index);
  return result(alignment, P[m][k]);
}

function eventsOfExample(index, exampleId) {
  const pack = index.getExample(exampleId);
  if (!pack) throw { code: 'E_NOT_FOUND', message: `example not found: ${exampleId}` };
  const events = Array.isArray(pack.events) ? pack.events : index.getAllEventsForExample(exampleId);
  if (!Array.isArray(events)) throw { code: 'E_INTERNAL', message: `example has no events: ${exampleId}` };
  return { pack, events };
}

/**
 * alignOne(index, query, exampleId) -> [{ qIndex, bassSeq, cost }]
 * Length always equals query.bass.length (CONTRACT §4.8).
 */
export function alignOne(index, query, exampleId) {
  const normalized = normalizeQuery(query);
  const { events } = eventsOfExample(index, exampleId);
  const { alignment } = alignBassToEvents(normalized.bass, events);
  return alignment.map((entry) => ({
    qIndex: entry.q_index,
    bassSeq: entry.bass_seq,
    cost: entry.cost,
  }));
}

/**
 * Citation fail-closed (INV4 / L3):
 * - synthetic examples must NOT carry a book cite; they are returned with cite=null.
 * - non-synthetic examples need a resolvable machine cite `[[slug#pN]]`; otherwise
 *   E_CITE_MISSING / E_CITE_UNRESOLVED — never emit a hit without provenance.
 */
export function citeOrThrow(pack) {
  const synthetic = Boolean(pack && pack.synthetic);
  const cite = pack ? pack.cite : null;
  if (synthetic) {
    if (cite && typeof cite.text === 'string' && cite.text.trim() !== '') {
      throw {
        code: 'E_CITE_MISSING',
        message: `synthetic example ${pack.exampleId ?? ''} must not carry a book citation`,
      };
    }
    return null;
  }
  if (!cite || typeof cite.text !== 'string' || cite.text.trim() === '') {
    throw { code: 'E_CITE_MISSING', message: `example ${pack && pack.exampleId ? pack.exampleId : '?'} has no resolvable citation` };
  }
  if (cite.resolve_state && cite.resolve_state !== 'ok') {
    throw {
      code: 'E_CITE_UNRESOLVED',
      message: `citation ${cite.text} is not resolved (state=${cite.resolve_state})`,
    };
  }
  if (!/^\[\[[^\]\s#]+#p\d+\]\]$/.test(cite.text)) {
    throw { code: 'E_CITE_UNRESOLVED', message: `citation is not machine form [[slug#pN]]: ${cite.text}` };
  }
  return {
    text: cite.text,
    slug: cite.slug ?? null,
    book_page: cite.book_page ?? null,
    pdf_page: cite.pdf_page ?? null,
    anchor_label: cite.anchor_label ?? null,
  };
}

export function slicesForEvent(pack, event) {
  const map = pack.slicesByEvent;
  if (!map) return [];
  const keys = [];
  if (event && event.id !== undefined) keys.push(event.id);
  if (event && isInt(event.seq)) keys.push(event.seq);
  if (event) keys.push(`b${event.seq}`);
  for (const key of keys) {
    if (typeof map.get === 'function') {
      const value = map.get(key);
      if (Array.isArray(value)) return value;
    } else if (map && typeof map === 'object' && Array.isArray(map[key])) {
      return map[key];
    }
  }
  if (Array.isArray(pack.slices)) {
    return pack.slices.filter((slice) => slice && event && (slice.bass_event_id === event.id || slice.bass_event_seq === event.seq));
  }
  return [];
}

function num(value, fallback = null) {
  return Number.isFinite(value) ? value : fallback;
}

function sliceInterval(slice) {
  const iv = slice && slice.interval && typeof slice.interval === 'object' ? slice.interval : {};
  const semitones = num(iv.semitones, num(slice && slice.interval_semi));
  const diatonic = num(iv.diatonic, num(slice && slice.interval_dia));
  const quality = iv.quality ?? (slice && slice.quality) ?? null;
  const consonance = (slice && slice.consonance) ?? null;
  return { semitones, diatonic, quality, consonance };
}

function pushCount(map, key, factory) {
  let entry = map.get(key);
  if (!entry) {
    entry = factory();
    map.set(key, entry);
  }
  return entry;
}

function uniqueAgreed(values) {
  const set = new Set(values.filter((v) => v !== undefined && v !== null));
  return set.size === 1 ? [...set][0] : null;
}

/**
 * counterpointAt(index, query) -> §7.3 output.
 * Descriptive counts only: no inference, no "usually", and positions with zero upper-voice
 * samples are reported as insufficient instead of a fabricated interval.
 */
export function counterpointAt(index, query) {
  const normalized = normalizeQuery(query);
  const bass = normalized.bass;
  const m = bass.length;

  const rows = typeof index.getAllBassEvents === 'function' ? index.getAllBassEvents() : [];
  const exampleIds = [...new Set((Array.isArray(rows) ? rows : []).map((row) => row && row.example_id))].sort();

  const included = [];
  for (const exampleId of exampleIds) {
    if (exampleId === undefined || exampleId === null) continue;
    const pack = index.getExample(exampleId);
    if (!pack) continue;
    const events = Array.isArray(pack.events) ? pack.events : [];
    if (events.length === 0) continue;
    const result = alignBassToEvents(bass, events);
    // Evidence gate: every query position needs a real counterpart and each local match
    // must be tight; otherwise the example is not evidence for *this* bass sequence.
    const everyMatched = result.alignment.every((entry) => entry.bass_seq !== null);
    const everyTight = result.alignment.every((entry) => entry.cost <= EVIDENCE_MAX_STEP_COST + EPS);
    if (!everyMatched || !everyTight) continue;
    const cite = citeOrThrow(pack);
    included.push({ pack, events, alignment: result.alignment, cite });
  }

  const eventBySeq = new Map();
  for (const item of included) {
    for (const event of item.events) {
      if (event && isInt(event.seq)) eventBySeq.set(`${item.pack.exampleId}\u0000${event.seq}`, event);
    }
  }

  const samplesByPosition = Array.from({ length: m }, () => []);
  for (const item of included) {
    for (const entry of item.alignment) {
      const event = eventBySeq.get(`${item.pack.exampleId}\u0000${entry.bass_seq}`)
        || item.events.find((ev) => ev && ev.seq === entry.bass_seq);
      if (!event) continue;
      samplesByPosition[entry.q_index].push({
        exampleId: item.pack.exampleId,
        synthetic: Boolean(item.pack.synthetic),
        event,
        slices: slicesForEvent(item.pack, event),
      });
    }
  }

  const positions = [];
  const insufficient = [];
  for (let qIndex = 0; qIndex < m; qIndex += 1) {
    const samples = samplesByPosition[qIndex];
    const intervalCounts = new Map();
    const figureCounts = new Map();
    const motionCounts = new Map();

    for (const sample of samples) {
      const event = sample.event;
      if (event && event.figure !== undefined && event.figure !== null) {
        const text = String(event.figure);
        const entry = pushCount(figureCounts, text, () => ({ text, n: 0 }));
        entry.n += 1;
      }
      for (const slice of sample.slices) {
        const interval = sliceInterval(slice);
        if (!isInt(interval.semitones) && !Number.isFinite(interval.semitones)) continue;
        const key = `${interval.semitones}|${interval.diatonic}|${interval.quality}|${interval.consonance}`;
        const entry = pushCount(intervalCounts, key, () => ({
          semitones: interval.semitones,
          diatonic: interval.diatonic,
          quality: interval.quality,
          consonance: interval.consonance,
          n: 0,
          n_examples: 0,
          refs: [],
          examples: new Set(),
          refKeys: new Set(),
        }));
        entry.n += 1;
        entry.examples.add(sample.exampleId);
        const bassEventId = event && event.id !== undefined ? event.id : `b${event && event.seq}`;
        const refKey = `${sample.exampleId}\u0000${bassEventId}`;
        if (!entry.refKeys.has(refKey)) {
          entry.refKeys.add(refKey);
          entry.refs.push({ example_id: sample.exampleId, bass_event_id: bassEventId });
        }
        const motion = slice && slice.motion;
        if (typeof motion === 'string' && motion !== '') {
          const motionEntry = pushCount(motionCounts, motion, () => ({ kind: motion, n: 0 }));
          motionEntry.n += 1;
        }
      }
    }

    const intervals = [...intervalCounts.values()]
      .map((entry) => ({
        semitones: entry.semitones,
        diatonic: entry.diatonic,
        quality: entry.quality,
        consonance: entry.consonance,
        n: entry.n,
        n_examples: entry.examples.size,
        refs: entry.refs,
      }))
      .sort((a, b) => (b.n - a.n) || (a.semitones - b.semitones) || (a.diatonic - b.diatonic));

    const figures = [...figureCounts.values()].sort((a, b) => (b.n - a.n) || a.text.localeCompare(b.text));
    const motions = [...motionCounts.values()].sort((a, b) => (b.n - a.n) || a.kind.localeCompare(b.kind));

    const figureAgreement = uniqueAgreed(samples.map((sample) => (sample.event && sample.event.figure !== undefined ? sample.event.figure : null)));
    const kindAgreement = uniqueAgreed(samples.map((sample) => (sample.event && sample.event.figure_kind !== undefined ? sample.event.figure_kind : null)));
    const degreeAgreement = uniqueAgreed(samples.map((sample) => (sample.event && sample.event.degree !== undefined ? sample.event.degree : null)));

    positions.push({
      q_index: qIndex,
      bass: {
        name: midiToName(bass[qIndex]),
        degree: degreeAgreement,
        figure: figureAgreement,
        figure_kind: kindAgreement,
      },
      intervals,
      figures,
      motions,
    });

    if (intervals.length === 0) {
      insufficient.push({
        q_index: qIndex,
        reason: '无样本（0 个例子在此位置有上方音）',
      });
    }
  }

  return {
    query: {
      bass: bass.map((midi) => midiToName(midi)),
      upper: normalized.upper ? normalized.upper.map((midi) => midiToName(midi)) : null,
    },
    n: m,
    n_examples: included.length,
    positions,
    insufficient,
    examples: included
      .map((item) => ({ example_id: item.pack.exampleId, synthetic: Boolean(item.pack.synthetic) }))
      .sort((a, b) => a.example_id.localeCompare(b.example_id)),
  };
}
