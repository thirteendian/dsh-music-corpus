# partimento 语料层 v3：provenance 优先的数据模型

> 提案，DDL 已实测（§6）。演进 `PLAN.md` §3 九表 + `research/v2/system-model.md` §9。产物：`/tmp/dm3/schema.sql`（17 表 5 视图）、`fixtures.sql`、`migrate.sql`、`test.sqlite`。
> 实机与任务书不符：`node --version` = **v25.5.0**，`node:sqlite` 内建 SQLite **3.51.2**（不是 Node 24 / 3.53）；json1、窗口函数、FTS5、部分唯一索引、表达式索引均可用。

## 0. 为什么改：书页不是主键，来源是

v2 的坐标轴是「一次锚定 = `(slug, book_page, label)`」，但谱例实际来自你手动截图、MuseScore 手打、将来的 MusicXML/MIDI/solfeggio，书只是来源之一。v3 把**来源**与**原子证据**分开：任何一条音符都要能回答「从哪个文件来（provenance）、属于哪次解析（run）、被哪条引用串钉住（locator）」；书页降格为 `asset.kind='book_page'`，一种 asset 而非坐标轴。

## 1. 实体清单（17 表 + 5 视图）

| 表 | 职责 | 决定性列 |
|---|---|---|
| `source` | 一本书/一个网页/一批截图/一个 MuseScore/MIDI/solfeggio | `slug`(UNIQUE，老引用沿用)、`kind`、`trust`∈primary_source/secondary/user_transcription/ai_omr、`page_kind`∈printed/synthetic/none、`kb_doc_id` |
| `asset` | 一个具体文件或一页，provenance 最小单位 | `asset_id`（沿用 v2 `example_id`，前端深链不失效）、`dedupe_key`(UNIQUE)、`kind`∈book_page/page_crop/web_image/score_file/render_png/audio/annotation_layer、`path/sha256/page_no/pdf_page/bbox_json/derived_from/status` |
| `locator` | 所有引用串的唯一落点 + 解析结果（钉死） | `text`(UNIQUE)、`scheme`∈book_page/asset/asset_bar/asset_event/asset_span、`score_id/bass_run_id/note_uid/part_idx/voice`、`resolve_state`∈ok/pending/stale/missing |
| `score` | 一份解析产物（一个 asset 可有多份，`is_primary` 供引用） | `parser`、`bar_numbering`∈notated/omr_derived/synthetic/none、`transpose_semi`（记 OMR 系统性 −2 半音，只记录不改源）、`content_sha`(= run.input_hash) |
| `part` | 声部容器（低音/持续/旋律/solfeggio） | `idx`、`role`∈bass/continuo/melody/solfeggio_melody/inner |
| `measure` | 小节表，#b 的落点 | `PK(score_id,bar)`、`onset_q`、`xml_number`（弱起 0、a/b）、`bar_conf` |
| `note_event` | 多声部音符事件 | `note_uid`(UNIQUE 内容指纹)、`voice_seq`（`#e<N>` 落点）、`onset_q/dur_q/pitch/midi/tie_*/bar/beat` |
| `analysis_run` | 引擎版本 + 参数 + 统计 | `params_hash`+`input_hash` 的**部分**唯一索引防重跑 |
| `bass_event` | 低音派生（物化，见 §4） | `PK(run_id,bass_seq)`、`degree/interval/motion_token/figure` |
| `pattern` | 型（音型/序列/RO/终止/图式/对位规则/solfeggio 公式/数字） | `kind` 9 值、`spec_json`+`spec_schema_json`、`origin`、`defined_by_locator_id` |
| `occurrence` | 型在某谱上的一次命中 | `run_id/score_id/pattern_id/start_locator_id/end_locator_id/confidence/payload_json/parent_occ_id` |
| `annotation` | 人对任一 span 的标注 | `locator_id`、`kind`∈figure/cadence_call/solfeggio_syllable/hand_position/omr_error/…、`author` |
| `observation` + `observation_item` | 一次可重跑的计数，及其被数到的每个 occurrence | `filter_json`（权威）、`n_denominator/n_numerator`、`corpus_snapshot`、`builder_version`；item 主键 `(obs_id,role,ref_kind,ref_id)`，role∈numerator/denominator/counter_example |
| `hypothesis` + `evidence` | 可证伪的断言，及其支持/反驳证据 | `statement`、`predicts_json`、`test_spec_json`、`result_json`、`status`∈open/supported/refuted/inconclusive/superseded、`raised_by_locator_id`；evidence 的 `stance`∈supports/refutes/neutral、`kind`∈solfeggio/source_passage/counter_example/…、`locator_id` 可指 span |

**v2 九表的去向**：`book→source`；`example→asset(kind=page_crop)`；`bass_event` 保留但版本化；`motion/sequence/cadence/ro_span` 四表**合并**为 `pattern+occurrence`（共同形状是「一类型 + 若干命中 + 各自 payload」，分表会逼出四套重复的 start/end/confidence，且图式嵌套要跨表外键）；`coverage` 降级为视图（它本来就是派生量，落表只会与 occurrence 不一致）；`job` 原样。
**五个视图**：`v_bass_current`（每谱最新 ok run 的低音）、`v_coverage`（未被任何 occurrence 覆盖的音=缺口）、`v_cadence`（把 `units_on_dominant`/`approach` 从 payload_json 提升成列）、`v_voice`（替代 v2 的 voice 表）、`v_backlink`（locator→asset 反查）。

## 2. 引用语法与落位

| 语法 | 指向 | locator.scheme | 落位字段 |
|---|---|---|---|
| `[[partimento_art#p.135]]` | 书页 | `book_page` | `source_slug`+`page_no`，解析到 `dedupe_key='page:<slug>:135'` |
| `asset://<id>` | 整图/整文件 | `asset` | `asset_id` |
| `asset://<id>#b12` / `#b12-18` | 小节（区间） | `asset_bar` / `asset_span` | `bar` / `bar_end` → `measure`(score_id,bar) |
| `asset://<id>#e5` | 该 asset 的低音声部第 5 事件 | `asset_event` | `event_seq`→`note_event.voice_seq`，`voice` 取 role∈bass/continuo 的 part（无则 part_idx=1） |
| `asset://<id>#v2.e5` | 指定声部 | `asset_event` | `voice_label`='2' + `event_seq` |
| `asset://<id>#e5@run_abc` | 冻结到某次 run 的派生 | `asset_event` | `bass_run_id`，此后格式再变也不漂 |

解析规则：串越长越具体，先按 `#` 后按 `@` 切分；`asset://` 后到 `#`/`@` 之间是 `asset_id`。**语法只做寻址，语义钉在 `locator` 行上**：解析成功即写回 `score_id/part_idx/voice/note_uid` 与 `resolve_state='ok'`，此后下游一律读 locator、不再解析字符串。解析失败不报错，落 `pending`（`asset` 存在但没 score）或 `missing`（asset 不存在），前端渲染成灰色链接——未解析的引用仍是数据。

## 3. 迁移：`example` → `asset` + `source`

| 映射 | 规则 | 结果 id |
|---|---|---|
| `v2.book` | 一行 → 一行 `source`；`kind` P→book、R→rulebook、M→compendium；`slug` 原样 | `src_<slug>` |
| 引用页 | 每个被 example 引用的 `(slug,book_page)` → 一条 `asset(kind=book_page)` | `page_<slug>_<p>`，`dedupe_key='page:<slug>:<p>'` |
| `v2.example` | 一行 → 一条 `asset(kind=page_crop)`，**`asset_id` 沿用 v2 `example_id`** | `partimento_art_p135_ex_9_31` |
| `v2.bass_event` | 先造 `score('sc_'||example_id, parser='migrated-v2')`+`part(bass)`+`note_event`（`voice_seq=idx`），再造一条 `analysis_run` 与 `bass_event` | `run_mig_sc_<example_id>` |
| 老 `[[slug#p.N]]` | 预生成 locator 行，直接 `resolve_state='ok'` 指到 page asset | 文本不变 |
| 丢弃 | `bass_event.passing`、`cadence_context`（v3 由 analyzer 从音程+节拍重算/由 occurrence 承载）、`metric_position`（不是小节号，见下） | — |

```sql
-- 三个关键步（完整版 /tmp/dm3/migrate.sql，幂等，每步 NOT EXISTS 为界）
INSERT INTO source (source_id, slug, kind, title, author, year, page_kind, kb_doc_id, page_offset_rule, trust)
SELECT 'src_'||b.slug, b.slug,
       CASE WHEN b.kind IN ('R','rulebook') THEN 'rulebook' WHEN b.kind IN ('M','compendium') THEN 'compendium' ELSE 'book' END,
       b.title, b.author, b.year,
       CASE WHEN b.kind IN ('R','rulebook') OR b.offset_kind IN ('unknown','none','') THEN 'synthetic' ELSE 'printed' END,
       b.doc_id, b.offset_raw, 'primary_source'
FROM v2.book b WHERE NOT EXISTS (SELECT 1 FROM source s WHERE s.slug=b.slug);

INSERT INTO asset (asset_id, source_id, kind, dedupe_key, path, page_no, pdf_page, bbox_json, derived_from, captured_by, status)
SELECT e.example_id, 'src_'||e.slug, 'page_crop', 'crop:'||e.slug||':'||e.book_page||':'||e.label,
       e.render, e.book_page, e.pdf_page, '['||e.bbox||']', 'page_'||e.slug||'_'||e.book_page, 'import', 'raw'
FROM v2.example e WHERE NOT EXISTS (SELECT 1 FROM asset a WHERE a.asset_id=e.example_id);

INSERT INTO locator (text, scheme, source_slug, asset_id, page_no, resolved_at, resolve_state)
SELECT '[['||s.slug||'#p.'||a.page_no||']]', 'book_page', s.slug, a.asset_id, a.page_no, datetime('now'), 'ok'
FROM asset a JOIN source s USING(source_id) WHERE a.kind='book_page'
  AND NOT EXISTS (SELECT 1 FROM locator l WHERE l.text='[['||s.slug||'#p.'||a.page_no||']]');
```

**已知缺口**：v2 没有小节号，`metric_position` 是例内拍位不是小节号——所以迁移来的 score 写 `bar_numbering='none'`、`bar` 留空，`#b<bar>` 对它们暂不可用，重解析填了 `measure` 才生效。别在小节号上编造。

## 4. 多声部：`note_event` 与 `bass_event`

`note_event` 最小列 = `part_idx`(part 的 idx) / `voice`(MusicXML `<voice>`) / `staff`(跨谱表声部必须分开) / `onset_q`(全分音符单位，避免浮点拍) / `dur_q` / `pitch`('C#4') / `midi` / `tie_start` / `tie_stop` / `bar` / `beat` + 两个序号：`seq`（每 score 全局，内部排序）、`voice_seq`（每 `(part,voice)` 稠密 1..N，**`#e<N>` 就落在这里**）。同 `onset_q` 多行即和弦/多声部；`UNIQUE(score_id,part_idx,voice,voice_seq)` 保证引用不歧义。

**`bass_event` 是物化表，不是视图**。理由三条：① 它是引用落点（`#e5` 解析成 `bass_seq`），视图会随 run 的参数（调式/调号推断）漂移，导致同一串今天指 C3、明天指 B♭3；② n-gram/音型检索要按 `(score_id,bass_seq)` 索引，视图每次聚合 6,866 页的事件代价不可接受；③ 版本化本身有价值——`PK(run_id,bass_seq)` 让你能对比两版 analyzer 的派生差异。代价是必须记住「只查 `v_bass_current`」，别直接读表（会读到旧 run）。实测 `bass_seq` 与低音声部 `voice_seq` 一致 11/11。

## 5. 观测与假设：把一句话固化成可重跑查询

`observation.filter_json` 是唯一权威（含语料范围 `sources/asset_kinds/date_range`、阈值 `conf_min`、时间窗 `within_bars`）；`sql_text` **只是审计副本，永不执行**——执行由 `builder_version` 对应的 builder 从 filter_json 重新生成。`corpus_snapshot` 记生成时刻的语料指纹：语料是活的，昨天的 N=2 今天可能 N=3，没有快照就没法判断「变了」还是「算错了」。`observation_item` 存被数到的每个 `occ_id`，所以卡片上每个数字都能点回谱例。`hypothesis` 用 `predicts_json`+`test_spec_json` 说清「什么样算支持」，`status` 只由 evidence 汇总决定，不由单条观测决定。

「在 X 过滤下，模式 P 出现 N 次、其中 M 次后接终止式」= 一条 CTE 查询（`/tmp/dm3/q.mjs` Q5 实跑）：

```sql
WITH p AS (SELECT o.occ_id, o.score_id, o.end_q FROM occurrence o JOIN pattern pt USING(pattern_id)
           WHERE pt.kind='schema' AND pt.code='prinner' AND o.confidence>=0.7),
     c AS (SELECT o.score_id, o.onset_q FROM occurrence o JOIN pattern pt USING(pattern_id)
           WHERE pt.kind='cadence')
SELECT (SELECT count(*) FROM p) AS n_denominator,
       (SELECT count(*) FROM p x WHERE EXISTS (SELECT 1 FROM c
          WHERE c.score_id=x.score_id AND c.onset_q>=x.end_q AND c.onset_q<=x.end_q+4)) AS n_numerator;
```

## 6. 实测（本机真跑，关键输出原样）

```console
$ cd /tmp/dm3 && node q.mjs 2>&1 | grep -v -e Experimental -e trace-warnings
Q1 表/视图 {"t":17,"v":5}
Q2 #e5 解析 [{"text":"asset://a_scarlatti_k1#e5","pitch":"C3","midi":48,"bar":5,"voice_seq":5,"onset_q":16}]
Q3 多声部 [{"part_idx":1,"voice":1,"staff":1,"n_events":11,"t1":44},{"part_idx":2,"voice":1,"staff":1,"n_events":5,"t1":28}]
Q4 书页引用 [{"text":"[[partimento_art#p.135]]","asset_id":"page_partimento_art_135","page_no":135,"pdf_page":160}]
Q5 观测 N/M {"n_denominator":2,"n_numerator":1}
Q6 覆盖率缺口 [{"bass_seq":11,"bar":11,"midi":48}]
Q7 低音序一致性 {"bass_rows":11,"agree":11}
Q8 外键 []
Q9 幂等键 拦住: UNIQUE constraint failed: analysis_run.score_id, analysis_run.engine, analysis_run.engine_version, analysis_run.params_hash, analysis_run.input_hash
# 脚本另输出 Q10 v_cadence（semplice/1/step）与 Q11 observation_item 三条，此处从略
```

迁移演练：`node m.mjs`（造 v2 旧库 → 建 v3 → `migrate.sql` → 体检）输出 `M10 计数 {"src":2,"ast":5,"loc":5,"sc":1,"ne":4,"run":1,"be":4}`、`M7 老引用解析 …page_no:135,pdf_page:160`、`M8 外键 []`、`M11 重跑后计数` 与 M10 完全一致（迁移幂等）。夹具里 `#e5` 命中 C3/bar5、Prinner 后接终止式 N=2/M=1、bar11 那条 C3 落进 `v_coverage.occ_id IS NULL`——三处都是预期值。

## 7. 插件 API 形状（`/api/music-corpus`，读/观/验三视图）
| 视图 | Method + Path | 用途 | 返回形状 |
|---|---|---|---|
| 读 | `GET /sources?kind=` | 书架（书/网页/截图批/MuseScore） | `{ok,data:{sources:[{slug,kind,title,page_kind,n_assets}],total}}` |
| 读 | `GET /assets?source=&kind=&q=` | 证据检索 | `{ok,data:{assets:[{asset_id,kind,page_no,thumb,n_crops}],total}}` |
| 读 | `GET /assets/:id` | 一张图/一页：派生 score、标注、命中 | `{ok,data:{asset,source,derived_from,children,score,annotations,occurrences}}` |
| 读 | `GET /scores/:id/events?parts=&bars=` | 多声部事件表（含每声部 `voice_seq`），可指 `#v2.e5` | `{ok,data:{score,parts:[{idx,role,voices:[{voice,n_events}]}],events:[{uid,part_idx,voice,voice_seq,onset_q,dur_q,pitch,bar,beat}]}}` |
| 读 | `GET /scores/:id/bass` | 低音派生（只走 `v_bass_current`） | `{ok,data:{run_id,events:[{bass_seq,midi,bar,degree,interval,motion_token,figure}]}}` |
| 读 | `POST /resolve` | 引用串 → 定位（`[[…]]` 与 `asset://…` 同一入口） | `{ok,data:{text,scheme,asset_id,page_no,bar,event_seq,note_uid,state}}` |
| 观 | `POST /runs` | 起一次分析（幂等：同 hash 直接返回已有 run） | `{ok,data:{run_id,status,reused:true|false}}` |
| 观 | `GET /runs/:id` | run 状态与产物计数 | `{ok,data:{run,counts:{occurrences,n_by_pattern},coverage,log_tail}}` |
| 观 | `POST /observations` | 按 `filter_json` 计数，落 observation+items | `{ok,data:{obs_id,n_denominator,n_numerator,effect,ci,corpus_snapshot}}` |
| 验 | `GET /coverage?score_id=` | 哪些音没被解释（缺口的正面清单） | `{ok,data:{score_id,covered,uncovered:[{bass_seq,bar,midi}],ratio}}` |
| 验 | `POST /hypotheses/:id/test` | 用 filter 模板跑检验，写 result+evidence | `{ok,data:{hyp_id,status,result:{effect,n,verdict},evidence:[…]}}` |

写端点（`POST`）一律先过 `originAllowed(req)`（Host 为 127.0.0.1/localhost + Origin 同源，否则 403 `forbidden_origin`），响应统一 `{ok:true,data}` / `{ok:false,error:{code,message}}`，路由与 tool 都包在 `ctx.effect` 里返回清理函数。

## 8. 未决与已知风险

1. **`#e<N>` 的脆弱性**：`voice_seq` 依赖解析器的声部切分，你在 MuseScore 里合并/拆开声部或重跑 OMR，它整体错位；`locator` 虽钉了 `note_uid`，重解析后内容指纹也会变（音高/时值微调），大批引用成片变 `stale`，已写进笔记的字符串无法自动修。只能靠 `@<run_id>` 冻结 + 给 `stale` 引用出 diff 报告，消不掉。
2. 小节号同样不稳：弱起、反复记号、OMR 漏小节线会让 `#b12` 指向不同音乐，`bar_conf` 只有 measure 级一个数。
3. `corpus_snapshot` 只回答「语料变了」，不回答「哪条 occurrence 是新增的」；真可复现要 occurrence 级快照，v3 没做。图式置信度仍无校准依据（`system-model.md` §10 老问题），v3 只结构化，没让它变可信。
