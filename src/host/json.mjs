/**
 * Lossless JSON projection shared by the Host HTTP surface and the agent
 * tools.
 *
 * DSH validates every tool output value with `isJsonValue()` before the tool's
 * `output.schema` is even consulted, and the core index returns a `Map`
 * (`example.slicesByEvent`). A `Map` is not a JSON value: `JSON.stringify`
 * silently turns it into `{}` and the real runtime rejects the call with
 * "value.example must be lossless JSON object". Everything this module emits
 * is therefore built only out of JSON scalars, arrays and plain objects.
 */

export const NOT_JSON_CODE = 'E_INTERNAL';

export class NotJsonError extends TypeError {
  constructor(message) {
    super(`E_INTERNAL: ${message}`);
    this.name = 'NotJsonError';
    this.code = NOT_JSON_CODE;
  }
}

function describe(value) {
  try {
    return Object.prototype.toString.call(value);
  } catch {
    return '[unprintable]';
  }
}

/**
 * Recursively project `value` into a pure JSON value.
 *
 * - `Map` becomes a plain object (string keys), `Set` becomes an array and
 *   `Date` becomes its ISO string — the three container types the DSH runtime
 *   refuses but that JavaScript serializes behind our back.
 * - `undefined` object properties are dropped (JSON semantics); `undefined`
 *   array items and unsupported types (function/symbol/bigint) throw
 *   `NotJsonError` rather than silently producing an unverifiable output.
 */
export function toPlainJson(value, path = 'value') {
  if (value === null) return null;
  const kind = typeof value;
  if (kind === 'string' || kind === 'boolean') return value;
  if (kind === 'number') {
    if (!Number.isFinite(value)) throw new NotJsonError(`${path} 不是有限数字`);
    return value;
  }
  if (kind === 'undefined') throw new NotJsonError(`${path} 是 undefined`);
  if (kind === 'function' || kind === 'symbol' || kind === 'bigint') {
    throw new NotJsonError(`${path} 是 ${kind}，不能表示为 JSON`);
  }
  if (Array.isArray(value)) {
    return value.map((item, index) => toPlainJson(item, `${path}[${index}]`));
  }
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Map) {
    const out = {};
    for (const [key, item] of value) {
      if (typeof key === 'function' || typeof key === 'symbol') {
        throw new NotJsonError(`${path} 的 Map key 是 ${typeof key}，不能表示为 JSON`);
      }
      const name = typeof key === 'string' ? key : String(key);
      out[name] = toPlainJson(item, `${path}.${name}`);
    }
    return out;
  }
  if (value instanceof Set) {
    return [...value].map((item, index) => toPlainJson(item, `${path}[${index}]`));
  }
  if (kind === 'object') {
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      if (item === undefined) continue;
      out[key] = toPlainJson(item, `${path}.${key}`);
    }
    return out;
  }
  throw new NotJsonError(`${path} 的 ${describe(value)} 不能表示为 JSON`);
}

/**
 * Project a core example pack into the lossless JSON shape the
 * `partimento_get_example` tool and the `/example/<id>` route return.
 *
 * When `includeSlices` is false the slices are *omitted entirely* (the key is
 * absent, not emptied); when it is true they are a plain object mapping
 * bass-event id to a plain array of slice rows.
 */
export function projectExample(example, { includeSlices = true, fallbackId } = {}) {
  const plain = toPlainJson(example, 'example');
  const exampleId =
    typeof plain.example_id === 'string'
      ? plain.example_id
      : typeof plain.exampleId === 'string'
        ? plain.exampleId
        : typeof fallbackId === 'string'
          ? fallbackId
          : '';
  const out = {
    example_id: exampleId,
    synthetic: plain.synthetic === true,
    meta: plain.meta !== null && typeof plain.meta === 'object' && !Array.isArray(plain.meta) ? plain.meta : {},
    events: Array.isArray(plain.events) ? plain.events : [],
  };
  if (plain.cite !== null && typeof plain.cite === 'object' && !Array.isArray(plain.cite)) out.cite = plain.cite;
  if (includeSlices) {
    out.slicesByEvent =
      plain.slicesByEvent !== null && typeof plain.slicesByEvent === 'object' && !Array.isArray(plain.slicesByEvent)
        ? plain.slicesByEvent
        : {};
  }
  return out;
}
