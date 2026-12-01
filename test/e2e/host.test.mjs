/**
 * test/e2e/host.test.mjs — owner G 的 DSH Host 集成测试（CONTRACT v0.2 §6–§8）。
 *
 * 用最小 fake ctx 执行 index.js 的 apply()，让 HTTP handler 面对真实 node:http
 * 服务器（不是直接调函数），因此能验证 Host/Origin/Sec-Fetch-Site 自校验、
 * 405、错误码等线上契约；工具与提示段在同一次 apply 里注册。
 *
 * 索引来自 os.tmpdir 沙箱（helpers.makeSandbox），不依赖真实 data/。
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { API_CORE, exampleIds, makeSandbox, readGolden, toMidi } from './helpers.mjs';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');
const HOST_REQUIRED_PROMPT = ['synthetic', 'insufficient', 'cite', '范式'];

let box;
let server;
let port;
let tools;
let promptSections;
let webRoutes;
let apply;

function httpRequest(method, pathname, { headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = (awaitImportHttp()).request({
      host: '127.0.0.1',
      port,
      method,
      path: pathname,
      headers: { ...headers },
    }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

let httpModule = null;
function awaitImportHttp() {
  if (!httpModule) throw new Error('http 模块未初始化');
  return httpModule;
}

before(async () => {
  httpModule = await import('node:http');
  box = await makeSandbox();
  const index = await box.open();
  const host = await import(pathToFileURL(path.join(REPO_ROOT, 'index.js')).href);
  apply = host.apply;
  assert.equal(typeof apply, 'function', 'index.js 未导出 apply');

  tools = [];
  promptSections = [];
  webRoutes = [];
  const disposers = [];
  const ctx = {
    effect(fn) {
      const d = fn();
      if (typeof d === 'function') disposers.push(d);
    },
    webServer: { register(route) { webRoutes.push(route); return () => {}; } },
    tools: { register(tool) { tools.push(tool); return () => {}; } },
    systemPrompt: { section(section) { promptSections.push(section); return () => {}; } },
  };

  apply(ctx, { dbPath: box.dbPath, dbLabel: 'sandbox:corpus.sqlite', index });

  assert.equal(webRoutes.length, 1, 'apply 应注册 1 条 HTTP 路由');
  assert.equal(tools.length, 3, 'apply 应注册 3 个工具');
  assert.equal(promptSections.length, 1, 'apply 应注册 1 个系统提示段');

  server = createServer(webRoutes[0].handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = server.address().port;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await box?.cleanup();
});

function json(res) {
  assert.equal(res.status, 200, `HTTP ${res.status}: ${res.body}`);
  return JSON.parse(res.body);
}

test('Host 注册形状：prefix 路由 /api/partimento，3 工具，1 提示段', () => {
  const route = webRoutes[0];
  assert.equal(route.kind, 'prefix');
  assert.equal(route.path, '/api/partimento');
  assert.equal(typeof route.handler, 'function');
  const names = tools.map((t) => t.name);
  assert.deepEqual(names, [
    'partimento_search_pattern',
    'partimento_get_example',
    'partimento_counterpoint',
  ]);
  for (const tool of tools) {
    assert.equal(typeof tool.execute, 'function', `${tool.name} 缺 execute`);
    assert.equal(typeof tool.output?.render, 'function', `${tool.name} 缺 output.render`);
    assert.equal(tool.output?.schema?.type, 'object', `${tool.name} output.schema 不是 DSH 子集 object`);
  }
  const section = promptSections[0];
  assert.equal(section.name, 'partimento-lens');
  assert.equal(typeof section.order, 'number');
  assert.equal(typeof section.text, 'string');
  const text = section.text;
  for (const word of HOST_REQUIRED_PROMPT) assert.ok(text.includes(word), `系统提示缺少「${word}」`);
  assert.ok(/不得声称|不要声称/.test(text), '系统提示缺少「不得声称」约束');
});

test('GET /health：200 + schema_user_version=4 + examples 数 + pattern/occurrence 0', async () => {
  const res = await httpRequest('GET', `${API_CORE}/health`);
  const body = json(res);
  assert.equal(body.ok, true);
  const data = body.data ?? {};
  assert.equal(data.schema_user_version, 4, 'health.data.schema_user_version 必须为 4');
  assert.equal(data.examples, exampleIds().length, 'health.data.examples 必须等于例子目录数');
  assert.equal(data.pattern_rows, 0);
  assert.equal(data.occurrence_rows, 0);
  assert.ok(Number.isFinite(data.bass_events) && data.bass_events > 0, 'health.data.bass_events 应为正数');
  assert.equal(typeof data.built_at, 'string');
  assert.match(res.headers['content-type'] ?? '', /application\/json/);
  assert.equal(res.headers['cache-control'], 'no-store');
});

test('GET /search：golden 首条查询 top-1 正确，HTTP 通关', async () => {
  const q = readGolden()[0];
  const bass = encodeURIComponent(q.bass.join(' '));
  const res = await httpRequest('GET', `${API_CORE}/search?bass=${bass}&maxHits=3`);
  const body = json(res);
  assert.equal(body.ok, true);
  const hits = body.data?.hits ?? [];
  assert.ok(hits.length > 0, 'HTTP search 0 命中');
  assert.equal(hits[0].example_id, q.expect.top1, `HTTP search top-1=${hits[0].example_id}`);
  const syntheticHit = hits.find((h) => h.synthetic === true);
  assert.ok(syntheticHit, 'HTTP search 命中缺少 synthetic 标记');
  assert.ok(syntheticHit.cite?.text == null, 'synthetic 命中不得带 cite.text');
});

test('POST 一律 405 E_METHOD，且 Allow 头存在', async () => {
  for (const pathname of [`${API_CORE}/search`, `${API_CORE}/health`]) {
    const res = await httpRequest('POST', pathname);
    assert.equal(res.status, 405, `POST ${pathname} 应 405，实为 ${res.status}`);
    const body = JSON.parse(res.body);
    assert.equal(body.ok, false);
    assert.equal(body.error?.code, 'E_METHOD');
    assert.ok(String(res.headers.allow ?? '').toUpperCase().includes('GET'), `POST ${pathname} 缺 Allow: GET`);
  }
});

test('Host/Origin 安全：evil Host、evil Origin、cross-site 均 403 E_FORBIDDEN', async () => {
  const cases = [
    ['Host', 'evil.example.com'],
    ['Origin', `http://evil.example.com`],
    ['Origin', `https://evil.example.com:${port}`],
    ['Sec-Fetch-Site', 'cross-site'],
  ];
  for (const [header, value] of cases) {
    const res = await httpRequest('GET', `${API_CORE}/health`, { headers: { [header]: value } });
    assert.equal(res.status, 403, `${header}: ${value} 应被拒绝，实为 ${res.status}`);
    const body = JSON.parse(res.body);
    assert.equal(body.ok, false);
    assert.equal(body.error?.code, 'E_FORBIDDEN', `${header}: ${value} 错误码 ${body.error?.code}`);
    assert.ok(!Object.hasOwn(body, 'data') || body.data == null, '403 响应泄露 data');
  }
  // 正常 same-origin 不被误杀
  const ok = await httpRequest('GET', `${API_CORE}/health`, { headers: { Origin: `http://127.0.0.1:${port}` } });
  assert.equal(ok.status, 200, 'same-origin 请求被误杀');
});

test('三个工具 execute 走真实 Index：search/get_example/counterpoint 且 render 返回 text block', async () => {
  const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
  const golden = readGolden()[0];
  const bass = [...golden.bass];

  const search = await byName.partimento_search_pattern.execute({ bass, maxHits: 3 });
  assert.ok(Array.isArray(search.hits) && search.hits.length > 0, 'search 工具 0 命中');
  assert.equal(search.hits[0].example_id, golden.expect.top1);
  assert.equal(typeof search.query?.bass?.[0], 'string', 'search 工具 query.bass 应为音名');
  const searchText = byName.partimento_search_pattern.output.render({ bass }, search);
  assert.equal(searchText[0].type, 'text');
  assert.match(searchText[0].text, /命中 \d+ 条/);
  assert.match(searchText[0].text, /synthetic/);

  const id = exampleIds()[0];
  const ex = await byName.partimento_get_example.execute({ example_id: id, includeSlices: true });
  assert.equal(ex.example_id, id);
  assert.equal(ex.synthetic, true);
  assert.ok(Array.isArray(ex.example?.events) && ex.example.events.length > 0, 'get_example 无事件');
  assert.ok(!ex.example?.events?.[0]?.figure || typeof ex.example.events[0].figure === 'string');

  // includeSlices=true 不丢 slice（nc03=3），false 不输出 slicesByEvent；与 DB health.slices=8 的跨层一致性由 contract.test.mjs T4b 断言。
  const exSlices = await byName.partimento_get_example.execute({ example_id: 'nc03_suspension_4_3', includeSlices: true });
  const sliceMap = exSlices.example?.slicesByEvent;
  assert.ok(sliceMap && typeof sliceMap === 'object' && !Array.isArray(sliceMap), 'includeSlices=true 未输出 slicesByEvent');
  const sliceCount = Object.values(sliceMap).reduce((n, arr) => n + (Array.isArray(arr) ? arr.length : 0), 0);
  assert.equal(sliceCount, 3, `tools get_example includeSlices=true 丢 slice：${sliceCount} ≠ 3`);
  const exNoSlices = await byName.partimento_get_example.execute({ example_id: 'nc03_suspension_4_3', includeSlices: false });
  assert.ok(!('slicesByEvent' in (exNoSlices.example ?? {})), 'includeSlices=false 仍输出 slicesByEvent');

  const cpBass = ['G3', 'B3', 'C4', 'D4', 'E4', 'F4', 'G4'];
  const cp = await byName.partimento_counterpoint.execute({ bass: cpBass });
  assert.ok(Array.isArray(cp.positions), 'counterpoint 工具缺 positions');
  assert.equal(cp.positions.length, 7);
  assert.ok(Array.isArray(cp.insufficient));
  const cpText = byName.partimento_counterpoint.output.render({ bass: cpBass }, cp);
  assert.equal(cpText[0].type, 'text');
  assert.match(cpText[0].text, /position|insufficient|音程/i);

  // 非法入参必须 E_BAD_REQUEST，而不是崩溃
  await assert.rejects(
    () => byName.partimento_search_pattern.execute({ bass: ['C3'] }),
    (err) => String(err?.code ?? err?.message).includes('E_BAD_REQUEST'),
    'bass 少于 2 个音未报 E_BAD_REQUEST',
  );
  await assert.rejects(
    () => byName.partimento_search_pattern.execute({ bass: ['H3', 'C4'] }),
    // 契约 §7：execute 自校验非法参数统一 E_BAD_REQUEST 并点名字段；音名细节可带 E_PITCH 提示。
    (err) => String(err?.code ?? '') === 'E_BAD_REQUEST' && /bass\[0\]/.test(String(err?.message ?? '')),
    '非法音名未报 E_BAD_REQUEST（且未点名字段）',
  );
  await assert.rejects(
    () => byName.partimento_get_example.execute({ example_id: 'nc_not_exist' }),
    (err) => String(err?.code ?? err?.message).includes('E_NOT_FOUND'),
    '不存在例子未报 E_NOT_FOUND',
  );
});
