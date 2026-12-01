# nc07 · 中途换谱号（C 大调）

> **合成示例（synthetic）**：不是真实历史谱例，不对应任何书籍页码，`slug/page_no/pdf_page/anchor_label` 均为 `null`。

## 文件

- `score.musicxml`：一个 part、一个 staff、两个 voice；低音 `P1.S1.V1`，内声部 `P1.S1.V2`。
- `source.json`：`bass_voice=P1.S1.V1`；内声部由构建器推导。
- `events.jsonl`：构建生成，不手写。

## 小节布局

| 小节 | 谱号 | 低音 voice 1 | 内声部 voice 2 |
|---|---|---|---|
| 1 | F4 | C3 全音符 | E4 二分、G4 二分 |
| 2 | 开头改为 C4 | G3 全音符 | C3 二分、二分休止 |

## 覆盖特征

- 第 2 小节的 `<clef><sign>C</sign><line>4</line></clef>` 只改变读谱位置，不改变音高：G3 仍是 G3（midi 55），`degree=5`。
- 低音事件的 `clef` 应取该音所在小节实际谱号：m1 为 `F4`，m2 为 `C4`。
- 内声部在第 2 小节出现 `C3`，低于低音 `G3`，可用于检查 `bass_conflict` 类标记。
- 注意：`events.jsonl` 字段形状没有独立的 `bass_conflict` 字段；若构建器当前不产出该标记，本 fixture 仍用于“换谱号不移调”与双 voice 回归，不应断言不存在的字段。

## 备注

“换谱号 ≠ 移调”是本例的核心：不要按谱号把 G3 重算成其他音高。
