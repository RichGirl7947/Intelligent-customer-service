const RESPONSES: Record<string, string> = {
  default: '您好，我是 Super Support 离线客服。当前使用 Mock Model；配置 DASHSCOPE_API_KEY 后可体验真实的工具调用客服流程。',
  greeting: '您好，小明！我是 Super Support 智能客服。您可以咨询订单、物流、退款或售后问题。',
  name: '你刚才告诉我了呀！我能"记住"是因为代码把对话历史传给了我。',
  intro: '我是 Super Support 智能客服，负责订单查询、退款判断、物流问题和人工工单流转。当前运行在离线模拟模式。',
  orders: '小明，您当前有 3 笔订单：SO20260808001 已签收、SO20260809002 运输中、SO20260720003 已签收。输入 /orders 可以查看结构化订单列表。',
  refund: '订单 SO20260808001 签收 2 天，符合七天无理由退款期限。正式提交前，我还需要您明确确认退款。',
  logistics: '订单 SO20260809002 已发货，运单号为 YT9876543210。如果物流超过 48 小时未更新，我可以为您创建物流工单。',
};

function pickResponse(prompt: any[]): string {
  const userMsgs = (prompt || []).filter((m: any) => m.role === 'user');
  const last = userMsgs[userMsgs.length - 1];
  const text = (last?.content || []).map((c: any) => c.text || '').join('').toLowerCase();
  if (text.includes('退款') || text.includes('退货')) return RESPONSES.refund;
  if (text.includes('物流') || text.includes('快递')) return RESPONSES.logistics;
  if (text.includes('订单') || text.includes('买了什么')) return RESPONSES.orders;
  if (text.includes('介绍你自己') || text.includes('你是谁')) return RESPONSES.intro;
  if (text.includes('你好') || text.includes('hello')) return RESPONSES.greeting;
  if (text.includes('叫什么') || text.includes('记住')) return RESPONSES.name;
  return RESPONSES.default;
}

const USAGE = {
  inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 20, text: 20, reasoning: undefined },
};

function createDelayedStream(chunks: any[], delayMs = 30): ReadableStream {
  return new ReadableStream({
    start(controller) {
      let i = 0;
      function next() {
        if (i < chunks.length) {
          controller.enqueue(chunks[i++]);
          setTimeout(next, delayMs);
        } else {
          controller.close();
        }
      }
      next();
    },
  });
}

export function createMockModel() {
  return {
    specificationVersion: 'v2' as const,
    provider: 'mock',
    modelId: 'mock-model',
    get supportedUrls() { return Promise.resolve({}); },

    async doGenerate({ prompt }: any) {
      return {
        content: [{ type: 'text', text: pickResponse(prompt) }],
        finishReason: { unified: 'stop', raw: undefined },
        usage: USAGE,
        warnings: [],
      };
    },

    async doStream({ prompt }: any) {
      const text = pickResponse(prompt);
      const id = 'text-1';
      const chunks = [
        { type: 'text-start', id },
        ...text.split('').map((char: string) => ({ type: 'text-delta', id, delta: char })),
        { type: 'text-end', id },
        { type: 'finish', finishReason: { unified: 'stop', raw: undefined }, usage: USAGE },
      ];
      return { stream: createDelayedStream(chunks, 30) };
    },
  };
}
