# Partimento 即兴/对位语料的 AI 辅助系统：V2 方案

> v2.0｜2026-11-30｜历史原生 · 数字人工标注 · 无数字低音优先
> 配套：research/corpus_inventory.md、research/ml_design.md、research/hist_taxonomy.md
> 本文取代 v0.1 的事件表标签体系与“数字低音 OCR”主线；v0.1 的格式选型与分层思想仍有效。

## 0. 一句话结论

不要把目标定成“让 AI 读谱”。把谱例编译成 **“低音事件 + 上方响应 + 历史标签”** 的关系表，让 AI 做检索、对照、统计、解释；你保留手、耳、判断。历史上 partimento 的内化靠“例子 → 模仿 → 变化 → 即兴”的反复循环，AI 能极大加速其中的检索、比较、反馈和假设生成，但不能替代重复与手感。系统应该像一位 **historical maestro 的助手**，而不是一台自动即兴机。

## 1. 三个目标与一个判断

你的三个目的可以映射为三条工作流：

| 目的 | 工作流 | 系统主要做什么 | 你主要做什么 |
|---|---|---|---|
| 辅助即兴 | **Disposizione** | 给一段低音，检索历史上同/似低音的实现，显示每个低音事件上各声部怎么走 | 在键盘上试、比较、内化 |
| 辅助创作 | **Disposizione + Ricerca** | 给低音加声部、给片段找同类、给候选方案与统计依据 | 判断音乐性、改写、定稿 |
| 研究对位 | **Ricerca** | 挖低音上下文与上方响应模式、做对比统计、出模式卡 | 提问题、校验历史解释、写论证 |

一个判断：**LLM 的强项是符号关系、类比、命名、解释和假设；弱项是精确计数、长谱细读、可靠引用。** 所以正确分工是“代码做耳朵，LLM 做嘴”：音程运算、检索、统计、规则检查由确定性代码做；LLM 只读证据包，负责把关系讲清楚、把假设提出来。

## 2. 历史方法给出的硬约束

这五条直接决定数据模型，不能忽略。

1. **partimento 教学分三阶段，只有前两阶段有书面规则。** Fenaroli/Guarnaccia 的 realization 分三步；第三阶段（diminution、imitation、motivic coherence）主要靠口传（partimento_art p.169）。所以：AI 可以很好地覆盖规则层与 disposizione 层；高级的“把骨架变成有动机、有模仿、有装饰的完整音乐”只能做研究助手，不能做替身。

2. **完全带数字是少数；无数字与“只在例外处标数字”的稀疏数字都是常态。** partimento 规则本质上处理的是 unfigured bass（partimento_art p.99）；进阶练习故意去数字，Fenaroli 有《Quarto libro de Partimenti senza numeri》（compendium_zh p.173–174）。但 18 世纪材料也不是“要么全无、要么全有”：同一首 partimento 在一个源里几乎无数字，在另一个源里数字很密；figured 版常给初学者，unfigured 版给高级学生（partimento_art p.169，例 Durante Gj 244）。**所以数字不是和弦说明书，而是“此处偏离标准解法”的标记。** 你的训练方向——看到低音、自己按规则与模式实现——是对的；数据模型要同时支持“无数字 / 稀疏数字 / 全数字”三种状态。

3. **同一低音允许多种实现，而且“应当”找到不同解法。** 历史教学明确承认 different solutions can and ought to be found（partimento_art p.169）；Furno 的 dispositions 就是同一 movimenti 给出多个 setting（research/corpus_inventory.md）。所以数据模型的核心不是“唯一正确答案”，而是 **同一低音的多个实现族**。

4. **高级 partimento 不总是低音谱号。** Lichtenthal 的定义是“Exercises on a bass, either figured or unfigured”，但高级 partimento 常用任何谱号、频繁换谱号（partimento_art p.11）。数据模型必须记录 clef 与 clef change，不能假设永远是低音谱。

5. **历史术语足够做一套原生标签，不必借 Rameau 后的功能和声。** Fenaroli 1814 已按低音运动给 partimento 分类：sale di quinta、sale di quarta、scende di terza、sale di terza、sale di grado、scende di semitono、scende di quarta、scende di grado、scende di quinta、sale di sesta（didattica_partimento_2020 p.103）；cadenza 按低音运动与上声部分类（paisiello_regole_2008 p.75）；不协和按 2/4/7/9 与准备—解决处理（didattica_partimento_2020 p.47, p.159）。这些才是主标签。

## 3. 数据模型 V2：四层 + 一个例子包

### 3.1 四层

    L0 档案层：PDF/页图 + 书页/PDF 页锚点 + 授权 + 状态
    L1 符号层：MusicXML 4.0（母版）+ **kern/**fb（工作副本）+ .mscz（人工编辑）
    L2 关系层：bass_event + slice + realization 的 JSONL 事件表
    L3 模式层：pattern card（低音上下文 + 上方响应分布 + 历史标签 + 证据）

L1 是“谱”，L2 是“关系”，L3 是“可练习/可论证的单元”。**LLM 主要读 L2/L3，不读 L1 的原始谱面；人看 L1 的渲染图。**

### 3.2 事件表：按“低音事件”切，不按和弦切

一条 bass_event 是低音的一次发声或持续段。字段：

| 字段 | 含义 | 例 |
|---|---|---|
| id | 例子内唯一 | b17 |
| onset / dur | 起拍、时值（以四分音符为单位） | 8.0 / 2.0 |
| pitch | 低音音高 | G3 |
| local_tonic / mode | 局部主音、调式；只用于移调归一与检索过滤 | C / major |
| degree | 相对局部主音的级数；不作功能标签 | 5 |
| interval_prev | 相对前一低音的音程：半音数 + 全音级数 | +5 / +4 |
| direction | up / down / same | up |
| metric_position / metric_weight | 小节内位置、强弱 | 1.1 / strong |
| moto | 历史低音运动类型（Fenaroli 1814） | sale di quinta |
| figure | 数字标记原文；无数字则 null | "6/4" |
| figure_type | none / interval / accidental / compound | interval |
| cadence_context | 是否在终止准备/终止中 | prep |
| clef | 当前谱号；高级 partimento 会换 | bass / alto |
| source | slug + 书页/PDF 页 + 锚点 | partimento_art p.169 |

一条 slice 是低音持续期间上方音响的一次变化。字段：

| 字段 | 含义 |
|---|---|
| bass_event_id / offset | 挂在哪个低音事件、离该事件起点多远 |
| voice_id | S/A/T/B 或 v1/v2/v3 |
| pitch | 实际音高 |
| interval_above_bass | 与低音的半音数 + 全音级数（双记，区分大三度/减四度） |
| chordal_interval | 2/3/4/5/6/7/9 等音程类 |
| motion | parallel / similar / contrary / oblique |
| consonance | perfect / imperfect / dissonance |
| preparation | 不协和的准备音（音高、起拍） |
| resolution | 解决音（音高、起拍） |
| dissonance_type | 2-3、4-3、7-6、9-8 等 |
| texture / imitation_id | 织体、模仿动机编号 |

一条 realization 记录：example_id、voice_count、collection、alignment（到 bass_event 的单调映射）、realization_type（partimento / disposizione / realization）、performer/editor、confidence。

**关键纪律：**

- 不设 roman/function 主字段。degree 只用于移调归一、检索过滤和统计分层；功能和声输出只进 optional_notes，不参与索引和挖掘。
- figure 不是和弦符号。它是“此处偏离标准解法”的指令；无数字要显式记为 null，不能当缺失值。
- 同一低音的不同实现共用一个 canonical bass key：把低音事件序列转调归一后做 sha1；key 相同即同一低音组，编辑距离 ≤ τ 即相似低音。
- 事件表是“可复核”的：每一行都能回到 source 的页码/锚点；LLM 引用时必须带这个锚点。

### 3.3 一个例子包

每个例子是一个目录，而不是散落的文件：

    examples/furno_disp_001/
        source.json        # id, composer, collection, book_page, pdf_page, license, status
        score.musicxml     # 存档母版（含 <figured-bass>，若原件有数字）
        score.kern         # 工作副本（可选，便于 LLM 阅读与 diff）
        events.jsonl       # bass_event + slice + realization
        pattern_hits.json  # 命中的 pattern card id
        README.md          # 这个例子教什么、难点、练习建议

source.json 是引用与授权的唯一入口；events.jsonl 是机器分析入口；README.md 是给人看的。这个“例子包”是策展、引用、训练、复盘的最小单位。

### 3.4 历史原生标签表（主标签）

完整 21 字段表、术语表与现代标签 crosswalk 见 research/hist_taxonomy.md。这里只列进入事件表主索引的字段。

| 字段 | 中文 | 定义 / 取值 | 出处 |
|---|---|---|---|
| doc.figured | 是否带数字 | true/false；另记 figure_density: none / sparse / full | partimento_art p.99, p.169；compendium_zh p.173–174 |
| model.family | 模型族 | regola / moto / movimento / preparamento / cadenza | partimento_art p.100, p.135；paisiello_regole_2008 p.75 |
| bass.motion | 低音运动 | congiunto / disgiunto；上/下；全音阶/半音 | partimento_art p.135 |
| schema.name | 具体低音型 | 5-6↑、8-7-6↑、10-9-8↑、5-6↓、6-6↓、7-6↓、半音↑ | partimento_art p.137–141 |
| cadence.class | 终止类 | di salto / di grado × semplice / composta / doppia；finta / lunga / sfuggita；按作者限定 | partimento_art p.105–107；paisiello_regole_2008 p.75–76；handel_zh p.235 |
| cadence.clausula | 收束音型 | 高音 7-1；中音 5-4-3；次中音 2-1；低音 5-1 | paisiello_regole_2008 p.76 |
| susp.type | 挂留音程 | 2 / 4 / 7 / 9 | partimento_art p.103, p.125 |
| susp.prep | 预备 | 4 须预备；9 只由 3、5；2 不需预备；7 只在上声 | partimento_art p.125–126 |
| susp.resolve | 解决 | 下行级进：4→3、7→6、9→8、2→3/6 | partimento_art p.125；didattica_partimento_2020 p.31 |
| degree.chord | 音级本然和弦 | 1:3-5-8；2:m3-M6；3:3-6；4:3-5；5:M3-5；6:3-6；7:3-6 | partimento_art p.117 |
| ro.variant | 八度规则变体 | 大/小调；上/下行；位置 1/2/3 | partimento_art p.113–116, p.122–123 |
| posizione | 右手位置 | 1=八度；2=三度；3=五度 | partimento_art p.112–113 |
| realization.type | 实现类型 | intavolatura（键盘两行谱）/ disposizione（每声部独立谱表） | partimento_art p.48, p.52；compendium_zh p.166 |
| imitation.role | 模仿角色 | dux / comes / anticipated / stretto | partimento_art p.192 |
| figuration | 音型化 | diminuzione；表面节奏 / 本质律动 | partimento_art p.189；paisiello_regole_2008 p.75 |
| track | 课程轨 | solfeggio / partimento / disposizione / contrappunto | compendium_zh p.166；baragwanath_solfeggio_2020 p.288 |

可选标签（不进主索引）：roman_numeral、function、schema_gjerdingen（Prinner/indugio/Monte/Fonte…）、chord_inversion。

两条纪律：

- **cadenza 必须带 author/source。** 18 世纪对这些术语的处理并不统一：Durante 的 simple 等于 Fenaroli 的 compound（partimento_art p.106）；同一名称在不同作者/集子里所指不同。所以 cadence.class 不能只存一个裸标签，要存 (author, label)。
- **figure 是可选层。** doc.figured=false 时 figure=null 是“此处没有数字”，不是缺失值；不要把 null 当 0 或当“标准和弦”处理。

现代标签（roman numeral、功能、V–I、4–3 挂留的“和弦”解释）只能作为**可选注释**，不能当索引。理由不是“现代理论错了”，而是它会把“低音运动 + 对位响应”这一历史对象压扁成“和弦进行”，从而改变你研究的问题。

## 4. 三个问题的直接回答

### 4.1 谱例怎么存，AI 才能“学”？

**不要指望某一种文件格式让 LLM 直接“听懂”谱子。** LLM 没有听觉，也没有内化的音高空间；它读的是 token 之间的关系。所以正确的目标不是“把谱子塞给 AI”，而是**把谱子里的关系显式化**。

推荐四格式栈：

| 格式 | 角色 | 体积（同一 8 小节示意谱实测） | LLM 可读性 | 数字低音 | 工具 |
|---|---|---|---|---|---|
| MusicXML 4.0 | 存档母版 | 2,636 B（约 **kern 的 20 倍） | 低 | 原生 <figured-bass> | music21、MuseScore、Verovio |
| **kern + **fb | 工作副本/LLM 阅读 | 121 B | 高 | **fb spine | humlib、Verovio |
| ABC | 快速片段/聊天 | 109 B | 中 | 弱 | abc2xml |
| .mscz | 人工编辑 | 二进制 zip | 无 | GUI（Cmd+G） | MuseScore |
| JSONL 事件表 | 分析/统计/校验 | 220 B（简单示意，不是基准） | 最高：关系已显式 | 显式字段 | 自建 |

结论：

- **存档用 MusicXML 4.0。** 它是交换标准，支持 <figured-bass>、多声部、谱号、时值；体积大不是问题，因为它是母版。
- **工作副本用 **kern（有数字时加 **fb）。** 一行一声部、时间从左到右、对齐可见、纯文本、可 diff、体积小；LLM 读 **kern 比读 MusicXML 容易得多。** fb 支持堆叠数字、#、4:3、占位、隐式三度；Verovio 能渲染，但暂不画延长线/连字符。
- **分析与 LLM 推理用 JSONL 事件表 + 模式卡。** 这是“关系层”：每个低音事件上，各声部是什么音程、什么运动、协和与否、怎么准备/解决。LLM 读这个，比读谱面更准。
- **.mscz 只做编辑，不做存档。** 它是二进制/压缩格式，不适合 diff、版本管理和长期保存；编辑完导出 MusicXML。
- **想给 LLM 一段“能读的谱”，给 **kern 或事件表；想让它“解释”，给事件表 + 模式卡 + 页码。** 不要给它整本 PDF 让它自己看——它会漏、会编、会算错。

一句话：**人看渲染图，机器读关系表，LLM 读证据包。** 三种表示各司其职，不要合并。

### 4.2 PDF/图片怎么高效转成 4.1 的形式？

把“OCR 整页”改成“**按例子入库**”。三条通道：

| 通道 | 适用 | 做法 | 人工时间/例（4–8 小节，估算） |
|---|---|---|---|
| A 原生数字 | 已有 MusicXML/MEI/**kern | 直接解析；校验声部/时值 | 0–2 分钟 |
| B 印刷清晰 | partimenti.org PDF、Remes、IMSLP 扫描 | OMR（Audiveris/homr）出 MusicXML → 人工只改音高/时值/声部 → 数字另标 | 3–5 分钟 |
| C 手稿/模糊/你的书 | 手写、低清扫描、复杂排版 | 只手工录低音（MuseScore 或文本），上方声部按需；数字另标 | 5–15 分钟（低音）；15–25 分钟（三声部） |

**操作要点：**

1. **以“例子”为单位，不以“页”为单位。** 一页可能有 3–10 个例子；每个例子一个 id、一个书页/PDF 页锚点、一个状态：raw → bass → bass+figures → realization → reviewed。
2. **先低音，后上方，最后数字。** 低音错一个音，所有模式都错；数字只在“figured 子集”上做，不追求全语料。
3. **OMR 只当草稿。** 不要期待它直接出可用的 <figured-bass>；Audiveris 5.x 会把数字当普通 TEXT，不生成 figured-bass 结构。人工在 MuseScore 里用 Cmd+G 补数字，反而更快。
4. **质检三件套：**（a）音程 linter：每个上方音必须有明确的“与低音的音程”，每个不协和必须有准备/解决或显式例外；（b）同低音交叉检查：同一低音的两个实现，低音必须一致，上方可以不同；不一致就回查；（c）10–15% 双人录入，报 Cohen kappa。
5. **不要追求 100% 全页转录。** 你要的是“结构层”：音高、时值、拍位、声部、谱号、数字。表情、力度、连奏、指法、歌词全部丢弃。

**成本直觉：** 300 个例子 × 5–15 分钟 ≈ 25–75 小时；1000 个例子 × 10 分钟 ≈ 167 小时。**先做 50 个**，验证 schema、检索和练习闭环，再决定是否扩到 300–1000。第 500 个例子的边际价值，远低于第 5 张好模式卡。

### 4.3 partimento 的 OCR 为什么更简单，又难在哪？

你的判断基本正确：partimento 只研究数字低音、pattern、对位，不需要表演专业的表现层。所以：

**更简单的地方：**
- 符号集小：音高、时值、拍位、声部、谱号、数字、小节线、调号/拍号。丢弃力度、表情、连奏、指法、歌词、装饰（装饰可作可选层）。
- 版面相对规整：单行低音或 2–3 行谱表；没有钢琴大谱表那种跨行复杂结构。
- 你可以接受“低音优先”：低音准了，上方声部可以后补；不像表演 OCR 要求每个符号都对。

**更难的地方：**
- **数字是最难的部分**：小、堆叠、手写/印刷模糊、经常省略；而且“没有数字”本身有含义（标准解法），不能当缺失。
- **谱号变化**：高级 partimento 会换谱号（partimento_art p.11）；OCR 若假设低音谱，会把整段读错。
- **多声部 partimento**：不总是一条低音；有些是 2–3 声部，声部归属本身要判断。
- **版面不是“乐谱页”而是“教学页”**：例子、标题、规则文字、脚注混排；先切例子，再 OCR。

所以正确的分工是：**音符/时值/声部用 OMR + 人工校；数字 100% 人工标；低音优先，上方声部按需。** 这正是你说的“自动 + 人工”，也是成本最低的路线。不要把“数字低音 OCR”当主线——目前没有成熟的 figured-bass OCR 模型/数据集，投入产出比很差。

## 5. 三条工作流与练习闭环

### 5.1 Regole：规则层

输入：一段低音（文本/MusicXML）+ 目标声部数。
输出：
- 规则清单：八度规则、终止、2/4/7/9 的准备—解决、平行五八、音域、交叉。
- 历史上同/似低音的 canonical realization（1–3 个）。
- 对你自己的实现的违规报告（确定性 linter）。

LLM 的角色：解释规则、指出“这里为什么是 4–3 而不是 7–6”、引用例子。**实际检查由代码做**，避免 LLM 算错音程。

### 5.2 Disposizione：给低音配声部

输入：低音（带/不带数字）+ 目标声部数。
输出：
- top-k 历史实现：同低音优先，其次相似低音；逐事件对齐；高亮“这里他加了六度，那里他用了挂留”。
- 加声部候选：检索—移植—修复（MVP）；每个候选带统计依据（N 个例子中多少比例）与规则检查结果。
- 练习建议：移调、换声部数、加 diminution、模仿某个动机。

这是最直接服务“即兴”和“创作”的工作流。关键不是给一个“正确答案”，而是给 **3–5 个历史选项 + 差异视图**，让你自己选、自己改。

### 5.3 Ricerca：模式研究

输入：一个问题（“低音上行四度后下行级进，上方通常怎么处理？”）或一段低音上下文。
输出：模式卡——
- 低音上下文 C（音程/方向/拍位/终止类型/声部数）。
- 上方响应分布 R（音程集合、运动、协和/不协和、准备—解决、节奏密度）。
- 历史标签 H（moto/cadenza/preparamento/movimento/imitazione/diminuzione，若有出处）。
- 证据 E（正例、反例、support、lift、specificity、置换 p、BH q、leave-one-book-out 存活率）。
- 练习建议与反例（“这个模式在什么情况下不成立”）。

LLM 的角色：把问题转成查询、解释统计、起草卡片；**数字来自代码，例子来自库，引用必须可复核**。

### 5.4 练习闭环（真正决定学习效果）

1. **Encounter**：AI 给 3–5 个同/似低音的历史实现。
2. **Analyze**：标出低音运动、音程 profile、不协和处理、终止类型。
3. **Imitate**：你在键盘或 MuseScore 写一版（2/3 声部）。
4. **Check**：linter + AI 反馈（每条带例子/页码）。
5. **Vary**：移调、换声部数、加 diminution、模仿动机。
6. **Recall**：遮住谱，凭记忆弹/写；AI 从记忆里抽查。
7. **Transfer**：换一段同 moto/同终止的新低音，看能否迁移。
8. **Reflect**：AI 总结你反复犯的错、已掌握的模式，安排下一次。

历史的“手部+脑部记忆”不能被数据库替代；但数据库可以把“找例子、比对、指出错误、安排变奏”这几件事从几小时压到几分钟，让你把时间花在弹和写上。

## 6. 技术架构

### 6.1 Pipeline

    MusicXML/.mxl / **kern / JSONL / 低音文本
      → 解析与规范化（声部、onset、时值、局部调性、谱号）
      → bass_event + slice 事件表
      → canonical bass key / 同低音分组
      → 乐句与终止切分
      → 特征（音程/级数/拍位/协和/准备解决/模仿）
      → SQLite/Parquet + n-gram 倒排索引
      → 检索 API（同/似低音）
      → 挖掘 CLI（低音上下文 → 上方响应）
      → Verovio 渲染 + 页码引用
      → LLM 证据包 → claim 级校验器 → 报告/卡片

### 6.2 检索

- 主表示：音程序列（半音 + 全音级数双记），转调不变。
- 召回：n=3–6 的 n-gram 倒排，token =（Δ, degree, metric_weight）。
- 重排：加权编辑距离 + LCS；DTW 只补节奏变形。
- 过滤：同低音精确组优先；strict/loose 两档；按局部调性分段。
- 目标：P@5 ≥ 0.7、MRR ≥ 0.75；返回逐事件对齐，不只给分数。

小语料先不上 embedding。embedding 容易把“同风格”当“同低音”，违背任务定义；而且不可解释。

### 6.3 挖掘

两段式，避免组合爆炸：
1. 挖低音上下文：PrefixSpan/SPADE，max_len=8、max_gap=1、min_sup=5 曲目、≥3 作者、必须含特征 token（不协和/终止/跳进/切分）；BIDE/CloSpan 取闭模式。
2. 聚合上方响应：按 bass_event 对齐，统计每个位置的音程/运动/协和分布；support 按曲目/作者双计；lift + specificity（相对去掉最后一个 token 的前缀）；置换检验 + BH-FDR；leave-one-book-out 存活率 < 0.6 不进库。

对比挖掘：2 vs 3 声部、作者/集子、大调 vs 小调、终止 vs 非终止；报 odds ratio、风险差、CI。聚类只作假设来源；簇要专家映射到历史类型，不能反过来用聚类冒充历史分类。

### 6.4 2→3 声部

MVP 是“检索—移植—修复”：
- 找同/似低音的 3 声部实现；
- 对齐低音，用匈牙利算法指派上方声部；
- 抽出被加声部，移调/调音区；
- 跑确定性规则检查（平行五八、未准备/未解决不协和、音域、交叉）；
- 给 2–3 个候选 + 统计依据 + 例子引用。

条件分布模型二期；神经生成只在 >10k 对齐片段后考虑，且必须过规则检查。

### 6.5 LLM 的边界

LLM 只做四件事：查询解析、解释、候选生成、假设起草。
硬规则：
- 闭卷：只读证据包；不足时返回 insufficient_evidence，不补常识。
- claim 级 JSON：每条 claim 带类型（FACT/STAT/INFERENCE/SUGGESTION/GENERATED）和证据 ID/页码。
- 校验器查四件事：ID 存在、页码在锚点索引、数字与统计块一致、FACT 至少一个证据。
- 生成物打“AI 生成候选，非历史例子”水印；不冒充某书某页。
- 红队测试：问不存在的例子、伪造页码、要求“编一个 Fenaroli 谱例”；必须拒答或标 GENERATED。

## 7. 语料与工作量

### 7.1 现有可用语料

| 材料 | 价值 | 限制 |
|---|---|---|
| Remes 2025 Insanguine（CC BY 4.0，MusicXML） | 16 首三声部 realization；机器可读；可验证加声部惯例 | 16 首不同低音，不能做同低音对照 |
| partimenti.org Furno dispositions（PD） | 同一 movimenti 多个 setting；三声部；同低音对照的核心 | PDF，需转写；71 页 |
| partimenti.org 11 家 partimenti（PD） | 覆盖作曲家广；可建低音 incipit 索引 | 多为稀疏数字；需切例子/转写 |
| 你的书中的关键例子 | 最贴合你的教学/研究；可做 personal corpus | 需你选、标、授权 |
| UUPart | 来源索引/concordance | 只有 metadata + 前十个音高 |
| IMSLP / I-Nc / Sanguinetti | 补充/手稿层 | 版本杂、授权/访问待核实 |

纯 unfigured 公开语料几乎不存在；多数是“数字稀疏”。所以不要等“现成的无数字低音库”；**自己从 PDF/手稿抽低音、去数字**，才是核心工作。

### 7.2 建议的 50 例试点

| 来源 | 例数 | 目的 |
|---|---|---|
| 你的书 | 15 | 你最想练/最想论证的例子 |
| Furno dispositions | 15 | 同低音多实现对照 |
| Remes Insanguine | 10 | 三声部 realization 的“标准答案”样本 |
| partimenti.org 其他集 | 10 | 作曲家/风格对照 |

先做 **30 例**（10+10+5+5）就够验证 schema；50 例是舒适规模。不要一上来做 500。

### 7.3 里程碑

| 阶段 | 时间 | 交付 |
|---|---|---|
| M0 | 1 周 | schema 冻结；30 例 source.json + 10 例 events.jsonl；同低音分组 |
| M1 | 2–3 周 | 检索 CLI；50 条查询；P@5/MRR 基线；linter v0 |
| M2 | 3–4 周 | 挖掘 CLI；10–20 张模式卡；专家复核 |
| M3 | 2–3 周 | 2→3 检索—移植—修复；规则检查 |
| M4 | 2 周 | LLM 证据包 + 校验器 + 报告 |
| M5 | 2 周 | 5–10 人试点；前后测；决定是否扩到 300–1000 例 |

## 8. 研究议程：能得出什么“新结论”

先降低预期：以几百到几千例的策展语料，你能做的是**有控制的描述性/比较性结论**，不是“发现一条新的历史规则”。但这已经很有价值，而且可以写成论文/书的论证。

### 8.1 六个可检验问题

| 编号 | 问题 | 方法 | 预期产出 |
|---|---|---|---|
| RQ1 | 某低音运动/终止上，历史上最常见的上方响应是什么？ | 支持度、lift、specificity | 模式卡 |
| RQ2 | 不同作者/集子在同一低音上是否不同？ | 对比挖掘、作者随机效应 | 作者指纹 |
| RQ3 | 数字密度是否标记“偏离标准解法”？ | figure_present vs absent，控制 moto/拍位/终止 | 数字的语用学 |
| RQ4 | 声部数如何改变响应 profile？ | 同低音 2 vs 3 声部配对 | 加声部惯例 |
| RQ5 | 教学难度是否与模式化/装饰程度相关？ | 集子/曲目 metadata + 响应熵 | 教学史论证 |
| RQ6 | 检索式练习是否提升即兴迁移？ | 8 周前后测、未见低音 | 学习效果 |

### 8.2 三个具体假设

- **H1（数字=偏离标记）**：在相同 moto/拍位/终止条件下，带数字的低音事件比不带数字的事件更常出现非默认音程/不协和。若成立，就把“sparse figures”从一个编纂事实变成可量化的教学信号。
- **H2（声部数改变响应）**：3 声部实现比 2 声部更常用平行 6/3、挂留和填充电平；2 声部更常用跳进/休止。用 Furno dispositions 的同低音 setting 做配对检验。
- **H3（作者指纹）**：控制低音运动与终止后，作者间仍有稳定的音程 profile 差异。用混合效应模型 + leave-one-author-out；若存活，说明“作者风格”可以在低音—对位上被量化。

### 8.3 输出格式：pattern monograph

每张模式卡最终可以扩成一节“小型专论”：
1. 术语与历史定义（带页码）。
2. 操作定义（C/R/H）。
3. 语料分布（作者、集子、声部数、时期）。
4. 典型实现（3–5 个对齐例子）。
5. 变体与反例。
6. 统计（support/lift/specificity/q/存活率）。
7. 教学建议（怎么练、先练什么、常见错误）。
8. 未解决问题/可证伪点。

这比“AI 生成一段总结”有价值得多，因为它可复核、可积累、可写进书。

## 9. 团队与 6 周试点

### 9.1 角色

| 角色 | 职责 | 谁来做 |
|---|---|---|
| Maestro / 领域专家 | 选例子、判断历史合理性、练习、最终签字 | 你 |
| Curator | id、页码锚点、授权、状态、QC | 你 + AI |
| Transcriber | MuseScore 录入、数字标注、声部校对 | 你 + AI（AI 做初稿） |
| Knowledge engineer | schema、术语表、事件表、规则引擎 | AI |
| ML engineer | 检索、对齐、挖掘、统计 | AI |
| LLM engineer | 证据包、提示、校验器、界面 | AI |
| Historical consultant | 出处核查、反时代错误 | AI + 你 |

一个人做时，这些是“帽子”，不是全职岗位；AI 可以同时戴几顶，但**历史判断和练习不能外包**。

### 9.2 六周

- **Week 1**：30 例清单；schema 冻结；10 例事件表；source.json 模板。
- **Week 2**：30 例事件表；同低音分组；linter v0（平行五八、不协和准备/解决、音域）。
- **Week 3**：检索 CLI；30–50 条查询；P@5/MRR；错误分析。
- **Week 4**：挖掘 CLI；3–5 张模式卡；专家复核；修正 schema。
- **Week 5**：2→3 检索—移植；练习闭环（Markdown/CLI 即可，不必先做 UI）。
- **Week 6**：前后测/专家评审；决定扩到 300 例或转向；写 report。

### 9.3 验收

- 检索：P@5 ≥ 0.7、MRR ≥ 0.75（50 条查询）。
- 事件表：双编 kappa ≥ 0.8；linter 违规率 < 5%。
- 模式卡：leave-one-book-out 存活率 ≥ 0.6；专家 1–5 分 ≥ 4（正确/历史/可用）。
- LLM：引用有效率 100%；无支撑 claim < 2%；伪造页码测试 0 通过。
- 练习：未见低音的完成时间下降、平行五八/未解决挂留下降、移调迁移提升（8 周前后测）。

## 10. 风险与反面清单

**风险：**
- 语料偏差：存世/数字化/编订偏好；结论只能限定“在本语料中”。
- 历史时代错误：用 roman/function 解释会改变问题；用“和弦”替代“低音+对位”会丢信息。
- 统计过拟合：长曲刷支持度、常见终止抬高 lift；必须按曲目/作者双计 + 置换 + FDR + 存活率。
- LLM 编造：没有证据包就拒答；引用校验是硬门槛。
- 工作量失控：OCR/录入吃掉练习时间；先 30 例，先模式卡。
- 把“数据库”当“学习”：检索不等于内化；必须保留弹、写、背、移调。

**不要做：**
- 不要先微调 LLM 读谱（几十/几百例不够，且不可解释）。
- 不要先建通用数字低音 OCR（没有成熟模型，投入产出比差）。
- 不要用和弦/功能当主索引。
- 不要把数字当和弦符号；它是例外标记。
- 不要追求“唯一正确实现”；历史允许多解。
- 不要没有统计控制就宣布“新规律”。
- 不要让 LLM 生成页码/例子；例子由系统渲染，引用由校验器查。
- 不要为了“全”而录入；为了“用”而录入。

## 11. 立即可做的下一步

**这一周只做一件事：30 例核心集 + 一张模式卡。**

1. 选 30 例：你的书 10、Furno dispositions 10、Remes 5、partimenti.org 其他 5。
2. 冻结事件表 schema（本文 3.2）；先做 10 例，跑通“MusicXML → events.jsonl → 同低音分组”。
3. 选一个你真正想练的低音运动（例如“上行四度后下行级进”或“终止前的 4–3”），做第一张模式卡：3 个正例、1 个反例、support、出处。
4. 用这张卡练一次：检索 → 比较 → 自己写 → linter → 移调 → 复盘。
5. 记录：哪些字段不够用、哪些检索结果不对、哪些解释是废话。**用一次真实练习来改 schema，而不是先设计完美系统。**

如果这一步顺利，再扩到 50–100 例，上检索与挖掘；如果不顺利，问题一定在“例子选得不对/字段不够用/练习闭环没跑通”，而不是“AI 不够强”。

---

## 附：这份方案是怎么来的

四路并行调研（符号格式、OMR、语料、历史 taxonomy）+ 三份综合（语料库存、ML 设计、历史原生标注）。关键的历史约束来自 partimento_art p.169（三阶段、数字疏密、同低音多解）、paisiello_regole_2008 p.75（cadenza/movimento/preparamento/imitazione/diminuzione）、didattica_partimento_2020 p.103（Fenaroli 1814 低音运动分类）与 p.47（2/4/7/9 不协和）；语料事实来自 research/corpus_inventory.md；检索/挖掘/加声部的技术细节来自 research/ml_design.md；21 字段 taxonomy、术语表与现代标签 crosswalk 来自 research/hist_taxonomy.md。v0.1 的格式实测（MusicXML vs **kern 体积、**fb 能力、MuseScore Cmd+G）仍有效，故保留在本文 4.1。
