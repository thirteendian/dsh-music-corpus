/**
 * The three read-only Partimento Lens agent tools (contract v0.2 §7).
 *
 * Registered through the raw `ctx.tools.register` service:
 *   { name, description, parameters, output: { schema, render }, execute }
 *
 * `execute` validates `parameters` itself — DSH performs no argument
 * validation for raw registrations. Invalid arguments throw an Error whose
 * `code` is `E_BAD_REQUEST` and whose message names the offending field.
 * `output.schema` stays inside the DSH JSON Schema subset:
 * type / properties / required / additionalProperties / items / enum / const.
 */

import { projectExample } from './json.mjs';

export const TOOL_NAMES = Object.freeze([
  'partimento_search_pattern',
  'partimento_get_example',
  'partimento_counterpoint',
]);

const SEARCH_CANONICAL = ['exact_canonical', 'approx_canonical', 'approximate'];

class ToolArgumentError extends Error {
  constructor(message) {
    super(`E_BAD_REQUEST: ${message}`);
    this.name = 'ToolArgumentError';
    this.code = 'E_BAD_REQUEST';
  }
}

function badArgument(message) {
  return new ToolArgumentError(message);
}

function expectObject(args) {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) {
    throw badArgument('参数必须是 JSON 对象');
  }
}

function rejectUnknown(args, allowed) {
  for (const key of Object.keys(args)) {
    if (!allowed.includes(key)) {
      throw badArgument(`未知字段 "${key}"（允许：${allowed.join(', ') || '无'}）`);
    }
  }
}

function fieldLabel(field, index) {
  return `字段 "${field}${index === undefined ? '' : `[${index}]`}"`;
}

async function parsePitchList(deps, args, field, { required, min, max }) {
  const raw = args[field];
  if (raw === undefined || raw === null) {
    if (required) throw badArgument(`缺少必填${fieldLabel(field)}`);
    return null;
  }
  if (!Array.isArray(raw)) throw badArgument(`${fieldLabel(field)} 必须是字符串数组`);
  if (raw.length === 0) throw badArgument(`${fieldLabel(field)} 不能为空数组`);
  if (min !== undefined && raw.length < min) {
    throw badArgument(`${fieldLabel(field)} 至少需要 ${min} 个音名`);
  }
  if (max !== undefined && raw.length > max) {
    throw badArgument(`${fieldLabel(field)} 最多 ${max} 个音名`);
  }
  const parsed = [];
  for (let i = 0; i < raw.length; i += 1) {
    const name = raw[i];
    if (typeof name !== 'string' || name.trim() === '') {
      throw badArgument(`${fieldLabel(field, i)} 不是合法音名字符串`);
    }
    try {
      const pitch = await deps.parsePitch(name.trim());
      parsed.push({ name: name.trim(), midi: pitch.midi });
    } catch (err) {
      throw badArgument(`${fieldLabel(field, i)} 不是合法音名: "${name}"（${err && err.message ? err.message : 'parse error'}）`);
    }
  }
  return parsed;
}

function optionalBoolean(args, field, fallback) {
  const value = args[field];
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') throw badArgument(`${fieldLabel(field)} 必须是布尔值`);
  return value;
}

function optionalInteger(args, field, { min, max, fallback }) {
  const value = args[field];
  if (value === undefined) return fallback;
  if (!Number.isInteger(value)) throw badArgument(`${fieldLabel(field)} 必须是整数`);
  if (value < min || value > max) {
    throw badArgument(`${fieldLabel(field)} 必须在 ${min}..${max} 之间`);
  }
  return value;
}

function requiredId(args, field) {
  const value = args[field];
  if (typeof value !== 'string' || value.trim() === '') {
    throw badArgument(`缺少必填${fieldLabel(field)}（非空字符串）`);
  }
  const id = value.trim();
  if (id.length > 200) throw badArgument(`${fieldLabel(field)} 长度超过 200`);
  if (/[\s/\\]/.test(id)) throw badArgument(`${fieldLabel(field)} 不能包含空白或路径分隔符: "${id}"`);
  return id;
}

function compact(object) {
  for (const key of Object.keys(object)) {
    if (object[key] === undefined) delete object[key];
  }
  return object;
}

function safeNumber(value, fallback = 0) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

async function safeIndexHealth(deps, index) {
  if (typeof deps.indexHealth === 'function') {
    try {
      return (await deps.indexHealth(index)) ?? {};
    } catch {
      return {};
    }
  }
  if (index && typeof index.health === 'function') {
    try {
      return (await index.health()) ?? {};
    } catch {
      return {};
    }
  }
  return {};
}

function canonicalKind(value) {
  if (value === 'exact' || value === 'exact_canonical') return 'exact_canonical';
  if (value === 'approx' || value === 'loose' || value === 'approx_canonical') return 'approx_canonical';
  if (value === 'approximate') return 'approximate';
  return 'approximate';
}

function normalizeAlignment(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.map((entry, index) => {
    const out = compact({
      q_index: Number.isInteger(entry?.q_index) ? entry.q_index : Number.isInteger(entry?.qIndex) ? entry.qIndex : index,
      bass_seq: typeof entry?.bass_seq === 'number' ? entry.bass_seq
        : typeof entry?.bassSeq === 'number' ? entry.bassSeq
          : undefined,
      cost: typeof entry?.cost === 'number' ? entry.cost : undefined,
    });
    return out;
  });
}

function normalizeHit(raw) {
  const alignment = normalizeAlignment(raw?.alignment);
  const cost = safeNumber(raw?.cost, alignment.length ? Math.max(...alignment.map((a) => safeNumber(a.cost, 0))) : 0);
  let figures = 'unknown';
  if (typeof raw?.figures === 'string') figures = raw.figures;
  else if (typeof raw?.figures === 'number') figures = String(raw.figures);

  const key = typeof raw?.key === 'string' && raw.key !== ''
    ? raw.key
    : [raw?.tonic, raw?.mode].filter((v) => typeof v === 'string' && v !== '').join(' ');

  const hit = compact({
    example_id: typeof raw?.example_id === 'string' ? raw.example_id
      : typeof raw?.exampleId === 'string' ? raw.exampleId
        : '',
    synthetic: raw?.synthetic === true,
    canonical: canonicalKind(raw?.canonical ?? raw?.match ?? raw?.kind),
    cost,
    figures,
    key,
    alignment,
    related: Array.isArray(raw?.related) ? raw.related.filter((v) => typeof v === 'string') : undefined,
  });

  const citeText = typeof raw?.cite?.text === 'string'
    ? raw.cite.text
    : typeof raw?.cite_text === 'string'
      ? raw.cite_text
      : undefined;
  if (!hit.synthetic && citeText) hit.cite = { text: citeText };
  return hit;
}

function normalizeSearchResult(raw, context) {
  // core searchBass 返回 hit 数组；同时兼容对象形态 {hits} / {results}。
  const rawHits = Array.isArray(raw) ? raw
    : Array.isArray(raw?.hits) ? raw.hits
      : Array.isArray(raw?.results) ? raw.results
        : [];
  const hits = rawHits.map(normalizeHit);
  const index = {
    examples: safeNumber(raw?.index?.examples),
    bass_events: safeNumber(raw?.index?.bass_events),
    built_at: typeof raw?.index?.built_at === 'string' ? raw.index.built_at : '',
  };
  const query = { bass: [...context.bassNames] };
  if (context.upperNames && context.upperNames.length) query.upper = [...context.upperNames];
  return compact({
    query,
    maxHits: context.maxHits,
    includeSynthetic: context.includeSynthetic,
    index,
    tookMs: safeNumber(raw?.tookMs, 0),
    hits,
  });
}

/* ------------------------------------------------------------------ *
 * Tool definitions
 * ------------------------------------------------------------------ */

function searchPatternTool(deps) {
  const parameterSchema = {
    type: 'object',
    properties: {
      bass: {
        type: 'array',
        items: { type: 'string' },
        minItems: 2,
        maxItems: 64,
        description: '低音音名序列，如 ["C3","D3","E3"]',
      },
      upper: {
        type: 'array',
        items: { type: 'string' },
        maxItems: 64,
        description: '可选：上方音名序列，用于同时约束音程（与 bass 等长时逐音比较）',
      },
      maxHits: { type: 'integer', minimum: 1, maximum: 20, default: 5 },
      includeSynthetic: { type: 'boolean', default: true },
    },
    required: ['bass'],
    additionalProperties: false,
  };

  const outputSchema = {
    type: 'object',
    properties: {
      query: {
        type: 'object',
        properties: {
          bass: { type: 'array', items: { type: 'string' } },
          upper: { type: 'array', items: { type: 'string' } },
        },
        required: ['bass'],
        additionalProperties: false,
      },
      maxHits: { type: 'integer' },
      includeSynthetic: { type: 'boolean' },
      index: {
        type: 'object',
        properties: {
          examples: { type: 'integer' },
          bass_events: { type: 'integer' },
          built_at: { type: 'string' },
        },
        additionalProperties: true,
      },
      tookMs: { type: 'number' },
      hits: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            example_id: { type: 'string' },
            synthetic: { type: 'boolean' },
            canonical: { type: 'string', enum: SEARCH_CANONICAL },
            cost: { type: 'number' },
            figures: { type: 'string' },
            key: { type: 'string' },
            alignment: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  q_index: { type: 'integer' },
                  bass_seq: { type: 'number' },
                  cost: { type: 'number' },
                },
                required: ['q_index'],
                additionalProperties: false,
              },
            },
            cite: {
              type: 'object',
              properties: { text: { type: 'string' } },
              required: ['text'],
              additionalProperties: false,
            },
            related: { type: 'array', items: { type: 'string' } },
          },
          required: ['example_id', 'synthetic', 'canonical', 'cost', 'figures', 'key', 'alignment'],
          additionalProperties: false,
        },
      },
    },
    required: ['query', 'hits'],
    additionalProperties: false,
  };

  return {
    name: 'partimento_search_pattern',
    description:
      '按低音音名序列检索例子包，返回逐点对齐、每音音程与可复核出处。只报「低音序列相近」，不判定范式。',
    parameters: parameterSchema,
    output: {
      schema: outputSchema,
      render(args, value) {
        const v = value ?? {};
        const index = v.index ?? {};
        const hits = Array.isArray(v.hits) ? v.hits : [];
        const took = safeNumber(v.tookMs, 0).toFixed(1);
        const lines = [
          `命中 ${hits.length} 条（索引：${safeNumber(index.examples)} 例 / ${safeNumber(index.bass_events)} bass_event；took ${took} ms）`,
        ];
        const bassNames = Array.isArray(v.query?.bass) ? v.query.bass : [];
        hits.forEach((hit, i) => {
          lines.push(
            `${i + 1}) ${hit.example_id || '(unknown)'}  ${hit.key || 'key unknown'}  figures=${hit.figures || 'unknown'}  canonical=${hit.canonical}  cost=${safeNumber(hit.cost).toFixed(2)}`,
          );
          const alignment = Array.isArray(hit.alignment) ? hit.alignment : [];
          if (alignment.length) {
            const pairs = alignment.map((entry) => {
              const name = bassNames[entry.q_index] ?? `q${entry.q_index}`;
              return `${name}→${typeof entry.bass_seq === 'number' ? entry.bass_seq : '—'}`;
            });
            const seq = alignment.map((entry) => entry.bass_seq).filter((n) => typeof n === 'number');
            const deltas = [];
            for (let k = 1; k < seq.length; k += 1) deltas.push(seq[k] - seq[k - 1]);
            const deltaText = deltas.length ? ` (Δsemi ${deltas.map((n) => (n > 0 ? `+${n}` : String(n))).join(',')})` : '';
            lines.push(`   对齐: ${pairs.join(' ')}${deltaText}`);
          }
          if (hit.synthetic) {
            lines.push('   出处: synthetic（本例子为合成，无书页出处）');
          } else if (hit.cite?.text) {
            lines.push(`   出处: ${hit.cite.text}`);
          }
          if (Array.isArray(hit.related) && hit.related.length) {
            lines.push(`   → ${hit.related.map((id) => `[[${id}]]`).join(' ')}`);
          }
        });
        if (!hits.length) lines.push('无命中。');
        return [{ type: 'text', text: lines.join('\n') }];
      },
    },
    async execute(args) {
      expectObject(args);
      rejectUnknown(args, ['bass', 'upper', 'maxHits', 'includeSynthetic']);
      const bass = await parsePitchList(deps, args, 'bass', { required: true, min: 2, max: 64 });
      const upper = await parsePitchList(deps, args, 'upper', { required: false, max: 64 });
      const maxHits = optionalInteger(args, 'maxHits', { min: 1, max: 20, fallback: 5 });
      const includeSynthetic = optionalBoolean(args, 'includeSynthetic', true);

      const index = await deps.getIndex();
      const query = { bass: bass.map((p) => p.midi) };
      if (upper && upper.length) query.upper = upper.map((p) => p.midi);
      const raw = await deps.searchBass(index, query, { maxHits, includeSynthetic });
      const result = normalizeSearchResult(raw, {
        bassNames: bass.map((p) => p.name),
        upperNames: upper ? upper.map((p) => p.name) : null,
        maxHits,
        includeSynthetic,
      });
      if (result.index && (!result.index.examples && !result.index.bass_events)) {
        const health = await safeIndexHealth(deps, index);
        result.index = {
          examples: safeNumber(health.examples),
          bass_events: safeNumber(health.bass_events),
          built_at: typeof health.built_at === 'string' ? health.built_at : '',
        };
      }
      return result;
    },
  };
}

function getExampleTool(deps) {
  return {
    name: 'partimento_get_example',
    description: '取一个例子包的完整事实：低音事件、每音上方音程、数字低音三态、出处。',
    parameters: {
      type: 'object',
      properties: {
        example_id: { type: 'string', description: '例子包 id，如 nc01_rule_octave_c' },
        includeSlices: { type: 'boolean', default: true },
      },
      required: ['example_id'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          example_id: { type: 'string' },
          synthetic: { type: 'boolean' },
          cite: {
            type: 'object',
            properties: { text: { type: 'string' } },
            required: ['text'],
            additionalProperties: false,
          },
          example: { type: 'object' },
        },
        required: ['example_id', 'synthetic', 'example'],
        additionalProperties: false,
      },
      render(args, value) {
        const v = value ?? {};
        const pack = v.example ?? {};
        const events = Array.isArray(pack.events) ? pack.events : Array.isArray(pack.bassEvents) ? pack.bassEvents : [];
        const line1 = `例子 ${v.example_id ?? args?.example_id ?? '(unknown)'}（${v.synthetic ? 'synthetic' : 'book'}）`;
        const cite = v.synthetic
          ? '出处: synthetic（本例子为合成，无书页出处）'
          : v.cite?.text
            ? `出处: ${v.cite.text}`
            : '出处: （工具未返回 cite）';
        const lines = [line1, cite, `bass_events: ${events.length}`];
        events.slice(0, 16).forEach((event) => {
          const seq = event?.seq ?? '?';
          const name = event?.bass_key ?? event?.name ?? event?.pitch ?? '?';
          const degree = event?.degree ?? '?';
          const figure = event?.figure ?? 'absent';
          const kind = event?.figure_kind ?? 'absent';
          lines.push(`  b${seq} ${name} degree=${degree} figure=${figure} (${kind})`);
        });
        if (events.length > 16) lines.push(`  … 其余 ${events.length - 16} 个 bass_event 未展开`);
        return [{ type: 'text', text: lines.join('\n') }];
      },
    },
    async execute(args) {
      expectObject(args);
      rejectUnknown(args, ['example_id', 'includeSlices']);
      const exampleId = requiredId(args, 'example_id');
      const includeSlices = optionalBoolean(args, 'includeSlices', true);

      const index = await deps.getIndex();
      const example = await index.getExample(exampleId);
      if (!example) {
        const err = new Error(`E_NOT_FOUND: example_id "${exampleId}" 不存在`);
        err.name = 'ToolNotFoundError';
        err.code = 'E_NOT_FOUND';
        throw err;
      }
      const synthetic = example.synthetic === true;
      const citeText = typeof example?.cite?.text === 'string' ? example.cite.text : undefined;
      return compact({
        example_id: exampleId,
        synthetic,
        cite: !synthetic && citeText ? { text: citeText } : undefined,
        example: projectExample(example, { includeSlices, fallbackId: exampleId }),
      });
    },
  };
}

function counterpointTool(deps) {
  return {
    name: 'partimento_counterpoint',
    description:
      '给定低音序列（可选上方音），在语料内逐位置汇总实际出现的上方音程、数字、运动，返回每个位置的样本与出处；位置无样本时明确报 insufficient，不推测。',
    parameters: {
      type: 'object',
      properties: {
        bass: { type: 'array', items: { type: 'string' }, minItems: 2, maxItems: 32 },
        upper: {
          type: 'array',
          items: { type: 'string' },
          maxItems: 32,
          description: '可选：拟配的上方音序列，用于对照',
        },
      },
      required: ['bass'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          query: {
            type: 'object',
            properties: {
              bass: { type: 'array', items: { type: 'string' } },
              upper: { type: 'array', items: { type: 'string' } },
            },
            required: ['bass'],
            additionalProperties: false,
          },
          n: { type: 'integer' },
          n_examples: { type: 'integer' },
          positions: { type: 'array', items: { type: 'object' } },
          insufficient: { type: 'array', items: { type: 'object' } },
          examples: { type: 'array', items: { type: 'object' } },
        },
        required: ['query', 'n', 'positions', 'insufficient', 'examples'],
        additionalProperties: true,
      },
      render(args, value) {
        const v = value ?? {};
        const bassNames = Array.isArray(v.query?.bass) ? v.query.bass : [];
        const lines = [`查询 ${bassNames.join(' ')}（${bassNames.length} 音）；n_examples=${safeNumber(v.n_examples)}`];
        const positions = Array.isArray(v.positions) ? v.positions : [];
        positions.forEach((position) => {
          const index = position?.q_index ?? '?';
          const name = position?.bass?.name ?? bassNames[index] ?? '?';
          const figure = position?.bass?.figure ?? 'absent';
          const intervals = Array.isArray(position?.intervals) ? position.intervals : [];
          lines.push(`[${index}] ${name} figure=${figure} 音程样本=${intervals.length}`);
          intervals.slice(0, 6).forEach((interval) => {
            const refs = Array.isArray(interval?.refs) ? interval.refs : [];
            const refText = refs.slice(0, 3).map((ref) => `${ref.example_id}#${ref.bass_event_id}`).join(' ');
            lines.push(
              `    音程 ${interval?.semitones}${interval?.quality ?? ''} ${interval?.consonance ?? ''} n=${safeNumber(interval?.n)}${refText ? ` refs=${refText}` : ''}`,
            );
          });
        });
        const insufficient = Array.isArray(v.insufficient) ? v.insufficient : [];
        insufficient.forEach((item) => {
          lines.push(`insufficient [${item?.q_index ?? '?'}] ${item?.reason ?? '无样本'}`);
        });
        if (!insufficient.length) lines.push('无 insufficient：每个查询位置都有样本。');
        return [{ type: 'text', text: lines.join('\n') }];
      },
    },
    async execute(args) {
      expectObject(args);
      rejectUnknown(args, ['bass', 'upper']);
      const bass = await parsePitchList(deps, args, 'bass', { required: true, min: 2, max: 32 });
      const upper = await parsePitchList(deps, args, 'upper', { required: false, max: 32 });

      const index = await deps.getIndex();
      const query = { bass: bass.map((p) => p.midi) };
      if (upper && upper.length) query.upper = upper.map((p) => p.midi);
      const raw = await deps.counterpointAt(index, query);
      const out = { ...(raw ?? {}) };
      out.query = { bass: bass.map((p) => p.name) };
      if (upper && upper.length) out.query.upper = upper.map((p) => p.name);
      out.n = bass.length;
      out.n_examples = Number.isInteger(out.n_examples) ? out.n_examples : 0;
      out.positions = Array.isArray(out.positions) ? out.positions : [];
      out.insufficient = Array.isArray(out.insufficient) ? out.insufficient : [];
      out.examples = Array.isArray(out.examples) ? out.examples : [];
      return out;
    },
  };
}

/**
 * Build the three tool definitions.
 *
 * @param {{
 *   getIndex: () => Promise<object> | object,
 *   parsePitch: (name: string) => object | Promise<object>,
 *   searchBass: (index: object, query: object, opts: object) => object | object[] | Promise<object | object[]>,
 *   counterpointAt: (index: object, query: object) => object | Promise<object>,
 *   indexHealth?: (index: object) => object | Promise<object>,
 * }} deps
 * @returns {readonly object[]}
 */
export function createTools(deps) {
  if (!deps || typeof deps.getIndex !== 'function') {
    throw new TypeError('createTools: deps.getIndex 必填');
  }
  for (const key of ['parsePitch', 'searchBass', 'counterpointAt']) {
    if (typeof deps[key] !== 'function') throw new TypeError(`createTools: deps.${key} 必填`);
  }
  return [searchPatternTool(deps), getExampleTool(deps), counterpointTool(deps)];
}
