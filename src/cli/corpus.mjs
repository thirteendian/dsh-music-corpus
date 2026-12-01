#!/usr/bin/env node
// src/cli/corpus.mjs — CLI over the derived index (contract §5/§9).
//
// Commands:
//   build [--check]         directory packs → SQLite (deterministic, rebuildable)
//   doctor                  recompute every projection from note_event and diff
//   search --bass "C3 D3..." [--upper ...] [--max-hits N] [--include-synthetic]
//   counterpoint --bass "G3 B3..." [--upper ...]
//   cite-check [--kb ~/KnowledgeButler/baroque/index.sqlite]
//   pending add --kind pdf|image|mscz --path <file> --title <t> [--slug S --page-no N --pdf-page N --reason R]
//   pending list
//
// Global flags: --json, --examples-dir, --locators, --db, --pending-dir, --kb.
// Ordinary errors are reported as {ok:false,error:{code,message}} with exit 1;
// usage errors exit 2. `build --check`, `doctor` and `cite-check` exit 1 when
// their verdict is not ok (T4/T6b/T6).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  buildIndex,
  checkIndex,
  doctorIndex,
  listPending,
  openIndex,
  registerPending,
} from '../core/store.mjs';
import { checkLocators } from '../core/cite.mjs';
import { parsePitch } from '../core/pitch.mjs';
import { searchBass } from '../core/search.mjs';
import { counterpointAt } from '../core/counterpoint.mjs';

export const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));

const DEFAULTS = {
  examplesDir: path.join(REPO_ROOT, 'corpus', 'examples'),
  locators: path.join(REPO_ROOT, 'corpus', 'locators.json'),
  db: path.join(REPO_ROOT, 'data', 'corpus.sqlite'),
  pendingDir: path.join(REPO_ROOT, 'corpus', 'pending'),
  kb: null,
};

const USAGE = `usage: node src/cli/corpus.mjs <command> [options]

commands:
  build [--check]                 build the derived index; --check verifies determinism
  doctor                          audit the DB against scores/events/locators
  search --bass "C3 D3 E3" [--upper "E4"] [--max-hits N] [--include-synthetic]
  counterpoint --bass "G3 B3 C4" [--upper "E4 F4"]
  cite-check [--kb <index.sqlite>]
  pending add --kind pdf|image|mscz --path <file> --title <title> [--slug S] [--page-no N] [--pdf-page N] [--reason R]
  pending list

options: --json --examples-dir DIR --locators FILE --db FILE --pending-dir DIR`;

class UsageError extends Error {
  constructor(message) {
    super(message);
    this.code = 'E_BAD_REQUEST';
  }
}

/** Split a note list ("C3 D3, E3") into MIDI numbers via the frozen pitch parser. */
export function parseBassArgs(text, flag = '--bass') {
  if (typeof text !== 'string' || text.trim() === '') {
    throw new UsageError(`${flag} requires a note list, e.g. ${flag} "C3 D3 E3 F3 G3 A3 B3 C4"`);
  }
  const tokens = text.split(/[\s,;]+/).filter((t) => t.length > 0);
  if (tokens.length === 0) throw new UsageError(`${flag} requires at least one note`);
  try {
    return tokens.map((token) => parsePitch(token).midi);
  } catch (err) {
    throw new UsageError(`${flag}: ${err.message}`);
  }
}

function parseArgv(argv) {
  const flags = { json: false };
  const positionals = [];
  const take = (i, name) => {
    const value = argv[i + 1];
    if (value === undefined) throw new UsageError(`${name} requires a value`);
    return value;
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) {
      positionals.push(arg);
      continue;
    }
    switch (arg) {
      case '--json': flags.json = true; break;
      case '--check': flags.check = true; break;
      case '--include-synthetic': flags.includeSynthetic = true; break;
      case '--exclude-synthetic': flags.excludeSynthetic = true; break;
      case '--examples-dir': flags.examplesDir = take(i, arg); i += 1; break;
      case '--locators': flags.locators = take(i, arg); i += 1; break;
      case '--db': flags.db = take(i, arg); i += 1; break;
      case '--pending-dir': flags.pendingDir = take(i, arg); i += 1; break;
      case '--kb': flags.kb = take(i, arg); i += 1; break;
      case '--bass': flags.bass = take(i, arg); i += 1; break;
      case '--upper': flags.upper = take(i, arg); i += 1; break;
      case '--max-hits': flags.maxHits = take(i, arg); i += 1; break;
      case '--kind': flags.kind = take(i, arg); i += 1; break;
      case '--path': flags.path = take(i, arg); i += 1; break;
      case '--title': flags.title = take(i, arg); i += 1; break;
      case '--slug': flags.slug = take(i, arg); i += 1; break;
      case '--page-no': flags.pageNo = take(i, arg); i += 1; break;
      case '--pdf-page': flags.pdfPage = take(i, arg); i += 1; break;
      case '--reason': flags.reason = take(i, arg); i += 1; break;
      case '--help': case '-h': flags.help = true; break;
      default: throw new UsageError(`unknown option: ${arg}`);
    }
  }
  return { flags, positionals };
}

function intFlag(flags, name) {
  const raw = flags[name];
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) throw new UsageError(`--${name === 'maxHits' ? 'max-hits' : name} must be a non-negative integer`);
  return value;
}

function emit(flags, ok, data, error) {
  if (flags.json) {
    const envelope = ok ? { ok: true, data } : { ok: false, error };
    process.stdout.write(`${JSON.stringify(envelope, null, 2)}\n`);
    return;
  }
  if (!ok) {
    process.stderr.write(`error ${error?.code ?? 'E_INTERNAL'}: ${error?.message ?? 'unknown error'}\n`);
    return;
  }
  process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
}

function indexOrHint(flags) {
  try {
    return openIndex({ dbPath: flags.db ?? DEFAULTS.db, readonly: true });
  } catch (err) {
    if (err && err.code === 'E_INDEX_EMPTY') {
      err.message = `${err.message}\nrun: node src/cli/corpus.mjs build`;
    }
    throw err;
  }
}

async function commandBuild(flags) {
  const options = {
    examplesDir: flags.examplesDir ?? DEFAULTS.examplesDir,
    locatorsPath: flags.locators ?? DEFAULTS.locators,
    dbPath: flags.db ?? DEFAULTS.db,
    pendingDir: flags.pendingDir ?? DEFAULTS.pendingDir,
  };
  if (flags.check) {
    // --check is a pure verification: never build (or overwrite) the index under
    // audit, and fail closed when the DB is missing or stale.
    const checked = await checkIndex(options);
    return {
      ok: checked.ok,
      data: { check: checked },
      error: checked.ok ? undefined : { code: checked.errors[0]?.code ?? 'E_INDEX_STALE', message: checked.errors.map((e) => e.message).join('; ') },
    };
  }
  const built = await buildIndex(options);
  return { ok: true, data: built };
}

async function commandDoctor(flags) {
  const report = await doctorIndex({
    dbPath: flags.db ?? DEFAULTS.db,
    examplesDir: flags.examplesDir ?? DEFAULTS.examplesDir,
    locatorsPath: flags.locators ?? DEFAULTS.locators,
  });
  return { ok: report.ok, data: report, error: report.ok ? undefined : { code: 'E_DOCTOR_DRIFT', message: report.errors.map((e) => e.message).join('; ') } };
}

function commandSearch(flags) {
  const bass = parseBassArgs(flags.bass, '--bass');
  const upper = flags.upper === undefined ? undefined : parseBassArgs(flags.upper, '--upper');
  const maxHits = intFlag(flags, 'maxHits') ?? 5;
  const index = indexOrHint(flags);
  try {
    const hits = searchBass(index, { bass, upper }, { maxHits, includeSynthetic: !flags.excludeSynthetic });
    return { ok: true, data: { bass, upper: upper ?? null, max_hits: maxHits, hits } };
  } finally {
    index.close();
  }
}

function commandCounterpoint(flags) {
  const bass = parseBassArgs(flags.bass, '--bass');
  const upper = flags.upper === undefined ? undefined : parseBassArgs(flags.upper, '--upper');
  const index = indexOrHint(flags);
  try {
    const report = counterpointAt(index, { bass, upper });
    return { ok: true, data: report };
  } finally {
    index.close();
  }
}

async function commandCiteCheck(flags) {
  const locatorsPath = flags.locators ?? DEFAULTS.locators;
  const kbPath = flags.kb ?? DEFAULTS.kb;
  const dbPath = flags.db ?? DEFAULTS.db;
  const report = await checkLocators({
    locatorsPath,
    kbPath,
    dbPath: fs.existsSync(dbPath) ? dbPath : null,
  });
  return { ok: report.ok, data: report, error: report.ok ? undefined : { code: report.errors[0]?.code ?? 'E_CITE_UNRESOLVED', message: report.errors.map((e) => e.message).join('; ') } };
}

async function commandPending(flags, positionals) {
  const action = positionals[0];
  if (action === 'add') {
    const result = await registerPending({
      pendingDir: flags.pendingDir ?? DEFAULTS.pendingDir,
      dbPath: flags.db ?? DEFAULTS.db,
      kind: flags.kind,
      path: flags.path,
      title: flags.title,
      slug: flags.slug ?? null,
      pageNo: intFlag(flags, 'pageNo') ?? null,
      pdfPage: intFlag(flags, 'pdfPage') ?? null,
      reason: flags.reason,
    });
    return { ok: true, data: result };
  }
  if (action === 'list' || action === undefined) {
    const entries = listPending(flags.pendingDir ?? DEFAULTS.pendingDir);
    return { ok: true, data: { pending: entries, count: entries.length } };
  }
  throw new UsageError(`unknown pending action: ${action} (expected add|list)`);
}

export async function main(argv = process.argv.slice(2)) {
  let parsed;
  try {
    parsed = parseArgv(argv);
  } catch (err) {
    if (err instanceof UsageError) {
      process.stderr.write(`${err.message}\n\n${USAGE}\n`);
      return 2;
    }
    throw err;
  }
  const { flags, positionals } = parsed;
  if (flags.help) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  const command = positionals[0];

  try {
    let result;
    switch (command) {
      case 'build': result = await commandBuild(flags); break;
      case 'doctor': result = await commandDoctor(flags); break;
      case 'search': result = commandSearch(flags); break;
      case 'counterpoint': result = commandCounterpoint(flags); break;
      case 'cite-check': result = await commandCiteCheck(flags); break;
      case 'pending': result = await commandPending(flags, positionals.slice(1)); break;
      default:
        throw new UsageError(command === undefined ? 'missing command' : `unknown command: ${command}`);
    }
    emit(flags, result.ok, result.data, result.error);
    return result.ok ? 0 : 1;
  } catch (err) {
    if (err instanceof UsageError) {
      process.stderr.write(`${err.message}\n\n${USAGE}\n`);
      return 2;
    }
    const code = err?.code ?? 'E_INTERNAL';
    emit(flags, false, undefined, { code, message: err?.message ?? String(err), detail: err?.detail });
    return 1;
  }
}

const isEntrypoint = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isEntrypoint) {
  main().then((code) => {
    process.exitCode = code;
  }).catch((err) => {
    process.stderr.write(`fatal: ${err?.stack ?? err}\n`);
    process.exitCode = 1;
  });
}
