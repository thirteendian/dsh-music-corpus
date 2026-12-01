# Partimento 系统模型 v2：推导机器的可判定部件

> 调研对象：`/Users/yuxuan/KnowledgeButler/baroque`（20 份规则册 + 41 本书正文）。
> 本文只回答一件事：**一条裸低音（unfigured bass）怎么被读成结构**，每个部件要什么可观测输入、产出什么字段。
> 与 `FEASIBILITY_CODE_V1.md` 的关系：§2.4 已把数字低音降级为独立窄问题；本文写清它的替代物——调式/调性 + 低音型 + 调制 + 对位。
> 标注：**【书】**= 书上明确写的；**【推】**= 可从书上文本推出；**【工程】**= 实现判断，书上没有。
> 页码为书页（`slug p.N`）；`insanguine_rules`、`rule_of_the_octave`、`durante_regole` 无可靠印刷页码，`〔p.N〕` 是合成页号 = PDF 页，下文照抄并注明。

## 0. 三条设计公理

1. **本系统不是「解码数字」的机器。**【书】partimento 的定义本身允许有数字或无数字（`partimento_art p.11`），而"partimento 的规则本质上处理的是无数字低音"（`partimento_art p.99`）；Durante 最早的十四首 `partimenti numerati` 基本无数字（`counterpoint_partimento_2015 p.52`），D-Bsa SA 3 "数字极少"（`counterpoint_partimento_2015 p.79`）。
2. **一条低音对应多条合法实现，机器输出的是「约束集 + 默认填充」，不是唯一解。**【书】Insanguine 现代版编者语："每个谱例只代表该规则的一种可能实现，其他同样优秀的实现可以有不同的旋律与更多的装饰"（`insanguine_rules p.2` 合成页）；`partimento_art p.99`：除非知道这个音"从哪来、到哪去"，否则无法确定给它哪个和弦。
3. **五个部件是并列的「范式」，不是流水线。**【书】`partimento_art p.100` 把全部规则分为五类：基本公理 / 八度规则 / 挂留 / 低音运动 / 换音阶；`partimento_art p.175`："要弹无数字低音，必须分析低音，并在它的运动里认出与这些范式相匹配的段落"。

## 1. 全局状态机

机器沿低音时间轴推进，维持一个游标状态；**每个音先归属一个局部音阶单位，再谈其和弦**：

```
state = {
  tonic_pc, mode,                       # 当前生效的局部调（不是全曲调）
  scale_unit,                           # 本段低音所属的音阶单位 id
  active: none|ro|motion|sequence|schema|cadence,
  cursor_beat, last_bass_pitch          # 推进位置
}
```

- `bass_event.local_tonic` / `mode`（feasibility §3.2 已有）就是这个 `tonic_pc` / `mode`。**局部而非全局**是必须的：`partimento_art p.158–160` 把 Neapolitan 的 `terminazione di tono` / `uscita di tono`（换音阶）定义为一个**局部事件**（几小节或几个小节片段），与现代意义的整体转调不同。
- 【推】所有 `degree`、`interval_above_bass` 的语义都依赖于"当前这个局部主音"，因此换音阶必须同时写一条 `scale_mutation` 记录，否则后面所有度数都会错。

## 2. 部件 1：调式与调性

**输入**：调号、低音首音/末音、临时记号、终止式落点、谱号变化。
**输出**：`tonic_pc`、`mode ∈ {major, minor}`、可选 `ecclesiastical_mode`、`scale_mutation` 事件。

| 子问题 | 判据 | 出处与标注 |
|---|---|---|
| major / minor | 主音上三度的性质（大三度＝大调，小三度＝小调） | 【推】`insanguine_rules p.4`："小调时下行 7̂ 要用小七度"隐含"主音带小三度"就是小调的定义方式；`manfredini_regole_2013 p.33` 引 Gasparini 1708：任何作品"要么由大三度、要么由小三度构成" |
| 教会调式要不要进模型 | **不进推导层，只作标注层** | 【书】8 调式与 12 调式、大小调两套词汇在同一语料里**并存**：`manfredini_regole_2013 p.33`（Tevo 1706 称大小调 `tuoni` 是"很现代的"说法，Marcello 1720 仍在反对"只有两个 tuoni"）；调式可数作 2、8 或 12 种（`baragwanath_solfeggio_2020 p.317`）；8 调式体系很早即普遍（`gregorian_melodic_function p.63`），12 调式是复调合并正副调并补入 Aeolian/Ionian 之后的结果（`jeppesen_counterpoint_1992 p.76`）。【工程】推导只需要 major/minor 二元，`ecclesiastical_mode` 存来供检索与显示 |
| 单音落到几级 | 用音程型做**片段匹配**：连续三个全音级进 ⇒ 上行 RO 的 1̂-2̂-3̂；三个下行级进且首音带大三度 ⇒ sol-fa-mi | 【书】`partimento_art p.115`（"RO 不必是完整音阶，短片段也有效"，并给出上述两条匹配例子） |
| 何时判为换调 | 三条件**同时**满足：(i) 低音运动（上行半音⇒变 7̂–1̂；上行全音⇒1̂–2̂；下行半音⇒新（小）调的 4̂–3̂；下行全音⇒3̂–2̂）；(ii) 特定音程配置（增四度、小二度、大六度）；(iii) 一个终止式或终止进行作确认 | 【书】`partimento_art p.158–160`，并明确"低音运动必要但不充分""需要特定配置""需要终止式确认"。单看低音运动不够 |
| 换调的候选音程表 | 小二度、大二度、小三度、大三度、增四度、大六度、小七度 | 【书】`insanguine_rules p.10`（`variare tono` 的完整列表）；四种基本对（上行半音⇒7̂–1̂、上行全音⇒1̂–2̂、下行半音⇒4̂–3̂、下行全音⇒3̂–2̂）见 `partimento_art p.158–160`。`the_method_1817 p.9` 另有 `REGOLA DELLE USCITE DI TONO` 的四种"出调"名目（该页 OCR 只稳定转写出手位部分，四种对的具体度数需回原 PDF 核对，本文不据它下结论） |
| 判不出主音时 | 用临时记号本身作线索 | 【书】Heinichen 有专门一章"论无数字的 continuo"，完全靠临时记号工作："一取 f♯，前面的调就转进 e"（`heinichen_basso_continuo_2012 p.160`） |

**形式化**：`key_at(t): (accidentals, bass_interval_window, cadence_end_at_t) → tonic_pc + mode + confidence`；`scale_mutation: (bass_interval, acc_pcs, cadence_confirmed) → new_tonic_pc | null`

> 已知循环依赖（【工程】）：定主音要终止式，认终止式要主音。缓解办法是先跑与调无关的判据（`is_tonal=false` 的型，见 §5），再回填主音。全曲主调如何从裸低音判出，**库里没找到直接讲这一点的段落**。

## 3. 部件 2：regola dell'ottava

**输入**：一段连续级进的低音 + 当前局部调 + 上行/下行方向。
**输出**：`ro_span{t_start,t_end,direction,variant,degree_map}`，逐音给出音程集合。

| 级 | Insanguine（大调） | Lorenzini | 差异点 |
|---|---|---|---|
| 1̂ | 3+5+8 | 3+5 | 八度可选 |
| 2̂ | m3+M6（可加 4） | 3+M6 | 4 可选 |
| 3̂ | 3+6 | 3+6 | 上行取 4/3、下行取 4/2 |
| 4̂ | 3+5+6；自 5̂ 下行至 3̂ 时取 2+增4 | 3+5+6 | 4̂ 有三种情形 |
| 5̂ | M3+5+8 | M3+5 | 大三度必须解决到 6 或 8 |
| 6̂ | 3+6；下行取大六度（可加 3、4） | 3+5 | **两家不一致** |
| 7̂ | 上行 3+减5+6；下行 3+6 | 3+减5+6 | |

出处：【书】`insanguine_rules p.3`（合成页）、`lorenzini_regs p.63`、`sala_elementi_small p.57` 与 `p.59`（4̂ 分三例；7̂ 上行 3+5+6 / 下行 3+6）、`rule_of_the_octave p.1–5`（合成页）。

- **触发 / 结束条件**：【推】低音进入一段 ≥3 音、落在同一局部音阶内的连续级进即触发——RO 被教在 `cadenze` 之后，是"终止式的填充"：简单终止式 → 终止进行 → RO 把终止式两根柱子之间的经过音填满（`partimento_art p.114`）。【书】结束于三种情况：低音一跳进就归"低音运动"（`rule_of_the_octave p.1–5`）、遇到终止式（`partimento_art p.114`）、或被具体图式接管（RO 是许多 schema 的基础，但 schema 有自己的音型，`partimento_art p.115`）。
- **方向由"从哪来、到哪去"决定，不由当前音决定**：【书】`partimento_art p.99`；3̂ 上行取 4/3、下行取 4/2（`rule_of_the_octave p.1–5`，机制见 `ijzerman_harmony_2019 p.78–85`：下行的 4̂ 是连接 5̂–3̂ 的经过音）。
- **可宽恕的偏离**：【书】Furno 指出，下行 3̂ 若不从 4̂ 下来可以只给三和弦，跳进离开的 6̂ 同理（`rule_of_the_octave p.1–5`）。
- 版本差异必须进字段：`ro_variant ∈ {fenaroli, insanguine, lorenzini, sala, scarlatti, durante}`（`partimento_art p.114` 列出 Fenaroli/Scarlatti/Durante 三种并行版本，并指出所有版本底下是更一般的"调的基本支柱"`basi fondamentali del tono`）。

**形式化**：`ro: (stepwise_run, local_tonic, direction, variant) → interval_set_per_degree`

## 4. 部件 3：终止式体系

**输入**：局部主音、低音在属音上停留的节拍单位数、低音落点、临时记号。
**输出**：`cadence{start,end,units_on_dominant,class_source_name,approach,subtype,confirmed,evaded,target_tonic}`。

| 类别 | 低音轮廓（可观测） | 判据 | 出处 |
|---|---|---|---|
| semplice | 1̂ → 5̂ → 1̂，属上 1 个节拍单位 | 2 个音程 | 【书】`partimento_art p.105–107`（Fenaroli 定义："低音从调的第一音走到第五音，再从第五音回到第一音"）；`partimento_art p.112` 称它是"最小的有意义单位" |
| composta | 同上，属上 3 个单位，含 4-3 挂留 | 3 个单位 | 【书】`partimento_art p.105–107`；`insanguine_rules p.6`（4-5 然后 ♯3-5） |
| doppia | 属上 4 个单位，5/3 – 6/4 – 5/4 – 5/3 | 4 个单位 + 四音型 | 【书】`insanguine_rules p.6`（合成页逐字给出）；`compendium_zh p.47` 称"3–4–4–3 四度公式" |
| lunga / accadenza | 1̂ 与 5̂ 之间插入下属（IV 或 ii°） | 存在前属和弦 | 【书】`partimento_art p.105–107`、`p.109`；Sala 的说法见 `handel_zh p.273` |
| finta | 有完整终止轮廓但**不落主音**：5̂ 作经过音，6̂ 不配三和弦 | 落点≠主音 | 【书】`partimento_art p.109–111`，并直接对应 Gjerdingen 的 `indugio`（`schema_prototypes p.464`） |
| fuggita / sfuggita | 低音**不走**"上 4 度 / 下 5 度"，改下行三度，或上行全音，或上行半音 | 低音谓词，纯低音可判 | 【书】Walther 1732 原文（`compendium_zh p.55`）："当低音不是上行四度或下行五度——尽管其余声部已备好一个正确终止所需的一切——而是另取一路，即或向下进入三度，或向上一个全音或半音，出人意料地行进，从而避开其通常的进程"。第二型是低音照做而上声部"不用尖锐三度、改用柔软三度"（同页） |
| 半终止 | 停在 5̂ 不解决 | 无后继 1̂ | 【书】`gjerdingen_galant_2007 p.153`："停在倒数第二个低音音级 5̂ 上"；并指出它相对标准终止式在节拍上被前移（6̂ 而非 5̂ 落强拍） |

- **命名不可靠，别做成单一 enum。**【书】`partimento_art p.105–107` 明说各家命名互相冲突：Durante 的"简单"= Fenaroli 的"复合"；Paisiello 的 semplice 含可选 4-3；伪 Paisiello 有 `doppia semplice` / `doppia composta`；Tritto 按节拍单位分四类（semplice 1 / breve 2–3 / composta 3 / doppia 4）。→ 存 `units_on_dominant:int` 作真值，`class_source_name:string` 存该书自己的叫法。
- **第二根轴：落主音的方式。**【书】`paisiello_regole_2008 p.75`：`cadenza di salto` = 跳进到 finalis，`cadenza di grado` = 级进到 finalis。这个判据完全由低音音程决定，**建议直接做字段** `approach ∈ {di_grado, di_salto}`。
- 【推】`fuggita` 与 `finta` 的区别在**哪一层被规避**：fuggita 型 I 规避在低音，finta 规避在和声落点（低音照走 5̂，但不给它解决的 1̂）。
- 终止式是**生成性的**，不只是收尾：`partimento_art p.114` 把"简单终止式"称作"最小的有意义调性陈述"，RO 与终止进行都由它扩张而来。

**形式化**：`cadence: (local_tonic, units_on_dominant, bass_interval_into_final, next_bass) → {class, approach, subtype, confirmed, evaded}`

## 5. 部件 4：低音运动（moti del basso）

**先消歧**——`moto` 在语料里是两个东西，必须拆成两个字段：

| 术语 | 含义 | 字段 | 出处 |
|---|---|---|---|
| `moto retto / obliquo / contrario` | 两个声部之间的相对运动（同向/斜向/反向） | `relative_motion` | 【书】`insanguine_rules p.4`（合成页）、`sala_elementi_small p.157`、`paisiello_regole_1782 p.101` |
| `moto di basso` / `movimento` | 低音自身走出的音程型（及其固定配法） | `bass_motion` | 【书】`insanguine_rules p.11–13` 的两节标题 `MOTI DI BASSO, SOPRA` / `SOTTO`；`paisiello_regole_2008 p.75` 把 `movimenti` 定义为"音阶与终止式之外、尤其是模进模型的标准化进行" |

**输入**：`bass_event.interval_prev{diatonic,semitones}` + `direction` + 是否属于某个模进。
**输出**：`bass_motion_token`，以及该型自带的默认配置。

| 型 | 默认配法 | 出处 |
|---|---|---|
| 上行三度（连续） | 只配第一个音 | 【书】`insanguine_rules p.11` |
| 上行四度 / 上行五度 | 3+5 | 【书】`insanguine_rules p.11` |
| 下行三度再上行级进 | 下行那音 5+6，上行那音 3+5 | 【书】`insanguine_rules p.12` |
| 下行四度 | 小三度+5 | 【书】`insanguine_rules p.12` |
| 下行五度 | 3+5（此处三度须为大三度＝终止功能） | 【书】`insanguine_rules p.12`；`partimento_art p.112` |
| 任何四度/五度跳进 | 必须含五度 | 【书】`partimento_art p.112` |
| 上行半音 | 配六度 | 【书】`partimento_art p.112`（称"最古老的 continuo 规则"） |
| 5-6 / 7-6 / 6-6 / 4-2-6 / 9-8 | 各有固定音型 | 【书】`durante_regole` 全书 59 条按**现象**编号（规则 6–13 预备、14–19 终止、20–22 八度规则、23–37 单音运动、38–41 九度、42–59 模进），其中 5-6 见 `p.26`、模进见 `p.48`（7-6）与 `p.52`（6/5）；`compendium_zh p.397` 的 7-6-Kette |

- **单音程的运动几乎不承载信息**：【书】`partimento_art p.112`："单个音程的低音运动意义很小"，最小有意义单位是简单终止式（两个音程）。
- **有些型与调无关**，这是解析顺序的关键：【书】`partimento_art p.158` 明说"下行三度"这类低音型是 **tonally indifferent**（"所有到此为止的伴奏范式都依赖自然音阶……部分例外是像下行三度这样一个与调无关的低音型"）。→ 字段 `is_tonal: bool`：`false` 的型可以在**尚未定调**时先认出来（正好解开 §2 的循环依赖）。
- 非模进的跳进只有一种：【书】`partimento_art p.158`——"非模进的跳进只有两种可能：三度/六度，与五度/四度；后者只以模进形式出现，所以唯一非模进的跳进是三度运动"。Tritto 的注解："每个下行三度的音都可以当作调的第一音"（同页）。

**形式化**：`bass_motion: (diatonic_interval, direction, is_sequential) → {token, default_intervals, is_tonal}`

## 6. 部件 5：序列与图式

### 6.1 序列：可算法判定的部分

**定义（可直接变成检测器）**【书】`partimento_art p.147–148`：
- 模型 = "至少两个音"构成的一段，模型"尽可能简单，就是一个音程（两个低音音）"；每次出现（含原型）叫 `module`；
- 判据 = 模型按**同一音程**反复移位；
- 命名 = **(模型自身跨的音程, 模型末音到下一模块首音的音程)**，**不是移调音程**。例："上行四度、下行三度" = 模型跨四度、向上移二度；
- 例外 = "下行四度、上行级进"用下行三度移位（`partimento_art p.147–148`）；
- 长度 = 通常 3 个模块（原型 + 2 次移位），4 个罕见；
- **二重读法**：任何两音模型的序列都能从第二个音重新读一遍——"上行四度、下行三度"可以读成"下行三度、上行四度"（`partimento_art p.147–148`）。→ 检测器必须允许同一条低音产出两个候选分段。

**约束（可用于剪枝）**：【书】"上行五度、下行四度"在小调不可用，且最多三次（`partimento_art p.155`）；"下行三度、上行四度"这种型在规则里不存在（`partimento_art p.157`）；mi-contra-fa：模型触及 4̂ 或 7̂ 时会撞出三全音，靠改设计或升高减三和弦的五音来避（`partimento_art p.149`）。

**功能含义**：【书】`movimenti principali` 只触及 1̂/4̂/5̂，配简单三和弦，进行期间"主调的调性控制松弛、几乎悬置"，和弦性质由**模型的调**（第一模块）决定，而不是每个模块各自转调（`partimento_art p.149`）。

**形式化**：`sequence: (bass_pitches, window≥2 notes) → {model_span_diatonic, step_to_next_diatonic, n_modules, alt_reading}`

### 6.2 图式（schema）：可判定但**概率性**

**输入**：局部主音（图式按**度数**定义，不像序列只看音程）+ 每音的 sonority + 节拍位置。
**输出**：`schema_hit{name, prototype_id, span, confidence, features_matched}`。

| 图式 | 特征（低音） | 出处 |
|---|---|---|
| Romanesca | 自 1̂ 级进下行，奇数位 5/3、偶数位 6/3；四个三和弦 1(maj)-7(maj)-6(min)-3(maj)；首事件在强拍 | 【书】`schema_prototypes p.454` |
| Prinner | 低音 4̂-3̂-2̂-1̂；旋律 6-5-4-3；5/3, 6/3, 6/3, 5/3 | 【书】`schema_prototypes p.455` |
| Fonte | 成对出现，前半小调、后半大调低一步；低音走 7̂→1̂ 上行；每对 = 6/3 或 6/5/3 或 7/5/3 后接 5/3 | 【书】`schema_prototypes p.456` |
| Monte | 两个或更多段落，每段高一步；低音连续半音 7̂→1̂ 上行（亦有自然音变体）；6/5/3 后接 5/3 | 【书】`schema_prototypes p.458` |

- **序列与图式是两套坐标，可能同时命中。**【书】Naples 明教的"显式图式"只有三类：终止式、八度规则、低音运动（`what_are_schemas p.2–4`）；"用低音运动来命名图式，只是它所能承载的和声与对位之网的简写"（同处）；`partimento_art p.342` 甚至直接等价："第一段是下行四度、上行级进；也就是说，一个 romanesca"。→ 【工程】检测顺序：先认与调无关的型（`is_tonal=false`）→ 定局部调 → 再跑按度数定义图式；两者共火时都记录，不互相删除。
- **必须带置信度，不能是布尔值。**【书】`gjerdingen_galant_2007 p.434`：边角例子只是"相似"，"客观上一个不同的图式可能更合适"；图式可嵌套（`gjerdingen_galant_2007 p.377` "galant 作品是嵌套图式的 loci classici"，实例见 `p.74` 的逐段标注）。
- 【推】`indugio` 与 `cadenza finta` 是同一现象的两个名字（`partimento_art p.109–111` 明说对应关系），字段上不要重复计数。

**形式化**：`schema_hit: (bass_degrees, sonorities, metric_weights) → {name, confidence}`

## 7. 部件 6：对位约束——硬规则 vs 风格约定

**输入**：两条（或多条）已生成的声部线。
**输出**：`constraint_violation{rule, class, t_start, voices, severity}`。

| 规则 | 类别 | 出处与标注 |
|---|---|---|
| 平行五度、平行八度禁止 | **硬** | 【书】`insanguine_rules p.4`（合成页）："同向运动应避免，以免造成两个五度或两个八度，因为这些是被禁止的"；`sala_elementi_small p.157`、`paisiello_regole_1782 p.101` 同；理由见 `ijzerman_harmony_2019 p.31`（纯协和音把两个音融得几乎听不出是两个独立声部） |
| 不协和音必须**预备**并**解决**到协和音 | **硬** | 【书】`insanguine_rules p.4`："这些若不预备、不解决到协和音之一，就不能使用"；规则系统对每个不协和音都给出"预备协和音 / 产生它的低音运动 / 解决"三件事（`partimento_art p.126`）；预备由哪个低音运动提供有对照表（`sala_elementi_small p.167/169`：低音上五度或下四度⇒用八度预备；上行级进⇒用五度；上行三度⇒用六度；下行级进⇒用三度；解决到大三度，偶尔小三度）；九度可由三度与五度预备，且由三度预备要求低音上行级进（`fenaroli_book3 p.19`） |
| 临时记号⇒强制解决方向 | **硬** | 【书】`partimento_art p.104–105`：升高的音必须上行半音解决，降低的下行；Cotumacci："没有一个临时升高的音不带着它应有的上行解决"；音程层面：增四度→六度、大六度→八度、减五度→三度（`insanguine_rules p.10`） |
| 5̂ 上的大三度必须走 6 或 8 | **硬** | 【书】`partimento_art p.104–105` |
| 同向进行到纯协和音要限制 | **软**（各家不一） | 【书】Insanguine 与 Paisiello 禁直向，Pasquini 只允许反向；`partimento_art p.104` 把这种禁止读作"给初学者的硬规则，日后会放宽"。→ 【工程】默认按 soft 罚分，不硬拒 |
| 模进内部出现平行五/八 | **软（容忍）** | 【书】`partimento_art p.157`：Insanguine 的"上行七度、下行八度"里"平行五度与八度只是被轻微掩饰" |
| "不协和"的边界本身可放宽 | **软** | 【书】`partimento_art p.104`：partimento 理论把七和弦也当协和，"不协和"专指挂留 |
| 隐藏五/八度 | **仅作跨风格参考** | 【书】`jeppesen_counterpoint_1992 p.286–287`（16 世纪严格风格：二三声部禁用，四声部经挂留延迟时可放行）。注意这是**另一个风格**的规则集，不能直接当 partimento 的硬规则 |

- 【工程】**不要**把 16 世纪严格对位整套搬进来充当 partimento 的判据：`partimento_art p.104` 直言规则册"对最基本的声部进行出奇地沉默"。硬规则只保留上表前四行 + 平行五八，其余进 `soft` 通道，只影响评分不影响合法性。【推】对位在此系统中的真正职责是**在多个候选实现之间选一个**，而不是决定和弦本身。

**形式化**：`check(realization) → violations[]`，`class ∈ {hard, soft}`；`hard` 非空 ⇒ 该实现判无效。

## 8. 部件 7：数字低音的正确位置

**结论：数字是"补丁层"，不是主干。** 它承担四件事，其余信息全部由上下文默认。

| 数字承担什么 | 说明 | 出处 |
|---|---|---|
| ① 变音 / 临时记号 | 无数字时，唯一可靠的替代线索就是低音上的临时记号 | 【书】`heinichen_basso_continuo_2012 p.160`；`partimento_art p.104–105`（临时音的强制解决） |
| ② 指定哪一个不协和音及其预备 | 7 / 4 / 9 / 2 各有预备与解决表 | 【书】`partimento_art p.126`、`sala_elementi_small p.167/169`、`fenaroli_book3 p.19` |
| ③ 复合数字的简写 | 如"6/4 意为 6/4/2" | 【书】`durante_regole p.21` |
| ④ 模进内部的音型确认 | 6/5、4/2、6、9/8 等 | 【书】`durante_regole p.48`（7-6 模进）、`p.52`（6/5 模进）；`insanguine_rules p.10` |

**无数字时，谁提供默认值**（【推】，逐条有出处）：

| 情形 | 默认来源 |
|---|---|
| 音处于 RO 段内 | RO 音程表（`insanguine_rules p.3` 等） |
| 音属于某个具名低音运动 | 该运动的固定配法（`insanguine_rules p.11–13`）——这是覆盖面最大的一层 |
| 音属于终止式 | 终止式公式（`partimento_art p.105–107`） |
| 音属于模进 | `movimenti principali` 配简单三和弦（`partimento_art p.149`） |
| 音属于某个图式 | 该图式原型给的 sonority（`schema_prototypes p.454–464`） |

- 【工程】**分层优先级的建议**（书上没有排序，见 §10）：`显式变音/数字 > 终止式 > 图式 > RO > 低音运动默认`。理由是终止式与图式是结构层，RO 与运动是填充层；但这是实现选择，不是史料结论。可以确定的只是**层数**与**无顺序**：`partimento_art p.100` 的五分类是并行的范式清单，不含优先级。
- 【推】`bass_event.figure_type ∈ {none, interval, accidental, compound}`（feasibility §3.2）已经够用；需要补的是 `figure_agrees_with_default: bool`——数字与默认值冲突的那些音才是真正需要人工复核的少数样本。**形式化**：`realize(bass_event) → {default_intervals, overrides[], conflicts[]}`

## 9. 对 feasibility §3.2 的字段增量（工程）

新增四张表，挂在 `bass_event` 的时间轴上；不改 `bass_event` / `slice` 既有语义：

- `scale_unit{id, t_start, t_end, tonic_pc, mode, mut_type, mut_citation}` — §1
- `ro_span{t_start, t_end, direction, variant, degree_map}` — §3
- `cadence{start, end, units_on_dominant, class_source_name, approach, subtype, confirmed, evaded, target_tonic}` — §4
- `sequence{model_span_diatonic, step_to_next_diatonic, n_modules, alt_reading}` / `schema_hit{name, span, confidence}` — §6

`bass_event` 补三个字段：`bass_motion_token`、`is_tonal`（§5）、`relative_motion`（§5 消歧）。

## 10. 实现上最没把握的三处

1. **分层优先级没有史料依据。** §8 的 `数字 > 终止式 > 图式 > RO > 运动默认` 纯属工程判断；`partimento_art p.100` 只给并列的五类，不给覆盖顺序。同一音被两层给出不同配置时，选错会系统性污染整份数据。
2. **图式置信度无从校准。** `gjerdingen_galant_2007 p.434` 明说相似性是概率性的，语料里没有可用的标注集；`confidence` 字段目前只能靠启发式。
3. **定调 ↔ 认终止式的循环依赖**（§2）。`is_tonal=false` 的型能先解一部分，但小调里 7̂ 的升降又依赖调式判定（`insanguine_rules p.4`），残余循环未消。
