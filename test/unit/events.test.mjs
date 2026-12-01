// Owner B (core-parse) unit tests: parsed score -> bass_event / slice -> JSONL.
// Covers CONTRACT v0.2 §2.2, §4.6 and acceptance T1 / T1b.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  buildExample,
  parseEventsJsonl,
  serializeEventsJsonl,
} from '../../src/core/events.mjs';

const EXAMPLES = fileURLToPath(new URL('../../corpus/examples/', import.meta.url));

function loadExample(name) {
  const dir = `${EXAMPLES}${name}`;
  return {
    xmlText: readFileSync(`${dir}/score.musicxml`, 'utf8'),
    sourceJson: JSON.parse(readFileSync(`${dir}/source.json`, 'utf8')),
  };
}

const META_KEYS = [
  'type', 'schema', 'example_id', 'score_sha256', 'key', 'time', 'divisions',
  'bass_voice', 'figure_density', 'builder_version',
];
const BASS_KEYS = [
  'type', 'id', 'seq', 'measure', 'beat', 'onset_q', 'dur_q', 'note', 'midi',
  'local_tonic_pc', 'mode', 'degree', 'interval_prev', 'direction',
  'metric_weight', 'metric_bucket', 'moto', 'figure', 'figure_kind',
  'figure_extended', 'figures_within', 'cadence_context', 'clef',
  'canonical_key_strict', 'canonical_key_loose',
];
const SLICE_KEYS = [
  'type', 'id', 'bass_event_id', 'offset_q', 'voice_id', 'staff', 'note',
  'midi', 'interval', 'consonance', 'dissonance_type', 'motion',
  'prev_interval', 'prep', 'res', 'texture', 'imitation_id',
];

test('T1 nc01: 8 bass events, exact seq/onset/dur/midi/degree, no slices', () => {
  const { xmlText, sourceJson } = loadExample('nc01_rule_octave_c');
  const { meta, bassEvents, slices, warnings } = buildExample({ sourceJson, xmlText });

  assert.deepEqual(warnings, []);
  assert.deepEqual(slices, []);
  assert.equal(meta.divisions, 4);
  assert.equal(meta.figure_density, 'absent');
  assert.equal(meta.schema, 'partimento.events/v0');

  assert.equal(bassEvents.length, 8);
  assert.deepEqual(bassEvents.map((e) => e.seq), [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(bassEvents.map((e) => e.onset_q), [0, 0.5, 1, 1.5, 2, 2.5, 3, 4]);
  assert.deepEqual(bassEvents.map((e) => e.dur_q), [0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 4]);
  assert.deepEqual(bassEvents.map((e) => e.midi), [48, 50, 52, 53, 55, 57, 59, 60]);
  assert.deepEqual(bassEvents.map((e) => e.degree), [1, 2, 3, 4, 5, 6, 7, 1]);
  assert.deepEqual(bassEvents.map((e) => e.measure), [1, 1, 1, 1, 1, 1, 1, 2]);
  assert.deepEqual(bassEvents.map((e) => e.beat), [1, 1.5, 2, 2.5, 3, 3.5, 4, 1]);
  assert.deepEqual(bassEvents.map((e) => e.id), ['b0', 'b1', 'b2', 'b3', 'b4', 'b5', 'b6', 'b7']);
  assert.ok(bassEvents.every((e) => e.figure_kind === 'absent' && e.figure === null));
  assert.equal(bassEvents[0].interval_prev, null);
  assert.equal(bassEvents[0].direction, null);
  assert.deepEqual(bassEvents[1].interval_prev, { semi: 2, dia: 1 });
  assert.equal(bassEvents[1].direction, 'up');
  assert.equal(bassEvents[0].metric_weight, 1);
  assert.equal(bassEvents[0].metric_bucket, 0);
  assert.match(bassEvents[0].canonical_key_strict, /^sha1:[0-9a-f]{40}$/);
  assert.match(bassEvents[0].canonical_key_loose, /^sha1:[0-9a-f]{40}$/);
});

test('T1b nc03: figure_kind covers all five states; figures_within only mid-event', () => {
  const { xmlText, sourceJson } = loadExample('nc03_suspension_4_3');
  const { meta, bassEvents, slices } = buildExample({ sourceJson, xmlText });

  assert.equal(bassEvents.length, 5);
  assert.deepEqual(
    bassEvents.map((e) => [e.seq, e.onset_q, e.dur_q, e.figure, e.figure_kind, e.figure_extended]),
    [
      [0, 0, 4, null, 'absent', false],
      [1, 4, 4, '4', 'extended', true],
      [2, 8, 4, '6/4', 'compound', false],
      [3, 12, 4, '', 'placeholder', false],
      [4, 16, 4, '5', 'single', false],
    ],
  );
  const kinds = new Set(bassEvents.map((e) => e.figure_kind));
  assert.deepEqual(
    [...kinds].sort(),
    ['absent', 'compound', 'extended', 'placeholder', 'single'],
  );
  assert.equal(bassEvents.filter((e) => e.figure === null).length, 1);
  assert.deepEqual(bassEvents[1].figures_within, [{ offset_q: 2, text: '3' }]);
  assert.ok(bassEvents.filter((e) => e !== bassEvents[1])
    .every((e) => Array.isArray(e.figures_within) && e.figures_within.length === 0));
  assert.equal(meta.figure_density, 'explicit');

  // Tie-merged bass (two half notes) spans the full bar.
  assert.equal(bassEvents[1].note, 'G2');
  assert.equal(bassEvents[1].midi, 43);

  assert.equal(slices.length, 3);
  const suspension = slices.find((s) => s.bass_event_id === 'b1' && s.offset_q === 0);
  assert.ok(suspension, 'first upper note over the tied bass is sliced');
  assert.equal(suspension.note, 'C4');
  assert.deepEqual(suspension.interval, {
    semitones: 5, diatonic: 3, octaves: 1, compound: true, quality: 'P',
  });
  assert.equal(suspension.consonance, 'dissonant');
  assert.equal(suspension.dissonance_type, '4-3');
  assert.equal(suspension.motion, 'oblique');
  assert.deepEqual(suspension.prep, {
    kind: 'common_tone', voice_id: 'P1.S2.V1', pitch: 'C4', onset_q: 0,
  });
  assert.deepEqual(suspension.res, {
    kind: 'step', direction: 'down', pitch: 'B3', offset_q: 2,
  });
  const resolution = slices.find((s) => s.bass_event_id === 'b1' && s.offset_q === 2);
  assert.equal(resolution.consonance, 'imperfect');
  assert.equal(resolution.dissonance_type, null);
});

test('grace/rest/chord/forward/tie: grace and rest never slice, chord notes slice at one onset', () => {
  const xmlText = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <part-list><score-part id="P1"><part-name>Bass</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <attributes>
        <divisions>4</divisions>
        <key><fifths>0</fifths><mode>major</mode></key>
        <time><beats>4</beats><beat-type>4</beat-type></time>
        <staves>2</staves>
        <clef number="1"><sign>F</sign><line>4</line></clef>
        <clef number="2"><sign>G</sign><line>2</line></clef>
      </attributes>
      <note><pitch><step>C</step><octave>3</octave></pitch><duration>16</duration><voice>1</voice><type>whole</type><staff>1</staff></note>
      <backup><duration>16</duration></backup>
      <note><grace/><pitch><step>A</step><octave>4</octave></pitch><voice>1</voice><type>eighth</type><staff>2</staff></note>
      <note><pitch><step>E</step><octave>4</octave></pitch><duration>8</duration><voice>1</voice><type>half</type><staff>2</staff></note>
      <note><chord/><pitch><step>G</step><octave>4</octave></pitch><duration>8</duration><voice>1</voice><type>half</type><staff>2</staff></note>
      <forward><duration>4</duration></forward>
      <note><pitch><step>F</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice><type>quarter</type><staff>2</staff></note>
    </measure>
  </part>
</score-partwise>`;
  const sourceJson = {
    example_id: 'inline_grace_chord',
    key: { local_tonic_pc: 0, mode: 'major', label: 'C major' },
    bass_voice: 'P1.S1.V1',
  };
  const { bassEvents, slices } = buildExample({ sourceJson, xmlText });

  assert.equal(bassEvents.length, 1);
  assert.deepEqual([bassEvents[0].onset_q, bassEvents[0].dur_q, bassEvents[0].midi], [0, 4, 48]);

  assert.equal(slices.length, 3);
  assert.deepEqual(
    slices.map((s) => [s.offset_q, s.note, s.midi, s.voice_id]),
    [[0, 'E4', 64, 'P1.S2.V1'], [0, 'G4', 67, 'P1.S2.V1'], [3, 'F4', 65, 'P1.S2.V1']],
  );
  assert.ok(slices.every((s) => s.note !== 'A4'), 'grace note must not produce a slice');
  // Chord member shares onset with its parent; both are relative to bass onset 0.
  assert.equal(slices[0].offset_q, slices[1].offset_q);
  // forward moves the cursor: F4 sounds one quarter later.
  assert.equal(slices[2].offset_q, 3);
});

test('buildExample exposes public contract rows only (no private timeline fields)', () => {
  const { xmlText, sourceJson } = loadExample('nc03_suspension_4_3');
  const built = buildExample({ sourceJson, xmlText });
  for (const row of [...built.bassEvents, ...built.slices]) {
    assert.deepEqual(Object.keys(row).filter((key) => key.startsWith('_')), []);
  }
  assert.equal(built.bassEvents[0].onset_q, 0);
  assert.equal(built.bassEvents[0].dur_q, 4);
  assert.equal(built.bassEvents[1].onset_q, 4);
  assert.equal(built.slices.length, 3);
});

test('JSONL is byte-deterministic, timestamp-free, contract-ordered, and round-trips', () => {
  const { xmlText, sourceJson } = loadExample('nc03_suspension_4_3');
  const first = buildExample({ sourceJson, xmlText });
  const second = buildExample({ sourceJson, xmlText });

  const text = serializeEventsJsonl(first.meta, first.bassEvents, first.slices);
  const again = serializeEventsJsonl(second.meta, second.bassEvents, second.slices);
  assert.equal(text, again, 'two builds must serialize identically');
  assert.ok(text.endsWith('\n'));
  assert.doesNotMatch(text, /"(built_at|timestamp|created_at|generated_at)"/);

  const lines = text.trimEnd().split('\n');
  assert.equal(lines.length, 1 + first.bassEvents.length + first.slices.length);
  assert.deepEqual(lines.map((line) => JSON.parse(line).type), [
    'meta',
    ...first.bassEvents.map(() => 'bass_event'),
    ...first.slices.map(() => 'slice'),
  ]);

  assert.deepEqual(Object.keys(JSON.parse(lines[0])), META_KEYS);
  assert.deepEqual(Object.keys(JSON.parse(lines[1])), BASS_KEYS);
  assert.deepEqual(Object.keys(JSON.parse(lines.at(-1))), SLICE_KEYS);

  const parsed = parseEventsJsonl(text);
  assert.deepEqual(parsed.meta, JSON.parse(lines[0]));
  assert.deepEqual(parsed.bassEvents, lines.slice(1, 1 + first.bassEvents.length).map((l) => JSON.parse(l)));
  assert.deepEqual(parsed.slices, lines.slice(1 + first.bassEvents.length).map((l) => JSON.parse(l)));

  const reserialized = serializeEventsJsonl(parsed.meta, parsed.bassEvents, parsed.slices);
  assert.equal(reserialized, text, 'serialize(parse(x)) === x');

  assert.throws(
    () => parseEventsJsonl(text.replace('"schema":"partimento.events/v0"', '"schema":"other"')),
    (err) => {
      assert.equal(err.code, 'E_EVENTS_SHAPE');
      return true;
    },
  );
});
