/**
 * Partimento Lens — DSH Host bundle entry (contract v0.2 §6–§8).
 *
 * Exports the plain-function plugin form:
 *   export const name
 *   export const inject = ['webServer', 'tools', 'systemPrompt']
 *   export function apply(ctx, config)
 *
 * Every registered resource is owned by `ctx.effect`, so unloading the plugin
 * removes the HTTP route, the three tools, and the prompt section.
 *
 * The corpus index and the pure core modules are loaded lazily on first use:
 * activating the bundle never touches SQLite or the corpus directory.
 */

import { fileURLToPath } from 'node:url';
import { createHandler, API_PREFIX } from './src/host/http.mjs';
import { createTools } from './src/host/tools.mjs';
import { createPromptSection } from './src/host/prompt.mjs';

export const name = 'partimento-lens';

export const inject = ['webServer', 'tools', 'systemPrompt'];

const DEFAULT_DB_LABEL = 'data/corpus.sqlite';

function errorWithCode(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function asIndexEmpty(cause, dbPath) {
  if (cause && (cause.code === 'E_INDEX_EMPTY' || cause.code === 'E_INDEX_STALE')) return cause;
  const missing = cause && (cause.code === 'ENOENT' || cause.code === 'SQLITE_CANTOPEN');
  if (!missing) return cause;
  return errorWithCode(
    'E_INDEX_EMPTY',
    `E_INDEX_EMPTY: 索引不可用（${dbPath}）：${cause.message}。请先运行 node src/cli/corpus.mjs build`,
  );
}

/**
 * @param {{
 *   dbPath: string,
 *   dbLabel: string,
 *   index?: object,
 * }} options
 */
function createLazyDeps(options) {
  const { dbPath, dbLabel, index: injectedIndex } = options;
  let indexPromise = null;
  let openedIndex = null;

  async function loadIndex() {
    const storeUrl = new URL('./src/core/store.mjs', import.meta.url).href;
    const store = await import(storeUrl);
    if (typeof store.openIndex !== 'function') {
      throw errorWithCode('E_INTERNAL', 'src/core/store.mjs 缺少 openIndex');
    }
    try {
      const index = await store.openIndex({ dbPath, readonly: true });
      openedIndex = index;
      return index;
    } catch (err) {
      throw asIndexEmpty(err, dbPath);
    }
  }

  async function getIndex() {
    if (injectedIndex) return injectedIndex;
    if (!indexPromise) indexPromise = loadIndex();
    return indexPromise;
  }

  const coreFunction = (rel, exportName) => async (...args) => {
    const mod = await import(new URL(rel, import.meta.url).href);
    const fn = mod[exportName];
    if (typeof fn !== 'function') {
      throw errorWithCode('E_INTERNAL', `${rel} 缺少导出 ${exportName}`);
    }
    return fn(...args);
  };

  async function resolveCite(index, ref) {
    const citeUrl = new URL('./src/core/cite.mjs', import.meta.url).href;
    const mod = await import(citeUrl);
    const text = String(ref ?? '').trim();
    if (typeof mod.parseCiteText !== 'function') {
      throw errorWithCode('E_INTERNAL', 'src/core/cite.mjs 未提供 parseCiteText');
    }
    const parsed = mod.parseCiteText(text);
    if (!parsed) {
      throw errorWithCode('E_BAD_REQUEST', `无法解析引用：${text}（期望 [[slug#pN]]）`);
    }
    // The frozen Index interface (§5) has no locator getter; locators.json is the
    // same read-only source that buildIndex() loads into the locator table.
    const fs = await import('node:fs/promises');
    const locatorsUrl = new URL('./corpus/locators.json', import.meta.url);
    let rows;
    try {
      rows = JSON.parse(await fs.readFile(locatorsUrl, 'utf8'));
    } catch (err) {
      throw errorWithCode('E_CITE_MISSING', `E_CITE_MISSING: locators.json 不可读：${err.message}`);
    }
    if (!Array.isArray(rows)) {
      throw errorWithCode('E_CITE_MISSING', 'E_CITE_MISSING: locators.json 形状非法');
    }
    const row = rows.find(
      (entry) => entry && entry.slug === parsed.slug && Number(entry.book_page) === parsed.bookPage,
    );
    if (!row) {
      throw errorWithCode('E_CITE_UNRESOLVED', `E_CITE_UNRESOLVED: 引用不在 locators 中：${parsed.text}`);
    }
    const state = row.resolve_state ?? 'ok';
    if (state !== 'ok') {
      throw errorWithCode('E_CITE_UNRESOLVED', `E_CITE_UNRESOLVED: 引用状态为 ${state}：${parsed.text}`);
    }
    const cite = typeof mod.citeFromLocator === 'function'
      ? mod.citeFromLocator({ ...row, kind: row.kind ?? 'book_page', resolve_state: state })
      : null;
    if (cite && typeof mod.requireResolvedCite === 'function') mod.requireResolvedCite(cite);
    return { ...row, text: parsed.text };
  }

  return {
    dbPath,
    dbLabel,
    getIndex,
    parsePitch: coreFunction('./src/core/pitch.mjs', 'parsePitch'),
    searchBass: coreFunction('./src/core/search.mjs', 'searchBass'),
    counterpointAt: coreFunction('./src/core/counterpoint.mjs', 'counterpointAt'),
    resolveCite,
    async close() {
      if (openedIndex && typeof openedIndex.close === 'function') {
        try {
          await openedIndex.close();
        } catch {
          /* closing is best-effort during unload */
        }
      }
      openedIndex = null;
      indexPromise = null;
    },
  };
}

/**
 * @param {import('cordis').Context} ctx
 * @param {{dbPath?: string, dbLabel?: string, index?: object}} [config]
 */
export function apply(ctx, config = {}) {
  const packageRoot = new URL('.', import.meta.url);
  const dbPath = config.dbPath ? String(config.dbPath) : fileURLToPath(new URL('./data/corpus.sqlite', packageRoot));
  const dbLabel = config.dbLabel ? String(config.dbLabel) : DEFAULT_DB_LABEL;

  const deps = createLazyDeps({
    dbPath,
    dbLabel,
    index: config.index,
  });

  const handler = createHandler(deps);
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: API_PREFIX,
    handler,
  }));

  for (const tool of createTools(deps)) {
    ctx.effect(() => ctx.tools.register(tool));
  }

  ctx.effect(() => ctx.systemPrompt.section(createPromptSection()));

  ctx.effect(() => () => deps.close());
}
