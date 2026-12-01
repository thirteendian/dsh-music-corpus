// Owner B (core-parse) unit tests: example-pack filesystem helpers (§4.7).
// Only events.jsonl may be written; source.json/score.musicxml are read-only.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  copyFileSync, mkdtempSync, readFileSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  packHash,
  readExamplePack,
  writeExamplePack,
} from '../../src/core/pack.mjs';
import { buildExample, serializeEventsJsonl } from '../../src/core/events.mjs';

const EXAMPLES = fileURLToPath(new URL('../../corpus/examples/', import.meta.url));
const NC01 = join(EXAMPLES, 'nc01_rule_octave_c');

function buildNc01() {
  const sourceJson = JSON.parse(readFileSync(join(NC01, 'source.json'), 'utf8'));
  const xmlText = readFileSync(join(NC01, 'score.musicxml'), 'utf8');
  return buildExample({ sourceJson, xmlText });
}

test('readExamplePack returns source, score and validated event rows', () => {
  const pack = readExamplePack(NC01);
  assert.equal(pack.source.example_id, 'nc01_rule_octave_c');
  assert.deepEqual(pack.files, ['README.md', 'events.jsonl', 'score.musicxml', 'source.json']);
  assert.match(pack.scoreXml, /<score-partwise/);
  assert.ok(pack.eventsJsonl.endsWith('\n'));

  assert.equal(pack.meta.example_id, 'nc01_rule_octave_c');
  assert.equal(pack.bassEvents.length, 8);
  assert.deepEqual(pack.slices, []);
  assert.equal(pack.meta.divisions, 4);

  // The checked-in pack is exactly what the builder emits.
  const built = buildNc01();
  assert.equal(
    pack.eventsJsonl,
    serializeEventsJsonl(built.meta, built.bassEvents, built.slices),
  );
});

test('readExamplePack tolerates a pack whose events.jsonl is not built yet', () => {
  const dir = mkdtempSync(join(tmpdir(), 'partimento-pack-'));
  copyFileSync(join(NC01, 'source.json'), join(dir, 'source.json'));
  copyFileSync(join(NC01, 'score.musicxml'), join(dir, 'score.musicxml'));
  const pack = readExamplePack(dir);
  assert.equal(pack.meta, null);
  assert.equal(pack.bassEvents, null);
  assert.equal(pack.slices, null);
  assert.equal(pack.eventsJsonl, null);
  assert.match(pack.scoreXml, /<score-partwise/);
});

test('readExamplePack fails closed when authoring files are missing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'partimento-pack-'));
  assert.throws(
    () => readExamplePack(dir),
    (err) => err.code === 'E_EVENTS_SHAPE' && /source\.json/.test(err.message),
  );
  writeFileSync(join(dir, 'source.json'), '{}');
  assert.throws(
    () => readExamplePack(dir),
    (err) => err.code === 'E_EVENTS_SHAPE' && /score\.musicxml/.test(err.message),
  );
});

test('writeExamplePack writes only events.jsonl and round-trips', () => {
  const dir = mkdtempSync(join(tmpdir(), 'partimento-pack-'));
  copyFileSync(join(NC01, 'source.json'), join(dir, 'source.json'));
  copyFileSync(join(NC01, 'score.musicxml'), join(dir, 'score.musicxml'));
  const sourceBefore = readFileSync(join(dir, 'source.json'));
  const scoreBefore = readFileSync(join(dir, 'score.musicxml'));

  const built = buildNc01();
  const written = writeExamplePack(dir, {
    meta: built.meta,
    bassEvents: built.bassEvents,
    slices: built.slices,
  });
  assert.equal(written.path, join(dir, 'events.jsonl'));
  assert.equal(written.bytes, readFileSync(written.path, 'utf8').length);

  const reread = readExamplePack(dir);
  assert.equal(reread.meta.example_id, 'nc01_rule_octave_c');
  assert.equal(
    reread.eventsJsonl,
    serializeEventsJsonl(built.meta, built.bassEvents, built.slices),
  );
  assert.deepEqual(readFileSync(join(dir, 'source.json')), sourceBefore);
  assert.deepEqual(readFileSync(join(dir, 'score.musicxml')), scoreBefore);

  // Allowed without source/score args: raw JSONL is validated before writing.
  const built2 = buildNc01();
  const jsonl = serializeEventsJsonl(built2.meta, built2.bassEvents, built2.slices);
  const written2 = writeExamplePack(dir, { eventsJsonl: jsonl });
  assert.equal(written2.bytes, Buffer.byteLength(jsonl, 'utf8'));
  assert.equal(readFileSync(written2.path, 'utf8'), jsonl);
});

test('writeExamplePack never writes authoring surfaces and rejects bad bundles', () => {
  const dir = mkdtempSync(join(tmpdir(), 'partimento-pack-'));
  copyFileSync(join(NC01, 'source.json'), join(dir, 'source.json'));
  copyFileSync(join(NC01, 'score.musicxml'), join(dir, 'score.musicxml'));
  const built = buildNc01();

  assert.throws(
    () => writeExamplePack(dir, built, { writeSource: true }),
    (err) => err.code === 'E_PACK_READONLY',
  );
  assert.throws(
    () => writeExamplePack(dir, { eventsJsonl: '{"type":"nope"}\n' }),
    (err) => err.code === 'E_EVENTS_SHAPE',
  );
  assert.throws(
    () => writeExamplePack(join(dir, 'nope'), built),
    (err) => err.code === 'E_EVENTS_SHAPE' && /does not exist/.test(err.message),
  );
});

test('packHash is stable, 64-hex, and changes with either input', () => {
  const pack = readExamplePack(NC01);
  const hash = packHash(pack);
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.equal(packHash({ scoreXml: pack.scoreXml, eventsJsonl: pack.eventsJsonl }), hash);

  const otherEvents = pack.eventsJsonl.replace('"b0"', '"b9"');
  assert.notEqual(packHash({ scoreXml: pack.scoreXml, eventsJsonl: otherEvents }), hash);
  assert.notEqual(packHash({ scoreXml: `${pack.scoreXml}\n`, eventsJsonl: pack.eventsJsonl }), hash);
});
