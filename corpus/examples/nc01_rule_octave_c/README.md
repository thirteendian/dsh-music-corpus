# nc01 · 八度规则（C 大调）

> **合成示例（synthetic）**：本目录全部内容由本项目生成，不是真实历史谱例，不对应任何书籍页码，也不附带知识库引用。`source.json` 的 `slug`、`page_no`、`pdf_page`、`anchor_label` 均为 `null`。

## 文件

- `score.musicxml`：单声部低音，4/4，divisions=4。
- `source.json`：来源与特征元数据（本目录唯一元数据入口）。
- `events.jsonl`：构建产物，由 `node src/cli/corpus.mjs build` 生成，**不手写**。

## 小节布局

| 小节 | 内容 | 时值（quarter） |
|---|---|---|
| 1 | C3 D3 E3 F3 G3 A3 B3，各八分音符；末尾八分休止 | 0, 0.5, 1, 1.5, 2, 2.5, 3；休止 3.5–4 |
| 2 | C4 全音符 | onset 4，时值 4 |

## 覆盖特征

- 自然音阶上行 `1-2-3-4-5-6-7`，解决到上方八度 `1`。
- 无数字低音：所有低音事件应有 `figure=null`、`figure_kind=absent`。
- 音级（degree）应为 `1,2,3,4,5,6,7,1`，用于 T1 音级断言。
- T1 期望：8 个 `bass_event`；`onset_q = 0,0.5,1,1.5,2,2.5,3,4`；前七个 `dur_q=0.5`，最后一个 `dur_q=4`；`midi` 从 C3 到 C4。

## 备注

这是“干净基线”，不含数字低音、变音、跨小节延音或附加声部；任何额外的 `figured-bass` 元素都不应出现在本谱。
