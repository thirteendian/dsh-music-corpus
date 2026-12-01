# PLAN v4 · 对《AI_PARTIMENTO_PLAN_V2》的落实层增补

> **关系**：`AI_PARTIMENTO_PLAN_V2.md`（446 行）是主计划——产品定位、历史硬约束、四层数据模型、三工作流、研究议程。本文件**不替代它**，只回答 V2 留白的那一层：**用哪台机器上的什么代码，把 L0–L3 跑起来，并以 DSH 侧栏插件的形式交付**。
>
> 此前 `PLAN.md` v1–v3 作废（v1 把数字低音当核心、v2 把书页当坐标轴、v3 另造了一套与 V2 平行的词表）。本文件替换它们。
>
> 凡本文件未提及处，以 V2 为准；本文件与 V2 冲突处集中列在第 9 节。

---

## 0. 我漏读 V2 导致的四处走偏（已改）

| 我的旧方案 | V2 的既有定义 | 现在采用 |
|---|---|---|
| 每个判断回「书页」 | L0 只是档案层，引用是 `source → asset → locator` 的一条 locator | V2，书页降为 `locator.scheme='book_page'` |
| 另造 `observation/hypothesis` 词表 | L3 已有 **pattern card**（低音上下文 + 上方响应分布 + 历史标签 + 证据） | V2，我的表只作 card 的存储实现 |
| 把 `**kern` 当可选优化 | V2 §4.1 已把 `**kern/**fb` 定为 L1 工作副本，MusicXML 只做母版 | V2，kern 进 M0 |
| MVP 先做 UI 再补数据 | V2 §9.2 前两周纯 CLI/脚本，Week 5 才进闭环 | V2，插件壳插在 W3 |

**证据**：`AI_PARTIMENTO_PLAN_V2.md:42-46`（四层）、`:150-162`（格式栈）、`:172-176`（三通道）、`:254-263`（架构管线）。

---

## 1. 增补 A — 插件形态（V2 完全没有的一层）

V2 §5.4 的练习闭环需要「并排看两版实现 → 逐音对齐 → 自己写 → 被检查」，CLI 做不到；但 V2 §9.2 又正确地要求前两周只做数据。所以插件只做**壳**，不做提前的逻辑：

**载体**：`@local/dsh-music-corpus`（工作区 bundle），零构建手写 `client/index.js`（`window.__ModuleLoader__.load({id:<包名>, factory(require)})`，React 由宿主 `require('react')` 提供）+ host `index.js`（`ctx.webServer.register({kind:'prefix', path:'/api/music-corpus'})`，写请求自校验 `Host`/`Origin`/`Sec-Fetch-Site`）。

**一个 tab，三个入口**（对应 V2 三工作流）：

| 入口 | V2 工作流 | 首屏 | 后台调用 |
|---|---|---|---|
| Regole | §5.1 规则层 | 规则清单 + 当前低音的 canonical realization + 违规条 | `GET /rules/apply` |
| Disposizione | §5.1 配声部 | 同一低音的 top-k 历史实现并排 + 差异高亮 | `GET /examples/same-bass` |
| Ricerca | §5.1 模式研究 | 模式卡列表 + 卡内证据（3 正例 1 反例） | `GET /cards` |

**练习闭环 = 一个 `session` 对象**（`Encounter→Analyze→Imitate→Check→Vary→Recall→Transfer→Reflect`，V2 §5.4），落库为 `practice_session(step, started_at, example_id, response)`；插件只负责「停在哪一步、该看什么」，不替人判断。

**为什么不让 LLM 直接读 PDF**：V2 §4.3 已定「给 LLM 能读的谱（**kern 或事件表），不给整本 PDF」。插件里的 agent 工具因此只有：`search_examples` / `get_example` / `get_kern` / `diff_realizations` / `get_card`，全部返回 L2/L3 + locator，不返回页图。

---

## 2. 增补 B — L0–L3 的物理 schema

DDL 已在 `/tmp/dm3/` 实测跑通（17 表 + 5 视图）。映射关系：

| V2 层 | V2 的载体 | 落地表 |
|---|---|---|
| L0 档案 | `source.json` + 页图 + 锚点 + 授权 | `source` / `asset` / `locator` |
| L1 符号 | MusicXML 母版 + `**kern/**fb` + `.mscz` | `score` / `part` / `measure` / `note_event` + kern 视图 |
| L2 关系 | `bass_event` + `slice` + `realization`（JSONL） | `bass_event` / `slice` / `realization` / `analysis_run` |
| L3 模式 | `pattern card` | `pattern` / `occurrence` / `card_stat` / `card_evidence` |
| 练习 | §5.4 八步 | `practice_session` |

**必须守住的四条**（V2 §3.2 的纪律，落到 DDL 上）：
1. `figure IS NULL` 表示「谱上此处没有数字」，**不是缺失**；`figure_type` 另存 `absent/sparse/explicit`。
2. 不设 roman/function 主字段；`degree` + `interval_prev`（半音与全音级双记）才是主表示。
3. `canonical_bass_key = sha1(转调归一后的低音序列)`，存在 `example` 行上，用于同低音分组（`(slug, label)` 有 936 处重名，唯一键必须带页）。
4. 每个 `bass_event` 行都能回一条 `locator`；locator 解析失败落 `pending/missing`，**不静默丢**。

**与 V2 的一处工程补充**：V2 §3.3 的 `examples/<id>/` 目录（`source.json / score.musicxml / score.kern / events.jsonl / pattern_hits.json / README.md`）**必须与 DB 双写**——目录是可移植、可进 git 的交付物，DB 是查询层。`build-db` 从目录重建库，`export` 从库重新生成目录；二者以 sha256 对账。

**引用语法**（全部可校验）：`[[slug#p.N]]`｜`asset://<id>`｜`#b12`（小节）｜`#e5`（note_event）｜`#e5@run_x`（冻结到某次分析）。`#e<N>` 依赖声部切分，重解析会整体错位——所以 `@run` 冻结是硬要求。

---

## 3. 增补 C — `**kern/**fb` 在这台机器上怎么落地

**工具链事实（已核）**：
- `humlib`、`verovio`、`music21` 本机都没装；Homebrew **没有** `hum` formula，npm 也没有 `@humdrum/*` 包。
- `verovio` 有 brew bottle（**6.2.1**，arm64），未装。它的 Humdrum Input 支持 `**kern` 与 `**fb`（`**fb` 转成内部 `F` 元素再排版），且 VHV 的 `fb` filter 能从 `**kern` **自动生成数字草稿**——这正好对应 V2 §4.3「给 LLM 能读的谱」和我们要输出的 `**fb`。
- `MuseScore 4` CLI 可用：`mscore -o out.pdf in.musicxml` 0.8–1.1 s，1.63 MB 数据集往返 4,517 音全等，`<figured-bass>` 往返不丢。

**因此分两条腿**：
1. **解析/生成用自写子集**（不依赖 humlib）：`lib/kern/{parse,emit,to-musicxml}.mjs`，子集先覆盖 pitch/时值/rest/null/barline/`**fb`/`*clef *k *M *met *I`/`*^ *v`。理由：TUDO 的 16 首必须能无损进出，而 humlib 装不上；判据是 **roundtrip 归一化全等**。
2. **渲染交给 Verovio**（brew 装，唯一需要用户点头的依赖）：`verovio score.krn -o score.svg`，`**fb` 自动排版。MuseScore 只做人工编辑（`.mscz`，V2 §4.1 明确它不入存档）。

**体积实测**：MusicXML 382 B/音（1,726,898 B / 4,517 音）；`**kern` 按其 20× 关系估 10–15 B/音 → 25–35×。V2 §4.1 的 20× 是 8 小节示意谱，两者同量级，采纳 V2 的表述、把实测数字并列。

---

## 4. 增补 D — 摄取：把 V2 的估算换成实测

| 通道 | V2 估算 | 实测 | 来源 |
|---|---|---|---|
| A 原生数字（现成 MusicXML/MEI/kern） | 0–2 min/例 | TUDO 16 首直下，0 分钟 | `data.tu-dortmund.de`（CC BY 4.0） |
| B 印刷矢量 PDF → OMR | 3–5 min/例 | insanguine p.4：**8.5 s、LCS 96.7%、11/11 小节** | `research/v3/ingest-channels.md` |
| B 扫描 PDF → OMR | — | 谱线间距 <12 px 必拒；600 dpi 才跑；石版网点不可用 | `research/v2/omr-bass.md` |
| B 屏幕截图 | — | 200% 缩放 5.9 s / 96 音（83/96 一致）；100%、150% 全失败 | 同上 |
| C 手稿/模糊 → 只录低音 | 5–15 min/例 | 手稿 Audiveris 对齐全错（40/210，19%），只能手录 | 同上 |

**一条重要修正**：TUDO 的 `ins_rt/ins_sol/ins_ex` 是同一批 16 首的**低音版与实现版**（`ins_rt` 4,517 音 vs `ins_sol` 4,532 音，staves 都是 1–2），即 **16 组天然的同低音对照**。V2 §7.1 说「16 首不同低音，不能做同低音对照」只对「16 首彼此之间」成立，对 exercises↔solutions 不成立——这使同低音分组在 M0 就有 16 组真数据可跑，不必等 Furno。

---

## 5. 增补 E — 例子切分（page → example）：V2 假设了、但没人解的一环

V2 §4.2 说「以例子为单位、不以页为单位」「先切例子，再 OCR」，但没有给方法。而 partimenti.org 的书是**教学页**：一条规则文字 + 1–4 个 example + 例号 + 脚注混排，一页可能有 6 个例子。

方案（未实测定稿）：
1. 矢量 PDF 先取文本层拿「例号 / Ex. N / 图题」的 bbox（`mutool draw -F stext`）；
2. 谱表行投影（去纸面黑底后）得 system 组；
3. 以「例号上方最近的 system 组」为界切例子，按 y 排序出 `ordinal`；
4. 扫描页退化为「找纸面矩形 → 分左右半页 → 行投影」，即 b4 的发现。

**这是 M0 的第一个技术风险**，必须在 W1 用 3–5 页实测（切分准确率、漏切/多切率），否则 30 例清单无从谈起。

---

## 6. 增补 F — 统计执行细则（与 V2 §6.3 对齐）

V2 已有 support/lift/specificity + 置换 + BH-FDR + LOBO。补三条执行纪律，防止我自己再犯「把教材选例频率当时代习惯」：

1. **三个分母**：example / passage / event，显著性只在 example 级算；event 级只报描述统计。
2. **N_eff**：同一书内重复的 canonical bass key 先折叠，否则长曲刷支持度。M0 即可做（我的建议：进，成本 20 行代码）。
3. **预测增益门**：一个模式要进库，必须证明「给定低音前缀，它比基线多解释了什么」（order-k 对比），否则只是频繁串。
4. **LLM 只搬数字**：claim JSON（`FACT/STAT/INFERENCE/SUGGESTION/GENERATED`）+ 四查校验器（slug+page 存在、quote 是原文子串、数字能在 DB 复算、无则拒答）。

**现在就能做的三个**（不需多声部、不需符号数据）：M6 规则验证回路、O1 独立样本计数、O2 规则立场矩阵（21 本 × 6 维度）。其余全部等 L2 事件表。

---

## 7. 合并里程碑（V2 六周 + 插件轨）

| 周 | 数据轨（V2 §9.2） | 插件轨 | 交付物 |
|---|---|---|---|
| W1 | 30 例清单；schema 冻结；example 切分实测；kern 子集骨架 | — | `schema.sql`、`examples/` 30 个空壳 |
| W2 | 10 例 `events.jsonl`；同低音分组；linter v0 | — | 16 组 TUDO 对照可跑 |
| W3 | 检索 CLI + 50 查询 + P@5/MRR | **P0 壳**：tab 注册 + `/api` 路由 + 只读谱例台 | 侧栏能翻书看例 |
| W4 | 挖掘 CLI + 3–5 模式卡 | **P1**：Ricerca 入口接通 | 模式卡可点开看证据 |
| W5 | 2→3 检索—移植；练习闭环 | **P2**：session 状态机 + Disposizione 并排 | 闭环跑通一次真实练习 |
| W6 | 前后测 / 专家评审 / report | **P3**：打磨、字体、空态、错误态 | 可交付 |

**总人日**：数据 10–11 + 插件 6–7 ≈ 17（比 V2 的 6 周单人略紧，但 M3/M5 可延后）。

---

## 8. 对 V2 的四条修订建议

1. **§7.1 语料表**：TUDO 的 exercises↔solutions 是 16 组同低音对照（见 §4），建议 M0 就用它验证 `canonical_bass_key` 分组，而不是等到 Furno。
2. **§4.1 工具列**：`humlib` 在本机装不上（无 formula/无 npm 包），`**kern` 的读写要自写子集；Verovio 用 brew 6.2.1 装、可渲染 `**fb`。这句要在 V2 里改，否则实现时会踩空。
3. **§3.3 例子包**：加一条「目录与 DB 双写、以 sha256 对账」，否则 CLI 与插件会各读一份、逐渐漂移。
4. **§9.2 Week 1**：把「例子切分实测」列为 M0 的 go/no-go 门——它决定 30 例清单能不能在一周内落地。

---

## 9. 需要你拍板的三件（其余我按 V2 执行）

1. **Verovio 依赖**：允许 `brew install verovio`（6.2.1）吗？不允许的话 `**kern` 只能用 MuseScore 转 PDF 渲染，`**fb` 就画不出来。
2. **在线语料范围**：M0 的 30 例按 V2 §7.2（你的书 10 / Furno 10 / Remes 5 / 其他 5），还是这周先只做 TUDO 16 + 你的书 5（更快，但「同低音多 setting」的证据推迟）？
3. **solfeggio 证据**：你说将来会提供 solfeggio 材料——它是谱（可 OMR/录入）还是文本（只能进 sources）？这决定 `source.kind` 要不要现在就加 `solfeggio` 分支。
