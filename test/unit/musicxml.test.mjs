// Owner B (core-parse) unit tests: MusicXML -> deterministic note/figure dump.
// Covers CONTRACT v0.2 §4.5 and acceptance T1 / T1b / T1c.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { parseMusicXML } from '../../src/core/musicxml.mjs';

const EXAMPLES = fileURLToPath(new URL('../../corpus/examples/', import.meta.url));
const E_UNSUPPORTED = 'E_MUSICXML_UNSUPPORTED';

function loadExample(name) {
  const dir = `${EXAMPLES}${name}`;
  return {
    xmlText: readFileSync(`${dir}/score.musicxml`, 'utf8'),
    sourceJson: JSON.parse(readFileSync(`${dir}/source.json`, 'utf8')),
  };
}

function parseExample(name) {
  const { xmlText, sourceJson } = loadExample(name);
  return parseMusicXML(xmlText, { bassVoice: sourceJson.bass_voice, key: sourceJson.key });
}

function bassNotesOf(parsed, bassVoice) {
  return parsed.notes.filter((note) => note.voiceId === bassVoice && !note.isRest);
}

test('nc01: divisions normalized, score header, 8 bass notes with exact onsets/durations/midi', () => {
  const parsed = parseExample('nc01_rule_octave_c');

  assert.equal(parsed.score.divisions, 4);
  assert.equal(parsed.score.beatsPerBar, 4);
  assert.equal(parsed.score.beatType, 4);
  assert.equal(parsed.score.keyFifths, 0);
  assert.equal(parsed.score.keyMode, 'major');
  assert.equal(parsed.score.measures.length, 2);
  assert.deepEqual(
    parsed.score.measures.map((m) => [m.index, m.number, m.onsetQ, m.durationQ]),
    [[0, '1', 0, 4], [1, '2', 4, 4]],
  );

  assert.equal(parsed.parts.length, 1);
  assert.equal(parsed.parts[0].partIndex, 1);
  assert.equal(parsed.parts[0].nStaves, 1);
  assert.equal(parsed.parts[0].name, 'Cantus', 'part-name is taken from <part-list>');

  const bass = bassNotesOf(parsed, 'P1.S1.V1');
  assert.equal(bass.length, 8);
  assert.deepEqual(bass.map((n) => n.onsetQ), [0, 0.5, 1, 1.5, 2, 2.5, 3, 4]);
  assert.deepEqual(bass.map((n) => n.durQ), [0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 4]);
  assert.deepEqual(bass.map((n) => n.pitch.midi), [48, 50, 52, 53, 55, 57, 59, 60]);
  assert.deepEqual(bass.map((n) => n.measureIdx), [0, 0, 0, 0, 0, 0, 0, 1]);
  assert.ok(bass.every((n) => n.staff === 1 && !n.isChordMember && !n.isRest));
  assert.ok(bass.every((n) => n.clef === 'F4'), 'missing/known clef resolves to F4');

  const rest = parsed.notes.find((n) => n.isRest);
  assert.ok(rest, 'eighth rest is preserved in notes but not as a bass event');
  assert.equal(rest.onsetQ, 3.5);
  assert.equal(rest.durQ, 0.5);
  assert.deepEqual(parsed.warnings, []);
});

test('nc03 (T1b): backup keeps multi-staff onsets honest; ties, figures, kinds and order', () => {
  const parsed = parseExample('nc03_suspension_4_3');

  assert.equal(parsed.parts[0].nStaves, 2);
  assert.equal(parsed.score.measures.length, 5);

  // <backup> rewinds measure time: upper staff notes must sit at 4/6, not 8/10.
  const upper = parsed.notes.filter((n) => n.staff === 2);
  assert.deepEqual(upper.map((n) => [n.noteId, n.onsetQ, n.durQ, n.pitch && n.pitch.name, n.clef]), [
    ['n1.1', 0, 4, 'C4', 'G2'],
    ['n1.4', 4, 2, 'C4', 'G2'],
    ['n1.5', 6, 2, 'B3', 'G2'],
    ['n1.7', 8, 4, null, 'G2'],
    ['n1.9', 12, 4, null, 'G2'],
    ['n1.11', 16, 4, null, 'G2'],
  ]);
  assert.ok(upper[3].isRest && upper[4].isRest && upper[5].isRest);

  // Tie pair in the bass is preserved with start/stop flags at the same pitch.
  const g2 = parsed.notes.filter((n) => n.staff === 1 && n.measureIdx === 1);
  assert.deepEqual(g2.map((n) => [n.onsetQ, n.pitch.name, n.tieStart, n.tieStop]), [
    [4, 'G2', true, false],
    [6, 'G2', false, true],
  ]);

  assert.deepEqual(
    parsed.figures.map((f) => [f.onsetQ, f.durQ, f.text, f.elementIndex]),
    [[4, 2, '4', 0], [6, 2, '3', 1], [8, 4, '6/4', 2], [12, 4, '', 3], [16, 4, '5', 4]],
  );
  assert.equal(parsed.figures[0].hasExtend, true);
  assert.ok(parsed.figures.slice(1).every((f) => f.hasExtend === false));
  assert.ok(parsed.figures.every((f) => f.hasFigureElement === true));
  assert.deepEqual(parsed.warnings, []);
});

test('nc07: clef change is tracked per note and voices stay separate', () => {
  const parsed = parseExample('nc07_clef_change');
  assert.equal(parsed.parts[0].name, 'Basso');

  const byId = new Map(parsed.notes.map((n) => [n.noteId, n]));
  assert.equal(byId.get('n1.0').clef, 'F4');
  assert.equal(byId.get('n1.1').clef, 'F4');
  assert.equal(byId.get('n1.2').clef, 'F4');
  assert.equal(byId.get('n1.3').clef, 'C4', 'clef change applies to following notes');
  assert.equal(byId.get('n1.4').clef, 'C4');

  assert.deepEqual(
    parsed.notes.map((n) => [n.noteId, n.voiceId, n.measureIdx, n.onsetQ]),
    [
      ['n1.0', 'P1.S1.V1', 0, 0],
      ['n1.1', 'P1.S1.V2', 0, 0],
      ['n1.2', 'P1.S1.V2', 0, 2],
      ['n1.3', 'P1.S1.V1', 1, 4],
      ['n1.4', 'P1.S1.V2', 1, 4],
      ['n1.5', 'P1.S1.V2', 1, 6],
    ],
  );
  assert.equal(byId.get('n1.3').pitch.name, 'G3');
  assert.equal(byId.get('n1.3').durQ, 4);
});

test('T1c: <harmony> is rejected fail-closed with the element name in the message', () => {
  const { xmlText, sourceJson } = loadExample('nc01_rule_octave_c');
  const injected = xmlText.replace(
    '</attributes>',
    '</attributes><harmony><root><root-step>C</root-step></root></harmony>',
  );
  assert.notEqual(injected, xmlText, 'fixture must contain <attributes>');

  assert.throws(
    () => parseMusicXML(injected, { bassVoice: sourceJson.bass_voice, key: sourceJson.key }),
    (err) => {
      assert.equal(err.code, E_UNSUPPORTED);
      assert.match(err.message, /harmony/);
      return true;
    },
  );
});

test('unknown musical semantics are rejected fail-closed', () => {
  const { xmlText, sourceJson } = loadExample('nc01_rule_octave_c');
  const bassVoice = sourceJson.bass_voice;
  const key = sourceJson.key;
  const reject = (xml, pattern) => assert.throws(
    () => parseMusicXML(xml, { bassVoice, key }),
    (err) => {
      assert.equal(err.code, E_UNSUPPORTED);
      assert.match(err.message, pattern);
      return true;
    },
  );

  reject(
    xmlText.replace(
      '<duration>2</duration>',
      '<duration>2</duration><time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>',
    ),
    /time-modification/,
  );
  reject(
    xmlText.replace('<sign>F</sign><line>4</line>', '<sign>C</sign><line>5</line>'),
    /clef/,
  );
  reject(xmlText.replace('<divisions>4</divisions>', ''), /divisions/);
  reject(xmlText.replace('<pitch><step>C</step><octave>3</octave></pitch>', '<foo/>'), /foo/);
  reject(xmlText.replace('number="1"', 'number="1" foo="bar"'), /foo/);

  assert.throws(
    () => parseMusicXML(xmlText, { bassVoice: 'P1.S9.V1', key }),
    (err) => {
      assert.equal(err.code, E_UNSUPPORTED);
      assert.match(err.message, /bass_voice/);
      return true;
    },
  );
});
