import 'dotenv/config';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { createOpenAI } from '@ai-sdk/openai';
import { generateText, stepCountIs, type ModelMessage } from 'ai';
import { createMockModel } from '../mock-model.js';
import { CustomerServiceStore } from '../customer-service/store.js';
import { createCustomerServiceTools } from '../customer-service/tools.js';
import {
  coreRules,
  customerServiceContext,
  PromptBuilder,
  toolGuide,
  type PromptContext,
} from '../prompt-builder.js';
import { HookPipeline } from '../security/hooks.js';
import { ToolRegistry } from '../tools/registry.js';
import { normalizeUsage } from '../usage-tracker.js';

const PORT = Number(process.env.WEB_PORT || 3000);
const HOST = '127.0.0.1';
const APP_ROOT = resolve('app');
const MAX_BODY_BYTES = 32 * 1024;
const MAX_SESSION_MESSAGES = 30;

const qwen = createOpenAI({
  baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
  apiKey: process.env.DASHSCOPE_API_KEY,
});
const useMockModel = process.env.USE_MOCK_MODEL === 'true'
  || !process.env.DASHSCOPE_API_KEY;
const model = useMockModel
  ? createMockModel()
  : qwen.chat('qwen-plus-latest');

const store = new CustomerServiceStore();
const configuredCustomerId = process.env.CUSTOMER_ID || 'cust_001';
const customerId = store.getCustomer(configuredCustomerId)
  ? configuredCustomerId
  : 'cust_001';
const getCustomerId = () => customerId;

const registry = new ToolRegistry();
registry.register(...createCustomerServiceTools(store, getCustomerId));
registry.setRole('guest');

const hooks = new HookPipeline();
hooks.registerPre('customer-operation-audit', (toolName, input) => {
  if (toolName === 'request_refund' || toolName === 'create_support_ticket') {
    const target = (input as { order_id?: string })?.order_id || customerId;
    console.log(`[web:audit] ${toolName} → ${target}`);
  }
  return { action: 'allow' };
});
registry.setHookPipeline(hooks);

const customer = store.getCustomer(customerId)!;
const promptContext: PromptContext = {
  toolCount: registry.getActiveTools().length,
  deferredToolSummary: '',
  sessionMessageCount: 0,
  sessionId: `web-${customerId}`,
  customerId,
  customerName: customer.name,
  customerTier: customer.tier,
};
const systemPrompt = new PromptBuilder()
  .pipe('coreRules', coreRules())
  .pipe('customerServiceContext', customerServiceContext())
  .pipe('toolGuide', toolGuide())
  .build(promptContext);

const sessions = new Map<string, ModelMessage[]>();
let requestQueue: Promise<void> = Promise.resolve();

const STATIC_FILES: Record<string, { file: string; contentType: string }> = {
  '/': { file: 'index.html', contentType: 'text/html; charset=utf-8' },
  '/index.html': { file: 'index.html', contentType: 'text/html; charset=utf-8' },
  '/style.css': { file: 'style.css', contentType: 'text/css; charset=utf-8' },
  '/script.js': { file: 'script.js', contentType: 'application/javascript; charset=utf-8' },
};

function sendJson(response: ServerResponse, status: number, data: unknown): void {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  response.end(JSON.stringify(data));
}

async function readJson(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > MAX_BODY_BYTES) throw new Error('请求内容过大');
    chunks.push(buffer);
  }
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
}

function getSession(sessionId: string): ModelMessage[] {
  const messages = sessions.get(sessionId) || [];
  sessions.set(sessionId, messages);
  return messages;
}

function serializeAgentEvents(steps: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(steps)) return [];
  const events: Array<Record<string, unknown>> = [];
  for (const [stepIndex, step] of steps.entries()) {
    const data = step as {
      toolCalls?: Array<{ toolName?: string; input?: unknown }>;
      toolResults?: Array<{ toolName?: string; output?: unknown }>;
    };
    for (const call of data.toolCalls || []) {
      events.push({
        type: 'tool-call',
        step: stepIndex + 1,
        toolName: call.toolName || 'unknown',
        input: call.input,
      });
    }
    for (const result of data.toolResults || []) {
      const serialized = typeof result.output === 'string'
        ? result.output
        : JSON.stringify(result.output);
      events.push({
        type: 'tool-result',
        step: stepIndex + 1,
        toolName: result.toolName || 'unknown',
        preview: serialized.slice(0, 180),
      });
    }
  }
  return events;
}

function enqueue<T>(operation: () => Promise<T>): Promise<T> {
  const result = requestQueue.then(operation, operation);
  requestQueue = result.then(() => undefined, () => undefined);
  return result;
}

async function handleChat(
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  const body = await readJson(request);
  const message = typeof body.message === 'string' ? body.message.trim() : '';
  const sessionId = typeof body.sessionId === 'string'
    ? body.sessionId.slice(0, 100)
    : 'web-default';
  if (!message || message.length > 2_000) {
    sendJson(response, 400, { error: '请输入 1-2000 字的客服问题' });
    return;
  }

  const payload = await enqueue(async () => {
    const messages = getSession(sessionId);
    messages.push({ role: 'user', content: message });
    const startedAt = Date.now();

    const result = await generateText({
      model: model as any,
      system: systemPrompt,
      tools: registry.toAISDKFormat(),
      messages,
      stopWhen: stepCountIs(5),
      maxRetries: 1,
    });

    const responseMessages = (await result.response).messages;
    messages.push(...responseMessages);
    if (messages.length > MAX_SESSION_MESSAGES) {
      messages.splice(0, messages.length - MAX_SESSION_MESSAGES);
    }

    return {
      text: result.text || '问题已经记录，请稍后重试或转人工客服。',
      durationMs: Date.now() - startedAt,
      usage: normalizeUsage(await result.usage),
      events: serializeAgentEvents(result.steps),
      model: useMockModel ? 'Mock Model' : 'Qwen Plus',
    };
  });

  sendJson(response, 200, payload);
}

function bootstrapPayload() {
  const tickets = store.listTickets(customerId);
  const orders = store.listOrders(customerId);
  return {
    customer,
    orders,
    tickets,
    runtime: {
      model: useMockModel ? 'Mock Model' : 'Qwen Plus',
      activeTools: registry.getActiveTools().length,
      security: 'Guest RBAC + Hook Audit',
    },
    metrics: {
      sessionsToday: 128,
      automationRate: 86,
      averageResponseSeconds: 1.2,
      satisfaction: 4.9,
      openTickets: tickets.filter(ticket => ticket.status !== 'resolved').length,
    },
  };
}

async function serveStatic(pathname: string, response: ServerResponse): Promise<boolean> {
  const staticFile = STATIC_FILES[pathname];
  if (!staticFile) return false;
  const filePath = join(APP_ROOT, staticFile.file);
  const content = await readFile(filePath);
  response.writeHead(200, {
    'Content-Type': staticFile.contentType,
    'Cache-Control': extname(filePath) === '.html' ? 'no-cache' : 'public, max-age=60',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self' data:; font-src 'self'",
  });
  response.end(content);
  return true;
}

const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url || '/', `http://${request.headers.host || `${HOST}:${PORT}`}`);
    if (request.method === 'GET' && url.pathname === '/api/health') {
      sendJson(response, 200, { status: 'ok', mode: useMockModel ? 'mock' : 'qwen' });
      return;
    }
    if (request.method === 'GET' && url.pathname === '/api/bootstrap') {
      sendJson(response, 200, bootstrapPayload());
      return;
    }
    if (request.method === 'POST' && url.pathname === '/api/chat') {
      await handleChat(request, response);
      return;
    }
    if (request.method === 'GET' && await serveStatic(url.pathname, response)) return;
    sendJson(response, 404, { error: 'Not Found' });
  } catch (error) {
    console.error('[web] request failed:', error);
    const message = error instanceof Error ? error.message : '服务器内部错误';
    sendJson(response, 500, { error: message });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`\nSuper Support Web Console`);
  console.log(`  URL: http://${HOST}:${PORT}`);
  console.log(`  Customer: ${customer.name} (${customer.id})`);
  console.log(`  Model: ${useMockModel ? 'Mock Model' : 'Qwen Plus'}`);
  console.log('  Press Ctrl+C to stop\n');
});

function shutdown(): void {
  server.close(() => process.exit(0));
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
