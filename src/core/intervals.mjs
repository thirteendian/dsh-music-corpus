/**
 * intervals.mjs — interval quality / consonance / direction / motion / metre
 * (CONTRACT v0.2 §4.2). Pure functions, no I/O.
 *
 * Interval = { semitones: 0..11, diatonic: 0..8, octaves: int,
 *              compound: boolean, quality: 'P'|'M'|'m'|'A'|'d' }
 *
 * Quality is uniquely determined by (simple semitones, simple diatonic
 * degree).  The contract freezes the semitone→quality values of the natural
 * diatonic intervals (0:P, 1:m, 2:M, 3:m, 4:M, 5:P, 6:d, 7:P, 8:m, 9:M, 10:m,
 * 11:M); this implementation additionally uses the letter-degree argument to
 * distinguish the 25 simple spellings (A4 vs d5, d2 vs P1, ...), which T2
 * requires as "25 种简单音程".  Every value in the frozen table is reproduced
 * for its natural degree.
 */

import { letterIndex } from './pitch.mjs';

// Indexed by simple letter degree: index 1 = second (2), 2 = third (4), …
// index 6 = seventh (11).  Unison/octave are handled separately.
const MAJOR_SEMITONES = Object.freeze([0, 2, 4, 5, 7, 9, 11]);
const PERFECT_DEGREES = new Set([0, 3, 4, 7]); // unison, fourth, fifth, octave
const CONSONANCE = Object.freeze({
  perfect: new Set([0, 7]),
  imperfect: new Set([3, 4, 8, 9]),
  dissonant: new Set([1, 2, 5, 6, 10, 11]),
});
const EPSILON = 1e-9;

function intervalError(message, detail) {
  const err = new Error(`E_INTERVAL: ${message}`);
  err.code = 'E_INTERVAL';
  if (detail !== undefined) err.detail = detail;
  return err;
}

function metricError(message, detail) {
  const err = new Error(`E_METRIC: ${message}`);
  err.code = 'E_METRIC';
  if (detail !== undefined) err.detail = detail;
  return err;
}

function requireMidi(value, name) {
  if (!Number.isInteger(value) || value < 0 || value > 127) {
    throw intervalError(`${name} must be an integer MIDI note 0..127, got ${String(value)}`, {
      [name]: value,
    });
  }
  return value;
}

function requireNumber(value, name) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw intervalError(`${name} must be a finite number, got ${String(value)}`);
  }
  return value;
}

function normalizeDiatonicDegree(diatonic) {
  if (!Number.isInteger(diatonic) || diatonic < 0 || diatonic > 8) {
    throw intervalError(`diatonic degree out of range (0..8): ${String(diatonic)}`, { diatonic });
  }
  // A generic size of 8 is an octave-plus-second; its quality class is that
  // of a second.  (intervalBetween itself only emits 0..7.)
  return diatonic === 8 ? 1 : diatonic;
}

/**
 * qualityOf(semitones, diatonic) — 25 simple interval spellings.
 * Throws E_INTERVAL for out-of-range arguments or impossible combinations.
 */
export function qualityOf(semitones, diatonic) {
  if (!Number.isInteger(semitones) || semitones < 0 || semitones > 11) {
    throw intervalError(`simple semitones out of range (0..11): ${String(semitones)}`, {
      semitones,
    });
  }
  const degree = normalizeDiatonicDegree(diatonic);

  // Unison and octave are perfect-class but the octave is one generic step
  // above the seventh, so handle them explicitly instead of the major table.
  if (degree === 0 || degree === 7) {
    if (semitones === 0) return 'P';
    if (semitones === 1) return 'A';
    if (degree === 7 && semitones === 11) return 'd';
    if (degree === 0 && semitones === 11) return 'd';
    throw intervalError(
      `no ${degree === 0 ? 'unison' : 'octave'} spelling for semitones ${semitones}`,
      { semitones, diatonic },
    );
  }

  const perfectClass = PERFECT_DEGREES.has(degree);
  const base = MAJOR_SEMITONES[degree];
  let alteration = semitones - base;
  // A seventh with a small simple semitone value (e.g. A7 = 12 semitones,
  // simple 0) wraps back into the same octave.
  if (alteration < -2) alteration += 12;

  if (perfectClass) {
    if (alteration === 0) return 'P';
    if (alteration === 1) return 'A';
    if (alteration === -1) return 'd';
  } else {
    if (alteration === 0) return 'M';
    if (alteration === -1) return 'm';
    if (alteration === 1) return 'A';
    if (alteration === -2) return 'd';
  }
  throw intervalError(
    `no quality for semitones ${semitones} / diatonic ${diatonic}`,
    { semitones, diatonic },
  );
}

/**
 * intervalBetween(lowerMidi, lowerStep, upperMidi, upperStep)
 * Lower → upper interval, simple semitones + simple letter degree + octaves.
 * The caller guarantees upper is at/above lower; descending input throws.
 */
export function intervalBetween(lowerMidi, lowerStep, upperMidi, upperStep) {
  requireMidi(lowerMidi, 'lowerMidi');
  requireMidi(upperMidi, 'upperMidi');
  if (upperMidi < lowerMidi) {
    throw intervalError(
      `intervalBetween expects upper >= lower, got ${lowerMidi} -> ${upperMidi}`,
      { lowerMidi, upperMidi },
    );
  }
  const lowerIndex = letterIndex({ step: lowerStep });
  const upperIndex = letterIndex({ step: upperStep });

  const rawSemitones = upperMidi - lowerMidi;
  const octaves = Math.floor(rawSemitones / 12);
  const semitones = rawSemitones - 12 * octaves;

  let diatonic = (upperIndex - lowerIndex + 7) % 7;
  // Same letter across one or more octaves is a compound octave, not a
  // unison.  C4→C5 has simple semitones 0 but diatonic degree 7.
  if (diatonic === 0 && octaves > 0) diatonic = 7;

  const quality = qualityOf(semitones, diatonic);
  return { semitones, diatonic, octaves, compound: octaves > 0, quality };
}

/** 'perfect' for 0/7, 'imperfect' for 3/4/8/9, 'dissonant' otherwise (P4 included). */
export function consonanceOf(interval) {
  const semitones = typeof interval === 'number' ? interval : interval && interval.semitones;
  if (!Number.isInteger(semitones) || semitones < 0 || semitones > 11) {
    throw intervalError(`interval semitones out of range (0..11): ${String(semitones)}`, {
      interval,
    });
  }
  if (CONSONANCE.perfect.has(semitones)) return 'perfect';
  if (CONSONANCE.imperfect.has(semitones)) return 'imperfect';
  return 'dissonant';
}

/**
 * signedInterval(prevMidi, prevStep, midi, step) → { semi, dia, direction }.
 * `semi` is the exact signed semitone difference; `dia` is the signed simple
 * letter degree (C→G down = −3), direction is derived from `semi`.
 */
export function signedInterval(prevMidi, prevStep, midi, step) {
  requireMidi(prevMidi, 'prevMidi');
  requireMidi(midi, 'midi');
  const prevIndex = letterIndex({ step: prevStep });
  const index = letterIndex({ step: step });

  const semi = midi - prevMidi;
  const direction = semi > 0 ? 'up' : semi < 0 ? 'down' : 'same';
  let dia = index - prevIndex;
  if (direction === 'same') {
    dia = 0;
  } else if (direction === 'up' && dia < 0) {
    dia += 7;
  } else if (direction === 'down' && dia > 0) {
    dia -= 7;
  }
  return { semi, dia, direction };
}

/**
 * motionOf({ bassPrevMidi, bassMidi, upPrevMidi, upMidi })
 * → 'parallel' | 'similar' | 'contrary' | 'oblique' | null.
 * null when a previous pitch is unavailable (no previous slice) or nothing
 * moves at all.
 */
export function motionOf({ bassPrevMidi, bassMidi, upPrevMidi, upMidi } = {}) {
  const values = [bassPrevMidi, bassMidi, upPrevMidi, upMidi];
  if (!values.every((v) => typeof v === 'number' && Number.isFinite(v))) return null;

  const bassDelta = bassMidi - bassPrevMidi;
  const upperDelta = upMidi - upPrevMidi;
  if (bassDelta === 0 && upperDelta === 0) return null;
  if (bassDelta === 0 || upperDelta === 0) return 'oblique';
  if (Math.sign(bassDelta) === Math.sign(upperDelta)) {
    return bassDelta === upperDelta ? 'parallel' : 'similar';
  }
  return 'contrary';
}

/**
 * metricWeight(beatInBar, beatsPerBar) → 1.0 | 0.75 | 0.5 | 0.25.
 * beatInBar is 1-based (1.0 = bar downbeat).  The four frozen weights map
 * to: downbeat / secondary strong beat (half-bar of even metres) / other
 * beat / sub-beat.
 */
export function metricWeight(beatInBar, beatsPerBar) {
  requireNumber(beatInBar, 'beatInBar');
  if (!Number.isInteger(beatsPerBar) || beatsPerBar <= 0) {
    throw metricError(`beatsPerBar must be a positive integer, got ${String(beatsPerBar)}`, {
      beatsPerBar,
    });
  }
  if (beatInBar < 1 - EPSILON || beatInBar > beatsPerBar + 1 + EPSILON) {
    throw metricError(
      `beatInBar out of range for ${beatsPerBar} beats: ${String(beatInBar)}`,
      { beatInBar, beatsPerBar },
    );
  }

  const position = beatInBar;
  const rounded = Math.round(position);
  if (Math.abs(position - rounded) > EPSILON) return 0.25;

  const beat = position === 0 ? 0 : rounded;
  if (beat === 1) return 1.0;
  if (beat === beatsPerBar + 1) return 1.0; // next bar downbeat
  if (beatsPerBar % 2 === 0 && beat === beatsPerBar / 2 + 1) return 0.75;
  return 0.5;
}

/** 1.0→0, 0.75→1, 0.5→2, 0.25→3. */
export function metricBucket(weight) {
  requireNumber(weight, 'weight');
  if (Math.abs(weight - 1.0) < EPSILON) return 0;
  if (Math.abs(weight - 0.75) < EPSILON) return 1;
  if (Math.abs(weight - 0.5) < EPSILON) return 2;
  if (Math.abs(weight - 0.25) < EPSILON) return 3;
  throw metricError(`metric weight must be one of 1.0/0.75/0.5/0.25, got ${String(weight)}`, {
    weight,
  });
}
