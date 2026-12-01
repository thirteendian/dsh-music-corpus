import test from 'node:test';
import assert from 'node:assert/strict';
import { createFakeIndex } from '../fixtures/events/fake-index.mjs';
import { searchBass, counterpointAt } from '../../src/core/search.mjs';

const C_OCTAVE = [48, 50, 52, 53, 55, 57, 59, 60];
const C_OCTAVE_UP_2 = C_OCTAVE.map((midi) => midi + 2);
const A_MINOR = [45, 47, 48, 50, 52, 53, 56, 57];
const F_FIFTH_SIX = [41, 43, 45, 46, 45, 43, 41];

function ids(hits) {
  return hits.map((hit) => hit.example_id);
}

test('T3 golden 1: C 大调八度规则 → nc01 exact_canonical, cost 0', () => {
  const hits = searchBass(createFakeIndex(), { bass: C_OCTAVE });
  assert.equal(hits[0].example_id, 'nc01_rule_octave_c');
  assert.equal(hits[0].match, 'exact_canonical');
  assert.equal(hits[0].canonical, 'exact');
  assert.equal(hits[0].cost, 0);
  assert.equal(hits[0].alignment.length, 8);
  assert.ok(hits[0].alignment.every((entry) => entry.bass_seq !== null));
  assert.equal(hits[0].synthetic, true);
  assert.equal(hits[0].cite, null);
});

test('T3 golden 2: 同长度整体移调 → 仍 nc01 exact_canonical', () => {
  const hits = searchBass(createFakeIndex(), { bass: C_OCTAVE_UP_2 });
  assert.equal(hits[0].example_id, 'nc01_rule_octave_c');
  assert.equal(hits[0].match, 'exact_canonical');
  assert.equal(hits[0].cost, 0);
});

test('T3 golden 3: F 大调五度六度上行 → nc04 exact_canonical', () => {
  const hits = searchBass(createFakeIndex(), { bass: F_FIFTH_SIX });
  assert.equal(hits[0].example_id, 'nc04_fifth_six_asc');
  assert.equal(hits[0].match, 'exact_canonical');
  assert.equal(hits[0].cost, 0);
});

test('T3 golden 4: 子序列只能 approximate；长度不同不判 exact_canonical', () => {
  const hits = searchBass(createFakeIndex(), { bass: C_OCTAVE.slice(0, 5) });
  assert.equal(hits[0].example_id, 'nc01_rule_octave_c');
  assert.equal(hits[0].match, 'approximate');
  assert.equal(hits[0].alignment.length, 5);
  assert.ok(hits.every((hit) => hit.match !== 'exact_canonical'), '子序列不能报 exact canonical');
});

test('T3 golden 5: A 小调八度规则 → nc02 exact_canonical', () => {
  const hits = searchBass(createFakeIndex(), { bass: A_MINOR });
  assert.equal(hits[0].example_id, 'nc02_rule_octave_a');
  assert.equal(hits[0].match, 'exact_canonical');
  assert.equal(hits[0].cost, 0);
});

test('排序：exact_canonical → approx_canonical → approximate，同级按 cost', () => {
  const hits = searchBass(createFakeIndex(), { bass: C_OCTAVE });
  const rank = new Map([['exact_canonical', 0], ['approx_canonical', 1], ['approximate', 2]]);
  for (let i = 1; i < hits.length; i += 1) {
    assert.ok(!(rank.get(hits[i - 1].match) > rank.get(hits[i].match)), 'canonical 等级必须单调');
    if (hits[i - 1].match === hits[i].match) assert.ok(hits[i - 1].cost <= hits[i].cost);
  }
});

test('alignment 长度恒等于查询长度；短例子用 bass_seq=null 占位', () => {
  const hits = searchBass(createFakeIndex(), { bass: C_OCTAVE, maxHits: 10 });
  assert.ok(hits.length > 0);
  for (const hit of hits) {
    assert.equal(hit.alignment.length, C_OCTAVE.length, `${hit.example_id} alignment 长度`);
    assert.deepEqual(hit.alignment.map((entry) => entry.q_index), C_OCTAVE.map((_, i) => i));
    for (const entry of hit.alignment) {
      assert.ok(Number.isFinite(entry.cost));
      assert.ok(entry.bass_seq === null || Number.isInteger(entry.bass_seq));
    }
  }
  const withGap = hits.find((hit) => hit.alignment.some((entry) => entry.bass_seq === null));
  assert.ok(withGap, '至少有一个短例子应以 null 表示无对应位置');
});

test('maxHits 截断；默认 ≤5；includeSynthetic=false 时只剩非合成例子', () => {
  const index = createFakeIndex();
  assert.equal(searchBass(index, { bass: C_OCTAVE }, { maxHits: 1 }).length, 1);
  assert.equal(searchBass(index, { bass: C_OCTAVE }, { maxHits: 2 }).length, 2);
  assert.ok(searchBass(index, { bass: C_OCTAVE }).length <= 5);

  const real = searchBass(index, { bass: C_OCTAVE }, { includeSynthetic: false });
  assert.deepEqual(ids(real), ['bk01_demo']);
  assert.ok(real.every((hit) => hit.synthetic === false && hit.cite !== null));
});

test('非法查询/选项 E_BAD_REQUEST（不静默纠正）', () => {
  const index = createFakeIndex();
  for (const query of [null, {}, { bass: [] }, { bass: 48 }, { bass: [48, 129] }, { bass: [48, 50.5] }]) {
    assert.throws(() => searchBass(index, query), (error) => error.code === 'E_BAD_REQUEST');
  }
  for (const opts of [{ maxHits: 0 }, { maxHits: 1.5 }, { includeSynthetic: 'yes' }]) {
    assert.throws(() => searchBass(index, { bass: C_OCTAVE }, opts), (error) => error.code === 'E_BAD_REQUEST');
  }
});

test('upper 与 bass 等长时同时约束音程；不等长不约束', () => {
  const index = createFakeIndex();
  const matching = searchBass(index, { bass: [48, 50, 52], upper: [55, 57, 59] });
  // 三度/十度按 mod 12 等价：nc01 的 +7 与 nc04 的 +19 都算相符
  assert.deepEqual(ids(matching), ['nc01_rule_octave_c', 'nc04_fifth_six_asc', 'bk01_demo']);

  const mismatching = searchBass(index, { bass: [48, 50, 52], upper: [55, 59, 60] });
  assert.ok(!ids(mismatching).includes('bk01_demo'), '上方音程不符的例子不能命中');

  // 长度不同：§4.8 中 upper 只在等长时约束
  const unequal = searchBass(index, { bass: [48, 50, 52], upper: [55] });
  assert.ok(ids(unequal).includes('bk01_demo'));
});

test('引用 fail-closed：synthetic 不得出现书页 cite', () => {
  const cite = {
    text: '[[partimento_art#p5]]',
    slug: 'partimento_art',
    book_page: 5,
    pdf_page: 10,
    resolve_state: 'ok',
  };
  const index = createFakeIndex({ patches: { nc01_rule_octave_c: { cite } } });
  assert.throws(() => searchBass(index, { bass: C_OCTAVE }), (error) => error.code === 'E_CITE_MISSING');
});

test('引用 fail-closed：非合成例子缺 cite → E_CITE_MISSING', () => {
  const index = createFakeIndex({ patches: { bk01_demo: { cite: null } } });
  assert.throws(() => searchBass(index, { bass: [41, 46, 45] }), (error) => error.code === 'E_CITE_MISSING');
});

test('引用 fail-closed：cite 非 [[slug#pN]] 或未解析 → E_CITE_UNRESOLVED', () => {
  const malformed = createFakeIndex({
    patches: { bk01_demo: { cite: { text: 'partimento p5', slug: 'partimento_art', resolve_state: 'ok' } } },
  });
  assert.throws(() => searchBass(malformed, { bass: [41, 46, 45] }), (error) => error.code === 'E_CITE_UNRESOLVED');

  const unresolved = createFakeIndex({
    patches: { bk01_demo: { cite: { text: '[[partimento_art#p5]]', slug: 'partimento_art', resolve_state: 'missing' } } },
  });
  assert.throws(() => searchBass(unresolved, { bass: [41, 46, 45] }), (error) => error.code === 'E_CITE_UNRESOLVED');
});

test('合法 cite 原样返回 machine 形式，便于 UI 核实', () => {
  const hits = searchBass(createFakeIndex(), { bass: [41, 46, 45] }, { includeSynthetic: false });
  assert.equal(hits[0].example_id, 'bk01_demo');
  assert.equal(hits[0].cite.text, '[[partimento_art#p5]]');
  assert.equal(hits[0].cite.slug, 'partimento_art');
  assert.equal(hits[0].cite.book_page, 5);
  assert.equal(hits[0].cite.pdf_page, 10);
  assert.equal(hits[0].synthetic, false);
});

test('postings 行对象 schema：取 example_id，绝不把整行对象当候选（排序回归）', () => {
  const base = createFakeIndex();
  const rowIndex = {
    ...base,
    getNgramPostings(n, token) {
      return base.getNgramPostings(n, token).map((row) => ({
        example_id: row.example_id,
        start_seq: 0,
        end_seq: 2,
        bass_seq: '0,2,4',
      }));
    },
  };
  const hits = searchBass(rowIndex, { bass: C_OCTAVE });
  assert.equal(hits[0].example_id, 'nc01_rule_octave_c');
  assert.equal(hits[0].match, 'exact_canonical');
});

test('召回回退：postings 为空时仍从全量事件找到答案', () => {
  const base = createFakeIndex();
  const noPostings = { ...base, getNgramPostings: () => [] };
  const hits = searchBass(noPostings, { bass: C_OCTAVE });
  assert.equal(hits[0].example_id, 'nc01_rule_octave_c');
  assert.equal(hits[0].match, 'exact_canonical');
});

test('输出不声称 pattern / cadence（只描述低音序列相近）', () => {
  const hits = searchBass(createFakeIndex(), { bass: C_OCTAVE, maxHits: 10 });
  const text = JSON.stringify(hits).toLowerCase();
  assert.ok(!text.includes('pattern'));
  assert.ok(!text.includes('cadence'));
});

test('search.mjs 按 §4.8 同时导出 counterpointAt', () => {
  assert.equal(typeof counterpointAt, 'function');
});
