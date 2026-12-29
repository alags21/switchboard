// Request rewrites between the Anthropic API and the local model (docs/ROUTER.md, transforms.ts).
import { toCloud, toLocal, estimateTokens } from './transforms';

// Loose local shapes so the tests do not depend on how the implementation types AnthropicRequest.
type Block = { type: string; [k: string]: unknown };
type Msg = { role: string; content: string | Block[] };
type Req = { model: string; max_tokens?: number; messages: Msg[]; [k: string]: unknown };

const cloud = (b: Req): Req => toCloud(b as never) as unknown as Req;
const local = (b: Req, opts = { model: 'qwen-local', contextTokens: 65536 }): { body: Req; trimmed: number } =>
  toLocal(b as never, opts) as unknown as { body: Req; trimmed: number };
const tokens = (b: Req): number => estimateTokens(b as never);

const PLACEHOLDER = "[output removed by the router to fit the local model's context]";
const MARKER = '\n[... trimmed by the router ...]';
const NO_TEXT = [{ type: 'text', text: '(no text)' }];

const TOOLS = [
  {
    name: 'Read',
    description: 'Read a file',
    input_schema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
  },
  { type: 'web_search_20250305', name: 'web_search', max_uses: 5 },
];

function base(messages: Msg[], extra: Record<string, unknown> = {}): Req {
  return {
    model: 'claude-opus-4-1',
    max_tokens: 4096,
    system: [{ type: 'text', text: 'You are Claude Code.' }],
    tools: structuredClone(TOOLS),
    stream: true,
    messages,
    ...extra,
  };
}

const signed = (thinking = 'let me think') => ({ type: 'thinking', thinking, signature: 'EqQBCkYIBxgCKkD' });
const unsigned = (thinking = 'local thoughts') => ({ type: 'thinking', thinking, signature: '' });
const noSig = (thinking = 'local thoughts, no signature field') => ({ type: 'thinking', thinking });
const redacted = () => ({ type: 'redacted_thinking', data: 'EmwKAhgBEgy3va3pzix' });
const text = (t: string) => ({ type: 'text', text: t });
const toolUse = (id: string) => ({ type: 'tool_use', id, name: 'Read', input: { path: `/src/${id}.ts` } });
const toolResult = (id: string, content: unknown) => ({ type: 'tool_result', tool_use_id: id, content });

describe('toCloud', () => {
  it('removes thinking blocks with an empty or missing signature and keeps signed ones', () => {
    const body = base([
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: [signed('claude thought'), text('answer 1')] },
      { role: 'user', content: 'more' },
      { role: 'assistant', content: [unsigned(), noSig(), text('answer 2'), toolUse('t1')] },
      { role: 'user', content: [toolResult('t1', 'file contents')] },
    ]);
    const out = cloud(body);
    expect(out.messages[1]!.content).toEqual([signed('claude thought'), text('answer 1')]);
    expect(out.messages[3]!.content).toEqual([text('answer 2'), toolUse('t1')]);
    expect(out.messages[4]).toEqual(body.messages[4]);
  });

  it('gives an assistant message left with no content a "(no text)" text block', () => {
    const body = base([
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: [unsigned()] },
      { role: 'user', content: 'again' },
    ]);
    expect(cloud(body).messages[1]!.content).toEqual(NO_TEXT);
  });

  it('keeps `thinking` when the last assistant message starts with a thinking block', () => {
    const thinking = { type: 'enabled', budget_tokens: 2048 };
    const body = base(
      [
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: [text('old, no thinking')] },
        { role: 'user', content: 'next' },
        { role: 'assistant', content: [signed(), toolUse('t1')] },
        { role: 'user', content: [toolResult('t1', 'x')] },
      ],
      { thinking },
    );
    expect(cloud(body).thinking).toEqual(thinking);
  });

  it('keeps `thinking` when the last assistant message starts with a redacted_thinking block', () => {
    const thinking = { type: 'enabled', budget_tokens: 2048 };
    const body = base(
      [
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: [redacted(), text('ok')] },
        { role: 'user', content: 'next' },
      ],
      { thinking },
    );
    expect(cloud(body).thinking).toEqual(thinking);
  });

  it('keeps `thinking` when there is no assistant message', () => {
    const thinking = { type: 'enabled', budget_tokens: 2048 };
    const body = base([{ role: 'user', content: 'first message' }], { thinking });
    expect(cloud(body).thinking).toEqual(thinking);
  });

  it('removes `thinking` when the last assistant message does not start with a thinking block', () => {
    const body = base(
      [
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: [signed(), text('earlier turn with thinking')] },
        { role: 'user', content: 'next' },
        { role: 'assistant', content: [text('local answer'), toolUse('t1')] },
        { role: 'user', content: [toolResult('t1', 'x')] },
      ],
      { thinking: { type: 'enabled', budget_tokens: 2048 } },
    );
    const out = cloud(body);
    expect('thinking' in out).toBe(false);
  });

  it('removes `thinking` when the last assistant message only started with an unsigned (removed) thinking block', () => {
    const body = base(
      [
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: [unsigned(), text('local answer')] },
        { role: 'user', content: 'next' },
      ],
      { thinking: { type: 'enabled', budget_tokens: 2048 } },
    );
    const out = cloud(body);
    expect('thinking' in out).toBe(false);
    expect(out.messages[1]!.content).toEqual([text('local answer')]);
  });

  it('does not add `thinking` to a request without it and leaves every other field unchanged', () => {
    const body = base(
      [
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: [text('hello')] },
        { role: 'user', content: [text('bye')] },
      ],
      { metadata: { user_id: 'u1' }, temperature: 0.5, context_management: { edits: [] } },
    );
    const out = cloud(body);
    expect(out).toEqual(body);
    expect('thinking' in out).toBe(false);
  });

  it('returns a new object and never mutates its input', () => {
    const body = base(
      [
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: [unsigned()] },
        { role: 'user', content: 'next' },
        { role: 'assistant', content: [noSig(), text('x')] },
        { role: 'user', content: 'again' },
      ],
      { thinking: { type: 'enabled', budget_tokens: 2048 } },
    );
    const before = structuredClone(body);
    const out = cloud(body);
    expect(out).not.toBe(body);
    expect(body).toEqual(before);
    expect(out.messages[1]!.content).toEqual(NO_TEXT);
  });
});

describe('toLocal', () => {
  const conversation = (): Msg[] => [
    { role: 'user', content: 'hi' },
    { role: 'assistant', content: [signed(), text('answer'), toolUse('t1')] },
    { role: 'user', content: [toolResult('t1', 'file')] },
    { role: 'assistant', content: [redacted(), unsigned()] },
    { role: 'user', content: 'next' },
  ];

  it('renames the model to opts.model', () => {
    expect(local(base(conversation())).body.model).toBe('qwen-local');
  });

  it('removes all thinking and redacted_thinking blocks, signed or not, with the "(no text)" rule', () => {
    const { body } = local(base(conversation()));
    expect(body.messages[1]!.content).toEqual([text('answer'), toolUse('t1')]);
    expect(body.messages[3]!.content).toEqual(NO_TEXT);
    expect(body.messages[0]).toEqual({ role: 'user', content: 'hi' });
    expect(body.messages[2]).toEqual({ role: 'user', content: [toolResult('t1', 'file')] });
  });

  it('removes server-side tools (no input_schema) and keeps client tools', () => {
    const { body } = local(base(conversation()));
    expect(body.tools).toEqual([TOOLS[0]]);
  });

  it('removes the thinking, context_management and output_config fields and keeps the others', () => {
    const { body } = local(
      base(conversation(), {
        thinking: { type: 'enabled', budget_tokens: 2048 },
        context_management: { edits: [{ type: 'clear_tool_uses_20250919' }] },
        output_config: { effort: 'high' },
        metadata: { user_id: 'u1' },
      }),
    );
    expect('thinking' in body).toBe(false);
    expect('context_management' in body).toBe(false);
    expect('output_config' in body).toBe(false);
    expect(body.metadata).toEqual({ user_id: 'u1' });
    expect(body.max_tokens).toBe(4096);
    expect(body.stream).toBe(true);
    expect(body.system).toEqual([{ type: 'text', text: 'You are Claude Code.' }]);
  });

  it('turns thinking off for haiku (background) requests only', () => {
    const haiku = local(base(conversation(), { model: 'claude-haiku-4-5-20251001' })).body;
    expect(haiku.chat_template_kwargs).toEqual({ enable_thinking: false });
    expect(haiku.model).toBe('qwen-local');
    const opus = local(base(conversation())).body;
    expect('chat_template_kwargs' in opus).toBe(false);
  });

  describe('trimming to the local context', () => {
    const long = (ch: string, n: number) => ch.repeat(n);
    // 13 messages; the last 6 (index 7..12) also hold long blocks that must stay untouched.
    const longConversation = (): Msg[] => [
      { role: 'user', content: [text('start the task')] },
      { role: 'assistant', content: [toolUse('t1')] },
      { role: 'user', content: [toolResult('t1', long('A', 6000))] },
      { role: 'assistant', content: [text(long('B', 3000)), toolUse('t2')] },
      { role: 'user', content: [toolResult('t2', 'short output'), text('short user text')] },
      { role: 'assistant', content: [text(long('b', 1500)), toolUse('t3')] },
      { role: 'user', content: [toolResult('t3', [text(long('C', 1200))])] },
      { role: 'assistant', content: [toolUse('t4')] },
      { role: 'user', content: [toolResult('t4', long('D', 6000))] },
      { role: 'assistant', content: [text(long('E', 3000)), toolUse('t5')] },
      { role: 'user', content: [toolResult('t5', 'ok')] },
      { role: 'assistant', content: [text('done')] },
      { role: 'user', content: [text('next step')] },
    ];
    // No thinking blocks and no server tools, so toLocal changes nothing but the trimming in `messages`.
    const req = (extra: Record<string, unknown> = {}): Req =>
      base(longConversation(), { max_tokens: 1000, tools: [structuredClone(TOOLS[0])], ...extra });
    const RESERVE = 1000 + 2048; // min(max_tokens, 16384) + 2048

    function pairsIntact(messages: Msg[]) {
      const uses: string[] = [];
      const results: string[] = [];
      for (const m of messages) {
        if (typeof m.content === 'string') continue;
        for (const b of m.content) {
          if (b.type === 'tool_use') uses.push(b.id as string);
          if (b.type === 'tool_result') results.push(b.tool_use_id as string);
        }
      }
      expect(uses).toEqual(['t1', 't2', 't3', 't4', 't5']);
      expect(results).toEqual(['t1', 't2', 't3', 't4', 't5']);
    }

    it('replaces old long tool_results and cuts old long text when far over budget, never the last 6', () => {
      const input = req();
      const original = structuredClone(input.messages);
      const { body, trimmed } = local(input, { model: 'qwen-local', contextTokens: RESERVE + 100 });
      const m = body.messages;
      expect(m[2]!.content).toEqual([toolResult('t1', PLACEHOLDER)]);
      expect(m[3]!.content).toEqual([text(long('B', 1000) + MARKER), toolUse('t2')]);
      expect(m[6]!.content).toEqual([toolResult('t3', PLACEHOLDER)]);
      // short blocks and text of 2000 characters or less are left alone
      expect(m[0]).toEqual(original[0]);
      expect(m[1]).toEqual(original[1]);
      expect(m[4]).toEqual(original[4]);
      expect(m[5]).toEqual(original[5]);
      expect(m.slice(-6)).toEqual(original.slice(-6));
      expect(m).toHaveLength(original.length);
      m.forEach((msg, i) => expect((msg.content as Block[]).length).toBe((original[i]!.content as Block[]).length));
      pairsIntact(m);
      expect(trimmed).toBe(3);
    });

    it('stops trimming as soon as the estimate fits the budget (oldest first)', () => {
      const afterFirst = req();
      (afterFirst.messages[2]!.content as Block[])[0]!.content = PLACEHOLDER;
      const contextTokens = tokens(afterFirst) + RESERVE + 10;
      expect(tokens(req())).toBeGreaterThan(contextTokens - RESERVE); // over budget before trimming
      const input = req();
      const original = structuredClone(input.messages);
      const { body, trimmed } = local(input, { model: 'qwen-local', contextTokens });
      expect(trimmed).toBe(1);
      expect(body.messages[2]!.content).toEqual([toolResult('t1', PLACEHOLDER)]);
      expect(body.messages.slice(3)).toEqual(original.slice(3));
    });

    it('returns trimmed 0 and unchanged messages when under budget', () => {
      const input = req();
      const original = structuredClone(input.messages);
      const { body, trimmed } = local(input, { model: 'qwen-local', contextTokens: tokens(input) + RESERVE + 10 });
      expect(trimmed).toBe(0);
      expect(body.messages).toEqual(original);
    });

    it('reserves min(max_tokens ?? 8192, 16384) + 2048 tokens', () => {
      const noMax = req();
      delete noMax.max_tokens;
      const est = tokens(noMax);
      const at = (contextTokens: number, b: Req) => local(b, { model: 'qwen-local', contextTokens }).trimmed;
      const withoutMax = () => {
        const b = req();
        delete b.max_tokens;
        return b;
      };
      expect(at(est + 8192 + 2048 + 5, withoutMax())).toBe(0);
      expect(at(est + 8192 + 2048 - 5, withoutMax())).toBeGreaterThan(0);
      expect(at(est + 16384 + 2048 + 5, req({ max_tokens: 64000 }))).toBe(0);
      expect(at(est + 16384 + 2048 - 5, req({ max_tokens: 64000 }))).toBeGreaterThan(0);
    });
  });
});

describe('estimateTokens', () => {
  const body = base([
    { role: 'user', content: 'hello there' },
    { role: 'assistant', content: [text('hi'), toolUse('t1')] },
    { role: 'user', content: [toolResult('t1', 'x'.repeat(900))] },
  ]);

  it('is about a third of the JSON length of system + tools + messages, rounded up to an integer', () => {
    const n = tokens(body);
    const chars = JSON.stringify(body.system).length + JSON.stringify(body.tools).length;
    const expected = Math.ceil((chars + JSON.stringify(body.messages).length) / 3);
    expect(Number.isInteger(n)).toBe(true);
    expect(Math.abs(n - expected)).toBeLessThanOrEqual(3);
  });

  it('ignores model and max_tokens and grows with the messages', () => {
    const n = tokens(body);
    expect(tokens({ ...body, model: 'a-much-longer-model-name-than-before', max_tokens: 123456 })).toBe(n);
    const more = structuredClone(body);
    more.messages.push({ role: 'user', content: 'y'.repeat(3000) });
    expect(tokens(more)).toBeGreaterThanOrEqual(n + 1000);
  });
});
