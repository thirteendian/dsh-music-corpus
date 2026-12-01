// test/unit/cli.test.mjs — CLI surface: build / build --check / doctor / search /
// counterpoint / cite-check / pending. Runs the real CLI as a child process.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { parseBassArgs } from '../../src/cli/corpus.mjs';

const REPO_ROOT = path.resolve(new URL('../..', import.meta.url).pathname);
const CLI = path.join(REPO_ROOT, 'src', 'cli', 'corpus.mjs');
const EXAMPLES = path.join(REPO_ROOT, 'corpus', 'examples');
const LOCATORS = path.join(REPO_ROOT, 'corpus', 'locators.json');

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-cli-'));
}

function run(args) {
  const res = spawnSync(process.execPath, [CLI, ...args], { cwd: REPO_ROOT, encoding: 'utf8' });
  let json = null;
  try {
    json = JSON.parse(res.stdout);
  } catch {
    json = null;
  }
  return { status: res.status, stdout: res.stdout, stderr: res.stderr, json };
}

test('parseBassArgs accepts space and comma separators and rejects junk', () => {
  assert.deepEqual(parseBassArgs('C3 D3 E3'), [48, 50, 52]);
  assert.deepEqual(parseBassArgs('C3,D3'), [48, 50]);
  assert.throws(() => parseBassArgs('H3'), /E_PITCH/);
  assert.throws(() => parseBassArgs(''), (err) => err.code === 'E_BAD_REQUEST');
  assert.throws(() => parseBassArgs('not-a-note'), /E_PITCH/);
});

test('CLI: build → build --check → doctor on a temp DB', () => {
  const dir = tmpDir();
  const dbPath = path.join(dir, 'corpus.sqlite');
  const pendingDir = path.join(dir, 'pending');
  try {
    const built = run(['build', '--db', dbPath, '--pending-dir', pendingDir,
      '--examples-dir', EXAMPLES, '--locators', LOCATORS, '--json']);
    assert.equal(built.status, 0, built.stderr);
    assert.equal(built.json.ok, true);
    assert.equal(built.json.data.stats.examples, 7);
    assert.equal(built.json.data.stats.bass_events, 38);
    assert.equal(built.json.data.stats.locators, 3);
    assert.deepEqual(built.json.data.warnings, []);

    const checked = run(['build', '--check', '--db', dbPath,
      '--examples-dir', EXAMPLES, '--locators', LOCATORS, '--json']);
    assert.equal(checked.status, 0, checked.stderr);
    assert.equal(checked.json.ok, true);
    assert.equal(checked.json.data.check.ok, true);
    assert.equal(checked.json.data.check.index_hash, built.json.data.stats.index_hash);

    const doctor = run(['doctor', '--db', dbPath, '--examples-dir', EXAMPLES,
      '--locators', LOCATORS, '--json']);
    assert.equal(doctor.status, 0, doctor.stderr);
    assert.equal(doctor.json.ok, true);
    assert.equal(doctor.json.data.ok, true);

    // build --check on a missing DB fails closed.
    const missing = run(['build', '--check', '--db', path.join(dir, 'nope.sqlite'),
      '--examples-dir', EXAMPLES, '--locators', LOCATORS, '--json']);
    assert.notEqual(missing.status, 0);
    assert.equal(missing.json.ok, false);
    assert.equal(missing.json.error.code, 'E_INDEX_EMPTY');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI: search ranks the golden query first and never fabricates a book cite for synthetic packs', () => {
  const dir = tmpDir();
  const dbPath = path.join(dir, 'corpus.sqlite');
  try {
    const built = run(['build', '--db', dbPath, '--pending-dir', path.join(dir, 'pending'),
      '--examples-dir', EXAMPLES, '--locators', LOCATORS, '--json']);
    assert.equal(built.status, 0, built.stderr);
    const out = run(['search', '--db', dbPath, '--bass', 'C3 D3 E3 F3 G3 A3 B3 C4',
      '--max-hits', '3', '--json']);
    assert.equal(out.status, 0, out.stderr);
    assert.equal(out.json.data.hits.length, 3);
    assert.equal(out.json.data.hits[0].example_id, 'nc01_rule_octave_c');
    assert.equal(out.json.data.hits[0].cite, null);
    assert.equal(out.json.data.hits[0].synthetic, true);

    const counterpoint = run(['counterpoint', '--db', dbPath,
      '--bass', 'G3 B3 C4 D4 E4 F4 G4', '--json']);
    assert.equal(counterpoint.status, 0, counterpoint.stderr);
    assert.equal(counterpoint.json.data.n, 7);
    assert.equal(counterpoint.json.data.positions.length, 7);
    assert.ok(counterpoint.json.data.insufficient.length > 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI: cite-check validates corpus/locators.json', () => {
  const out = run(['cite-check', '--locators', LOCATORS, '--json']);
  assert.equal(out.status, 0, out.stderr);
  assert.equal(out.json.ok, true);
  assert.equal(out.json.data.total, 3);
  assert.equal(out.json.data.resolved, 3);
});

test('CLI: pending add/list round-trips through the registry, and pending rows never surface as hits', () => {
  const dir = tmpDir();
  const dbPath = path.join(dir, 'corpus.sqlite');
  const pendingDir = path.join(dir, 'pending');
  try {
    const built = run(['build', '--db', dbPath, '--pending-dir', pendingDir,
      '--examples-dir', EXAMPLES, '--locators', LOCATORS, '--json']);
    assert.equal(built.status, 0, built.stderr);

    const pdf = path.join(dir, 'scan.pdf');
    fs.writeFileSync(pdf, '%PDF-1.4\n');
    const added = run(['pending', 'add', '--pending-dir', pendingDir, '--db', dbPath,
      '--kind', 'pdf', '--path', pdf, '--title', 'unit pending', '--json']);
    assert.equal(added.status, 0, added.stderr);
    assert.match(added.json.data.pending.pending_id, /^pend_/);
    assert.equal(fs.readdirSync(pendingDir).length, 1);

    const listed = run(['pending', 'list', '--pending-dir', pendingDir, '--json']);
    assert.equal(listed.status, 0, listed.stderr);
    assert.equal(listed.json.data.pending.length, 1);
    assert.equal(listed.json.data.pending[0].title, 'unit pending');

    const doctor = run(['doctor', '--db', dbPath, '--examples-dir', EXAMPLES,
      '--locators', LOCATORS, '--json']);
    assert.equal(doctor.status, 0, doctor.stderr);
    assert.ok(doctor.json.data.warnings.some((w) => w.code === 'W_PENDING'));

    const search = run(['search', '--db', dbPath, '--bass', 'C3 D3 E3 F3 G3 A3 B3 C4', '--json']);
    assert.equal(search.status, 0, search.stderr);
    assert.ok(search.json.data.hits.every((hit) => hit.example_id.startsWith('nc') || hit.example_id.startsWith('book')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
