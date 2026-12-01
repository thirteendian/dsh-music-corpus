/**
 * test/unit/client.test.mjs — task-16 Web client contract tests.
 *
 * Pure VM + static checks only: no browser, no real HTTP, no React renderer.
 * Covers the two slot registrations, shared panel id, query encoding, error
 * interpretation, synthetic citations, null figures, locale/package/icon files.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CLIENT_PATH = path.join(ROOT, 'client.js');
const PKG_PATH = path.join(ROOT, 'package.json');
const ICON_PATH = path.join(ROOT, 'icon.svg');

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function flatten(value, out = []) {
  if (value == null) return out;
  if (Array.isArray(value)) {
    for (const item of value) flatten(item, out);
    return out;
  }
  if (typeof value === 'object') {
    for (const item of Object.values(value)) flatten(item, out);
    return out;
  }
  out.push(String(value));
  return out;
}

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

function loadClient(options = {}) {
  const source = fs.readFileSync(CLIENT_PATH, 'utf8');
  let captured = null;
  const sandbox = {
    console,
    URLSearchParams,
    AbortController,
    setTimeout,
    clearTimeout,
    fetch: () => {
      throw new Error('client.js 不应在模块加载期发起网络请求');
    },
  };
  const loader = { load(spec) { captured = spec; } };
  sandbox.window = { __ModuleLoader__: loader };
  if (options.location) sandbox.window.location = options.location;
  sandbox.globalThis = sandbox;
  vm.runInNewContext(source, sandbox, { filename: 'client.js' });
  assert.ok(captured, 'client.js 必须调用 window.__ModuleLoader__.load');
  return { source, captured, sandbox };
}

function makeReact() {
  return {
    createElement: (type, props, ...children) => ({ type, props: { ...(props || {}), children } }),
    useState: (initial) => [initial, () => {}],
    useEffect: () => {},
    useRef: (initial) => ({ current: initial }),
  };
}

function makeContext() {
  const injectCalls = [];
  const registrations = [];
  const injectCleanups = [];
  const registerCleanups = [];
  let effectCleanup = null;
  const ctx = {
    effect(fn) {
      effectCleanup = fn();
      return effectCleanup;
    },
    slots: {
      inject(name, callback) {
        injectCalls.push(name);
        const cleanup = callback();
        injectCleanups.push(cleanup);
        return () => {
          injectCleanups.push(`inject:${name}`);
          if (typeof cleanup === 'function') cleanup();
        };
      },
      register(options, component) {
        registrations.push({ options, component });
        return () => registerCleanups.push(options.name);
      },
    },
  };
  return { ctx, injectCalls, registrations, injectCleanups, registerCleanups, getEffectCleanup: () => effectCleanup };
}

test('ModuleLoader id / factory：id 等于包名，只 require react，apply 用 ctx.effect', () => {
  const { source, captured } = loadClient();
  assert.equal(captured.id, readJson(PKG_PATH).name);
  assert.equal(typeof captured.factory, 'function');

  const required = [];
  const plugin = captured.factory((name) => {
    required.push(name);
    return makeReact();
  });
  assert.equal(plugin.inject.includes('slots'), true);
  assert.equal(typeof plugin.apply, 'function');
  assert.deepEqual(required, ['react'], '只允许 require react');
  assert.match(source, /ctx\.effect\s*\(/, '注册必须由 ctx.effect 管理');
  assert.doesNotMatch(source, /<iframe\b/i, '禁止 iframe');
  assert.doesNotMatch(source, /require\(\s*['"]@deepseek-ai\/dsh-client-/, '禁止 require dsh-client 包');
  assert.doesNotMatch(source, /sidebarRight|sidebar\.right/, '禁止使用右侧栏');
  assert.doesNotMatch(source, /(?:localhost|127\.0\.0\.1|0\.0\.0\.0):\d{2,5}/, '禁止写死 host/port');
  assert.doesNotMatch(source, /#[0-9a-fA-F]{3,8}\b/, 'client.js 不得写死颜色（主题变量除外）');
  assert.match(source, /credentials:\s*'same-origin'/, '请求必须同源 credentials');
});

test('slot 注册：main 与 sidebar.panellist 使用同一个 music-corpus id', () => {
  const { captured } = loadClient();
  const plugin = captured.factory(() => makeReact());
  const box = makeContext();
  const cleanup = plugin.apply(box.ctx);

  assert.deepEqual(box.injectCalls, ['main', 'sidebar.panellist']);
  assert.equal(box.registrations.length, 2);

  const main = box.registrations.find((row) => row.options.name === 'main');
  const side = box.registrations.find((row) => row.options.name === 'sidebar.panellist');
  assert.ok(main, '缺少 main 注册');
  assert.ok(side, '缺少 sidebar.panellist 注册');
  assert.equal(main.options.key, 'music-corpus');
  assert.equal(side.options.id, 'music-corpus');
  assert.equal(main.options.key, side.options.id, '两个 panel id 必须一致');
  assert.equal(Number.isInteger(side.options.order), true);
  assert.equal(typeof side.options.label, 'function');
  assert.equal(side.options.label(), '音乐语料库');
  assert.equal(typeof main.component, 'function');
  assert.equal(typeof side.component, 'function');
  assert.equal(box.getEffectCleanup(), cleanup, 'apply 必须返回 ctx.effect 的清理函数');

  cleanup();
  assert.equal(box.registerCleanups.length, 2);
});

test('查询编码：bass 必填、upper 可选、maxHits 1–20、includeSynthetic 布尔化', () => {
  const { captured } = loadClient();
  const plugin = captured.factory(() => makeReact());
  const api = captured.factory.__internals;

  const encoded = api.buildSearchParams({
    bass: ' C3, D3+E3 ',
    upper: ' C4 ',
    maxHits: '5',
    includeSynthetic: true,
  });
  assert.deepEqual(plain(encoded), {
    bass: 'C3 D3 E3',
    upper: 'C4',
    maxHits: '5',
    includeSynthetic: 'true',
  });
  assert.equal(
    new URLSearchParams(encoded).toString(),
    'bass=C3+D3+E3&upper=C4&maxHits=5&includeSynthetic=true',
  );

  assert.deepEqual(plain(api.buildSearchParams({ bass: 'G3 B3', includeSynthetic: false })), {
    bass: 'G3 B3',
    maxHits: '5',
    includeSynthetic: 'false',
  });
  assert.equal(api.apiUrl('/search', encoded), '/api/partimento/search?bass=C3+D3+E3&upper=C4&maxHits=5&includeSynthetic=true');
  assert.equal(api.apiUrl('/health', null), '/api/partimento/health');
  assert.throws(() => api.buildSearchParams({ bass: '   ' }), /bass 必填/);
  assert.throws(() => api.buildSearchParams({ bass: 'C3 D3', maxHits: 0 }), /1–20/);
  assert.throws(() => api.buildSearchParams({ bass: 'C3 D3', maxHits: 21 }), /1–20/);
  assert.deepEqual(plain(api.buildCounterpointParams({ bass: 'G3 B3 C4' })), { bass: 'G3 B3 C4' });
  assert.equal(plugin.inject[0], 'slots');
});

test('错误处理：{ok:false} 与 HTTP 失败都带 code，file: 协议明确提示', () => {
  const { captured } = loadClient();
  captured.factory(() => makeReact());
  const api = captured.factory.__internals;

  assert.deepEqual(plain(api.interpretResponse({ ok: true, status: 200 }, { ok: true, data: { x: 1 } })), {
    ok: true,
    data: { x: 1 },
  });

  const business = api.interpretResponse(
    { ok: true, status: 200 },
    { ok: false, error: { code: 'E_INDEX_EMPTY', message: '索引不可用' } },
  );
  assert.equal(business.ok, false);
  assert.equal(business.error.code, 'E_INDEX_EMPTY');
  assert.match(api.describeError(Object.assign(new Error(business.error.message), business.error)), /E_INDEX_EMPTY: 索引不可用/);

  const http = api.interpretResponse({ ok: false, status: 503 }, null);
  assert.equal(http.ok, false);
  assert.equal(http.error.code, 'HTTP_503');

  assert.match(api.apiBlockedReason({ protocol: 'file:' }), /file: 协议/);
  assert.match(api.apiBlockedReason({ protocol: 'file:' }), /DSH Web/);
  assert.equal(api.apiBlockedReason({ protocol: 'http:', hostname: 'localhost' }), null);
  assert.equal(api.apiBlockedReason({ protocol: 'http:', hostname: '127.0.0.1' }), null);
  assert.equal(api.apiBlockedReason({ protocol: 'https:', hostname: '[::1]' }), null);
});

test('环境边界：非 loopback 给出提示并跳过请求', async () => {
  const remote = loadClient({ location: { protocol: 'https:', hostname: 'example.com' } });
  const plugin = remote.captured.factory(() => makeReact());
  assert.equal(typeof plugin.apply, 'function');
  const api = remote.captured.factory.__internals;
  assert.match(api.apiBlockedReason(remote.sandbox.window.location), /不是本机 loopback/);
  assert.match(api.apiBlockedReason(remote.sandbox.window.location), /已跳过/);
  assert.equal(api.apiBlockedReason({ protocol: 'https:', hostname: 'localhost' }), null);
  assert.equal(api.isLoopbackHostname('::1'), true);
  assert.equal(api.isLoopbackHostname('[::1]'), true);
  assert.equal(api.isLoopbackHostname('192.168.1.2'), false);

  let calls = 0;
  remote.sandbox.fetch = () => {
    calls += 1;
    throw new Error('非 loopback 不应发起请求');
  };
  await assert.rejects(api.fetchJson('/health', null), (error) => {
    assert.equal(error.code, 'E_ENVIRONMENT');
    assert.match(error.message, /已跳过/);
    return true;
  });
  assert.equal(calls, 0, '环境不可用时必须跳过 fetch');
});

test('synthetic / figure null：合成例无书页出处，空数字不回落 5/3', () => {
  const { captured } = loadClient();
  captured.factory(() => makeReact());
  const api = captured.factory.__internals;

  const synthetic = api.formatCitation({ text: '[[fake#p1]]', display: null }, true);
  assert.equal(synthetic, '合成例 · 无书页出处');
  assert.doesNotMatch(synthetic, /\[\[/);
  assert.equal(api.formatCitation({ text: '[[fake#p1]]', synthetic: true }, false), '合成例 · 无书页出处');

  const display = 'partimento_art p.5（PDF p.10）';
  assert.equal(api.formatCitation({ text: '[[partimento_art#p5]]', display }, false), display);
  assert.equal(api.formatCitation({ text: '[[partimento_art#p5]]', slug: 'partimento_art', bookPage: 5 }, false), 'partimento_art p.5');
  assert.doesNotMatch(api.formatCitation({ text: '[[partimento_art#p5]]' }, false), /\[\[/);
  assert.equal(api.formatCitation(null, false), '无出处');

  assert.equal(api.formatFigure(null), '无数字');
  assert.equal(api.formatFigure(undefined), '无数字');
  assert.match(api.formatFigure(''), /空/);
  assert.equal(api.formatFigure('5'), '5');
  assert.ok(!/5|3/.test(api.formatFigure(null)), 'null figure 不得回落 5/3');
  assert.equal(api.formatFigureKind('absent'), '无数字');

  assert.equal(api.locatorDisplay({ display: 'partimento_art p.5（PDF p.10）', machine: '[[partimento_art#p5]]' }), 'partimento_art p.5（PDF p.10）');
  assert.equal(api.locatorDisplay({}), '—');
  assert.doesNotMatch(api.locatorDisplay({ machine: '[[x#p1]]' }), /\[\[/);
});

test('数据格式化：health 统计、小语料提示、音程/运动、slices 展平', () => {
  const { captured } = loadClient();
  captured.factory(() => makeReact());
  const api = captured.factory.__internals;

  assert.deepEqual(
    plain(api.healthCards({ examples: 7, bass_events: 52, slices: 96, locators: 3, pending: 0 }).map((c) => [c.label, c.value])),
    [['例', 7], ['低音事件', 52], ['slices', 96], ['locators', 3], ['pending', 0]],
  );
  assert.equal(api.healthCards(null)[0].value, 0);
  assert.match(api.corpusSizeNotice({ examples: 7 }), /很小/);
  assert.match(api.corpusSizeNotice({ examples: 0 }), /为空/);
  assert.equal(api.formatInterval({ semitones: 7, diatonic: 4, quality: 'P' }), '7 半音 / 4 度（P）');
  assert.equal(api.formatInterval(null), '—');
  assert.equal(api.formatMotion('contrary'), '反向');
  assert.equal(api.formatMotion('weird'), 'weird');
  assert.equal(api.formatConsonance('perfect'), '完全协和');
  assert.equal(api.exampleTitle({ example_id: 'nc01' }), 'nc01');
  assert.equal(api.exampleMeta({ key: 'C major' }), 'C major');
  assert.equal(api.exampleMeta({ key: { label: 'D minor' }, composer: 'X' }), 'D minor · X');
  assert.equal(api.exampleMeta({ key: 'C major', mode: 'major' }), 'C major');

  const rows = api.flattenSlices({
    events: [{ id: 'b0', seq: 0 }, { id: 'b1', seq: 1 }],
    slicesByEvent: { b0: [{ id: 's0' }, { id: 's1' }], b1: [] },
  });
  assert.equal(rows.length, 2);
  assert.equal(rows[0].slice.id, 's0');
});

test('package.json：exports / files / dsh.client 与冻结契约一致', () => {
  const pkg = readJson(PKG_PATH);
  assert.equal(pkg.name, '@local/partimento-lens');
  assert.equal(pkg.exports['.'], './index.js');
  assert.equal(pkg.exports['./client'], './client.js');
  assert.equal(pkg.exports['./icon'], './icon.svg');
  assert.equal(pkg.exports['./locale/*.json'], './locale/*.json');
  for (const required of ['index.js', 'client.js', 'locale', 'icon.svg']) {
    assert.ok(pkg.files.includes(required), `files 缺少 ${required}`);
  }
  assert.deepEqual(pkg.dsh.client, {
    platform: 'web',
    immediately: true,
    inject: ['@deepseek-ai/dsh-client-ui-sidebar'],
  });
});

test('locale / icon / DETAIL：标题、四视图文案、SVG 体积', () => {
  const zh = readJson(path.join(ROOT, 'locale/zh.json'));
  const en = readJson(path.join(ROOT, 'locale/en.json'));
  assert.equal(zh.meta.title, '音乐语料库');
  assert.equal(en.meta.title, 'Music Corpus');
  const flat = flatten(zh).join('\n');
  for (const label of ['谱例库', '低音检索', '对位统计', '出处管理']) {
    assert.ok(flat.includes(label), `locale 缺少 ${label}`);
  }
  for (const discipline of ['范式判定', '事件视图', 'file:']) {
    assert.ok(flat.includes(discipline), `locale 缺少纪律文案 ${discipline}`);
  }

  const icon = fs.readFileSync(ICON_PATH, 'utf8');
  assert.match(icon, /^\s*<svg\b/i);
  assert.match(icon, /viewBox="0 0 24 24"/);
  assert.ok(fs.statSync(ICON_PATH).size <= 256 * 1024);

  const detailPath = path.join(ROOT, 'docs/DETAIL.zh.md');
  assert.ok(fs.existsSync(detailPath), '缺少 docs/DETAIL.zh.md');
  const detail = fs.readFileSync(detailPath, 'utf8');
  assert.ok(detail.length > 500, 'DETAIL.zh.md 内容过短');
  assert.match(detail, /合成例/);
  assert.match(detail, /事件视图/);
});
