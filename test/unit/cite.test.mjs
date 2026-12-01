// test/unit/cite.test.mjs — citations, locators, invariant triggers (T6).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';

import {
  CITE_FORMAT,
  CITE_NO_SLUG,
  CITE_UNRESOLVED,
  checkLocators,
  citeFromLocator,
  displayCite,
  formatCiteText,
  parseCiteText,
  requireResolvedCite,
} from '../../src/core/cite.mjs';

const REPO_ROOT = path.resolve(new URL('../..', import.meta.url).pathname);
const SCHEMA_SQL = path.join(REPO_ROOT, 'sql', '01_schema.sql');

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-cite-'));
}

test('parseCiteText accepts the frozen machine form [[slug#pN]]', () => {
  const parsed = parseCiteText('[[partimento_art#p5]]');
  assert.deepEqual(parsed, { text: '[[partimento_art#p5]]', slug: 'partimento_art', bookPage: 5 });
  assert.equal(parseCiteText('plain text'), null);
  assert.equal(parseCiteText(null), null);
});

test('parseCiteText rejects malformed machine forms instead of returning null', () => {
  for (const bad of ['[[partimento_art#p0]]', '[[partimento_art#p5)', '[[Bad Slug#p5]]', '[[#p5]]']) {
    assert.throws(() => parseCiteText(bad), (err) => err.code === CITE_FORMAT, `expected E_CITE_FORMAT for ${bad}`);
  }
});

test('formatCiteText / displayCite round-trip the two frozen forms', () => {
  assert.equal(formatCiteText({ slug: 'partimento_art', bookPage: 5 }), '[[partimento_art#p5]]');
  assert.equal(
    displayCite({ slug: 'partimento_art', bookPage: 5, pdfPage: 10 }),
    'partimento_art p.5（PDF p.10）',
  );
  assert.equal(displayCite({ slug: 'partimento_art', bookPage: 5 }), 'partimento_art p.5');
});

test('citeFromLocator: synthetic has no book citation', () => {
  const cite = citeFromLocator({ kind: 'synthetic', slug: null, book_page: null, resolve_state: 'ok' });
  assert.equal(cite.synthetic, true);
  assert.equal(cite.text, null);
  assert.equal(cite.display, null);
});

test('citeFromLocator: book locator becomes [[slug#pN]] and display form', () => {
  const cite = citeFromLocator({
    locator_id: 'loc_pa_p5_i1',
    kind: 'book_page',
    slug: 'partimento_art',
    book_page: 5,
    pdf_page: 10,
    anchor_label: 'p5-i1',
    resolve_state: 'ok',
  });
  assert.equal(cite.text, '[[partimento_art#p5]]');
  assert.equal(cite.display, 'partimento_art p.5（PDF p.10）');
  assert.equal(cite.resolveState, 'ok');
  requireResolvedCite(cite);
});

test('citeFromLocator: book locator without slug fails closed (E_CITE_NO_SLUG)', () => {
  assert.throws(
    () => citeFromLocator({ kind: 'book_page', slug: null, book_page: 5, resolve_state: 'ok' }),
    (err) => err.code === CITE_NO_SLUG,
  );
});

test('unresolved locator fails closed (E_CITE_UNRESOLVED)', () => {
  const cite = citeFromLocator({ kind: 'book_page', slug: 'partimento_art', book_page: 5, resolve_state: 'missing' });
  assert.equal(cite.resolveState, 'missing');
  assert.throws(() => requireResolvedCite(cite), (err) => err.code === CITE_UNRESOLVED);
});

test('T6(b): book_page locator on a slugless source is blocked by the schema trigger', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('PRAGMA foreign_keys = ON;');
    db.exec(fs.readFileSync(SCHEMA_SQL, 'utf8'));
    db.exec(`INSERT INTO source (source_id, slug, kind, status, title, trust, meta_json)
             VALUES ('src_slugless', NULL, 'book', 'raw', 'slugless', 'user_transcription', '{}')`);
    assert.throws(
      () => db.prepare(
        `INSERT INTO locator (locator_id, text, source_id, asset_id, kind, slug, book_page,
                              pdf_page, anchor_label, anchor_sha256, bbox_json, resolve_state, notes)
         VALUES ('loc_x', NULL, 'src_slugless', NULL, 'book_page', NULL, 5, NULL, NULL, NULL, NULL, 'ok', NULL)`,
      ).run(),
      (err) => /E_CITE_NO_SLUG/.test(String(err.message)),
    );
  } finally {
    db.close();
  }
});

test('checkLocators: repo locators.json is 3/3 resolved', async () => {
  const report = await checkLocators({ locatorsPath: path.join(REPO_ROOT, 'corpus', 'locators.json') });
  assert.equal(report.ok, true, JSON.stringify(report.errors));
  assert.equal(report.total, 3);
  assert.equal(report.resolved, 3);
});

test('checkLocators: missing locators file is an error', async () => {
  const report = await checkLocators({ locatorsPath: path.join(os.tmpdir(), 'nope-locators.json') });
  assert.equal(report.ok, false);
  assert.equal(report.errors[0].code, 'E_LOCATORS_MISSING');
});

test('checkLocators: an entry without a slug is rejected before it can become a citation', async () => {
  const dir = tmpDir();
  try {
    const file = path.join(dir, 'locators.json');
    fs.writeFileSync(file, `${JSON.stringify([{ locator_id: 'loc_no_slug', text: '[[x#p1]]', book_page: 1 }])}\n`);
    const report = await checkLocators({ locatorsPath: file });
    assert.equal(report.ok, false);
    assert.equal(report.entries[0].ok, false);
    assert.equal(report.errors[0].code, 'E_CITE_INVALID');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
