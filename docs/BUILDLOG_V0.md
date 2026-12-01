# BUILDLOG V0 — Partimento Lens（本地构建与验收记录）

> 记录原则：只写本机实际执行过的命令与结果；未执行的检查明确写“未执行”。本文件由 owner G（qa-integration）维护。
> 记录时间：2026-12-01 21:08–21:23（验收）；2026-12-01 21:48 追加 §2.3 真实安装与运行核验；2026-12-01 22:06–22:16 追加 §2.4 第二波「音乐语料库」UI/API 独立验收（Asia/Shanghai）。工作目录：`/Users/yuxuan/Project/dsh-music-corpus`。
> 环境：macOS，Node **v25.5.0**（`node --version`），git HEAD `273ee04`，未 commit（全部改动为工作区文件）。插件运行时依赖 `fast-xml-parser@5.12.1`（package.json 声明，node_modules 已存在）。
> 语料：7 个例子包（`corpus/examples/nc01..nc07`），3 条 locator（`corpus/locators.json`），全部为 synthetic（无真实书页）。

## 1. 最终验收结果

```text
命令：node scripts/accept.mjs --verbose
退出码：0       结果：9/9 gates passed，ISOLATION PASS
日志：/tmp/partimento-qa/accept_round3_isolated.log（完整输出）
```

**隔离验收（本轮新增）**：accept 的 build / doctor / build --check / search / cite-check / counterpoint / pending / SQL 负例全部在 `os.tmpdir()` 工作树（临时 examples 副本、locators 副本、临时 DB、临时 pending registry）内执行；真实 `data/corpus.sqlite` 与 `corpus/pending/` 全程只读，由脚本在验收前后做 sha256/内容快照比对（`summary.isolation`），并打印 `ISOLATION: PASS real data/ 与 corpus/pending/ 前后一致`。真实 DB 前后 sha256 均为 `3316abf21cde7df404541af46f3e4c10bfca0da6531f7254f3370b5baf395d73`；`corpus/pending/` 前后均只有 `.gitkeep`。D 的 `W_PENDING_MIRROR` 行为在临时 DB + 临时 registry 上验证（pending add 后 health.pending 0→1），不做真实 registry 的任何登记/删除。

> **第二波更新（2026-12-01 22:14，task-17）**：新增 G10「音乐语料库 UI/API」门后，最终命令 `node scripts/accept.mjs --verbose` → **exit 0，10/10 gates passed，ISOLATION PASS**；G1 tests=**169**（原 144 条全部保留并继续在 G1 内执行，新增的 UI/API 与 client 单测追加进来），G10 内嵌 `ui-contract.test.mjs` tests=13、examples=7、locators=3、dbUnchanged=true。完整日志 `/tmp/partimento-qa/accept_ui_round1.log`。上方 9/9 是 task-13 时的历史记录，保留原样；十门验收细节见 §2.4。G10 **不含真实浏览器像素/点击**，视觉与 GUI 槽渲染仍属未覆盖项（见 §3）。**lead 在 UI 返工后终跑为 170/170 tests、10/10 gates、ISOLATION PASS，并已完成同工作区安装与 Host health 核验；真实左侧入口视觉/点击仍未验收，见 §2.5。**

| 门 | 结果 | 证据摘要（来自 accept 日志） |
|---|---|---|
| G1 单测+e2e | PASS | `node --test test/unit/**/*.test.mjs test/e2e/**/*.test.mjs`，exit 0，tests=144，failedTests=[] |
| G2 build | PASS | `node src/cli/corpus.mjs build --examples-dir <tmp>/examples --locators <tmp>/locators.json --db <tmp>/corpus.sqlite --pending-dir <tmp>/pending`，exit 0，examples=7=目录数（临时工作树） |
| G3 doctor | PASS | `node src/cli/corpus.mjs doctor`（同临时 flags），exit 0，0 问题 |
| G4 确定性 | PASS | build ×2 + `build --check`，exit 0，events.jsonl hash 稳定 |
| G5 golden top-1 | PASS | 5 条查询 top-1 全对；gq01/gq02/gq03 = exact_canonical，gq04/gq05 = approximate（gq04 断言不得 canonical） |
| G6 引用 fail-closed | PASS | `cite-check --locators corpus/locators.json` exit 0，3/3；77 条 synthetic 命中，0 条书页引用违规 |
| G7 counterpoint | PASS | positions=7=查询长度；insufficient=7（本语料样本稀疏）；零样本显式查询 4/4 位置 insufficient 且不编样本 |
| G8 SQL 负例 | PASS | E_CITE_NO_SLUG 触发器 + figure_kind 三态 CHECK 共 5 项（含正例）全按预期；schema=4；在 tmp DB 副本上执行 |
| G9 pending | PASS | 在 tmp DB 副本 + tmp registry 上 `pending add/list` exit 0；health.pending 0→1；检索结果不含 pend_*；临时目录整体删除，真实 registry 无登记 |

补充实测（同一轮，独立命令）：

```text
node src/cli/corpus.mjs doctor                     → exit 0
node src/cli/corpus.mjs cite-check --locators corpus/locators.json → exit 0（3 条 locator，synthetic 无书页引用）
node --test --test-concurrency=1 "test/e2e/**/*.test.mjs" → exit 0，13 tests / 13 pass / 0 fail（/tmp/partimento-qa/e2e_round4.log；含跨层 slice 一致性 T4b）
```

## 2. 时间线：从首轮到全绿（如实记录返工）

### 2.1 首轮集成（21:1x，多名 owner 代码尚在返工）

- `node --test test/unit test/e2e` 在 Node v25.5.0 上 exit 1：Node 25 把目录参数当模块入口（`Cannot find module .../test/e2e`），只报 2 个“测试”失败。故 accept G1 使用等价的 glob 形式 `node --test test/unit/**/*.test.mjs test/e2e/**/*.test.mjs`（Node 25 支持 glob），语义与契约 §9 G1 相同；契约原始命令的差异已在此记录。
- `node --test --test-concurrency=1 test/unit/**/*.test.mjs test/e2e/**/*.test.mjs`：85 tests / 5 fail。`node --test`（默认发现）87 tests / 82 pass / 5 fail。
- 首轮 `node scripts/accept.mjs --verbose`：exit 1，4/9 通过（G2/G4/G5/G7 PASS；G1/G3/G6/G8/G9 FAIL）。
  - G1 失败 6 项：T4（corpus 事件与当前 core 重建不一致，F 语料陈旧）、T6（`src/core/search.mjs` 候选集混入 posting 行对象，sort 抛 `Cannot convert object to primitive value`）、HTTP `/search` 0 命中与工具 0 命中（E 的 Host 适配层与 C 返回数组形状不一致）、`test/unit/musicxml.test.mjs`（`part-name` 断言）、`test/unit/search.test.mjs`（upper 约束多返回 1 条）。
  - G3 失败：`E_DOCTOR_DRIFT`（nc03/nc06/nc07 的 slice quality/interval 与 core 重算不符，同源于 corpus 事件陈旧）。
  - G6 失败：同一 `search.mjs` TypeError。
  - G8 失败：accept 脚本自身断言数量错误（脚本 bug，非被测代码）。
  - G9 失败：accept 脚本误取 `health.schema_user_version`（契约 §5 的 `Index.health()` 键为 `user_version`；HTTP health 才映射为 `schema_user_version`）。
- 首轮失败已按写域报 lead；A（intervals 三度 off-by-one）、C（search 候选对象）、D（CLI）、E（Host 适配）分别返工；F 重生成 corpus events。

### 2.2 返工后（21:18–21:23）

- e2e：`node --test --test-concurrency=1 "test/e2e/**/*.test.mjs"` → 13/13 pass（/tmp/partimento-qa/e2e_round4.log）。测试覆盖：T4 字节确定性、T4b 跨层 slice 一致性、T3 golden 5 条、T6 引用 fail-closed、T3b/T7 counterpoint、G8 SQL 负例、T6c pending 登记不检索、Host 注册形状、GET /health、GET /search、POST 405、Host/Origin 安全、三工具 execute/render。
- accept：`node scripts/accept.mjs --verbose` → 9/9 PASS，exit 0，ISOLATION PASS（见 §1）。
- 跨层一致性（最终 e2e 新增，T4b）：DB `health.slices=8` 与 `openIndex.getExample` 全 7 例 `slicesByEvent` 展开总数一致（nc03=3、nc06=2、nc07=3，其余 0）；`includeSlices=true` 投影不丢 slice/bass_event，`false` 时键缺失（不含空对象）。tools 层 `partimento_get_example` 的 includeSlices true/false 在 `test/e2e/host.test.mjs` 覆盖。
- 脚本自身修复（owner G 写域）：G8 增加 5 项 label 精确比对（不用不存在的 `assert.deepEqual`）；G9 改用 `health.user_version ?? health.schema_user_version`；T4 health 同；T6c 改为临时 pending 目录 + 临时 DB 副本，避免污染真实 `corpus/pending` 与 `data/corpus.sqlite`；tools 非法音名断言按契约 §7 期望 `E_BAD_REQUEST` 并点名字段。

### 2.3 真实安装与运行核验（lead 在本机实际执行，事后追加记录）

> 本节是 lead 完成的真实 DSH profile 安装/运行核验（2026-12-01 21:4x–21:48），不是本次 accept/e2e 运行的输出；新会话部分未通过，按未完成记录。

```text
plugin_manager install_bundle target=/Users/yuxuan/Project/dsh-music-corpus
  → application=applied，enabled=true，@local/partimento-lens 1.0.0，package exitCode=0
list_plugins                     → include:partimento-lens enabled=true fiberPhase=active
cordis Tool.listTools            → partimento_search_pattern / partimento_get_example / partimento_counterpoint（3 个已注册工具）
GET http://127.0.0.1:58667/api/partimento/health → HTTP 200，ok=true
  data: schema_user_version=4，examples=7，bass_events=38，slices=8，ngrams=62，locators=3，pending=0
```

- 安装是真实 DSH profile 安装（替换此前 §3“未执行”的记录）；插件加载后 `fiberPhase=active`，HTTP API 在真实 Host（DSH Web GUI）上可访问，响应结构符合契约 §6（`ok:true` + `data`），`schema_user_version=4` 与语料统计符合预期。
- 新会话 LLM 烟测：`POST /api/session/create` 两次均返回 unauthorized（一次不带 Origin，一次带同源 Origin）；未绕过认证，未完成真实新会话中的 LLM 工具调用。故“插件已安装 + HTTP/工具注册可验证”成立，但“真实新会话 LLM 端到端验收”**未通过（待用户在 GUI 新会话烟测）**，不能写成完整端到端 LLM 验收。
- 安装器附带升级：profile `billion-context` 0.1.216 → 0.1.218；`list_plugins` 显示 `bili-native`、`bili-compaction-gate` 均 active。该升级由安装流程附带发生，如实记录。

### 2.4 第二波「音乐语料库」UI/API 独立验收（task-17，owner G，2026-12-01 22:06–22:16）

> 本节记录本轮**实际执行**的 UI/API 验收。明确边界：只做静态检查 + VM 注册检查 + headless HTTP 探针；**没有打开真实浏览器、没有截图、没有真实鼠标/键盘点击、没有在 DSH GUI 里实际渲染面板**。因此“视觉与真实交互通过”不成立，不能据此声称。

实际命令与结果（按执行顺序）：

```text
# 1) 冻结产物落地后，先跑新增的 UI/API 独立测试
node --test --test-concurrency=1 test/e2e/ui-contract.test.mjs
  → exit 0，tests=13 / pass=13 / fail=0（/tmp/partimento-qa/ui_contract_round1.log）

# 2) 全量回归（保留原测试，不降级）
npm test
  → exit 0，tests=169 / pass=169 / fail=0
  （169 = 单测 143 + e2e 26；e2e 分解：contract 7 + host 6 + 新增 ui-contract 13。原 144 条全部保留并在 G1 内执行，新增用例为追加）

# 3) 十道门验收（G1–G9 原九门 + G10 UI/API）
node scripts/accept.mjs --verbose
  → exit 0，10/10 gates passed，ISOLATION PASS
  G1 tests=169，failedTests=[]；G10 uiTests=13，examples=7，locators=3，dbUnchanged=true
  （/tmp/partimento-qa/accept_ui_round1.log）
```

- **G10 覆盖内容（实际断言的项）**：
  - 静态：`package.json` 的 `name=@local/partimento-lens`、`exports["./client"]`/`"./icon"`/`"./locale/*.json"`、`files` 含 `client.js`/`locale`/`icon.svg`、`dsh.client={platform:"web",immediately:true,inject:["@deepseek-ai/dsh-client-ui-sidebar"]}`；`locale/zh.json` 的 `meta.title=音乐语料库`、en 可解析、四视图中文文案；`icon.svg` 根元素与 ≤256 KiB；`node --check client.js`；无 iframe、无 `require('@deepseek-ai/dsh-client-ui-*')`、无 `sidebarRight`/`sidebar.right`、无写死端口；`__ModuleLoader__.load` 的 id 等于包名；`ctx.slots.inject` + `ctx.effect` 注册结构。
  - VM 运行时注册：在 `node:vm` 沙箱里执行 `client.js`，用 recording ctx 捕获 `apply(ctx)`；实际捕获到 `main`（`name:"main", key:"music-corpus"`）与 `sidebar.panellist`（`id:"music-corpus", order:40, label:()=>"音乐语料库"`），且无右侧栏注册路径。
  - headless HTTP（临时沙箱 DB，非真实 data/）：`GET /api/partimento/examples` → 200，7 条全部 `synthetic=true`、`cite=null`、无 `events`/`slicesByEvent`；`GET /api/partimento/locators` → 200，3 条，`display` 精确等于 `slug p.N（PDF p.M）`、`machine` 等于 `corpus/locators.json` 的 `[[slug#pN]]`；GET 前后 DB sha256 不变；`POST /examples|/locators` → 405 `E_METHOD`（`Allow: GET`）；evil Host / 跨站 Origin → 403 `E_FORBIDDEN`；未知路径 → 404。
  - 关键视图静态证据（按 task-16 冻结要求断言）：`合成例 · 无书页出处`、`figure` 为 null/absent 时显式判空（不补 5/3）、`insufficient` 展示、四视图（谱例库/低音检索/对位统计/出处管理）、`非雕版谱面/事件表` 说明、加载/错误/空态、`file:` 协议提示。
- **本节的结论边界**：可复核的是“静态产物一致性 + ModuleLoader/槽注册在 VM 中可执行 + UI 两个只读 API 在临时 DB 上行为正确 + 原九门与隔离未降级”。真实视觉渲染、实际点击、键盘焦点、aria 运行时行为、locale 切换、DSH GUI 中面板的实际挂载**均未执行**——如需这些证据，应在 GUI 中人工或浏览器自动化另行验收，不能由本记录替代。

### 2.5 最终安装/运行记录（lead 实测，2026-12-01 22:2x–22:43；我未重跑）

> 本节是 lead 在 UI 返工后的最终实测记录，追加进本 BUILDLOG；它不取代 §1/§2.4 的历史结果（那是我在 22:14 的运行：169/169、10/10），而是最终状态。

- **测试/验收**：`npm test && npm run accept` → exit 0；`npm test` **170/170 tests pass**；`node scripts/accept.mjs` **10/10 gates passed，ISOLATION PASS**。原九门未降级（G10 为追加门）。
- **安装（同一工作区）**：`plugin_manager` 安装返回 `application=applied`、`enabled=true`、`moduleName=@local/partimento-lens`、`version=1.0.0`，package exit 0。即“代码 + 安装 + Host”三层已实际验收。
- **Host/HTTP**：`web_fetch http://127.0.0.1:58667/api/partimento/health` → **HTTP 200**；`data` 计数：examples=7、bass_events=38、slices=8、ngrams=62、locators=3、pending=0。
- **真实 Client 槽**：`Slots.listSubTree(root=sidebar.panellist)` 当时**没有** `music-corpus`；源码审查无 blocker。要让真实左侧入口出现，需要已认证的主 GUI 硬刷新以接收新的 boot/client 图；用户已明确选择“**暂不刷新，先交付**”。
- **因此最终记录结论**：代码/安装/Host 已验收；**真实左侧入口的视觉与点击、四视图交互仍未验收**——不得写成“入口已出现”“视觉通过”或“交互通过”。待用户同意刷新后，需在已认证主 GUI 另行做视觉/点击验收并追加记录。

## 3. 未执行 / 未覆盖 / 已核验安装边界（必须知晓）

- **真实 DSH profile 安装：已执行（2026-12-01 21:4x，lead 本机）。** `plugin_manager install_bundle` 返回 `application=applied`、`enabled=true`、`@local/partimento-lens 1.0.0`、package exitCode 0；`list_plugins` 显示 `include:partimento-lens enabled=true fiberPhase=active`。详见 §2.3。
- **新会话烟测：未通过（待用户在 GUI 新会话执行）。** 安装后 `cordis Tool.listTools` 已见 3 个工具、`GET /api/partimento/health` HTTP 200；但 `POST /api/session/create` 两次均 unauthorized（无 Origin / 同源 Origin），未完成真实新会话的 LLM 工具调用。`test/e2e/host.test.mjs` 的 fake ctx + 真实 HTTP 服务器仍只覆盖 Host 适配层，不替代真实 LLM 会话；不得把 §2.3 的安装/HTTP 核验写成完整端到端 LLM 验收。
- **T6d（`resolve_state='missing'` → `E_CITE_UNRESOLVED`）未做端到端覆盖**：本轮 7 个例子全部 synthetic，无 book 例，真实 locator 均为可解析项；该分支由 `src/core/cite.mjs` + `test/unit/cite.test.mjs` 单测覆盖（不在本 BUILDLOG 的 e2e 范围内）。
- **音乐语料库 UI 的视觉与真实交互：未验收。** 第二波验收只有静态检查、`node:vm` 注册检查和 headless HTTP（临时 DB）探针；**未完成已认证主 GUI 的视觉/截图/真实点击**（曾开 sidecar，但未完成已认证主 GUI 渲染/截图），没有验证键盘焦点/aria 的运行时行为、locale 切换、DSH GUI 中 `main`/`sidebar.panellist` 的实际渲染与图标/顺序观感。§2.4 的“13/13、G10 PASS”只代表这些静态/VM/HTTP 断言通过，**不代表视觉或真实点击验收通过**。
- **【历史边界，已由 §2.5 取代】第二波（22:14 时）未重复安装/重启 DSH profile。** 当时 §2.3 的安装记录是 21:4x 的旧产物状态；本轮 client.js/locale/icon/package.json 更新后未重新 `plugin_manager install_bundle`、未重启宿主，也未在 GUI 中确认左侧入口出现。**该状态已被 §2.5 取代：lead 已在 UI 返工后对同一工作区重新安装（`application=applied`、`enabled=true`、`@local/partimento-lens 1.0.0`）并核验 health HTTP 200；最终安装结论以 §2.5 为准，不再表示“最终未安装/未核验”。**
- Node v25 对契约原始 `node --test test/unit test/e2e` 命令的目录参数不兼容（见 §2.1）；accept G1 用 glob 等价替代，若在 CI 上用 Node ≥22 需按 Node 版本确认行为。
- 本机未执行 `npm pack`/发布检查；未提交 git。
- 契约 §9 的官方命令默认把 build 写到真实 `data/corpus.sqlite`；本验收按任务隔离要求改为显式 `--examples-dir/--locators/--db/--pending-dir` 指向 os.tmpdir() 工作树，语义与官方命令相同；真实 data/ 与 corpus/pending/ 的前后一致性由 `summary.isolation` 的 sha256/内容快照守护（见 §1）。
- **真实左侧入口视觉/点击与四视图交互：未验收（截至 2026-12-01 22:43）。** 见 §2.5：`Slots.listSubTree(root=sidebar.panellist)` 当时无 `music-corpus`，用户选择“暂不刷新，先交付”。源码/安装/Host 通过不等于入口出现；需已认证主 GUI 硬刷新后单独做视觉与点击验收，届时再追加。

## 4. 复现

```bash
cd /Users/yuxuan/Project/dsh-music-corpus
node src/cli/corpus.mjs build
node src/cli/corpus.mjs doctor
node --test "test/unit/**/*.test.mjs" "test/e2e/**/*.test.mjs"
npm test                             # 期望 169/169，exit 0
node scripts/accept.mjs --verbose    # 期望 10/10（G1–G9 原九门 + G10 UI/API）+ ISOLATION PASS，exit 0；真实 data/pending 只读
```

## 5. 日志清单

| 文件 | 内容 |
|---|---|
| /tmp/partimento-qa/accept_ui_round1.log | 第二波十门 accept（G1 tests=169、G10 uiTests=13、10/10、ISOLATION PASS，exit 0） |
| /tmp/partimento-qa/ui_contract_round1.log | 新增 `test/e2e/ui-contract.test.mjs` 单独运行日志（13/13，exit 0） |
| /tmp/partimento-qa/accept_round3_isolated.log | 最终 accept 九门 + isolation 完整日志（exit 0） |
| /tmp/partimento-qa/e2e_round4.log | 最终 e2e 13/13 日志（exit 0，含 T4b） |
| /tmp/partimento-qa/e2e_round2.log | 返工中间轮 e2e 日志（11/12，仅遗留 tools 断言问题，已修） |
| /tmp/partimento-qa/accept_round2.log | 隔离前 accept 9/9 日志（历史：当时 G9 仍用真实 registry，已被 round3 取代） |
