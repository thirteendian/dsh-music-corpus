import test from 'node:test';
import assert from 'node:assert/strict';

import { parsePitch } from '../../src/core/pitch.mjs';
import { metricWeight, metricBucket, signedInterval } from '../../src/core/intervals.mjs';
import { canonicalBassKey, bassSequence } from '../../src/core/canonical.mjs';

function codeOf(fn) {
  try {
    fn();
  } catch (err) {
    return err.code;
  }
  return null;
}

/**
 * Build one example's bass events.  `names` are spelled note names; all
 * fields that canonical consumes are derived with the public core API so the
 * fixture stays honest about signed intervals and metre.
 */
function makeEvents(names, degrees, tonicPc, { octaveShift = 0 } = {}) {
  const events = [];
  names.forEach((name, index) => {
    const pitch = parsePitch(name);
    const midi = pitch.midi + 12 * octaveShift;
    const beat = (index % 4) + 1;
    const weight = metricWeight(beat, 4);
    const previous = index === 0 ? null : events[index - 1];
    let intervalPrev = null;
    if (previous) {
      const signed = signedInterval(previous.midi, previous.pitch.step, midi, pitch.step);
      intervalPrev = { semi: signed.semi, dia: signed.dia };
    }
    events.push({
      seq: index,
      note: `${pitch.step}${pitch.alter > 0 ? '#'.repeat(pitch.alter) : 'b'.repeat(-pitch.alter)}${pitch.octave + octaveShift}`,
      midi,
      degree: degrees[index],
      local_tonic_pc: tonicPc,
      interval_prev: intervalPrev,
      metric_weight: weight,
      metric_bucket: metricBucket(weight),
      dur_q: 1,
      beat,
      pitch,
    });
  });
  return events;
}

// nc01 rule of the octave: C3..C4 (degrees 1-2-3-4-5-6-7-1).
const NC01 = ['C3', 'D3', 'E3', 'F3', 'G3', 'A3', 'B3', 'C4'];
const NC01_DEGREES = [1, 2, 3, 4, 5, 6, 7, 1];
// Transpositions keeping the same degrees; +P5 and -P4 both land on G.
const NC01_UP_P5 = ['G3', 'A3', 'B3', 'C4', 'D4', 'E4', 'F#4', 'G4'];
const NC01_DOWN_P4 = ['G2', 'A2', 'B2', 'C3', 'D3', 'E3', 'F#3', 'G3'];

test('canonicalBassKey: sha1 shape and loose/strict differ', () => {
  const events = makeEvents(NC01, NC01_DEGREES, 0);
  const strict = canonicalBassKey(events, { mode: 'strict' });
  const loose = canonicalBassKey(events, { mode: 'loose' });
  assert.match(strict, /^sha1:[0-9a-f]{40}$/);
  assert.match(loose, /^sha1:[0-9a-f]{40}$/);
  assert.notEqual(strict, loose);
});

test('T2b: +P5 / -P4 transposition leaves strict and loose keys identical', () => {
  const original = makeEvents(NC01, NC01_DEGREES, 0);
  const up = makeEvents(NC01_UP_P5, NC01_DEGREES, 7);
  const down = makeEvents(NC01_DOWN_P4, NC01_DEGREES, 7);

  const strict = canonicalBassKey(original, { mode: 'strict' });
  const loose = canonicalBassKey(original, { mode: 'loose' });
  assert.equal(canonicalBassKey(up, { mode: 'strict' }), strict);
  assert.equal(canonicalBassKey(up, { mode: 'loose' }), loose);
  assert.equal(canonicalBassKey(down, { mode: 'strict' }), strict);
  assert.equal(canonicalBassKey(down, { mode: 'loose' }), loose);
});

test('T2b: octave normalisation of the whole segment leaves the keys unchanged', () => {
  const original = makeEvents(NC01, NC01_DEGREES, 0);
  const octaveUp = makeEvents(NC01, NC01_DEGREES, 0, { octaveShift: 1 });
  const octaveDown = makeEvents(NC01, NC01_DEGREES, 0, { octaveShift: -1 });
  for (const shifted of [octaveUp, octaveDown]) {
    assert.equal(
      canonicalBassKey(shifted, { mode: 'strict' }),
      canonicalBassKey(original, { mode: 'strict' }),
    );
    assert.equal(
      canonicalBassKey(shifted, { mode: 'loose' }),
      canonicalBassKey(original, { mode: 'loose' }),
    );
  }
});

test('canonicalBassKey: strict reacts to dur_q and beat, loose does not', () => {
  const base = makeEvents(NC01, NC01_DEGREES, 0);
  const strict = canonicalBassKey(base, { mode: 'strict' });
  const loose = canonicalBassKey(base, { mode: 'loose' });

  const longer = base.map((event) => ({ ...event, dur_q: 2 }));
  assert.notEqual(canonicalBassKey(longer, { mode: 'strict' }), strict);
  assert.equal(canonicalBassKey(longer, { mode: 'loose' }), loose);

  const shiftedBeat = base.map((event, index) => ({
    ...event,
    beat: index === 0 ? 3 : event.beat,
    metric_bucket: index === 0 ? 1 : event.metric_bucket,
  }));
  assert.notEqual(canonicalBassKey(shiftedBeat, { mode: 'strict' }), strict);
  assert.equal(canonicalBassKey(shiftedBeat, { mode: 'loose' }), loose);
});

test('canonicalBassKey: loose reacts to degree and letter direction', () => {
  const base = makeEvents(NC01, NC01_DEGREES, 0);
  const reordered = makeEvents(NC01, [1, 2, 3, 4, 5, 6, 7, 2], 0);
  assert.notEqual(
    canonicalBassKey(reordered, { mode: 'loose' }),
    canonicalBassKey(base, { mode: 'loose' }),
  );
});

test('canonicalBassKey: sequence order matters and mode defaults to strict', () => {
  const events = makeEvents(NC01, NC01_DEGREES, 0);
  const reversed = [...events].reverse();
  assert.notEqual(canonicalBassKey(reversed), canonicalBassKey(events));
  assert.equal(canonicalBassKey(events), canonicalBassKey(events, { mode: 'strict' }));
});

test('canonicalBassKey: missing degrees fall back to local tonic + mode', () => {
  const major = makeEvents(NC01, NC01_DEGREES, 0).map((event) => {
    const clone = { ...event };
    delete clone.degree;
    return clone;
  });
  assert.equal(
    canonicalBassKey(major, { mode: 'loose' }),
    canonicalBassKey(makeEvents(NC01, NC01_DEGREES, 0), { mode: 'loose' }),
  );
});

test('canonicalBassKey: empty sequence is deterministic; invalid input throws', () => {
  const empty = canonicalBassKey([]);
  assert.equal(empty, 'sha1:da39a3ee5e6b4b0d3255bfef95601890afd80709');
  assert.equal(canonicalBassKey([]), empty);
  assert.equal(codeOf(() => canonicalBassKey([], { mode: 'fuzzy' })), 'E_CANONICAL');
  assert.equal(codeOf(() => canonicalBassKey(null)), 'E_CANONICAL');
  assert.equal(codeOf(() => canonicalBassKey([{ midi: 200 }])), 'E_CANONICAL');
});

test('bassSequence: raw MIDI sequence', () => {
  const events = makeEvents(NC01, NC01_DEGREES, 0);
  assert.deepEqual(bassSequence(events), [48, 50, 52, 53, 55, 57, 59, 60]);
  assert.equal(codeOf(() => bassSequence([{ midi: 200 }])), 'E_CANONICAL');
});
