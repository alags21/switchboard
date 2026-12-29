// Pure request rewrites between Claude's API and a local Anthropic-compatible server (docs/ROUTER.md).

export interface ContentBlock {
  type: string;
  [key: string]: unknown;
}

export interface Message {
  role: string;
  content: string | ContentBlock[];
}

export interface AnthropicRequest {
  model?: string;
  max_tokens?: number;
  system?: unknown;
  tools?: Record<string, unknown>[];
  messages?: Message[];
  thinking?: unknown;
  [key: string]: unknown;
}

const NO_TEXT: ContentBlock = { type: 'text', text: '(no text)' };
const TRIM_TOOL_RESULT = "[output removed by the router to fit the local model's context]";
const TRIM_TEXT_MARK = '\n[... trimmed by the router ...]';

function clone<T>(v: T): T {
  return structuredClone(v);
}

/** Removes assistant content blocks that fail `keep`; an assistant message left empty gets a placeholder text. */
function filterAssistantBlocks(messages: Message[], keep: (b: ContentBlock) => boolean): void {
  for (const m of messages) {
    if (m.role !== 'assistant' || !Array.isArray(m.content)) continue;
    const before = m.content.length;
    const kept = m.content.filter(keep);
    if (kept.length !== before) m.content = kept.length ? kept : [{ ...NO_TEXT }];
  }
}

const isThinking = (b: ContentBlock) => b.type === 'thinking' || b.type === 'redacted_thinking';

export function toCloud(input: AnthropicRequest): AnthropicRequest {
  const body = clone(input);
  const messages = body.messages ?? [];
  filterAssistantBlocks(messages, (b) => !(b.type === 'thinking' && !b.signature));
  if ('thinking' in body) {
    const last = [...messages].reverse().find((m) => m.role === 'assistant');
    if (last) {
      const first = Array.isArray(last.content) ? last.content[0] : undefined;
      if (!first || !isThinking(first)) delete body.thinking;
    }
  }
  return body;
}

export function estimateTokens(body: AnthropicRequest): number {
  return Math.ceil(JSON.stringify([body.system ?? null, body.tools ?? null, body.messages ?? null]).length / 3);
}

export function toLocal(
  input: AnthropicRequest,
  opts: { model: string; contextTokens: number },
): { body: AnthropicRequest; trimmed: number } {
  const body = clone(input);
  const background = String(body.model ?? '')
    .toLowerCase()
    .includes('haiku');
  body.model = opts.model;
  const messages = body.messages ?? [];
  filterAssistantBlocks(messages, (b) => !isThinking(b));
  if (Array.isArray(body.tools)) body.tools = body.tools.filter((t) => 'input_schema' in t);
  delete body.thinking;
  delete body.context_management;
  delete body.output_config;
  if (background) body.chat_template_kwargs = { enable_thinking: false };

  const budget = opts.contextTokens - Math.min(body.max_tokens ?? 8192, 16384) - 2048;
  let trimmed = 0;
  if (estimateTokens(body) > budget) {
    for (const m of messages.slice(0, Math.max(0, messages.length - 6))) {
      if (estimateTokens(body) <= budget) break;
      if (!Array.isArray(m.content)) continue;
      for (const b of m.content) {
        if (b.type === 'tool_result' && JSON.stringify(b.content ?? '').length > 400) {
          b.content = TRIM_TOOL_RESULT;
          trimmed++;
        } else if (b.type === 'text' && typeof b.text === 'string' && b.text.length > 2000) {
          b.text = b.text.slice(0, 1000) + TRIM_TEXT_MARK;
          trimmed++;
        }
      }
    }
  }
  return { body, trimmed };
}
