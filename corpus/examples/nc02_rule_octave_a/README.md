# nc02 · 八度规则（A 小调）

> **合成示例（synthetic）**：不是真实历史谱例，不对应任何书籍页码，`slug/page_no/pdf_page/anchor_label` 均为 `null`。

## 文件

- `score.musicxml`：单声部低音，4/4，divisions=4。
- `source.json`：元数据。
- `events.jsonl`：构建生成，不手写。

## 小节布局

| 小节 | 内容 | 时值（quarter） |
|---|---|---|
| 1 | A2 B2 C3 D3 E3 F3 G#3 八分音符 + 八分休止 | 0–3.5，休止 3.5–4 |
| 2 | A3 全音符 | onset 4，时值 4 |

## 覆盖特征

- 小调八度规则的 `1-2-3-4-5-6-#7-1`；G#3 是临时升高导音（MusicXML `<alter>1</alter>`）。
- 从 F3 到 G#3 的 `interval_prev` 是“增二度”类跨半音进行，用于检查 `diatonic` 与 `simple_semitones` 同时参与判定。
- `degree` 序列应为 `1,2,3,4,5,6,7,1`（G# 仍属音级 7）。
- 无数字低音，`figure=null`。

## 备注

与 nc01 的唯一实质差别是调式与 G# 变音；它刻意不改变节奏，便于对比诊断。
