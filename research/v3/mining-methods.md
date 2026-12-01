# v3 挖掘方法：这套语料上「发现新规律」能是什么

> 前置：`research/v2/{system-model,bass-analysis,corpus-stats}.md`、`PLAN.md`。本文不复述「一条低音怎么读成结构」，只回答它之外的四问：能挖什么、怎么算、算到多少才敢说、模型在哪一步可以说话。
> 标注：**【书】**书上明写·**【推】**可推出·**【工程】**实现判断·**【实测】**本机数过·**【未验】**未验证。现况：6,866 锚点 / 41 doc（口径见 `corpus-stats.md` §1）；符号数据 **0**（MusicXML 0、`bass_event` 0 行，本轮实测），多声部只能来自用户后续的 MuseScore 编排与 solfeggio。

## 0 先把「发现」拆成三级主张

| 级 | 主张 | 在这套语料上 | 允许的写法 |
|---|---|---|---|
| A 描述 | 「N 个独立谱例中 k 个有 X」 | **可成立** | 计数 + 分母 + 反例 |
| B 关联 | 「X 出现时 Y 的概率高于基线」 | **可成立，需检验** | 置换检验 + FDR + 留一书 |
| C 外推 | 「18 世纪作曲家习惯 X」 | **不可成立** | 只写 conjecture，等外部证据 |

- 抽样框是硬的：锚点 47.2% 在现代研究、47.2% 在规则册，谱例集只 5.6%（`corpus-stats.md` §4）。每个谱例都是作者为讲某条规则挑的，**不是随机抽样**，故频率只能读成「教材选例分布」。C 级句子的证据必须来自语料之外（原始抄本随机抽样、用户提供的实现、solfeggio）。
- 「新」的操作定义：相对两套词表都未命中——(i) 21 份规则册的规则名/术语，(ii) `system-model.md` 七范式字段。命中任一即 **rediscovery**，价值在标定管线，不算发现。
- 发现四门槛（全过才可写 `association-tested`）：① 不在两套词表内；② 跨 ≥3 本互不引用的书；③ example 级去重后仍过 support 阈值；④ 留出样本预测增益 >0（§3）。
- 三层证据不许跨层升格：**Tier A 文本/引用**（现在有）→ 论述层规律；**Tier B 符号**（0）→ 音乐层规律；**Tier C 页图**（有）→ 只产候选，不进统计。

## 1 表示与不变量

| 表示 | token | 用途 | 禁用于 |
|---|---|---|---|
| R1 音程串 | `(Δsemi, Δdia, dir, w)`，w∈{1,.75,.5,.25} 四档节拍权重 | 序列、模进、n-gram；移调不变 | 图式与终止式命名 |
| R2 级数串 | `(degree, Δdegree, w)`，relative `local_tonic` | 图式、RO、终止式落点 | 未定调；♭7/♯4 处 Δdia 无定义 |
| R3 拍栈 | 每 onset `(bass_degree, sorted interval-stack mod12, n_voices)` + 每声部 `Δsemi` | 对位统计、sonority 归纳 | 单声部语料（全空） |

- **两套并联跑**：`bass-analysis.md` §2.4 已证 Δsemi 与 Δdia 互补（五度链被三全音打断、下三度链无 Δdia）。挖掘层加一条硬约束：**R2 只在 `degree_resolvable=true` 时产 token**；把 R1 强行「翻译」成 R2 是本项目最容易发生的数据污染。
- 不变量政策：移调 **T 合并**（R1 天然）；八度 **O 合并**（标 `octave_free`）；调式 **M 不合并**（大调型/小调型是两个 pattern，可并列比较）；逆行 **R 与镜像 I 都不合并**，只作 pattern 卡的 `variants[]`。
- 去重键：`nkey=sha1(Δsemi串‖dur量化0.5拍‖w串)`、`dkey=sha1(degree串)`。同 nkey 跨书 = 重印（Fenaroli/Durante 的例被多本教材重印是已知现象〔推〕），**只算 1 个独立样本**，另记 `n_sources`。`label` 不是唯一键：同书同 label 有 936 处重名（`corpus-model.md` §3）。
- 节奏单独成维：`dur_pattern` 与 `w` 不塞进音高 n-gram，否则同一音型会被节奏切碎成互不相识的 pattern。
- 多声部（用户提供后）：**不存和弦符号**（和弦名已预设分析），只存音程栈与声部进行 token。solfeggio 另加 `syllable[]` 与 `hexachord`：唱名是六声音阶内相对值，跨六声音阶要 mutation（`baragwanath_solfeggio_2020 p.6（PDF p.27）`），**syllable ≠ degree**，不可直接当级数。

## 2 方法清单

| # | 方法 | 输入 | 输出 | 最小 N | 主要失败模式 | 现在 |
|---|---|---|---|---|---|---|
| M1 | 频繁子序列（变量长 n=2–8，support/confidence，闭合模式） | R1 串，按 example 分组 | pattern + support(#example) + confidence + closed/maximal 标记 | ≥5 独立例、总 ≥50 | 长 pattern support 指数衰减；级进被切成大量重叠子串（靠闭合模式消）；例内自相关 | 否（0 事件） |
| M2 | 序列检测（同音程移位重复） | R1 串、窗口 2–5 音 | 模型音程 × 移位音程 × n_modules + 双重读法 | ≥30 条含序列低音 | 级进重复误报；五度链≠模进；同一曲两次出现当两样本 | 检测器可写，统计待数据 |
| M3 | 终止式上下文 | cadence + 前 k 音程 | P(type｜前文)、approach×进入音程列联表 | 每格 ≥5、终止式 ≥40 | 落点 ±1 事件噪声平移窗口（做 ±1 敏感性） | 部分（20 例金标注先跑） |
| M4 | 图式归纳（melody+bass 对） | 成对齐两线：bass 级数串 × melody 音程串 | 候选 `(bass degrees, melody intervals)` + 支持例 + 反例 | ≥8 独立例、≥3 来源 | 装饰把同一图式拆成多个 pattern；名字不能由算法给 | 否（等 solfeggio/编排） |
| M5 | 对位习惯统计 | R3 拍栈 | 每 100 个转变中：平行 5/8、直向 5/8、未预备不协和、未解决挂留、声部交叉、音域越界 | ≥10 例、≥300 转变 | 同 `bass-analysis.md` §2.8；额外：用户编排是**一位现代专家**的实现，统计的是他/她的习惯 | 否（0 多声部） |
| M6 | 规则验证回路 | 规则册一条编号规则 → 谓词 P | precision（全语料）+ **illustration recall**（该书挂在该规则下的例子）+ 反例 | 正例 ≥10、负例 ≥50 | 规则文本模糊（"avoid" 无量化）；教材例子被挑选 → **群体 recall 不可估** | **可做**（仅 bass 可判的规则） |

- M6 是唯一现在就能出结果的验证型方法。recall 只能在「本书挂在该规则标题下的例子集」上算（`illustration recall`），不能算群体 recall——分母不是随机样本；凡报 recall 必须写明分母来自哪个标题。
- M6 的副产品是**规则立场矩阵**：21 本规则册 × 6 个维度（直向五度、5̂ 大三度去向、挂留预备来源、模进内平行五八、临时记号解决、终止式分类）→ 作者×立场表。这是「那个时代的对位习惯」在**文本层**唯一可算的形态（`system-model.md` §7 已列硬/软规则清单，矩阵把清单铺成作者×立场），全部可回查页。
- M1 与 v1 的检索 n-gram 同 token、不同目标：检索问「哪条低音像这条」，挖掘问「哪些顺序在语料里超额出现」。后者必须带零模型，前者不需要。
- M4 前提是「结构音」已标；未标时退化为强拍取样（w≥0.75），并在卡上写明这一点。

## 3 统计纪律

- **三个分母**：example（独立样本，检验单位）/ passage（规则段）/ event（音）。事件级不独立，**显著性只在 example 级算**；报数必须写清分母是哪个。
- 阈值（硬建议）：支持度 ≥5 独立例且 ≥3 书；2×2 每格 ≥5 且总 ≥50 例；扫描 >200 个候选必须 BH-FDR（q=0.10）；**N<50 只报计数、不报显著**；N=20–30 时两组比例差的可检测下限约 0.4（power≈0.5），故 20 例只够「过/不过」。
- **置换零模型（默认）**：在每个 example 内随机重排 token（保长度与音程边际），重算 support，1000 次，`p=(1+#{null≥obs})/1001`。这检验「顺序有意义」，不是「这些音程常见」。整库打乱是错的（会把跨例结构当零假设）。
- 多重比较与留一：全扫 n=2..8 产生 10⁴ 级候选 → 探索扫描报 `n_tests` + FDR；确认性检验一次只测一个假设（α=0.05）。**留一书**（去掉支持最多的书后 pattern 是否还在）+ example 级 bootstrap，两个都过才写 `replicated`。
- 预注册：假设卡先写（UTC 时间戳 + 查询语句 hash），跑完只许改 `status`，不许改 `statement`；改了 statement 就新开卡。
- **预测增益**作「结构性」判据：变量阶 Markov 在 Δsemi/Δdia+w 上拟合，留出 ≥20% example，比较 order-k 与 order-(k−1) 的 bits/event，bootstrap 95% CI 下界 >0 才算 pattern 有预测力。这条挡掉大部分「好看但无用」的频次表。
- 不可做：缺失即无（教材不选 X 可能因为太常见）；anchor 数当 example 数；把 `title` 的作者措辞当谱面事实——实测 1,915 条标题含数字，其中仅 29 条是纯数字串，数字型配对只 136 条，其余多是例号或「cf. Ch. 8, Rule 6」这类**编者描述**。

## 4 模型（LLM）的角色

可做：给已算出的 cluster 起**候选**名（3 个 + 理由 + 反例）；把规则册一段话翻成谓词**草案**；把 N 个 pattern 与反例聚合成人话；从反例提出新假设；唱名/术语对照（须带页）。

绝不可：判「这是 Prinner」（B 上不可分，`bass-analysis.md` §2.5）；从页图猜音高或数字（Tier C 不产数据；OMR 已有 −2 半音系统偏差）；给未计算的数字（support/p/百分比）；改写下结论时删反例；把自己的置信度写进 `confidence`。

强制格式（每条结论一张，入库前过 checker）：

```json
{"claim_id":"obs-0007","statement":"...","status":"count-only",
 "computed":{"query_id":"q-0042","script":"lib/mine/ngram.mjs","input_hash":"sha1:...",
             "n_examples":57,"n_events":812,"counts":{"hit":12,"support":0.21}},
 "evidence":[{"slug":"partimento_art","page":135,"quote":"≤200 字逐字原文"}],
 "counterexamples":[{"slug":"...","page":0,"why":"..."}],
 "falsifier":"若留出例上 support<0.1 则作废"}
```

- Checker（~20 行脚本）：① `slug+page` 在 `index.sqlite` 存在；② `quote` 是该页 chunk 文本去空白后的子串；③ `counts` 每个键都能在 `computed` 找到同名来源；④ `status∈{association-tested,replicated}` 必须带 `test{name,p,n_tests}`。任一不过 → 拒收。
- 模型只许**搬运**数字，不许生成数字：`computed` 里的一切由脚本写，模型只能引用 `query_id`。

## 5 第一批可算的观测

**O1 独立样本数 N_eff（现在，Tier A）**——为全文一切比例定分母。
```sql
-- data/partimento.sqlite；example 由锚点导入
SELECT slug, count(*) anchors, count(DISTINCT book_page) pages,
       sum(title IS NULL OR title='') untitled
FROM example GROUP BY slug ORDER BY anchors DESC;
-- 重印检测（符号层到位后；nkey 列随符号导入物化）：同 nkey 跨书
SELECT nkey, count(DISTINCT slug) books, count(*) rows FROM example
WHERE nkey IS NOT NULL GROUP BY nkey HAVING books>1;
```
产出：book×anchors×pages 表 + `N_eff`（预期明显 <6,866，**未验**，粗估 60–80%）。

**O2 规则矩阵（现在，Tier A）**——21 份规则册的编号标题 → `rule(rule_id, slug, page, no, heading, tags[], decidable_on{bass,upper,figure}, stance)`。
```python
for md in extracted/*.md:                                     # 〔p.N〕分页
    for no, head in re.findall(r'(?<![\d.])(\d{1,2})\.\s+([A-Z][^.]{3,90})', md):
        r = dict(slug=..., page=p, no=int(no), heading=head)   # 非行锚定：Contents 会换行包裹
        r['tags'] = TAG_RULES(head)                            # 挂留/五度链/终止/八度规则/…
        r['decidable_on'] = {'bass': bass_only(head), 'upper': 'suspension' in head, ...}
```
产出：Durante 编号 1–59（换行/OCR 会丢编号，抽后人工核）+ 其余规则册的标题级规则，合成 21 本规则表；`bass-可判` 比例（**未验**，粗估 1/3）；M6 的节点表。

**O3 数字型词表（现在，Tier A，有噪声）**——从 `example.title` 抽 figures（`6/5|4-3|7-6|5-6|#4|9/8`），人工核 50 条估精度，按书型×年代计数。骨架：`re.findall(r'[#♭]?\d(?:[/\-– ]\d){1,3}', title)` 后剔裸例号。产出 20–40 条词表 + 「哪类数字被用来讲哪条规则」共现表。**结论只能写「编者用 X 讲 Y」，不能写「谱上写着 X」。**

**O4 低音运动 → 终止式倾向（需 ≥50 条低音）**
```sql
SELECT m.moto, c.approach, count(*) n, count(DISTINCT e.slug) books
FROM bass_event m JOIN example e USING(example_id)
JOIN cadence c ON c.example_id=e.example_id AND c.start_idx BETWEEN m.idx+1 AND m.idx+4
GROUP BY 1,2 HAVING n>=5;
```
产出：列联表 + example 级 bootstrap CI；报 lift，未过 §3 门槛只报计数。

**O5 序列基线（需 ≥30 条含序列低音）**——`SELECT model_interval, shift_interval, n_modules, count(*) FROM sequence GROUP BY 1,2,3`，与书里「通常 3 个模块」对照。**这是复现检验，不是发现**：不一致时先怀疑检测器（`bass-analysis.md` §2.4 的三种误报）。

## 6 观测卡与假设卡

观测卡：`id / statement（一句，无因果动词）/ corpus_filter（slug + 页范围 + 纳入排除）/ unit / N{examples,passages,events,sources} / counts（带分母）/ counterexamples（slug+页+一句）/ status / evidence（slug+页+quote）/ computed（script+hash）/ alternatives（≥1 个他因）`。

假设卡：`id / from_observation / hypothesis / predicted_if_true / predicted_if_false（须可观测）/ test / pre_registered_at / status / outcome`。

状态机：`count-only → association-tested → replicated | refuted`；`conjecture` 只能来自 C 级外推，且必须挂外部证据。

**防「计数写成结论」四条 lint**：① `count-only` 卡禁用「证明/表明/说明/因此/所有/总是/从不/18 世纪作曲家」；② 句式固定「在 <filter> 的 N 例中，k 例出现 <pattern>（k/N）；反例 j 例，见 <slug p.N>」；③ 百分比必须与分母同行，两组差值必须带 CI 或不写；④ 换 statement 就新开卡（旧卡置 `superseded`），不许原地升级。

## 7 未验与边界

- `N_eff` 无真值（需符号去重）；规则册编号标题的抽取率未测（OCR 标题层级不稳）；预测增益能否在 ~100 例上稳定为正**未验**。
- 用户 MuseScore 编排的规模未知：≥10 例多声部之前，M5 只能报 `needs_second_voice`。
- solfeggio 进入后，「唱名串 × 低音级数」是唯一能直连 18 世纪教学实践的配对；但它同时引入六声音阶 mutation 与装饰问题，M4 的最小 N（≥8 例、≥3 来源）应视为下限。
