import test from 'node:test';
import assert from 'node:assert/strict';
import { tokensOf, guessDiatonicDelta, NGRAM_NS } from '../../src/core/ngram.mjs';

const ev = (midi, metric_bucket = 0) => ({ midi, metric_bucket });
const C_SCALE = [48, 50, 52, 53, 55, 57, 59, 60].map((midi) => ev(midi));

test('tokensOf: n ∈ {3,4,5,6}，每个起点一个 n-gram（8 音 = 18 个）', () => {
  assert.deepEqual([...NGRAM_NS].sort((a, b) => a - b), [3, 4, 5, 6]);
  const tokens = tokensOf(C_SCALE);
  assert.equal(tokens.length, 18); // 6+5+4+3 个窗口
  assert.deepEqual([...new Set(tokens.map((token) => token.n))].sort((a, b) => a - b), [3, 4, 5, 6]);
});

test('tokensOf: token 是 n-1 个 Δsemi,Δdia,bucket 过渡，bassSeq 为首音相对偏移', () => {
  const tokens = tokensOf(C_SCALE);
  const first = tokens[0];
  assert.deepEqual(first, {
    n: 6,
    startSeq: 0,
    token: '2,1,0;2,1,0;1,1,0;2,1,0;2,1,0',
    bassSeq: '0,2,4,5,7,9',
  });
  const third = tokens.find((token) => token.startSeq === 0 && token.n === 3);
  assert.deepEqual(third, { n: 3, startSeq: 0, token: '2,1,0;2,1,0', bassSeq: '0,2,4' });
  const lastWindow = tokens[tokens.length - 1];
  assert.deepEqual(lastWindow, { n: 3, startSeq: 5, token: '2,1,0;1,1,0', bassSeq: '0,2,3' });
});

test('tokensOf: 结果按 startSeq 升序、同起点 n 降序，可稳定喂给建索引', () => {
  const tokens = tokensOf(C_SCALE);
  for (let i = 1; i < tokens.length; i += 1) {
    const prev = tokens[i - 1];
    const cur = tokens[i];
    assert.ok(prev.startSeq < cur.startSeq || (prev.startSeq === cur.startSeq && prev.n > cur.n));
  }
});

test('tokensOf: 每个过渡带上目标音的 metric_bucket', () => {
  const tokens = tokensOf([ev(48, 0), ev(50, 2), ev(52, 1)]);
  assert.equal(tokens.length, 1);
  assert.equal(tokens[0].token, '2,1,2;2,1,1');
});

test('tokensOf: 越界过渡使整段 n-gram 不建索引，不抛错', () => {
  // +13 半音超出 §5 冻结的 [-12, 12] 域
  assert.deepEqual(tokensOf([ev(48), ev(50), ev(63)]), []);
  // 显式 Δdia=8 超出 [-7, 7] 域
  assert.deepEqual(
    tokensOf([ev(48), { midi: 50, metric_bucket: 0, interval_prev: { semi: 2, dia: 8 } }, ev(52)]),
    [],
  );
  // 缺 midi 的事件不产出 token
  assert.deepEqual(tokensOf([{ midi: 48 }, { midi: 50 }, { note: 'x' }]), []);
});

test('tokensOf: 非数组入参 E_BAD_REQUEST', () => {
  assert.throws(() => tokensOf(null), (error) => error.code === 'E_BAD_REQUEST');
  assert.throws(() => tokensOf(undefined), (error) => error.code === 'E_BAD_REQUEST');
});

test('guessDiatonicDelta: 无拼写时的音级差回退表', () => {
  const cases = new Map([
    [0, 0], [1, 1], [2, 1], [3, 2], [4, 2], [5, 3], [6, 3],
    [7, 4], [8, 5], [9, 5], [10, 6], [11, 6], [12, 7], [14, 8],
    [-1, -1], [-2, -1], [-7, -4], [-12, -7],
  ]);
  for (const [semi, diatonic] of cases) {
    assert.equal(guessDiatonicDelta(semi), diatonic, `Δsemi=${semi}`);
  }
});
