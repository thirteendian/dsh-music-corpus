# 音乐语料库（Partimento Lens）— Web 面板说明

本文是 task-16 的实现说明，不是已完成的视觉验收记录。用户可见名称为「音乐语料库」，包名仍为 `@local/partimento-lens`，因此 ModuleLoader id、`partimento_*` 工具和 `/api/partimento` 前缀都保持不变。

## 入口与加载

- Host bundle 通过 `cordis.patch.yml` 插入，客户端模块由 `package.json` 的 `exports['./client']` 指向 `client.js`，`dsh.client` 声明 `platform:'web'`、`immediately:true`，并注入官方侧栏包。
- `client.js` 没有构建链，直接使用 `React.createElement`，只 `require('react')`。模块通过 `window.__ModuleLoader__.load({ id:'@local/partimento-lens', factory })` 注册，factory 返回 `{ inject:['slots'], apply }`。
- `apply` 的全部注册都放在一个 `ctx.effect` 中，并返回逆序清理函数。左侧全局入口为 `ctx.slots.inject('sidebar.panellist', …)`，主面板为 `ctx.slots.inject('main', …)`，两者的 id/key 都是 `music-corpus`。不使用 `sidebar.right`，也不使用 iframe。
- 面板只向同源 `/api/partimento/*` 发只读 GET，`credentials:'same-origin'`。请求成功契约是 `{ok:true,data}`，业务失败是 `{ok:false,error:{code,message}}`；两种失败都会显示 `code: message`，不会伪造数据。
- 环境边界在客户端先判断：`file:` 协议，以及页面主机不是 `localhost` / `127.0.0.1` / `[::1]`（loopback）时，面板顶部只显示一条明确提示，并跳过 health/examples/locators/详情等所有请求，避免对必然被 Host 拒绝的地址刷出多条红色错误。Host 侧的安全策略不因此放宽；代码不写死端口。

## 四个视图

1. **谱例库**：`GET /examples` 取 `{examples,total}`，按 `example_id` 升序展示标题、调性、composer/work、计数、合成标记和出处。`key` 既兼容 Host 返回的字符串（如 `C major`），也兼容旧的对象形态（读取 `key.label`）；选中后 `GET /example/<id>?includeSlices=true` 展示低音事件表与 slices 表。页面明确标注「事件视图，非雕版谱面」，不渲染五线谱。
2. **低音检索**：bass 必填，upper 可选，maxHits 只接受 1–20 的整数，includeSynthetic 显式转为 `true`/`false`；查询编码与 Host 的 `http.mjs` 一致（空格或 `+` 分隔，服务端按 `[\s+,]+` 切分）。结果可打开对应谱例详情，只说明低音序列相近，不做 prinner/cadence/regola 判定。
3. **对位统计**：bass 必填、upper 可选；逐位置显示上方音程、数字、运动及其出现次数。`insufficient` 原样列出 `q_index` 和 `reason`，不追加「通常/一般/应当」等补全。
4. **出处管理**：`GET /locators` 取 `{locators,total}`，逐行显示 slug、书页、PDF 页、锚点、解析状态和 `display` 原文；不重新拼接 `[[slug#pN]]` 引用语法。

## 数据纪律

- 合成例（`synthetic=true`）统一显示「合成例 · 无书页出处」，绝不拼 `[[slug#page]]`，也不把合成例当作书例。
- 数字低音三态保留：`figure=null` 显示「无数字」，`figure=''` 显示「空（有框无数字）」，有数字时原样显示；绝不回落到 5/3。
- 面板常驻两条提示：当前语料很小（≤7 例），任何「历史上常见/倾向于」的结论都超出数据支持范围；本轮没有范式判定，命中只表示低音序列相近。
- 健康统计卡展示 examples、bass_events、slices、locators、pending 等计数；刷新按钮重新拉取 health/examples/locators，并刷新已选谱例详情。

## 可访问性与样式

按钮均为原生 `button`，表单使用 `label` + `id` 关联，tablist 使用 `role="tablist"` / `role="tab"` / `role="tabpanel"`，加载态与错误态分别使用 `role="status"` 和 `role="alert"`。布局用 CSS grid/flex 自适应，窄屏折叠；所有颜色来自 `--dsw-alias-*` 主题变量，不写死颜色。

## 已知边界与验证状态

本说明只描述代码契约。已执行 `node --check client.js`、JSON 解析和 `test/unit/client.test.mjs`；未在真实浏览器里做像素、点击或键盘走查，也未声明安装/生效。另有 QA 负责的 e2e UI/API 契约测试与真实 profile 安装验证，不在本文件范围内。
