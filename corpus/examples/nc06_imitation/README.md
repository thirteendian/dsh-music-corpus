# nc06 · 五度模仿（D 小调）

> **合成示例（synthetic）**：不是真实历史谱例，不对应任何书籍页码，`slug/page_no/pdf_page/anchor_label` 均为 `null`。

## 文件

- `score.musicxml`：两个 part；P1 为低音（F4 谱号），P2 为上方声部（G2 谱号）。
- `source.json`：`bass_voice=P1.S1.V1`；P2 为推导出的上方声部。
- `events.jsonl`：构建生成，不手写。

## 小节布局（二分音符，4/4）

| 小节 | P1 低音 | P2 上方 |
|---|---|---|
| 1 | D2、F2 | 全体止 |
| 2 | A2、D3 | A3、C4（五度模仿进入） |
| 3 | 全体止 | E4、A4 |

## 覆盖特征

- 两个声部：`texture` 应为 `two_voice`。
- 上方动机 `A3–C4–E4–A4` 是低音动机 `D2–F2–A2–D3` 的“五度模仿”（含八度移位），用于人工/后续算法识别 `imitation_id`。
- 上方声部始终高于低音，跨声部 `interval` 应为非负简单音程。
- 注意：`events.jsonl` 的字段形状没有独立的“模仿关系”字段；若构建器当前不产出 `imitation_id`，本 fixture 仍可用于 `texture=two_voice` 与声部/音程回归，不应在测试中断言不存在的字段。

## 备注

这是“音乐语义存在、但机器字段未必产出”的回归例；请在 corpus/README.md 的覆盖限制中保留这一说明。
