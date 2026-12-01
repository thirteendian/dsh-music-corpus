# 谱例渲染选型（DSH 右栏插件）

> 2026-11-30 实测。来源：本机语料 `/Users/yuxuan/KnowledgeButler/baroque`、npm tarball、MuseScore 4.5.2 CLI、PyMuPDF 2.0 / Python 3.11、DSH `app.asar`。

## 结论

1. **主路径：服务端裁图。** OCR md 的 🎼 锚点 →（slug, pdf_page）+ 归一化 bbox → PyMuPDF 出 PNG → 前端 `<img srcset>` + 覆盖层高亮。前端零渲染依赖，单张 20–500KB，冷渲染 20–120ms。
2. **降级：整页 fit-width**（同接口 `bbox=0,0,1,1`）；再降级「在 PDF 标签页打开」——DSH 自带 pdf.js 预览只能整文件看，正好当兜底。
3. **MusicXML 不进主路径。** 有文件才走 **MuseScore 服务端预渲染**（0.82s/文件，SVG 14KB / PDF 9.8KB）。不要为它把 2.26MB gzip 的 verovio 打进插件包，除非要做逐音交互。
4. **数字低音不是死路。** verovio 6.4.1 实测能画 `<figured-bass>`（MEI 出 `<fb>`，SVG 出 `<g class="fb">` + 数字），前提是 `<figured-bass>` 作为 `<measure>` 子元素、放在目标音**之前**；OSMD 3.0.0 不支持；abcjs 无此概念；VexFlow 5.11 有 `FiguredBass` 类但要自己排版。

## 1. MusicXML 渲染器对比

| 方案 | 体积 raw / gzip | 首渲染（实测） | figured bass | SVG 元素 id | 许可 | 活跃度 |
|---|---|---|---|---|---|---|
| verovio 6.4.1 | 7.4MB / 2.31MB（单 mjs，wasm+字体内嵌，dist 无独立 .wasm） | Node：init 79ms + load 56ms + render 4ms（4 音） | ✅ | ✅ note/fb 均有 id | LGPL-3.0-only | 2026-11-27 push，988★ |
| OSMD 3.0.0 | 1.4MB / 375KB（另加 jszip） | 未测（需 DOM） | ❌ 包内 grep 无 FiguredBass / figured-bass | ✅ | BSD-3-Clause | 2026-11-26，2037★ |
| VexFlow 5.11.0 | 1.4MB / 764KB | — | ⚠️ 有 FiguredBass 类，无 MusicXML 解析 | ✅ | MIT | 2025-03 最后 push |
| abcjs 6.7.3 | 504KB / 145KB | — | ❌ | 部分 | MIT | 2026-11-18，2381★ |
| MuseScore CLI（服务端） | 0 客户端 | 0.82s / 文件 | ✅ mscx 2 个 FiguredBass，SVG 4 个 `class="FiguredBass"` | ❌ path + class，无逐音 id | GPL-3.0（独立进程调用） | 本机 4.5.2 |

verovio 的 SVG 片段（实测输出，可直接 CSS 高亮）：

```xml
<g id="b157t70v" class="fb">
  <text x="3337" y="1877"><tspan id="wnxjuec" class="f"><tspan font-size="405px">6</tspan></tspan></text>
  <text x="3337" y="2267"><tspan id="yct6bpd" class="f"><tspan>4</tspan></tspan></text>
</g>
```

许可：verovio LGPL-3.0-only、OSMD BSD-3-Clause（不是 AGPL，tarball LICENSE 原文）、VexFlow / abcjs MIT（tarball LICENSE 核实）。LGPL 打包 wasm 需留可替换/附源码的合规路径。

## 2. PDF 页图：预渲染 PNG vs 浏览器 pdf.js

| | 预渲染 PNG（PyMuPDF） | 浏览器 pdf.js |
|---|---|---|
| 前端体积 | 0 | pdf.min.mjs 459KB + worker 1.27MB（约 0.5MB gz） |
| 传输量 | 只传裁图 20–500KB | 整份 PDF（本批 24–71MB） |
| 首帧 | 服务端 20–120ms + 图片下载 | 下载整份 + 解码页 + 画布 |
| 裁切 | 后端 bbox 直接映射 | 前端 canvas 剪裁，需自己写 |
| 高亮 | 归一化坐标叠一层 div | 自己画，需坐标反算 |
| 缩放 | 换 dpi 重取（srcset）或矢量 | 原生清晰，但内存 = 画布 × 页 |

实测（B30，23.8MB / 71 页 / 238dpi 扫描 / 单页 1059×686pt 跨页扫描 / rotation 90）：

- open 1–6ms，load_page <1–46ms，200dpi 渲染 12–117ms（首帧含解码）。
- 半页裁切 530×617pt：110dpi 810×944 / 254KB / 18ms；150dpi 1104×1287 / 349KB / 24ms；200dpi 1471×1715 / 482KB / 30ms；**300dpi 2206×2573 / 276KB / 29ms**（采样回原生像素、无插值灰边，反而更小更锐）。
- 整页：150dpi 2206×1429 / 754KB；200dpi 2941×1905 / 991KB。
- 同一 200dpi 灰度半页换编码：gray8 296KB / png8-16c 179KB / png8-4c 95KB / **1-bit 49KB** / webp-q80 229KB / webp-lossless 246KB。
- dpi 公式：`dpi = 目标设备像素宽 ÷ (裁切宽 pt ÷ 72)`，上限取原生扫描 dpi（本批 238–600，多数 200–300）。360px@2x=720px、720px@2x=1440px；半页裁切分别约 98 / 196 dpi。
- 缓存键 `(doc_sha, pdf_page, bbox 量化 0.001, dpi, fmt)`，LRU 64MB；单张冷渲染 <120ms，先不缓存也能扛。

## 3. bbox 从哪来（当前缺口）

OCR md 只给「书 p.N / PDF p.N」，**没有 bbox**；`catalogue/page_map.csv` 对 partimento_art / gasparini 等书的 book_page 为空（跨页扫描），键只能用 `(slug, pdf_page)`。

- **A 一次性标注（最稳）**：人工或视觉模型在页图上画框，写 sidecar，如 `catalogue/score_clips.json`：`{slug, pdf_page, bbox:[x0,y0,x1,y1], label, kind}`。
- **B 半自动**：本机 tesseract 5.5.2 可用（eng.traineddata 只在 `/opt/homebrew/Cellar/tesseract/5.5.0_1/share/tessdata`，需设 `TESSDATA_PREFIX`）；200dpi 页面 TSV 实测 **2.4s/页**，能拿到 `Ex.` / `10:` 词框，裁「标题→下一标题」区间。只对含 🎼 的页跑一次（几百页 ≈ 10–20 分钟），产物同 A。
- **C 兜底**：`bbox=(0,0,1,1)` 整页。

坐标约定：**显示空间归一化**（含 `/Rotate` 之后；PyMuPDF `page.rect` 已是显示尺寸）。实测 rotation=90 的 B30 用 `Rect(x0*W, y0*H, x1*W, y1*H)` 裁出的正是画面右半页，无偏移。一页可挂多个框（跨页扫描一页 = 书 p.xxiv–xxv）。

```
GET /score/clip?slug=b30_bach_precepts_1994&pdf_page=13&bbox=0.52,0.08,0.98,0.46&dpi=196&fmt=png
← image/png; ETag; X-Clip-Native-Dpi
```

## 4. DSH 自带预览能不能复用

- **有**：`@deepseek-ai/dsh-client-ui-sidebar-documentpreview` 注册了 `pdf` 预览（`ctx.documentPreviews.register`，`extensions:['pdf']`，`loading:'bytes-complete'`，内联 pdf.js 6.3.289，canvas 逐页 + ZoomViewport，store 有 page/zoom，默认 page 1）。
- **能复用**：作为「打开整份 PDF」的跳转面（右侧栏文档标签页）。
- **不能复用**：它按整文件字节渲染，未发现对外 page 参数（TextBody 读 `navigation.params.line`，PdfBody 不读），也不提供 bbox 裁切或可嵌聊天卡片的 body。
- `sidebar.right.tab.document.office.pdf` 是 Office 插件 dispatch 的 keyed slot（转换后的 PDF 字节）；第三方注册会顶掉 occupant，不是通用入口。
- 想给 `.musicxml` 做整文件预览，可自己 `documentPreviews.register({extensions:['musicxml'], loading:'renderer'})` 并往 `sidebar.right.tab.document` 注册 body；但那只是文档标签页，聊天里的谱例仍走主路径。

## 5. 推荐与降级

**主路径（MVP）**：服务端裁图 → `<img>` + overlay。

- 后端：PyMuPDF 打开一次（1–6ms），按 bbox 裁 PNG（灰度 PNG-8；纯线稿可 1-bit）。
- 前端：`<figure>` + `<img srcset>`（1x/2x 两档 dpi）+ 透明遮罩层（归一化坐标）做高亮；点图进 zoom（CSS transform + pan，或再取 300dpi）。
- 不需要 wasm、pdf.js，也不改语料格式。

**降级**：① 无 bbox → 整页 fit-width，点击放大；② 裁图失败 → md 文本 + 「在 PDF 标签页打开」按钮（内置预览，跳 pdf_page）；③ 无 MusicXML 就不出这条路径。

**MusicXML 有货时**：首选 MuseScore 预渲染（`mscore -T 4 -r 200 -o out.png in.musicxml` 7KB；`-o out.svg` 14KB；`-o out.pdf` 9.8KB；0.8–1.2s/文件），按 musicxml 哈希缓存，客户端零依赖。verovio 只在「逐音 hover 高亮/重排」时考虑：2.26MB gz + LGPL 合规 + 自己写 Worker，但它的 SVG 每音有 id，确实好用。MuseScore SVG 无逐音 id（只有 `class="Note"`/`"FiguredBass"`），要精确高亮就叠我们自己的事件坐标。

## 6. 360px / 720px 布局
- **360（默认栏宽，卡内 344）**：图满宽、`max-height:240px`，超出内部滚动；标题 12px 单行省略；低音行是横向滚动的 28px chips（`C3 · 6/4`）；说明 11px 两行 + 展开。
- **720（拉宽）**：图宽上限 640 居中；下面事件行按归一化音符 x 映射到像素对齐，或左图右注 60/40；高亮矩形随缩放保持比例。
- **缩放**：1x/2x 两档 dpi 覆盖 360/720 与 Retina；不要用 CSS 放大位图当缩放（糊），要么换 dpi 重取，要么用矢量（MuseScore SVG）。
```text
360px
┌──────────────────────────┐
│ Ex. 10  practice in 4 3  │ 12px
│ ┌──────────────────────┐ │
│ │  [裁剪谱例 344×~180] │ │ img 2x
│ └──────────────────────┘ │
│ C3 6/4 · D3 6/5♯ · E3 — │ 28px chips 横滚
│ 出处 p.13 · 说明…        │ 11px
└──────────────────────────┘

720px
┌────────────────────────────────────────────┐
│ ┌───────────────────────┐  ┌─────────────┐ │
│ │  [谱例 640×~200]      │  │ 低音事件列表 │ │
│ └───────────────────────┘  │ ▸ C3 6/4    │ │
│                            └─────────────┘ │
└────────────────────────────────────────────┘
```

## 7. 风险

1. **bbox 数据不存在**：md 只有页号，A/B 都要先做一次性产物，否则 MVP 只能整页显示。
2. **跨页扫描 + rotation**：B30 一页两书页、book_page 可能为空；一律用 `(slug, pdf_page)` + 显示空间归一化坐标，不猜书页。
3. **扫描 dpi 差异大**（本批 238–600）：dpi 上限取原生值，否则白烧 CPU；1-bit 对浅灰线有风险，先灰度 PNG-8。
4. **MuseScore 依赖本机 `/Applications` 路径**：0.8s/文件、Qt 有噪声输出、并发要排队；产物必须落盘缓存。
5. **verovio 体积与许可**：2.26MB gz 对 360px 侧栏过重；LGPL-3.0 打包 wasm 需合规评估。
6. **OSMD 不画数字低音**，选它等于放弃关键需求；VexFlow 要自写 MusicXML 排版，工期不可控。
7. 语料 `.mxl` 在 TCC 受限目录 + OMR 未验证 → MusicXML 短期只能是「有则增强」。
