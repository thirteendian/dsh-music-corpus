# Host ↔ Client 通信与宿主能力（music-corpus 插件）

调研对象 `@local/dsh-knowledge-butler`（profile link → `/Users/yuxuan/Project/dsh-knowledge-butler`，唯一同时有 host+client+长任务+SQLite 的本地范例）。运行时：Electron 44.7.0 内置 Node 24.21.0 / ABI 149；profile `~/.dsh/profiles/desktop`。

## 结论（TL;DR）

1. **通信 = 同源 HTTP + 自定义 REST 约定**，不是 RPC：Host 用 `ctx.webServer.register({kind:'prefix'})` 挂 `/api/<plugin>`，client 用 `fetch(BASE+path)`（同源自动带 cookie），Host 内部再注入私有凭据。
2. `ctx.remote` / typert RPC **对第三方插件不可用**（`dsh-api-remotes/README.md:77`「capability set is fixed by explicit build-time value imports」，:78 新增能力要改装配包）→ 给 client 加能力只能自己开路由。
3. agent 侧用 `ctx.tools.register()` + `ctx.systemPrompt.section()`，与 HTTP 路由共享同一段业务逻辑（`practices.md:7-11`「一个操作两个调用方」）。
4. 右栏入口：`ctx.sidebarRightTabs.register()` + `ctx.slots.register({name:'sidebar.right.pane.tab', key})`，打开用 `ctx.sidebarRight.openTab(kind)`（详见 `sidebar-api.md`）。
5. 数据层用 `node:sqlite`（DatabaseSync）：宿主实测 SQLite 3.53.4，FTS5/trigram/porter 全可用、零原生依赖；不要 better-sqlite3（要匹配 ABI 149，装插件不该触发编译）。
6. 中文检索必须**构建期预分词**（实测 unicode61 查「三重奏」=0、trigram 查 2 字词=0，互补失效）。
7. 别人的 `index.sqlite` 只当一次性导入源，不当长期依赖。
8. 语料默认 `/Users/yuxuan/KnowledgeButler/baroque`（非 TCC 路径，2.1G 可读写）；`~/Documents` 需完全磁盘访问或放弃。

## 通信模式（证据）

Host（`/Users/yuxuan/Project/dsh-knowledge-butler/index.js`）
- `index.js:38` `export const inject = ['webServer','credentials','tools','systemPrompt']`（未声明 inject 就访问服务会抛 `cannot get property X without inject`）；`index.js:118` `export function apply(ctx)`；:127 全部注册包进 `ctx.effect(fn,'...')` 并返回清理（不清理会撞 `duplicate prefix route`）
- `index.js:131-135` `ctx.webServer.register({ kind:'prefix', path: ROUTE, handler:(req,res)=>service.handle(req,res) })`，`ROUTE='/api/knowledge-butler'`（:41）
- `index.js:1233` `handle()`：`new URL(req.url,'http://127.0.0.1')` → `sub=pathname.slice(ROUTE.length)` 自行分发；`/ping` 回 `{plugin, daemon:{port,pid}, alive}`
- `index.js:1247` 非 GET/HEAD/OPTIONS 先过 `originAllowed()`（:1826-1840：`Host` 是 localhost + `Origin`/`Sec-Fetch-Site` 同源），否则 403 `forbidden_origin`。**CSRF 必须自己写**，框架不管
- 响应约定 `{ok:true,data}` / `{ok:false,error:{code,message,detail}}`

Client（`.../client/index.js`，构建产物）：`client/index.js:2104` `var BASE='/api/knowledge-butler'`；:2138 `req()` → `fetch(BASE+path,{method,headers,cache:'no-store'})`；无 token、无 credentials 选项（同源默认带 cookie，:13170 一处显式 `credentials:'same-origin'`）。
鉴权分层：浏览器↔Host 靠同源 cookie；Host↔daemon 才用 Bearer（端口/令牌在 `runtime.json`，client 永远看不到）。**照抄这个分层**。

agent 侧（`src/host/agent.js`）：:418-419 `svc('tools')`/`svc('systemPrompt')`；:492-506 `systemPrompt.section({name,order:60,text:(context)=>string})`——**text 必须同步**，DSH 不 await，async 会抛 `text.indexOf is not a function`；:522-526 `tools.register({name,description,parameters,output:{schema,render},execute})` 返回 disposer。

## 宿主能力清单

稳定（抽象服务 + 文档 + 官方包在用）
| 能力 | 入口 |
|---|---|
| HTTP 路由 | `ctx.webServer.register({kind:'exact'\|'prefix', path, handler(req,res)})`、`registerUpgrade`、`registerFallback`、`getOrigin()` |
| agent 工具 | `ctx.tools.register(definition): () => void` |
| 系统提示段 | `ctx.systemPrompt.section({name,order,text})` |
| 子进程 | `ctx.subprocess.spawn(spec)` / `resolveExecutable` / `spawnTerminal` |
| 沙箱内启动 | `ctx.sandbox.confine(argv, policy)` + `ctx.sandboxPolicy.{defaultMode,workspaceRoot,additionalWritableRoots}` |
| 目录选择（仅 Host） | `ctx.directoryPicker.capability()` → `{kind:'native',pick(signal)}` \| `{kind:'browse',list,createDirectory}`（`dsh-host-directory-picker/README.md:36,52`） |

`SubprocessSpawnSpec={argv:string[],cwd:string,stdio:{stdin:'ignore'|'pipe'|{data},stdout:'pipe'|'inherit'|{maxBytes},stderr:同,control?:'pipe'},graceMs:number,signal?,env?}`；handle 给 `collected.stdout.readFrom(byte)→{text,nextOffset,lossy,spillPath?}`、`done:Promise<{exitCode,signal}>`、`terminate()`。跑 Audiveris/python 用它，别用裸 `child_process`（可观测、可取消、可 spill）。

实验 / 不可依赖：① `ctx.remote` 第三方无法新增命名空间（`dsh-api-remotes/README.md:77-78`）；② 全部 `@deepseek-ai` 包 README 搜 `pickDirectory|uiWorkspace\.pick` → **无命中**，`ctx.uiWorkspace.pickDirectory` 不存在，`directoryPickerController` 只在官方装配里挂；③ knowledge-butler 只 `export` 了 `name/inject/apply`（`grep -n "^export" index.js`），无 `ctx.provide`/Service → `ctx.inject(['knowledgeButler'])` 不可行。

## 数据层

**Node 是宿主的**：Electron 44.7.0 内 Node 24.21.0（`modules=149`），不是系统 node 25.5（`~/.nvm/versions/node/v25.5.0`）。插件永远跑在宿主里。

`node:sqlite` 实测可用（`ELECTRON_RUN_AS_NODE=1 $DSH_NODE_EXECUTABLE`）：`sqlite_version 3.53.4`，`fts5`、`tokenize=trigram`、`tokenize=porter` 建表+插入全通过。Node 24 下仍打 ExperimentalWarning，但它是插件场景唯一稳妥选择：better-sqlite3 要匹配 Electron ABI 149 预编译，用户装插件触发 rebuild 不可接受。

**中文 FTS 实测**（对 `baroque/index.sqlite` 只读；`chunk_fts` 是 `content='chunk'` 外部内容表、unicode61，`chunk_trgm` 同构 trigram）：通奏低音 4/109、低音 15/**0**、赋格 13/**0**、三重奏 **0**/69、巴洛克 2/77（unicode61/trigram）。unicode61 把连续 CJK 当整段 token（查中短语=0），trigram 要求 ≥3 字符（2 字词=0）。
→ 方案：**构建期 Python(jieba) 预分词**，把空格拼好的 token 写进自己的 `chunk.text_tokens`，FTS5 用 `tokenize='unicode61 remove_diacritics 2'` 索引 **token 列**；另建 trigram 影子表做子串/短词回退；语义召回另接 bge-m3。构建期依赖可自带（现成 venv `server/.venv/bin/python` `import jieba` → ModuleNotFoundError；系统 python3 3.11.4）。

**别人的 `index.sqlite` 怎么用**
- 只读打开**可行**：`new DatabaseSync(path,{readOnly:true})` 成功（WAL 现场存在），`match '巴洛克'`=2，写入抛 `attempt to write a readonly database`；WAL 允许多读一写，只读连接不阻塞它写。
- 但**不能当长期依赖**：① schema 属主是它（外部内容表 + `vec` 向量表都是内部约定），随它升级而变；② 它是唯一写者，可能读到 checkpoint/迁移中的半态；③ 复用它 HTTP 要拿 `runtime.json` 私有 Bearer；④ 它的 MCP 工具只在 agent 会话可见，client/host 代码调不到。
- **推荐**：首次建库一次性导入——只读读 `doc/chunk`（`id,doc_id,page,heading,text,uid`），写进**自己的**库并重新分词，之后脱钩。原件（`originals/*.pdf` 62 本、`sources/*.md` 42 个）才是事实源。

## TCC 方案

现状：`ls ~/Documents/Books` → `Operation not permitted`（EPERM，macOS TCC，不是 DSH 沙箱）。插件自己的 `node:fs` 不吃 DSH 工具沙箱，但同样吃 TCC。

| 方案 | 做法 | 影响 | 评价 |
|---|---|---|---|
| A 换位置 | 语料已在 `~/KnowledgeButler/baroque`（可读写） | 默认 `Config.corpusRoot` 指它，其余不改 | **推荐**，零权限成本 |
| B 授权 | 系统设置→隐私与安全性→完全磁盘访问→勾 DeepSeek Harness（需重启） | 仍要 `stat` 失败降级，`corpusRoot` 必须可配 | 备选，用户操作重 |
| C UI 选目录 | 自建路由内 `spawn('osascript',['-e','choose folder ...'])`（knowledge-butler `index.js:1717` 就这么干；非 darwin 返 501），或收手输路径再校验 | 多一个 `/pick-root`；路径要白名单（防符号链接，须含 `index.sqlite` 或 `originals/` 才认） | 可行，但**别用 `ctx.uiWorkspace.pickDirectory`**（不存在），也别调 `ctx.remote.directoryPicker`（不在固定清单） |
| D 复制进工作区 | `cp -R` 进 `corpus/` | 2.1G 双份、易漂移 | 拒绝 |

结论：A 默认，B 作为读老库的可选升级，C 作为「用户自带语料」入口（自实现），D 不做。

## 最小骨架（字段已核对）

`package.json`（照 `knowledge-butler/package.json` 结构；`zod` 在 profile `node_modules` 可解析）
```json
{ "name": "@local/dsh-music-corpus", "type": "module", "private": true,
  "exports": { ".": "./index.js", "./client": "./client/index.js", "./icon": "./icon.svg", "./locale/*.json": "./locale/*.json" },
  "dsh": { "bundle": { "patch": "./cordis.patch.yml" },
           "client": { "platform": "web", "immediately": true, "inject": ["@deepseek-ai/dsh-client-ui-sidebar-right"] },
           "manifestVersion": 1 } }
```
Host `index.js`（`cordis.patch.yml` 写 `- insert: [ { id: music-corpus, name: '@local/dsh-music-corpus' } ]`）
```js
import { z } from 'zod'; import fs from 'node:fs/promises'; import path from 'node:path'
export const name = 'music-corpus'
export const inject = ['webServer', 'tools']
export const Config = z.object({ corpusRoot: z.string().default('/Users/yuxuan/KnowledgeButler/baroque') }).prefault({})
const ROUTE = '/api/music-corpus'
export function apply(ctx, config) {
  const svc = createService(config)
  ctx.effect(() => {
    const offRoute = ctx.webServer.register({ kind: 'prefix', path: ROUTE, handler: (req, res) => svc.handle(req, res) })
    const offTool = ctx.tools.register({
      name: 'corpus_list', description: 'List local music corpora (books / OCR markdown / index state).',
      parameters: { type: 'object', properties: {}, required: [], additionalProperties: false },
      output: { schema: { type: 'string' } }, execute: async () => JSON.stringify(await svc.list(), null, 2) })
    return () => { offTool(); offRoute() }
  }, 'music-corpus: routes + tools')
}
function createService(config) {
  const root = config.corpusRoot
  const count = async (d, ext) => { try { return (await fs.readdir(path.join(root, d))).filter(f => f.endsWith(ext)).length } catch { return null } }
  async function list() {
    let indexed = null; try { indexed = (await fs.stat(path.join(root, 'index.sqlite'))).mtime.toISOString() } catch {}
    return [{ id: 'baroque', title: '巴洛克 / partimento', root, books: await count('originals', '.pdf'), sources: await count('sources', '.md'), indexed }]
  }
  return { list, async handle(req, res) {
    const sub = new URL(req.url, 'http://127.0.0.1').pathname.slice(ROUTE.length) || '/'
    const ro = ['GET', 'HEAD', 'OPTIONS'].includes(req.method)
    if (!ro && !originAllowed(req)) return send(res, 403, { ok: false, error: { code: 'forbidden_origin', message: '仅允许本机同源写请求' } })
    if (req.method === 'GET' && sub === '/corpora') return send(res, 200, { ok: true, data: { corpora: await list() } })
    send(res, 404, { ok: false, error: { code: 'not_found', message: sub } }) } }
}
function send(res, status, body) { const s = JSON.stringify(body); res.writeHead(status,
  { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(s), 'cache-control': 'no-store' }); res.end(s) }
function originAllowed(req) {
  const host = String(req.headers.host || ''); if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host)) return false
  const o = req.headers.origin; if (!o) return req.headers['sec-fetch-site'] === 'same-origin'
  try { return new URL(o).host === host } catch { return false } }
```

Client `client/index.js`（产物形态 `window.__ModuleLoader__.load({id,factory})`）
```js
window.__ModuleLoader__.load({ id: '@local/dsh-music-corpus', factory(require) {
  const React = require('react'), h = React.createElement
  const BASE = '/api/music-corpus', TYPE_ID = '@local/dsh-music-corpus/panels'
  async function api(p) { const r = await fetch(BASE + p, { cache: 'no-store' }); const j = await r.json()
    if (!j.ok) throw new Error(j.error?.message || String(r.status)); return j.data }
  function CorpusPanel() {
    const [s, set] = React.useState({ loading: true })
    React.useEffect(() => { api('/corpora').then(d => set({ loading: false, corpora: d.corpora })).catch(e => set({ loading: false, error: String(e) })) }, [])
    if (s.loading) return h('div', null, '读取语料库…'); if (s.error) return h('div', null, s.error)
    return h('ul', null, s.corpora.map(c => h('li', { key: c.id }, `${c.title} · ${c.books} 本 / ${c.sources} 篇`)))
  }
  return { inject: ['slots', 'sidebarRightTabs', 'sidebarRight'], apply(ctx) {
    ctx.effect(() => ctx.sidebarRightTabs.register({ id: TYPE_ID, kind: 'music-corpus', title: () => '谱例语料' }))
    ctx.effect(() => ctx.slots.register({ name: 'sidebar.right.pane.tab', key: TYPE_ID }, CorpusPanel))
  } }
} })
```
打开右栏：`ctx.sidebarRight.openTab('music-corpus')`；`sidebar.right.tab.menu.item` 可加内容级菜单项。

## 风险

1. `node:sqlite` 仍 Experimental（Node 24 打警告），升级 DSH 要回归语法。缓解：SQL 全集中在一个 `store.js`。
2. 路由安全边界全在自己手里：必须校验 `Host` + 写请求 `Origin`；**绝不把 token 交给浏览器**（knowledge-butler 的分层正确：token 只留 Host）。
3. `/api/music-corpus` 是全局命名空间；`ctx.effect` 清理漏掉会 `duplicate prefix route`。
4. TCC 仍在：`~/Documents` 无 FDA 时 EPERM，`list()` 要把「不可读」当正常状态返回，不能抛 500。
5. Audiveris 是 JVM 重活（单本 PDF 数分钟）：走 `ctx.subprocess.spawn` + 自己的 job 表，进度落 SQLite 而非内存（刷新不丢）；jieba 装不上就退化到「单/双字 + 词典最长匹配」。右栏 tab 的 `title(address)` 在打开时捕获，改名不刷新；`keepMounted` 常驻内存。
