# Partimento 语料系统：代码级可行性分析与实施计划（V1）

> 日期：2026-11-30｜依据：`docs/AI_PARTIMENTO_PLAN_V2.md`（下称 PLAN_V2）、`docs/AI_PARTIMENTO_PIPELINE.md`、`research/ml_design.md`、`research/corpus_inventory.md`
> 配套实测：`research/spikes/omr/REPORT.md`、`research/spikes/symbolic/REPORT.md`、`research/spikes/kbvec/REPORT.md`、`research/spikes/integration/REPORT.md`
> 结论一句话：**这件事可行，但可行性不在“训练一个懂 partimento 的模型”，而在“把谱例编译成可检索、可引用、可校订的关系表”；代码量不大，语料校订才是主成本。**

---

## 0. 执行摘要

### 0.1 五个判决

| # | 问题 | 判决 | 依据 | 置信度 |
|---|---|---|---|---|
| 1 | 清晰印刷 PDF/图片 → MusicXML，能否自动化？ | **半自动路线可行，但本机尚未跑通 Audiveris**（下载超时，未实测）。已实测排除 MuseScore；OMR 草稿 + 人工 3–5 分钟/例；手稿不 OMR | OMR spike（Audiveris 未实测）；MuseScore 7 次对照；PLAN_V2 §4.2 | 中高 |
| 2 | 数字低音能否跟着 OMR 一起出来？ | **不能作为主线路**。OMR 把数字当文字/装饰，不生成 `<figured-bass>`；tesseract 字符率 87–89%，但没有 x 坐标/堆叠关系，净收益接近 0；MVP 100% 人工标 | OMR spike §4.4；Audiveris TEXTS；PLAN_V2 §4.2 | 高 |
| 3 | 现有 MusicXML → 事件表 → 检索，是否可行？ | **完全可行，且不需要 GPU/训练**。stdlib 解析 + SQLite 倒排 + 编辑距离即可；真实 1.6 MB 曲集 76 ms 解析 / 598 ms 建表 / 1,876 事件 / 9,145 slice / lint 0 错；10k 例索引约 26 MB | symbolic spike；Remes 真实 MusicXML 实测 | 高 |
| 4 | 卡片/例子是否该按知识库向量化？ | **该做成语料库知识库，但不该把音乐向量化**。符号序列走精确/近似检索，文本走 FTS5 BM25；embedding 只对卡片/README/书页解释做可选第三路 | kbvec spike；PLAN_V2 §6.2 | 高 |
| 5 | 做“程序”还是“插件”？ | **Python 包 + CLI 是内核，MCP server 是插件面**；Cherry skill 只做教学脚本，Obsidian 只做记录，Web UI 推迟 | integration spike；DSH 已有 stdio MCP 生产样例 | 高 |

### 0.2 工作量总表（不含语料录入）

| 模块 | 内容 | 可行性 | 预估人日 | 主要风险 |
|---|---|---|---|---|
| 数据契约 | `source.json` / `bass_event` / `slice` / `card` schema；引用校验 | 高 | 2–3 | 字段设计反复 |
| 解析与事件表 | MusicXML/`**kern`/文本低音 → events.jsonl | 高 | 5–7 | 声部归属、局部调性 |
| 规范低音与索引 | canonical key、n-gram 倒排、SQLite | 高 | 4–6 | 相似度阈值 |
| 检索与对齐 | 召回 + 编辑距离/LCS 重排 + 逐事件对齐 | 高 | 4–6 | P@5 达标 |
| 规则检查 | 平行五八、不协和准备解决、音域、交叉、数字完整性 | 中高 | 4–6 | 规则出处与误报 |
| 挖掘与卡片 | PrefixSpan、support/lift/FDR、卡片模板 | 中 | 4–6 | 30 例过拟合 |
| OMR 管线 | 页面切分、Audiveris 批处理、校订 SOP、QC | 中 | 5–8 | 扫描质量、数字 |
| 2→3 声部 | 检索—移植—匈牙利指派—lint | 中 | 4–6 | 音乐性不可保证 |
| MCP/集成 | 9 个只读工具、DSH/Cherry 接入 | 高 | 3–5 | 引用双源、技能登记 |
| LLM 证据包 | claim schema、校验器、不足证据降级 | 中高 | 4–6 | 幻觉页码 |
| **全量合计** | P0–P6（含 OMR、挖掘、2→3、证据包） | | **40–55 人日** | 全职 8–11 周；兼职 3–4 个月 |
| **其中 MVP** | P0–P4（数据契约+核心+检索+lint+MCP+coach） | | **15–22 人日** | 6 周试点可跑通 |

> 注：PLAN_V2 的 6 周里程碑是“有助手 + 语料录入顺利”的乐观值。代码本身不是瓶颈；50 例的校订、听辨、数字标注才是。

### 0.3 建议的第一周

不要先写 OMR，也不要先接 Cherry。第一周只做三件事：

1. **冻结 schema**：`source.json`、`bass_event`、`slice`、`card` 四个 JSON Schema；写一个 `cite.py`，让任何页码都必须能解析到 `kb/index/notation_index.jsonl`。
2. **手工做 10 个例子**：从 Furno dispositions 或 Remes Insanguine 里选 10 个 4–8 小节；MusicXML 母版 + events.jsonl + README + source.json。
3. **跑通一条查询**：`partimento search --bass "F G A Bb A G F" --voices 3 --top 5` 返回 top-5 + 逐事件对齐 + 合法引用。

这条最小闭环同时证明“能查”和“不会编”。后者比前者重要。

---

## 1. 中心点修正：MusicXML 不是中心，「例子包」才是

### 1.1 用户设想 vs 建议模型

用户设想：

```
PDF/图片 ──→ MusicXML（中心） ──→ 往下分析
```

这个设想方向对，但中心点选窄了。**MusicXML 只是 L1 符号母版**；它不携带出处、授权、校订状态、渲染图、人工判断，也不携带“这条低音有几种历史实现”。如果只以 MusicXML 为中心，三件事会立刻丢失：

1. **引用**：这段谱从哪本书、哪一页、哪一行来？
2. **授权**：能不能再分发？Remes 是 CC BY 4.0，partimenti.org 是 PD，Audiveris 是 AGPL——这些不能丢。
3. **状态**：这是 OMR 草稿、人工改过、数字标过、还是已复核？没有状态机，30 例之后无法判断哪条能进统计。

建议的中心是**例子包（example package）**：

```
                 ┌────────────────────────────────────────────┐
                 │  examples/<collection>/<example_id>/       │
                 │    source.json      ← 出处/授权/状态/哈希   │
                 │    score.musicxml   ← L1 母版（存档）       │
                 │    score.kern       ← 工作副本（LLM 读）    │
                 │    events.jsonl     ← L2 关系（代码生成）   │
                 │    pattern_hits.json← L3 命中（可选）       │
                 │    render.png       ← 人看                 │
                 │    README.md        ← 人读/卡片素材         │
                 └────────────────────────────────────────────┘
        ▲ 左翼：OMR/手录                         │ 右翼：编译/检索/挖掘
        │                                        ▼
  PDF/页图/手稿                         events → index → search/mine/cards
```

### 1.2 为什么是“包”而不是“文件”

| 需求 | 单个 MusicXML | 例子包 |
|---|---|---|
| 回到书页 | 不能 | `source.json` 存 slug/book_page/pdf_page/anchor |
| 授权 | 不能 | `license` + `provenance` |
| 判断能否进统计 | 不能 | `status` + `history` |
| 同一低音多实现 | 不能 | `example_id` + `canonical_bass_key` 分组 |
| 复现 | 不能 | 文件哈希 + 生成命令 + schema_version |
| LLM 读取 | 整份 XML 太重 | `score.kern` / `events.jsonl` / `README.md` 分层 |

### 1.3 四层与两翼

沿用 PLAN_V2 §3 的四层，但把“例子包”明确为 L1 的容器：

- **L0 档案**：PDF/页图 + 书页/PDF 页锚点 + 授权 + 扫描质量。
- **L1 符号**：`score.musicxml`（存档母版）+ `score.kern`（工作副本）+ `.mscz`（只用于人工编辑，不进库）。
- **L2 关系**：`events.jsonl`（bass_event + slice），由确定性代码生成。
- **L3 模式**：`pattern_hits.json` + `cards/*.md`，由挖掘/人工写作生成。

**左翼**解决“符号从哪来”；**右翼**解决“符号能回答什么”。两翼共用一个 `example_id` 和一套 `cite`。

### 1.4 命名与 ID 规则（建议直接冻结）

```
example_id = <collection>_<source>_<number>      例：furno_disp_001
bass_event_id = be_<zero-padded 4>               例：be_0003
slice_id = sl_<bass_event_id>_<offset>           例：sl_be_0003_0
card_id = card_<topic>_<nnn>                     例：card_suspension_4_3_001
```

- `collection`：`furno_disp`、`insanguine_16`、`partimento_art` 等。
- `source`：书/手稿/数据集内的短名。
- 所有 ID 只允许 `[a-z0-9_]`；显示名放 `title`，不要拿标题当主键。
- 每个包一个 `content_hash`（对 `score.musicxml` + `events.jsonl` 的 sha256），编辑后必须变。

---

## 2. 左翼：PDF/图片 → MusicXML

### 2.1 先判定输入类型，不要一条管线打天下

| 输入类型 | 特征 | 默认路线 | 每例人工时间 |
|---|---|---|---|
| 原生数字谱 | 出版商/数据集给的 MusicXML、MEI、`**kern`、MuseScore 文件 | 直接导入 + 校验，不 OMR | 0–2 分钟 |
| 清晰印刷 PDF | 300dpi 以上、页面平、五线清晰、少装饰 | Audiveris 草稿 + MuseScore 改 | 3–5 分钟 |
| 老旧印刷/扫描 | 倾斜、断线、音符粘连、纸张透印 | OMR 只做参考，或直接手录低音 | 8–15 分钟 |
| 手稿/模糊 | 笔迹、非标准记谱、数字堆叠 | 不 OMR；只手工低音，上方留空或另找实现 | 5–15 分钟（三声部 15–25） |
| 只有数字低音条带 | 谱面清晰但数字多 | 谱面 OMR + 数字人工/半自动 | +2–4 分钟 |

**判定原则**：先看“错了以后能不能发现”。清晰印刷的 OMR 错误（漏音、错八度、错声部）在 MuseScore 里肉眼可见；手稿的 OMR 错误会让你花更多时间找错，不如手录。

### 2.2 清晰印刷 PDF 的默认管线

> **验收状态**：这条管线的两端已在本机实测——PyMuPDF 渲染、MuseScore 渲染、tesseract 数字条带都跑过；中间的 **Audiveris 一步尚未跑通**（GitHub 下载 ~35 KB/s，5 分钟只到 3 MB，未安装）。所以它是“文档 + 接口验证过的路线”，不是“端到端已验收”。

```
PDF
 │ 1. 渲染 300–400dpi（PyMuPDF / pdftoppm）
 ▼
页图 PNG
 │ 2. 谱表检测 + 系统分组 + 例子切分
 ▼
example crop（含标题/例号/边缘）
 │ 3. Audiveris batch: -batch -export -output ...
 ▼
.mxl（压缩 MusicXML）
 │ 4. 解压 → MusicXML；MuseScore 打开校订
 ▼
score.musicxml（人工改音高/时值/声部/谱号）
 │ 5. 数字低音人工标注（MuseScore Ctrl+G）
 ▼
score.musicxml（含 <figured-bass>）
 │ 6. 导出 MusicXML 4.0；运行 QC；写 source.json
 ▼
examples/<collection>/<id>/
```

#### 步骤 1：渲染

```bash
# 单页、300dpi；PDF 页从 1 开始
python3 - <<'PY'
import pymupdf
doc = pymupdf.open("original/B09_partimento_art.pdf")
page = doc[75]                      # PDF p.76
pix = page.get_pixmap(dpi=300)
pix.save("work/B09_p76.png")
PY
```

参数建议：300dpi 起步；小字体/密集数字用 400dpi；不要超过 600dpi（Audiveris 会慢，收益递减）。彩色封面/黄纸先转灰度，但保留原图。

#### 步骤 2：页面切分

已有资产：`tools/kbgen.py` 的 `detect_staves` / `merge_staves` / `caption_match` / `render_page`，`tools/staff_test.py` 的 gap-tolerant 谱表检测。建议流程：

0. **先查 `kb/index/page_map.csv` 的 `half`**：很多书是两页合扫（B09 的 PDF p.76 = 书页 136/137 的 L/R，不是 135）。先按 `half` 裁成单页，再谈 system/例子；否则页码和谱表都会错位。
1. `detect_staves` 得到每条谱表的 y 区间；
2. 按间距聚类成 system（通常 2 行谱表 = 1 个键盘 system）；
3. 用标题/例号正则（`Example|Esempio|Ex\.|No\.|\b\d+\.`）定位候选边界；
4. 没有标题时，用“大空白 + 双纵线/终止线”做边界；
5. 输出 `crops.json`：`[{example_id, x0,y0,x1,y1, system_indices, caption}]`；
6. 人工在 `crops.json` 上改 2–3 个框，比在 GUI 里拖框快。

**失败模式**：跨页例子、双栏排版、例子标题在上一页、装饰性花边被当成谱线。对 50 例试点，允许 10–20% 手工框。

**引用纪律**：`source.json` 同时存 `book_page`、`pdf_page`、`half`；`cite.py` 用 `(slug, book_page)` 反查 `notation_index.jsonl`，不要拿 PDF 页当书页。B09 的 page_map 有 400 行（200 个 PDF 页 × 2 half），这类书必须按 half 处理。

**B09 实测（31 页样本）**：PDF 70–100 共 31 页，**23 页有谱、8 页纯文字**；有谱页平均 4.8 个 system（中位 5，范围 1–11）。PDF p.76 = 书页 136/137，右半是 EXAMPLE 9.32 “5–6 ascending”，a)–d) 四个子例，8 个五线组 = 4 个 system；PDF p.92 = 书页 168/169，两页纯文字、0 谱表，**不能当 OMR 样本**。`detect_staves` 在整张跨页 5100×3509 上返回 **0** 个五线组，裁右半 2550×3509 才返回 8 组——所以“先按 half 裁”是硬前提，不是优化。

#### 步骤 3：Audiveris

```bash
# Audiveris 5.11.0，Java 21；-batch 无 GUI，-export 出 MusicXML
/Applications/Audiveris.app/Contents/MacOS/Audiveris \
  -batch -export -output work/omr/B09_p76 \
  work/B09_p76.pdf
# 产物：work/omr/B09_p76/B09_p76.mxl
unzip -o work/omr/B09_p76/B09_p76.mxl -d work/omr/B09_p76/unpacked
```

- Audiveris 是 AGPL：**作为独立进程调用**（CLI），不要把它的代码链接进你的包；如果要分发整套工具，注意 AGPL 义务。
- 批处理时加 `-save` 可以在每步成功后保存 `.omr`，便于中断续跑。
- `-sheets 1 3-5` 只处理指定页；`-swap` 处理大书时换出页。
- 如果 PDF 是多页书，建议**先切例子再 OMR**，不要让 Audiveris 把整本书当一个 book（它会尝试合并系统/谱表，反而更容易错）。

#### 步骤 4：MuseScore 校订

```bash
# MusicXML → PNG/PDF，做视觉对照；这条在本机实测可用
/Applications/MuseScore\ 4.app/Contents/MacOS/mscore \
  -o work/render/example_001.png work/example_001.musicxml
```

**重要实测**：MuseScore 4.5.2 的 CLI **不能导入 PDF/PNG**（`rc=40`，无输出）；它只能做 MusicXML→PNG/PDF 渲染。网上说的 “File → Import PDF” 是跳到在线服务，不是本地 OMR。所以：

- MuseScore 的角色 = **人工改谱 + 渲染校对**，不是转换器；
- OMR 的角色 = **Audiveris/oemer/homr**，不是 MuseScore。

校订顺序（按“错一处会污染多少下游”排序）：

1. **谱号/调号/拍号**：错一个，整段音高/小节都错。
2. **声部与谱表**：2 谱表 3 声部时，先确认低音在哪个 voice；MuseScore 的声部颜色能看出来。
3. **音高与八度**：用“播放 + 看谱 + 对照原图”三件套；不要只靠听。
4. **时值与连音线**：tie 断了会把一个音切成两个事件。
5. **小节数与弱起**：pickup、反复、跨页系统。
6. **数字低音**：最后标，因为数字依赖低音事件切分。
7. **装饰音/倚音**：MVP 可以先标 `grace` 不计入 slice；不要把倚音当主音。

#### 步骤 5：数字低音人工标注

MuseScore 的操作：选中低音音符 → `Ctrl+G`（Add → Figured Bass）→ 输入数字。约定：

- 堆叠：`6` 上 `4` 用 `6/4` 或 MuseScore 的堆叠输入；
- 升降号：`#6`、`b5`；前缀写在前；
- 延续：用 `_` 或 `<extend>`；不要用“重复输入同一个数字”表示延续；
- 无数字：**留空**，事件表写 `figure: null` / `figure_type: "none"`；不要写 `"0"` 或 `""` 混用；
- 数字不是和弦符号：`4-3` 是“四度解决到三度”的进行标记，不是 `IV→I`。

导出后必须验证 `<figured-bass>` 真的在 MusicXML 里，而不是变成 `<direction>` 或文本：

```bash
grep -c "<figured-bass" score.musicxml
```

#### 步骤 6：QC 与 `source.json`

自动 QC（详见 §2.6）通过后，写 `source.json`。`source.json` 是引用/授权的唯一入口，不允许在 README 里另写一套页码。

### 2.3 工具矩阵

| 工具 | 版本/许可 | 输入 | 输出 | 批处理 | 结论/证据 | 适用 |
|---|---|---|---|---|---|---|
| **Audiveris** | 5.11.0 / AGPL | PDF/PNG/TIFF | `.mxl` MusicXML | ✅ `-batch -export` | 官方 CLI 文档确认；数字当 TEXT，不生成 `<figured-bass>`；**未实测**：GitHub release ~35 KB/s，5 分钟只下 3 MB，未安装 | **清晰印刷 PDF 默认（待装）** |
| oemer | 0.1.5 / MIT（权重许可需确认） | PNG/JPG | MusicXML | ✅ Python | pip 安装成功（16 包，<1 min，venv 626 MB）；`seg_net/model.onnx` 下载卡死 4 分钟，推理未开始 → **未实测** | 备选/对照 |
| homr | MIT | PNG/JPG | MusicXML | ✅ | 比 oemer 轻，准确率视训练域；本机未实测 | 备选 |
| MuseScore 4.5.2 | GPL / 本机已装 | MusicXML/MIDI | PNG/PDF/MusicXML | ✅ CLI | **7 次实验：图像/PDF 输入 6 次全部 rc=40，零产物；MusicXML→PDF rc=0、6,548 B** | **只做校订/渲染** |
| tesseract | 5.5.2 / Apache-2.0 | 条带图 | 文本 | ✅ CLI | psm11 在 9.32a 得 14/15、9.32b 得 8/9，但**无 x 坐标**；连通域 + psm10 字符率 87–89%，27 域仅 15 个真数字 | 数字提示，不做结构 |
| PyMuPDF | 2.0 / AGPL | PDF | PNG | ✅ | 300dpi 半页 5100×3509，0.6 s/页 | 渲染 |
| PhotoScore / SmartScore | 商业 | PDF/扫描 | MusicXML | 视版本 | 未实测；识别质量通常优于开源，但价格/许可/自动化接口是问题 | 不想自己修谱时的外包选项 |
| 手工 | — | 原图 | MusicXML | — | 最可靠；30 例试点完全可行 | 手稿/疑难例 |

**结论**：默认 `Audiveris → MuseScore 人工 → QC`；oemer/homr 只作为“第二意见”或 Audiveris 失败时的备选，不做主线路。本机实测过的是 MuseScore（7 次）、tesseract（条带/连通域）、PyMuPDF（渲染）；**Audiveris/oemer/homr 的识别质量没有本机数据**，结论来自官方文档、接口检查与下载尝试，详见 `research/spikes/omr/REPORT.md` §2、§7。

### 2.4 数字低音：把它当成一个独立的窄问题

为什么不能指望 OMR：

- OMR 的符号模型是“音符/谱号/拍号/连线”，数字属于文本/装饰层；Audiveris 的 TEXTS 步骤会把数字识别成 text，而不是 `<figured-bass>`。
- 数字的语义依赖低音事件：同一个 `6` 在四分音符上和在二分音符上持续的时间不同；堆叠 `6/4`、`#6`、`4-3`、`5/3` 的排版规则也不同。
- 历史印刷的数字经常没有对齐到音符，甚至跨谱表；纯 OCR 的 bounding box 对不上 onset。
- **位置不固定**：B09 的数字在**两谱表之间**（低音谱表上方），单谱表 partimento 的数字在谱表下方；只裁“下方”会全空。接口必须带 `band=between|below`，先判谱表数，再定条带。
- **tesseract 实测**：整条带 psm11 能到 14/15、8/9，但把数字当独立文本行输出，**没有 x 坐标**；自建连通域 + 单字 psm10 能给 x，字符率 87–89%，但 27 个连通域里只有 15 个是真数字——瓶颈是去符干/大括号/小节线残片与 `6/5`、`4/3` 的纵向分组，不是识别率。

三级方案：

| 级别 | 做法 | 人工/例 | 何时用 |
|---|---|---|---|
| L0 | **全人工**：MuseScore `Ctrl+G`，按低音事件逐个标 | 2–4 分钟 | MVP、30–50 例、数字密集的核心例 |
| L1 | **数字条带 OCR + 人工确认**：按 `band=between\|below` 裁 1–2 行高，连通域 + 单字分类，按 x 对齐到最近低音 onset；人在简单表格里确认/改 | 1–2 分钟（实测净收益接近 0） | 二期，>100 例且排版规整；先做几何分组，不要先做 OCR |
| L2 | **源特定模板**：同一本书/同一出版商的数字字体、位置、堆叠规则固定，做模板匹配 | <1 分钟 | 三期，单书大规模 |

MVP 明确选 L0。不要为了“自动化”先做 L1 的 UI；L1 的 ROI 只有在数字例超过 100 个、且排版规整时才成立。按这次实测，**L1 的 OCR 部分先不做**；如果要做，第一步是“谱表间/谱表下的条带定位 + 纵向分组 + 去符干”，不是换更强的 OCR 模型。

### 2.5 页面切分：现有工具能复用多少

| 能力 | 现有资产 | 复用方式 | 缺口 |
|---|---|---|---|
| 谱表检测 | `tools/staff_test.py`、`tools/kbgen.py:detect_staves` | 直接 import；输入灰度图，输出 y 区间 | 倾斜/弯曲谱表 |
| 系统合并 | `merge_staves` | 按间距阈值合并 | 双谱表/三谱表键盘系统 |
| 标题匹配 | `caption_match` | 例号/标题正则 | 多语言标题、例号在页边 |
| 页图渲染 | `render_page` | 已有 300dpi 渲染 | 裁切框/旋转 |
| 例子切分 | 无 | 新写 `split_examples.py` | 跨页、双栏、无标题 |

建议新写 `partimento/omr/split.py`：

```python
def detect_systems(staff_boxes: list[Box]) -> list[SystemBox]: ...
def find_captions(page_text: str) -> list[Caption]: ...
def split_examples(page: PageImage, systems: list[SystemBox],
                   captions: list[Caption]) -> list[ExampleBox]: ...
def write_crops(boxes: list[ExampleBox], out: Path) -> None: ...
```

### 2.6 质量门与状态机

每个例子包有 `status`，只允许向前：

```
raw → omr_draft → corrected → figures_marked → events_built → reviewed → published
```

每次转换写 `history: [{at, by, action, tool, version, note}]`。规则：

- `omr_draft` 不允许进统计；
- `corrected` 必须通过 `qc_score`（谱号/调号/拍号/小节数/声部数/tie）；
- `figures_marked` 必须通过 `qc_figures`（每个数字能挂到 bass_event，无孤儿数字）；
- `events_built` 必须通过 `qc_events`（无负时值、无重叠、无未解决 tie）；
- `reviewed` 需要人工听/看一遍，记录 `reviewer`；
- `published` 才能被 `search` 默认返回（可用 `--include-draft` 临时查）。

QC 清单（自动 + 人工）：

| 检查 | 自动 | 人工 | 失败后果 |
|---|---|---|---|
| 谱号/调号/拍号 | ✅ 解析 | 抽看 | 全曲音高/小节错 |
| 小节数 vs 原图 | ✅ 正则/视觉 | 抽看 | 切分/反复错 |
| 声部数/谱表数 | ✅ | 看颜色 | 低音选错 |
| 音域 | ✅ | — | 八度错 |
| tie/连音 | ✅ 未解决 tie | 听 | 事件切分错 |
| 数字完整性 | ✅ 孤儿数字 | 对原图 | 和声分析错 |
| 低音事件数 vs 小节数 | ✅ 比例 | — | 切分过碎/过粗 |
| 渲染对比 | 生成 PNG | 并排看 | 视觉错位 |

### 2.7 代码接口（左翼）

```python
# partimento/omr/pipeline.py
def render_page(pdf: Path, pdf_page: int, dpi: int = 300) -> Path: ...
def split_examples(page_png: Path, captions: list[str]) -> list[ExampleBox]: ...
def run_audiveris(input_pdf: Path, out_dir: Path, *, sheets: str | None = None) -> Path: ...
def unpack_mxl(mxl: Path, out_dir: Path) -> Path: ...
def qc_score(musicxml: Path, box: ExampleBox) -> QcReport: ...
def qc_figures(musicxml: Path) -> QcReport: ...
def make_source_json(example: Example, box: ExampleBox, license: str) -> Path: ...
```

CLI：

```bash
partimento omr page --pdf original/B09.pdf --pdf-page 76 --dpi 300
partimento omr split --page work/B09_p76.png --crops work/crops.json
partimento omr run --crop work/crops/ex_001.pdf --out work/omr/ex_001
partimento omr qc --example ex_001 --strict
```

### 2.8 左翼结论

- **可行，但待端到端验收**：清晰印刷 PDF 用 Audiveris 出草稿 + 人工改，目标 3–5 分钟/例；本机 Audiveris 尚未安装，需先补一次 10 分钟的 `-batch -export` 实测。无 OMR 时手工录单声部低音 5–8 分钟/例，双声部 12–20 分钟/例。
- **不可行**：全自动、数字低音结构化、手稿 OMR；数字 OCR 半自动省不到 1 分钟，净收益接近 0。
- **最大坑**：不是 OMR 算法，是“切例子”（8/31 页无谱、一页 1–11 个 system、单双行混排、一个例号对应多个 system）和“声部归属”；这两件事决定人工时间。
- **建议**：先装 Audiveris 跑通 1 页，再决定是否买商业 OMR；先做 10 个清晰印刷例的端到端试点（含 `qa.lint`），不要先做 UI。

---

## 3. 右翼：MusicXML → 事件表 → 检索

### 3.1 解析层：stdlib 够用，music21 只做可选适配

| 方案 | 优点 | 缺点 | 建议 |
|---|---|---|---|
| stdlib `xml.etree` | 零依赖、快、完全控制 backup/forward/voice | 要自己处理所有边界；没有音乐理论工具 | **核心路径** |
| music21 | 语义丰富、社区大、能处理怪文件 | 安装重、导入慢、隐藏 voice/backup 细节、版本漂移 | 可选适配/对照 |
| partitura | 轻一点、符号处理不错 | 生态小于 music21 | 备选 |
| `**kern` 解析 | 行式、易读、LLM 友好 | 需要 humdrum 工具/自写；MusicXML 转换损失 | 工作副本，不做母版 |

**结论**：核心解析器用 stdlib；`music21` 只在 `--engine music21` 或“stdlib 解析失败”时用。这样 MCP server 可以纯 stdlib，安装体积小。

**music21 的硬伤（实测）**：music21 9.7.1 的 `musicxml/xmlToM21.py:2359` 在 `musicDataMethods` 里把 `'figured-bass': None`，所有 `<figured-bass>` 被**静默丢弃**（合成谱 11/7/7 处全丢）；它还把 1 part / 2 staves 拆成 2 个 Part、把 4,411 个 `<note>` 数成 2,875 个音符（和弦成员被合并）。数字低音是本项目核心数据，所以 music21 不能当解析层；真要用，只能在导入器里注册自定义 handler，等于维护 fork。性能也不是主因：真实文件 stdlib 76.2 ms、music21 热 149.9 ms / 冷 919.4 ms。

真实样本：Remes 2025 Insanguine 数据集（CC BY 4.0）的 `Insanguine-Exercises.musicxml` 是 MusicXML 3.0、1 个 part、2 个 staves、286 小节、4,519 个 `<note>`（解析为 4,411 个有音高事件）、289 个 backup、70 个 tie、1,536 个 `<chord/>` 成员、106 个 rest、0 个 `<figured-bass>`、**0 个 `<clef>`**。这份文件足够把“多声部/双谱表/和弦/backup/无数字/无谱号”跑通；数字低音要另找样本。

> 没有 `<clef>` 不是错误：低音谱表要按 `bass_clef=F4` 默认；不要因为缺 `<clef>` 就拒绝文件。谱号在 MusicXML 里只影响记谱位置，`<pitch>` 已经是绝对音高，**换谱号不等于移调**。

### 3.2 事件表构造：确定性八步

**第 1 步：解析成带绝对时间的音符**

- `divisions` 转 quarter-note 单位；
- `backup`/`forward` 移动当前时间游标；
- `chord` 与前一个 note 同 onset；
- `tie` 合并为一条长音，保留 `tie_start/tie_stop`；
- `grace` 单独标记，默认 `dur=0`，不参与 slice；
- 多 `part`/`staff`/`voice` 保留原始 ID。

**第 2 步：选低音声部**

规则（按优先级）：

1. 人工在 `source.json` 指定 `bass_voice`（最可靠）；
2. 最低 `staff` 的最低 voice；
3. 同一 onset 有多个低音时，取最低音，标记 `bass_conflict`；
4. 低音八度重复时，合并为同一事件，`octave_doubling=true`。

**不要**简单取“所有声部的最低音”：键盘织体里上方声部可能短暂低于低音，会切错。低音是**声部角色**，不是每时刻的最低音。

**第 3 步：按低音 onset 切事件**

- 每个低音音符（tie 合并后）一个 `bass_event`；
- 低音持续期间，上方声部的所有 onset 生成 `slice`；
- 低音自身在事件内换音（装饰/经过）时，是否切？MVP 规则：**低音时值 ≥ 1/8 才独立成事件；更短的经过音并入前一个事件，标记 `passing`**。这条要可配置。

**第 4 步：局部调性**

- 调号 + 首尾低音 + 终止式启发式；
- 记录 `local_tonic`（pitch class 0–11）、`mode`、`confidence`、`method`；
- 允许人工覆盖；转调段落允许一个例子多个 `local_tonic` 区间；
- **不要**用罗马数字做主键；`degree` 是相对当前 local tonic 的级数。

**第 5 步：音程双记**

每个 slice 相对低音：

```json
{"semitones": 16, "diatonic": 10, "simple": "10", "quality": "major"}
```

- `semitones`：精确半音；
- `diatonic`：字母名级差（C→E 是 +2，不是 +4 个半音）；
- `simple`：复合音程化简（10 → 3）；
- `quality`：由半音/全音级推导（纯/大/小/增/减）。

**第 6 步：数字低音**

- 把 `<figured-bass>` 按时间重叠挂到 `bass_event`；
- 解析 `<figure><figure-number>`、`<prefix>`、`<suffix>`、`<extend>`；
- `figure` 存原始字符串（如 `"6/4"`、`"#6"`），`figure_type` 存 `none|interval|accidental|compound`；
- 一个 bass_event 多个 figure 时，按 offset 生成多个 `figure_marks`；不要丢顺序。

**数字归属的四个坑（实测）**：

1. **文档顺序 ≠ 发声时间**：`<figured-bass>` 紧跟 `<note>` 时，用该 note 的 onset；跟在 `<forward>`/`<backup>`/`<attributes>` 之后时，用当前游标。记录 `last_action=note|nav` 便于 debug；跨导出器（MuseScore/Finale/Dorico/Sibelius）一致性未验证，至少要各测 2 个文件。
2. **小节中段的数字不切分低音事件**：写进 `figures_within: [{offset, text}]`，保留“一个低音事件 = 一个低音音符/一次持续”的语义。切分会把一个持续低音拆成 2–3 个假事件，直接毁掉 n-gram。
3. **`<figured-bass>` 无 `<figure>` 子元素**：这是 MuseScore 之类导出的空占位，记 `figure=""`、`figure_type="accidental"`；不要当 `none`，否则丢掉“这里本来有数字”的位置信息。
4. **`figure=null` 只表示“未刻数字”**，不等于标准 5/3；下游统计必须把 `figure_type=="none"` 单列，否则会把“作者没写”当成“作者写了 5/3”。

`<extend>` 的 `start/stop` 可能跨小节，`duration` 属性不一定有：只标 `figure_extended=true`，不要把持续数字重复挂到后续每个低音事件。

**第 7 步：slice 与不协和**

- 每个上方音 onset 一个 slice；
- `consonance`：完全协和（1/5/8）、不完全协和（3/6）、不协和（2/4/7/9）；
- 不协和类型：挂留（suspension）、经过（passing）、辅助（neighbor）、倚音（appoggiatura）、持续音（pedal）；
- 准备/解决：看同 voice 的前一 slice 和后一 slice；没有同 voice 就 `null`，不要猜；
- 平行五八：相邻 slice 的两个声部同向且音程为 5/8。

**第 8 步：终止式上下文**

- 用低音运动 + 上方音 + 终止式模板做窗口分类；
- 输出 `cadence_label`（如 `cadenza_composta`、`cadenza_semplice`、`half`、`deceptive`）和 `confidence`；
- 允许 `null`；不要为了“完整”强行给每个事件贴终止式。

**事件表示例**：

```json
{"id":"be_0003","onset":4.0,"dur":1.0,"pitch":48,"local_tonic":0,"mode":"major","degree":1,
 "interval_prev":{"semitones":-2,"diatonic":-1},"direction":"down",
 "metric_position":0.0,"metric_weight":1.0,"moto":"scende_di_grado",
 "figure":null,"figure_type":"none","cadence_context":null,"clef":"F4",
 "source":{"example_id":"furno_disp_001","measure":2,"beat":1.0}}
```

```json
{"bass_event_id":"be_0003","offset":0.0,"voice_id":"v2","pitch":64,
 "interval_above_bass":{"semitones":16,"diatonic":10,"simple":"10","quality":"major"},
 "chordal_interval":"3","motion":"oblique","consonance":"consonant",
 "preparation":null,"resolution":null,"dissonance_type":null,
 "texture":3,"imitation_id":null}
```

### 3.3 canonical bass key：同低音分组的关键

目标：把“移调后相同的低音”放到一组，同时保留“音区/节奏不同”的变体。

```python
def canonical_key(events: list[BassEvent], *, octave_normalize: bool = False,
                  drop_dur: bool = False) -> str:
    seq = []
    for e in events:
        item = [
            e.degree,                                 # 级数（含升降）
            (e.pitch - e.local_tonic) % 12,           # 相对主音的音级
        ]
        if not drop_dur:
            item += [e.dur, e.beat_in_measure, e.metric_weight]
        seq.append(tuple(item))
    return hashlib.sha1(json.dumps(seq, sort_keys=True).encode()).hexdigest()
```

- **精确组**：`drop_dur=False` + 含时值/拍位/拍重；用于“完全同低音”。
- **近似组**：`drop_dur=True`（只含级数 + 相对音级）；用于“移调/八度不同”。
- **相似检索**：不靠 sha1，靠 n-gram 召回 + 编辑距离；sha1 只做精确分组和缓存键。
- 阈值 τ：编辑距离 ≤ `max(2, 0.15 * len)` 先算“相似”；后续用 P@5 调。

**移调不变性已实测**：4 个文件（含真实曲集 1,876 事件）在 +纯五 / +纯四 / −纯四三种移调下 sha1 完全一致，八度归一化也稳定。`octave_normalize` 只影响显示/调试，不改变 key；key 本身已经是八度无关的（用相对主音的音级，不用绝对 MIDI）。

### 3.4 索引与检索

**SQLite schema（最小）**：

```sql
CREATE TABLE examples (
  example_id TEXT PRIMARY KEY, collection TEXT, title TEXT,
  voice_count INTEGER, local_tonic INTEGER, mode TEXT,
  canonical_key TEXT, source_json TEXT, status TEXT
);
CREATE TABLE bass_events (
  example_id TEXT, idx INTEGER, onset REAL, dur REAL, pitch INTEGER,
  degree INTEGER, interval_semi INTEGER, interval_dia INTEGER,
  metric_weight REAL, figure TEXT, figure_type TEXT,
  PRIMARY KEY (example_id, idx)
);
CREATE TABLE ngrams (
  example_id TEXT, start_idx INTEGER, n INTEGER, token TEXT,
  PRIMARY KEY (example_id, start_idx, n)
);
CREATE INDEX ngrams_token ON ngrams(token);
CREATE TABLE postings (
  token TEXT, example_id TEXT, start_idx INTEGER, n INTEGER,
  PRIMARY KEY (token, example_id, start_idx, n)
);
CREATE INDEX postings_token ON postings(token);
```

**token 定义**（PLAN_V2 的版本还含 `degree`；建议实现时先用三元组跑基线，再加 degree 做消融）：

```
token = (Δsemi, Δdia, metric_weight_bucket)          # 基线
token = (Δsemi, Δdia, degree_bucket, metric_weight)  # 加 degree 的版本
Δsemi ∈ [-12, 12]，Δdia ∈ [-7, 7]，metric_weight_bucket ∈ {0,1,2,3}
```

- n = 3–6；查询时同时用多个 n，避免边界截断；
- 召回：每个查询 n-gram → postings → 候选计分（命中数/覆盖率）；
- 重排：加权编辑距离（半音差权重 1.0，全音级差 0.5，时值差 0.3，拍位差 0.2）+ LCS；
- 对齐：返回 `[(query_idx, example_idx, cost)]`，让人/LLM 看到“哪一拍对哪一拍”；
- 同低音精确组优先：先 `canonical_key` 命中，再相似。

**查询输入**：

```bash
partimento search --bass "F G A Bb A G F" --voices 3 --top 5
partimento search --from query.kern --mode loose
partimento search --from query.musicxml --include-draft
```

**实测性能**（symbolic spike，Python + 内存倒排，单机；合成家族检索，P@5 偏乐观）：

| 规模 | 文档数 | 事件/文档 | n-gram | postings | 索引大小 | 构建 | 查询 p95 | P@5 |
|---|---|---|---|---|---|---|---|---|
| 小规模 | 1,000 | 24.4 | 16,506 | 83,520 | 3.37 MB | 46.8 ms | 19.6 ms | 0.992 |
| 中规模 | 5,000 | 23.9 | 56,810 | 407,380 | 13.17 MB | 272.3 ms | 24.4 ms | 0.976 |
| 外推 | 10,000 | ~24 | ~110k | ~810k | 26.34 MB | ~545 ms | — | 0.976（假设） |

> 这些是“同族序列”的合成基准，不是真实 partimento 查询；真实 P@5 要用 50 条人工查询测。真实样本 `Insanguine-Exercises.musicxml`（4,411 音符 / 1,876 事件）解析 76.2 ms、建事件表 598.3 ms，事件表 11,022 行 / 5.07 MB（默认 `json.dumps` 带空格；改 `separators=(",",":")` 可省约 30%）。规模到 10k 例时索引仍只有几十 MB，**不需要上向量库/分布式**；先优化 SQLite 连接和缓存即可。

> **体积警告**：按 Remes 这种长曲集（1,876 事件 ≈ 5 MB JSONL）算，1,000 例就是约 5 GB；压掉空格 + gzip 可到 0.6–1 GB。Furno 那种 4–8 小节短例（约 20–40 事件）小两个数量级。MVP 的 30 例若全是短例，事件表只有几 MB；若混入长曲集，先落 SQLite/压缩 JSONL，不要全部读进内存。

### 3.5 规则检查（linter）

MVP 规则（每条带书页出处）：

| 规则 | 检查 | 严重度 | 备注 |
|---|---|---|---|
| `parallel5` | 相邻 slice 两声部同向，音程 5→5 | error | 减五度到纯五度也算 |
| `parallel8` | 同上，8→8 | error | 包含 15/22 |
| `direct5/8` | 同向跳到 5/8，外声部未级进 | suspect | 巴洛克语境需宽恕 |
| `suspension_prep` | 挂留音前一 slice 未在同 voice 准备 | error | 4-3、7-6、9-8 |
| `suspension_res` | 挂留音未级进解决 | error | 允许装饰解决 |
| `range` | 声部超出音域 | suspect | 按声部类型配置 |
| `crossing` | 声部交叉 | suspect | 键盘织体允许短暂 |
| `figures_orphan` | 数字挂不到低音事件 | error | 数据质量 |
| `figures_missing` | 有数字风格但事件全 null | suspect | 需人工确认 |

输出：

```json
{"violations":[{"rule":"parallel5","severity":"error","at_event":7,
  "voices":["v2","v3"],"explanation":"...","rule_cite":{"slug":"...","book_page":...}}],
 "summary":{"by_severity":{"error":1,"suspect":2}}}
```

**不要**把 `suspect` 说成“错”；历史实践有大量例外。规则是“值得看一眼”，不是“判决”。

### 3.6 挖掘与卡片

- 算法：PrefixSpan（或 SPADE）挖低音 token 序列；`max_len=8`、`max_gap=1`、`min_sup=5` 曲目、≥3 作者、至少一个特征 token；
- 统计：support 按曲目/作者双计；lift、specificity；置换检验 + BH-FDR；leave-one-book-out survival < 0.6 不进库；
- 输出：`pattern_hits.json`（每个 pattern 在哪些例子/事件命中）+ `cards/*.md`（人读）；
- 卡片类型：C（概念）、R（规则）、H（历史）、E（例子族）；每张卡必须有 `sources`、`examples`、`stats`、`confidence`；
- 30 例阶段不要宣称“规律”；卡片措辞用“在本语料中”“初步”。

### 3.7 2→3 声部 MVP

不是“生成音乐”，是“检索—移植—修复”：

1. 输入：2 声部 realization + 低音；
2. 检索：同/似低音的 3 声部例子（canonical + n-gram）；
3. 对齐：按 bass_event 对齐；
4. 指派：把候选的上方两声部映射到目标两声部（匈牙利算法，成本 = 音程/运动/音域差）；
5. 修复：补缺音、去平行五八、解决挂留；
6. 输出：3 个候选 + 每个候选的 lint 报告 + 来源引用；
7. 明示“候选，不是唯一答案”。

### 3.8 LLM 证据包

LLM 不读整份 MusicXML，只读证据包：

```json
{"query":"这条低音像谁？","examples":[{"example_id":"...","cite":{...},
  "bass_events":[...],"slices":[...],"figures":[...],"stats":{...}}],
 "rules":[...],"insufficient":false}
```

claim 级输出：

```json
{"claims":[{"type":"FACT","text":"...","evidence_ids":["ex_001/be_0003"],
  "source_refs":[{"slug":"...","book_page":137,"pdf_page":76}]}]}
```

校验器：

- `evidence_ids` 必须存在；
- `source_refs` 必须命中 `notation_index.jsonl`，页码在范围内，`page_offset` 一致；
- `FACT` 必须有证据；`STAT` 必须能重算；`INFERENCE` 必须标推理；`GENERATED` 必须标生成；
- 不足 → `{"insufficient_evidence": true, "reason": "..."}`，不要编。

### 3.9 右翼结论

- **可行（已跑通原型）**：stdlib 解析 + SQLite + Python 检索；真实 1.6 MB 曲集解析 76 ms、建表 598 ms、1,876 bass_event + 9,145 slice、lint 0 错；30–3k 例都够用，无需训练模型。
- **最难**：低音声部选择、局部调性、数字挂接；这三处必须允许人工覆盖。低音不要默认“所有声部最低音”，键盘织体里上方声部会短暂低于低音。
- **不要做**：一开始就上 embedding、向量库、神经网络生成；先把确定性链路跑通。合成 P@5 0.98 是上界，真实 P@5 未验证。
- **性能坑**：`build_events` 是准二次复杂度（4,411 音符 → 598 ms）；单曲到 2 万音符会明显变慢，优化方式是按小节分桶 + onset 索引，不是换语言。

---

## 4. 卡片/例子知识库：该不该向量化？

### 4.1 先分清四个注册表

“卡片和例子属于特殊知识库”是对的，但这个 KB 不是“一堆文档 + 一个向量库”。它是四个注册表：

| 注册表 | 内容 | 主键 | 检索方式 | 该向量化？ |
|---|---|---|---|---|
| `sources` | 书目、PDF、页锚点、授权 | `slug` + `book_page`/`pdf_page` | 精确查 `notation_index.jsonl` | 否 |
| `examples` | 例子包（MusicXML + events + README） | `example_id` | 元数据 SQL + 低音符号检索 | 否（音乐不向量化） |
| `events` | bass_event + slice | `bass_event_id` | SQL + n-gram + 对齐 | 否 |
| `cards` | 模式卡、概念卡、历史卡 | `card_id` | FTS5 BM25；可选 embedding | **文本可选** |

`cards` 和 `examples` 的关系：**card 是文档，example 是实体**。card 通过 `example_ids` + `cite` 指向例子；不要把一个例子拆成一段文本塞进向量库。

### 4.2 该向量化什么、不该向量化什么

| 数据 | 向量化？ | 理由 |
|---|---|---|
| 低音音程序列 | **否** | 需要精确对齐/移调不变/可解释；embedding 会把“同风格”当“同低音” |
| 上方声部 slice | **否** | 同上；音程/运动是结构化特征，不是语义相似 |
| 数字低音 figure | **否** | 是符号，不是自然语言；`6/4` 不能被语义相似度替代 |
| 例子元数据 | **否** | SQL 精确过滤更快、更可解释 |
| 卡片正文 | **可选** | 术语/同义词/跨语言查询有用；必须与 BM25 融合，不能单独用 |
| 例子 README | **可选** | 同上 |
| 书页解释段落 | **可选** | 已有 FTS5；embedding 只补“换了说法”的召回 |
| 渲染图 | **否** | 图是给人看的；机器读 events，不读像素 |

**一句话**：**向量化是文本层的可选加速器，不是音乐层的表示方法。** 把谱子 embedding 化，等于把“可计算的音程关系”降级成“看起来像”。

### 4.3 三层检索架构

```
用户查询
  │
  ├─ 结构化过滤：collection / composer / voices / mode / cadence / status
  │
  ├─ 第一层：符号检索（主）
  │   查询是低音/音程序列 → canonical key 精确组 → n-gram 召回 → 编辑距离重排 → 对齐
  │
  ├─ 第二层：文本检索（FTS5 BM25）
  │   查询是术语/概念 → book pages + cards + README → top-k + cite
  │
  └─ 第三层：向量召回（可选）
      只对 cards / README / 书页段落；与 BM25 做 RRF 融合
      score = Σ 1/(60 + rank_i)
```

**融合原则**：

- 符号检索命中时，**不要让向量结果压过它**；符号结果是“事实”，文本结果是“解释”。
- RRF 只在同一层内融合（BM25 + vector），跨层用加权/规则。
- 每个结果必须带 `cite`；没有 cite 的结果不进最终答案。

### 4.4 现有 KB 的实测数字（kbvec spike）

| 指标 | 数值 |
|---|---|
| 书 | 41 本 |
| 页 | 8,771 页（可索引） |
| 字符 | 18,668,736（其中 CJK 435,185 字） |
| chunk | 31,635（平均 668 字符） |
| SQLite DB | 111.8 MB |
| 构建时间 | 15.0 s |
| FTS5 `unicode61` 查询 | 0.3–2.4 ms |
| FTS5 `trigram` 查询 | 0.6–1.1 ms |
| jieba 查询 | ~388 ms（太慢，不建议在线用） |
| token 估算 | 4.83M |
| 1024 维 float32 向量 | 129.6 MB |
| 1024 维 float16 | 64.8 MB |
| 暴力余弦（31,635 × 1024） | 4.96 ms |
| 全语料 API embedding 成本 | 约 $0.10–0.63（按不同模型） |

**查询实测（BM25）**：

| 查询 | 结果 | 说明 |
|---|---|---|
| `4-3 suspension` | P@5 = 5/5 | 英文术语直接命中 |
| `sale di quinta` | 1–2/5 | 意大利语术语没有扩展/同义词 |
| `figured bass` | 页级 3/5、chunk 级 5/5 | 2,000 字长页稀释；切 chunk 后恢复 |
| `低音上行四度 下行级进` | unicode61=0、trigram=0、jieba=5（top1 p.68） | **中文必须预分词**；`trigram` 不是方案 |
| `八度规则` vs `rule of the octave` | 中文只到 2 本；英文到 17 本 | 跨语言是向量层唯一硬价值；丢 16 本 |

**更重要的缺口**：6,587 个锚点中只有 36/41 本书有锚点，带 `labels` 的仅 9.0%；L1 谱面 0 份、L2 事件 0 行、L3 卡片 0 张。也就是说，现有 KB 是“书页文本 + 锚点”，不是“例子语料库”。本周最该补的不是向量，而是 **10 个 example package**。

**结论**：

1. **FTS5 已经够 MVP，但中文要预分词**：英文/意大利语术语直接 `unicode61`；中文查询实测 `unicode61=0`、`trigram=0`，只有 **jieba 预分词**能召回（`低音上行四度 下行级进` top1 命中 p.68）。在线 jieba 388 ms/查询太慢，所以应在**索引期**用 jieba 切好、写入 FTS5 列，查询侧只做空格连接；不要把 jieba 放在查询路径上。
2. **向量很便宜，但不是必需**：全语料 embedding 成本不到 1 美元，存储 65–130 MB；31k chunk 暴力检索 5 ms，根本不需要 FAISS/Milvus。若加，SQLite BLOB + numpy 足够。
3. **`trigram` 不是中文主路径**：它查询快（0.6–1.1 ms），但跨词查询实测 0；只适合连续子串/英文拼写容错。中文主路径是“索引期 jieba 预分词 + `unicode61`”，`trigram` 只做辅助列。
4. **FTS5 的弱点是“换了说法”**：比如查“低音上行四度”找不到“sale di quarta”。这才是 embedding 的价值；先用 20 条查询验证，再决定是否加。

### 4.5 卡片与例子包的 schema

**卡片 frontmatter**：

```yaml
---
card_id: card_suspension_4_3_001
title: "4-3 挂留：低音级进下的上方声部"
type: concept            # concept | rule | history | example_family
status: draft            # draft | reviewed | published
confidence: medium
tags: [suspension, 4-3, cadence]
example_ids: []          # 等 example package 建好再填；不要为了示例编 ID
sources:
  - slug: paisiello_partimenti_2022
    book_page: 44
    pdf_page: 44
stats:
  support_tracks: 12
  support_authors: 3
  lift: 1.8
  fdr_q: 0.02
---
```

> 卡片示例的页码来自 KB 实查：`paisiello_partimenti_2022 p.44`（PDF p.44）讲 cadenza semplice 的 4-3 挂留；`example_ids` 先留空，等 example package 建好再填——不要为了卡片好看编 example_id。

**例子包 `source.json`**：

```json
{
  "schema_version": "1.0",
  "example_id": "partimento_art_9_32a",
  "title": "The Art of Partimento, EXAMPLE 9.32a",
  "composer": "Fenaroli",
  "collection": "partimento_art",
  "source": {
    "kind": "book_page",
    "slug": "partimento_art",
    "book_page": 137,
    "pdf_page": 76,
    "anchor": "EXAMPLE 9.32a",
    "iiif": null
  },
  "license": "citation_only",
  "provenance": {
    "digitized_by": "yuxuan",
    "date": "2026-11-30",
    "method": "manual",
    "tool_versions": {"musescore": "4.5.2"}
  },
  "status": "draft",
  "voice_count": 3,
  "has_figures": true,
  "bass_voice": "v2",
  "files": {
    "musicxml": "score.musicxml",
    "kern": "score.kern",
    "events": "events.jsonl",
    "render": "render.png",
    "readme": "README.md"
  },
  "content_hash": "sha256:..."
}
```

> 这个示例用 B09 的 p.137 / PDF p.76（EXAMPLE 9.32a）：B09 是现代出版物，`license` 只能是 `citation_only`，页图不随仓库分发；要可再分发的 PD 语料，用 partimenti.org 的 Furno dispositions。`method` 写 `manual`，因为 Audiveris 还没跑通；**不要预填 `audiveris+manual` 冒充已执行**。

### 4.6 增量更新

- 每个例子包一个 `content_hash`；`build-events` 只重建 hash 变了的例子；
- `cards` 的 `sources` 变化时，只重跑 `cite` 校验，不重建向量；
- FTS5 用 `content=''` 外部内容表 + trigger，或每次 `DELETE/INSERT` 单页；31k chunk 全量重建 15 s，增量更不是问题；
- `data/db/*.sqlite` 不进 git；`data/examples/**` 和 `data/cards/**` 进 git；`doctor` 比对 KB 两份副本的 hash。

### 4.7 向量化结论

**应该做“语料库知识库”，不应该做“把谱子向量化”。**

- 卡片/例子/事件/出处 = 四个注册表，用稳定 ID + cite 连接；
- 音乐层用符号检索（精确、可解释、可对齐）；
- 文本层用 FTS5 BM25；embedding 是可选的第三路，只在 20 条查询证明 BM25 不够时再加；
- 如果加，只对 cards/README/书页段落，SQLite BLOB + numpy，不引入向量数据库；
- 评估指标：P@5、MRR、引用可回查率；不要用“看起来相关”当验收。

---

## 5. 程序/插件形态：CLI 是内核，MCP 是插件面

### 5.1 五种形态比较

| 形态 | 是什么 | 开发量 | 维护 | 适用 | 判决 |
|---|---|---|---|---|---|
| **Python 包 + CLI** | 确定性计算内核 | 5–7 人日 | 低 | 一切批处理/调试/复现 | **做（唯一内核）** |
| **MCP server** | 薄适配层，暴露 9 个工具 | 1–2 人日 | 低-中 | DSH/Cherry/未来客户端 | **做（薄层）** |
| **Cherry skill** | 教学脚本/prompt | 1–2 人日 | 中 | 教学流程、工具编排 | **做（教学层）** |
| **Obsidian 插件** | TS 插件 | 3–6 人日 | 高 | vault 内展示 | **不做（用导出替代）** |
| **Web UI** | 前后端 | 5–8 人日 | 中-高 | 多用户/可视化 | **推迟** |

**理由**：

- DSH 已经用 stdio MCP 跑 `kb` server（本会话的 `mcp__kb__*` 就是），接第二个 server 是零架构风险；`app.asar` 含 Stdio/SSE/StreamableHTTP 三种 transport。
- Cherry Studio 的 skill 是“文件 + 数据库登记”，只拷文件夹不会显示；它不能跑 Python，只能写“调哪个工具”。所以 skill 是教案，不是程序。
- Obsidian 核心读不到 vault 外的 PDF（KB 的 `original/` 在 vault 外），写插件要 TS 且移动端不可用；用“导出页图 PNG 到 vault”替代。
- Web UI 在 30 例阶段是空壳；先让 CLI/MCP 闭环。

### 5.2 推荐架构

```
┌─────────────────────────────────────────────────────────────┐
│ 教学层（LLM，非确定性）                                      │
│  DSH agent-prompt / Cherry skills：提问、判层、纠错、复习     │
└───────────────▲──────────────────────────┬──────────────────┘
                │ 只引用工具返回的 cite      │ 调工具（只读为主）
┌───────────────┴──────────────────────────▼──────────────────┐
│ 接口层                                                      │
│  MCP server（stdio，9 个工具）   CLI（ingest/build/search/…） │
└───────────────┬──────────────────────────┬──────────────────┘
                │                          │
┌───────────────▼──────────────────────────▼──────────────────┐
│ 核心库 partimento_core（纯 Python，无 UI 依赖）              │
│ parse → events → index → search / mine / lint / cite         │
│ SQLite（只读连接）+ JSONL + 规则表                            │
└───────────────▲──────────────────────────▲──────────────────┘
                │ 只读                      │ 只读
┌───────────────┴──────────────┐  ┌────────┴──────────────────┐
│ KB（kb/ original/）           │  │ data/（db/examples/cards） │
│ 书页锚点、PDF                 │  │ examples/ cards/ exports/  │
└──────────────────────────────┘  └────────▲──────────────────┘
                                           │ 受控导出
                                  ┌────────┴──────────────────┐
                                  │ Obsidian vault Partimento/ │
                                  │ sessions/ cards/ assets/   │
                                  └───────────────────────────┘
```

包名建议：`partimento-core`（import `partimento_core`），CLI 名 `partimento`。不要叫 `kb`，避免和现有 `kb` MCP server 撞名。

### 5.3 MCP tool surface（9 个，先做 5 个只读）

| # | tool | 参数 | 返回 | 读写 |
|---|---|---|---|---|
| 1 | `search_bass` | `bass`（音名串/`**kern` 片段，≤32 事件）、`voices?`、`mode?`、`top_k?`、`ngram?` | top-k + 逐事件对齐 + `cite` + `insufficient` | 只读 |
| 2 | `get_example` | `example_id` 或 `(slug, book_page)`、`include?` | 元数据、事件、数字、ABC、路径、`cite` | 只读 |
| 3 | `get_events` | `example_id`、`start?`、`end?`（≤64/次） | 分页事件 + `cite` | 只读 |
| 4 | `render_example` | `example_id`、`format?`、`highlight_events?` | 图片路径/ABC 降级 + `cite` | 只读（写缓存需显式开关） |
| 5 | `lint_realization` | `realization`（kern/ABC）或 `path`（限 `data/`）、`rules?` | 违规列表 + 规则出处 | 只读 |
| 6 | `suggest_realization` | `example_id`/`bass`、`voices=3`、`max_candidates?` | 候选 + 指派 + lint + 免责声明 | 只读 |
| 7 | `get_card` | `card_id` 或 `pattern`、`level?` | 卡片正文 + sources + stats | 只读 |
| 8 | `mine_pattern` | `bass_prefix`、`min_sup?`、`max_len?`、`cache?` | 模式统计 + support/lift/FDR + `cite` | 读（可选写缓存） |
| 9 | `ingest_status` | `scope?` | KB/数据/覆盖率/过期标记 | 只读 |

**不做成 tool 的事**：`ingest`/`build-events`（重、写盘、易超时）、任意文件读写、shell、网络、写 vault。这些只通过 CLI，由人手动跑。

**统一返回外层**：

```json
{"ok": true, "data": {...}, "warnings": [], "citations": [{"book_id":"B01","slug":"...","book_page":84,"pdf_page":97,"example_id":"..."}]}
```

错误码：`E_KB_MISSING`、`E_CITE_UNRESOLVED`、`E_DB_STALE`、`E_RENDER_UNAVAILABLE`、`E_NOT_FOUND`。空结果返回 `insufficient: true`，不要返回空数组让模型脑补。

### 5.4 权限边界（硬规则，不靠提示词）

1. **KB 只读**：`kb/`、`original/` 只读；SQLite 用 `mode=ro`；`resolve()` 后必须在根内。
2. **写区白名单**：只允许 `data/{db,examples,cards,exports}`；拒绝 `..`、绝对路径、符号链接逃逸。
3. **禁止任意 shell**：库内不执行用户字符串；外部渲染用固定参数数组 + 超时 + 无 `shell=True`。
4. **禁止网络**：MCP server 不发外网请求；embedding 只能离线 CLI。
5. **引用硬门槛**：每个 `cite` 必须解析到 `notation_index.jsonl` 或 `EXAMPLES.md`；页码在范围内；`page_offset` 一致；自由文本里的 `p.\d+` 必须来自本次 `citations[]`。
6. **写开关**：MCP 默认全只读；`render_example` 缓存写 `data/exports/` 需 `PARTIMENTO_CACHE=1`。
7. **日志**：每次工具调用记 `{tool, params_hash, ms, ok, cite_count}` 到 `data/exports/mcp.log`。

### 5.5 与 partimento-coach 的衔接

| 能力 | 放哪 | 理由 |
|---|---|---|
| 同/似低音检索、对齐 | MCP `search_bass` | 确定性、可复现 |
| 例号→页码、元数据 | MCP `get_example` | 页码不能由模型生成 |
| 平行五八、挂留、音域、数字完整性 | MCP `lint_realization` | 规则可审计、带出处 |
| 2→3 候选 | MCP `suggest_realization` | 候选，不是答案 |
| 模式统计 | MCP `mine_pattern` | 统计可复现 |
| 卡片 | MCP `get_card` | 卡片是资产，不是临场作文 |
| 教学顺序、判层、纠错话术 | prompt + 4 个 skill | 判断与节奏 |
| 进度、复习队列 | session-core + vault | 状态机，受控写 |

引用四道闸：

```
① 工具产出 cite → ② prompt 只允许复制 → ③ 输出前校验 p.\d+ → ④ 落盘只写 cite
```

任一处失败 → 该句降级为“〔待核〕”或删除。

### 5.6 最小可用 demo（3–4 人日）

```bash
# 1) 10 例建库
partimento ingest --from examples/*.kern --build-events

# 2) 检索
partimento search --bass "F G A Bb A G F" --voices 3 --top 5 --json

# 3) 规则检查
partimento lint --from bad.kern

# 4) DSH 里 agent 调 mcp__partimento__search_bass(...)
#    回答“这条低音在 B01 里有两处类似，见 p.84（PDF 97）”，引用可回查
```

这条 demo 同时证明“能查”和“不会编”。

---

## 6. 实施计划

### 6.1 目录结构

```
partimento_kb/
├── pyproject.toml                 # name="partimento-core", requires-python>=3.11
├── src/partimento_core/
│   ├── model.py                   # BassEvent / Slice / Example / Citation
│   ├── parse/
│   │   ├── musicxml.py            # stdlib ElementTree
│   │   ├── kern.py                # **kern + **fb
│   │   └── basstext.py            # "F G A Bb A G F"
│   ├── events.py                  # 低音切分 + slice + 局部调性
│   ├── features.py                # 音程/级数/协和/准备解决
│   ├── index.py                   # SQLite schema + n-gram
│   ├── search.py                  # 召回 + 重排 + 对齐
│   ├── mine.py                    # PrefixSpan + 统计
│   ├── lint.py                    # 规则引擎
│   ├── suggest.py                 # 2→3 检索—移植
│   ├── cite.py                    # 引用校验（信任根）
│   ├── store.py                   # 路径白名单/只读连接
│   └── mcp_server.py              # stdio JSON-RPC
├── data/
│   ├── db/partimento.sqlite       # gitignore
│   ├── examples/<collection>/<id>/
│   ├── cards/<card_id>.md
│   └── exports/
├── schemas/*.json
├── tests/{fixtures,golden}
├── kb/                            # 只读
├── original/                      # 只读
└── docs/FEASIBILITY_CODE_V1.md    # 本文
```

### 6.2 阶段与人日

| 阶段 | 内容 | 人日 | 验收 |
|---|---|---|---|
| **P0 锚点冻结** | 30 例清单；4 个 schema；`cite.py`；10 例 `source.json` | 2–3 | 10 例 cite 全部解析；故意写错 3 个页码 → 100% 拦住 |
| **P1 核心库 + CLI** | parse/events/index/search/lint v0/doctor/ingest | 6–8 | 30 例建库 <10s；50 查询 P@5≥0.7、MRR≥0.75；lint 误报 <5% |
| **P2 MCP server** | 5 个只读工具 + 契约测试 | 2–3 | DSH 里 `search_bass` 返回合法 cite；p95 <300ms；server 挂掉明确降级 |
| **P3 coach 接入** | prompt §六 改写；session-core 工具优先；4 个 skill 重打包 | 1–2 | 10 次真实会话：引用有效 100%、伪造页码 0 |
| **P4 规则与建议 v1** | 挂留/不协和/交叉/数字完整性；`suggest_realization` | 4–6 | 规则覆盖 5 类；专家抽 20 条“可疑”准确率 ≥80% |
| **P5 展示层** | card/render 导出到 vault；Dataview；只读 HTTP | 2–3 | 一张卡显示谱例图 + 页码；不装新插件 |
| **P6 Web UI** | 检索/对齐可视化 | 5–8 | 100+ 例后再评估 |
| **合计（P0–P4）** | | **15–22 人日** | 可支撑 6 周试点 |

> 含 OMR 管线（5–8 人日）与语料校订，总投入约 40–55 人日；P0–P4 是“能跑通”的最小集合。

### 6.3 六周节奏（兼职）

| 周 | 目标 | 产出 |
|---|---|---|
| W1 | schema + 10 例 + parser/events | `partimento ingest` 能出 events.jsonl |
| W2 | index/search + 30 例 + lint v0 | `partimento search` 返回 top-5 + cite |
| W3 | OMR 管线 + 50 例 + QC | 清晰印刷 PDF 3–5 分钟/例 |
| W4 | mining + 10 张卡 + MCP | DSH 里能问“这条低音像谁” |
| W5 | 2→3 MVP + 证据包 | 3 个候选 + lint + 免责声明 |
| W6 | 试点 + 指标 + 文档 | P@5/MRR/引用回查率报告 |

### 6.4 验收指标

| 指标 | 目标 | 测法 |
|---|---|---|
| 事件表覆盖 | 100% 例子有 events | `build-events --all` 无错误 |
| 解析警告 | <5% 例子有未处理警告 | 日志统计 |
| 检索 P@5 | ≥0.70 | 50 条人工查询 |
| 检索 MRR | ≥0.75 | 同上 |
| 引用可回查 | 100% | 随机抽 50 条 cite 对书页 |
| lint 误报 | <5%（教科书 realization） | 20 条人工标注 |
| OMR 校订时间 | ≤5 分钟/例（清晰印刷） | 计时 10 例 |
| 数字完整性 | 孤儿数字 0 | `qc_figures` |
| MCP p95 | <300 ms | 100 次调用 |
| 卡片 | 10 张，每张 ≥3 例 | 人工审 |

### 6.5 测试策略

- **golden fixtures**：每个 MusicXML 语义一个最小文件（多 voice、backup、tie、grace、figured-bass、clef change、pickup）；
- **属性测试**：移调不变性（整体移调后 canonical key 不变）、时值缩放不变性；
- **round-trip**：parse → events → 重建低音 → 对比；
- **检索基准**：合成 1k/5k 序列，测构建/查询/P@5；
- **lint fixtures**：已知平行五度/挂留错误，断言命中；已知合法例，断言不误报；
- **cite 测试**：故意写错页码/跨页扫描，断言拒绝；
- **MCP 契约测试**：每个 tool 的 JSON schema、错误码、空结果。

### 6.6 需要用户拍板的 6 件事

1. **先做哪批语料？** 建议 Furno dispositions（同低音多 setting、三声部、PD）做核心；Remes Insanguine（16 首、MusicXML 现成、CC BY）做解析测试。
2. **数字低音人工标是否接受？** MVP 必须接受；否则范围要缩到“无数字低音”。
3. **目标声部数？** 建议 schema 支持 2–4，MVP 先 2 声部 + 3 声部各 10 例。
4. **日常入口？** CLI / DSH / Cherry 三选一优先；建议 CLI + DSH，Cherry 后接。
5. **是否公开发布？** 影响 Audiveris AGPL、扫描件授权、数据集引用。
6. **时间预算？** 全职 8–11 周 vs 兼职 3–4 个月；决定是否砍 P4/P5。

---

## 7. 风险登记

| # | 风险 | 触发 | 影响 | 缓解 |
|---|---|---|---|---|
| R1 | **引用双源漂移**（最高） | KB 在仓库与插件根各一份；examples 页码人工填 | 工具给的页码在书里对不上，引用纪律失信 | 单一真源；`cite.py` 强制解析；`doctor` 比 hash；`git init` + CI |
| R2 | 模型绕过工具写页码 | prompt 弱/工具慢/返回空 | 幻觉页码 | 输出前校验；p95<300ms；空结果 `insufficient` |
| R3 | skill 装了不生效 | 只拷文件夹/未勾选/hash 变 | 跑旧版 | UI 安装 checklist；`doctor` 打印版本/hash |
| R4 | OMR 质量差 | 扫描歪/旧印刷/数字密 | 校订时间爆炸 | 判定树；手稿不 OMR；先 10 例试 |
| R5 | 低音/声部归属错 | 键盘织体多 voice | 事件表全错 | 人工 `bass_voice`；QC；多解标注 |
| R6 | 局部调性错 | 转调/模糊调性 | degree/interval 错 | confidence；人工覆盖；cadence 辅助 |
| R7 | 30 例过拟合 | min_sup 太低/只一本书 | “规律”不可信 | 曲目/作者双计；FDR；LOO；措辞限定 |
| R8 | 数字低音 OCR 不可靠 | 堆叠/前缀/跨谱表 | 数据脏 | MVP 全人工；L1 只做候选 |
| R9 | 许可/版权 | 扫描件/数据集/AGPL | 不能分发 | source.json 记 license；Audiveris 独立进程 |
| R10 | 环境漂移 | venv/Python/依赖 | MCP 起不来 | 纯 stdlib 优先；`failOnStartupError:false`；`doctor` |
| R11 | 无版本控制 | 仓库不是 git | 改坏无法回滚 | `git init`；db/exports gitignore；examples/cards 进 git |
| R12 | Web UI 过早 | 先做 UI 后做语料 | 空壳 | 推迟到 100+ 例 |
| R13 | **OMR 尚未端到端验收** | Audiveris 未安装/未跑 | 时间表按“已验证”排会落空 | 先补一次 `-batch -export` 单页实测；通过后再排 P5 |
| R14 | `build_events` 准二次 + 事件表膨胀 | 长曲集/1k 例 | 建表慢、JSONL 5 GB 级 | 按小节分桶 + onset 索引；`separators=(",",":")` + gzip/SQLite |
| R15 | music21 静默丢 `<figured-bass>` | 换解析引擎 | 数字全丢且无报错 | 核心解析器用 stdlib；CI 断言 `figure_count == xml_count` |
| R16 | figure 归属歧义 | 不同导出器顺序不同 | 数字挂错/切错低音事件 | `last_action` 启发式；MuseScore/Finale/Dorico/Sibelius 各测 2 文件 |

---

## 附录 A：环境与实测记录

| 项 | 值 |
|---|---|
| OS | macOS arm64 |
| Python | 3.11.4 |
| SQLite | 3.42.0，FTS5 可用；`trigram`/`unicode61` 可用 |
| MuseScore | 4.5.2（本机）；最新 4.7.7（2026-11-12） |
| Audiveris | 最新 5.11.0（2026-07-11），macOS arm64 dmg 84,929,243 B；Java 21 可跑；**未安装**（GitHub 下载 ~35 KB/s，5 分钟只到 3 MB） |
| Java | 21.0.1 + Corretto 17 |
| 已装 | numpy/pandas/networkx/PyMuPDF/Pillow/pydantic；LilyPond/tesseract/ghostscript/ffmpeg |
| 未装 | music21/partitura/scipy/sklearn/statsmodels/lxml/verovio/ms3/prefixspan/rapidfuzz/dtaidistance |
| PyPI | 直连慢；清华镜像 `https://pypi.tuna.tsinghua.edu.cn/simple` 可用 |
| 仓库 | 无 `.musicxml/.mxl/.mscz/.krn/.mid` 文件；42 个原始 PDF；不是 git 仓库 |

**四个 spike 的状态**：

| spike | 状态 | 关键结论 |
|---|---|---|
| OMR | 完成 | MuseScore 不能 OMR；数字 OCR 87–89% 字符率但无结构；Audiveris 未跑通 |
| symbolic | 完成 | stdlib 够用；真实曲集 76 ms 解析 / 598 ms 建表 / 1,876 事件；music21 丢 figured-bass |
| kbvec | 完成 | 18.67M 字符 / 31,635 chunk / 15 s 建库；中文必须 jieba 预分词；只向量化文本 |
| integration | 完成 | Python 内核 + CLI + 薄 MCP；Cherry skill 是教案；Obsidian 不写插件 |

**MuseScore CLI 对照实验**：

```bash
# 合法 MusicXML → PNG：rc=0，生成 67KB PNG
mscore -o t.png t.musicxml
# 真实谱面 PDF → 任意格式：rc=40，无输出
mscore -o p76.musicxml p76.pdf
# 也试过灰度 PNG / factory settings，全部 rc=40
# MusicXML → PDF：rc=0，生成 6,548 B PDF
mscore -o t.pdf t.musicxml
```

结论：MuseScore 4.5.2 CLI 不支持 PDF/PNG 导入；只能做 MusicXML→PNG/PDF 渲染。网上 “File → Import PDF” 是跳在线服务。7 次实验里图像/PDF 输入 6 次全部 `rc=40`、0.8–0.9 s、零产物；同环境 MusicXML→PDF `rc=0`、0.9 s、6,548 B。`-F`、HOME/CFFIXED_USER_HOME 重定向都无效，不是 sandbox 日志问题。

**OMR 实测（B09 样本）**：

| 项 | 结果 |
|---|---|
| B09 版面 | 跨页扫描：PDF p.76 = 书页 136/137；右半 EXAMPLE 9.32 a–d，8 个五线组 = 4 system；PDF p.92 = 书页 168/169，纯文字 0 谱表 |
| 页面统计（PDF 70–100，31 页） | 23 页有谱 / 8 页纯文字；有谱页 system 均值 4.8、中位 5、范围 1–11 |
| `detect_staves` | 整跨页 5100×3509 返回 0 组；右半 2550×3509 返回 8 组 → 4 system；**必须先按 half 裁** |
| tesseract psm11 | 9.32a 14/15、9.32b 8/9；但把数字当独立文本行，无 x 坐标，无法对齐 onset |
| 连通域 + 单字 psm10 | 字符率 87% / 89%；sys0 27 个连通域里只有 15 个真数字；瓶颈是去符干/大括号/小节线与纵向分组 |
| 数字位置 | p76 在两谱表之间（低音谱表上方），不是谱表下方；接口需 `band=between\|below` |
| Audiveris / oemer | 均未跑通：Audiveris 未下载完；oemer pip 装成功但 `seg_net` 模型下载卡死 |
| 每例人工时间 | 有 MusicXML 只校 3–5 min；手工单声部低音 5–8 min；加数字 +1–2 min；双声部手工 12–20 min |

**KB 实测**（kbvec spike）：

- 41 本 / 8,771 页 / 18.67M 字符 / 31,635 chunk；
- SQLite 111.8 MB，构建 15.0 s；
- FTS5 BM25：unicode61 0.3–2.4 ms，trigram 0.6–1.1 ms，jieba 388 ms；
- 4.83M token；1024d f32 向量 129.6 MB；暴力余弦 4.96 ms；全语料 API embedding 约 $0.10–0.63。

**Remes 样本**：

- `Insanguine-Exercises.musicxml`：MusicXML 3.0，1 part，2 staves，286 小节，4,519 个 `<note>`（4,411 个有音高事件），289 backup，70 tie，1,536 个 `<chord/>` 成员，106 rest，0 figured-bass，0 clef；解析 76.2 ms、建事件表 598.3 ms、1,876 bass_event、9,145 slice、lint 0 错；canonical key `3e2959da1ece0f65be532b2bfebb787e7c4c01ab`；
- `Insanguine-Solutions.musicxml`：同规模，0 figured-bass；
- CC BY 4.0，DOI 10.17877/TUDODATA-2025-MC0BT6A4。

**music21 对照**：9.7.1 的 `musicxml/xmlToM21.py:2359` 把 `'figured-bass'` 映射为 `None`，所有数字被静默丢弃；1 part / 2 staves 被拆成 2 个 Part；4,411 个 `<note>` 数成 2,875 个音符。stdlib 解析 76.2 ms；music21 热 149.9 ms / 冷 919.4 ms。结论：music21 只做对照，不做解析层。

**canonical key 不变性**：4 个文件（含真实曲集 1,876 事件）在 +纯五 / +纯四 / −纯四三种移调下 sha1 完全一致。

---

## 附录 B：与 PLAN_V2 的差异与补强

| PLAN_V2 | 本文补强 | 原因 |
|---|---|---|
| 以 MusicXML 为 L1 母版 | 以 **example package** 为中心，MusicXML 是包内母版 | 出处/授权/状态/复现不能丢 |
| 三条入库通道 | 增加**判定树**与**状态机**；明确 MuseScore 不能 OMR | 避免把渲染器当转换器 |
| 数字 100% 人工 | 保留，但增加 L1“数字条带 OCR + 确认”作为二期 | 50 例后 ROI 才成立 |
| 检索 P@5≥0.7 | 增加 canonical 精确组优先、逐事件对齐、10k 规模估算 | 让验收可测 |
| 小语料不上 embedding | **明确“文本可选、音乐不向量化”**；给出 FTS5/向量实测 | 回答用户的向量化问题 |
| 未指定程序形态 | **CLI 内核 + MCP 薄层 + Cherry 教案 + Obsidian 记录** | 与现有 DSH/Cherry 工作流对齐 |
| 6 周里程碑 | 给出 40–55 人日总投入与 P0–P6 分解 | 避免低估语料校订 |

---

## 附录 C：参考

- `docs/AI_PARTIMENTO_PLAN_V2.md`：四层模型、事件表、检索、挖掘、里程碑。
- `docs/AI_PARTIMENTO_PIPELINE.md`：历史方法、教学阶段、数据模型。
- `research/ml_design.md`：检索与挖掘的技术设计。
- `research/corpus_inventory.md`：语料清单。
- `research/spikes/omr/REPORT.md`：OMR 实测。
- `research/spikes/symbolic/REPORT.md`：解析/索引/检索原型。
- `research/spikes/kbvec/REPORT.md`：FTS5/向量化实测。
- `research/spikes/integration/REPORT.md`：程序/插件形态与 MCP 契约。
- Remes 2025, DOI 10.17877/TUDODATA-2025-MC0BT6A4（CC BY 4.0）。
- Audiveris CLI: <https://audiveris.github.io/audiveris/_pages/guides/advanced/cli/>
- MusicXML 4.0: <https://www.w3.org/2021/06/musicxml40/>

---

*本文是可行性分析与实施计划，不是已实现系统。所有“实测”数字来自本机 spike；所有“预估”已标注。未执行的安装/授权/发布动作均未声称完成。*
