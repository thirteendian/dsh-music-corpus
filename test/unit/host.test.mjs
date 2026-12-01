/**
 * Fake-ctx unit tests for the Partimento Lens Host bundle (T5 / T5b / T5c).
 *
 * No real DSH profile, no SQLite, no ~/.dsh is touched: `apply` receives a
 * fake Cordis context, and an injected fake Index answers the read paths.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { apply, inject, name } from '../../index.js';
import { createHandler } from '../../src/host/http.mjs';
import { createTools } from '../../src/host/tools.mjs';
import { createPromptSection, PARTIMENTO_SECTION_NAME } from '../../src/host/prompt.mjs';

/* ------------------------------------------------------------------ *
 * Fake Cordis context / Index / node:http req-res
 * ------------------------------------------------------------------ */

function makeCtx() {
  const tools = [];
  const routes = [];
  const sections = [];
  const disposers = [];
  const ctx = {
    tools: {
      register(definition) {
        tools.push(definition);
        return () => {};
      },
    },
    webServer: {
      register(route) {
        routes.push(route);
        return () => {};
      },
    },
    systemPrompt: {
      section(section) {
        sections.push(section);
        return () => {};
      },
    },
    effect(callback) {
      const disposer = callback();
      disposers.push(disposer);
      return () => {};
    },
  };
  return { ctx, tools, routes, sections, disposers };
}

function makeIndex(overrides = {}) {
  const calls = { health: 0, getExample: 0 };
  const index = {
    calls,
    health() {
      calls.health += 1;
      return {
        examples: 7,
        bass_events: 52,
        slices: 96,
        ngrams: 180,
        locators: 3,
        pending: 1,
        pattern_rows: 0,
        occurrence_rows: 0,
        user_version: 4,
        built_at: '2026-12-01T05:00:00Z',
        ...(overrides.health ?? {}),
      };
    },
    getExample(id) {
      calls.getExample += 1;
      if (overrides.getExample) return overrides.getExample(id);
      if (id !== 'nc01_rule_octave_c') return null;
      return {
        exampleId: id,
        synthetic: true,
        cite: null,
        meta: { key: 'C major' },
        events: [{ seq: 0, bass_key: 'C3', degree: 1, figure: null, figure_kind: 'absent' }],
        // 真实 store.getExample() 的 slicesByEvent 是 Map；Host 必须投影成纯 JSON。
        slicesByEvent: new Map([['b0', [{ id: 1, bass_event_id: 'b0', kind: 'hold' }]]]),
      };
    },
  };
  return index;
}

function makeRes() {
  return {
    statusCode: null,
    headers: {},
    body: '',
    setHeader(key, value) {
      this.headers[key] = value;
    },
    writeHead(status, headers = {}) {
      this.statusCode = status;
      Object.assign(this.headers, headers);
    },
    end(chunk = '') {
      this.body += chunk;
    },
  };
}

async function invoke(handler, { method = 'GET', url, headers = {} } = {}) {
  const req = { method, url, headers };
  const res = makeRes();
  await handler(req, res);
  let json = null;
  try {
    json = JSON.parse(res.body);
  } catch {
    json = null;
  }
  return { status: res.statusCode, headers: res.headers, body: res.body, json };
}

const LOCAL = { host: '127.0.0.1:58667' };

/* ------------------------------------------------------------------ *
 * Minimal DSH JSON Schema subset validator (runtime check)
 * ------------------------------------------------------------------ */

const ALLOWED_SCHEMA_KEYS = new Set([
  'type', 'properties', 'required', 'additionalProperties', 'items',
  'enum', 'const', 'description', 'title', 'default',
]);
const ALLOWED_TYPES = new Set(['object', 'array', 'string', 'number', 'integer', 'boolean', 'null']);

function assertDshSchemaSubset(schema, path = '$') {
  assert.ok(schema && typeof schema === 'object' && !Array.isArray(schema), `${path} 必须是对象`);
  for (const key of Object.keys(schema)) {
    assert.ok(ALLOWED_SCHEMA_KEYS.has(key), `${path} 使用了 DSH 子集外的关键字 ${key}`);
  }
  if (schema.type !== undefined) {
    assert.ok(ALLOWED_TYPES.has(schema.type), `${path}.type 非法: ${schema.type}`);
  }
  if (schema.enum !== undefined) {
    assert.ok(Array.isArray(schema.enum), `${path}.enum 必须是数组`);
  }
  for (const [key, child] of Object.entries(schema.properties ?? {})) {
    assertDshSchemaSubset(child, `${path}.properties.${key}`);
  }
  if (schema.items !== undefined) assertDshSchemaSubset(schema.items, `${path}.items`);
}

function typeOf(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

/**
 * Recursively assert a value is made only of JSON scalars / arrays / plain
 * objects — the same "lossless JSON" bar the installed DSH runtime applies to
 * every tool result before it even looks at `output.schema`.
 */
function assertPlainJson(value, path = '$') {
  if (value === null) return;
  const kind = typeof value;
  if (kind === 'string' || kind === 'boolean') return;
  if (kind === 'number') {
    assert.equal(Number.isFinite(value), true, `${path}: ${value} 不是有限数字`);
    return;
  }
  assert.notEqual(kind, 'undefined', `${path}: undefined 不是 JSON 值`);
  assert.equal(kind, 'object', `${path}: ${kind} 不是 JSON 值`);
  assert.equal(value instanceof Map, false, `${path}: Map 不是 JSON 值`);
  assert.equal(value instanceof Set, false, `${path}: Set 不是 JSON 值`);
  assert.equal(value instanceof Date, false, `${path}: Date 不是 JSON 值`);
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertPlainJson(item, `${path}[${index}]`));
    return;
  }
  for (const [key, child] of Object.entries(value)) assertPlainJson(child, `${path}.${key}`);
}

function validate(schema, value, path = '$', errors = []) {
  if (schema.enum !== undefined) {
    if (!schema.enum.includes(value)) errors.push(`${path}: ${JSON.stringify(value)} 不在 enum 内`);
    return errors;
  }
  if (schema.const !== undefined && value !== schema.const) {
    errors.push(`${path}: 不等于 const`);
    return errors;
  }
  if (schema.type !== undefined) {
    const actual = typeOf(value);
    const ok = schema.type === 'integer' ? actual === 'number' && Number.isInteger(value) : actual === schema.type;
    if (!ok) {
      errors.push(`${path}: 期望 ${schema.type}，实际 ${actual}`);
      return errors;
    }
  }
  if (typeOf(value) === 'object') {
    for (const required of schema.required ?? []) {
      if (!(required in value)) errors.push(`${path}: 缺少必填字段 ${required}`);
    }
    const properties = schema.properties ?? {};
    for (const [key, child] of Object.entries(value)) {
      if (!(key in properties)) {
        if (schema.additionalProperties === false) errors.push(`${path}: 不允许的字段 ${key}`);
        continue;
      }
      validate(properties[key], child, `${path}.${key}`, errors);
    }
  }
  if (typeOf(value) === 'array' && schema.items !== undefined) {
    value.forEach((item, index) => validate(schema.items, item, `${path}[${index}]`, errors));
  }
  return errors;
}

/* ------------------------------------------------------------------ *
 * T5 — registration, inject, output.render / output.schema
 * ------------------------------------------------------------------ */

test('T5: apply registers the bundle surface through a fake ctx', () => {
  const { ctx, tools, routes, sections, disposers } = makeCtx();
  apply(ctx, { index: makeIndex() });

  assert.equal(typeof name, 'string');
  assert.equal(name, 'partimento-lens');
  assert.deepEqual([...inject].sort(), ['systemPrompt', 'tools', 'webServer']);

  assert.equal(tools.length, 3);
  assert.deepEqual(
    tools.map((tool) => tool.name).sort(),
    ['partimento_counterpoint', 'partimento_get_example', 'partimento_search_pattern'],
  );
  for (const tool of tools) {
    assert.equal(typeof tool.description, 'string');
    assert.ok(tool.description.length > 0);
    assert.equal(tool.parameters.type, 'object');
    assert.equal(typeof tool.execute, 'function');
    assert.ok(tool.output && typeof tool.output === 'object');
    assert.equal(typeof tool.output.render, 'function');
    assert.equal(typeof tool.output.schema, 'object');
    assertDshSchemaSubset(tool.output.schema, `${tool.name}.output.schema`);
    // render must always return text blocks, even before any execution.
    const blocks = tool.output.render({}, {});
    assert.ok(Array.isArray(blocks));
    for (const block of blocks) {
      assert.equal(block.type, 'text');
      assert.equal(typeof block.text, 'string');
    }
  }

  assert.equal(routes.length, 1);
  assert.equal(routes[0].kind, 'prefix');
  assert.equal(routes[0].path, '/api/partimento');
  assert.equal(typeof routes[0].handler, 'function');

  assert.equal(sections.length, 1);

  // route + 3 tools + prompt + index-close effect
  assert.equal(disposers.length, 6);
  for (const disposer of disposers) assert.equal(typeof disposer, 'function');
});

test('T5: cordis.patch.yml and package.json agree on the bundle entry', async () => {
  const { readFile } = await import('node:fs/promises');
  const pkg = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.name, '@local/partimento-lens');
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml');
  assert.equal(pkg.exports['.'], './index.js');
  assert.equal(pkg.dependencies['fast-xml-parser'], '5.12.1');

  const patch = await readFile(new URL('../../cordis.patch.yml', import.meta.url), 'utf8');
  assert.match(patch, /id:\s*partimento-lens/);
  assert.match(patch, /name:\s*'@local\/partimento-lens'/);
});

/* ------------------------------------------------------------------ *
 * T5b — read-only HTTP self-check
 * ------------------------------------------------------------------ */

function handlerWith(index = makeIndex(), extra = {}) {
  const calls = { search: 0, counterpoint: 0 };
  const handler = createHandler({
    dbPath: '/tmp/corpus.sqlite',
    dbLabel: 'data/corpus.sqlite',
    getIndex: () => index,
    parsePitch: (text) => {
      const match = /^([A-G])([#b]?)(\d)$/.exec(text);
      if (!match) throw new Error(`E_PITCH: ${text}`);
      const base = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[match[1]];
      const alter = match[2] === '#' ? 1 : match[2] === 'b' ? -1 : 0;
      return { midi: (Number(match[3]) + 1) * 12 + base + alter };
    },
    searchBass: async () => {
      calls.search += 1;
      return { hits: [], tookMs: 1, index: { examples: 7, bass_events: 52 } };
    },
    counterpointAt: async () => {
      calls.counterpoint += 1;
      return { n: 2, positions: [], insufficient: [], examples: [] };
    },
    ...extra,
  });
  return { handler, calls };
}

test('T5b: GET health 200 through the ctx-registered handler', async () => {
  const { ctx, routes } = makeCtx();
  const index = makeIndex();
  apply(ctx, { index });
  const response = await invoke(routes[0].handler, { url: '/api/partimento/health', headers: LOCAL });
  assert.equal(response.status, 200);
  assert.equal(response.json.ok, true);
  assert.equal(response.json.data.plugin, 'partimento-lens');
  assert.equal(response.json.data.schema_user_version, 4);
  assert.equal(response.json.data.examples, 7);
  assert.equal(response.json.data.pattern_rows, 0);
  assert.equal(response.json.data.occurrence_rows, 0);
  assert.equal(index.calls.health, 1);
  assert.match(response.headers['Content-Type'], /application\/json/);
});

test('T5b: POST answers 405 E_METHOD without reading data', async () => {
  const { ctx, routes } = makeCtx();
  const index = makeIndex();
  apply(ctx, { index });
  const response = await invoke(routes[0].handler, {
    method: 'POST',
    url: '/api/partimento/health',
    headers: { ...LOCAL, 'content-type': 'application/json' },
  });
  assert.equal(response.status, 405);
  assert.equal(response.json.ok, false);
  assert.equal(response.json.error.code, 'E_METHOD');
  assert.equal(index.calls.health, 0);
});

test('T5b: evil Host / cross-site Origin / Sec-Fetch-Site are 403 before any data read', async () => {
  const { handler, calls } = handlerWith();

  const evilHost = await invoke(handler, {
    url: '/api/partimento/health',
    headers: { host: 'evil.com' },
  });
  assert.equal(evilHost.status, 403);
  assert.equal(evilHost.json.error.code, 'E_FORBIDDEN');

  const evilHostSearch = await invoke(handler, {
    url: '/api/partimento/search?bass=C3+D3',
    headers: { host: 'evil.com' },
  });
  assert.equal(evilHostSearch.status, 403);
  assert.equal(calls.search, 0);

  const crossOrigin = await invoke(handler, {
    url: '/api/partimento/health',
    headers: { ...LOCAL, origin: 'http://evil.com' },
  });
  assert.equal(crossOrigin.status, 403);

  const crossSite = await invoke(handler, {
    url: '/api/partimento/health',
    headers: { ...LOCAL, 'sec-fetch-site': 'cross-site' },
  });
  assert.equal(crossSite.status, 403);
});

test('T5b: all read routes are reachable and stay read-only', async () => {
  const { handler } = handlerWith();
  const health = await invoke(handler, { url: '/api/partimento/health', headers: LOCAL });
  assert.equal(health.status, 200);

  const search = await invoke(handler, { url: '/api/partimento/search?bass=C3+D3&maxHits=2', headers: LOCAL });
  assert.equal(search.status, 200);
  assert.deepEqual(search.json.data.query.bass, ['C3', 'D3']);
  assert.equal(search.json.data.maxHits, 2);

  const searchUpper = await invoke(handler, { url: '/api/partimento/search?bass=C3&upper=C4&maxHits=2', headers: LOCAL });
  assert.equal(searchUpper.status, 200);
  assert.deepEqual(searchUpper.json.data.query.upper, ['C4']);

  const badPitch = await invoke(handler, { url: '/api/partimento/search?bass=C3+H9', headers: LOCAL });
  assert.equal(badPitch.status, 400);
  assert.equal(badPitch.json.error.code, 'E_PITCH');
  assert.equal(badPitch.json.error.detail.input, 'H9');

  const badMaxHits = await invoke(handler, { url: '/api/partimento/search?bass=C3+D3&maxHits=99', headers: LOCAL });
  assert.equal(badMaxHits.status, 400);
  assert.equal(badMaxHits.json.error.code, 'E_BAD_REQUEST');

  const missing = await invoke(handler, { url: '/api/partimento/example/nope', headers: LOCAL });
  assert.equal(missing.status, 404);
  assert.equal(missing.json.error.code, 'E_NOT_FOUND');

  const example = await invoke(handler, { url: '/api/partimento/example/nc01_rule_octave_c', headers: LOCAL });
  assert.equal(example.status, 200);
  assert.equal(example.json.data.synthetic, true);
  assert.deepEqual(example.json.data.example.slicesByEvent, { b0: [{ id: 1, bass_event_id: 'b0', kind: 'hold' }] });

  const exampleNoSlices = await invoke(handler, {
    url: '/api/partimento/example/nc01_rule_octave_c?includeSlices=false',
    headers: LOCAL,
  });
  assert.equal(exampleNoSlices.status, 200);
  assert.equal('slicesByEvent' in exampleNoSlices.json.data.example, false);

  const counterpoint = await invoke(handler, { url: '/api/partimento/counterpoint?bass=G3+B3+C4', headers: LOCAL });
  assert.equal(counterpoint.status, 200);
  assert.deepEqual(counterpoint.json.data.query.bass, ['G3', 'B3', 'C4']);

  const cite = await invoke(handler, { url: '/api/partimento/cite?ref=%5B%5Ba%23p1%5D%5D', headers: LOCAL });
  assert.equal(cite.status, 500);
  assert.equal(cite.json.error.code, 'E_INTERNAL');
});

test('T5b: searchBass returning a bare hit array is wrapped into data.hits', async () => {
  const { handler } = handlerWith(makeIndex(), {
    searchBass: async () => [{ example_id: 'nc01_rule_octave_c', synthetic: true, alignment: [], figures: 'absent' }],
  });
  const response = await invoke(handler, { url: '/api/partimento/search?bass=C3+D3&maxHits=2', headers: LOCAL });
  assert.equal(response.status, 200);
  assert.equal(Array.isArray(response.json.data.hits), true);
  assert.equal(response.json.data.hits.length, 1);
  assert.equal(response.json.data.hits[0].example_id, 'nc01_rule_octave_c');
  assert.deepEqual(response.json.data.query.bass, ['C3', 'D3']);
  assert.equal(response.json.data.maxHits, 2);
});

test('T5b: cite route resolves through the injected resolver', async () => {
  const { handler } = handlerWith(makeIndex(), {
    resolveCite: (index, ref) => (ref === '[[partimento_art#p5]]' ? { ref, slug: 'partimento_art', book_page: 5 } : null),
  });
  const ok = await invoke(handler, {
    url: `/api/partimento/cite?ref=${encodeURIComponent('[[partimento_art#p5]]')}`,
    headers: LOCAL,
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.data.locator.slug, 'partimento_art');

  const unresolved = await invoke(handler, {
    url: `/api/partimento/cite?ref=${encodeURIComponent('[[missing#p1]]')}`,
    headers: LOCAL,
  });
  assert.equal(unresolved.status, 422);
  assert.equal(unresolved.json.error.code, 'E_CITE_UNRESOLVED');
});

/* ------------------------------------------------------------------ *
 * T5c — synchronous string system prompt section
 * ------------------------------------------------------------------ */

test('T5c: systemPrompt section text is a synchronous string with the §8 bans', () => {
  const { ctx, sections } = makeCtx();
  apply(ctx, { index: makeIndex() });
  const section = sections[0];
  assert.equal(section.name, PARTIMENTO_SECTION_NAME);
  assert.equal(typeof section.order, 'number');
  assert.equal(typeof section.text, 'string');
  assert.equal(typeof section.text.then, 'undefined');
  assert.match(section.text, /\[\[slug#pN\]\]/);
  assert.match(section.text, /prinner/);
  assert.match(section.text, /不要声称/);
  assert.match(section.text, /不要用/);
  assert.match(section.text, /通常/);
  assert.match(section.text, /insufficient/);

  const direct = createPromptSection();
  assert.equal(direct.text, section.text);
  assert.equal(typeof direct.text, 'string');
});

/* ------------------------------------------------------------------ *
 * Tools: manual parameter validation, structured output, render
 * ------------------------------------------------------------------ */

function toolDeps(overrides = {}) {
  const index = overrides.index ?? makeIndex();
  return {
    index,
    getIndex: () => index,
    parsePitch: (text) => {
      const match = /^([A-G])([#b]?)(\d)$/.exec(text);
      if (!match) throw new Error(`E_PITCH: ${text}`);
      const base = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[match[1]];
      const alter = match[2] === '#' ? 1 : match[2] === 'b' ? -1 : 0;
      return { midi: (Number(match[3]) + 1) * 12 + base + alter };
    },
    searchBass: overrides.searchBass ?? (async () => ({
      hits: [
        {
          example_id: 'nc01_rule_octave_c',
          tonic: 'C',
          mode: 'major',
          canonical: 'exact_canonical',
          cost: 0,
          figures: 'absent',
          alignment: [
            { q_index: 0, bass_seq: 0, cost: 0 },
            { q_index: 1, bass_seq: 1, cost: 0 },
          ],
          synthetic: true,
        },
      ],
      index: { examples: 7, bass_events: 52 },
      tookMs: 6.2,
    })),
    counterpointAt: overrides.counterpointAt ?? (async () => ({
      n: 2,
      n_examples: 1,
      positions: [
        {
          q_index: 0,
          bass: { name: 'G3', degree: 1, figure: '5', figure_kind: 'single' },
          intervals: [{ semitones: 7, diatonic: 4, quality: 'P', consonance: 'perfect', n: 1, n_examples: 1, refs: [{ example_id: 'nc04_fifth_six_asc', bass_event_id: 'b0' }] }],
          figures: [{ text: '5', n: 1 }],
          motions: [{ kind: 'contrary', n: 1 }],
        },
      ],
      insufficient: [{ q_index: 1, reason: '无样本（0 个例子在此位置有上方音）' }],
      examples: [{ example_id: 'nc04_fifth_six_asc', synthetic: true }],
    })),
    ...overrides.deps,
  };
}

function toolsByName(deps) {
  const tools = createTools(deps);
  return { tools, byName: Object.fromEntries(tools.map((tool) => [tool.name, tool])) };
}

test('tools: search execute returns structured data that matches output.schema', async () => {
  const { byName } = toolsByName(toolDeps());
  const tool = byName.partimento_search_pattern;
  const value = await tool.execute({ bass: ['C3', 'D3'], maxHits: 3 });
  assert.equal(value.query.bass[0], 'C3');
  assert.equal(value.maxHits, 3);
  assert.equal(value.includeSynthetic, true);
  assert.equal(value.hits.length, 1);
  assert.equal(value.hits[0].example_id, 'nc01_rule_octave_c');
  assert.equal(value.hits[0].key, 'C major');
  assert.equal(value.hits[0].synthetic, true);
  assert.equal(value.hits[0].cite, undefined);
  assert.deepEqual(validate(tool.output.schema, value), []);
  const blocks = tool.output.render({ bass: ['C3', 'D3'] }, value);
  assert.equal(blocks[0].type, 'text');
  assert.match(blocks[0].text, /命中 1 条/);
  assert.match(blocks[0].text, /synthetic/);
  assert.match(blocks[0].text, /对齐: C3→0 D3→1/);
});

test('tools: search execute accepts a bare-array searchBass result', async () => {
  const { byName } = toolsByName(toolDeps({
    searchBass: async () => [{
      example_id: 'nc01_rule_octave_c',
      tonic: 'C',
      mode: 'major',
      canonical: 'exact_canonical',
      cost: 0,
      figures: 'absent',
      alignment: [{ q_index: 0, bass_seq: 0, cost: 0 }],
      synthetic: true,
    }],
  }));
  const tool = byName.partimento_search_pattern;
  const value = await tool.execute({ bass: ['C3', 'D3'] });
  assert.equal(Array.isArray(value.hits), true);
  assert.equal(value.hits.length, 1);
  assert.equal(value.hits[0].example_id, 'nc01_rule_octave_c');
  assert.deepEqual(validate(tool.output.schema, value), []);
});

test('tools: get_example execute / not-found / render', async () => {
  const { byName } = toolsByName(toolDeps());
  const tool = byName.partimento_get_example;
  const value = await tool.execute({ example_id: 'nc01_rule_octave_c' });
  assert.equal(value.example_id, 'nc01_rule_octave_c');
  assert.equal(value.synthetic, true);
  assert.equal(value.cite, undefined);
  assert.deepEqual(validate(tool.output.schema, value), []);
  const blocks = tool.output.render({ example_id: 'nc01_rule_octave_c' }, value);
  assert.match(blocks[0].text, /nc01_rule_octave_c/);
  assert.match(blocks[0].text, /synthetic/);

  const missingDeps = toolDeps({ index: { health: () => ({}), getExample: () => null } });
  const missing = toolsByName(missingDeps).byName.partimento_get_example;
  await assert.rejects(
    () => missing.execute({ example_id: 'nope' }),
    (err) => err.code === 'E_NOT_FOUND' && /nope/.test(err.message),
  );
});

test('tools: get_example projects the core Map into lossless JSON', async () => {
  const { byName } = toolsByName(toolDeps());
  const tool = byName.partimento_get_example;

  const withSlices = await tool.execute({ example_id: 'nc01_rule_octave_c' });
  assertPlainJson(withSlices);
  assert.equal(withSlices.example.slicesByEvent instanceof Map, false);
  assert.deepEqual(withSlices.example.slicesByEvent, { b0: [{ id: 1, bass_event_id: 'b0', kind: 'hold' }] });
  assert.deepEqual(validate(tool.output.schema, withSlices), []);

  const withoutSlices = await tool.execute({ example_id: 'nc01_rule_octave_c', includeSlices: false });
  assertPlainJson(withoutSlices);
  assert.equal('slicesByEvent' in withoutSlices.example, false);
  assert.deepEqual(validate(tool.output.schema, withoutSlices), []);
});

test('json: assertPlainJson recursively rejects Map / Set / Date / undefined leaks', () => {
  assert.throws(() => assertPlainJson({ a: new Map() }), /Map 不是 JSON 值/);
  assert.throws(() => assertPlainJson({ a: { b: new Set() } }), /Set 不是 JSON 值/);
  assert.throws(() => assertPlainJson([new Date()]), /Date 不是 JSON 值/);
  assert.throws(() => assertPlainJson({ a: undefined }), /undefined 不是 JSON 值/);
  assert.throws(() => assertPlainJson({ a: [{ b: () => 1 }] }), /function 不是 JSON 值/);
  assert.doesNotThrow(() => assertPlainJson({ a: [1, 'x', null, { b: true }] }));
});

test('tools: golden non-empty array hits keep key / alignment / cite', async () => {
  const { byName } = toolsByName(toolDeps({
    searchBass: async () => [{
      example_id: 'partimento_art_01',
      synthetic: false,
      tonic: 'C',
      mode: 'major',
      canonical: 'exact_canonical',
      cost: 0,
      figures: '5',
      alignment: [
        { q_index: 0, bass_seq: 0, cost: 0 },
        { q_index: 1, bass_seq: 1, cost: 0 },
      ],
      cite: { text: '[[partimento_art#p5]] p.5' },
    }],
  }));
  const tool = byName.partimento_search_pattern;
  const value = await tool.execute({ bass: ['C3', 'D3'] });
  assert.equal(value.hits.length, 1);
  assert.equal(value.hits[0].synthetic, false);
  assert.equal(value.hits[0].key, 'C major');
  assert.equal(value.hits[0].figures, '5');
  assert.equal(value.hits[0].cite.text, '[[partimento_art#p5]] p.5');
  assert.deepEqual(value.hits[0].alignment, [
    { q_index: 0, bass_seq: 0, cost: 0 },
    { q_index: 1, bass_seq: 1, cost: 0 },
  ]);
  assertPlainJson(value);
  assert.deepEqual(validate(tool.output.schema, value), []);
  const blocks = tool.output.render({ bass: ['C3', 'D3'] }, value);
  assert.match(blocks[0].text, /出处: \[\[partimento_art#p5\]\]/);
});

test('tools: counterpoint execute keeps one position per query pitch and reports insufficient', async () => {
  const { byName } = toolsByName(toolDeps());
  const tool = byName.partimento_counterpoint;
  const value = await tool.execute({ bass: ['G3', 'B3', 'C4'] });
  assert.deepEqual(value.query, { bass: ['G3', 'B3', 'C4'] });
  assert.equal(value.n, 3);
  assert.equal(value.positions.length, 1);
  assert.equal(value.insufficient[0].q_index, 1);
  assert.deepEqual(validate(tool.output.schema, value), []);
  const blocks = tool.output.render({ bass: ['G3', 'B3', 'C4'] }, value);
  assert.match(blocks[0].text, /insufficient/);
  assert.match(blocks[0].text, /G3/);
});

test('tools: invalid parameters throw E_BAD_REQUEST naming the field', async () => {
  const { byName } = toolsByName(toolDeps());
  const search = byName.partimento_search_pattern;
  const example = byName.partimento_get_example;

  await assert.rejects(() => search.execute({ bass: ['C3'] }), (err) =>
    err.code === 'E_BAD_REQUEST' && /bass/.test(err.message) && /至少需要 2/.test(err.message));
  await assert.rejects(() => search.execute({ bass: ['H9', 'C3'] }), (err) =>
    err.code === 'E_BAD_REQUEST' && /bass\[0\]/.test(err.message) && /H9/.test(err.message));
  await assert.rejects(() => search.execute({ bass: ['C3', 'D3'], maxHits: 21 }), (err) =>
    err.code === 'E_BAD_REQUEST' && /maxHits/.test(err.message));
  await assert.rejects(() => search.execute({ bass: ['C3', 'D3'], nope: true }), (err) =>
    err.code === 'E_BAD_REQUEST' && /未知字段/.test(err.message) && /nope/.test(err.message));
  await assert.rejects(() => search.execute(null), (err) =>
    err.code === 'E_BAD_REQUEST');
  await assert.rejects(() => example.execute({ example_id: '' }), (err) =>
    err.code === 'E_BAD_REQUEST' && /example_id/.test(err.message));
  await assert.rejects(() => example.execute({ example_id: '../etc/passwd' }), (err) =>
    err.code === 'E_BAD_REQUEST' && /example_id/.test(err.message));
});
