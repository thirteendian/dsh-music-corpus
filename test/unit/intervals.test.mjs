import test from 'node:test';
import assert from 'node:assert/strict';

import {
  qualityOf,
  intervalBetween,
  consonanceOf,
  signedInterval,
  motionOf,
  metricWeight,
  metricBucket,
} from '../../src/core/intervals.mjs';

function codeOf(fn) {
  try {
    fn();
  } catch (err) {
    return err.code;
  }
  return null;
}

test('qualityOf: 25 simple intervals (T2)', () => {
  const cases = [
    // [semitones, diatonic, quality]
    [0, 0, 'P'], // P1
    [1, 0, 'A'], // A1
    [0, 1, 'd'], // d2
    [1, 1, 'm'], // m2
    [2, 1, 'M'], // M2
    [3, 1, 'A'], // A2
    [2, 2, 'd'], // d3
    [3, 2, 'm'], // m3
    [4, 2, 'M'], // M3
    [5, 2, 'A'], // A3
    [4, 3, 'd'], // d4
    [5, 3, 'P'], // P4
    [6, 3, 'A'], // A4
    [6, 4, 'd'], // d5
    [7, 4, 'P'], // P5
    [8, 4, 'A'], // A5
    [7, 5, 'd'], // d6
    [8, 5, 'm'], // m6
    [9, 5, 'M'], // M6
    [10, 5, 'A'], // A6
    [9, 6, 'd'], // d7
    [10, 6, 'm'], // m7
    [11, 6, 'M'], // M7
    [0, 7, 'P'], // P8
    [1, 7, 'A'], // A8
  ];
  assert.equal(cases.length, 25);
  for (const [semitones, diatonic, expected] of cases) {
    assert.equal(
      qualityOf(semitones, diatonic),
      expected,
      `qualityOf(${semitones}, ${diatonic})`,
    );
  }
});

test('qualityOf: diminished octave and compound-degree 8 alias', () => {
  assert.equal(qualityOf(11, 7), 'd'); // d8
  assert.equal(qualityOf(2, 8), 'M'); // octave + 2nd reads as a 2nd
});

test('qualityOf: out-of-range / impossible combinations throw E_INTERVAL', () => {
  for (const [semitones, diatonic] of [
    [-1, 0],
    [12, 0],
    [5, -1],
    [5, 9],
    [0, 2], // no diminished third with 0 simple semitones
    [11, 1], // no 11-semitone second
  ]) {
    assert.equal(
      codeOf(() => qualityOf(semitones, diatonic)),
      'E_INTERVAL',
      `qualityOf(${semitones}, ${diatonic}) should throw`,
    );
  }
});

test('consonanceOf: frozen table for all 12 simple semitones', () => {
  const expected = [
    'perfect', 'dissonant', 'dissonant', 'imperfect', 'imperfect', 'dissonant',
    'dissonant', 'perfect', 'imperfect', 'imperfect', 'dissonant', 'dissonant',
  ];
  for (let semitones = 0; semitones <= 11; semitones += 1) {
    assert.equal(
      consonanceOf({ semitones, diatonic: 0 }),
      expected[semitones],
      `consonanceOf semitones=${semitones}`,
    );
  }
  // P4 above the bass is dissonant in the frozen table.
  assert.equal(consonanceOf({ semitones: 5, diatonic: 3, quality: 'P' }), 'dissonant');
  assert.equal(consonanceOf(7), 'perfect');
  assert.equal(codeOf(() => consonanceOf({ semitones: 12 })), 'E_INTERVAL');
});

test('intervalBetween: simple, compound and octave cases', () => {
  assert.deepEqual(intervalBetween(60, 'C', 64, 'E'), {
    semitones: 4, diatonic: 2, octaves: 0, compound: false, quality: 'M',
  });
  assert.deepEqual(intervalBetween(60, 'C', 65, 'F'), {
    semitones: 5, diatonic: 3, octaves: 0, compound: false, quality: 'P',
  });
  assert.deepEqual(intervalBetween(60, 'C', 72, 'C'), {
    semitones: 0, diatonic: 7, octaves: 1, compound: true, quality: 'P',
  });
  assert.deepEqual(intervalBetween(43, 'G', 60, 'C'), {
    semitones: 5, diatonic: 3, octaves: 1, compound: true, quality: 'P',
  });
  assert.deepEqual(intervalBetween(60, 'C', 73, 'C#'), {
    semitones: 1, diatonic: 7, octaves: 1, compound: true, quality: 'A',
  });
  assert.equal(intervalBetween(60, 'C', 71, 'B').quality, 'M');
  assert.equal(intervalBetween(62, 'D', 72, 'C').quality, 'm');
  assert.equal(intervalBetween(60, 'C', 61, 'C#').quality, 'A');
});

test('intervalBetween: QA regression F3→G#3 is an augmented second', () => {
  assert.deepEqual(intervalBetween(53, 'F', 56, 'G'), {
    semitones: 3, diatonic: 1, octaves: 0, compound: false, quality: 'A',
  });
  // Neighbouring spellings of the same letter pair stay correct.
  assert.equal(intervalBetween(53, 'F', 55, 'G').quality, 'M');
  assert.equal(intervalBetween(53, 'F', 54, 'G').quality, 'm');
});

test('intervalBetween: descending input throws E_INTERVAL', () => {
  assert.equal(codeOf(() => intervalBetween(64, 'E', 60, 'C')), 'E_INTERVAL');
  assert.equal(codeOf(() => intervalBetween(128, 'C', 130, 'C')), 'E_INTERVAL');
});

test('signedInterval: sign and letter degree', () => {
  assert.deepEqual(signedInterval(60, 'C', 67, 'G'), { semi: 7, dia: 4, direction: 'up' });
  assert.deepEqual(signedInterval(60, 'C', 56, 'G'), { semi: -4, dia: -3, direction: 'down' });
  assert.deepEqual(signedInterval(60, 'C', 60, 'C'), { semi: 0, dia: 0, direction: 'same' });
  assert.deepEqual(signedInterval(59, 'B', 60, 'C'), { semi: 1, dia: 1, direction: 'up' });
  assert.deepEqual(signedInterval(60, 'C', 59, 'B'), { semi: -1, dia: -1, direction: 'down' });
});

test('motionOf: four classes plus null', () => {
  assert.equal(
    motionOf({ bassPrevMidi: 60, bassMidi: 62, upPrevMidi: 64, upMidi: 66 }),
    'parallel',
  );
  assert.equal(
    motionOf({ bassPrevMidi: 60, bassMidi: 62, upPrevMidi: 64, upMidi: 69 }),
    'similar',
  );
  assert.equal(
    motionOf({ bassPrevMidi: 60, bassMidi: 62, upPrevMidi: 64, upMidi: 62 }),
    'contrary',
  );
  assert.equal(
    motionOf({ bassPrevMidi: 60, bassMidi: 60, upPrevMidi: 64, upMidi: 66 }),
    'oblique',
  );
  assert.equal(
    motionOf({ bassPrevMidi: 60, bassMidi: 62, upPrevMidi: 64, upMidi: 64 }),
    'oblique',
  );
  assert.equal(motionOf({ bassPrevMidi: 60, bassMidi: 60, upPrevMidi: 64, upMidi: 64 }), null);
  assert.equal(motionOf({ bassMidi: 62, upMidi: 66 }), null);
  assert.equal(motionOf(undefined), null);
});

test('metricWeight: four frozen levels and boundaries', () => {
  assert.equal(metricWeight(1, 4), 1.0);
  assert.equal(metricWeight(3, 4), 0.75);
  assert.equal(metricWeight(2, 4), 0.5);
  assert.equal(metricWeight(4, 4), 0.5);
  assert.equal(metricWeight(1.5, 4), 0.25);
  assert.equal(metricWeight(2.25, 4), 0.25);
  assert.equal(metricWeight(5, 4), 1.0); // next bar downbeat
  assert.equal(metricWeight(1, 3), 1.0);
  assert.equal(metricWeight(2, 3), 0.5);
  assert.equal(metricWeight(4, 6), 0.75);
  assert.equal(metricWeight(1, 1), 1.0);
  assert.equal(codeOf(() => metricWeight(0, 4)), 'E_METRIC');
  assert.equal(codeOf(() => metricWeight(6.5, 4)), 'E_METRIC');
  assert.equal(codeOf(() => metricWeight(1, 0)), 'E_METRIC');
  assert.equal(codeOf(() => metricWeight(1, 2.5)), 'E_METRIC');
});

test('metricBucket: exact mapping and rejection', () => {
  assert.equal(metricBucket(1.0), 0);
  assert.equal(metricBucket(0.75), 1);
  assert.equal(metricBucket(0.5), 2);
  assert.equal(metricBucket(0.25), 3);
  assert.equal(codeOf(() => metricBucket(0.6)), 'E_METRIC');
});
