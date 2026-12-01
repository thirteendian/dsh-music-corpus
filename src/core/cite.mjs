// src/core/cite.mjs — citations are generated ONLY from locator rows (INV3/INV4).
// Frozen forms (contract §2.3):
//   machine form  [[slug#pN]]              (no dot; greppable; goes into cite.text)
//   human form    <slug> p.<N>（PDF p.<M>） (display only)
// A Cite object is the only thing allowed to appear in output as a reference.

/**
 * @typedef {Object} Cite
 * @property {string|null} text      machine form; null for synthetic
 * @property {string|null} display   human form; null for synthetic
 * @property {string} slug
 * @property {number} bookPage
 * @property {number|null} pdfPage
 * @property {string|null} anchorLabel
 * @property {'ok'|'pending'|'missing'} resolveState
 */

export const CITE_NO_SLUG = 'E_CITE_NO_SLUG';
export const CITE_UNRESOLVED = 'E_CITE_UNRESOLVED';
export const CITE_MISSING = 'E_CITE_MISSING';
export const CITE_FORMAT = 'E_CITE_FORMAT';

const BOOK_CITE_RE = /^\[\[([a-z0-9][a-z0-9_]{0,80})#p([1-9][0-9]{0,5})\]\]$/;

export function citeError(code, message, detail) {
  const err = new Error(message);
  err.code = code;
  if (detail !== undefined) err.detail = detail;
  return err;
}

/**
 * Parse the frozen machine citation form `[[slug#pN]]`.
 * Returns null when the text is not a citation at all; throws E_CITE_FORMAT for a
 * malformed `[[...]]` so a typo can never silently become "no citation".
 */
export function parseCiteText(text) {
  if (typeof text !== 'string') return null;
  const trimmed = text.trim();
  if (!trimmed.startsWith('[[') && !trimmed.endsWith(']]')) return null;
  const m = BOOK_CITE_RE.exec(trimmed);
  if (!m) {
    throw citeError(CITE_FORMAT, `malformed citation text: ${JSON.stringify(text)}`, { text });
  }
  return { text: trimmed, slug: m[1], bookPage: Number(m[2]) };
}

export function formatCiteText({ slug, bookPage }) {
  if (!slug || !Number.isInteger(bookPage) || bookPage < 1) {
    throw citeError(CITE_FORMAT, 'formatCiteText requires slug and positive bookPage', {
      slug,
      bookPage,
    });
  }
  return `[[${slug}#p${bookPage}]]`;
}

/** Human-only display form; never used as a machine key (contract §11). */
export function displayCite({ slug, bookPage, pdfPage }) {
  const pdf = Number.isInteger(pdfPage) ? `（PDF p.${pdfPage}）` : '';
  return `${slug} p.${bookPage}${pdf}`;
}

/**
 * Build a Cite from one locator row. `synthetic` locators carry no slug and no
 * machine text; every other kind must be resolvable (source slug + page).
 */
export function citeFromLocator(row) {
  if (!row) throw citeError(CITE_MISSING, 'citation requires a locator row');
  const kind = row.kind;
  const state = row.resolve_state ?? 'ok';
  if (kind === 'synthetic') {
    return {
      text: null,
      display: null,
      slug: null,
      bookPage: null,
      pdfPage: null,
      anchorLabel: null,
      resolveState: state,
      synthetic: true,
    };
  }
  if (!row.slug) {
    throw citeError(CITE_NO_SLUG, 'citation locator has no slug', { locator_id: row.locator_id });
  }
  const bookPage = Number.isInteger(row.book_page) ? row.book_page : Number(row.book_page);
  let text = null;
  try {
    if (Number.isInteger(bookPage) && bookPage > 0) text = formatCiteText({ slug: row.slug, bookPage });
  } catch {
    text = null;
  }
  return {
    text,
    display: Number.isInteger(bookPage) && bookPage > 0
      ? displayCite({ slug: row.slug, bookPage, pdfPage: row.pdf_page ?? null })
      : null,
    slug: row.slug,
    bookPage: Number.isInteger(bookPage) ? bookPage : null,
    pdfPage: Number.isInteger(row.pdf_page) ? row.pdf_page : null,
    anchorLabel: row.anchor_label ?? null,
    resolveState: state,
    synthetic: false,
  };
}

/** Throw E_CITE_UNRESOLVED unless the locator state is 'ok'. */
export function requireResolvedCite(cite) {
  if (!cite) throw citeError(CITE_MISSING, 'citation is missing (no locator)');
  if (cite.synthetic) return cite; // synthetic examples are legitimately citable-free
  if (cite.resolveState !== 'ok') {
    throw citeError(
      CITE_UNRESOLVED,
      `citation is ${cite.resolveState}: ${cite.text ?? cite.slug ?? 'locator'}`,
      { cite },
    );
  }
  return cite;
}

/**
 * INV3 helper for in-memory checks (the DB trigger is authoritative):
 * a book_page citation requires a source slug.
 */
export function assertBookCiteHasSlug({ kind, slug }) {
  if (kind === 'book_page' && !slug) {
    throw citeError(CITE_NO_SLUG, 'book_page locator requires source.slug', { kind, slug });
  }
}

/**
 * Structural cite-check for corpus/locators.json (contract §2.3). Optional --kb
 * verifies the slug against the knowledge-base sqlite (read-only).
 *
 * @param {{locatorsPath:string, kbPath?:string|null, dbPath?:string|null}} opts
 * @returns {{ok:boolean,total:number,resolved:number,errors:Array,warnings:Array,entries:Array}}
 */
export async function checkLocators({ locatorsPath, kbPath = null, dbPath = null } = {}) {
  const fs = await import('node:fs');
  const errors = [];
  const warnings = [];
  if (!locatorsPath || !fs.existsSync(locatorsPath)) {
    return {
      ok: false,
      total: 0,
      resolved: 0,
      errors: [{ code: 'E_LOCATORS_MISSING', message: `locators file not found: ${locatorsPath}` }],
      warnings,
      entries: [],
    };
  }
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(locatorsPath, 'utf8'));
  } catch (err) {
    return {
      ok: false,
      total: 0,
      resolved: 0,
      errors: [{ code: 'E_LOCATORS_SHAPE', message: `invalid JSON: ${err.message}` }],
      warnings,
      entries: [],
    };
  }
  if (!Array.isArray(raw) || raw.length === 0) {
    return {
      ok: false,
      total: 0,
      resolved: 0,
      errors: [{ code: 'E_LOCATORS_SHAPE', message: 'locators must be a non-empty array' }],
      warnings,
      entries: [],
    };
  }

  const ids = new Set();
  const entries = [];
  for (let i = 0; i < raw.length; i += 1) {
    const loc = raw[i] ?? {};
    const where = `locators[${i}]`;
    const entry = { index: i, locator_id: loc.locator_id ?? null, text: loc.text ?? null, ok: true };
    try {
      if (!loc.locator_id || typeof loc.locator_id !== 'string') throw new Error('locator_id required');
      if (ids.has(loc.locator_id)) throw new Error(`duplicate locator_id ${loc.locator_id}`);
      ids.add(loc.locator_id);
      if (!loc.slug || typeof loc.slug !== 'string') throw new Error('slug required');
      const page = Number.isInteger(loc.book_page) ? loc.book_page : Number(loc.book_page);
      if (!Number.isInteger(page) || page < 1) throw new Error('book_page must be a positive integer');
      if (loc.pdf_page !== undefined && loc.pdf_page !== null) {
        const pdf = Number(loc.pdf_page);
        if (!Number.isInteger(pdf) || pdf < 1) throw new Error('pdf_page must be a positive integer');
      }
      if (loc.anchor_sha256 !== undefined && loc.anchor_sha256 !== null) {
        if (!/^[0-9a-f]{64}$/.test(String(loc.anchor_sha256))) {
          throw new Error('anchor_sha256 must be 64 lowercase hex chars');
        }
      }
      const parsed = parseCiteText(loc.text);
      if (!parsed) throw new Error('text must be machine form [[slug#pN]]');
      if (parsed.slug !== loc.slug) throw new Error(`text slug ${parsed.slug} != slug ${loc.slug}`);
      if (parsed.bookPage !== page) throw new Error(`text page ${parsed.bookPage} != book_page ${page}`);
      const state = loc.resolve_state ?? 'ok';
      if (!['ok', 'pending', 'missing'].includes(state)) throw new Error(`bad resolve_state ${state}`);
      if (state !== 'ok') throw new Error(`resolve_state=${state}`);
      entry.text = parsed.text;
    } catch (err) {
      entry.ok = false;
      errors.push({ code: 'E_CITE_INVALID', message: `${where}: ${err.message}`, where });
    }
    entries.push(entry);
  }

  // Optional: cross-check the same locators against a built DB (directory truth is
  // still locators.json; DB is derived, so absence is a warning only).
  if (dbPath) {
    try {
      const { DatabaseSync } = await import('node:sqlite');
      const db = new DatabaseSync(dbPath, { readOnly: true });
      try {
        const rows = db.prepare('SELECT locator_id, text, slug, book_page, pdf_page, resolve_state FROM locator').all();
        const byId = new Map(rows.map((r) => [r.locator_id, r]));
        for (const loc of raw) {
          const row = byId.get(loc.locator_id);
          if (!row) {
            warnings.push({ code: 'E_LOCATOR_NOT_IN_DB', message: `locator ${loc.locator_id} missing from DB (run build)` });
            continue;
          }
          if (row.resolve_state !== 'ok') {
            errors.push({
              code: CITE_UNRESOLVED,
              message: `locator ${loc.locator_id} resolve_state=${row.resolve_state}`,
              where: loc.locator_id,
            });
          }
        }
      } finally {
        db.close();
      }
    } catch (err) {
      warnings.push({ code: 'E_DB_UNAVAILABLE', message: `cannot check DB: ${err.message}` });
    }
  }

  // Optional read-only KB verification of the slug (contract §2.3).
  if (kbPath) {
    const slugs = [...new Set(raw.filter((l) => l && typeof l.slug === 'string').map((l) => l.slug))];
    const kb = await checkKbSlugs(kbPath, slugs);
    for (const err of kb.errors) errors.push(err);
    for (const w of kb.warnings) warnings.push(w);
  }

  const resolved = errors.length === 0 ? raw.length : raw.length - errors.length;
  return { ok: errors.length === 0, total: raw.length, resolved, errors, warnings, entries };
}

async function checkKbSlugs(kbPath, slugs) {
  const fs = await import('node:fs');
  const errors = [];
  const warnings = [];
  if (!fs.existsSync(kbPath)) {
    return { errors: [{ code: 'E_KB_MISSING', message: `knowledge base not found: ${kbPath}` }], warnings };
  }
  let db;
  try {
    const { DatabaseSync } = await import('node:sqlite');
    db = new DatabaseSync(kbPath, { readOnly: true });
    let table = null;
    for (const candidate of ['doc', 'document', 'docs']) {
      try {
        db.prepare(`SELECT slug FROM ${candidate} LIMIT 1`).get();
        table = candidate;
        break;
      } catch {
        /* try next */
      }
    }
    if (!table) {
      warnings.push({ code: 'E_KB_SCHEMA_UNKNOWN', message: 'no doc table with slug column; KB slug check skipped' });
      return { errors, warnings };
    }
    const stmt = db.prepare(`SELECT slug FROM ${table} WHERE slug = ?`);
    for (const slug of slugs) {
      if (!stmt.get(slug)) {
        errors.push({ code: 'E_CITE_UNRESOLVED', message: `slug not found in KB: ${slug}`, where: slug });
      }
    }
  } catch (err) {
    warnings.push({ code: 'E_KB_UNREADABLE', message: `KB check failed: ${err.message}` });
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        /* ignore */
      }
    }
  }
  return { errors, warnings };
}
