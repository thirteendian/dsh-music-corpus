/**
 * System prompt section for Partimento Lens (contract v0.2 §8).
 *
 * The section text is a plain string on purpose: DSH requires
 * `ctx.systemPrompt.section().text` to be synchronously available, and a
 * Promise (or an async provider) is not acceptable (T5c).
 */

export const PARTIMENTO_SECTION_NAME = 'partimento-lens';

/** Sort order for the section; a plain finite number is required by DSH. */
export const PARTIMENTO_SECTION_ORDER = 640;

export const PARTIMENTO_PROMPT_TEXT = [
  'Partimento Lens（本地语料，只读）：',
  '- 与低音型/上方音程/数字低音相关的问题，用 partimento_search_pattern / partimento_counterpoint / partimento_get_example 取事实，',
  '  不要凭记忆给音程数值。',
  '- 工具返回的每处音关系都带 id（bass_event_id / slice.id / example_id）与出处字段；引用一律照抄返回的 cite 文本。',
  '- 返回 synthetic=true 的例子没有书页出处，禁止写成 [[slug#pN]]；引用不存在的出处等于编造。',
  '- 本轮没有范式（pattern）判定：命中只表示低音序列相近，不要声称"这是 prinner/cadence/regola"。',
  '- 位置无样本时工具会报 insufficient；如实转述，不要用"通常/一般"补全。',
  '- 语料规模很小（≤7 例），任何"历史上常见/倾向于"的结论都超出数据支持范围。',
].join('\n');

/**
 * Build the PromptSection object registered through `ctx.systemPrompt.section`.
 * @returns {{name: string, order: number, text: string}}
 */
export function createPromptSection() {
  return {
    name: PARTIMENTO_SECTION_NAME,
    order: PARTIMENTO_SECTION_ORDER,
    text: PARTIMENTO_PROMPT_TEXT,
  };
}
