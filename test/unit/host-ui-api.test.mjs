// test/unit/host-ui-api.test.mjs — frozen read-only UI APIs (task-15).
// Verifies GET /api/partimento/examples and /api/partimento/locators against the
// real data/corpus.sqlite in readonly mode: no writes, DB bytes/hash unchanged.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { openIndex } from '../../src/core/store.mjs';
import { API_PREFIX, createHandler } from '../../src/host/http.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../..');
const DB_PATH = path.join(REPO, 'data', 'corpus.sqlite');
const EXAMPLES_DIR = path.join(REPO, 'corpus', 'examples');
const LOCATORS_JSON = path.join(REPO, 'corpus', 'locators.json');

const sha256 = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const dbHashBefore = sha256(DB_PATH);
const dbBytesBefore = fs.statSync(DB_PATH).size;

const index = openIndex({ dbPath: DB_PATH, readonly: true });
after(() => index.close());

const handler = createHandler({
  dbPath: DB_PATH,
  getIndex: () => index,
  parsePitch: () => {
    throw new Error('unused by UI APIs');
  },
  searchBass: () => {
    throw new Error('unused by UI APIs');
  },
  counterpointAt: () => {
    throw new Error('unused by UI APIs');
  },
});

const LOCAL_HEADERS = { host: '127.0.0.1:58667' };

function makeRes() {
  const state = { status: 0, headers: {}, text: '' };
  const res = {
    headersSent: false,
    setHeader(name, value) {
      state.headers[name.toLowerCase()] = value;
    },
    writeHead(status, headers = {}) {
      state.status = status;
      for (const [key, value] of Object.entries(headers)) state.headers[key.toLowerCase()] = value;
      res.headersSent = true;
    },
    end(text = '') {
      state.text += text;
    },
  };
  return { res, state };
}

async function request(pathname, { method = 'GET', headers = LOCAL_HEADERS } = {}) {
  const { res, state } = makeRes();
  await handler({ method, url: pathname, headers }, res);
  let body = null;
  try {
    body = state.text ? JSON.parse(state.text) : null;
  } catch {
    body = null;
  }
  return { status: state.status, headers: state.headers, body, text: state.text };
}

function assertPlainJson(value, where) {
  if (Array.isArray(value)) {
    value.forEach((item, i) => assertPlainJson(item, `${where}[${i}]`));
    return;
  }
  if (value && typeof value === 'object') {
    const proto = Object.getPrototypeOf(value);
    assert.ok(proto === Object.prototype || proto === null, `${where} must be a plain JSON object`);
    for (const [key, item] of Object.entries(value)) {
      assert.notEqual(item, undefined, `${where}.${key} must not be undefined`);
      assertPlainJson(item, `${where}.${key}`);
    }
    return;
  }
  assert.ok(
    value === null || ['string', 'number', 'boolean'].includes(typeof value),
    `${where} must be a JSON primitive, got ${typeof value}`,
  );
}

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

test('T15: GET /api/partimento/examples returns 7 synthetic summaries without events', async () => {
  const { status, body, text } = await request(`${API_PREFIX}/examples`);
  assert.equal(status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.data.total, 7);
  assert.equal(body.data.examples.length, 7);
  assert.equal(body.data.total, body.data.examples.length);
  assertPlainJson(body, 'body');
  assert.ok(!text.includes('"events"'), 'summary listing must not embed events');
  assert.ok(!text.includes('"slicesByEvent"'), 'summary listing must not embed slices');

  const expectedKeys = [
    'example_id', 'title', 'composer', 'work', 'key', 'mode',
    'kind', 'synthetic', 'cite', 'counts', 'features',
  ];
  for (const example of body.data.examples) {
    assert.deepEqual(Object.keys(example).sort(), [...expectedKeys].sort());
    assert.equal(typeof example.example_id, 'string');
    assert.equal(example.kind, 'synthetic');
    assert.equal(example.synthetic, true);
    assert.equal(example.cite, null);
    assert.equal(typeof example.counts.bass_events, 'number');
    assert.equal(typeof example.counts.slices, 'number');
    assert.ok(Array.isArray(example.features));
    for (const feature of example.features) assert.equal(typeof feature, 'string');
  }

  const nc01 = body.data.examples.find((e) => e.example_id === 'nc01_rule_octave_c');
  const source = readJson(path.join(EXAMPLES_DIR, 'nc01_rule_octave_c', 'source.json'));
  assert.equal(nc01.title, source.title);
  assert.equal(nc01.key, source.key.label);
  assert.equal(nc01.mode, source.key.mode);
  assert.deepEqual(nc01.features, source.features);
  assert.equal(nc01.counts.bass_events, 8);
  assert.equal(nc01.counts.slices, 0);

  const nc06 = body.data.examples.find((e) => e.example_id === 'nc06_imitation');
  assert.equal(nc06.counts.bass_events, 4);
  assert.equal(nc06.counts.slices, 2);
  assert.equal(nc06.key, 'D minor');
});

test('T15: GET /api/partimento/locators returns 3 locators derived from the same rows', async () => {
  const { status, body } = await request(`${API_PREFIX}/locators`);
  assert.equal(status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.data.total, 3);
  assert.equal(body.data.locators.length, 3);
  assertPlainJson(body, 'body');

  const expectedKeys = [
    'id', 'slug', 'book_page', 'pdf_page', 'anchor_label',
    'resolve_state', 'display', 'machine',
  ];
  const entries = readJson(LOCATORS_JSON).locators ?? readJson(LOCATORS_JSON);
  assert.equal(entries.length, 3);
  for (const locator of body.data.locators) {
    assert.deepEqual(Object.keys(locator).sort(), [...expectedKeys].sort());
    const entry = entries.find((item) => item.locator_id === locator.id);
    assert.ok(entry, `locator ${locator.id} must come from corpus/locators.json`);
    assert.equal(locator.machine, entry.text);
    assert.equal(locator.slug, entry.slug);
    assert.equal(locator.book_page, entry.book_page);
    assert.equal(locator.pdf_page, entry.pdf_page);
    assert.equal(locator.anchor_label, entry.anchor_label);
    assert.equal(locator.resolve_state, entry.resolve_state);
    assert.equal(locator.display, `${entry.slug} p.${entry.book_page}（PDF p.${entry.pdf_page}）`);
  }
});

test('T15: UI APIs are read-only — DB hash and bytes unchanged', () => {
  assert.equal(sha256(DB_PATH), dbHashBefore);
  assert.equal(fs.statSync(DB_PATH).size, dbBytesBefore);
});

test('T15: unknown path, non-GET and cross-origin stay guarded', async () => {
  const unknown = await request(`${API_PREFIX}/nope`);
  assert.equal(unknown.status, 404);
  assert.equal(unknown.body.error.code, 'E_NOT_FOUND');

  const post = await request(`${API_PREFIX}/examples`, { method: 'POST' });
  assert.equal(post.status, 405);
  assert.equal(post.body.error.code, 'E_METHOD');
  assert.equal(post.headers.allow, 'GET');

  const evilHost = await request(`${API_PREFIX}/examples`, {
    headers: { host: 'evil.example' },
  });
  assert.equal(evilHost.status, 403);
  assert.equal(evilHost.body.error.code, 'E_FORBIDDEN');

  const evilOrigin = await request(`${API_PREFIX}/locators`, {
    headers: { host: '127.0.0.1:58667', origin: 'http://evil.example' },
  });
  assert.equal(evilOrigin.status, 403);
  assert.equal(evilOrigin.body.error.code, 'E_FORBIDDEN');

  const crossSite = await request(`${API_PREFIX}/examples`, {
    headers: { host: '127.0.0.1:58667', 'sec-fetch-site': 'cross-site' },
  });
  assert.equal(crossSite.status, 403);
  assert.equal(crossSite.body.error.code, 'E_FORBIDDEN');
});
