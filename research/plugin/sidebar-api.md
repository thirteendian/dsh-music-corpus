# 第三方插件往 dsh-better-sidebar 注册 Tab：契约与最小骨架

依据：`dsh-better-sidebar@0.33.0` 源码（`~/.dsh/profiles/desktop/node_modules/dsh-better-sidebar/src/`）与 DSH `dsh-doc` skill 的 references。行号为该版本行号。

## 结论
1. **选 `ctx.betterSidebar.registerTab`，不自己接原生右栏。** 决定性事实：better-sidebar 的 tab 默认就落在 DSH **原生右栏**——`OpenTabSeed.target` 缺省 `'right'`，即「DSH 的右 Sidebar，插件内容在那里注册为原生 tab type」（service.ts:915-925）；`TabDescriptor.bottomOnly` 注释同样确认：除非显式声明 `bottomOnly`，**每个注册的 type 同时成为原生右栏的 tab type（guide capsule + `kind`）**。它是原生右栏之上的一层管理器，不是并列的另一条栏。
2. **原生 API 存在但更底层**：`sidebarRightTabs.register({id,kind,keepMounted,priority,title,guide})` + `ctx.slots.register({name:'sidebar.right.pane.tab', key, inject:()=>({ctx})}, Body)` + `sidebar.openTab(kind)` + `sidebar.mounted.getSnapshot()`（`dsh-ego-browser/lib/client.js:4753-4810` 的 `mountNativeSidebarTab`，与 `:4674-4706` 的 better-sidebar 版并存）。走原生要自写 tab 条、按会话持久化、`+` 菜单、去重、错误边界、用户开关；走 better-sidebar 全免。
3. ego-browser 两条都挂是**降级**而非二选一：`getOptionalService('betterSidebar')` → 否则 `ctx.inject(['betterSidebar'], cb)`；另一路 `ctx.inject(['sidebarRight','sidebarRightTabs'], ...)`。我们只要第一条 + 可选探测。
4. **物理形态是 npm 包（bundle）**：`dsh.bundle.patch` → `cordis.patch.yml`（一个 `insert` 行），`exports['./client']` → `lib/client.js`；该文件必须被 `window.__ModuleLoader__.load({ id, factory })` 包住且 **`id` 必须等于包名**；`factory(require)` 返回 cordis 插件对象 `{ inject, apply }`（`templates/decoration/client.js`）。
5. **React 由宿主提供**：factory 的 `require('react')`（`dsh-better-sidebar/lib/client.js`、`dsh-git-graph/lib/client.js` 均命中）。禁止第二份 React、禁止 CDN/UMD（`references/ui-plugin.md`）。
6. **不需要打包器**：装好的第三方 `lib/client.js` 是压缩产物（genui 带 `//#region \0rolldown/runtime.js`），但官方模板的是**手写 22 行裸 ESM**；本机无 esbuild/rolldown（全局 node_modules 只有 npm）。骨架用手写 `client.js`（`React.createElement`，无 JSX），零构建。

## 精确契约
### TabDescriptor（service.ts:185-316；`registerTab` 在 service.ts:786）
| 字段 | 类型 | 语义 / 注意 |
|---|---|---|
| `id` | `string` **必填** | 唯一，**同时就是 `SidebarTab.type`**，建议 `'my-plugin:name'` |
| `title` | `string \| (() => string)` **必填** | 函数则渲染时求值，跟随 locale |
| `component` | `(props: TabComponentProps) => ReactNode` **必填** | 抛错只清空该 tab（`RenderBoundary`） |
| `description` | `string \| (() => string)` | `+` 菜单标题下副行；DSH≥0.1.5-rc.1 且 guide ≤4 条时才渲染 |
| `icon` | `ReactNode \| ((size:number)=>ReactNode)` | 传函数拿尺寸（`+` 菜单传 14） |
| `order` / `hidden` / `bottomOnly` | `number` / `boolean` / `boolean` | 升序默认 100；`hidden` 不进 `+` 菜单但可 `openTab`；**别设 `bottomOnly`**（只进底部工作台，且不再进原生右栏） |
| `available` | `(ctx, scope, state) => boolean` | false → `+` 菜单变**灰行**（非隐藏） |
| `single` / `dedupeKey` / `createTab` | 见名 | `single` ≡ `dedupeKey:()=>id`，命中则聚焦已有 tab（触发 `onActivate` 而非 `onOpen`）；`createTab` 返回 `null` 即拒绝铸造 |
| `onClose` / `badge` / `rightActions` / `settings` / `urlTarget` | 见名 | 关闭回调（仅 service 路径）/ 计数气泡 99+ 封顶 / pane tab 条右端按钮（v0.25.0+）/ 设置声明 / 抢占 GUI 外链（首个注册者胜） |

用户能在 Side card 设置里**关掉某个 tab**：`buildNewTabOptions` 用 `service.isTabEnabled(d.id)` 过滤（`TabContent.tsx:66-71`，声明 service.ts:865）。别假设自己一定可见。

### TabComponentProps（service.ts:166-182）—— component 实际收到什么
`{ ctx, store, scope, tab, visible, expanded?, revealed?, onToggleDir?, onReferenceFile?, onOpenFile?, onOpenDiff?, onSubagentJump? }`，由 `TabContent.tsx:52-58` 逐个传入。

- **`scope` 就是 `SessionScope`**：`{ sessionId: string; cwd?: string; repoRoot?: string }`（`client/api.ts`）。**`sessionId` 从 `scope.sessionId` 拿**，不要从 `ctx` 猜。
- `scope` 由 `useSessionScope(sessionId, cwd)`（`TabContent.tsx:42`）产出并**按内容稳定**（注释：tab body 的 memo/effect 依赖它，每帧重建会让 diff 预览反复重读整文件）→ 放进依赖数组安全。
- `visible` = **该 tab 是激活的 且 面板是打开的**（service.ts:170-171），用来暂停轮询/动画。
- `tab.meta` 是插件私有状态，**必须 JSON 可序列化**：随布局持久化、重载原样恢复。

### 持久化 / URL / 关闭
- **按会话各存一份**：`STORAGE_PREFIX='dsh-sidebar:v1'`（state.ts:657），键 `` `${STORAGE_PREFIX}:${sessionId}` ``（state.ts:697-708）落 `localStorage`，会话加载时读回。
- `sanitizePersistedTab`（state.ts）只保留 `id/type/title/path/meta`；`line` **故意丢弃**（一次性导航目标）。`meta` 原样带过。
- **未注册 type 也保留**：渲染 `OrphanedTab`（`client/OrphanedTab.tsx:1-11`，「插件未加载」+ type 字符串），插件后加载即自动恢复——这就是降级路径。
- **没有 URL 路由**：`src/client` 内 `pushState`/`location.hash`/`replaceState` 只出现在 `mermaid-frame-asset.generated.ts`；tab 不可 URL 寻址，前进/后退与 tab 无关。
- 关闭：tab 条 X → `closeTab(tabId: string, scope?: SessionScope): void`（service.ts:907），触发 `onClose`。主动开：`openTab(seed: OpenTabSeed, scope?: SessionScope): void`（service.ts:895），`seed={type,title?,path?,meta?,id?,url?,target?:'right'|'bottom'|'side',reveal?}`，`reveal:false` = 后台开（配合未读点）。

### `ctx.effect` 清理
`registerTab` 返回 disposer，**必须挂 `ctx.effect`**，fiber 销毁时自动调用（service.ts:1-21 文件头，HMR 安全）：

```js
apply(ctx) { ctx.effect(() => ctx.betterSidebar.registerTab({ /* … */ })) }
```

同理 `document.createElement('style')` 这类命令式副作用要在 `apply` 里注册并**返回清理函数**（`references/ui-plugin.md`）。不返回 disposer 的顶层注册会泄漏到热更新之后。

## 骨架代码
放工作区（不能放 `$DSH_HOME`，`references/plugin-development.md`），`plugin_manager install_bundle` 收绝对路径。

```
dsh-music-corpus-plugin/{package.json, cordis.patch.yml, icon.svg}
dsh-music-corpus-plugin/lib/{index.js, client.js}
```

`package.json`（照 `templates/decoration/package.json`）：

```json
{
  "name": "dsh-music-corpus",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "exports": { ".": "./lib/index.js", "./client": "./lib/client.js" },
  "files": ["lib", "cordis.patch.yml"],
  "dsh": {
    "bundle": { "patch": "./cordis.patch.yml" },
    "client": { "platform": "web", "immediately": true, "inject": [] }
  }
}
```

`cordis.patch.yml`——把 host 插件行插进 profile 插件树：

```yaml
- insert:
    - id: music-corpus
      name: 'dsh-music-corpus'
```

`lib/index.js`（host 半，必须导出 `name`；此处不注册工具）：

```js
export const name = 'music-corpus'
export function apply(ctx) { /* 以后 ctx.tools.register(...) 在这 */ }
```

`lib/client.js`——**整个文件就是一个 `__ModuleLoader__.load`**，`id` 必须等于包名，`factory` 返回 `{ inject, apply }`：

```js
window.__ModuleLoader__.load({
  id: 'dsh-music-corpus',
  factory(require) {
    const React = require('react')          // 宿主提供，勿打包
    const h = React.createElement
    function CorpusTab({ scope, visible }) {  // scope.sessionId 即当前会话
      return h('div', { style: { padding: 12, fontSize: 13 } },
        h('h3', { style: { margin: '0 0 8px' } }, 'Music corpus'),
        h('p', { style: { color: 'var(--dsw-alias-text-secondary)' } },
          'session: ' + scope.sessionId),
        h('p', null, visible ? 'hello' : 'hello (paused)'))
    }
    return {
      // 不硬写 inject:['betterSidebar']：没装它就整块 client 失活
      apply(ctx) {
        ctx.inject(['betterSidebar'], (ctx) => {
          ctx.effect(() => ctx.betterSidebar.registerTab({
            id: 'music-corpus:corpus', title: () => 'Corpus',
            order: 60, single: true, component: CorpusTab,
          }))
        })
      },
    }
  },
})
```

- **样式**：行内用 `var(--dsw-alias-*)` token（`references/practices.md`），不写死颜色；**禁止** `require('@deepseek-ai/dsh-client-ui-primitives')`（明令禁止；`dsh.client.inject` 只做激活排序，不是可 require 的模块）。
- **文案**应走 Client locale（`ctx.locale`），骨架先硬编码。
- **TS 版**：写 `.tsx`，`import type { TabDescriptor, TabComponentProps } from 'dsh-better-sidebar'`（`src/index.ts:84-95` 已导出）；`import type {} from 'dsh-better-sidebar'` 触发 `declare module '@deepseek-ai/cordis'` 合并，让 `ctx.betterSidebar` 有类型（`context-types.ts` 末尾）。
- **可选构建**（本机无 esbuild）：`npx esbuild src/client.tsx --bundle --format=cjs --external:react --jsx=transform --outfile=lib/_client.cjs`，再用 ~6 行脚本塞进 `factory: (require) => { … }` 壳并前置 `window.__ModuleLoader__.load({ id: '<包名>', factory: (require) => {`。手写路径不需要。

## 风险
1. **引擎锁版本**：better-sidebar 声明 `engines.dsh >=0.2.2-rc.3 <0.3.0`；DSH 升 0.3 它整体失效，我们的 tab 变 `OrphanedTab`（状态不丢，占位）。
2. **持久化只有 localStorage 且按 sessionId**：清缓存即失；别把唯一副本放 `tab.meta`。
3. **用户可关掉我们的 tab**（`isTabEnabled`），`+` 菜单里也可能没有——不能假设它是唯一入口。
4. **`available:false` 不等于隐藏**（只变灰）；要隐藏用 `hidden`。**别撞内置 type**（`explorer`/`editor`/`diff`/`browser`/`terminal`/`sidechat` 有特判，`sanitizePersistedTab` 会把 `explorer` 改写成 `editor`）。
5. **`ctx.inject` 是回调式**：apply 返回时 tab 未必已注册，别在 apply 之后同步假设它存在；`dsh.client.inject` 里列 `dsh-better-sidebar` 未验证（ego-browser 选择不列、靠运行时探测），我们先照它（空数组 + `ctx.inject`），避免强依赖阻断 boot。

## 待验证
1. 真实 profile 装一次本骨架：`+` 菜单出现 Corpus、点开不报错、重载后 tab 仍在（键 `dsh-sidebar:v1:<sessionId>`）。
2. `dsh.client.inject: ['dsh-better-sidebar']` 究竟只是排序，还是未安装时会阻断 boot——需实测（当前不列）。
3. `visible` 在**多 pane 分屏**下的语义（是否只有当前 pane 那个为 true）未读源码确认；`tab.meta` 容量/截断边界未测。
