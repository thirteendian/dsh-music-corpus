# OMR 工具链实证（Audiveris 5.11.0 / macOS arm64）

- 实测日期：2026-11-30；机器 macOS 26.5.2 arm64；源码树 `audiveris-master/`（5.11.0，commit 9e1e55c）。
- 目标：确认 PDF/图片 → MusicXML 是否可跑、怎么跑、多久跑完，作为插件导入管线的依据。

## 结论（能跑 / 有条件）

1. **能跑**：官方预编译 `Audiveris-5.11.0-macosx-arm64.dmg`（84,929,243 B）内含 `runtime/Contents/Home`，是 Zulu OpenJDK **25.0.3**；解包即用。**无需本机 JDK 25，也无需 gradle 构建**（`gradle.properties` 的 `theMinJavaVersion = 25` 只约束源码构建）。
2. **性能可接受**：`-batch -export` 单页 2549×3299 PNG **13s**、2 页 PDF **21s**；exit 0，产出 MusicXML 4.0.3 `.mxl`（zip）+ `.omr` + `.log`。
3. **数字低音是硬缺口**：Audiveris 5.x 没有 figured-bass 模型（全源码无 `<figured-bass>` 生成代码，grep `figured` 只命中无关词）。低音数字若被 OCR 也只能落成 `<words>`/`<lyric>` 文本；本次合成 6/4 5/3 谱例 OMR 后 `figured-bass=0`、`words=0`（7 notes 识别成功）。**必须在 OMR 后自行补数字低音**。
4. **OCR 环境有陷阱**：本机默认 `TESSDATA_PREFIX=/opt/homebrew/Cellar/tesseract-lang/4.1.0/share/tessdata`（160 语言但**缺 eng**）；不设时 Audiveris 用自建空 tessdata；Homebrew 自带 eng 是 4.1MB LSTM-only，Audiveris 以 legacy 模式加载报错。改用标准 tessdata `eng.traineddata`（23,466,654 B）+ osd 后 OCR 正常（歌词 96 条）。

## 证据（命令 + 输出摘要）

### 版本 / 入口 / CLI（源码）
- 版本：`buildSrc/src/main/groovy/audiveris-commons.gradle:21` → `project.version = '5.11.0'`。
- 入口：`app/src/main/java/org/audiveris/omr/Main.java`；参数在 `app/src/main/java/org/audiveris/omr/CLI.java`（args4j）。无 `Run` CLI 入口。
- 关键选项（`-help` 原文）：`-batch` 无 GUI；`-export` 导出 MusicXML；`-output <dir>` 输出基准目录；`-sheets int[]` 选页（`1 4-5`）；`-force` 强制重跑；`-step <step>` 停在某步；`-transcribe` 走完整转写；`-save` 每步存 `.omr`；`-print` 出 PDF；`-playlist` 多乐章；`-constant k=v`。
- 处理顺序（CLI.java:900-960）：`-step` → `-transcribe` → `-export`（export 内部先 transcribe）。
- 退出码（Main.java:263-296）：成功 0；CLI 解析错 `exit(1)`；batch 任务异常 status=1；executor 超时 +2。仅 failure/timeout 才 `System.exit`。
- 超时：`sheetStepTimeOut` 默认 120s/步（Main.java Constants）；batch 并行默认 false。

### 下载 / 挂载 / 运行
- 直连 `https://github.com/Audiveris/audiveris/releases/download/5.11.0/Audiveris-5.11.0-macosx-arm64.dmg`：20s 收到 0 B（curl 28），不可用。
- 镜像 `https://gh-proxy.com/<原 URL>`：~3.2MB/s 起步，但单连接在**恰好 10,485,760 B** 截断；`curl -L -C -` 续传后 ~440–580KB/s，累计 ~3.5 分钟，最终 **84,929,243 B** 完整（<300MB 限额）。
- 挂载：DMG 带 SLA，非交互 `hdiutil: attach canceled`；`printf 'Y\n' | hdiutil attach -nobrowse -readonly -mountpoint /tmp/audiveris-test/mnt Audiveris.dmg` 成功。
- 包内：`Audiveris.app/Contents/MacOS/Audiveris`（jpackage launcher）、`Contents/app/*.jar`（含 `audiveris.jar` 5.5MB、`tesseract-5.5.2-1.5.13-macosx-arm64.jar`、`leptonica-...jar`）、`Contents/runtime/Contents/Home`（Java 25.0.3）。解包后 **162MB**。
- `HOME=... <app> -version` → exit 0：Version 5.11.0 / Commit 9e1e55cd2746037d059345881c53e6a6754bffbd / aarch64 / Java 25.0.3 / Tesseract OCR 5.5.2。

### 实测 1：单页 PNG（Dichterliebe01-1.png，2549×3299）
- 命令：`HOME=/tmp/audiveris-test/home <app> -batch -export -output /tmp/audiveris-test/out <png>`
- 结果：exit 0，**13s**；`.mxl` 6.1K、`.omr` 219K、`.log` 6.9K。
- 日志：`PartwiseBuilder 2707 | Exporting sheet(s): [#1]`、`ScoreExporter 164 | Score Dichterliebe01-1 exported to .../Dichterliebe01-1.mxl`。
- XML：`<score-partwise version="4.0.3">`、DTD MusicXML 4.0.3、`<software>Audiveris 5.11.0</software>`；2 parts × 12 measures、208 notes、6 个 `<print>` + 6 个 `<system-layout>`、252 个 `default-y=`、8 个 `relative-x=`。

### 实测 2：2 页 PDF（data/examples/Dichterliebe01.pdf）
- 命令：同上，输入改 PDF、输出 `/tmp/audiveris-test/outpdf`。
- 结果：exit 0，**21s**；`.mxl` 11K（2 页合成一个 score）、`.omr` 479K、`.log` 14K；日志 `Exporting sheet(s): [#1#2]`。约 13s 首屏 + 8s/页。

### 实测 3：歌词/文本样本（data/examples/SchbAvMaSample.pdf）
- 1 页，14s，exit 0；2 parts、14 measures、325 notes、**96 个 `<lyric>`**、5 个 `<system-distance>`、6 个 `<left-margin>`；页眉 “Ave Maria” 落成 `<credit><credit-words default-x default-y>`。

### 实测 4：失败模式
- 不存在的文件：exit **1**，1s，`RuntimeException: Could not find file`、`WARN Main 307 | Exit forced. Failure`。
- 纯白图片：exit **1**，2s，`StepException: No regularly spaced lines found`、`Exception: Error in export`；只产出 1.1K `.omr`，无 `.mxl`。

### 数字低音实测（合成谱例）
- 用 MusicXML 写 C3 6/4、D3 5/3、E3 7、F3 6/5 等低音进行，MuseScore 4 渲染 PNG，Audiveris OMR → 4 measures、7 notes、`figured-bass=0`、`words=0`、`lyric=1`；TEXTS 步未产出任何 `<words>`（日志只有 OCR 初始化与 “Estimating resolution as 766”）。结论：低音数字既不是 `<figured-bass>`，也没被当文本保留。

### OCR 环境
- 默认 shell `TESSDATA_PREFIX` 指向 tesseract-lang 4.1.0（160 语言，**无 eng**）→ `Language 'eng' is not supported`。
- 不设 `TESSDATA_PREFIX` → 新 HOME 下创建空 `Application Support/AudiverisLtd/audiveris/tessdata`，`*** No installed OCR languages ***`。
- `TESSDATA_PREFIX=/opt/homebrew/share/tessdata` → eng 在列，但 `Could not initialize TessBaseAPI languages: eng in legacy mode`（homebrew 的 eng 是 LSTM-only 包）。
- 放入标准 `tessdata` 的 `eng.traineddata` + `osd.traineddata` → `Installed OCR languages: eng,osd`，96 条歌词，无 legacy 报错。

## 集成契约（插件导入管线）

- 可执行：`<app>/Contents/MacOS/Audiveris`（jpackage；**不要**用系统 `java` 或 Homebrew Java 21）。
- 调用模板：`env -u TESSDATA_PREFIX TESSDATA_PREFIX=<dir-with-eng+osd> HOME=<sandbox-home> <app> -batch -export -output <outdir> <input>`
- 输入：`.pdf` / `.png` / `.jpg` 等；多页 PDF 每页一个 sheet，自动合并成一个 score（`Exporting sheet(s): [#1#2]`）。
- 输出：`<outdir>/<输入basename>.mxl`（zip；内含 `<basename>.xml` + `META-INF/container.xml`）、`.omr`、`.log`。`-output` 时直接平铺在 outdir，不建 `<radix>/` 子目录；缺省 base 是 macOS `~/Library/Audiveris/data`（`WellKnowns.java:437-452`），`useCompression=true`。
- 多输入同目录会按 basename 冲突 → **一个输入一个 outdir**，或每次只传一个文件。
- 退出码：0 成功；1 失败（任务异常/参数错）；3 = 失败+超时（位 2 表示超时）。插件以 `exit != 0` 判失败，并额外校验 `.mxl` 存在且可解压。
- 超时：默认 120s/步/sheet；外部建议 300–600s/文件 watchdog，超时 kill。`-sheets 1 4-5` 可分批。
- 无 GUI：`-batch` 即够，本次运行无任何窗口/交互；未在无显示服务器环境验证。
- MusicXML 4.0.3，保留布局：`<print>`（页/系统 break）、`<system-layout>`（left/right margin、system-distance、top-system-distance）、音符/歌词 `default-x`/`default-y`；可据此把 OMR 结果坐标回投原图。
- 文本：歌词 `<lyric number placement="below" default-y>`；标题 `<credit><credit-words default-x default-y>`；其它 OCR 文本 `<words>`（direction）。**无 `<figured-bass>`、无 `<harmony>`**。
- 运行时目录：`$HOME/Library/AudiverisLtd/audiveris/log`、`$HOME/Library/Application Support/AudiverisLtd/audiveris/tessdata`；插件必须把 HOME 指向沙箱，否则污染用户目录（本次用 `/tmp/audiveris-test/home`）。
- 内存：`Contents/app/Audiveris.cfg` 固定 `-Xms512m -Xmx8G`；并发多进程时注意总内存。

## 风险

- **许可/分发**：AGPL-3.0；dmg 85MB、解包 162MB。GitHub 直连不可用、代理会 10MB 截断 → 插件内自动下载不可靠；建议用户自行安装/一次性引导，或内置但需处理 AGPL 源码提供义务。
- **识别质量**：印刷谱单页 208 notes 可出，但日志有 `No chord linked to OctaveShiftInter`、`No reliable beam height found, guessed`；手稿/低分辨率/复杂版式会显著退化，必须人工校对。
- **静默降级**：OCR 语言缺失只是 WARN，exit 仍 0（文本全丢也不报错）→ 插件必须检查 log 中 `Language 'eng' is not supported` / 输出 `words=0`。
- **多页合并**：整个 PDF 合成一个 score，无 opus 分乐章；需要分乐章时用 `-playlist` 或分文件。
- **空白/非谱图**：exit 1 且只留 `.omr`（无 `.mxl`），可据此判失败，但错误信息在 stderr 文本里需解析。
- **数字低音缺口**：数字低音、和弦符号（harmony）、指法都不会出现在输出里；这是产品层面必须补的环节，不是参数问题。
- **平台**：仅验证 macOS arm64；Intel 有 x86_64.dmg，未验证；Windows/Linux 包存在但未验证。

## 建议

1. 主路径：插件「导入图片/PDF」→ 检查 Audiveris 可用（预编译包路径可配置）→ 子进程调用（HOME 沙箱、自带 eng+osd tessdata）→ 读 `.mxl`。
2. 先做健康检查：3 页试跑，验收 = exit 0 + `.mxl` 存在 + `<score-partwise version="4.0.3">` + note/measure 计数 >0 + log 无致命 WARN。
3. 数字低音补全（OMR 之后）：优先取 PDF 文本层（`mutool draw -F txt` / PDFBox）拿到低音数字与坐标，直接写 `<figured-bass>`；无文本层则裁低音谱表下方条带做数字 OCR（tesseract `snum`/`eng`），UI 人工校正；最后兜底手动标注。
4. 时间预算：单页 ~13s、2 页 21s、30 页约 7 分钟；异步队列 + 解析 `StepMonitoring ... STEPNAME` 日志给进度。
5. 降级（Audiveris 不可用/失败）：只接受 MusicXML/MXL 导入；图片仅作参考底图；引导用户在 MuseScore 4 打开并「另存为 MusicXML」（MuseScore 4 本身不能 OMR）；保留原图与重跑按钮。
6. 缓存：同一输入按 sha256 缓存 `.mxl`（OMR 确定性流程；换版本时用 `-force` 重跑）。
