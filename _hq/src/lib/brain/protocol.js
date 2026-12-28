// How the model asks for tools and answers. Both forms give the loop the same thing: read(out) → { calls: [{ tool, args, id? }], answer }.
// jsonProtocol works with every provider. nativeProtocol uses the provider's own tool calling (setting feature.native_tools,
// off by default; switching it off again changes nothing else). Permissions and arguments are checked on our side either way.
// Turns are only ever added at the end: a provider may refuse a history that was edited.

const describe = (ctx, t) => (typeof t.description === 'function' ? t.description(ctx) : t.description);

function parse(text) {
  const s = String(text || '');
  for (const t of [s, s.slice(s.indexOf('{'), s.lastIndexOf('}') + 1)]) {
    try { const v = JSON.parse(t); if (v && typeof v === 'object' && (typeof v.tool === 'string' || typeof v.reply === 'string')) return v; } catch { /* try the next form */ }
  }
  return null;
}
const answerOf = (v) => (v && typeof v.reply === 'string' ? { reply: v.reply, basis: v.basis, sources: Array.isArray(v.sources) ? v.sources : [], files: Array.isArray(v.files) ? v.files : [] } : null);
const push = (messages, role, content) => { const l = messages[messages.length - 1]; if (l && l.role === role && typeof l.content === 'string') l.content += '\n\n' + content; else messages.push({ role, content }); };
const start = (history, text) => { const m = history.map((x) => ({ ...x })); push(m, 'user', text); return m; };

export function jsonProtocol(ctx, tools) {
  return {
    form: `Reply with exactly one JSON object and nothing else, one of:
{"tool": "<name>", "args": {...}}
{"reply": "<text>", "basis": "company"|"general"|"action"|"chat"|"unknown", "sources": ["<id>"], "files": ["<document id>"]}`,
    tools: `\nTools:\n${Object.entries(tools).map(([n, t]) => `- ${n} ${t.args || '{}'}: ${describe(ctx, t)}`).join('\n')}`,
    invalid: 'the answer was not one JSON object of the agreed form',
    request: {}, start,
    read(out) { const v = parse(out.text); return v?.tool ? { calls: [{ tool: v.tool, args: v.args }], answer: null } : { calls: [], answer: answerOf(v) }; },
    said(messages, out) { push(messages, 'assistant', String(out.text || '(empty)')); },
    results(messages, list, note) { push(messages, 'user', list.map((r) => `TOOL_RESULT ${r.call.tool}\n${r.text}`).join('\n\n') + note); },
    correct(messages, out, text) { push(messages, 'user', text); },
  };
}

const ANSWER = { name: 'answer', description: 'Give the final reply to the user. Call it alone, once everything needed has been read or done.',
  input_schema: { type: 'object', additionalProperties: false, required: ['reply', 'basis', 'sources', 'files'], properties: { reply: { type: 'string' }, basis: { type: 'string', enum: ['company', 'general', 'action', 'chat', 'unknown'] },
    sources: { type: 'array', items: { type: 'string' }, description: 'ids the statement came from' }, files: { type: 'array', items: { type: 'string' }, description: 'document ids to hand over' } } } };

export function nativeProtocol(ctx, tools) {
  return {
    form: 'Use the tools to look things up and to do work. Finish by calling the tool "answer" with reply, basis, sources (the ids it came from) and files (document ids to hand over).',
    tools: '', invalid: 'the final reply must be given with the tool "answer"', start,
    request: { tools: [...Object.entries(tools).map(([name, t]) => ({ name, description: describe(ctx, t), input_schema: schemaOf(t.args || '{}') })), ANSWER] },
    read(out) {
      const calls = (out.toolCalls || []).map((c) => ({ tool: c.name, args: c.args, id: c.id })), work = calls.filter((c) => c.tool !== 'answer');
      if (work.length) return { calls: work, answer: null };
      return { calls: [], answer: answerOf(calls[0]?.args || parse(out.text)) };
    },
    said(messages, out) { messages.push({ role: 'assistant', content: out.content?.length ? out.content : [{ type: 'text', text: '(empty)' }] }); },
    results(messages, list, note) {
      const asked = messages[messages.length - 1].content.filter((b) => b.type === 'tool_use');
      // every call gets its result, an answer given too early included
      messages.push({ role: 'user', content: [...asked.map((b) => { const r = list.find((x) => x.call.id === b.id); return { type: 'tool_result', tool_use_id: b.id, content: r ? r.text : 'Not shown: read the other results, then answer again.', ...(r?.ok ? {} : { is_error: true }) }; }), ...(note ? [{ type: 'text', text: note.trim() }] : [])] });
    },
    correct(messages, out, text) {
      const asked = (messages[messages.length - 1].content || []).filter((b) => b.type === 'tool_use');
      messages.push({ role: 'user', content: asked.length ? asked.map((b) => ({ type: 'tool_result', tool_use_id: b.id, content: text, is_error: true })) : [{ type: 'text', text }] });
    },
  };
}

/** The short notation of a tool's arguments ('{"query": string, "kind"?: "a"|"b"}') as JSON Schema. */
export function schemaOf(notation) {
  const s = String(notation);
  let i = 0;
  const space = () => { while (/\s/.test(s[i] || '')) i++; };
  const string = () => { const end = s.indexOf('"', i + 1), v = s.slice(i + 1, end); i = end + 1; return v; };
  function one() {
    space();
    if (s[i] === '{') return object();
    if (s[i] === '[') { i++; const items = type(); space(); i++; return { type: 'array', items }; }
    if (s[i] === '"') return { type: 'string', enum: [string()] };
    const word = s.slice(i).match(/^[^,|}\]]+/)?.[0] || ''; i += word.length || 1;
    const w = word.trim();
    if (w === 'number' || w === 'boolean' || w === 'string') return { type: w };
    if (w === 'any') return {};
    return { type: 'string', description: w === 'ISO' ? 'ISO 8601 with an offset' : w };
  }
  function type() {
    const list = [one()];
    for (space(); s[i] === '|'; space()) { i++; list.push(one()); }
    return list.length === 1 ? list[0] : list.every((t) => t.enum) ? { type: 'string', enum: list.flatMap((t) => t.enum) } : { anyOf: list };
  }
  function object() {
    const properties = {}, required = [];
    i++;
    for (space(); i < s.length && s[i] !== '}'; space()) {
      const name = string(); space();
      if (s[i] === '?') i++; else required.push(name);
      space(); i++;                                    // the colon
      properties[name] = type(); space();
      if (s[i] === ',') i++;
    }
    i++;
    return { type: 'object', properties, required, additionalProperties: false };
  }
  return object();
}
