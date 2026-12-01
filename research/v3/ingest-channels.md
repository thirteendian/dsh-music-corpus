# 谱例入库通道：实测与排名（v3）

**一句话**：最省时的入口不是「截图→识别」，而是「拿到该谱的矢量/高清 PDF（partimenti.org、IMSLP、在线库）→ 300 dpi 渲染 → Audiveris」——实测 8.5 s/例、音高序列 96.7%；自己用 MuseScore 编排的谱走 MusicXML（1 s/例、100% 结构保真）；MIDI 只在有 TS/KS meta 时可用；手输是唯一零损失兜底。

测试机 macOS / Audiveris 5.11（`/tmp/omr-bass/app/Audiveris.app/Contents/MacOS/Audiveris`）/ MuseScore 4 CLI / mutool。脚本：`/tmp/ingest/shots.py`、`acc.py`、`ms/midiparse.py`。所有产物在 `/tmp/ingest/`。

## 1. 通道 A：截图 / 照片 / PDF 裁图 → 符号

### 1.1 实测（基准页 = durante_regole p.22 的 300 dpi 裁图，谱线间隔 il=19.3 px，94 音 / 40 小节 / 6 系统）

| 输入 | il(px) | rc | 耗时 | 音 | 小节 | 与基线序列一致 |
|---|---|---|---|---|---|---|
| 300 dpi 原裁图 | 19.3 | 0 | 11.8 s | 94 | 40 | 基准 |
| 屏截图 100%（0.32×） | 6.2 | 1 | 1.8 s | — | — | 硬拒 |
| 屏截图 150%（0.48×） | 9.3 | 1 | 1.8 s | — | — | 硬拒 |
| 屏截图 200%（0.64×） | 12.4 | 0 | 5.9 s | 96 | 34 | 83/96 |
| 100% 截图上采样 2× | 12.4 | 0 | 6.2 s | 108 | 41 | 78/108（72%） |
| 手机照片（旋转 1.2°+书沟阴影+模糊+JPEG） | 13.5 | 0 | 7.2 s | 116 | 41 | 86/116 |
| 200% 截图 + 两行图题文字 | 12.4 | 0 | 8.3 s | 96 | 34 | 与无图题版完全相同 |
| 双谱表页 200% 截图 | — | 0 | 4.3 s | 82 | 13 | 与 300 dpi 原结果完全相同 |
| 摹真石版 S3 200% | 6.4 | 1 | 1.8 s | — | — | 硬拒 |
| 摹真手稿 S4 200% | 7.7 | 1 | 1.8 s | — | — | 硬拒 |
| 摹真三谱表 S6 200% | 6.6 | 1 | 1.7 s | — | — | 硬拒 |

### 1.2 阈值与失败模式（原文来自 log）
- 失败判定只有一条：`With a too low interline value of N pixels ... This interline value is NOT RELIABLE!`（`ScaleBuilder.doRetrieveScale` → `Sheet ignored` → `Error in export`），产物只有 `.omr`、无 `.mxl`，耗时恒 1.7–2.1 s。
- 实测分界：**il=10.3 px 拒、il=12.0 px 过 → 需要 il ≥ 12 px**。96 dpi 屏截图需 **zoom ≥ 37.5 / il300**（il300 = 300 dpi 下的谱线间隔），Retina(2×) 要求减半；上采样能把 il 抬过闸门，但精度只到 72–77%，不继承也不修复基线那 −2 半音的读谱偏差。
- 图像内容不干扰：图题文字不影响结果；双谱表截图与 300 dpi 结果字节级一致（82 音/13 小节）。
- 摹真/手稿页（il300 仅 10–12 px）在屏幕分辨率下无解，**必须回到 PDF 300–600 dpi 渲染**。

### 1.3 最短链路（每步实测耗时）
1. 定位页：PDF 页 → 书页换算（语料 `kb_jump`，无耗时）
2. 渲染：`/opt/homebrew/bin/mutool draw -q -r 300 -o p.png -c gray book.pdf 22` → **0.08–0.13 s/页**
3. 裁切：mutool 本版**无 clip 选项**（`-w/-h` 是像素宽高、无 `-x/-y`）→ 用 pymupdf 一步：`page.get_pixmap(clip=FitzRect(...), dpi=300)`（渲染+裁切合并，未单独计时）
4. 识别：`Audiveris -batch -export -output out/ p.png` → **5.9–11.8 s/例**（含 JVM 启动 ~1.5 s；`-batch` 一次喂多图可摊销，两图 7.3 s）
5. 校订：必做，见 §6。

**「截图 → 可用低音」最短耗时：0.15 s（mutool）+ ~6 s（Audiveris）+ 校订 = 约 20–40 s/例**，前提是源图 il ≥ 12 px；屏截图 100% 这条路是 0%，不要设计它。

## 2. 通道 B：MusicXML / MXL / MSCZ（MuseScore 4 CLI）

```bash
MS="/Applications/MuseScore 4.app/Contents/MacOS/mscore"
"$MS" -o out.mscz in.musicxml      # 1.13 s（2 小节 16 音测试文件）
"$MS" -o out.mxl  in.mscz          # 0.81 s，zip: META-INF/container.xml + score.xml
"$MS" -o out.musicxml in.mscz      # 0.82 s
"$MS" -o out.pdf  in.mscz          # 0.84 s，A4
"$MS" -o out.png  in.mscz          # 1.11 s，实际输出 out-1.png（**页号后缀，脚本要 glob**）
"$MS" -o out.mid  in.mscz          # 0.83 s
"$MS" -o out.mscz in.mxl           # 0.78 s
"$MS" -o out.png  in.mscz -r 300   # 2550×3300@300dpi；-r 150/200 → 1275×1650/1700×2200；默认 360 dpi
```
- **保真**：16 音/2 小节/调号 fifths=1/F4 谱号全保留；`<figured-bass>`（6、5、4）**完整往返**——MuseScore 是「低音+数字」的可靠中转，比 v2 假设强。
- **`.mxl` vs `.musicxml`**：同一棵树，`.mxl` 是 zip 容器（9502 B XML → 1985 B mxl）。Audiveris 只吐 `.mxl`，MuseScore 两者都读；导入器必须能解 zip 并按 `container.xml` 找根文件，否则会 `ParseError: not well-formed, column 2`（本会话踩过）。
- **真实规模**：TUDO 的 Insanguine 1.63 MB MusicXML → mscz **2.58 s**（257 KB），往返 4517 音 / 286 小节**完全一致**。
- **批量**：单文件 0.8–2.6 s；但连续 fork 8 个 1.6 MB 文件 5 分钟只出 5 个（≈60 s/件，原因未验，疑似单实例串行/首启弹窗）→ 批量务必**逐个加超时**或一次喂多文件，**批量吞吐未验**。

## 3. 通道 C：MIDI → 低音

`mido`、`music21` 都没装；本会话自写 60 行纯 Python 解析器（`/tmp/ingest/ms/midiparse.py`）够用：读 header/format/division + 逐 track 事件，取 FF58 时间签名、FF59 调号、FF51 tempo、note-on/off。

实测（MuseScore 导出的 `rt.mid`）：format 1、1 track、PPQ 480、16 音、onset 每 240 tick（八分）、TS `04021808`（4/4）、KS `0100`（1 升）、pitch 43–57。三连音测试 divisions=6：onset 0/480/640/800/960/1680 → **三连音 160 tick 精确，无量化损失**。双谱表导出：**tracks=2（每谱表一 track），两个 track 都 channel 0** → 分谱靠 track 索引，不能靠 channel。

**何时拒绝**（可自动判定）：无 FF58（无小节/拍号）、无 FF59（无调号）、note-on 无对应 note-off、onset 不在网格上（量化损失 > 1/32）、多 voice 叠在同一 track。MIDI 天然丢失：音名拼写（F♯/G♭）、连音线、符杠、`figured-bass`、谱表归属。→ **MIDI 只适合「自己在键盘/DAW 上弹的整条低音」**，其余场景降级为手输。

## 4. 通道 D：在线库（格式 / 许可 / 登录 / 可批量）

| 源 | 格式 | 许可 | 登录 | 批量 |
|---|---|---|---|---|
| **TUDOdata · Insanguine 16 首** `doi:10.17877/TUDODATA-2025-MC0BT6A4` | **MusicXML 3.0** ×2（Exercises 1,633,889 B / Solutions 1,603,523 B）+ .sib + PDF | **CC BY 4.0** | 不需要 | **可以**，直链 `https://data.tu-dortmund.de/api/access/datafile/58557`（solutions=58552） |
| **partimenti.org**（Monuments of Partimenti） | **PDF，Adobe InDesign 排版（矢量，非扫描）**：durante/leo/furno/fenaroli(book1–6)/insanguine/sala/paisiello/basili/doll/lorenzini/mattei | 站点未标许可；源码仓库 `github.com/nulib/monuments` 无 LICENSE 字段 | 不需要 | 可以（34 个集合 PDF 可下载） |
| IMSLP · `Partimenti di Fedele Fenaroli` | PDF（原版扫描 + 现代版），**无 MusicXML** | 公有领域（作曲家逝世 >100 年） | 部分条目限流/需等 | 站规禁止批量抓取；手动单本 |
| MuseScore.com | PDF / MIDI / MusicXML | 逐曲（多为 CC BY-NC-SA） | 需账号；**MusicXML 下载基本需 PRO**，Official scores 不可下 | 不可批量 |
| CPDL | PDF / MIDI / MusicXML(.mxl) | 逐条：PD、CC BY-NC-ND、CC BY-NC-SA… | 不需要 | 无 API；合唱为主，与 partimento 无关 |
| GitHub | — | — | — | `q=partimenti` 仅 5 个仓库、`q=partimento` 3 个，**0 个含乐谱数据**（只有站点源码/图式编码/代码工具） |
| DCMLab 语料 | **kern + TSV 标注** | 逐库（GitHub 标 NOASSERTION） | 不需要 | 可以；**但不是 partimento**（贝多芬/莫扎特等） |

### 4.1 关键实测：partimenti.org 的 PDF 就是「理想截图源」
- `insanguine_easier.pdf` 第 4 页（No. 1）→ 300 dpi 渲染 → Audiveris：**rc=0、8.5 s、60 音 / 11 小节**；与该数据集真值（TUDO MusicXML 第 1 首，bass staff 58 音 / 11 小节）比：**LCS 96.7%、偏移 0**，前 16 音逐一相同。
- `leo_partimenti.pdf` 第 4 页（Gj 1749）→ 8.1 s、62 音 / 23 小节（目视 4 系统×7=28 小节，漏记部分双纵线；**小节数需校订**），F4→C4 谱号的系统切换识别正确。
- **数字低音仍然全丢**：`<figured-bass>` 计数 0（16 次历史运行也是 0）。这些 PDF 里的数字是**文字字体**而非演奏符号，只能靠 tesseract 抓词框另存，不进 MusicXML。
- **整本 PDF 直喂**：21 页 / 449 s，文字页触发 `No regularly spaced lines found` 被判 invalid，**整本没有导出任何 .mxl** → 必须只送谱页（或先按页切、按页识别）。
- 站点首页缩略图（`static/img/001DurDimInc.jpg`）只有 **200×40 px**，是 incipit 缩略图，**不能 OMR**。

## 5. 通道 E：手输（设计判据，不实现）

- 交互：单行「谱表条」+ 键盘字母 A–G 直接落当前八度、数字 1–3 换八度、`.`/`-`/`=` 改时值（默认八分 = partimento 最常见）、`←/→` 移动插入、`Backspace` 删除、`Tab` 跳小节。
- 耗时估算：**每音 1 键，0.8–1.5 s/音** → 16 音 **13–24 s**；纯鼠标点屏幕琴键 **2–3 s/音** → 32–48 s。加 30 s 自检 → **45–80 s/例**，满足 PLAN M3 的「16 音 ≤60 s」（键盘路径）。
- 判据：①一音一键（默认时值可推断，只有 4 处分句需改）；②连续同音高必须能连敲同一键（不重置光标）；③保存即写 `bass_event` 行（`seq/pitch/onset/dur/bar/beat`），不等着色；④与 OMR 共用同一张校订表，否则两条通道会长出两套 UI。

## 6. 推荐默认工作流（针对「自己截图 + MuseScore 编排」）

1. **先查在线库**（这条优先，因为多数 partimento 已经有矢量 PDF）：partimenti.org 集合 → 该首 PDF 页；TUDO 数据集（Insanguine 16 首，直接拿 MusicXML）；IMSLP 原版扫描作参考。
2. **有矢量/高清 PDF** → mutool 300–600 dpi 渲染单页 → Audiveris `-batch` → `.mxl` → MuseScore 校订 → 存为 `.mscz` 并导出 `.musicxml` 入库。**8–12 s 机器 + 5 min 内校订。**
3. **谱只在自己手上**（纸质/手机） → 手机拍整页务必 ≥300 dpi 等效（整页 4000 px 长边以上）或直接扫描；il 不够就换来源，不要靠放大。
4. **自己 MuseScore 编排的谱** → 直接导入 `.musicxml`/`.mscz`（1 s/例，结构 100%），数字低音会一起进来（`<figured-bass>` 可往返）。
5. **只有 MIDI**（键盘弹的） → 自写 Parser；无 TS/KS 直接拒，转手输。
6. **兜底手输**：键盘路径 45–80 s/例。
7. **校订是必经步骤**：比对小节数 + 谱号切换 + 抽 4 小节音高；OMR 结果对照 PLAN 的「≥60% 音高正确、≤5 min/例」验收——§4.1 的矢量 PDF 路线已远超这个门槛，摹真页 OMR 仍达不到。

### 汇总对照表

| 通道 | 输入 | 工具 | 秒/例 | 成功率 | 许可 | 阻塞点 |
|---|---|---|---|---|---|---|
| A1 在线库矢量 PDF | PDF 页 | mutool + Audiveris | **8.5–12 s**（+校订） | **96.7%**（1 例实测） | 随源库（TUDO=CC BY 4.0；partimenti.org 未标） | 数字全丢；必须按页送、只送谱页 |
| A2 手机照片 | JPG | Audiveris（可加去透视） | 7 s（+校订） | 需校订（86/116 一致） | 自摄 | 透视/阴影；il <12 px 直接拒 |
| A3 屏截图 100–150% | PNG | 同 A2 | 1.8 s | **0%** | — | il≈6–9 px，Audiveris 硬拒 |
| A4 屏截图 200%（或上采样） | PNG | 同 A2 | 6–8 s | 72–86% | — | 上采样只骗闸门、不救精度 |
| B1 MusicXML / MXL / MSCZ | .musicxml/.mxl/.mscz | `mscore -o` | **0.8–2.6 s** | 结构 100%（含数字） | 随源 | `.mxl` 是 zip，要解容器；批量单实例变慢（未验） |
| C1 MIDI | .mid | 自写 60 行解析器 | 0.1 s | 有 TS/KS 才可用 | 随源 | 无小节/无调号/量化损失 → 拒 |
| D 在线库直取 | MusicXML | curl/API | 见 §4 | 100%（TUDO） | CC BY 4.0 / PD / 逐条 | 只有 Insanguine 16 首是机器可读；其余全是 PDF |
| E 手输 | 键盘/鼠标 | 自建 UI | **45–80 s** | 100% | — | 人力；注意力 |

**排名（按「每例总耗时」）**：B1（自己编排）≈ D 直取 < A1（矢量 PDF + OMR）< C1（干净 MIDI）< A2/A4（拍照/200% 截图）< E 手输 < A3（100% 屏截图，不可用）。
