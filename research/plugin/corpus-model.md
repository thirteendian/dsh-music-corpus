# partimento 语料层：可建库 schema 与 5 个 MVP 交互

> 依据：真实库 `/Users/yuxuan/KnowledgeButler/baroque`（`index.sqlite` 332MB，2026-11-30 只读实测）+ 旧会话 s7115 的 `FEASIBILITY_CODE_V1.md`（`/tmp/dsh-sess/s7115.jsonl`）。
> 本文只写本文件；未改库、未改 `~/.dsh`、未读被 TCC 拒的目录。数字均给复核命令（§7）。
## 0 结论

文本层已建好：64 doc / 9,841 页 / 19.6M 字符 / 20,374 chunk / 20,374 条 1024d 向量，`doc_id` 与 `chunk.uid` 都稳定；谱例层是 0——**6,935 条 `🎼` 锚点目前只是 chunk 文本里的行**，L2 低音事件 0 行、L3 卡片 0 张、MusicXML 0 个。
所以插件的活不是"再建一个知识库"，而是**补谱例层、挂到已有文本层上**——锚点正则已实测 6,935/6,935 可解析出 label/title/书页/PDF 页。
## 1 语料清单（实测）

| 集合 | 数量 | 说明 |
|---|---|---|
| `originals/*.pdf` | 62 | 41 本编号书（B01–B41）+ 21 份规则小册；最大 148MB |
| `sources/*.md` | 41 | OCR 正文，front-matter：`slug/author/year/source_pdf/pdf_pages/book_pages/page_offset` |
| `extracted/*.md` | 21 | 规则册独立转录，`〔p.N〕` 标书页 |
| `doc` 行 | 64 | 41 书 + 21 规则册 + `catalogue`(9.5K 字符) + `partimento_org`(52K) |
| `chunk` 行 | 20,374 | 20.85M 字符；337 行 `page` 为空（封面/前言），其余 `page` = **书页** |
| `vec` / `chunk_trgm` / `note` | 20,374 / 20,374 / 0 | bge-m3 1024d 全量已向量化 |
| 谱例锚点 | 6,935 | 分布在 47 个 doc；另 111 个 `🎼` 在前言"阅读约定"里，非真锚点 |

41 本 md 书：partimento_art(2012) gjerdingen_galant_2007 baragwanath_solfeggio_2020 ijzerman_harmony_2019 compendium_zh(2018 中译汇编)
counterpoint_partimento_2015 didattica_partimento_2020 improvisation_renaissance_2015 gauldin_16c_counterpoint_2013 jeppesen_counterpoint_1992
jeppesen_palestrina_2012 schubert_modal_2007 schubert_improvising_2015 falsobordone_bradshaw_1978 hexachords_pike_1998 gregorian_melodic_function
musical_improvisation_baroque_2019 heinichen_basso_continuo_2012 charpentier_treatise_2020 gasparini_practical_harmonist_1963 handel_continuo_1990
handel_zh(2011) nuti_basso_continuo_2007 basse_continue_bourmayan_1993 bach_precepts_1994 leo_schule_aerts_2023 paisiello_partimenti_2022
paisiello_regole_2008 manfredini_regole_2013 improvvisazione_santucci_1982 guido_historical_improvisation_2017 renwick_langloz_2001
rudimenti_vignali_2021 solfeggiare_guide williams_acciaccatura_1968 frbc200_v1…v6（Saint-Arroman 编，百科六卷）

21 份规则册：durante_regole insanguine_rules fenaroli_book3 fenaroli_realizations lorenzini_regs guglielmi_1756 paisiello_regole_1782 rule_of_the_octave
sala_elementi_small the_method_1817 doll_regole_smaller beginners_guide cher_marches_part_11 fellerer_1934 schema_prototypes what_are_schemas who_was_who
books_to_read Bach-CPE Essay Serebrennikov-2009 reber_2nd_ed（`needs_ocr`，chars=0）。

锚点最多：gjerdingen 811 / schubert_modal 626 / partimento_art 613 / gauldin 483 / compendium_zh 403；零锚点 6 本：basse_continue_bourmayan_1993、heinichen_basso_continuo_2012、improvisation_renaissance_2015、paisiello_regole_2008、rudimenti_vignali_2021、catalogue。
6 本书 `page_map.csv` 书页列为空（partimento_art / gasparini / heinichen / ijzerman / renwick / rudimenti），换算须用 `meta_json.pdf.page_offset.raw` 公式。
## 2 存储决策：另建库 + 只读 ATTACH（不扩表）

**结论：谱例层放 `partimento.sqlite`，把 `index.sqlite` 以 `mode=ro` ATTACH 为 `kb`，用 `doc_id/slug/书页/chunk.uid` 做逻辑外键；不往 `index.sqlite` 加表。**
1. 它是**派生库**：kb-butler 口径"md 是唯一真相，索引可随时丢弃"，重建走 `DELETE FROM chunk` + 重插（`server/kb/db.py:735-745`、`ingest.py:303`）。`chunk.id` 是自增 rowid，重建后变；`FK→chunk.id` 的谱例会被级联删或错挂。只有 `doc.doc_id` 与 `chunk.uid`（内容指纹 `ck_`+sha256 前 24 位，`db.py:29-45`）跨重建稳定。
2. `schema_version/user_version/meta` 归 kb 迁移管（`_migrate_note_extensions` 会 `ALTER TABLE`），第三方加表会让它的迁移与 `doctor` 语义失真。
3. 谱例层有独立生命周期与备份价值（一例 3–5 分钟人工校订，不能随索引重建蒸发）。代价：跨库 JOIN 每连接需 ATTACH；实测两边都是毫秒级，书页正文走 `kb.chunk`、锚点走本地表。
## 3 DDL 草案（`partimento.sqlite`，`PRAGMA user_version=1`；已实测可执行）

```sql
CREATE TABLE sync(k TEXT PRIMARY KEY, v TEXT);   -- 水印：kb.doc 数 / 最大 updated_at / sources.json hash
CREATE TABLE book(                               -- MVP：可从 kb.doc + catalogue 重建
  doc_id TEXT PRIMARY KEY,                       -- = kb.doc.doc_id
  slug TEXT NOT NULL UNIQUE,                     -- 引用键，如 partimento_art
  title TEXT NOT NULL, author TEXT, year TEXT,
  kind TEXT,                                     -- book | rulebook | compendium
  pdf_pages INT, book_pages TEXT,                -- 如 '1-385'
  offset_kind TEXT, offset_raw TEXT,             -- spread|offset|unknown；'book_left = 2*pdf - 16'
  sha256 TEXT, anchors INT, synced_at TEXT);     -- sha256 = kb.doc.sha256，漂移检测
CREATE TABLE page(                               -- LATER：跳页用，锚点表不依赖它
  doc_id TEXT REFERENCES book(doc_id) ON DELETE CASCADE,
  page INT NOT NULL,                             -- 书页
  pdf_page INT, derived INT DEFAULT 0,           -- 1=公式推算，UI 标「推算」
  has_music INT DEFAULT 0, PRIMARY KEY(doc_id,page));
CREATE TABLE example(                            -- MVP 核心：从 chunk.text 抽出的谱例锚点
  example_id TEXT PRIMARY KEY,                   -- <slug>_p<book_page>_<label>，如 partimento_art_p135_ex_9_31
  doc_id TEXT NOT NULL REFERENCES book(doc_id) ON DELETE CASCADE,
  slug TEXT NOT NULL, label TEXT NOT NULL,       -- '谱例 Ex. 9.31' / '谱例 p478-i3'
  title TEXT,                                    -- 两条「｜」之间，可为空
  book_page INT NOT NULL, pdf_page INT,          -- 抄自锚点行，不是换算
  chunk_uid TEXT,                                -- kb.chunk.uid：溯源+回查整页
  status TEXT NOT NULL DEFAULT 'anchor',         -- anchor|transcribed|reviewed|published
  voice_count INT, has_figures INT,
  musicxml TEXT, render TEXT,                    -- 包内相对路径（LATER 才非空）
  canonical_key TEXT, source_json TEXT, drawn_by TEXT,
  UNIQUE(slug,book_page,label));                 -- (slug,label) 有 936 处重复，加页唯一

CREATE TABLE bass_event(                         -- LATER：需 MusicXML
  example_id TEXT REFERENCES example(example_id) ON DELETE CASCADE,
  idx INT NOT NULL, onset REAL, dur REAL, pitch INT,
  local_tonic INT, mode TEXT, degree INT,        -- 级数相对 local_tonic
  interval_semi INT, interval_dia INT, direction TEXT,
  metric_position REAL, metric_weight REAL, moto TEXT,
  figure TEXT, figure_type TEXT,                 -- NULL ≠ 5/3；none|interval|accidental|compound
  cadence_context TEXT, clef TEXT, passing INT DEFAULT 0,
  PRIMARY KEY(example_id,idx));

CREATE TABLE slice(                              -- LATER
  example_id TEXT NOT NULL, bass_idx INT NOT NULL, offset REAL NOT NULL,
  voice_id TEXT NOT NULL DEFAULT 'v1', pitch INT,
  interval_semi INT, interval_dia INT,           -- 16
  simple TEXT, quality TEXT,                     -- '10' / 'major'
  chordal_interval TEXT,                         -- '3'|'6'|'5'
  motion TEXT, consonance TEXT, dissonance_type TEXT,
  prep_idx INT, res_idx INT, texture INT,        -- 无同 voice 就 NULL，不猜
  PRIMARY KEY(example_id,bass_idx,voice_id,offset));

CREATE TABLE ngram(                              -- LATER：符号召回，不向量化
  token TEXT NOT NULL, example_id TEXT NOT NULL,
  start_idx INT NOT NULL, n INT NOT NULL,
  PRIMARY KEY(token,example_id,start_idx,n)) WITHOUT ROWID;

CREATE TABLE card(                               -- P1：先建表不填
  card_id TEXT PRIMARY KEY, title TEXT NOT NULL,  -- card_suspension_4_3_001
  type TEXT, status TEXT DEFAULT 'draft', confidence REAL,
  body TEXT NOT NULL,                            -- 唯一该向量化的东西
  tags_json TEXT, sources_json TEXT, stats_json TEXT, examples_json TEXT);

CREATE VIRTUAL TABLE card_fts USING fts5(        -- 中文用 jieba 预分词列；在线分词 388ms 不可用
  title, body_tok, tags, content='card', content_rowid='rowid', tokenize='unicode61');
CREATE TABLE card_vec(card_id TEXT PRIMARY KEY, dim INT, v BLOB, model TEXT);  -- 复用 bge-m3 1024d
```
## 4 字段语义（照抄旧契约，不再改）

- **引用**：`[[slug#pN]]`，展示 `slug p.N（PDF p.M）`。锚点行两头都有，故 `example` 页码是**抄来的**，不是算出来的。
- **锚点行**（`chunk.text`，实测）：`> 🎼 **谱例 <label>**｜<title>｜**书 p.N / PDF p.M**｜谱面未转写（<desc>）`。
- **低音是声部角色，不是最低音**：键盘织体上声部可短暂更低；`bass_voice` 人工指定，冲突标 `bass_conflict`。
- **`figure` 三态**：`NULL`（无数字）/ `"5/3"`（显式写）/ 不可用空串；`<extend>` 跨小节挂起始事件 + `figure_type='extend'`。
- **canonical key**：`sha1((pitch-local_tonic)%12, degree, int(dur*4), round(metric_position,3))`；精确组 `octave_free=False`+含时值，近似组 `octave_free=True`+只音级。阈值 τ=编辑距离 ≤ `max(2,0.15*len)`。sha1 只做分组/缓存，**相似检索靠 n-gram**。
- **n-gram token**：`(Δsemi,Δdia,metric_bucket)`，Δsemi∈[-12,12]、Δdia∈[-7,7]、bucket∈{0,1,2,3}；n=3–6。
- **不向量化**：低音序列、slice、figure、例子元数据、渲染图。**只向量化**卡片正文/README/书页段落——已由 `kb.chunk_fts`+`kb.chunk_trgm`+`kb.vec` 提供，插件不再自建。
- **检索分层**：① 结构化过滤（slug/page/status）② 符号（canonical 精确组→n-gram→对齐）③ 文本（unicode61 查意语/英语术语、trigram 查中文子串、vec 补"换说法"）④ RRF 只在文本层内融合，符号结果永不被向量结果压过。
## 5 五个 MVP 交互

**① 术语/规则速查** — 触发：侧边栏搜索框回车或 300ms 防抖。输入：自由文本（「4-3 挂留」「rule of the octave」）。
界面：结果卡（`slug p.N` + 命中句 + 书页/PDF 双页码徽标），点开整页正文。查询：`kb.chunk_fts` ∪ `kb.chunk_trgm` ∪ `kb.vec` → RRF(60) → top 8。
失败态：0 命中显示「库里没有」+ 3 个已索引近义词，**不补一段像引文的段落**。

**② 跨语言术语对照** — 触发：结果卡「找英文/中文对应」。输入：查询词 + 目标语言。
界面：左右两栏各 3 条，标 `via vec`/`via fts`；顶部提示"中文「八度规则」只到 2 本，英文到 17 本"。
查询：`kb.vec` 余弦 + `doc.title` CJK 判定过滤——向量层唯一硬价值。失败态：一侧 0 命中 → 「该语言语料没有对应表述」，不做机翻。

**③ 按书翻页看谱例** — 触发：书目下拉 + 书页输入 / 翻页按钮。输入：`(slug, book_page)`。
界面：页头（书名、书页、PDF 页、「跳到 PDF」走宿主 `kb_jump`）+ 本页全部谱例卡（label/title/状态徽标）+ 页正文。
查询：`example where doc_id=? and book_page=?` + `kb.chunk where doc_id=? and page=?`；PDF 页优先锚点自带值，缺则 `page` 表，再则公式并标「推算」。
失败态：该页无 chunk → 「该页未 OCR」（337 行 page 为空）；书页越 `book_pages` → 直接拒绝。

**④ 谱例清单/状态浏览** — 触发：书目行「谱例 N」。输入：slug + 可选状态过滤。
界面：按书页排序的虚拟列表（label、title、是否已转写），顶部「本章 613 例，已转写 0」，分页 50。
查询：`example where slug=? order by book_page`。失败态：零锚点 6 本 → 明说「该书未标谱例锚点」并给 OCR QA 分，**不返回空列表让人误以为没谱例**。

**⑤ 把当前页/谱例发给对话** — 触发：页头/谱例卡「发给对话」。输入：`(doc_id, book_page)` 或 `example_id`。
界面：预览将发送的 `[[slug#pN]]` + cite 对象，可编辑备注，确认后 `continueChat`。
查询：先 cite 自检（slug 在 `book`、page 在 `book_pages`、锚点存在）再拼 payload。失败态：cite 解析失败 → 按钮禁用并说明原因，**不发送、不降级成裸页码**。

（第 6 件「按低音行进查谱例」是产品主线，依赖 L2 事件表，见 §6；MVP-0 降级为在锚点 label/title 与同页正文匹配音名串，结果标 `insufficient`。）
## 6 数据缺口

**需用户提供/拍板**：① **MusicXML 0 个**（工作区无 `.musicxml/.mxl/.krn`）——需 Audiveris 5.11（未装；工作区有 `audiveris-master` 源码 62MB 未构建）+ MuseScore 4.5.2（已装，只能渲染不能 OMR）逐例人工 3–5 分钟，**首批 30 例选哪批要定**（建议 Furno dispositions + Remes Insanguine）。② **数字低音必须人工**（MuseScore `Ctrl+G`），OMR 不产 `<figured-bass>`，无捷径。③ **谱例裁图 0 张**——要出图需 PyMuPDF 渲染 + 谱表检测/切例；旧 `tools/staff_test.py`、`kbgen.py` 在 TCC 拒区，**必须重写**。④ **写权限**：`~/KnowledgeButler/baroque` 归 kb-butler，`partimento.sqlite` 放工作区 `data/` 还是 collection 目录需拍板（本文按放工作区、ATTACH 只读引用设计）。⑤ 是否公开发布（Audiveris AGPL、扫描件授权）。

**可直接继承**：62 PDF、64 doc/20,374 chunk 文本层与向量、`catalogue/page_map.csv`（9,129 行）、6,935 条锚点（正则重抽、幂等）、`doc.meta_json` 的 sha256 与 page_offset 公式。
**不可继承**（TCC 拒区且已被当前库取代）：`tools/kbgen.py`、`tools/staff_test.py`、`kb/notation_index.jsonl`、`EXAMPLES.md`、`data/*.sqlite`、旧 `kb.db`（111MB/31,635 chunk；其 41 本/8,771 页已被 64 doc/9,841 页覆盖，当前 chunk 更少更准）。
**必须重建**：L2 事件表（0 行）、L3 卡片（0 张）、L1 谱例图、`page` 表、`example.status` 流水线。
## 7 验收线

50 条真实查询 **P@5 ≥ 0.70、MRR ≥ 0.75**；引用可回查 **100%**（随机 50 条 cite 对书页）；lint 误报 <5%；MCP p95 <300ms；事件表覆盖 100%。新库：**6,935 条锚点 100% 可回查到 `chunk.uid`**；`book`/`example` 与 `index.sqlite` 的 `doc.sha256` 漂移为 0（打开自检，不一致 → `E_DB_STALE` 且不出答案）。
复核：`sqlite3 -readonly index.sqlite "select count(*) from chunk where text like '%🎼%'"` → 4,589；锚点正则命中 6,935。
