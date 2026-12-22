/**
 * import/llm.ts - the model that writes imported notes: Claude Haiku 5.5 through OpenRouter.
 * The key comes from the account's Secrets Store (OPENROUTER_API_KEY in wrangler.jsonc).
 * Haiku wrote better notes than Qwen in the Slow Reader replay, and costs about a fifth as
 * much; in the Qwen cost run, Qwen misfiled notes under new topics and broke JSON 1 time in 8.
 * See docs/IMPORT.md.
 */

export const IMPORT_MODEL = 'anthropic/claude-haiku-5.5';

/** A Secrets Store binding: the value is read asynchronously. */
export interface SecretBinding { get(): Promise<string> }

export async function importModelCall(key: string, system: string, user: string, opts: { maxTokens?: number; model?: string; title?: string } = {}): Promise<{ text: string; inputTokens: number; outputTokens: number }> {
  const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', 'x-title': opts.title ?? 'Pyramid import' },
    body: JSON.stringify({
      model: opts.model ?? IMPORT_MODEL,
      max_tokens: opts.maxTokens ?? 2500,
      temperature: 0.2,
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      // Only providers that don't train on prompts.
      provider: { data_collection: 'deny' },
    }),
  });
  if (!res.ok) throw new Error(`OpenRouter ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const body = (await res.json()) as { choices?: Array<{ message?: { content?: string } }>; usage?: { prompt_tokens?: number; completion_tokens?: number } };
  const text = body.choices?.[0]?.message?.content;
  if (typeof text !== 'string') throw new Error('OpenRouter: no answer in the response');
  return { text, inputTokens: body.usage?.prompt_tokens ?? 0, outputTokens: body.usage?.completion_tokens ?? 0 };
}
