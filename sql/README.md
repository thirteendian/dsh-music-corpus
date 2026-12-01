# sql/ — 派生索引结构（v4）

本目录只有两个文件，按序执行即可得到 `user_version = 4` 的派生索引：

1. `01_schema.sql` — 9 张业务表 + 2 张本轮新增表（`slice`、`ngram`）与索引/触发器；
2. `02_views.sql` — 3 个视图（`v_bass_current`、`v_voice`、`v_backlink`）。

数据库是**目录包的派生产物**，不是真相：`corpus/examples/<id>/` + `corpus/locators.json` +
`corpus/pending/` 才是唯一真相。任何时候可以删库重建；`node src/cli/corpus.mjs build`
会从目录包重新生成，`build --check` 会从零重算并与现有库比对（T4）。

```bash
# 仅供结构检查/手工排查时直接建库；正常路径请用 CLI build
sqlite3 data/corpus.sqlite < sql/01_schema.sql
sqlite3 data/corpus.sqlite < sql/02_views.sql
```

## dm3 → v4 修正清单（契约 §3.4）

| 项 | dm3 现状 | v4 决定 | 理由 |
|---|---|---|---|
| 表数量 | 17 表 5 视图 | **只迁 9 表**，新增 `slice`、`ngram`；`pattern/occurrence/annotation/observation/observation_item/hypothesis/evidence/job` **8 表不迁** | 本轮无范式判定/无 UI 标注/无证据链；空表会被误读为"支持"（INV7） |
| `figure_type` | 用 `'none'` | **改名 `figure_kind`**，值域 `absent\|placeholder\|single\|accidental\|compound\|extended` | `'none'` 与"没数字"歧义；三态必须可 SQL 区分（INV1） |
| 三态表达 | 单列 + `'none'` | `figure` 可空 + `figure_kind` 双 CHECK | 见 `01_schema.sql` bass_event |
| `bass_event.conf` | 有 | **删** | 与 `figure` 重复且无出处 |
| `figure_agrees_with_default` | 有 | **删** | 需要"默认 5/3"这个概念，违反 INV1 |
| `bass_event.motion_token` | 有 | **删** | 与 `slice.motion` 职责混淆；motion 属 slice |
| `figure_type` 密度 | 无 | 新增**例子级** `score.figure_density ∈ absent\|sparse\|explicit` | 检索需要"有数字/无数字"筛选 |
| `interval` 表示 | 单字段 | `interval_semi`（简单化 0–11）+ `interval_dia` + `octaves` + `compound` | V2 §3.2 双记 |
| `bass_event` 音程 | 未定符号 | `interval_semi/interval_dia` **有符号** + `direction` 一致 CHECK | 可复现、可测 |
| `slice` 表 | dm3 **没有** | 新增 | 上方音与低音的关系必须可查 |
| `user_version` | 3 | **4** | 结构不兼容；不冒充 dm3 的 3 |
| `fixtures.sql` 数值 | 若干 | **一行不采信** | 未经测试的历史草稿 |

## 与契约的对应

- `bass_event`：三态 `figure`/`figure_kind` 双 CHECK；`interval_semi`/`interval_dia`
  带符号；`direction` 与音程符号一致 CHECK；`metric_bucket` 由 `metric_weight` 派生
  （1.0→0、0.75→1、0.5→2、0.25→3）。
- `slice`：`interval_semi/interval_dia/octaves/compound/quality`；`consonance` 由简单音程
  判定（0/7 perfect、3/4/8/9 imperfect、其余 dissonant）；`compound = octaves > 0`。
- `locator`：`book_page` 定位符必须有 `source.slug`（触发器 `trg_locator_book_needs_slug`，
  报 `E_CITE_NO_SLUG`）；`resolve_state ∈ ok|pending|missing`。引用只从 locator 生成，
  机器形式 `[[slug#pN]]`（见 `src/core/cite.mjs`）。
- `ngram`：token 形如 `'Δsemi,Δdia,bucket'`，`n ∈ 3..6`；本轮的范式/occurrence 检索
  不落表（`pattern_rows = occurrence_rows = 0`）。
- 视图 `v_bass_current` 是检索/引用取数的唯一入口；`v_voice` 还原声部；`v_backlink`
  给出 locator ↔ score 的可回查路径。

## 可确定重建

`build` 写库时 `score.content_hash = sha256(score 字节 + "\n" + events.jsonl 字节)`。
同一目录包重复 build 得到同一 `index_hash`（17 位 hex 的排序后
`example_id\0content_hash` 行的 sha256）；`jsonl` 事件的 `built_at` 是唯一时间戳，
不参与任何内容哈希。手工改库后 `doctor` 会从 `note_event` 重算并报
`E_INTERVAL_DRIFT` 等错误，不会静默接受漂移。
