# corpus/ — 合成回归例与真实锚点

本目录是契约测试的**输入语料**：`examples/` 下是 7 个完全合成的 MusicXML 回归例，`locators.json` 是 3 条从本地知识库只读抄录的真实锚点。两者互相独立——真实锚点**不**附着到任何合成例上。

写入边界：`examples/*/events.jsonl` 是构建产物，只能由 CLI 生成，禁止手写或提交后手改；`source.json` / `score.musicxml` 是构建的只读输入。

## 目录结构

```
corpus/
├── README.md
├── locators.json          # 3 条真实 KB 锚点（cite-check 的输入）
├── pending/               # 只登记不做 OMR；本轮无真实待办，仅 .gitkeep
└── examples/
    ├── nc01_rule_octave_c/{source.json,score.musicxml,README.md}
    ├── nc02_rule_octave_a/…
    ├── nc03_suspension_4_3/…
    ├── nc04_fifth_six_asc/…
    ├── nc05_passing_merge/…
    ├── nc06_imitation/…
    └── nc07_clef_change/…
```

每个例子包只允许 `source.json`、`score.musicxml`、`README.md` 三个人写文件；`events.jsonl` 由 `node src/cli/corpus.mjs build` 生成。

## 7 个合成回归例

| # | example_id | 调 | 低音骨架 | 主要覆盖 | 关联测试 |
|---|---|---|---|---|---|
| 1 | `nc01_rule_octave_c` | C major | `C3 D3 E3 F3 G3 A3 B3 \| C4` | 无数字低音、自然音级 1–7–1、八度规则基线 | T1、T2b |
| 2 | `nc02_rule_octave_a` | A minor | `A2 B2 C3 D3 E3 F3 G#3 \| A3` | 小调八度规则、G# 变音、跨半音 `interval_prev` | T1、T2b |
| 3 | `nc03_suspension_4_3` | G major | `C3 \| G2(4→3) \| C3` + 覆盖尾 | 4-3 延留、同音准备、`figures_within`、compound、extended、placeholder | T1b |
| 4 | `nc04_fifth_six_asc` | F major | `F2 G2 A2 Bb2 \| A2 G2 F2` | 5-6 上行、compound 数字、Bb 变音 | 检索/转调回归 |
| 5 | `nc05_passing_merge` | C major | `C3 \| D3↗B2↗E3 \| F3` | 短经过音并入前一低音事件，事件数不变 | build 合并回归 |
| 6 | `nc06_imitation` | D minor | P1 `D2 F2 A2 D3`，P2 五度模仿 `A3 C4 E4 A4` | 双声部、五度模仿、`texture=two_voice` | P2 声部回归 |
| 7 | `nc07_clef_change` | C major | `C3`（F4 谱号）→ `G3`（C4 谱号） | 中途换谱号不移调、内声部低于低音 | P2 谱号回归 |

### 全部 synthetic 的硬约束

- `source.json`：`kind="synthetic"`、`status="synthetic"`、`composer=null`、`work=null`、`slug/page_no/pdf_page/anchor_label=null`。
- 不得出现任何真实书页引用；`events.jsonl` 的 `meta` 也不带 cite。
- 文件名与 `source.json.example_id` 必须与目录名一致（`^[a-z0-9][a-z0-9_]{2,40}$`）。
- 全部 4/4、`divisions=4`、MusicXML `score-partwise version="4.0"`；`time` 与 XML `<time>` 一致。

逐例的布局、期望值与实现注意写在各自目录的 `README.md` 中。

## 3 条真实锚点（`locators.json`）

`locators.json` 只登记**真实**书页锚点，供 `cite-check` 与检索引用使用。锚点行原文来自本地知识库（只读查询 `~/KnowledgeButler/baroque/index.sqlite`），`anchor_sha256` 是**整行原文去首尾空白后的 UTF-8 sha256**（包含开头的 `> `，不含换行）。去重和“锚点未变”校验都按这个哈希。

| locator_id | slug | 书页 | PDF 页 | anchor_label |
|---|---|---|---|---|
| `loc_pa_p5_i1` | `partimento_art` | 5 | 10 | `p5-i1` |
| `loc_bach_p27_ex2` | `bach_precepts_1994` | 27 | 27 | `Ex. 2` |
| `loc_fen_p2_no1` | `fenaroli_realizations` | 2 | 2 | `No. 1` |

锚点原文与哈希（逐字节核对用）：

```text
partimento_art p.5（PDF p.10）  p5-i1
> 🎼 **谱例 p5-i1**｜（无标题）｜**书 p.5 / PDF p.10**｜谱面未转写（1 行谱，1 谱表）
sha256 4e99983f39f9ae3712ba6a5faefbbab2e82e3fce284939479211f7c617240791

bach_precepts_1994 p.27（PDF p.27）  Ex. 2
> 🎼 **谱例 Ex. 2**｜[4 3]｜**书 p.27 / PDF p.27**｜谱面未转写（谱面未做结构化转录）
sha256 2ff841e45240e8e055cfedf69f22d44268ed6c27e3d69533828e2ca94ec74df9

fenaroli_realizations p.2（PDF p.2）  No. 1
> 🎼 **谱例 No. 1**｜Gj 1476｜**书 p.2 / PDF p.2**｜谱面未转写（谱面未做结构化转录）
sha256 639a92e60a453641d05a29a189cb32a56accf365ee9baabd369c9911836e831f
```

复核命令（只读）：

```bash
node src/cli/corpus.mjs cite-check --locators corpus/locators.json \
  --kb "$HOME/KnowledgeButler/baroque/index.sqlite"
```

以及逐行哈希复核（Python 标准库，只读）：

```bash
python3 - <<'PY'
import sqlite3, hashlib
db = sqlite3.connect('/Users/yuxuan/KnowledgeButler/baroque/index.sqlite')
for slug, page, label in [('partimento_art',5,'p5-i1'),
                          ('bach_precepts_1994',27,'Ex. 2'),
                          ('fenaroli_realizations',2,'No. 1')]:
    for (text,) in db.execute('''SELECT c.text FROM chunk c JOIN doc d ON d.doc_id=c.doc_id
                                 WHERE d.slug=? AND c.page=?''', (slug, page)):
        for line in text.splitlines():
            if line.strip().startswith('> 🎼') and f'谱例 {label}**' in line:
                s = line.strip()
                print(slug, label, hashlib.sha256(s.encode()).hexdigest())
PY
```

**引用不变量**：这 3 条 locator 只属于真实资料；7 个 synthetic 例子不携带、也不得解析出任何 `[[slug#pN]]`。`cite-check` 只校验形状与 KB 中的 slug 是否存在，`anchor_sha256` 的逐字节一致性由上面的命令人工复核。

## 构建与验收

```bash
node src/cli/corpus.mjs build                 # 生成 events.jsonl 与 data/corpus.sqlite
node src/cli/corpus.mjs cite-check --locators corpus/locators.json \
  --kb "$HOME/KnowledgeButler/baroque/index.sqlite"
node --test test/unit test/e2e                # owner G 的契约测试
```

构建不变量：同输入重复 build，`events.jsonl` 字节一致；build 不改写 `source.json` / `score.musicxml`；`meta` 无时间戳。具体期望见 `docs/CONTRACT_V0.md` §2.1–§2.3 与各例子 README。

## 覆盖限制（必须保留的说明）

1. **P2 语义字段**：`nc06`（模仿）与 `nc07`（换谱号/内声部低于低音）在音乐语义上存在，但 `events.jsonl` 的冻结字段形状没有独立的 `imitation_id` / `bass_conflict` 字段；当前只对可由现有字段表达的 `texture`、声部、音程、`clef` 做回归，不对不存在的字段做断言。
2. **nc03 的 5 小节**：计划矩阵给出 3 个低音事件，但 T1b 要求单个 fixture 的 `bass_event.figure_kind` 覆盖 5 种取值；3 个事件每个只有一个主值，数学上无法覆盖。保留核心 3 小节并追加 2 小节覆盖尾（见该目录 README），这是与矩阵的已知偏差。
3. **nc05 合并后的 `dur_q`**：只声明“B2 是被并入前一事件的短经过音”，不预设实现是延长 `dur_q` 还是保留原值；测试应在解析器实现稳定后固定其中一种，避免歧义。
4. **pending 无真实条目**：本轮不做 OMR，`pending/` 仅保留 `.gitkeep`；T6c 用临时目录测试 registry，不影响本目录。
