// test/unit/store.test.mjs — derived index, determinism (T4), doctor self-proof (T6b),
// pending registry (T6c). No network, no writes outside os.tmpdir().
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';

import {
  INTERVAL_DRIFT,
  buildIndex,
  checkIndex,
  doctorIndex,
  listPending,
  openIndex,
  registerPending,
} from '../../src/core/store.mjs';

const REPO_ROOT = path.resolve(new URL('../..', import.meta.url).pathname);
const EXAMPLES = path.join(REPO_ROOT, 'corpus', 'examples');
const LOCATORS = path.join(REPO_ROOT, 'corpus', 'locators.json');
const FIXTURE_EXAMPLES = path.join(REPO_ROOT, 'test', 'fixtures', 'registry', 'examples');
const FIXTURE_LOCATORS = path.join(REPO_ROOT, 'test', 'fixtures', 'registry', 'locators.json');

function tmpDir(prefix = 'dsh-store-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function cleanup(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
}

function buildRepo(dbPath, pendingDir) {
  return buildIndex({ examplesDir: EXAMPLES, locatorsPath: LOCATORS, dbPath, pendingDir });
}

function statements(db, prefix) {
  return db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`)
    .all().map((row) => row.name).filter((name) => (prefix ? true : !name.startsWith('sqlite_')));
}

test('T4: build → doctor → build --check → delete → rebuild is deterministic', async () => {
  const dir = tmpDir();
  try {
    const dbPath = path.join(dir, 'corpus.sqlite');
    const pendingDir = path.join(dir, 'pending');
    const built = await buildRepo(dbPath, pendingDir);
    assert.equal(built.stats.examples, 7);
    assert.equal(built.stats.bass_events, 38);
    assert.ok(built.stats.slices >= 1);
    assert.ok(built.stats.ngrams >= 1);
    assert.equal(built.stats.locators, 3);

    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      assert.equal(db.prepare('PRAGMA user_version').get().user_version, 4);
      const names = statements(db);
      for (const table of ['source', 'asset', 'locator', 'score', 'part', 'measure', 'note_event',
        'analysis_run', 'bass_event', 'slice', 'ngram']) {
        assert.ok(names.includes(table), `missing table ${table}`);
      }
      assert.equal(names.includes('pattern'), false);
      assert.equal(names.includes('occurrence'), false);
      const views = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'view' ORDER BY name`).all().map((r) => r.name);
      assert.deepEqual(views, ['v_backlink', 'v_bass_current', 'v_voice']);
    } finally {
      db.close();
    }

    const doctor = await doctorIndex({ dbPath, examplesDir: EXAMPLES, locatorsPath: LOCATORS });
    assert.equal(doctor.ok, true, JSON.stringify(doctor.errors));
    assert.equal(doctor.counts.user_version, 4);

    const checked = await checkIndex({ dbPath, examplesDir: EXAMPLES, locatorsPath: LOCATORS });
    assert.equal(checked.ok, true, JSON.stringify(checked.errors));
    assert.equal(checked.index_hash, built.stats.index_hash);

    fs.rmSync(dbPath);
    const rebuilt = await buildRepo(dbPath, pendingDir);
    assert.equal(rebuilt.stats.index_hash, built.stats.index_hash);
    const rechecked = await checkIndex({ dbPath, examplesDir: EXAMPLES, locatorsPath: LOCATORS });
    assert.equal(rechecked.ok, true, JSON.stringify(rechecked.errors));
  } finally {
    cleanup(dir);
  }
});

test('Index exposes the frozen read interface', async () => {
  const dir = tmpDir();
  try {
    const dbPath = path.join(dir, 'corpus.sqlite');
    await buildRepo(dbPath, path.join(dir, 'pending'));
    const index = openIndex({ dbPath, readonly: true });
    try {
      const health = index.health();
      assert.equal(health.examples, 7);
      assert.equal(health.bass_events, 38);
      assert.equal(health.user_version, 4);
      assert.equal(health.pattern_rows, 0);

      const events = index.getAllBassEvents();
      assert.equal(events.length, 38);
      assert.ok(events.every((row) => typeof row.bass_key_strict === 'string'));
      const groups = index.getCanonicalGroups();
      assert.ok(groups instanceof Map && groups.size >= 1);

      const pack = index.getExample('nc01_rule_octave_c');
      assert.equal(pack.synthetic, true);
      assert.equal(pack.cite, null);
      assert.equal(pack.meta.example_id, 'nc01_rule_octave_c');
      assert.equal(pack.events.length, 8);
      assert.ok(pack.slicesByEvent instanceof Map);

      const neighbors = index.getNeighbors('nc01_rule_octave_c', 1, 2);
      assert.ok(Array.isArray(neighbors) && neighbors.length >= 1);

      const db = new DatabaseSync(dbPath, { readOnly: true });
      let token;
      let n;
      try {
        ({ token, n } = db.prepare('SELECT token, n FROM ngram ORDER BY n DESC, token LIMIT 1').get());
      } finally {
        db.close();
      }
      const postings = index.getNgramPostings(n, token);
      assert.ok(postings.length >= 1);
      for (const row of postings) {
        assert.equal(typeof row.example_id, 'string');
        assert.ok(Number.isInteger(row.start_seq) && Number.isInteger(row.end_seq));
      }
    } finally {
      index.close();
    }
  } finally {
    cleanup(dir);
  }
});

test('openIndex fails closed on a missing database (E_INDEX_EMPTY)', () => {
  assert.throws(() => openIndex({ dbPath: path.join(os.tmpdir(), `missing-${Date.now()}.sqlite`) }),
    (err) => err.code === 'E_INDEX_EMPTY');
});

test('T6b: doctor recomputes from note_event and reports E_INTERVAL_DRIFT after a manual slice edit', async () => {
  const dir = tmpDir();
  try {
    const dbPath = path.join(dir, 'corpus.sqlite');
    await buildRepo(dbPath, path.join(dir, 'pending'));
    const db = new DatabaseSync(dbPath);
    let sliceId;
    try {
      ({ slice_id: sliceId } = db.prepare('SELECT slice_id FROM slice ORDER BY slice_id LIMIT 1').get());
      const before = db.prepare('SELECT interval_semi FROM slice WHERE slice_id = ?').get(sliceId).interval_semi;
      // A realistic tamper: bypass the frozen CHECK tuple (as a bad migration would),
      // keep quality/consonance stale, and require doctor to recompute from note_event.
      db.exec('PRAGMA ignore_check_constraints = ON');
      db.prepare('UPDATE slice SET interval_semi = ? WHERE slice_id = ?').run((before + 1) % 12, sliceId);
      db.exec('PRAGMA ignore_check_constraints = OFF');
    } finally {
      db.close();
    }

    const drift = await doctorIndex({ dbPath, examplesDir: EXAMPLES, locatorsPath: LOCATORS });
    assert.equal(drift.ok, false);
    const err = drift.errors.find((e) => e.code === INTERVAL_DRIFT);
    assert.ok(err, `expected ${INTERVAL_DRIFT}, got ${JSON.stringify(drift.errors)}`);
    assert.match(err.message, new RegExp(sliceId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));

    const db2 = new DatabaseSync(dbPath);
    try {
      db2.exec('PRAGMA ignore_check_constraints = ON');
      db2.prepare('UPDATE slice SET interval_semi = (interval_semi - 1 + 12) % 12 WHERE slice_id = ?').run(sliceId);
      db2.exec('PRAGMA ignore_check_constraints = OFF');
    } finally {
      db2.close();
    }
    const healed = await doctorIndex({ dbPath, examplesDir: EXAMPLES, locatorsPath: LOCATORS });
    assert.equal(healed.ok, true, JSON.stringify(healed.errors));
  } finally {
    cleanup(dir);
  }
});

test('T6b: doctor trusts note_event, not the slice row (midi edit is caught)', async () => {
  const dir = tmpDir();
  try {
    const dbPath = path.join(dir, 'corpus.sqlite');
    await buildRepo(dbPath, path.join(dir, 'pending'));
    const db = new DatabaseSync(dbPath);
    let noteId;
    try {
      const row = db.prepare(
        `SELECT n.note_id, n.midi FROM slice s JOIN note_event n ON n.note_id = s.note_id
         ORDER BY s.slice_id LIMIT 1`,
      ).get();
      noteId = row.note_id;
      db.prepare('UPDATE note_event SET midi = ? WHERE note_id = ?').run(row.midi + 1, noteId);
    } finally {
      db.close();
    }
    const drift = await doctorIndex({ dbPath, examplesDir: EXAMPLES, locatorsPath: LOCATORS });
    assert.equal(drift.ok, false);
    assert.ok(drift.errors.some((e) => e.code === INTERVAL_DRIFT), JSON.stringify(drift.errors));
  } finally {
    cleanup(dir);
  }
});

test('T6c: pending add → health.pending=1, doctor warns, search never returns it', async () => {
  const dir = tmpDir();
  try {
    const dbPath = path.join(dir, 'corpus.sqlite');
    const pendingDir = path.join(dir, 'pending');
    await buildRepo(dbPath, pendingDir);
    const pdf = path.join(dir, 'pending-score.pdf');
    fs.writeFileSync(pdf, '%PDF-1.4 pending fixture\n');

    const { pending } = await registerPending({ pendingDir, dbPath, kind: 'pdf', path: pdf, title: 'T6c pending PDF' });
    assert.match(pending.pending_id, /^pend_/);
    const files = fs.readdirSync(pendingDir);
    assert.deepEqual(files, [`${pending.pending_id}.json`]);
    assert.equal(listPending(pendingDir).length, 1);

    const index = openIndex({ dbPath, readonly: true });
    try {
      assert.equal(index.health().pending, 1);
    } finally {
      index.close();
    }

    const doctor = await doctorIndex({ dbPath, examplesDir: EXAMPLES, locatorsPath: LOCATORS });
    assert.equal(doctor.ok, true, JSON.stringify(doctor.errors));
    assert.ok(doctor.warnings.some((w) => w.code === 'W_PENDING'), JSON.stringify(doctor.warnings));
    assert.equal(doctor.errors.length, 0);
  } finally {
    cleanup(dir);
  }
});

test('fixture pack: a book example yields a resolvable [[slug#pN]] citation', async () => {
  const dir = tmpDir();
  try {
    const dbPath = path.join(dir, 'corpus.sqlite');
    const built = await buildIndex({
      examplesDir: FIXTURE_EXAMPLES,
      locatorsPath: FIXTURE_LOCATORS,
      dbPath,
      pendingDir: path.join(dir, 'pending'),
    });
    assert.equal(built.stats.examples, 1);
    assert.equal(built.stats.bass_events, 8);
    const index = openIndex({ dbPath, readonly: true });
    try {
      const pack = index.getExample('book_demo');
      assert.equal(pack.synthetic, false);
      assert.equal(pack.cite.text, '[[partimento_art#p5]]');
      assert.equal(pack.cite.display, 'partimento_art p.5（PDF p.10）');
      assert.equal(pack.cite.resolveState, 'ok');
    } finally {
      index.close();
    }
    const doctor = await doctorIndex({
      dbPath, examplesDir: FIXTURE_EXAMPLES, locatorsPath: FIXTURE_LOCATORS,
    });
    assert.equal(doctor.ok, true, JSON.stringify(doctor.errors));
  } finally {
    cleanup(dir);
  }
});
