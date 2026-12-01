/**
 * pitch.mjs — pitch spelling / MIDI conversion (CONTRACT v0.2 §4.1).
 *
 * Pure functions, no I/O. A Pitch is:
 *   { step: 'A'..'G', alter: -2..2, octave: 0..9, midi: 0..127, name: 'C#4' }
 *
 * Helmholtz-unrelated fixed convention: C4 = 60 (as in the frozen example
 * "note":"C4","midi":60 in CONTRACT §2.2).
 */

const LETTERS = 'CDEFGAB';
const LETTER_BASE_PC = Object.freeze({ C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 });
const SHARP_SPELLINGS = Object.freeze([
  ['C', 0], ['C', 1], ['D', 0], ['D', 1], ['E', 0], ['F', 0],
  ['F', 1], ['G', 0], ['G', 1], ['A', 0], ['A', 1], ['B', 0],
]);

const ACCIDENTAL_VALUE = Object.freeze({
  '#': 1, '♯': 1, b: -1, '♭': -1,
});

function pitchError(message, input) {
  const err = new Error(`E_PITCH: ${message}`);
  err.code = 'E_PITCH';
  if (input !== undefined) err.input = input;
  return err;
}

function requireStep(step, input) {
  if (typeof step !== 'string' || step.length === 0) {
    throw pitchError(`invalid pitch step: ${String(step)}`, input);
  }
  const normalized = step[0].toUpperCase();
  const index = LETTERS.indexOf(normalized);
  if (index === -1) throw pitchError(`invalid pitch step: ${String(step)}`, input);
  return normalized;
}

function requireAlter(alter, input) {
  if (!Number.isInteger(alter) || alter < -2 || alter > 2) {
    throw pitchError(`accidental out of range (-2..2): ${String(alter)}`, input);
  }
  return alter;
}

function requireOctave(octave, input) {
  if (!Number.isInteger(octave) || octave < 0 || octave > 9) {
    throw pitchError(`octave out of range (0..9): ${String(octave)}`, input);
  }
  return octave;
}

function midiFrom(step, alter, octave, input) {
  const midi = 12 * (octave + 1) + LETTER_BASE_PC[step] + alter;
  if (!Number.isInteger(midi) || midi < 0 || midi > 127) {
    throw pitchError(
      `pitch ${step}${alter > 0 ? '#'.repeat(alter) : 'b'.repeat(-alter)}${octave} is outside MIDI 0..127`,
      input,
    );
  }
  return midi;
}

/** 'C' → 0 … 'B' → 6. Accepts a Pitch or a letter string. */
export function letterIndex(p) {
  const step = typeof p === 'string' ? requireStep(p.trim(), p) : requireStep(p && p.step, p);
  return LETTERS.indexOf(step);
}

/** Parse 'C#4' | 'Bb2' | 'C' (octaveless pitches default to octave 4). */
export function parsePitch(text) {
  if (typeof text !== 'string') throw pitchError('pitch text must be a string', text);
  const value = text.trim();
  const match = /^([A-Ga-g])([#♯b♭]*)([0-9])?$/.exec(value);
  if (!match) throw pitchError(`invalid pitch text: ${JSON.stringify(text)}`, text);

  const step = match[1].toUpperCase();
  let alter = 0;
  for (const ch of match[2]) {
    const delta = ACCIDENTAL_VALUE[ch];
    if (delta === undefined) throw pitchError(`invalid accidental: ${ch}`, text);
    alter += delta;
  }
  requireAlter(alter, text);
  const octave = match[3] === undefined ? 4 : Number(match[3]);
  requireOctave(octave, text);
  const midi = midiFrom(step, alter, octave, text);
  return { step, alter, octave, midi, name: nameFrom(step, alter, octave) };
}

function nameFrom(step, alter, octave) {
  const accidental = alter > 0 ? '#'.repeat(alter) : 'b'.repeat(-alter);
  return `${step}${accidental}${octave}`;
}

/** Pitch → spelled name ('C#4', 'Bb2'). */
export function pitchName(p) {
  if (!p || typeof p !== 'object') throw pitchError('pitchName expects a Pitch object', p);
  const step = requireStep(p.step, p);
  const alter = requireAlter(p.alter, p);
  const octave = requireOctave(p.octave, p);
  return nameFrom(step, alter, octave);
}

/** Pitch → MIDI number. Recomputed from step/alter/octave (never trusts p.midi). */
export function midiOf(p) {
  if (!p || typeof p !== 'object') throw pitchError('midiOf expects a Pitch object', p);
  const step = requireStep(p.step, p);
  const alter = requireAlter(p.alter, p);
  const octave = requireOctave(p.octave, p);
  return midiFrom(step, alter, octave, p);
}

/**
 * MIDI → Pitch. Display/test helper only; parsing never goes through it.
 * `spellingHint` may be a note name ('Db'), a Pitch, or { step, alter }.
 * Without a hint, sharps are used.
 *
 * The frozen Pitch range is octave 0..9, so MIDI 0..11 (C-1..B-1) has no
 * representable Pitch and throws E_PITCH.
 */
export function pitchFromMidi(midi, spellingHint) {
  if (!Number.isInteger(midi) || midi < 0 || midi > 127) {
    throw pitchError(`MIDI note out of range (0..127): ${String(midi)}`, midi);
  }

  let step;
  let alter;
  if (spellingHint === undefined || spellingHint === null) {
    [step, alter] = SHARP_SPELLINGS[((midi % 12) + 12) % 12];
  } else if (typeof spellingHint === 'string') {
    const text = spellingHint.trim();
    const match = /^([A-Ga-g])([#♯b♭]*)(?:[0-9])?$/.exec(text);
    if (!match) throw pitchError(`invalid spelling hint: ${JSON.stringify(spellingHint)}`, spellingHint);
    step = match[1].toUpperCase();
    alter = 0;
    for (const ch of match[2]) alter += ACCIDENTAL_VALUE[ch];
    requireAlter(alter, spellingHint);
  } else if (typeof spellingHint === 'object') {
    step = requireStep(spellingHint.step, spellingHint);
    alter = spellingHint.alter === undefined ? 0 : requireAlter(spellingHint.alter, spellingHint);
  } else {
    throw pitchError(`invalid spelling hint: ${String(spellingHint)}`, spellingHint);
  }

  const pitchClass = LETTER_BASE_PC[step] + alter;
  const octave = Math.floor((midi - pitchClass) / 12) - 1;
  if (!Number.isInteger(octave) || octave < 0 || octave > 9) {
    throw pitchError(`MIDI ${midi} cannot be represented with octave 0..9`, midi);
  }
  const candidate = 12 * (octave + 1) + pitchClass;
  if (candidate !== midi) {
    throw pitchError(
      `spelling hint ${spellingHint} does not match MIDI ${midi}`,
      spellingHint,
    );
  }
  return { step, alter, octave, midi, name: nameFrom(step, alter, octave) };
}
