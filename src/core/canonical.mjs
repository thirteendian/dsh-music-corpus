/**
 * canonical.mjs — whole-example bass canonical key (CONTRACT v0.2 §4.4).
 *
 * The key is sequence-level: it is attached to every bass_event row for
 * de-duplication, but it only has meaning for "whole query == whole example".
 * Subsequence lookups must NOT use exact canonical matching.
 *
 * Frozen properties exercised by T2b:
 *   - transposition by any interval (and octave displacement) leaves both the
 *     strict and the loose key byte-identical;
 *   - strict includes simple signed Δsemi, Δdia, metric bucket, dur_q and
 *     beat position (both quantised to 1/4);
 *   - loose includes only degree and Δdia.
 */

import { createHash } from 'node:crypto';
import { letterIndex, parsePitch } from './pitch.mjs';
import { metricBucket } from './intervals.mjs';

const MODES = new Set(['strict', 'loose']);
const CLAMP = Object.freeze({
  deltaSemi: 11, // simple signed semitone step
  deltaDia: 6, // simple signed letter step
  bucket: 3,
  durationQuarter: 255,
  beatQuarter: 255,
});
const WIDTH = 3; // fixed-width magnitude, fits every clamp above
const EPSILON = 1e-9;

const MAJOR_FALLBACK = Object.freeze([
  { pc: 0, degree: 1 }, { pc: 2, degree: 2 }, { pc: 4, degree: 3 },
  { pc: 5, degree: 4 }, { pc: 7, degree: 5 }, { pc: 9, degree: 6 },
  { pc: 11, degree: 7 },
]);
const MINOR_FALLBACK = Object.freeze([
  { pc: 0, degree: 1 }, { pc: 2, degree: 2 }, { pc: 3, degree: 3 },
  { pc: 5, degree: 4 }, { pc: 7, degree: 5 }, { pc: 8, degree: 6 },
  { pc: 10, degree: 7 }, { pc: 11, degree: 7 },
]);

function canonicalError(message, detail) {
  const err = new Error(`E_CANONICAL: ${message}`);
  err.code = 'E_CANONICAL';
  if (detail !== undefined) err.detail = detail;
  return err;
}

/**
 * Reduce a signed integer to its octave-equivalent simple value while keeping
 * the sign (direction).  +14 → +2, -14 → -2, +12 → 0, -7 → -7.
 */
function simpleSigned(value, modulus) {
  if (!Number.isInteger(value)) {
    throw canonicalError(`expected integer, got ${String(value)}`, { value });
  }
  if (value >= 0) return value % modulus;
  return -((-value) % modulus);
}

function mod(value, modulus) {
  return ((value % modulus) + modulus) % modulus;
}

function clamp(value, limit) {
  if (value > limit) return limit;
  if (value < -limit) return -limit;
  return value;
}

function quantiseQuarter(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.round(value * 4);
}

function fallbackDegree(event, mode) {
  const midi = event.midi;
  const tonic = Number.isInteger(event.local_tonic_pc) ? event.local_tonic_pc : 0;
  const pc = mod(midi - tonic, 12);
  const table = mode === 'minor' ? MINOR_FALLBACK : MAJOR_FALLBACK;
  let degree = 1;
  for (const row of table) {
    if (row.pc <= pc) degree = row.degree;
  }
  return degree;
}

function degreeOf(event, mode) {
  if (event.degree !== undefined && event.degree !== null) {
    if (!Number.isInteger(event.degree) || event.degree < 1 || event.degree > 7) {
      throw canonicalError(`bass_event.degree must be 1..7, got ${String(event.degree)}`, {
        degree: event.degree,
      });
    }
    return event.degree;
  }
  return fallbackDegree(event, mode);
}

function deltaSemiOf(event, previous) {
  if (!previous) return 0;
  if (event.interval_prev && Number.isInteger(event.interval_prev.semi)) {
    return simpleSigned(event.interval_prev.semi, 12);
  }
  return simpleSigned(event.midi - previous.midi, 12);
}

function deltaDiaOf(event, previous) {
  if (!previous) return 0;
  if (event.interval_prev && Number.isInteger(event.interval_prev.dia)) {
    return simpleSigned(event.interval_prev.dia, 7);
  }
  if (typeof event.note === 'string' && typeof previous.note === 'string') {
    const to = parsePitch(event.note);
    const from = parsePitch(previous.note);
    const exact = (to.octave - from.octave) * 7 + letterIndex(to) - letterIndex(from);
    return simpleSigned(exact, 7);
  }
  return 0;
}

function bucketOf(event) {
  if (event.metric_bucket !== undefined && event.metric_bucket !== null) {
    if (!Number.isInteger(event.metric_bucket) || event.metric_bucket < 0 || event.metric_bucket > 3) {
      throw canonicalError(
        `bass_event.metric_bucket must be 0..3, got ${String(event.metric_bucket)}`,
        { metric_bucket: event.metric_bucket },
      );
    }
    return event.metric_bucket;
  }
  if (typeof event.metric_weight === 'number') return metricBucket(event.metric_weight);
  return 0;
}

function beatOf(event) {
  if (typeof event.beat === 'number') return quantiseQuarter(event.beat);
  if (typeof event.beat_in_bar === 'number') return quantiseQuarter(event.beat_in_bar);
  return 0;
}

function encode(values) {
  return values
    .map((value) => {
      const sign = value < 0 ? '-' : '+';
      return `${sign}${String(Math.abs(value)).padStart(WIDTH, '0')}`;
    })
    .join(',');
}

function sha1(text) {
  return `sha1:${createHash('sha1').update(Buffer.from(text, 'utf8')).digest('hex')}`;
}

/**
 * canonicalBassKey(events, { mode })
 * events is the full bass_event sequence of one example (any order is treated
 * as the given sequence order; callers pass seq order). Returns 'sha1:<hex>'.
 */
export function canonicalBassKey(events, options = {}) {
  if (!Array.isArray(events)) throw canonicalError('events must be an array');
  const mode = options.mode === undefined ? 'strict' : options.mode;
  if (!MODES.has(mode)) {
    throw canonicalError(`mode must be 'strict' or 'loose', got ${String(mode)}`, { mode });
  }

  const values = [];
  let previous = null;
  events.forEach((event, index) => {
    if (!event || typeof event !== 'object') {
      throw canonicalError(`events[${index}] must be an object`, { index });
    }
    if (!Number.isInteger(event.midi) || event.midi < 0 || event.midi > 127) {
      throw canonicalError(`events[${index}].midi must be an integer 0..127`, {
        index,
        midi: event.midi,
      });
    }
    const deltaSemi = clamp(deltaSemiOf(event, previous), CLAMP.deltaSemi);
    const deltaDia = clamp(deltaDiaOf(event, previous), CLAMP.deltaDia);
    const degree = degreeOf(event, mode);

    if (mode === 'loose') {
      values.push(degree, deltaDia);
    } else {
      values.push(
        deltaSemi,
        deltaDia,
        clamp(bucketOf(event), CLAMP.bucket),
        clamp(quantiseQuarter(event.dur_q), CLAMP.durationQuarter),
        clamp(beatOf(event), CLAMP.beatQuarter),
      );
    }
    previous = event;
  });

  // Zero-length sequences still get a deterministic key (sha1 of empty input).
  return sha1(encode(values));
}

/** number[] — raw MIDI bass sequence, for debugging and alignment display. */
export function bassSequence(events) {
  if (!Array.isArray(events)) throw canonicalError('events must be an array');
  return events.map((event, index) => {
    if (!event || !Number.isInteger(event.midi) || event.midi < 0 || event.midi > 127) {
      throw canonicalError(`events[${index}].midi must be an integer 0..127`, { index });
    }
    return event.midi;
  });
}
