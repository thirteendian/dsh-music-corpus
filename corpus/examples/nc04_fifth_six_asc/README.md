# nc04 · 5-6 上行（F 大调）

> **合成示例（synthetic）**：不是真实历史谱例，不对应任何书籍页码，`slug/page_no/pdf_page/anchor_label` 均为 `null`。

## 文件

- `score.musicxml`：单声部低音，F 大调（`fifths=-1`），4/4，divisions=4。
- `source.json`：元数据。
- `events.jsonl`：构建生成，不手写。

## 小节布局

| 小节 | 低音 | 数字低音 |
|---|---|---|
| 1 | F2 G2 A2 Bb2，各四分音符 | 5, 6, 5, 6/5（compound） |
| 2 | A2 G2 F2 各四分音符 + 四分休止 | 6, 5, 6；休止处无事件 |

## 覆盖特征

- 低音级进上行时数字在 5 与 6 之间交替，用于检查 `figure` 文本与 `figure_kind`。
- Bb2 使用 `<alter>-1</alter>`，`midi=46`、`degree=4`；调号 `fifths=-1`。
- Bb2 的数字由同一 `<figured-bass>` 内的两个 `<figure>`（6、5）拼成 `6/5`，`figure_kind=compound`。
- 第 2 小节末为四分休止，低音事件应在 F2 后结束，不产生休止事件。

## 备注

“5-6 上行”在本回归例中以逐音数字标记近似表达；不声称它是一段真实历史进行。
