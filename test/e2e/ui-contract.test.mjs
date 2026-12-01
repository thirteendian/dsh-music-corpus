/**
 * test/e2e/ui-contract.test.mjs — owner G, second-wave independent QA.
 *
 * Covers the frozen (task-14/15/16) "音乐语料库" UI/API contract without touching
 * implementation files:
 *   - package.json exports/files/dsh.client and client module id consistency;
 *   - locale/zh(/en) JSON, icon size, client.js syntax and forbidden patterns;
 *   - runtime registration through window.__ModuleLoader__.load + a recording ctx
 *     (main key=music-corpus, sidebar.panellist id=music-corpus, label 中文);
 *   - GET /examples (7 synthetic summaries, no events) and GET /locators
 *     (3 rows, display/machine form) on a temp sandbox DB — real data untouched;
 *   - read-only HTTP (DB hash stable, POST → 405, evil Host → 403, unknown 404).
 *
 * This is static + VM + headless HTTP evidence only: no real browser pixels/click.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import vm from 'node:vm';
import {
  ROOT, API_CORE, exampleIds, exists, importCore, makeSandbox, sha256File,
} from './helpers.mjs';

const PKG_PATH = path.join(ROOT, 'package.json');
const CLIENT_PATH = path.join(ROOT, 'client.js');
const LOCATORS_PATH = path.join(ROOT, 'corpus/locators.json');
const pkg = JSON.parse(fs.readFileSync(PKG_PATH, 'utf8'));
const locators = JSON.parse(fs.readFileSync(LOCATORS_PATH, 'utf8'));

function readText(rel) {
  assert.ok(exists(path.join(ROOT, rel)), `缺少产物 ${rel}（UI/API 侧尚未落地）`);
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function clientSource() {
  return readText('client.js');
}

function flatten(value, out = []) {
  if (value == null) return out;
  if (Array.isArray(value)) {
    for (const v of value) flatten(v, out);
    return out;
  }
  if (typeof value === 'object') {
    for (const v of Object.values(value)) flatten(v, out);
    return out;
  }
  out.push(String(value));
  return out;
}

function safeJson(value) {
  return JSON.stringify(value, (_k, v) => (typeof v === 'function' ? '[fn]' : v));
}

/** A recording context: known methods are explicit, unknown paths are generic proxies. */
function makeRecordingCtx({ localeTable }) {
  const calls = [];
  const disposers = [];
  const record = (name, args) => calls.push({ name, args });

  function makeCallable(name) {
    const fn = (...args) => {
      record(name, args);
      if (/\.inject(?:$|\(\))/.test(name)) {
        const cb = [...args].reverse().find((a) => typeof a === 'function');
        if (cb) cb(proxy);
      }
      return makeCallable(`${name}()`);
    };
    return new Proxy(fn, {
      get(target, prop) {
        if (prop === 'then') return undefined;
        if (!(prop in target)) target[prop] = makeCallable(`${name}.${String(prop)}`);
        return target[prop];
      },
    });
  }

  const text = (key) => {
    if (typeof key !== 'string') return key;
    if (Object.prototype.hasOwnProperty.call(localeTable, key)) return localeTable[key];
    const parts = key.split('.');
    let cur = localeTable;
    for (const p of parts) {
      if (cur == null || typeof cur !== 'object') return key;
      cur = cur[p];
    }
    return cur == null ? key : cur;
  };

  const base = {
    effect(fn) {
      record('effect', [fn]);
      if (typeof fn === 'function') disposers.push(fn());
    },
    inject(...args) {
      record('inject', args);
      const cb = [...args].reverse().find((a) => typeof a === 'function');
      if (cb) cb(proxy);
    },
    locale: {
      t: (key, opts) => {
        record('locale.t', [key, opts]);
        return text(key);
      },
      get: (key) => text(key),
    },
  };

  const proxy = new Proxy(base, {
    get(target, prop) {
      if (prop === 'then') return undefined;
      if (prop === Symbol.toPrimitive) return () => '[ctx]';
      if (!(prop in target)) target[prop] = makeCallable(String(prop));
      return target[prop];
    },
  });

  return { ctx: proxy, calls, disposers };
}

function loadClientModule() {
  const source = clientSource();
  let captured = null;
  const loader = {
    load(spec) {
      captured = spec;
    },
  };
  const documentStub = {
    createElement: () => ({ style: {}, setAttribute() {}, appendChild() {}, addEventListener() {} }),
    addEventListener() {},
    querySelector: () => null,
    head: { appendChild() {} },
    body: { appendChild() {} },
  };
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    document: documentStub,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    fetch: () => {
      throw new Error('client.js 不应在模块加载期发起网络请求');
    },
    __ModuleLoader__: loader,
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  vm.runInNewContext(source, sandbox, { filename: 'client.js' });
  assert.ok(captured, 'client.js 未调用 window.__ModuleLoader__.load({...})');
  return { captured, source };
}

// ------------------------------------------------------------------ static

test('package.json：exports / files / dsh.client 与冻结契约一致', () => {
  assert.equal(pkg.name, '@local/partimento-lens', '包名必须保持 @local/partimento-lens');
  assert.ok(pkg.exports, 'package.json 必须有 exports');
  assert.ok(pkg.exports['./client'], "exports 必须包含 './client'");
  assert.equal(pkg.exports['.'], './index.js');
  assert.ok(pkg.exports['./icon'], "exports 必须包含 './icon'");
  const localeExports = Object.keys(pkg.exports).filter((k) => k.startsWith('./locale/'));
  assert.ok(localeExports.length >= 1, "exports 必须包含 './locale/*.json'（zh/en 均可解析到）");

  assert.ok(Array.isArray(pkg.files), 'package.json 必须有 files 白名单');
  for (const needed of ['index.js', 'client.js', 'locale', 'icon.svg']) {
    assert.ok(pkg.files.includes(needed), `files 必须包含 ${needed}（实际 ${JSON.stringify(pkg.files)}）`);
  }

  const dshClient = pkg.dsh?.client;
  assert.ok(dshClient && typeof dshClient === 'object', 'dsh.client 必须存在');
  assert.equal(dshClient.platform, 'web', 'dsh.client.platform 必须是 web');
  assert.equal(dshClient.immediately, true, 'dsh.client.immediately 必须是 true');
  assert.ok(Array.isArray(dshClient.inject), 'dsh.client.inject 必须是数组');
  for (const dep of dshClient.inject) {
    assert.match(dep, /^@deepseek-ai\//, `dsh.client.inject 只允许官方包：${dep}`);
  }
  assert.ok(!dshClient.inject.some((d) => d.includes('primitives')), '不得把 primitives 塞进 dsh.client.inject');
  assert.ok(dshClient.inject.some((d) => d.includes('sidebar')), 'dsh.client.inject 必须激活官方 sidebar 包');
  assert.equal(pkg.exports['./client'], './client.js', "exports['./client'] 必须指向 client.js");
});

test('locale：zh/en 可解析，中文 meta.title 为「音乐语料库」', () => {
  const zh = JSON.parse(readText('locale/zh.json'));
  const en = JSON.parse(readText('locale/en.json'));
  assert.equal(zh.meta?.title, '音乐语料库', 'locale/zh.json meta.title 必须是「音乐语料库」');
  assert.ok(en && typeof en === 'object', 'locale/en.json 必须是对象');
  const flatZh = flatten(zh).join('\n');
  for (const view of ['谱例库', '低音检索', '对位统计', '出处管理']) {
    assert.ok(flatZh.includes(view), `中文 locale 缺少视图文案「${view}」`);
  }
});

test('icon.svg：根元素为 svg 且不超过 256 KiB', () => {
  const iconPath = path.join(ROOT, 'icon.svg');
  assert.ok(exists(iconPath), '缺少 icon.svg');
  const stat = fs.statSync(iconPath);
  assert.ok(stat.size > 0 && stat.size <= 256 * 1024, `icon.svg 体积越界：${stat.size}`);
  const text = fs.readFileSync(iconPath, 'utf8');
  assert.match(text, /^\s*(?:<\?xml[^>]*\?>\s*)?<svg\b/i, 'icon.svg 必须是 SVG 根元素');
  assert.match(text, /viewBox=/i, 'icon.svg 应带 viewBox');
});

test('client.js：语法通过，且无 iframe / dsh-client require / 右侧栏冒充 / 写死端口', () => {
  const source = clientSource();
  const check = spawnSync(process.execPath, ['--check', CLIENT_PATH], { encoding: 'utf8' });
  assert.equal(check.status, 0, `node --check client.js 失败：\n${check.stderr}`);

  assert.doesNotMatch(source, /<iframe\b/i, '不得使用 iframe');
  assert.doesNotMatch(source, /require\(\s*['"]@deepseek-ai\/dsh-client-ui-/, '不得 require dsh-client 包');
  assert.doesNotMatch(source, /require\(\s*['"]dsh-client/, '不得 require dsh-client');
  assert.doesNotMatch(source, /sidebarRight|sidebar\.right/, '不得冒充右侧栏（sidebarRight / sidebar.right）');
  assert.doesNotMatch(source, /(?:localhost|127\.0\.0\.1|0\.0\.0\.0):\d{2,5}/, '不得写死端口');
  assert.match(source, /__ModuleLoader__\s*\.\s*load\s*\(/, '必须通过 window.__ModuleLoader__.load 注册');
  assert.match(source, /ctx\.effect\s*\(/, '注册与监听必须用 ctx.effect 回收');
});

test('client.js：模块 id 等于包名，factory 返回 { inject, apply }', () => {
  const { captured } = loadClientModule();
  assert.equal(captured.id, pkg.name, 'ModuleLoader.id 必须等于包名');
  assert.equal(typeof captured.factory, 'function', 'factory 必须是函数');
  const React = {
    createElement: (type, props, ...children) => ({ type, props: { ...(props || {}), children } }),
    Fragment: Symbol('Fragment'),
    useState: (initial) => [initial, () => {}],
    useEffect: (fn) => { try { fn(); } catch { /* 组件未挂载时允许不执行 */ } },
    useMemo: (fn) => fn(),
    useCallback: (fn) => fn,
    useRef: (initial) => ({ current: initial }),
    useContext: () => ({}),
    createContext: (v) => ({ Provider: (p) => p?.children ?? null, Consumer: () => null, _current: v }),
    forwardRef: (fn) => fn,
    memo: (fn) => fn,
  };
  const requireStub = (name) => {
    if (name === 'react' || name === 'react/jsx-runtime' || name === 'react/jsx-dev-runtime') {
      return name === 'react' ? React : { jsx: (t, p) => React.createElement(t, p), jsxs: (t, p) => React.createElement(t, p) };
    }
    throw new Error(`client.js 不得 require 额外依赖：${name}`);
  };
  let mod = captured.factory(requireStub);
  if (mod && typeof mod.then === 'function') {
    return mod.then((resolved) => {
      assert.equal(typeof resolved?.apply, 'function', 'factory 必须返回 { inject, apply }');
    });
  }
  assert.equal(typeof mod?.apply, 'function', 'factory 必须返回 { inject, apply }');
});

test('运行时注册：main 与 sidebar.panellist 同 music-corpus，label 中文', async () => {
  const { captured } = loadClientModule();
  const zh = JSON.parse(fs.readFileSync(path.join(ROOT, 'locale/zh.json'), 'utf8'));
  // flattened locale lookup used by ctx.locale.t
  const table = {};
  (function walk(obj, prefix) {
    for (const [k, v] of Object.entries(obj)) {
      const key = prefix ? `${prefix}.${k}` : k;
      if (v && typeof v === 'object') walk(v, key);
      else table[key] = v;
    }
  })(zh, '');

  const React = {
    createElement: (type, props, ...children) => ({ type, props: { ...(props || {}), children } }),
    Fragment: Symbol('Fragment'),
    useState: (initial) => [initial, () => {}],
    useEffect: (fn) => { try { fn(); } catch { /* noop */ } },
    useMemo: (fn) => fn(),
    useCallback: (fn) => fn,
    useRef: (initial) => ({ current: initial }),
    useContext: () => ({}),
    createContext: () => ({ Provider: (p) => p?.children ?? null, Consumer: () => null }),
    forwardRef: (fn) => fn,
    memo: (fn) => fn,
  };
  const requireStub = (name) => {
    if (name === 'react') return React;
    if (name.startsWith('react/')) return { jsx: (t, p) => React.createElement(t, p), jsxs: (t, p) => React.createElement(t, p) };
    throw new Error(`client.js 不得 require 额外依赖：${name}`);
  };
  const mod = await captured.factory(requireStub);
  assert.equal(typeof mod.apply, 'function', 'factory 必须返回 apply');

  const { ctx, calls, disposers } = makeRecordingCtx({ localeTable: table });
  await mod.apply(ctx);

  const flat = calls.map((c) => `${c.name} ${safeJson(c.args)}`).join('\n');
  const musicRefs = calls.filter((c) => safeJson(c.args).includes('music-corpus'));
  assert.ok(musicRefs.length >= 2, `music-corpus 至少出现两次（main + panellist），实际 ${musicRefs.length} 次调用`);
  assert.ok(/main/.test(flat), '缺少 main 注册');
  assert.ok(/panellist/.test(flat), '缺少 sidebar.panellist 注册');
  assert.ok(!/sidebarRight|sidebar\.right/.test(flat), '不得注册到右侧栏');

  const registerCalls = calls.filter((c) => c.name.endsWith('register'));
  const mainReg = registerCalls.find((c) => c.args.some((a) => a && typeof a === 'object' && a.name === 'main' && a.key === 'music-corpus'));
  assert.ok(mainReg, '未找到 main 注册（name=main, key=music-corpus）');

  const panellist = registerCalls.find((c) => c.args.some((a) => a && typeof a === 'object' && a.name === 'sidebar.panellist'));
  assert.ok(panellist, '未找到 panellist 注册调用');
  const panellistDef = panellist.args.find((a) => a && typeof a === 'object' && a.name === 'sidebar.panellist');
  assert.equal(panellistDef.id, 'music-corpus', 'panellist 注册必须绑定 id=music-corpus');
  const label = typeof panellistDef.label === 'function' ? panellistDef.label() : panellistDef.label;
  assert.equal(label, '音乐语料库', 'panellist label 必须是中文「音乐语料库」');
  assert.ok(panellistDef.order === undefined || typeof panellistDef.order === 'number', 'panellist order 必须是数字');
  assert.ok(disposers.length >= 0);
});

test('关键视图/状态静态证据：synthetic、figure null、insufficient、四视图、非谱面', () => {
  const source = clientSource();
  const zhText = readText('locale/zh.json');
  const union = `${source}\n${zhText}`;

  assert.match(union, /合成例/, '必须提示「合成例」');
  assert.match(union, /无书页出处/, '合成例必须提示「无书页出处」');
  assert.ok(
    /figure_kind\s*===\s*['"]absent['"]|figure\s*===?\s*null|figure\s*\?\?/.test(source),
    'figure 缺省（absent/null）时不得猜测补 5/3 —— 需要显式判空渲染',
  );
  assert.match(union, /insufficient/, '对位视图必须展示 insufficient（不编造）');
  for (const view of ['谱例库', '低音检索', '对位统计', '出处管理']) {
    assert.ok(union.includes(view), `缺少视图「${view}」`);
  }
  assert.match(union, /非谱面|非雕版谱面|事件表/, '事件视图必须标注非谱面');
  assert.match(union, /加载|loading/i, '缺少加载态');
  assert.match(union, /错误|error/i, '缺少错误态');
  assert.match(union, /空|暂无|empty/i, '缺少空态');
  assert.match(source, /file:/, '必须提示 file: 协议不可用');
});

// --------------------------------------------------------------------- API

let box;
let index;
let server;
let base;

function get(pathname, init) {
  return fetch(`${base}${pathname}`, init);
}

function getRaw(pathname, hostHeader) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port: server.address().port, path: `${API_CORE}${pathname}`, headers: { Host: hostHeader } },
      (res) => {
        let body = '';
        res.on('data', (d) => { body += d; });
        res.on('end', () => {
          try { resolve({ status: res.statusCode, headers: res.headers, body: JSON.parse(body) }); }
          catch (err) { reject(err); }
        });
      },
    );
    req.on('error', reject);
    req.end();
  });
}

before(async () => {
  box = await makeSandbox();
  await box.rebuild();
  index = await box.open();
  const [{ createHandler }, { parsePitch }, { searchBass }, { counterpointAt }] = await Promise.all([
    importCore('src/host/http.mjs'),
    importCore('src/core/pitch.mjs'),
    importCore('src/core/search.mjs'),
    importCore('src/core/counterpoint.mjs'),
  ]);
  const handler = createHandler({
    dbPath: box.dbPath,
    dbLabel: 'ui-test-sandbox',
    getIndex: () => index,
    parsePitch,
    searchBass,
    counterpointAt,
  });
  server = http.createServer(handler);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  base = `http://127.0.0.1:${server.address().port}${API_CORE}`;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (box) box.cleanup();
});

test('GET /examples：7 条 synthetic 摘要，字段齐全且不带 events', async () => {
  const beforeHash = sha256File(box.dbPath);
  const res = await get('/examples');
  assert.equal(res.status, 200, `GET /examples 应 200，实际 ${res.status}`);
  const body = await res.json();
  assert.equal(body.ok, true, `GET /examples 失败：${JSON.stringify(body)}`);
  const data = body.data;
  assert.ok(data && Array.isArray(data.examples), 'data.examples 必须是数组');
  const ids = exampleIds();
  assert.equal(data.total, ids.length, `total 应等于 ${ids.length}`);
  assert.equal(data.examples.length, ids.length);

  for (const row of data.examples) {
    assert.ok(ids.includes(row.example_id), `未知 example_id：${row.example_id}`);
    for (const field of ['title', 'composer', 'work', 'key', 'mode', 'kind', 'synthetic', 'cite', 'counts', 'features']) {
      assert.ok(Object.prototype.hasOwnProperty.call(row, field), `${row.example_id} 缺字段 ${field}`);
    }
    assert.equal(row.synthetic, true, `${row.example_id} 本轮全部是 synthetic`);
    assert.equal(row.cite, null, `${row.example_id} synthetic 的 cite 必须为 null`);
    assert.equal(typeof row.counts, 'object', `${row.example_id} counts 必须是对象`);
    assert.equal(typeof row.counts.bass_events, 'number', `${row.example_id} counts.bass_events`);
    assert.equal(typeof row.counts.slices, 'number', `${row.example_id} counts.slices`);
    assert.ok(Array.isArray(row.features), `${row.example_id} features 必须是数组`);
    assert.ok(!('events' in row), `${row.example_id} 摘要不得返回 events`);
    assert.ok(!('score' in row) && !('xml' in row), `${row.example_id} 摘要不得返回谱面原文`);
  }
  assert.equal(sha256File(box.dbPath), beforeHash, 'GET /examples 不得写 DB');
});

test('GET /locators：3 行出处，display/machine 与契约展示形式一致', async () => {
  const res = await get('/locators');
  assert.equal(res.status, 200, `GET /locators 应 200，实际 ${res.status}`);
  const body = await res.json();
  assert.equal(body.ok, true, `GET /locators 失败：${JSON.stringify(body)}`);
  const data = body.data;
  assert.equal(data.total, locators.length);
  assert.equal(data.locators.length, locators.length);
  for (const loc of locators) {
    const row = data.locators.find((r) => r.id === loc.locator_id || r.slug === loc.slug);
    assert.ok(row, `缺少 locator ${loc.locator_id}`);
    for (const field of ['id', 'slug', 'book_page', 'pdf_page', 'anchor_label', 'resolve_state', 'display', 'machine']) {
      assert.ok(Object.prototype.hasOwnProperty.call(row, field), `${loc.locator_id} 缺字段 ${field}`);
    }
    assert.equal(row.slug, loc.slug);
    assert.equal(row.book_page, loc.book_page);
    assert.equal(row.pdf_page, loc.pdf_page);
    assert.equal(row.anchor_label, loc.anchor_label);
    assert.equal(row.resolve_state, loc.resolve_state);
    assert.equal(row.display, `${loc.slug} p.${loc.book_page}（PDF p.${loc.pdf_page}）`,
      `display 必须是「slug p.N（PDF p.M）」：${row.display}`);
    assert.equal(row.machine, loc.text, `machine 必须与 locators.json 的 [[slug#pN]] 一致：${row.machine}`);
  }
});

test('UI API 只读：GET 前后 DB 哈希不变', async () => {
  const h1 = sha256File(box.dbPath);
  await get('/examples');
  await get('/locators');
  const h2 = sha256File(box.dbPath);
  assert.equal(h2, h1, 'UI API 只读，DB 哈希必须前后一致');
});

test('GET-only：POST /examples 与 POST /locators → 405 E_METHOD（Allow: GET）', async () => {
  for (const p of ['/examples', '/locators']) {
    const res = await get(p, { method: 'POST' });
    assert.equal(res.status, 405, `POST ${p} 应 405，实际 ${res.status}`);
    const body = await res.json();
    assert.equal(body.ok, false);
    assert.equal(body.error?.code, 'E_METHOD');
    assert.match(String(res.headers.get('allow') ?? ''), /GET/i, '405 必须带 Allow: GET');
  }
});

test('来源校验：evil Host → 403 E_FORBIDDEN（先于读数据）', async () => {
  const res = await getRaw('/examples', 'evil.example');
  assert.equal(res.status, 403, `evil Host 应 403，实际 ${res.status}`);
  assert.equal(res.body.error?.code, 'E_FORBIDDEN');
  const ok = await getRaw('/examples', '127.0.0.1');
  assert.equal(ok.status, 200);
});

test('未知路由 404，不泄露实现细节', async () => {
  const res = await get('/does-not-exist');
  assert.equal(res.status, 404);
  const body = await res.json();
  assert.equal(body.ok, false);
  assert.ok(body.error?.code);
});
