/**
 * test/e2e/contract.test.mjs — owner G 的契约端到端测试（CONTRACT v0.2 §2–§5, §10）。
 *
 * 与 scripts/accept.mjs 独立：accept 走 CLI + 真实 data/corpus.sqlite；
 * 本文件全部在 os.tmpdir() 沙箱里通过冻结的 store/search API 验证同一条不变量，
 * 因此可在 `node --test test/unit test/e2e`（clean checkout、尚无 data/）时运行。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, test } from 'node:test';
import {
  DATA_DB, PENDING_DIR, asHits, exampleIds, eventsHashes, exists, hitCiteText,
  hitId, hitMatch, makeSandbox, parsePitchName, readGolden, readSource, runCli,
  failureText, sha256File, tail, toMidi, importCore,
} from './helpers.mjs';

let box;
let ids;

before(async () => {
  box = await makeSandbox();
  ids = exampleIds();
  assert.ok(ids.length > 0, 'corpus/examples 下没有含 source.json 的例子包');
});

after(() => box?.cleanup());

test('T4 build 确定性：events.jsonl 可删后重建且字节一致，health 结构项正确', async () => {
  const h1 = eventsHashes(box.examplesDir);
  for (const id of ids) assert.ok(h1[id], `${id} 首次 build 后缺 events.jsonl`);

  // 记录非产物字节，确认 build 不改 source.json / score.musicxml
  const immutable1 = {};
  for (const id of ids) {
    immutable1[id] = {
      source: sha256File(path.join(box.examplesDir, id, 'source.json')),
      score: sha256File(path.join(box.examplesDir, id, 'score.musicxml')),
    };
  }

  // 删除全部 events.jsonl，从 MusicXML 重建
  for (const id of ids) fs.rmSync(path.join(box.examplesDir, id, 'events.jsonl'), { force: true });
  const stats = await box.rebuild();
  const h2 = eventsHashes(box.examplesDir);
  assert.deepEqual(h2, h1, '重建后的 events.jsonl 与首次 build 字节不一致（build 非确定性）');

  for (const id of ids) {
    assert.equal(
      sha256File(path.join(box.examplesDir, id, 'source.json')), immutable1[id].source,
      `${id}: build 改写了 source.json（契约 §2.1 禁止）`,
    );
    assert.equal(
      sha256File(path.join(box.examplesDir, id, 'score.musicxml')), immutable1[id].score,
      `${id}: build 改写了 score.musicxml`,
    );
  }

  // 幂等再跑一次
  await box.rebuild();
  assert.deepEqual(eventsHashes(box.examplesDir), h1, '幂等重跑改变了 events.jsonl');

  const index = await box.open();
  const health = index.health();
  assert.equal(health.user_version ?? health.schema_user_version, 4, 'PRAGMA user_version 必须为 4');
  assert.equal(Number(stats?.stats?.examples ?? stats?.examples), ids.length, 'build stats.examples 不等于例子目录数');
  assert.equal(health.examples, ids.length, 'health.examples 不等于例子目录数');
  assert.equal(health.pattern_rows, 0, 'pattern_rows 必须为 0（INV7）');
  assert.equal(health.occurrence_rows, 0, 'occurrence_rows 必须为 0（INV7）');
  assert.equal(typeof health.built_at, 'string', 'health.built_at 必须来自 DB 元数据且为字符串');
});

test('T3 golden：5 条查询 top-1 正确；移调仍 exact_canonical；子序列不得 canonical', async () => {
  const search = await importCore('src/core/search.mjs');
  assert.equal(typeof search.searchBass, 'function', 'search.mjs 未导出 searchBass');
  const index = await box.open();
  const queries = readGolden();
  const checked = [];
  for (const q of queries) {
    const out = search.searchBass(index, { bass: toMidi(q.bass) }, { maxHits: q.maxHits ?? 3, includeSynthetic: true });
    const hits = asHits(out);
    assert.ok(hits.length > 0, `${q.id}: 0 命中`);
    assert.ok(hits.length <= (q.maxHits ?? 3), `${q.id}: 命中数 ${hits.length} 超过 maxHits`);
    const top = hits[0];
    assert.equal(hitId(top), q.expect.top1, `${q.id}: top-1=${hitId(top)}，期望 ${q.expect.top1}`);
    const match = hitMatch(top);
    assert.ok(match, `${q.id}: top-1 缺 match/canonical 字段（T3 排序不可验证）`);
    if (q.expect.match) assert.equal(match, q.expect.match, `${q.id}: match=${match}，期望 ${q.expect.match}`);
    if (q.expect.matchNot) {
      assert.ok(!q.expect.matchNot.includes(match), `${q.id}: 子序列命中不得报 ${match}（CONTRACT §4.4）`);
    }
    checked.push(`${q.id}=${hitId(top)}/${match}`);
  }
  // 至少一条 exact_canonical（同长度整段）与一条非 canonical（子序列）
  assert.ok(checked.some((s) => s.endsWith('/exact_canonical')), '没有一条 exact_canonical 命中');
  assert.ok(checked.some((s) => s.endsWith('/approximate')), '没有一条子序列 approximate 命中');
});

test('T6 引用 fail-closed：synthetic 命中无书页 cite，且 cite 只能是 locator 机器形式', async () => {
  const index = await box.open();
  const bookCite = /\[\[[^#\]\s]+#p\d+\]\]/;
  const displayCite = /\b[a-z0-9_]+ p\.\d+/i;

  let syntheticExamples = 0;
  for (const id of ids) {
    const source = readSource(id);
    const g = index.getExample(id);
    assert.ok(g, `getExample(${id}) 返回空`);
    assert.equal(source.slug ?? null, null, `${id}: 本轮合成例子 source.slug 必须为 null`);
    assert.equal(g.synthetic, true, `${id}: getExample.synthetic 必须为 true`);
    const citeText = g.cite?.text ?? (typeof g.cite === 'string' ? g.cite : null);
    assert.equal(citeText, null, `${id}: 合成例子不得带 cite.text，实为 ${JSON.stringify(citeText)}`);
    syntheticExamples++;
  }
  assert.ok(syntheticExamples > 0, '语料中没有 synthetic 例子，引用门未覆盖');

  const search = await importCore('src/core/search.mjs');
  const queries = readGolden().map((q) => toMidi(q.bass));
  for (const id of ids) {
    const evs = index.getAllEventsForExample(id);
    if (Array.isArray(evs) && evs.length) queries.push(evs.map((e) => e.midi));
  }

  let hitCount = 0;
  for (const q of queries) {
    const hits = asHits(search.searchBass(index, { bass: q }, { maxHits: 10, includeSynthetic: true }));
    for (const hit of hits) {
      hitCount++;
      assert.equal(hit.synthetic, true, `${hitId(hit)}: 合成语料命中必须 synthetic=true`);
      const citeText = hitCiteText(hit);
      assert.equal(citeText, null, `${hitId(hit)}: synthetic 命中不得带 cite.text=${JSON.stringify(citeText)}`);
      if (citeText) {
        assert.ok(!bookCite.test(citeText), `${hitId(hit)}: synthetic 命中出现 [[slug#pN]]`);
        assert.ok(!displayCite.test(citeText), `${hitId(hit)}: synthetic 命中出现展示形式书页引用`);
      }
    }
  }
  assert.ok(hitCount > 0, '引用门没有走到任何命中');
});

test('T3b/T7 counterpoint：positions 长度=查询长度；零样本位置进 insufficient 且不虚构', async () => {
  const search = await importCore('src/core/search.mjs');
  assert.equal(typeof search.counterpointAt, 'function', 'search.mjs 未导出 counterpointAt（CONTRACT §4.8）');
  const index = await box.open();

  const contractBass = 'G3 B3 C4 D4 E4 F4 G4'.split(' ').map(parsePitchName);
  const cp = search.counterpointAt(index, { bass: contractBass });
  assert.ok(Array.isArray(cp?.positions), 'counterpoint 输出缺 positions 数组');
  assert.equal(cp.positions.length, contractBass.length, 'positions 长度必须等于查询长度');
  assert.ok(Array.isArray(cp.insufficient), 'counterpoint 输出缺 insufficient 数组');
  const hasSamples = (pos) =>
    (Array.isArray(pos.intervals) && pos.intervals.length > 0) ||
    (Array.isArray(pos.figures) && pos.figures.length > 0) ||
    (Array.isArray(pos.motions) && pos.motions.length > 0);
  const insuff = new Set(cp.insufficient.map((x) => x.q_index));
  for (const pos of cp.positions) {
    assert.ok(Number.isInteger(pos.q_index) && pos.q_index >= 0 && pos.q_index < contractBass.length);
    if (!hasSamples(pos)) assert.ok(insuff.has(pos.q_index), `位置 ${pos.q_index} 无样本却不在 insufficient`);
    if (hasSamples(pos)) assert.ok(!insuff.has(pos.q_index), `位置 ${pos.q_index} 有样本却同时在 insufficient`);
    for (const iv of pos.intervals ?? []) {
      assert.ok(iv.semitones >= 0 && iv.semitones <= 11, `位置 ${pos.q_index} semitones 越界`);
      assert.ok(typeof iv.consonance === 'string' && iv.consonance.length > 0, 'interval 缺 consonance');
    }
  }

  // 全部位置无样本的查询：必须逐位置 insufficient，且不产生任何音程
  const absent = ['C2', 'F#2', 'D#2', 'A#1'].map(parsePitchName);
  const cp2 = search.counterpointAt(index, { bass: absent });
  assert.equal(cp2.positions.length, absent.length, 'absent 查询 positions 长度必须等于查询长度');
  assert.equal(cp2.insufficient.length, absent.length, 'absent 查询每个位置都应进 insufficient');
  for (const pos of cp2.positions) {
    assert.ok(!hasSamples(pos), `absent 查询位置 ${pos.q_index} 编造了样本`);
  }
});

test('G8 SQL 负例：figure_kind 双 CHECK 与 E_CITE_NO_SLUG 触发器拒绝非法写入', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'partimento-e2e-sql-'));
  const dbPath = path.join(tmp, 'corpus.sqlite');
  try {
    fs.copyFileSync(box.dbPath, dbPath);
    const db = new DatabaseSync(dbPath);
    try {
      const source = db.prepare('SELECT source_id FROM source WHERE slug IS NULL LIMIT 1').get();
      assert.ok(source, 'DB 中没有 slug IS NULL 的 source，无法验证 E_CITE_NO_SLUG');

      const expectReject = (label, re, fn) => {
        let err = null;
        try { fn(); } catch (e) { err = e; }
        assert.ok(err, `${label}: 非法写入未被拒绝`);
        assert.match(String(err.message), re, `${label}: 错误信息不匹配：${err.message}`);
      };

      expectReject('E_CITE_NO_SLUG', /E_CITE_NO_SLUG/, () =>
        db.prepare(`INSERT INTO locator (locator_id, source_id, kind, slug, book_page, resolve_state)
                    VALUES ('qa_neg_loc', ?, 'book_page', 'fake', 1, 'ok')`).run(source.source_id));

      const insertBass = (id, figure, kind) => db.prepare(`
        INSERT INTO bass_event
          (bass_event_id, score_id, seq, measure_idx, beat_in_bar, onset_q, dur_q, note_id, midi,
           local_tonic_pc, mode, degree, interval_semi, interval_dia, direction,
           metric_weight, metric_bucket, moto, figure, figure_kind, figure_extended,
           figures_within_json, cadence_context, clef, canonical_key_strict, canonical_key_loose)
        SELECT ?, score_id, ?, measure_idx, beat_in_bar, onset_q, dur_q, note_id, midi,
               local_tonic_pc, mode, degree, interval_semi, interval_dia, direction,
               metric_weight, metric_bucket, moto, ?, ?, 0,
               '[]', NULL, clef, canonical_key_strict, canonical_key_loose
        FROM bass_event LIMIT 1`).run(id, 900000 + Math.floor(Math.random() * 1000), figure, kind);

      expectReject('absent + figure=4', /CHECK|constraint/i, () => insertBass('qa_neg_absent', '4', 'absent'));
      expectReject('placeholder + figure=NULL', /CHECK|constraint/i, () => insertBass('qa_neg_placeholder', null, 'placeholder'));
      expectReject('single + figure=NULL', /CHECK|constraint/i, () => insertBass('qa_neg_single', null, 'single'));

      // 正例对照：合法三态之一应可插入
      db.prepare(`
        INSERT INTO bass_event
          (bass_event_id, score_id, seq, measure_idx, beat_in_bar, onset_q, dur_q, note_id, midi,
           local_tonic_pc, mode, degree, interval_semi, interval_dia, direction,
           metric_weight, metric_bucket, moto, figure, figure_kind, figure_extended,
           figures_within_json, cadence_context, clef, canonical_key_strict, canonical_key_loose)
        SELECT 'qa_pos_absent', score_id, 900001, measure_idx, beat_in_bar, onset_q, dur_q, note_id, midi,
               local_tonic_pc, mode, degree, interval_semi, interval_dia, direction,
               metric_weight, metric_bucket, moto, NULL, 'absent', 0,
               '[]', NULL, clef, canonical_key_strict, canonical_key_loose
        FROM bass_event LIMIT 1`).run();
    } finally {
      db.close();
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('T6c pending 登记：registry 形状正确，登记文件不会被检索命中，结束后清理', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'partimento-e2e-pending-'));
  const pdf = path.join(tmp, 'x.pdf');
  const pendingDir = path.join(tmp, 'pending');
  const dbPath = path.join(tmp, 'corpus.sqlite');
  fs.mkdirSync(pendingDir);
  fs.writeFileSync(pdf, 'x');
  // 不在真实 corpus/pending 或 data/corpus.sqlite 上做登记（端到端测试须可重复、无残留）。
  const hasDb = exists(DATA_DB);
  if (hasDb) fs.copyFileSync(DATA_DB, dbPath);
  const baseArgs = ['--pending-dir', pendingDir];
  if (hasDb) baseArgs.push('--db', dbPath);
  try {
    const add = runCli([...baseArgs, 'pending', 'add', '--kind', 'pdf', '--path', pdf, '--title', 'e2e 试登记']);
    assert.equal(add.status, 0, `pending add 失败：${failureText(add)}`);
    const afterFiles = fs.readdirSync(pendingDir).filter((f) => /^pend_.*\.json$/.test(f));
    assert.equal(afterFiles.length, 1, `pending add 应新增 1 个文件，实为 ${afterFiles.length}`);
    const created = afterFiles[0];

    const file = JSON.parse(fs.readFileSync(path.join(pendingDir, created), 'utf8'));
    assert.equal(file.kind, 'pdf');
    assert.equal(file.status, 'pending_omr');
    assert.equal(path.resolve(file.path), path.resolve(pdf));
    assert.equal(file.slug ?? null, null);

    const list = runCli([...baseArgs, 'pending', 'list']);
    assert.equal(list.status, 0, `pending list 失败：${failureText(list)}`);
    assert.match(list.stdout, /pend_/i);

    if (hasDb) {
      const store = await importCore('src/core/store.mjs');
      const index = await store.openIndex({ dbPath, readonly: true });
      try {
        assert.ok(index.health().pending >= 1, 'pending add 后 health.pending 未反映登记');
        const search = await importCore('src/core/search.mjs');
        const hits = asHits(search.searchBass(index, { bass: toMidi('C3 D3 E3 F3 G3 A3 B3 C4'.split(' ')) }, { maxHits: 10, includeSynthetic: true }));
        const hitIds = hits.map(hitId).filter(Boolean);
        assert.ok(hitIds.every((id) => !/^pend_/.test(String(id))), `检索结果包含 pending id：${hitIds.join(',')}`);
        assert.ok(hitIds.every((id) => ids.includes(String(id))), `检索结果含非例子包 id：${hitIds.join(',')}`);
      } finally {
        try { index.close(); } catch { /* noop */ }
      }
    } else {
      t.diagnostic('data/corpus.sqlite 不存在，health/search 的 pending 断言由 scripts/accept.mjs G9 覆盖');
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('T4b 跨层 slice 一致：DB 总数 = getExample slicesByEvent 展开数（8）；includeSlices 不丢/不输出', async () => {
  const index = await box.open();
  try {
    const health = index.health();
    const expectedPerExample = {
      nc01_rule_octave_c: 0,
      nc02_rule_octave_a: 0,
      nc03_suspension_4_3: 3,
      nc04_fifth_six_asc: 0,
      nc05_passing_merge: 0,
      nc06_imitation: 2,
      nc07_clef_change: 3,
    };
    assert.deepEqual(Object.keys(expectedPerExample).sort(), [...ids].sort(), '例子 id 与 fixture 矩阵不符');

    let total = 0;
    const perExample = {};
    for (const id of ids) {
      const pack = index.getExample(id);
      assert.ok(pack, `${id}: getExample 返回空`);
      assert.ok(pack.slicesByEvent instanceof Map, `${id}: slicesByEvent 不是 Map`);
      let n = 0;
      for (const arr of pack.slicesByEvent.values()) {
        assert.ok(Array.isArray(arr), `${id}: slicesByEvent 的 value 不是数组`);
        n += arr.length;
      }
      perExample[id] = n;
      total += n;
    }
    assert.equal(health.slices, 8, `DB slice 总数 ${health.slices}，期望 8`);
    assert.equal(total, health.slices, `getExample 展开 slice 总数 ${total} ≠ DB health.slices ${health.slices}`);
    assert.deepEqual(perExample, expectedPerExample, '逐例 slice 分布与 build 统计不符');

    const json = await importCore('src/host/json.mjs');
    assert.equal(typeof json.projectExample, 'function', 'src/host/json.mjs 未导出 projectExample');
    for (const id of ids) {
      const pack = index.getExample(id);
      const withSlices = json.projectExample(pack, { includeSlices: true, fallbackId: id });
      assert.ok(withSlices.slicesByEvent && typeof withSlices.slicesByEvent === 'object' && !Array.isArray(withSlices.slicesByEvent),
        `${id}: includeSlices=true 丢失 slicesByEvent`);
      let projected = 0;
      for (const arr of Object.values(withSlices.slicesByEvent)) {
        assert.ok(Array.isArray(arr), `${id}: 投影后 slicesByEvent 值不是数组`);
        projected += arr.length;
      }
      assert.equal(projected, perExample[id], `${id}: includeSlices=true 丢 slice（投影 ${projected} ≠ core ${perExample[id]}）`);
      assert.deepEqual(withSlices.events.map((e) => e.seq), pack.events.map((e) => e.seq), `${id}: includeSlices=true 丢 bass_event`);

      const withoutSlices = json.projectExample(pack, { includeSlices: false, fallbackId: id });
      assert.ok(!('slicesByEvent' in withoutSlices), `${id}: includeSlices=false 仍输出 slicesByEvent`);
      assert.deepEqual(withoutSlices.events.map((e) => e.seq), pack.events.map((e) => e.seq), `${id}: includeSlices=false 丢 bass_event`);
    }
  } finally {
    try { index.close(); } catch { /* noop */ }
  }
});
