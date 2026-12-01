/**
 * Read-only HTTP surface for Partimento Lens (contract v0.2 §6).
 *
 * Registered as a prefix route on `ctx.webServer` at `/api/partimento`.
 * Every request — including the framework's own GETs — passes the Host /
 * Origin self-check *before* any data is read. After that check, only GET is
 * allowed (this round has no write surface), so POST and friends answer 405.
 */

import { projectExample, toPlainJson } from './json.mjs';

export const API_PREFIX = '/api/partimento';

export const HTTP_STATUS = Object.freeze({
  E_BAD_REQUEST: 400,
  E_PITCH: 400,
  E_NOT_FOUND: 404,
  E_METHOD: 405,
  E_FORBIDDEN: 403,
  E_INDEX_EMPTY: 503,
  E_INDEX_STALE: 409,
  E_CITE_MISSING: 500,
  E_CITE_UNRESOLVED: 422,
  E_CITE_NO_SLUG: 422,
  E_MUSICXML_UNSUPPORTED: 422,
  E_EVENTS_SHAPE: 422,
  E_INTERNAL: 500,
});

const LOCAL_HOST = /^(localhost|127\.0\.0\.1)(:\d{1,5})?$/i;
const PITCH_SPLIT = /[\s+,]+/;

function httpError(code, message, detail) {
  const err = new Error(message);
  err.code = code;
  if (detail !== undefined) err.detail = detail;
  return err;
}

/**
 * Host / Origin self-check. Returns null when the request may proceed.
 * @param {import('node:http').IncomingMessage} req
 */
export function selfCheck(req) {
  const headers = req.headers ?? {};
  const host = headers.host;
  if (typeof host !== 'string' || !LOCAL_HOST.test(host)) {
    return httpError('E_FORBIDDEN', `Host 不被允许: ${typeof host === 'string' ? host : '(missing)'}`);
  }
  const origin = headers.origin;
  if (origin !== undefined) {
    let parsed;
    try {
      parsed = new URL(origin);
    } catch {
      return httpError('E_FORBIDDEN', `Origin 不被允许: ${origin}`);
    }
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.host !== host) {
      return httpError('E_FORBIDDEN', `Origin 与 Host 不同源: ${origin}`);
    }
  }
  const site = headers['sec-fetch-site'];
  if (site !== undefined && site !== 'same-origin') {
    return httpError('E_FORBIDDEN', `Sec-Fetch-Site 不被允许: ${site}`);
  }
  return null;
}

function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(text);
}

function sendOk(res, data) {
  sendJson(res, 200, { ok: true, data });
}

function sendError(res, error) {
  const code = typeof error?.code === 'string' && HTTP_STATUS[error.code] ? error.code : 'E_INTERNAL';
  const status = HTTP_STATUS[code];
  const message = code === 'E_INTERNAL'
    ? '内部错误'
    : (typeof error?.message === 'string' ? error.message : String(error));
  const body = { ok: false, error: { code, message } };
  if (error?.detail !== undefined) body.error.detail = error.detail;
  sendJson(res, status, body);
}

function parsePitchNames(raw, field) {
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw httpError('E_BAD_REQUEST', `参数 ${field} 缺失或为空`);
  }
  const names = raw.split(PITCH_SPLIT).map((token) => token.trim()).filter(Boolean);
  if (!names.length) throw httpError('E_BAD_REQUEST', `参数 ${field} 无有效音名`);
  return names;
}

function parsePitchList(raw, field) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'string') throw httpError('E_BAD_REQUEST', `参数 ${field} 必须是逗号/空格分隔的字符串`);
  const names = parsePitchNames(raw, field);
  return names;
}

async function toMidi(deps, names, field) {
  const out = [];
  for (let i = 0; i < names.length; i += 1) {
    const name = names[i];
    try {
      const pitch = await deps.parsePitch(name);
      out.push(pitch.midi);
    } catch (err) {
      throw httpError('E_PITCH', `音名非法: ${name}`, { field: `${field}[${i}]`, input: name });
    }
  }
  return out;
}

function parseBoolean(raw, field, fallback) {
  if (raw === null || raw === undefined) return fallback;
  if (raw === 'true' || raw === '1') return true;
  if (raw === 'false' || raw === '0') return false;
  throw httpError('E_BAD_REQUEST', `参数 ${field} 必须是 true/false`);
}

function parseMaxHits(raw) {
  if (raw === null || raw === undefined) return 5;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > 20) {
    throw httpError('E_BAD_REQUEST', '参数 maxHits 必须是 1..20 的整数');
  }
  return value;
}

function safeNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

async function indexHealth(deps, index) {
  const health = (await index.health()) ?? {};
  return health;
}

function healthData(deps, health) {
  return {
    plugin: 'partimento-lens',
    schema_user_version: health.user_version ?? health.schema_user_version ?? 0,
    db: deps.dbLabel ?? deps.dbPath ?? '',
    examples: safeNumber(health.examples),
    bass_events: safeNumber(health.bass_events),
    slices: safeNumber(health.slices),
    ngrams: safeNumber(health.ngrams),
    locators: safeNumber(health.locators),
    pending: safeNumber(health.pending),
    pattern_rows: safeNumber(health.pattern_rows),
    occurrence_rows: safeNumber(health.occurrence_rows),
    built_at: typeof health.built_at === 'string' ? health.built_at : null,
  };
}

/**
 * Create the node:http handler for the prefix route.
 *
 * @param {{
 *   dbPath: string,
 *   dbLabel?: string,
 *   getIndex: () => Promise<object> | object,
 *   parsePitch: (name: string) => object | Promise<object>,
 *   searchBass: (index: object, query: object, opts: object) => object | object[] | Promise<object | object[]>,
 *   counterpointAt: (index: object, query: object) => object | Promise<object>,
 *   resolveCite?: (index: object, ref: string) => object | Promise<object>,
 * }} deps
 * @returns {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => Promise<void>}
 */
export function createHandler(deps) {
  for (const key of ['getIndex', 'parsePitch', 'searchBass', 'counterpointAt']) {
    if (typeof deps?.[key] !== 'function') throw new TypeError(`createHandler: deps.${key} 必填`);
  }

  async function route(req, res) {
    const url = new URL(req.url ?? '/', 'http://localhost');
    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      throw httpError('E_BAD_REQUEST', '路径编码非法');
    }
    if (pathname !== API_PREFIX && !pathname.startsWith(`${API_PREFIX}/`)) {
      throw httpError('E_NOT_FOUND', `未知路由: ${pathname}`);
    }
    const sub = pathname.slice(API_PREFIX.length) || '/';

    if (sub === '/health') {
      const index = await deps.getIndex();
      return sendOk(res, healthData(deps, await indexHealth(deps, index)));
    }

    if (sub === '/examples') {
      const index = await deps.getIndex();
      const examples = await index.listExamples();
      return sendOk(res, { examples, total: examples.length });
    }

    if (sub === '/locators') {
      const index = await deps.getIndex();
      const locators = await index.listLocators();
      return sendOk(res, { locators, total: locators.length });
    }

    if (sub === '/search') {
      const bassNames = parsePitchList(url.searchParams.get('bass'), 'bass');
      if (!bassNames) throw httpError('E_BAD_REQUEST', '参数 bass 必填');
      const upperNames = parsePitchList(url.searchParams.get('upper'), 'upper');
      const maxHits = parseMaxHits(url.searchParams.get('maxHits'));
      const includeSynthetic = parseBoolean(url.searchParams.get('includeSynthetic'), 'includeSynthetic', true);
      const query = { bass: await toMidi(deps, bassNames, 'bass') };
      if (upperNames) query.upper = await toMidi(deps, upperNames, 'upper');
      const index = await deps.getIndex();
      const raw = (await deps.searchBass(index, query, { maxHits, includeSynthetic })) ?? {};
      // core searchBass 返回 hit 数组（契约 §5）；Host 统一包装为 {hits: array}，
      // 对象形态（{hits}/{results}）仍兼容，并保留其可选元信息。
      const rawHits = Array.isArray(raw) ? raw
        : Array.isArray(raw.hits) ? raw.hits
          : Array.isArray(raw.results) ? raw.results
            : [];
      const data = {
        ...(Array.isArray(raw) ? {} : raw),
        hits: rawHits,
        query: { bass: bassNames },
        maxHits,
        includeSynthetic,
      };
      if (upperNames) data.query.upper = upperNames;
      return sendOk(res, data);
    }

    if (sub === '/counterpoint') {
      const bassNames = parsePitchList(url.searchParams.get('bass'), 'bass');
      if (!bassNames) throw httpError('E_BAD_REQUEST', '参数 bass 必填');
      const upperNames = parsePitchList(url.searchParams.get('upper'), 'upper');
      const query = { bass: await toMidi(deps, bassNames, 'bass') };
      if (upperNames) query.upper = await toMidi(deps, upperNames, 'upper');
      const index = await deps.getIndex();
      const raw = (await deps.counterpointAt(index, query)) ?? {};
      const data = { ...raw, query: { bass: bassNames } };
      if (upperNames) data.query.upper = upperNames;
      return sendOk(res, data);
    }

    if (sub.startsWith('/example/')) {
      const id = sub.slice('/example/'.length);
      if (!id || id.includes('/') || /\s/.test(id)) throw httpError('E_BAD_REQUEST', 'example_id 非法');
      const includeSlices = parseBoolean(url.searchParams.get('includeSlices'), 'includeSlices', true);
      const index = await deps.getIndex();
      const example = await index.getExample(id);
      if (!example) throw httpError('E_NOT_FOUND', `example_id 不存在: ${id}`);
      return sendOk(res, {
        example_id: id,
        synthetic: example.synthetic === true,
        cite: example.cite == null ? null : toPlainJson(example.cite, 'example.cite'),
        example: projectExample(example, { includeSlices, fallbackId: id }),
      });
    }

    if (sub === '/cite') {
      const ref = url.searchParams.get('ref');
      if (typeof ref !== 'string' || ref.trim() === '') {
        throw httpError('E_BAD_REQUEST', '参数 ref 必填');
      }
      if (typeof deps.resolveCite !== 'function') {
        throw httpError('E_INTERNAL', 'cite 解析器不可用');
      }
      const index = await deps.getIndex();
      const locator = await deps.resolveCite(index, ref.trim());
      if (!locator) throw httpError('E_CITE_UNRESOLVED', `引用无法解析: ${ref}`, { ref });
      return sendOk(res, { ref: ref.trim(), locator });
    }

    throw httpError('E_NOT_FOUND', `未知路由: ${pathname}`);
  }

  return async function partimentoHandler(req, res) {
    const denied = selfCheck(req);
    if (denied) {
      sendError(res, denied);
      return;
    }
    if (req.method !== 'GET') {
      if (!res.headersSent) res.setHeader?.('Allow', 'GET');
      sendJson(res, 405, {
        ok: false,
        error: { code: 'E_METHOD', message: `只读接口只接受 GET: ${req.method}` },
      });
      return;
    }
    try {
      await route(req, res);
    } catch (err) {
      sendError(res, err);
    }
  };
}
