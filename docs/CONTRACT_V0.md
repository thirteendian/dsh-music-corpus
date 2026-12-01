# Partimento Lens · CONTRACT v0（冻结）

- 版本：**v0.3**（2026-12-01 在 v0.2.1 上追加 UI 契约与两个只读端点；不改 V1 的存储、检索、工具与提示语义，见 `§11 变更记录` 与 `§12`）。配套计划：`../TEAM_DEVELOPMENT_PLAN_V1.md`。
- 效力：V1 的 6 个 owner 切片仍按 v0.2.1 语义执行；v0.3 的 UI 波次另按 `§12` 执行。**接口以本文为准**；本文与计划冲突时以本文为准；本文与自己代码冲突时以本文为准并改代码。
- 改动流程：改本文 → `§11 变更记录` 加一行 → 版本号递增（v0.2… / v0.3…）→ 通知全体 owner。**禁止**在未改本文的情况下"顺手改签名"。

---

## §0 术语

| 术语 | 含义 |
|---|---|
| 例子包 example pack | `corpus/examples/<example_id>/`（目录是交付物，DB 是查询层） |
| bass_event（低音事件） | 按低音 onset 切出的一个低音符号 + 其数字（`figure` 三态） |
| slice（上方音切片） | 某个 bass_event 存续期间、某个上方音在某个 offset 的**一条**记录（含与低音的音程） |
| hit | 一次检索命中的一个例子（含对齐与引用） |
| cite | 可复核出处，**只能来自 `locator` 表** |
| synthetic | 合成例子：`source.slug IS NULL`，结构上没有书页出处 |

---

## §1 不变量（INV1–INV7，代码 + SQL 双落实）

| ID | 不变量 | 落实位置 |
|---|---|---|
| **INV1** | 数字低音三态：`figure IS NULL` ⟺ `figure_kind='absent'`（谱上没数字）；空 `<figure/>` ⟺ `figure=''` + `figure_kind='placeholder'`（有框无数字）。**`figure` 永不表示默认 5/3。** | `bass_event` 双 CHECK（见 §3.2）；`figures.mjs classifyFigure` |
| **INV2** | 一切音关系由代码算：`bass_event.interval_semi/interval_dia/degree/metric_bucket`、`slice.interval_*/consonance/motion` 不允许手填；`doctor` 从 `note_event` 复算并因漂移报错 | `intervals.mjs`；`store.mjs doctor`；T6b |
| **INV3** | 引用只能来自 `locator`；`book_page` 类 locator 要求 `source.slug IS NOT NULL`（触发器强制）→ 合成例子**无法**产生 `[[slug#pN]]` | `trg_locator_book_needs_slug`；T6 |
| **INV4** | 每条 hit 必须二者其一：可解析 `cite.text`，或 `synthetic=true`；否则 `E_CITE_MISSING` | `search.mjs`；T6 |
| **INV5** | 调性必须人工给定（`source.json.key`），不做自动判定 | `events.mjs` 读取即用；无调性判定代码 |
| **INV6** | 不设 roman / function 主字段；`degree` + 有符号音程是唯一主表示 | §3.2 DDL 无 roman 列 |
| **INV7** | 检索是"低音序列对齐"，不是"范式命中"。`pattern`/`occurrence` 本轮不建表；任何输出不得声称"找到 prinner/cadence" | §8 系统提示；§7 输出模板；`doctor` 报 `pattern=0` |

---

## §2 数据形状

### §2.1 `source.json`（人写；builder **永不改写**）

```json
{
  "example_id": "nc03_suspension_4_3",
  "kind": "synthetic",
  "status": "synthetic",
  "title": "4-3 悬挂（合成）",
  "composer": null,
  "work": null,
  "slug": null,
  "page_no": null,
  "pdf_page": null,
  "anchor_label": null,
  "score_rel_path": "score.musicxml",
  "key": { "local_tonic_pc": 7, "mode": "major", "label": "G major" },
  "time": { "beats_per_bar": 4, "beat_type": 4 },
  "bass_voice": "P1.S1.V1",
  "features": ["4-3 suspension", "common-tone preparation", "figured-bass placeholder"],
  "rights": "synthetic — 本轮自造，无历史出处",
  "notes": "用于回归：4→3 悬挂 + 空 <figure/> + <extend/>"
}
```

| 字段 | 必填 | 说明 |
|---|---|---|
| `example_id` | ✔ | `^[a-z0-9][a-z0-9_]{2,40}$`，必须等于目录名 |
| `kind` | ✔ | `synthetic` \| `book` \| `pdf` \| `image` \| `mscz` |
| `status` | ✔ | `synthetic` \| `parsed` \| `reviewed` \| `published` |
| `slug` | 合成须为 `null` | 有值则必须能在 KB `doc.slug` 找到（`cite-check` 校验） |
| `score_rel_path` | ✔ | 相对例子包目录，本轮恒为 `score.musicxml` |
| `key` | ✔ | `local_tonic_pc` 0–11，`mode` ∈ `major\|minor`；**人工给定，不推断** |
| `bass_voice` | ✔ | 形如 `P1.S1.V1`（part 1 起）；低音是**声部角色**不是最低音 |
| `features` | ✔ | 字符串数组，供测试与检索展示（不带判定语义） |

### §2.2 `events.jsonl`（build 产物，确定性、逐行 JSON、结尾换行）

三行种，**顺序固定**：先 1 行 `meta`，再全部 `bass_event`（按 `seq` 升序），最后全部 `slice`（按 `bass_event_id, offset_q, voice_id, midi` 升序）。

**meta**

```json
{"type":"meta","schema":"partimento.events/v0","example_id":"nc03_suspension_4_3","score_sha256":"<sha256 of score.musicxml>","key":{"local_tonic_pc":7,"mode":"major","label":"G major"},"time":{"beats_per_bar":4,"beat_type":4},"divisions":4,"bass_voice":"P1.S1.V1","figure_density":"explicit","builder_version":"0.1.0"}
```

**bass_event**（`id` 为 `b<seq>`，`seq` 一律 **0-based**，首个事件即 `b0`；`interval_prev` 为**有符号**相对前一低音的事件，首个为 `null`）

```json
{"type":"bass_event","id":"b0","seq":0,"measure":2,"beat":1.0,"onset_q":4,"dur_q":4,"note":"G2","midi":43,"local_tonic_pc":7,"mode":"major","degree":1,"interval_prev":{"semi":-5,"dia":-3},"direction":"down","metric_weight":1.0,"metric_bucket":0,"moto":null,"figure":"4","figure_kind":"single","figure_extended":false,"figures_within":[{"offset_q":2,"text":"3"}],"cadence_context":null,"clef":"F4","canonical_key_strict":"sha1:<hex>","canonical_key_loose":"sha1:<hex>"}
```

**slice**（一个上方音 onset 一条；音程为"低音→上方音"，恒非负简单化 + octaves）

```json
{"type":"slice","id":"b0.s0","bass_event_id":"b0","offset_q":0,"voice_id":"P1.S2.V1","staff":2,"note":"C4","midi":60,"interval":{"semitones":5,"diatonic":3,"octaves":1,"compound":true,"quality":"P"},"consonance":"dissonant","dissonance_type":"4-3","motion":"oblique","prev_interval":{"semitones":0,"diatonic":0},"prep":{"kind":"common_tone","voice_id":"P1.S2.V1","pitch":"C4","onset_q":0},"res":{"kind":"step","direction":"down","pitch":"B3","offset_q":2},"texture":"two_voice","imitation_id":null}
```

字段补充（冻结）：

- `interval.semitones` = **简单化**半音数 0–11；`diatonic` = 0–8 的字母级数（同字母=0）；`octaves` = `floor(raw_semi/12)`；`compound = octaves>0`；`quality` 由 `(simple_semi, diatonic)` 唯一确定。
- `bass_event.interval_prev.semi` = `midi_i - midi_{i-1}`（有符号）；`dia` = 字母级差（有符号，C→G 下行为 −3）；`direction` 必须与符号一致（SQL CHECK 强制）。
- `prep` / `res`：只查**同 voice 前后音**；同 voice 无前后音 → `null`，**永不猜**。`res.kind ∈ {step, leap, same_pitch, none}`。
- `figure_extended`：`<extend/>` 只打标记，**不重复挂数字**。
- `figure_density`（例子级，进 `score` 表）：`absent` 无任何 `<figured-bass>`；`sparse` 有数字但 <30% 低音事件带数字；`explicit` ≥30%。
- **`meta` 不含任何时间戳**（无 `built_at`）：build 必须字节确定性，同输入 → 同字节。构建时间只进 DB（`score.built_at`、`analysis_run.started_at`），`health.built_at` 从 DB 元数据读，绝不进 JSONL。

### §2.3 `corpus/locators.json`（本轮 3 条真实锚点，owner F 只读抄自 KB）

```json
[
  { "locator_id": "loc_pa_p5_i1", "text": "[[partimento_art#p5]]", "slug": "partimento_art",
    "book_page": 5, "pdf_page": 10, "anchor_label": "p5-i1",
    "anchor_sha256": "<锚点行 sha256>", "resolve_state": "ok" }
]
```

`anchor_sha256` 用途：KB 同一锚点有多行重复，去重与"锚点未变"校验都按它。
**引用两种形式（冻结）**：机器形式 `[[slug#pN]]`（无点号，可机械解析、可 grep、进 `cite.text`）；展示形式 `slug p.N（PDF p.M）`（只在给人看的文本里出现）。两者由同一个 `locator` 行生成。
复核：`node src/cli/corpus.mjs cite-check --locators corpus/locators.json --kb ~/KnowledgeButler/baroque/index.sqlite`。

### §2.4 pending registry（PDF / 截图 / `.mscz` 只登记，不做 OMR）

`corpus/pending/<pending_id>.json`：

```json
{ "pending_id": "pend_01_abc123", "kind": "pdf", "path": "/Users/…/x.pdf", "title": "试登记",
  "slug": null, "page_no": null, "pdf_page": null, "status": "pending_omr",
  "reason": "本轮无 OMR；等待人工转写或 Audiveris 接入", "created_at": "2026-12-01T05:00:00Z" }
```

- 对应 `asset.role ∈ {pdf,image,mscz}`、`source.status='raw'`、`locator.resolve_state='pending'`。
- **检索永不返回 pending**（`v_bass_current` 只含已 build 的 score）。
- `health.pending` 报数量；`doctor` 报 warning 不报错。

---

## §3 SQL DDL（`PRAGMA user_version = 4`）

`sql/01_schema.sql` 建 9 表 + 2 表；`sql/02_views.sql` 建 3 视图。

### §3.1 表清单与用途

| # | 表 | 用途 | 来源 |
|---|---|---|---|
| 1 | `source` | 档案层：书/PDF/图/mscz/合成 | 迁 dm3 + 修正 |
| 2 | `asset` | 具体文件（sha256 对账） | 迁 dm3 + 收窄 role |
| 3 | `locator` | 一切引用的唯一来源 | 迁 dm3 + 收窄 kind |
| 4 | `score` | 例子包级（= example_id） | 迁 dm3 + 加 `figure_density` |
| 5 | `part` | MusicXML `<part>` | 迁 dm3 |
| 6 | `measure` | 小节（含 attributes 快照） | 迁 dm3 |
| 7 | `note_event` | 音事件（含 tie/grace/rest/chord） | 迁 dm3 |
| 8 | `analysis_run` | 每次解析/理论计算的 run | 迁 dm3 |
| 9 | `bass_event` | 低音事件 + 数字三态 + 音程 | 迁 dm3 **并修正**（§3.3） |
| 10 | `slice` | 上方音与低音的关系 | **新增** |
| 11 | `ngram` | 检索倒排（构建期生成） | **新增** |

### §3.2 DDL 关键片段（完整文件由 owner D 落地，以下片段是冻结约束）

```sql
-- 4) locator：引用唯一来源
CREATE TABLE locator (
  locator_id     TEXT PRIMARY KEY,
  source_id      TEXT NOT NULL REFERENCES source(source_id),
  asset_id       TEXT REFERENCES asset(asset_id),
  kind           TEXT NOT NULL CHECK (kind IN ('book_page','pdf_page','image_region','synthetic')),
  slug           TEXT,
  book_page      INTEGER, pdf_page INTEGER,
  anchor_label   TEXT, anchor_sha256 TEXT, bbox_json TEXT,
  resolve_state  TEXT NOT NULL DEFAULT 'ok' CHECK (resolve_state IN ('ok','pending','missing')),
  notes          TEXT,
  CHECK ( (kind='book_page'   AND slug IS NOT NULL AND book_page IS NOT NULL)
       OR (kind='pdf_page'    AND pdf_page IS NOT NULL)
       OR (kind='image_region' AND bbox_json IS NOT NULL)
       OR (kind='synthetic'   AND slug IS NULL) )
);

-- INV3 结构强制：无 slug 的 source 不能有 book_page locator
CREATE TRIGGER trg_locator_book_needs_slug BEFORE INSERT ON locator
WHEN NEW.kind = 'book_page'
 AND (SELECT slug FROM source WHERE source_id = NEW.source_id) IS NULL
BEGIN SELECT RAISE(ABORT, 'E_CITE_NO_SLUG: book_page locator requires source.slug'); END;

-- 9) bass_event：INV1 双 CHECK + INV2 符号一致性 + 拍权重一致性
CREATE TABLE bass_event (
  bass_event_id  TEXT PRIMARY KEY,
  score_id       TEXT NOT NULL REFERENCES score(score_id),
  seq            INTEGER NOT NULL,              -- 0-based 发声顺序
  measure_idx    INTEGER NOT NULL,
  beat_in_bar    REAL NOT NULL,
  onset_q        REAL NOT NULL, dur_q REAL NOT NULL,
  note_id        TEXT NOT NULL REFERENCES note_event(note_id),
  midi           INTEGER NOT NULL,
  local_tonic_pc INTEGER NOT NULL CHECK (local_tonic_pc BETWEEN 0 AND 11),
  mode           TEXT NOT NULL CHECK (mode IN ('major','minor')),
  degree         INTEGER CHECK (degree BETWEEN 1 AND 7),
  interval_semi  INTEGER,                        -- 有符号
  interval_dia   INTEGER,                        -- 有符号
  direction      TEXT CHECK (direction IN ('up','down','same')),
  metric_weight  REAL NOT NULL CHECK (metric_weight IN (0.25,0.5,0.75,1.0)),
  metric_bucket  INTEGER NOT NULL CHECK (metric_bucket BETWEEN 0 AND 3),
  moto           TEXT,                           -- 本轮恒 NULL
  figure         TEXT,                           -- NULL=无数字；''=空 <figure/>
  figure_kind    TEXT NOT NULL CHECK (figure_kind IN
                   ('absent','placeholder','single','accidental','compound','extended')),
  figure_extended INTEGER NOT NULL DEFAULT 0 CHECK (figure_extended IN (0,1)),
  figures_within_json TEXT NOT NULL DEFAULT '[]',
  cadence_context TEXT CHECK (cadence_context IS NULL
                    OR cadence_context IN ('half','authentic','plagal','deceptive')),
  clef           TEXT CHECK (clef IS NULL OR clef IN ('G2','F4','C3','C4')),
  canonical_key_strict TEXT NOT NULL,
  canonical_key_loose  TEXT NOT NULL,
  UNIQUE (score_id, seq),
  CHECK ( (figure_kind = 'absent') = (figure IS NULL) ),
  CHECK ( (figure_kind = 'placeholder') = (figure = '') ),
  CHECK ( (figure_kind IN ('single','accidental','compound','extended'))
          = (figure IS NOT NULL AND figure <> '') ),
  CHECK ( (direction IS NULL AND interval_semi IS NULL AND interval_dia IS NULL)
       OR (direction = 'up'   AND interval_semi > 0 AND interval_dia > 0)
       OR (direction = 'down' AND interval_semi < 0 AND interval_dia < 0)
       OR (direction = 'same' AND interval_semi = 0 AND interval_dia = 0) ),
  CHECK ( metric_bucket = CASE metric_weight
            WHEN 1.0 THEN 0 WHEN 0.75 THEN 1 WHEN 0.5 THEN 2 ELSE 3 END )
);

-- 10) slice：consonance 必须与 simple_semi 表一致
CREATE TABLE slice (
  slice_id       TEXT PRIMARY KEY,
  bass_event_id  TEXT NOT NULL REFERENCES bass_event(bass_event_id) ON DELETE CASCADE,
  score_id       TEXT NOT NULL REFERENCES score(score_id),
  offset_q       REAL NOT NULL,
  voice_id       TEXT NOT NULL, staff INTEGER NOT NULL,
  note_id        TEXT NOT NULL REFERENCES note_event(note_id),
  midi           INTEGER NOT NULL,
  interval_semi  INTEGER NOT NULL CHECK (interval_semi BETWEEN 0 AND 11),
  interval_dia   INTEGER NOT NULL CHECK (interval_dia BETWEEN 0 AND 8),
  octaves        INTEGER NOT NULL CHECK (octaves BETWEEN 0 AND 10),
  compound       INTEGER NOT NULL CHECK (compound IN (0,1)),
  quality        TEXT NOT NULL CHECK (quality IN ('P','M','m','A','d')),
  consonance     TEXT NOT NULL CHECK (consonance IN ('perfect','imperfect','dissonant')),
  motion         TEXT CHECK (motion IS NULL
                    OR motion IN ('parallel','similar','contrary','oblique')),
  prev_interval_semi INTEGER, prev_interval_dia INTEGER,
  dissonance_type TEXT CHECK (dissonance_type IS NULL
                    OR dissonance_type IN ('2-1','4-3','7-6','9-8','6-5','other')),
  prep_json      TEXT, res_json TEXT,
  texture        TEXT NOT NULL DEFAULT 'two_voice',
  imitation_id   TEXT,
  UNIQUE (bass_event_id, voice_id, offset_q, note_id),
  CHECK ( compound = (octaves > 0) ),
  CHECK ( consonance = CASE WHEN interval_semi IN (0,7) THEN 'perfect'
                            WHEN interval_semi IN (3,4,8,9) THEN 'imperfect'
                            ELSE 'dissonant' END )
);
CREATE INDEX idx_slice_event ON slice(bass_event_id);

-- 11) ngram：token = 'Δsemi,Δdia,bucket'
CREATE TABLE ngram (
  ngram_id   INTEGER PRIMARY KEY,
  score_id   TEXT NOT NULL REFERENCES score(score_id),
  n          INTEGER NOT NULL CHECK (n BETWEEN 3 AND 6),
  start_seq  INTEGER NOT NULL,
  token      TEXT NOT NULL,
  bass_seq   TEXT NOT NULL,
  canonical_key_strict TEXT NOT NULL,
  canonical_key_loose  TEXT NOT NULL
);
CREATE INDEX idx_ngram_token ON ngram(n, token);
```

### §3.3 视图

```sql
-- 检索与引用：bass_event + 来源 + locator（唯一取数入口）
CREATE VIEW v_bass_current AS
SELECT b.bass_event_id, b.score_id, b.seq, b.onset_q, b.dur_q, b.midi, b.degree,
       b.interval_semi, b.interval_dia, b.direction, b.metric_weight, b.metric_bucket,
       b.figure, b.figure_kind, b.figures_within_json,
       b.canonical_key_strict, b.canonical_key_loose,
       sc.key_label, sc.figure_density, sc.bass_conflict,
       s.slug AS source_slug, s.title AS source_title, s.trust,
       l.locator_id, l.book_page, l.pdf_page, l.anchor_label, l.resolve_state
FROM bass_event b
JOIN score  sc ON sc.score_id = b.score_id
JOIN source s  ON s.source_id = sc.source_id
LEFT JOIN locator l ON l.locator_id = sc.locator_id;

-- 声部轨迹（prep/res 复核；doctor 用）
CREATE VIEW v_voice AS
SELECT n.score_id, n.voice_id, n.staff, n.onset_q, n.dur_q, n.midi,
       LAG(n.midi)  OVER w AS prev_midi,
       LEAD(n.midi) OVER w AS next_midi
FROM note_event n WHERE n.is_rest = 0
WINDOW w AS (PARTITION BY n.score_id, n.voice_id ORDER BY n.onset_q, n.midi);

-- 例子 ↔ 出处对账（doctor / cite-check 用）
CREATE VIEW v_backlink AS
SELECT sc.score_id, sc.content_hash, s.slug AS source_slug, s.kind AS source_kind,
       l.locator_id, l.kind AS locator_kind, l.book_page, l.pdf_page, l.resolve_state,
       (l.kind = 'synthetic') AS is_synthetic,
       (l.kind = 'book_page' AND l.slug IS NOT NULL) AS has_book_cite
FROM score sc JOIN source s ON s.source_id = sc.source_id
LEFT JOIN locator l ON l.locator_id = sc.locator_id;
```

### §3.4 dm3 → v4 修正清单（**`sql/README.md` 必写**）

| 项 | dm3 现状 | v4 决定 | 理由 |
|---|---|---|---|
| 表数量 | 17 表 5 视图 | **只迁 9 表**，新增 `slice`、`ngram`；`pattern/occurrence/annotation/observation/observation_item/hypothesis/evidence/job` **8 表不迁** | 本轮无范式判定/无 UI 标注/无证据链；空表会被误读为"支持"（INV7） |
| `figure_type` | 用 `'none'` | **改名 `figure_kind`**，值域 `absent\|placeholder\|single\|accidental\|compound\|extended` | `'none'` 与"没数字"歧义；三态必须可 SQL 区分（INV1） |
| 三态表达 | 单列 + `'none'` | `figure` 可空 + `figure_kind` 双 CHECK | §3.2 |
| `bass_event.conf` | 有 | **删** | 与 `figure` 重复且无出处 |
| `figure_agrees_with_default` | 有 | **删** | 需要"默认 5/3"这个概念，违反 INV1 |
| `bass_event.motion_token` | 有 | **删** | 与 `slice.motion` 职责混淆；motion 属 slice |
| `figure_type` 密度 | 无 | 新增**例子级** `score.figure_density ∈ absent\|sparse\|explicit` | 检索需要"有数字/无数字"筛选 |
| `interval` 表示 | 单字段 | `interval_semi`（简单化 0–11）+ `interval_dia` + `octaves` + `compound` | V2 §3.2 双记 |
| `bass_event` 音程 | 未定符号 | `interval_semi/interval_dia` **有符号** + `direction` 一致 CHECK | 可复现、可测 |
| `slice` 表 | dm3 **没有** | 新增 | 上方音与低音的关系必须可查 |
| `user_version` | 3 | **4** | 结构不兼容；不冒充 dm3 的 3 |
| `fixtures.sql` 数值 | 若干 | **一行不采信** | 未经测试的历史草稿 |

---

## §4 冻结 JS 签名（`src/core/**/*.mjs`，全部 ESM 具名导出、纯函数、无 I/O）

### §4.1 `pitch.mjs`

```js
// Pitch = { step:'A'..'G', alter:-2..2, octave:0..9, midi:0..127, name:'C#4' }
export function parsePitch(text)                  // 'C#4' | 'Bb2' | 'C' → Pitch；失败抛 E_PITCH
export function pitchName(p)                      // Pitch → 'C#4'
export function midiOf(p)                         // Pitch → 0..127
export function letterIndex(p)                    // 'C' → 0 … 'B' → 6
export function pitchFromMidi(midi, spellingHint)  // 仅显示/测试用；非解析路径
```

### §4.2 `intervals.mjs`

```js
// Interval = { semitones:0..11, diatonic:0..8, octaves:int, compound:boolean, quality:'P'|'M'|'m'|'A'|'d' }
export function intervalBetween(lowerMidi, lowerStep, upperMidi, upperStep)  // → Interval
export function qualityOf(semitones, diatonic)    // 25 种简单音程表；超出抛 E_INTERVAL
export function consonanceOf(interval)            // 'perfect' | 'imperfect' | 'dissonant'
export function signedInterval(prevMidi, prevStep, midi, step)  // → { semi, dia, direction }
export function motionOf({ bassPrevMidi, bassMidi, upPrevMidi, upMidi })  // 'parallel'|'similar'|'contrary'|'oblique'|null
export function metricWeight(beatInBar, beatsPerBar)  // 1.0 / 0.75 / 0.5 / 0.25
export function metricBucket(weight)              // 1.0→0, 0.75→1, 0.5→2, 0.25→3
```

**consonance 表（冻结）**：`perfect = {0,7}`；`imperfect = {3,4,8,9}`；`dissonant = {1,2,5,6,10,11}`
（P4 在上方 → 不协和；P5/P8 → 完全协和；三度/六度 → 不完全协和。）

**quality 表（冻结，与 `semitones` 对）**：
`0:P, 1:m, 2:M, 3:m, 4:M, 5:P, 6:d, 7:P, 8:m, 9:M, 10:m, 11:M`，
`diatonic ∈ {1,2,3,4,5,6}` 时以上表为准；`diatonic = 0`（同字母）→ 由 alter 差判 `A/d/P`；`diatonic = 7`（八度）→ `P` 或 `A/d`。

### §4.3 `figures.mjs`

```js
// 返回 { figure: string|null, figure_kind: 'absent'|'placeholder'|'single'|'accidental'|'compound'|'extended', figure_extended: boolean }
export function classifyFigure({ text, hasFigureElement, hasExtend })
export function parseFigureText(text)   // '4' → { base:'4', prefix:null, suffix:null, accidental:null }；'#6' → accidental:'#'
export function attachFigures(bassEvents, figureTimeline, opts)
//   figureTimeline: [{ onset_q, dur_q, text, hasExtend, elementIndex }]
//   按时间重叠挂接；数字落在事件中段 → 进 figures_within（不切分事件）
//   返回 { events, warnings }；warnings 含 'figure_unattached'、'figure_overlap'
```

### §4.4 `canonical.mjs`

粒度（冻结）：canonical key 是**整段示例低音序列级**，不是子序列级；它附在每条 `bass_event` 行上（便于去重与整段比对），但只对"整段查询 == 整段例子"有意义。任何子序列/片段查询**不得**走 canonical 精确组，一律走 n-gram 召回 + DP 对齐（见 §4.8）。`exact_canonical` 仅当 `len(查询)=len(例子)` 且 `canonical_key_strict` 相同。

```js
export function canonicalBassKey(events, { mode })  // mode: 'strict'|'loose' → 'sha1:<40hex>'
export function bassSequence(events)                // number[]（midi 序列，用于调试）
```

**冻结算法**：
- 归一化：整段平移到 `local_tonic_pc` 为 0（**只按音级差**，不含八度归一化差异——八度归一化**不参与** key，保证结果对移调不变）。
- `strict` 参与项：`Δsemi`（相对前一音，简单化有符号）+ `Δdia` + `bucket` + `dur_q`(量化到 1/4) + `beat_in_bar`(量化到 1/4)。
- `loose` 参与项：仅 `degree` + `Δdia`（无时值无拍位）。
- 编码：CLAMP 后的定宽整数序列 → UTF-8 字节 → `sha1` → `'sha1:'+hex`。
- **必须满足**：同一曲集在 +P5 / +P4 / −P4 移调后 `strict` 与 `loose` 完全一致（T2b）。

查询侧澄清（v0.2.1，实现澄清，不改存储语义）：`searchBass` 的输入**只有 MIDI**，无法复算拼写/时值/拍位，因此结果里的 `exact_canonical` / `approx_canonical` 是对**查询序列与例子相邻半音轮廓**的判定，**不比对**存储的 `canonical_key_strict` sha1。存储侧 canonical 键的语义、算法与写入**不变**。这是 v0.2 查询层的简化，后续宜改名标签（如 `same_contour` / `octave_equiv_contour`）或把查询扩展为带拼写/时值/拍位的形式。

### §4.5 `musicxml.mjs`

XML 解析器（冻结）：用**唯一运行时依赖** `fast-xml-parser`（`new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_' })`，Node 无内置 DOMParser），**禁止自写 XML tokenizer**。版本由 owner E 在 `package.json` + `package-lock.json` 中锁定；其他 owner 不得改依赖。

```js
export function parseMusicXML(xmlText, { bassVoice, key })
// → { score:{ divisions, beatsPerBar, beatType, keyFifths, keyMode, measures }, 
//     parts:[{ partIndex, name, nStaves, measures[] }],
//     notes:[{ noteId, partIndex, staff, voiceId, measureIdx, onsetQ, durQ, pitch, tieStart, tieStop, grace, isRest, isChordMember }],
//     figures:[{ onsetQ, durQ, text, hasExtend, elementIndex }],
//     warnings:[{ code, message, where }] }
// 未知元素/属性 → throw { code:'E_MUSICXML_UNSUPPORTED', element, where }
```

**解析规则（冻结，来自 FEASIBILITY §3.2）**：`divisions` 归一到 quarter；`backup/forward` 移游标；`<chord/>` 同 onset；tie 合并并保留 `tie_start/tie_stop`；grace `durQ=0` 且**不进 slice**；`<rest/>` 进 `note_event(is_rest=1)` 但不进 slice；多 part/staff/voice 保留原 ID；缺 `<clef>` 按 **F4** 默认（换谱号 ≠ 移调）；低音事件的 `clef` 取该音所在小节/声部实际谱号。

### §4.6 `events.mjs`

```js
export function buildExample({ sourceJson, xmlText })
// → { meta, bassEvents, slices, warnings }
export function serializeEventsJsonl(meta, bassEvents, slices)  // 确定性：固定行序 + JSON 键序 + 结尾换行
export function parseEventsJsonl(text)                       // → { meta, bassEvents, slices }；形状错误抛 E_EVENTS_SHAPE
```

**切分规则（冻结）**：按低音的 onset 切 bass_event；低音时值 `< 1/8`（即 `dur_q < 0.5`）→ **并入前一个 bass_event** 并标 `warnings: 'passing_merged'`；每个上方音 onset 一条 slice（同 onset 的和弦音各一条）；slice 的 `offset_q = 上方音 onset − bass_event onset`。

### §4.7 `pack.mjs`

```js
export function readExamplePack(dir)                        // → { source, meta, bassEvents, slices, files }
export function writeExamplePack(dir, bundle, { writeSource = false })  // 只写 events.jsonl；source.json 只读
export function packHash(bundle)   // sha256( score.musicxml 原始字节 + '\n' + events.jsonl 原始字节 )
```

**双写纪律**：`corpus/examples/<id>/` 是唯一真相；`data/corpus.sqlite` 是派生。`build` 只从目录读，`export` 只从 DB 写回目录（本轮不实现 export）。

### §4.8 `ngram.mjs` / `search.mjs` / `counterpoint.mjs`

```js
// ngram.mjs
export function tokensOf(bassEvents)   // → [{ n, startSeq, token:'Δsemi,Δdia,bucket', bassSeq:'0,3,5' }]，n ∈ {3,4,5,6}
//   计数（冻结）：8 音例的 token 数 = (8-3+1)+(8-4+1)+(8-5+1)+(8-6+1) = 6+5+4+3 = 18（不是 20）

// search.mjs
export function searchBass(index, query, opts)
//   query = { bass: number[], upper?: number[] }   // midi 序列；upper 与 bass 等长时同时约束音程
//   opts  = { maxHits?: number, includeSynthetic?: boolean }
// search.mjs / counterpoint.mjs 都只依赖 index 接口（§5），不 import node:sqlite
export function counterpointAt(index, query)    // query 同上（{ bass, upper? }）→ §7.3 输出
// 命名统一（冻结）：结果上限恒为 maxHits（数值），可选上方音序列恒为 upper（音名数组）；CLI/HTTP/JS/tool 四处同名同义，禁止再用 top。

// counterpoint.mjs
export function alignOne(index, query, exampleId)  // → [{ qIndex, bassSeq, cost }]
```

---

## §5 Index 接口（`store.mjs` 实现，`search.mjs` 消费；**唯一允许 SQL 的模块**）

```js
// store.mjs
export function openIndex({ dbPath, readonly = true })  // → Index
export function buildIndex({ examplesDir, locatorsPath, dbPath })  // → { stats, warnings }；幂等，全量重建

// Index（冻结）
// getAllBassEvents():        [{ score_id, seq, bass_key_strict, canonical_key_loose, example_id, tonic_pc, mode }]
// getCanonicalGroups():      Map<canonical_key_strict, exampleId[]>
// getNgramPostings(n, token): [{ example_id, start_seq, end_seq }]
// getExample(exampleId):      { exampleId, meta, events:[bass_event…], slicesByEvent: Map, cite: Cite|null, synthetic: boolean }
// getAllEventsForExample(exampleId):  同上 events（供对齐）
// getNeighbors(exampleId, seq, window): [{ exampleId, events }]
// listExamples():            [{ example_id, title, composer, work, key, mode, kind, synthetic, cite, counts:{bass_events,slices}, features }]（v0.3）
// listLocators():            [{ id, slug, book_page, pdf_page, anchor_label, resolve_state, display, machine }]（v0.3）
// health():                  { examples, bass_events, slices, ngrams, locators, pending, pattern_rows, occurrence_rows, user_version, built_at }
//   built_at 取自 DB 元数据（score.built_at 最大值），不来自 events.jsonl
// close()
```

**检索算法参数（冻结）**

| 参数 | 值 |
|---|---|
| n-gram 的 n | `{3,4,5,6}`；检索取 `min(len,best_n) ≥ 3`，否则走**线性对齐**（短查询 ≤3 音） |
| token 域 | `Δsemi ∈ [-12,12]`、`Δdia ∈ [-7,7]`、`bucket ∈ {0,1,2,3}`；token 越界不入索引 |
| 召回 | 先用最长可用 n 的 postings，与次长 n 取并集，`maxCandidates = 200` |
| 对齐代价 | `1.0·|Δsemi|/12 + 0.5·|Δdia|/7 + 0.3·|Δdur|/4 + 0.2·|Δbucket|/3` |
| τ（近似阈值） | `max(2, round(0.15 * len))`；`cost ≤ τ` 才进结果 |
| 结果上限 | `maxHits`（默认 5）：CLI `--max-hits`、HTTP `&maxHits=`、工具 `maxHits`、JS `opts.maxHits`，四处同义 |
| 排序 | ① `exact_canonical`（**查询只有 MIDI**，实际判据：长度相同且相邻半音序列完全一致 → **移调轮廓匹配**）② `approx_canonical`（长度相同且 mod12 八度归一后的相邻半音序列一致 → **八度归一轮廓匹配**）③ `approximate`（按 cost）。子序列不参与 ①②。**注意**：这两个标签不比对存储侧 `canonical_key_strict` 的 sha1（查询无拼写/时值/拍位，见 §4.4 澄清） |
| 返回 | `alignment = [{ q_index, bass_seq, cost }]`，长度 = 查询长度（无对应处 `bass_seq=null`、`cost=τ+1`） |

---

## §6 HTTP 契约（前缀 `/api/partimento`，本轮**全只读**）

| 方法/路径 | 说明 |
|---|---|
| `GET /api/partimento/health` | 见 §6.2 |
| `GET /api/partimento/examples` | v0.3 新增：谱例库列表，见 §6.3 |
| `GET /api/partimento/locators` | v0.3 新增：出处列表，见 §6.4 |
| `GET /api/partimento/search?bass=C3+D3+E3&upper=C4&maxHits=5` | 空格或 `+` 分隔音名；`upper` 可选（上方音序列），`maxHits` 默认 5 |
| `GET /api/partimento/example/<example_id>` | 取一个例子包（含 cite/synthetic） |
| `GET /api/partimento/counterpoint?bass=G3+B3+C4+D4` | 见 §7.3 |
| `GET /api/partimento/cite?ref=[[partimento_art#p5]]` | 解析一条引用 → locator |

**响应包**：成功 `{ ok:true, data:{…} }`；失败 `{ ok:false, error:{ code, message, detail? } }`。

**每个请求（含 GET）先做来源自校验**：`Host` 必须 ∈ `{localhost,127.0.0.1}`（可带端口）；若带 `Origin` / `Sec-Fetch-Site`，必须同源（`same-origin` 或缺省）。不满足 → **403 `E_FORBIDDEN`**，且在读取任何数据之前返回（所以 `curl -H 'Host: evil.com' /api/partimento/health` 也是 403）。通过自校验后，非 GET 一律 **405**（本轮无写面）。框架不管 CSRF，这条自校验是所有路由的强制前置，未来写路由同样先过它。

**错误码（冻结）**

| code | HTTP | 场景 |
|---|---|---|
| `E_BAD_REQUEST` | 400 | 音名/参数无法解析 |
| `E_PITCH` | 400 | 音名非法（detail 含原串） |
| `E_NOT_FOUND` | 404 | example_id 不存在 |
| `E_METHOD` | 405 | 非 GET |
| `E_FORBIDDEN` | 403 | 所有路由的 Host/Origin 自校验失败 |
| `E_INDEX_EMPTY` | 503 | `data/corpus.sqlite` 缺失且按需构建失败 |
| `E_INDEX_STALE` | 409 | `content_hash` 与目录不符（提示跑 `build`） |
| `E_CITE_MISSING` | 500 | INV4 违例（既无 cite 又非 synthetic） |
| `E_CITE_UNRESOLVED` | 422 | 引用解析到 `pending`/`missing` |
| `E_CITE_NO_SLUG` | 422 | 给无 slug 的 source 建 book_page locator |
| `E_MUSICXML_UNSUPPORTED` | 422 | 未知元素（detail 含元素名与位置） |
| `E_EVENTS_SHAPE` | 422 | events.jsonl 形状错误 |
| `E_INTERNAL` | 500 | 其他（message 不含堆栈） |

**§6.2 `health.data`**

```json
{ "plugin": "partimento-lens", "schema_user_version": 4, "db": "data/corpus.sqlite",
  "examples": 7, "bass_events": 52, "slices": 96, "ngrams": 180,
  "locators": 3, "pending": 1, "pattern_rows": 0, "occurrence_rows": 0,
  "built_at": "2026-12-01T05:00:00Z" }
```

---

上面的数字是**示例**（7 例规模的示意），**不是固定验收值**。验收只断言结构项：`schema_user_version=4`、`examples` 等于 `corpus/examples/` 的子目录数、`pattern_rows=0`、`occurrence_rows=0`；其余计数只做展示。`built_at` 来自 DB 元数据，不来自 JSONL。

**§6.3 `GET /examples`（v0.3 新增，只读）**

`data = { examples: ExampleSummary[], total: number }`，按 `example_id` 升序，无分页（当前 7 例；>200 例再议）。

```json
{
  "example_id": "nc03_suspension_4_3",
  "title": "4-3 悬挂（合成）",
  "composer": null,
  "work": null,
  "key": { "local_tonic_pc": 7, "mode": "major", "label": "G major" },
  "mode": "major",
  "kind": "synthetic",
  "synthetic": true,
  "cite": null,
  "counts": { "bass_events": 3, "slices": 4 },
  "features": ["4-3 suspension"]
}
```

- 只列已 build 的 `score`；`pending` 不进列表（L6），仍在 `health.pending`。
- `synthetic:true` ⟺ `cite:null`；非 synthetic 的 `cite` 只能是 `{text,display}`，`text` 为机器形式、`display` 为展示形式，二者由同一条 locator 生成（§2.3）。
- `counts` 来自 `bass_event` / `slice` 按 `score_id` 聚合；`features` 原样来自 `source.json`，不带判定语义。
- 不返回 events/slices 明细；详情仍走 `/example/<id>`。

**§6.4 `GET /locators`（v0.3 新增，只读）**

`data = { locators: LocatorRow[], total: number }`，按 `slug, book_page, anchor_label, id` 稳定排序。

```json
{
  "id": "loc_pa_p5_i1",
  "slug": "partimento_art",
  "book_page": 5,
  "pdf_page": 10,
  "anchor_label": "p5-i1",
  "resolve_state": "ok",
  "display": "partimento_art p.5（PDF p.10）",
  "machine": "[[partimento_art#p5]]"
}
```

- 字段恒在；无法生成引用的行（`kind` 非 `book_page`/`pdf_page`，或 `slug/page` 缺失）`display`/`machine` 为 `null`，UI 用 `resolve_state` + `anchor_label` 展示，不得自行拼。
- `display`/`machine` 必须与 `/cite` 使用同一 formatter；禁止客户端拼 `slug` + 页号。

---

## §7 三个 Host 工具（`src/host/tools.mjs`，用 `ctx.tools.register`，`output.render` 返回 text block 数组）

工具契约补充（冻结）：`output.schema` 只用 DSH 支持的 JSON Schema 子集（`type` / `properties` / `required` / `additionalProperties` / `items` / `enum` / `const`），**不用** `oneOf` / `$ref` / `pattern`；`execute` **自行校验** `parameters`（框架不校验），非法参数抛 `E_BAD_REQUEST` 并在 message 里点名字段。

### §7.1 `partimento_search_pattern`

```json
{
  "name": "partimento_search_pattern",
  "description": "按低音音名序列检索例子包，返回逐点对齐、每音音程与可复核出处。只报『低音序列相近』，不判定范式。",
  "parameters": {
    "type": "object",
    "properties": {
      "bass":            { "type": "array", "items": { "type": "string" }, "minItems": 2, "maxItems": 64,
                           "description": "低音音名序列，如 [\"C3\",\"D3\",\"E3\"]" },
      "upper":           { "type": "array", "items": { "type": "string" }, "maxItems": 64,
                           "description": "可选：上方音名序列，用于同时约束音程（与 bass 等长时逐音比较）" },
      "maxHits":         { "type": "integer", "minimum": 1, "maximum": 20, "default": 5 },
      "includeSynthetic":{ "type": "boolean", "default": true }
    },
    "required": ["bass"],
    "additionalProperties": false
  }
}
```

**输出模板（`render` 生成的 text）**

```
命中 3 条（索引：7 例 / 52 bass_event；took 6.2 ms）
1) nc01_rule_octave_c  C major  figures=absent  canonical=exact  cost=0.00
   对齐: C3→0 D3→1 E3→2 F3→3 (Δsemi -2,+2,-1)
   出处: synthetic（本例子为合成，无书页出处）
   →
   [[nc04_fifth_six_asc]] …
```

### §7.2 `partimento_get_example`

```json
{ "name": "partimento_get_example",
  "description": "取一个例子包的完整事实：低音事件、每音上方音程、数字低音三态、出处。",
  "parameters": { "type": "object", "properties": {
      "example_id": { "type": "string", "description": "例子包 id，如 nc01_rule_octave_c" },
      "includeSlices": { "type": "boolean", "default": true } },
    "required": ["example_id"], "additionalProperties": false } }
```

### §7.3 `partimento_counterpoint`

```json
{ "name": "partimento_counterpoint",
  "description": "给定低音序列（可选上方音），在语料内逐位置汇总实际出现的上方音程、数字、运动，返回每个位置的样本与出处；位置无样本时明确报 insufficient，不推测。",
  "parameters": { "type": "object", "properties": {
      "bass": { "type": "array", "items": { "type": "string" }, "minItems": 2, "maxItems": 32 },
      "upper": { "type": "array", "items": { "type": "string" }, "maxItems": 32,
                 "description": "可选：拟配的上方音序列，用于对照" } },
    "required": ["bass"], "additionalProperties": false } }
```

**输出形状（`data`）**

```json
{ "query": { "bass": ["G3","B3","C4"], "upper": null }, "n": 3, "n_examples": 4,
  "positions": [
    { "q_index": 0, "bass": { "name": "G3", "degree": 1, "figure": "5", "figure_kind": "single" },
      "intervals": [ { "semitones": 7, "diatonic": 4, "quality": "P", "consonance": "perfect",
                       "n": 2, "n_examples": 2, "refs": [{ "example_id": "nc04_fifth_six_asc", "bass_event_id": "b0" }] },
                     { "semitones": 4, "diatonic": 2, "quality": "M", "consonance": "imperfect", "n": 1, "n_examples": 1, "refs": [] } ],
      "figures": [ { "text": "5", "n": 2 } ],
      "motions": [ { "kind": "contrary", "n": 1 } ] }
  ],
  "insufficient": [ { "q_index": 2, "reason": "无样本（0 个例子在此位置有上方音）" } ],
  "examples": [ { "example_id": "nc04_fifth_six_asc", "synthetic": true } ] }
```

`insufficient` 里的位置 **不得** 用"通常/一般/应当"补一句和声建议（INV7 + §8）。

---

## §8 系统提示段（`src/host/prompt.mjs`，`ctx.systemPrompt.section` 的 `text` 必须同步返回 string）

```
Partimento Lens（本地语料，只读）：
- 与低音型/上方音程/数字低音相关的问题，用 partimento_search_pattern / partimento_counterpoint / partimento_get_example 取事实，
  不要凭记忆给音程数值。
- 工具返回的每处音关系都带 id（bass_event_id / slice.id / example_id）与出处字段；引用一律照抄返回的 cite 文本。
- 返回 synthetic=true 的例子没有书页出处，禁止写成 [[slug#pN]]；引用不存在的出处等于编造。
- 本轮没有范式（pattern）判定：命中只表示低音序列相近，不要声称"这是 prinner/cadence/regola"。
- 位置无样本时工具会报 insufficient；如实转述，不要用"通常/一般"补全。
- 语料规模很小（≤7 例），任何"历史上常见/倾向于"的结论都超出数据支持范围。
```

---

## §9 验收命令（与计划 §6 一致，逐条必须 exit 0）

安装与验证状态（**目标验收状态**，不是已达成事实）：截至 v0.2 契约冻结**尚未执行**；工作区 bundle 的验收目标是「通过 fake `ctx` 单元测试与运行时 schema 验证」，**实际状态以 `docs/BUILDLOG_V0.md` 的构建记录为准**，真实 profile 安装与新会话烟测同样**未执行**。安装**只能**由 `plugin_manager install_bundle`（`target` = 仓库绝对路径）完成并确认 `application=applied`，再用 `cordis_inspect` 验证；禁止手改 profile 的 `package.json` / `cordis.patch.yml`，禁止在 profile 内 `pnpm install`。下列"安装后"命令在安装完成前不得声称已通过。

```bash
node --test test/unit/*.test.mjs test/e2e/*.test.mjs
node src/cli/corpus.mjs build
node src/cli/corpus.mjs doctor
node src/cli/corpus.mjs build --check
node src/cli/corpus.mjs search --bass "C3 D3 E3 F3 G3 A3 B3 C4" --max-hits 3 --json
node src/cli/corpus.mjs counterpoint --bass "G3 B3 C4 D4 E4 F4 G4"
node src/cli/corpus.mjs cite-check --locators corpus/locators.json
tmpdir="$(mktemp -d)"; printf 'x' > "$tmpdir/x.pdf"
node src/cli/corpus.mjs pending add --kind pdf --path "$tmpdir/x.pdf" --title "试登记"
node src/cli/corpus.mjs pending list
rm -rf "$tmpdir"; rm -f corpus/pending/pend_*.json
node scripts/accept.mjs
```

`scripts/accept.mjs`（**owner G 写**，lead 只执行）的九道门：G1 单测全绿；G2 `build` 7 例；G3 `doctor` 0 问题；G4 `build --check` 同 hash；
G5 golden 检索 top-1 正确；G6 `cite-check` 3/3 且 synthetic 命中 0 条带 `slug p.N`；G7 counterpoint 位置数=查询长度且零命中进 `insufficient`；
G8 schema 负例被 CHECK/触发器拒绝（`figure_kind` 双 CHECK、`E_CITE_NO_SLUG`）；G9 pending 登记后 `health.pending=1` 且检索不含它。

---

## §10 测试矩阵（T1–T6c；owner 归属见计划 §5）

| ID | 断言 | owner |
|---|---|---|
| **T1** | `nc01` → 8 个 bass_event；`seq/onset_q/dur_q/midi/degree` 全对；`divisions=4` 归一化 | B |
| **T1b** | `nc03_suspension_4_3`：`figure_kind` 覆盖 `absent/placeholder/single/compound/extended`；`figure=null` 行数 > 0；`figures_within` 仅在数字出现在中段时非空 | B |
| **T1c** | 注入 `<harmony>` → 抛 `E_MUSICXML_UNSUPPORTED` 且 message 含元素名 | B |
| **T2** | `qualityOf` 25 种简单音程全绿；`consonanceOf` 表全绿；`motionOf` 四类 + `null` | A |
| **T2b** | `nc01` 原调 / +P5 / −P4 三点移调：`canonical_key_strict` 与 `loose` 三份完全一致；八度归一化不改 key | A |
| **T3** | 5 条 golden query 的 top-1 正确（含 1 条**同长度移调**查询 → `exact_canonical`；子序列查询只允许 `approximate`） | C |
| **T3b** | 查询某位置无样本 → `positions` 长度仍等于查询长度，该位置进 `insufficient`，不产生虚构音程 | C |
| **T4** | `build` → `doctor` → `build --check` 同 hash；删 `data/corpus.sqlite` 重建结果一致 | D |
| **T5** | fake ctx 注册 3 工具；`name/parameters/output.render` 齐备；`inject` 含 `webServer/tools/systemPrompt` | E |
| **T5b** | GET `health` 200；POST 405；`Host: evil.com` 的 GET → 403（自校验覆盖所有请求） | E |
| **T5c** | `systemPrompt.section().text` 是 string（非 Promise），含 §8 三条禁令关键词 | E |
| **T6** | (a) synthetic 命中 `cite.text=null` 且 `synthetic=true`；(b) 给无 slug source 插 `book_page` locator → 触发器 ABORT `E_CITE_NO_SLUG`；(c) `cite-check` 3/3；(d) `resolve_state='missing'` 时该例命中报 `E_CITE_UNRESOLVED` | D + E |
| **T6b** | 手工坏迁移：`PRAGMA ignore_check_constraints=ON;` 后执行 `UPDATE slice SET interval_semi = interval_semi+1` → `doctor` 非 0 且指出 `slice_id`；还原后 0（因 CHECK 约束会拦住 UPDATE，必须先关约束模拟坏迁移；`doctor` 必须能检出，**不得**依赖约束兜底） | D |
| **T6c** | 用 `mktemp` 临时文件 `pending add` → `health.pending=1`；检索结果不含该 pending；`doctor` 仅 warning；测后删临时文件与 `corpus/pending/*.json` | D |

---

## §11 术语映射与变更记录

| 旧（V2/dm3/草稿） | 本文 | 说明 |
|---|---|---|
| `figure_type` | `figure_kind` | 值域重定义（见 §3.4） |
| `figure_type='none'` | `figure_kind='absent'` | 三态化 |
| `interval`（单列） | `interval_semi` + `interval_dia` + `octaves` + `compound` | 双记 |
| `bass_event.conf` | 删除 | 无出处 |
| `motion_token` | `slice.motion` | 职责归位 |
| 例子包 `README.md` 之外的 `pattern_hits.json` | 本轮不生成 | 无 pattern 表 |
| `[[slug#p.N]]` / `#b12` | `[[slug#pN]]` / `#b0` | 机器形式无点号；展示形式 `slug p.N（PDF p.M）`；`#bN` 指 0-based 的 `bass_event_id` |

**变更记录**

- `v0.1`（2026-12-01）：首版冻结。9+2 表 / 3 视图；`figure_kind` 六值；有符号 `interval_*`；`canonical_key_strict|loose`；Index 接口与检索参数；`/api/partimento` 只读 HTTP；3 个 `partimento_*` 工具；T1–T6c。
- `v0.2`（2026-12-01）：集成冲突修订。①`PLAN.md` 即用户指定的 v4，删除「v4 未落盘」；②唯一纯 JS 依赖 `fast-xml-parser`（`package.json`+`package-lock.json` 由 E 锁，禁止自写 tokenizer）；③`top` 统一为 `maxHits`（数值）/ `upper`（音名数组），CLI/HTTP/JS/tool 同名；④`events.jsonl` 去掉 `built_at` 保证字节确定性，`health.built_at` 取 DB 元数据；⑤引用机器形式统一 `[[slug#pN]]`、展示 `slug p.N（PDF p.M）`；⑥`seq` 0-based、示例 `b0`；⑦Host/Origin 自校验覆盖所有请求（evil Host 的 GET 也 403）；⑧canonical key 明确整段序列级、`exact_canonical` 仅同长度整段，子序列走 ngram+DP；⑨`health` 数字标为示例、只断言结构项；⑩pending 验收用 `mktemp` 临时文件并清理；⑪`nc03_cadence_4_3` → `nc03_suspension_4_3`；⑫新增 G `qa-integration` owner，`scripts/accept.mjs`/`test/e2e/**`/golden 查询/BUILDLOG 归 G，`events.jsonl` 归 D 的 build。
- `v0.2.1`（2026-12-01）：实现澄清，**不改接口与存储语义**。①按 lead 决策，`exact_canonical` / `approx_canonical` 是**查询侧轮廓标签**（长度相同且相邻半音序列一致 / mod12 八度归一后一致），**不比对**存储侧 `canonical_key_strict` 的 sha1；存储 canonical 键语义与写入不变，后续宜改标签名或把查询扩展为带拼写/时值/拍位的形式；②8 音例在 n=3..6 下的 token 数 = 6+5+4+3 = **18**（不是 20）；③本机 Node 25 下测试命令用 `node --test test/unit/*.test.mjs test/e2e/*.test.mjs`（不传目录）；④T6b 的坏迁移须先 `PRAGMA ignore_check_constraints=ON` 再 `UPDATE slice`，`doctor` 必须自行检出，不得依赖 CHECK 兜底。
- `v0.3`（2026-12-01）：UI 波次，**不改 V1 已冻结语义**。①展示名「音乐语料库」，包名 `@local/partimento-lens`、patch id、工具名、`/api/partimento` 前缀均不变；②新增只读 `GET /examples`、`GET /locators`（§6.3/§6.4）与 Index `listExamples`/`listLocators`，无 DDL 迁移；③Client module id = `@local/partimento-lens`，panel id = `music-corpus`，成对注册 `main(key='music-corpus')` 与 `sidebar.panellist(id='music-corpus', label='音乐语料库')`，**不采用**右侧栏/better-sidebar；④同源只读 fetch，不引入 Remote/Typert；⑤四视图与 synthetic/figure/小语料纪律见 §12。

---

## §12 UI 契约 v0.3（官方左栏；不启用右侧栏）

### §12.1 包与加载（冻结）

| 项 | 冻结值 |
|---|---|
| 包名 / patch id / 工具名 / HTTP 前缀 | 均不变：`@local/partimento-lens`、`partimento-lens`、`partimento_*`、`/api/partimento` |
| 展示名 | 中文 **音乐语料库**；由 `locale/zh.json` 的 `meta.title` 提供，**不改包名** |
| Client module id | `@local/partimento-lens`（`window.__ModuleLoader__.load({id})` 必须等于包名） |
| panel id | `music-corpus` |
| 入口 | 成对注册：`main(key='music-corpus')` + `sidebar.panellist(id='music-corpus', label='音乐语料库')` |
| 明确不用 | `sidebarRightTabs` / `betterSidebar` / 右侧栏；Remote / Typert |

- `package.json` 追加 `exports["./client"]` 与 `dsh.client`（`platform:"web"`，`inject` 至少含宿主 Slots 服务；实际 key 以 `cordis_inspect` 为准，不猜）。
- Client 只通过**同源** `fetch('/api/partimento/...')` 取数；不引入 Remote，不在本波次写 Typert schema。
- 两个 slot 在同一 `apply` 内注册，全部包在 `ctx.effect` 并返回 disposer；热更新不得重复注册；panel 标题随 locale 显示中文。

### §12.2 四个视图（冻结）

| 视图 | 数据 | 内容 |
|---|---|---|
| 谱例库 | `/examples` + `/health` | 例卡片/表：调性、kind、synthetic、bass/slice 计数、features；点开详情 `/example/<id>`；顶部语料规模提示 |
| 低音检索 | `/search` | bass（必填）/ upper / maxHits / includeSynthetic；命中显示对齐、每音与出处；无命中与 insufficient 分开 |
| 对位统计 | `/counterpoint` | 逐位置音程/数字/运动计数与 refs；无样本位置显式标 insufficient，不补建议 |
| 出处管理 | `/locators` + `/cite` | 只读表：slug、书页、PDF 页、anchor、resolve_state、display；可解析一条引用；无编辑/上传 |

- 顶部常驻 health 统计；索引空/过期时给 `E_INDEX_EMPTY`/`E_INDEX_STALE` 指引。
- 详情页只展示事实表与事件表；**事件表旁必须标注「事件表（非谱面，不含雕版）」**；不渲染 MusicXML/雕版/音频。
- 四视图都实现 loading（骨架或文案）、error（服务端 `code`/`message` + 重试）、empty（无例子/无命中/无 locator）三态。

### §12.3 引用与数据纪律（冻结）

- `synthetic:true` 一律显示 **「合成例 · 无书页出处」**；不得出现 `[[slug#pN]]` 或 `slug p.N`，不得由客户端拼引用。
- 非 synthetic 的引用只打印服务端 `cite.display`（或 locators 行 `display`）；机器形式 `machine` 仅在出处管理中原样显示。
- `figure=null` 显示「无数字」，空 `<figure/>` 显示「空数字框」；**永不补 5/3**。
- 语料提示常驻：**「本语料仅 7 例（合成），统计仅描述性，不代表历史频率/倾向」**。
- 不做范式断言：UI 不出现「prinner/cadence/regola 命中」；检索只写「低音序列相近」。
- 无雕版谱面；事件表只是事实行，不是乐谱。
- 安全：全部请求 GET，无 POST/PUT/DELETE；不使用 `dangerouslySetInnerHTML`；不加载外部 CDN；错误不显示堆栈。

### §12.4 验收（v0.3 新增；未执行前不得声称视觉通过）

1. 命名：文档/代码中包名、patch id、工具名、前缀与 §12.1 一致；module id 与 panel id 一致。
2. slot：文档与代码同时出现 `main` + `sidebar.panellist`；`grep -R "sidebarRightTabs\|betterSidebar" src/client` 为空。
3. shape：`/examples` 顶层 `{examples,total}`、每项字段与 §6.3 一致；`/locators` 顶层 `{locators,total}`、字段与 §6.4 一致。
4. synthetic：7 个 synthetic 的 `cite` 全为 `null`；UI 对每个显示「合成例 · 无书页出处」，DOM/文案中无 `[[` 与 `slug p.`。
5. figure：`nc03_suspension_4_3` 的 `figure=null` 行在 UI 显示「无数字」，无 5/3。
6. 四视图与 loading/error/empty 均可到达；health 计数与 `/health` 一致。
7. 现有 §9 九道门仍全绿；UI 门禁是**追加**，不替换。
8. 在真实浏览器/新会话验证前，文档与 BUILDLOG 只能写「已实现，待视觉验收」，不得写任何视觉验收已通过或截图验收的结论。
