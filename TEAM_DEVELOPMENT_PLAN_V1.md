# Partimento Lens · 团队开发计划 V1（一轮垂直切片）

> 状态：待执行。冻结契约见 `docs/CONTRACT_V0.md`（任何接口分歧以契约为准，不以本文为准）。
> 本文取代此前所有口头/增量方案；未在本轮范围内的内容明确列为「下一刀」，不留半成品。

---

## 0. 一句话

把 **7 个随包提供的合成测试例（MusicXML）** 解析成「低音事件 + 上方音程」的确定性事实表，落进 `data/corpus.sqlite`，
用一个 DSH Host 插件在**新会话**里提供 3 个 `partimento_*` 工具：按低音序列找 pattern、取单个例子包、
按逐音位置汇总反演 counterpoint。**每处音关系都由代码计算并有黄金测试；每处"出处"只能来自 `locator` 表，
而合成例子在 schema 上没有 slug——结构上无法编造书页引用。**

交付物是"能跑、能测、能进新会话问"的最小闭环，不是完整 OMR/语料库/面板。

---

## 1. 现状（实测，2026-12-01）

| 项 | 事实 |
|---|---|
| 仓库 | `/Users/yuxuan/Project/dsh-music-corpus`，git 仅 1 个 commit，计划/调研 + `audiveris-master/` 全为 untracked |
| 已有文档 | `AI_PARTIMENTO_PLAN_V2.md`、`PLAN.md`（**即用户指定的 v4 增补版**）、`FEASIBILITY_CODE_V1.md`、`research/{plugin,v2,v3}/*` |
| 代码 | **零实现**；无 `package.json`；无任何 `.musicxml/.mxl/.krn` |
| 历史演练 | `/tmp/dm3/`：`schema.sql`（17 表 5 视图）、`fixtures.sql`、`migrate.sql`、`q.mjs`、`m.mjs` + 3 个 sqlite 产物，node:sqlite 已跑通 |
| 宿主 | Electron 44.7.0 / Node **24.21.0** / ABI 149；`ELECTRON_RUN_AS_NODE` 实测 `node:sqlite` 可用（`HOST_SQLITE_OK`） |
| 系统 Node | v25.5.0，`node:sqlite` 可用（仅 ExperimentalWarning）；`sqlite3` CLI 3.38.2 |
| 知识库 | `/Users/yuxuan/KnowledgeButler/baroque/index.sqlite`（332 MB）：`doc(doc_id,slug,…)`、`chunk(id,doc_id,page,heading,text,hash,uid)`；6,935 条 `🎼` 锚点，格式实测 `🎼 **谱例 p5-i1**｜（无标题）｜**书 p.5 / PDF p.10**｜谱面未转写（1 行谱，1 谱表）`（同一锚点有重复行，按 hash 去重） |
| 参考实现 | `/Users/yuxuan/Project/dsh-knowledge-butler`：`export const inject=[…]`、`ctx.effect(() => ctx.webServer.register({kind:'prefix',path,handler}))`、`ctx.tools.register({name,description,parameters,output:{schema,render},execute})`、`package.json.dsh.bundle.patch` |

`PLAN.md` 就是用户指定的 v4 增补，与 `AI_PARTIMENTO_PLAN_V2.md` 同级在仓库内，**不存在"v4 未落盘"**。
本计划按这三份文档 + `research/` + `/tmp/dm3` 演练产物收敛；三份文档之间的差异以本文与 `docs/CONTRACT_V0.md` v0.2 的修正清单为准。

---

## 2. 范围

### 2.1 本轮做（可测闭环）

| # | 能力 |
|---|---|
| 1 | MusicXML 子集解析：`divisions/backup/forward/chord/tie/grace/rest`、多 `<part>`/`<staff>`/`<voice>`、`<attributes key/time/clef>`、`<figured-bass>`（含空 `<figure/>`、`<prefix>/<suffix>`、`<extend/>`） |
| 2 | 按低音 onset 切 `bass_event`（≥1/8 才独立，更短并入前事件标 `passing`）；每个上方音 onset 一条 `slice` |
| 3 | 音程双记（半音 + 全音级 + 八度数 + quality）、consonance、motion、`prep/res`（同 voice 无前后音则 `null`，永不猜）、`4-3 / 7-6 / 9-8` 等 `dissonance_type` |
| 4 | 数字低音三态（`absent / placeholder / single / accidental / compound / extended`），`figures_within` 不切分事件 |
| 5 | `canonical_bass_key`（strict / loose，移调不变），只由音程序列算出 |
| 6 | 目录双写：`corpus/examples/<id>/` 是交付物，`data/corpus.sqlite` 是查询层；`build` 可重建，`doctor` 对账 |
| 7 | 检索：n-gram 召回 + 加权 DP 对齐，返回逐点 `[q_index, bass_seq, cost]` |
| 8 | 反演汇总：逐位置的音程/数字/运动计数（`n / n_examples / n_eff` 按 canonical_key 折叠，**描述性、不做推断**） |
| 9 | **引用 fail-closed**：`cite` 只能来自 `locator` 表；合成例子 `slug IS NULL`，SQL CHECK 使其无法产生 `[[slug#pN]]`（机器形式；展示为 `slug p.N（PDF p.M）`） |
| 10 | Host 插件：`/api/partimento/*` 只读 HTTP + 3 个 `partimento_*` 工具 + 系统提示段 |
| 11 | PDF/截图 **只登记 pending**：`corpus/pending/*.json` + `pending add|list`，`status='raw'`、`resolve_state='pending'`，检索永不返回 |

### 2.2 本轮不做（明确排除，附原因）

| 不做 | 原因 |
|---|---|
| 任何 OMR（Audiveris / PDF 栅格 / 截图识别） | **Audiveris 5.11 已实测可运行**，但数字低音在这里会丢数字、质量与范围不可控；MuseScore 4.5.2 图像输入 7 次实验 6 次 `rc=40`。本轮只吃人工确认后的 MusicXML |
| MuseScore `.mscz`、`.midi` 解析 | 格式复杂且本轮无样本；`.mscz` 仅作编辑母版登记 pending |
| UI / 右栏面板 / 客户端代码 / 上传拖拽 | 计划已裁定"先不做 UI"；面板会吃掉一半工期且不可测 |
| 自动调性判定 | 调性由 `source.json` 人工给定；启发式误判会污染整张表 |
| `pattern` / `occurrence` 表与范式判定 | 本轮检索是"序列对齐"，不是"范式命中"；空表只作下一刀的占位，不迁入 |
| P@5 ≥0.70 / MRR ≥0.75 里程碑 | 50 条查询尚不存在；本轮只带 5 条 golden 查询做回归 |
| 向量检索 / embedding / lift / FDR / 置换检验 | 合成语料上做显著性等于造数据 |
| 真实书页转写 | 无 PDF→图能力，无法核对音符；本轮合成例子不得冒充历史语料（见 §7 R2） |

> v0.3（2026-12-01）起另开 UI 波次（见 §11）；本节的「不做 UI」只约束 V1 垂直切片，不约束该波次。

---

## 3. 选型：纯 Node ESM + `node:sqlite` + 唯一纯 JS 依赖 `fast-xml-parser`

1. **宿主就能跑**：实测 Electron 的 Node 24.21.0 里 `node:sqlite` 可用（`HOST_SQLITE_OK`），无需 native 编译、无需匹配 ABI 149；不装 `better-sqlite3`，避免"装插件触发编译"。
2. **依赖面极小**：core 全是纯函数 + 一个 SQLite 驱动；唯一运行时依赖是 **`fast-xml-parser`**（Node 无内置 DOMParser，自写 XML tokenizer 既浪费又易错，且 MusicXML 的实体/自闭合/命名空间必须按规范处理）。版本由 owner E 在 `package.json` 锁定、`package-lock.json` 记录；owner B 直接 `import { XMLParser } from 'fast-xml-parser'`。**其他 owner 不并发操作依赖**。`node --test` 内置，验收不依赖网络。
3. **确定性**：所有音乐关系是纯函数（音程、consonance、运动、canonical key），同一输入逐字节可复现；这正是"LLM 不许自己算音程"的落地方式。
4. **Python 被排除的理由是具体的**：本片唯一可能想要 Python 的是 music21/OMR，而 (a) music21 9.7.1 实测**静默丢弃全部 `<figured-bass>`**（`xmlToM21.py:2359` 映射为 None）且把 1 part/2 staves 拆成 2 Part，(b) OMR 本轮不做。未来 Audiveris / PDF 栅格是 **subprocess 边界**（`spawn` 外部进程），不是重写内核。
5. **DDL 不重造但也不照搬**：`/tmp/dm3/schema.sql` 提供 provenance/run 思路，本轮只迁经测试的 **9 表 + 3 视图**，另加 **2 表**（`slice`、`ngram`），并按 V2 §3.2 明确修正（详见契约 §3 修正清单）。dm3 的 `fixtures.sql` 数值**一行不采信**。

---

## 4. 目录结构

```
dsh-music-corpus/
├─ package.json                       # dependencies 仅 fast-xml-parser（E 锁版本）；type=module；scripts: test/build/doctor/accept
├─ package-lock.json                  # 锁 fast-xml-parser（E 独占）
├─ index.js                           # Host 入口：export name / inject / apply
├─ cordis.patch.yml                   # - insert: [{ id: partimento-lens, name: "@local/dsh-partimento-lens" }]
├─ .gitignore                         # data/  node_modules/
├─ sql/
│  ├─ 01_schema.sql                   # 9 表 + slice + ngram，PRAGMA user_version = 4
│  ├─ 02_views.sql                    # v_bass_current / v_voice / v_backlink
│  └─ README.md                       # 修正清单 ADR（迁什么、删什么列、为什么）
├─ src/
│  ├─ core/
│  │  ├─ pitch.mjs intervals.mjs figures.mjs canonical.mjs           # owner A
│  │  ├─ musicxml.mjs events.mjs pack.mjs                            # owner B
│  │  ├─ ngram.mjs search.mjs counterpoint.mjs                       # owner C
│  │  └─ store.mjs cite.mjs                                          # owner D（唯一 node:sqlite）
│  ├─ cli/corpus.mjs                                                 # owner D
│  └─ host/{http.mjs,tools.mjs,prompt.mjs}                           # owner E（唯一 node:http）
├─ corpus/
│  ├─ examples/<example_id>/{source.json,score.musicxml,events.jsonl,README.md}   # owner F（events.jsonl 是 build 产物）
│  ├─ locators.json                   # owner F：3 条真实锚点
│  ├─ pending/.gitkeep                # owner F 建空目录；pending 条目由 CLI 写
│  └─ README.md
├─ test/
│  ├─ unit/*.test.mjs                 # A–E 各自维护
│  ├─ fixtures/{events,registry,queries}/   # C/D/lead 各自目录
│  └─ e2e/*.test.mjs                  # lead
├─ scripts/accept.mjs                 # lead：9 道门
└─ data/corpus.sqlite                 # gitignore，build 产物
```

依赖方向单向：`pitch/intervals/figures/canonical` ← `musicxml/events/pack` ← `store`；`ngram/search/counterpoint` 只见 **Index 接口**（不 import store，不 import `node:sqlite`）；`cli` 与 `host` 只调 core 公开函数。

---

## 5. 七个实现 owner（并行，写入域不重叠）

> 所有 owner 在 T+0 起并行，接口按 `docs/CONTRACT_V0.md` 冻结，**不得互相改文件、不得改契约**。
> 提交前各自跑自己的 `node --test test/unit/<自己的文件>`。

| Owner | 交付 | 写入域（独占） | 依赖 | 完成定义 |
|---|---|---|---|---|
| **A `core-theory`** | 纯乐理：音名/音程/质量/consonance/motion/拍权重/canonical key | `src/core/{pitch,intervals,figures,canonical}.mjs`、`test/unit/{pitch,intervals,figures,canonical}.test.mjs` | 无 | T2、T2b 绿；`qualityOf` 全 25 种简单音程表测试通过 |
| **B `core-parse`** | MusicXML 子集 → `bass_event` + `slice`（用 `fast-xml-parser`）；JSONL 序列化；pack 读写 | `src/core/{musicxml,events,pack}.mjs`、`test/unit/{musicxml,events,pack}.test.mjs` | A 的冻结签名；`fast-xml-parser`（由 E 装好） | T1、T1b、T1c 绿；未知元素必须抛 `E_MUSICXML_UNSUPPORTED` |
| **C `core-search`** | n-gram 召回 + 加权 DP 对齐 + 反演汇总（对 fake Index 写） | `src/core/{ngram,search,counterpoint}.mjs`、`test/unit/{ngram,search,counterpoint}.test.mjs`、`test/fixtures/events/*.jsonl` | 只认 Index 接口 | T3、T3b 绿；`insufficient` 路径有测试 |
| **D `core-store`** | DDL（9+2 表 + 3 视图）、build/doctor、locator 注册、CLI、pending 登记；`build` 生成并提交 `events.jsonl` | `sql/**`、`src/core/{store,cite}.mjs`、`src/cli/corpus.mjs`、`test/unit/{store,cite,cli}.test.mjs`、`test/fixtures/registry/*.json`、`corpus/examples/*/events.jsonl`（构建产物） | B 的 JSONL 形状已冻结 | T4、T6、T6b、T6c 绿；`doctor` 复算 interval 与 figure 不变式 |
| **E `plugin-host`** | `package.json` / `package-lock.json`（唯一依赖 `fast-xml-parser`，E 统一 `npm install`）/ `index.js` / `cordis.patch.yml` / HTTP / 3 个工具 / 系统提示段 | `package.json`、`package-lock.json`、`index.js`、`cordis.patch.yml`、`.gitignore`、`src/host/*.mjs`、`test/unit/host.test.mjs` | core 签名冻结 | T5、T5b、T5c 绿（fake ctx，不需真宿主）；`package-lock.json` 已提交 |
| **F `corpus-fixtures`** | 7 个合成例子包（`source.json` + `score.musicxml` + `README.md`）、3 条真实 `locators.json` | `corpus/examples/**`（除 `events.jsonl`）、`corpus/locators.json`、`corpus/pending/.gitkeep`、`corpus/README.md` | 形状契约 | 7 例 `build` 通过且 `doctor` 0 问题；每例 `features` 与测试断言对应 |
| **G `qa-integration`** | 验收与集成测试：九道门脚本、e2e、golden 查询库、构建日志 | `scripts/accept.mjs`、`test/e2e/**`、`test/fixtures/queries/**`、`docs/BUILDLOG_V0.md` | 所有 owner 的实现接口冻结；D 的 `build/doctor` 命令接口 | `scripts/accept.mjs` 九道门全绿；5 条 golden 查询落盘；`BUILDLOG_V0.md` 记录实测值与未覆盖项 |

**lead**（协调 + 验收执行，**不写业务/测试代码，不属 7 owner**）：建 task 板、串接口、跑 `node scripts/accept.mjs` 与官方验收、
装插件、把接缝问题写回对应 owner 的 task。**不写** `scripts/accept.mjs` / `test/e2e/**`（G 的写域），
**不生成/不提交** `events.jsonl`（由 D 的 `corpus.mjs build` 生成，归 D 的写域）。

### 5.1 fixture 矩阵（owner F 必须逐条对齐）

| id | 调性 | 低音（`|` 分小节） | 覆盖 feature |
|---|---|---|---|
| `nc01_rule_octave_c` | C 大调 | `C3 D3 E3 F3 G3 A3 B3 | C4` | 全无数字 → `figure=null`/`absent`；degree 1–7–1；canonical 基准 |
| `nc02_rule_octave_a` | A 小调 | `A2 B2 C3 D3 E3 F3 G#3 | A3` | 变音（`G#`）、`interval_prev` 跨半音；小调 7 级 |
| `nc03_suspension_4_3` | G 大调 | `C3 | G2 | C3`（每音整小节，上方声部 `C4 / C4→B3 / C4`） | 4-3 悬挂：`dissonance_type='4-3'`、`prep.kind='common_tone'`、`figures_within`、`compound`、`extended`、一个空 `<figure/>` → `placeholder` |
| `nc04_fifth_six_asc` | F 大调 | `F2 G2 A2 Bb2 A2 G2 F2` | 5-6 上行、`compound` 数字、`Bb` 变音 |
| `nc05_passing_merge` | C 大调 | `C3 | D3↗B2↗E3 | F3`（`B2` 为十六分） | 短低音并入前事件标 `passing`，`bass_events` 计数不变 |
| `nc06_imitation`（P2） | D 小调 | 两声部，上方在五度模仿低音动机 | `texture='two_voice'`、`imitation_id` |
| `nc07_clef_change`（P2） | C 大调 | 中途 `F4 → C4` 谱号；staff1 内声部一处低于低音 | 换谱号 ≠ 移调；`bass_conflict` 标记 |

P2 两例可砍：砍掉不影响验收，但需在 `corpus/README.md` 注明未覆盖项。

### 5.2 `locators.json`（owner F，3 条真实锚点）

从 KB 只读抄录（**不得编造**），建议来源 `partimento_art`、`bach_precepts_1994`、`fenaroli_realizations` 各 1 条：

```json
[{ "text": "[[partimento_art#p5]]", "slug": "partimento_art", "page_no": 5, "pdf_page": 10,
   "anchor_label": "p5-i1", "anchor_sha256": "<锚点行 sha256>" }]
```
复核命令（只读）：`node src/cli/corpus.mjs cite-check --locators corpus/locators.json --kb ~/KnowledgeButler/baroque/index.sqlite`。

---

## 6. 验收（一轮结束必须全绿）

```bash
cd /Users/yuxuan/Project/dsh-music-corpus

# 单元 + 端到端
node --test test/unit/*.test.mjs test/e2e/*.test.mjs

# 构建与自证
node src/cli/corpus.mjs build                 # 7 例，打印 stats JSON，exit 0
node src/cli/corpus.mjs doctor                # interval/figure/外键/引用自证，0 问题
node src/cli/corpus.mjs build --check         # 两次 content_hash 相同（确定性门）

# 检索与引用
node src/cli/corpus.mjs search --bass "C3 D3 E3 F3 G3 A3 B3 C4" --max-hits 3 --json   # hits[0]=nc01
node src/cli/corpus.mjs counterpoint --bass "G3 B3 C4 D4 E4 F4 G4"
node src/cli/corpus.mjs cite-check --locators corpus/locators.json               # 3/3 ok
# pending 验收用临时文件，跑完清理，不写 ~/Downloads
tmpdir="$(mktemp -d)"; printf 'x' > "$tmpdir/x.pdf"
node src/cli/corpus.mjs pending add --kind pdf --path "$tmpdir/x.pdf" --title "试登记"
node src/cli/corpus.mjs pending list          # 1 条 pending_omr；search 结果不含它
rm -rf "$tmpdir"; rm -f corpus/pending/pend_*.json

# 九道门
node scripts/accept.mjs                       # exit 0
```

安装后（`plugin_manager install_bundle` 返回 `application=applied` 且 `cordis_inspect` 验证通过之后）：

```bash
curl -s localhost:53625/api/partimento/health | jq '.data.examples, .data.pending'   # examples=例子包数，pending=0（数字为示例值）
curl -s -X POST localhost:53625/api/partimento/search -o /dev/null -w '%{http_code}\n' # 405
curl -s -H 'Host: evil.com' localhost:53625/api/partimento/health -o /dev/null -w '%{http_code}\n' # 403
```

会话烟测（新会话，人工）：问「找一个 5-6 上行的低音型，给出每音上方音程和出处」→ 期望 `partimento_search_pattern`
命中 `nc04_fifth_six_asc`，输出含 `synthetic` 标记，且**不出现任何 `slug p.N`**。

---

## 7. 安装与限制

### 7.1 安装（`plugin_manager install_bundle`，不手改 profile）

1. **安装只走 `plugin_manager`**：`plugin_manager install_bundle`，`target` = 本仓库绝对路径
   `/Users/yuxuan/Project/dsh-music-corpus`（bundle 已由 `package.json` 的 `dsh.bundle.patch` 声明）。
2. 必须确认返回 `application=applied`；随后用 `cordis_inspect` 验证 bundle 与三个 `partimento_*` 工具已注册，再重启/新会话。
   **禁止**手改 `~/.dsh/profiles/desktop/package.json`、`cordis.patch.yml`，**禁止**在 profile 目录内 `pnpm install`。
3. 验证 `/api/partimento/health`；`data/corpus.sqlite` 缺失时 Host **按需构建**（7 例；目标 <1 s，**未实测**），构建失败返回
   `{ok:false,error:{code:'E_INDEX_EMPTY',…}}` 并提示跑 `corpus.mjs build`。
4. 卸载：从 bundles 与 dependencies 移除即可，插件所有注册都包在 `ctx.effect()` 里，热更新不撞 `duplicate prefix route`。

**当前状态（目标验收状态，不是已达成事实）**：**未执行安装**。截至本计划冻结**尚未执行**；工作区 bundle 的验收目标是「通过 fake `ctx` 单元测试与运行时 schema 验证」，**实际状态以 `docs/BUILDLOG_V0.md` 的构建记录为准**；真实 profile 安装与新会话烟测**未执行**，因此本文任何"安装后"命令与烟测都不得声称已通过。

### 7.2 限制（必须在 README 与会话输出里写明）

- **L1** 只吃 MusicXML 子集；未知元素硬失败并报元素名，绝不静默跳过。
- **L2** `figure=null` 只表示"谱上没数字"，**不等于 5/3**；UI/文案不得补默认和声。
- **L3** 合成例子 `slug IS NULL` → 无书页出处，输出必须带 `synthetic` 标记；不可引用为 `[[slug#pN]]`（机器形式）或 `slug p.N`（展示形式）。
- **L4** `pattern/occurrence` 表为空；命中是"低音序列相近"，不得说成"找到 prinner/cadence"。
- **L5** 反演汇总是描述性计数，样本 ≤7，任何历史频率/倾向性结论都超出数据能支持的范围。
- **L6** PDF/截图/`.mscz` 只登记 pending，检索不可见。
- **L7** 不做自动调性、不做 roman 数字、不向量化音乐。

### 7.3 风险与对策

| 风险 | 对策 |
|---|---|
| R1 宿主 `node:sqlite` 不可用 | **已排除**：`ELECTRON_RUN_AS_NODE` 实测 `HOST_SQLITE_OK 24.21.0` |
| R2 本轮拿不到真实书页出处（无 OMR/无 PDF→图，仓库无 MusicXML） | 用 schema 级 fail-closed 保证"不编造"；下一刀由人用 MuseScore 转 3 个短例（3–5 min/例）+ 3 行 locator，**零代码接入** |
| R3 MusicXML 子集与实际谱面差距大 | 支持清单写进契约；7 例覆盖矩阵驱动；超范围即硬失败，不猜 |
| R4 6 个 owner 并发冲突 | 冻结签名 + 每域独占目录 + 各域自带 fixture；lead 只做集成，不改域内实现 |
| R5 空表被误读为"支持范式" | 契约 INV7 + 会话输出文案禁令 + `doctor` 报告 `pattern=0 occurrence=0` |
| R6 `/tmp/dm3` 草稿被当成事实来源 | 契约 §3 修正清单；`fixtures.sql` 数值一行不采信；`doctor` 从 `note_event` 复算 interval 并因漂移报错（T6b） |
| R7 三个未决问题（Verovio / 首批语料 / solfeggio）拖住本轮 | 本切片对三者**零依赖**，不等待任何语料决策 |

---

## 8. 时间线（一轮）

| 阶段 | 时长 | 内容 |
|---|---|---|
| T+0 | — | lead 建 task 板；A–G 七个 owner 并行起跑；契约 v0.2 冻结 |
| T+0–2.5h | 120–180 min | A/B/C/D/E/F 各自实现 + 自测；G 并行写 golden 查询、`scripts/accept.mjs` 与 e2e（先对 fake Index） |
| T+2.5h | 30 min | 集成：D 跑 `build` 生成 `events.jsonl` → `doctor`；G 跑九道门；lead 只把失败项退回 owner |
| T+3h | 20 min | 装插件 + `/api/partimento/health` + 新会话烟测 |
| T+3.5h | 15 min | G 回写 `docs/BUILDLOG_V0.md`（实测值、失败项、下一刀）；lead 汇总 |

---

## 9. 下一刀（不在本轮）

1. **真语料**：人用 MuseScore 转 3 个短例 → `corpus/examples/` + `locators.json` 加行 → `build`（零代码）。
2. **OCR 登记 → 转写工作台**：把 pending 队列变成人可处理的清单；OMR 只作候选，永远人确认。
3. **pattern card（L3）**：`pattern`/`occurrence` 表启用，范式定义 + 命中 + 覆盖率视图。
4. **UI**：~~右栏面板（`ctx.sidebarRightTabs.register` + `ctx.slots.register`）展示对齐表与谱例页。~~ **v0.3 改判（2026-12-01）**：采用官方左栏 `sidebar.panellist` + `main`，见 §11；右侧栏方案作废。
5. **统计**：等语料 ≥50 例再谈 P@5/MRR、lift、置换检验。

---

## 10. v0.2.1 实现澄清（补充契约 v0.2.1，不改上文验收结论）

1. **查询侧 canonical 标签 ≠ 存储 canonical 键**：`searchBass` 的输入只有 MIDI，`exact_canonical` 实际是「同长度 + 相邻半音序列完全一致」的**移调轮廓匹配**，`approx_canonical` 是「mod12 八度归一后一致」的**八度归一轮廓匹配**；两者都不等于存储 `canonical_key_strict`（sha1）相等。存储键的语义、算法、写入不变。这是 v0.2 查询层的简化，后续宜改标签名（`same_contour` / `octave_equiv_contour`）或把查询扩展为带拼写/时值/拍位。
2. **n-gram 计数**：8 音例、n=3..6 的 token 数 = (8-3+1)+(8-4+1)+(8-5+1)+(8-6+1) = 6+5+4+3 = **18**（若本文任何处写作 20，以 18 为准）。
3. **测试命令**：本机 Node 25 下用 `node --test test/unit/*.test.mjs test/e2e/*.test.mjs`（显式 glob，不传目录）。
4. **T6b 坏迁移**：CHECK 约束会拦住手改，故先 `PRAGMA ignore_check_constraints=ON` 再 `UPDATE slice SET interval_semi = interval_semi+1`，`doctor` 仍必须检出并指出 `slice_id`。

---

## 11. v0.3 UI 波次（2026-12-01；替代 §9.4，V1 结论不变）

> 触发：用户要求中文展示名「音乐语料库」、左侧入口与较完善 UI。lead 裁定采用官方左栏 `sidebar.panellist` + `main` 成对注册；**不采用**右栏 / better-sidebar。契约见 `docs/CONTRACT_V0.md` §12。

### 11.1 范围内

- 展示名「音乐语料库」；包名 `@local/partimento-lens`、patch id、工具名、`/api/partimento` 前缀不变。
- Client module id = `@local/partimento-lens`，panel id = `music-corpus`；成对注册 `main(key='music-corpus')` 与 `sidebar.panellist(id='music-corpus', label='音乐语料库')`。
- 同源只读 fetch；不引入 Remote/Typert。
- 四视图：谱例库 / 低音检索 / 对位统计 / 出处管理；health 统计、详情、loading/error/empty。
- Host 新增只读 `GET /examples`、`GET /locators`（shape 见契约 §6.3/§6.4；Index 新增 `listExamples`/`listLocators`）。
- 不渲染雕版谱面；事件表标注「非谱面」；synthetic 文案「合成例 · 无书页出处」；不拼引用；`figure=null` 不补 5/3；语料小提示。

### 11.2 写域（互斥）

| 域 | owner | 写入域 |
|---|---|---|
| 契约 | lead | `docs/CONTRACT_V0.md`、`TEAM_DEVELOPMENT_PLAN_V1.md`（仅本波次追加） |
| Host | 待 lead 指派 | `src/core/store.mjs`、`src/host/http.mjs`、`src/host/json.mjs`、`test/unit/**`、`test/e2e/host.test.mjs` |
| Client | 待 lead 指派 | `package.json`（仅 `exports`/`dsh.client`/`files`/locale）、`src/client/**`、`locale/**`、`docs/DETAIL.zh.md`、`icon.svg` |
| QA | 待 lead 指派 | `scripts/accept.mjs`、`test/e2e/ui.test.mjs`、`docs/BUILDLOG_V0.md` |

- `package.json` 只归 Client owner；Host owner 不改依赖/导出。
- 契约 shape 冻结前，Host 不写端点、Client 不写 fetch 层；冻结后可并行，QA 在两者 merge 后跑门禁。

### 11.3 依赖顺序与 DoD

1. 契约 v0.3 冻结（本文件 §11 + 契约 §12）。
2. Host：`listExamples`/`listLocators` + 两个端点 + 单测/e2e；`/health` 与既有 5 路由不变。
3. Client：四视图 + 入口成对注册 + locale；全部 GET；无右栏。
4. QA：追加 UI 契约门禁（命名/shape/slot/synthetic/figure/四视图），现有九道门保持全绿。
5. 重装 bundle（`plugin_manager`，`application=applied`）→ 真机新会话烟测；未跑前只能写「待视觉验收」。

DoD：契约 §12.4 全满足；`node scripts/accept.mjs` exit 0；`node --test test/unit/*.test.mjs test/e2e/*.test.mjs` 全绿；`/examples` 总数为 7、`/locators` 为 3；无 synthetic 被渲染成书页引用；无视觉验收已通过的预声明。

> 历史注：§2.2「UI 不做」与 §9.4「右栏面板」是 V1 当时结论；本波次只替换 §9.4 的 UI 入口方案，不追溯修改 V1 验收记录。
