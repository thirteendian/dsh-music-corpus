import test from 'node:test';
import assert from 'node:assert/strict';
import { createFakeIndex } from '../fixtures/events/fake-index.mjs';
import {
  counterpointAt,
  alignOne,
  alignBassToEvents,
} from '../../src/core/counterpoint.mjs';

const C_OCTAVE = [48, 50, 52, 53, 55, 57, 59, 60];

test('T3b: C3 G2 C3 只命中 nc03，末位置无上方音 → insufficient，不伪造音程', () => {
  const index = createFakeIndex();
  const out = counterpointAt(index, { bass: [48, 43, 48] });

  assert.equal(out.n, 3);
  assert.equal(out.positions.length, 3);
  assert.deepEqual(out.positions.map((position) => position.q_index), [0, 1, 2]);
  assert.deepEqual(out.examples, [{ example_id: 'nc03_suspension_4_3', synthetic: true }]);
  assert.equal(out.n_examples, 1);

  // 位置 0：C3 上方 C4（完全八度）与 E4（大十度）
  const pos0 = out.positions[0];
  assert.equal(pos0.bass.name, 'C3');
  assert.equal(pos0.bass.figure, '4');
  assert.deepEqual(pos0.intervals.map((iv) => iv.semitones), [12, 16]);
  assert.deepEqual(pos0.intervals[0], {
    semitones: 12,
    diatonic: 7,
    quality: 'P',
    consonance: 'perfect',
    n: 1,
    n_examples: 1,
    refs: [{ example_id: 'nc03_suspension_4_3', bass_event_id: 'b0' }],
  });
  assert.equal(pos0.intervals[1].quality, 'M');
  assert.equal(pos0.intervals[1].consonance, 'imperfect');
  assert.deepEqual(pos0.motions, [{ kind: 'similar', n: 2 }]);

  // 位置 2：事件匹配上了，但没有任何上方音 slice → 只能报 insufficient
  const pos2 = out.positions[2];
  assert.deepEqual(pos2.intervals, []);
  assert.deepEqual(pos2.figures, []);
  assert.deepEqual(pos2.motions, []);
  assert.deepEqual(out.insufficient, [{ q_index: 2, reason: '无样本（0 个例子在此位置有上方音）' }]);
});

test('insufficient 只给 q_index/reason，不补“通常/一般/应当”类和声建议', () => {
  const out = counterpointAt(createFakeIndex(), { bass: [48, 43, 48] });
  for (const entry of out.insufficient) {
    assert.deepEqual(Object.keys(entry).sort(), ['q_index', 'reason']);
  }
  const text = JSON.stringify(out.insufficient);
  for (const word of ['通常', '一般', '应当']) {
    assert.ok(!text.includes(word), `insufficient 不应出现「${word}」`);
  }
});

test('逐位置汇总跨例子聚合：C3 D3 E3 命中 3 个例子，音程带 n/n_examples/refs', () => {
  const out = counterpointAt(createFakeIndex(), { bass: [48, 50, 52] });
  assert.deepEqual(out.examples.map((example) => example.example_id), [
    'nc01_rule_octave_c',
    'nc02_rule_octave_a',
    'nc04_fifth_six_asc',
  ]);
  assert.equal(out.n_examples, 3);
  assert.deepEqual(out.insufficient, []);
  assert.equal(out.positions.length, 3);

  const intervals = out.positions[0].intervals;
  assert.equal(intervals[0].semitones, 7);
  assert.equal(intervals[0].n, 2);
  assert.equal(intervals[0].n_examples, 1);
  assert.deepEqual(intervals[0].refs, [
    { example_id: 'nc01_rule_octave_c', bass_event_id: 'b4' },
  ]);
  assert.ok(intervals.some((iv) => iv.semitones === 19), 'nc04 的 F2→F3 十度也要出现');
  for (const position of out.positions) {
    assert.ok(position.intervals.length > 0);
    for (const iv of position.intervals) {
      assert.ok(iv.n >= 1 && iv.n_examples >= 1 && iv.n_examples <= out.n_examples);
      assert.ok(Array.isArray(iv.refs) && iv.refs.length >= 1);
      const ids = new Set(out.examples.map((example) => example.example_id));
      assert.ok(iv.refs.every((ref) => ids.has(ref.example_id)));
    }
  }
});

test('证据门：局部过渡过宽的例子整体不进（nc03 不匹配逐音 +2 的查询）', () => {
  const out = counterpointAt(createFakeIndex(), { bass: [48, 50, 52] });
  assert.ok(!out.examples.some((example) => example.example_id === 'nc03_suspension_4_3'));
});

test('upper 原样回显，仅作对照；非法 upper E_BAD_REQUEST', () => {
  const index = createFakeIndex();
  const without = counterpointAt(index, { bass: [48, 43, 48] });
  const withUpper = counterpointAt(index, { bass: [48, 43, 48], upper: [72, 67, 72] });
  assert.deepEqual(withUpper.query, { bass: ['C3', 'G2', 'C3'], upper: ['C5', 'G4', 'C5'] });
  assert.deepEqual(without.query.upper, null);
  assert.deepEqual(withUpper.positions, without.positions, 'upper 只回显，不改变样本统计');

  for (const query of [null, { bass: [] }, { bass: [48], upper: [999] }, { bass: [48], upper: 'C4' }]) {
    assert.throws(() => counterpointAt(index, query), (error) => error.code === 'E_BAD_REQUEST');
  }
});

test('alignOne: 返回 [{qIndex,bassSeq,cost}]，长度恒等于查询长度', () => {
  const index = createFakeIndex();
  const aligned = alignOne(index, { bass: [48, 50, 52] }, 'nc01_rule_octave_c');
  assert.equal(aligned.length, 3);
  assert.deepEqual(aligned.map((entry) => entry.qIndex), [0, 1, 2]);
  assert.ok(aligned.every((entry) => entry.bassSeq !== null && entry.cost === 0));

  const short = alignOne(index, { bass: C_OCTAVE }, 'nc03_suspension_4_3');
  assert.equal(short.length, 8);
  const gaps = short.filter((entry) => entry.bassSeq === null);
  assert.equal(gaps.length, 5, '3 个事件装不下 8 个查询位置');
  assert.ok(gaps.every((entry) => entry.cost === 3), '未匹配位置的代价为 τ+1');
});

test('alignBassToEvents: 空例子也不缩长度，全部 bass_seq=null', () => {
  const result = alignBassToEvents(C_OCTAVE, []);
  assert.equal(result.alignment.length, 8);
  assert.ok(result.alignment.every((entry) => entry.bass_seq === null && entry.cost === 3));
  assert.equal(result.tau, 2);
  assert.equal(result.gapCost, 3);
});

test('引用 fail-closed：synthetic 带书页 cite → E_CITE_MISSING', () => {
  const index = createFakeIndex({
    patches: {
      nc03_suspension_4_3: {
        cite: { text: '[[partimento_art#p5]]', slug: 'partimento_art', book_page: 5, pdf_page: 10, resolve_state: 'ok' },
      },
    },
  });
  assert.throws(() => counterpointAt(index, { bass: [48, 43, 48] }), (error) => error.code === 'E_CITE_MISSING');
});

test('引用 fail-closed：非合成例子缺 cite → E_CITE_MISSING', () => {
  const index = createFakeIndex({ patches: { bk01_demo: { cite: null } } });
  assert.throws(() => counterpointAt(index, { bass: [41, 46, 45] }), (error) => error.code === 'E_CITE_MISSING');
});

test('引用 fail-closed：cite 形式不合法或未解析 → E_CITE_UNRESOLVED', () => {
  const malformed = createFakeIndex({
    patches: { bk01_demo: { cite: { text: 'partimento p5', slug: 'partimento_art', resolve_state: 'ok' } } },
  });
  assert.throws(() => counterpointAt(malformed, { bass: [41, 46, 45] }), (error) => error.code === 'E_CITE_UNRESOLVED');

  const unresolved = createFakeIndex({
    patches: { bk01_demo: { cite: { text: '[[partimento_art#p5]]', slug: 'partimento_art', resolve_state: 'missing' } } },
  });
  assert.throws(() => counterpointAt(unresolved, { bass: [41, 46, 45] }), (error) => error.code === 'E_CITE_UNRESOLVED');
});

test('非合成例子通过引用门后正常参与聚合', () => {
  const out = counterpointAt(createFakeIndex(), { bass: [41, 46, 45] });
  // 自由首音 + 逐音过渡允许转位/移位，nc04 也会被纳入；关键是 bk01 通过引用门并参与聚合
  const bk01 = out.examples.find((example) => example.example_id === 'bk01_demo');
  assert.deepEqual(bk01, { example_id: 'bk01_demo', synthetic: false });
  assert.ok(out.n_examples >= 1);
  assert.ok(out.positions.every((position) => position.intervals.length > 0));
  const seven = out.positions[0].intervals.find((iv) => iv.semitones === 7);
  assert.ok(seven, 'bk01 的 +7 音程应在位置 0 出现');
  assert.ok(seven.refs.some((ref) => ref.example_id === 'bk01_demo'));
});

test('counterpoint 输出不声称 pattern / cadence', () => {
  const out = counterpointAt(createFakeIndex(), { bass: [48, 43, 48] });
  const text = JSON.stringify(out).toLowerCase();
  assert.ok(!text.includes('pattern'));
  assert.ok(!text.includes('cadence'));
});
