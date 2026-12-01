# nc03 · 4-3 延留（G 大调）

> **合成示例（synthetic）**：不是真实历史谱例，不对应任何书籍页码，`slug/page_no/pdf_page/anchor_label` 均为 `null`。

## 文件

- `score.musicxml`：一个 part、两个 staff；低音 `P1.S1.V1`，上方声部 `P1.S2.V1`。
- `source.json`：元数据（`bass_voice` 只登记低音声部；上方声部由构建器按非低音声部推导）。
- `events.jsonl`：构建生成，不手写。

## 小节布局

| 小节 | 低音 | 数字低音 | 上方声部 |
|---|---|---|---|
| 1 | C3 全音符 | 无 → `figure=null`, `figure_kind=absent` | C4 全音符（同音准备） |
| 2 | G2 拆成两个连线二分音符（各 2 拍） | onset 处 4 + `<extend/>` → `extended`；第 3 拍标 3，位于事件内部 → `figures_within` | C4 二分 → B3 二分，形成 4-3 |
| 3 | C3 全音符 | 两个 `<figure>`（6、4）合并为 `6/4` → `compound` | 全体止 |
| 4 | C3 全音符 | 空 `<figure/>` → `placeholder` | 全体止 |
| 5 | C3 全音符 | 单个 5 → `single` | 全体止 |

## 覆盖特征与测试用途

- T1b：五个低音事件分别覆盖 `absent / extended / compound / placeholder / single`（`single` 与 `extended` 不在同一事件上）。
- `figure=null` 的行存在（第 1 小节），满足“空 figure 行数 > 0”的检查。
- `figures_within` 仅在“延音事件内部还有数字”时非空；跨事件、位于事件 onset 之后的 `3` 记在第 2 个低音事件的 `figures_within`。
- 延留语义：bass G2 与上方 C4→B3 构成 4-3；同音准备是 C4 在 m1 的同音延续。

## 关于 5 小节（与计划矩阵的差异）

计划矩阵只列出 3 个低音事件（`C3 | G2 | C3`），但 T1b 要求本 fixture 的 `bass_event.figure_kind` 一次覆盖 5 种取值，而 `figure_kind` 是每个低音事件一个主值，3 个事件在数学上不可能覆盖 5 种。经与解析器 owner 确认 T1b 扫描的是构建产物 `bass_event.figure_kind` 后，保留矩阵核心 m1–m3，并追加 m4（placeholder）、m5（single）作为“图式类型覆盖尾”；m3 使用 compound，因此 5 个低音事件恰好覆盖 5 种。若上游决定恢复严格 3 小节，需要另设一个专门覆盖尾 fixture，不能只删掉 m4–m5。
