// Example-pack filesystem helpers (CONTRACT v0.2 §4.7).
//
// Only writes events.jsonl. source.json and score.musicxml are the human
// authoring surface and are never modified from code.

import { createHash } from 'node:crypto';
import {
  existsSync, readFileSync, readdirSync, statSync, writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { parseEventsJsonl, serializeEventsJsonl } from './events.mjs';

const E_EVENTS_SHAPE = 'E_EVENTS_SHAPE';
const E_PACK_READONLY = 'E_PACK_READONLY';

function packError(code, message, extra) {
  const err = new Error(`${code}: ${message}`);
  err.code = code;
  if (extra) Object.assign(err, extra);
  return err;
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (cause) {
    throw packError(E_EVENTS_SHAPE, `cannot read JSON ${path}: ${cause.message}`, { path });
  }
}

function readText(path) {
  try {
    return readFileSync(path, 'utf8');
  } catch (cause) {
    throw packError(E_EVENTS_SHAPE, `cannot read ${path}: ${cause.message}`, { path });
  }
}

function eventsTextOf(bundle) {
  if (!bundle || typeof bundle !== 'object') {
    throw packError(E_EVENTS_SHAPE, 'bundle must be an object');
  }
  if (typeof bundle.eventsJsonl === 'string') return bundle.eventsJsonl;
  if (bundle.eventsBytes instanceof Uint8Array) return Buffer.from(bundle.eventsBytes).toString('utf8');
  if (bundle.meta && Array.isArray(bundle.bassEvents) && Array.isArray(bundle.slices)) {
    return serializeEventsJsonl(bundle.meta, bundle.bassEvents, bundle.slices);
  }
  throw packError(E_EVENTS_SHAPE, 'bundle needs eventsJsonl or {meta,bassEvents,slices}');
}

function scoreTextOf(bundle) {
  if (!bundle || typeof bundle !== 'object') {
    throw packError(E_EVENTS_SHAPE, 'bundle must be an object');
  }
  if (typeof bundle.scoreXml === 'string') return bundle.scoreXml;
  if (typeof bundle.scoreBytes === 'string') return bundle.scoreBytes;
  if (bundle.scoreBytes instanceof Uint8Array) return Buffer.from(bundle.scoreBytes).toString('utf8');
  throw packError(E_EVENTS_SHAPE, 'bundle needs scoreXml or scoreBytes');
}

/**
 * Read one example pack directory. A pack without events.jsonl still reads
 * (meta/bassEvents/slices are null); that keeps build-only workflows working
 * before the first build.
 *
 * @param {string} dir
 * @returns {{source:object, meta:object|null, bassEvents:object[]|null,
 *   slices:object[]|null, files:string[], scoreXml:string,
 *   eventsJsonl:string|null}}
 */
export function readExamplePack(dir) {
  const base = resolve(String(dir));
  const sourcePath = join(base, 'source.json');
  const scorePath = join(base, 'score.musicxml');
  if (!existsSync(sourcePath)) {
    throw packError(E_EVENTS_SHAPE, `missing source.json in ${base}`, { path: sourcePath });
  }
  if (!existsSync(scorePath)) {
    throw packError(E_EVENTS_SHAPE, `missing score.musicxml in ${base}`, { path: scorePath });
  }
  const source = readJson(sourcePath);
  const scoreXml = readText(scorePath);
  const eventsPath = join(base, 'events.jsonl');
  let eventsJsonl = null;
  let parsed = null;
  if (existsSync(eventsPath)) {
    eventsJsonl = readText(eventsPath);
    parsed = parseEventsJsonl(eventsJsonl);
  }
  const files = readdirSync(base)
    .filter((name) => statSync(join(base, name)).isFile())
    .sort();
  return {
    source,
    meta: parsed ? parsed.meta : null,
    bassEvents: parsed ? parsed.bassEvents : null,
    slices: parsed ? parsed.slices : null,
    files,
    scoreXml,
    eventsJsonl,
  };
}

/**
 * Write events.jsonl for one example pack. Only this file is written;
 * source.json / score.musicxml are read-only authoring surfaces.
 *
 * @param {string} dir
 * @param {object} bundle {meta,bassEvents,slices} or {eventsJsonl}
 * @param {{writeSource?: boolean}} [options]
 * @returns {{path:string, bytes:number}}
 */
export function writeExamplePack(dir, bundle, options = {}) {
  if (options && options.writeSource) {
    throw packError(E_PACK_READONLY, 'source.json/score.musicxml are read-only; only events.jsonl may be written');
  }
  const base = resolve(String(dir));
  if (!existsSync(base)) {
    throw packError(E_EVENTS_SHAPE, `example pack directory does not exist: ${base}`, { path: base });
  }
  const text = eventsTextOf(bundle);
  // Validate before writing so a bad bundle never produces a bad pack.
  parseEventsJsonl(text);
  const eventsPath = join(base, 'events.jsonl');
  writeFileSync(eventsPath, text, 'utf8');
  return { path: eventsPath, bytes: Buffer.byteLength(text, 'utf8') };
}

/**
 * packHash(bundle) = sha256(raw score bytes + "\n" + raw events bytes).
 * Bare lowercase hex; deterministic across builds.
 */
export function packHash(bundle) {
  const score = scoreTextOf(bundle);
  const events = eventsTextOf(bundle);
  return createHash('sha256')
    .update(Buffer.from(score, 'utf8'))
    .update(Buffer.from('\n', 'utf8'))
    .update(Buffer.from(events, 'utf8'))
    .digest('hex');
}
