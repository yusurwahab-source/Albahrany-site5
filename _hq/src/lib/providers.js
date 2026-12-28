// Model providers behind one interface: complete({ model, system, messages, maxTokens }) returns
// { text, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens?, stopReason?, toolCalls?, content? }.
// cacheChars is the length of the fixed start of `system`, which a provider may cache; cacheTail asks it to keep the
// messages too, because the same ones are sent again at once. A message's content is text, or a list of blocks
// (text, image, document). With tools the provider's own tool calling is used: toolCalls holds the calls, and content
// must go back unchanged as the assistant's turn. Company data, memory and skills never live with a provider, so
// swapping one changes nothing else.

export const providers = {
  // Deterministic stand-in for tests and for development without a key. Never used in production.
  mock: {
    async complete({ messages }) {
      const last = messages[messages.length - 1];
      const text = typeof last.content === 'string' ? last.content : JSON.stringify(last.content);
      return { text: 'mock: ' + text.slice(0, 80), inputTokens: Math.ceil(text.length / 3), outputTokens: 20, cacheReadTokens: 0 };
    },
  },
  anthropic: {
    async complete({ model, system, messages, maxTokens, cacheChars = 0, cacheTail = false, tools = null, effort = null }, env) {
      if (!env.ANTHROPIC_API_KEY) throw new Error('provider_not_configured');
      const { default: Anthropic } = await import('@anthropic-ai/sdk');
      // AI_GATEWAY_URL, when set, routes the same request through Cloudflare AI Gateway.
      const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, baseURL: env.AI_GATEWAY_URL || undefined, maxRetries: 1 });
      // The fixed start of the instructions is cached; a prefix under the model's minimum is simply not cached.
      const parts = cacheChars > 0 && cacheChars < system.length
        ? [{ type: 'text', text: system.slice(0, cacheChars), cache_control: { type: 'ephemeral' } }, { type: 'text', text: system.slice(cacheChars) }]
        : system;
      const res = await client.messages.create({ model, max_tokens: maxTokens, system: parts, messages,
        ...(cacheTail ? { cache_control: { type: 'ephemeral' } } : {}), ...(tools ? { tools } : {}), ...(effort ? { output_config: { effort } } : {}) });
      if (res.stop_reason === 'refusal') throw new Error('provider_refused');
      const text = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
      const u = res.usage || {};
      return { text, inputTokens: u.input_tokens || 0, outputTokens: u.output_tokens || 0, cacheReadTokens: u.cache_read_input_tokens || 0, cacheWriteTokens: u.cache_creation_input_tokens || 0,
        stopReason: res.stop_reason, ...(tools ? { content: res.content, toolCalls: res.stop_reason === 'tool_use' ? res.content.filter((b) => b.type === 'tool_use').map((b) => ({ id: b.id, name: b.name, args: b.input })) : [] } : {}) };
    },
  },
};
