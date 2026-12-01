import test from 'node:test';
import assert from 'node:assert/strict';

import {
  parsePitch,
  pitchName,
  midiOf,
  letterIndex,
  pitchFromMidi,
} from '../../src/core/pitch.mjs';

function codeOf(fn) {
  try {
    fn();
  } catch (err) {
    return err.code;
  }
  return null;
}

test('parsePitch: common spellings', () => {
  assert.deepEqual(parsePitch('C#4'), { step: 'C', alter: 1, octave: 4, midi: 61, name: 'C#4' });
  assert.deepEqual(parsePitch('Bb2'), { step: 'B', alter: -1, octave: 2, midi: 46, name: 'Bb2' });
  assert.deepEqual(parsePitch('C'), { step: 'C', alter: 0, octave: 4, midi: 60, name: 'C4' });
  assert.deepEqual(parsePitch('Dbb3'), { step: 'D', alter: -2, octave: 3, midi: 48, name: 'Dbb3' });
  assert.equal(parsePitch('C♯4').midi, 61);
  assert.equal(parsePitch('D♭4').midi, 61);
  assert.equal(parsePitch('  g3  ').midi, 55);
});

test('parsePitch: MIDI boundaries', () => {
  assert.equal(parsePitch('C0').midi, 12);
  assert.equal(parsePitch('G9').midi, 127);
});

test('parsePitch: invalid input throws E_PITCH', () => {
  for (const bad of ['H4', 'C10', 'C#-1', 'C###4', 'Cbbb4', 'B9', '', 'C#4x']) {
    assert.equal(codeOf(() => parsePitch(bad)), 'E_PITCH', `expected E_PITCH for ${JSON.stringify(bad)}`);
  }
  assert.equal(codeOf(() => parsePitch(null)), 'E_PITCH');
});

test('pitchName / midiOf round-trip', () => {
  for (const text of ['C0', 'C#4', 'Bb2', 'Dbb3', 'G9', 'F##5']) {
    const pitch = parsePitch(text);
    assert.equal(pitchName(pitch), pitch.name);
    assert.equal(midiOf(pitch), pitch.midi);
  }
  assert.equal(pitchName({ step: 'C', alter: 0, octave: 4 }), 'C4');
});

test('letterIndex covers C..B and rejects junk', () => {
  assert.equal(letterIndex({ step: 'C' }), 0);
  assert.equal(letterIndex({ step: 'B' }), 6);
  assert.equal(letterIndex('F'), 3);
  assert.equal(codeOf(() => letterIndex('H')), 'E_PITCH');
  assert.equal(codeOf(() => letterIndex({})), 'E_PITCH');
});

test('pitchFromMidi: default sharps and spelling hints', () => {
  assert.equal(pitchFromMidi(61).name, 'C#4');
  assert.equal(pitchFromMidi(61, 'Db').name, 'Db4');
  assert.equal(pitchFromMidi(61, { step: 'C', alter: 1 }).name, 'C#4');
  assert.equal(pitchFromMidi(60, 'C').name, 'C4');
  assert.equal(pitchFromMidi(12).name, 'C0');
  assert.equal(pitchFromMidi(127).name, 'G9');
  assert.equal(pitchFromMidi(59).name, 'B3');
  assert.equal(pitchFromMidi(60, 'B#').name, 'B#3');
  assert.equal(pitchFromMidi(59, 'Cb').name, 'Cb4');
});

test('pitchFromMidi: invalid MIDI / mismatched hint throws E_PITCH', () => {
  assert.equal(codeOf(() => pitchFromMidi(-1)), 'E_PITCH');
  assert.equal(codeOf(() => pitchFromMidi(128)), 'E_PITCH');
  // MIDI 0..11 is C-1..B-1, below the frozen Pitch octave range 0..9.
  assert.equal(codeOf(() => pitchFromMidi(0)), 'E_PITCH');
  assert.equal(codeOf(() => pitchFromMidi(11)), 'E_PITCH');
  assert.equal(codeOf(() => pitchFromMidi(61, 'C')), 'E_PITCH');
  assert.equal(codeOf(() => pitchFromMidi(61, 'H')), 'E_PITCH');
});
