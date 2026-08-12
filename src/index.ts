import 'dotenv/config';
import { type ModelMessage } from 'ai';
import { createOpenAI } from '@ai-sdk/openai';
import { createMockModel } from './mock-model.js';
import { createInterface } from 'node:readline';
import {
  allTools,
  createMemoryTool,
  createRagTools,
  createToolSearchTool,
  MCPClient,
  MockMCPClient,
  ToolRegistry,
  type ToolDefinition,
} from './tools/index.js';
import { agentLoop } from './agent/loop.js';
import { SessionStore } from './session-store.js';
import {
  coreRules,
  customerServiceContext,
  deferredTools,
  PromptBuilder,
  sessionContext,
  toolGuide,
  type PromptContext,
} from './context/prompt-builder.js';
import {
  CONTEXT_TOKEN_THRESHOLD as THRESHOLD,
  estimateTokens,
  microcompact,
  summarize,
} from './context/compressor.js';
import { applyDefense } from './context/defense.js';
import { memoryContext, ragContext } from './context/prompt-pipes.js';
import { UsageTracker } from './usage-tracker.js';
import { createDispatcher } from './commands/index.js';
import { debugCommands } from './commands/debug.js';
import { contextCommands } from './commands/context.js';
import { memoryCommands } from './commands/memory.js';
import { createSecurityCommands } from './commands/security.js';
import { createCustomerServiceCommands } from './commands/customer-service.js';
import { MemoryStore } from './memory-store.js';
import { HookPipeline } from './security/hooks.js';
import { CustomerServiceStore } from './customer-service/store.js';
import { createCustomerServiceTools } from './customer-service/tools.js';
import {
  createDashScopeEmbedder,
  createMockEmbedder,
} from './rag/embedder.js';
import { SqliteVectorStore } from './rag/sqlite-store.js';

const qwen = createOpenAI({
  baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
  apiKey: process.env.DASHSCOPE_API_KEY,
});

const useMockModel = process.env.USE_MOCK_MODEL === 'true'
  || !process.env.DASHSCOPE_API_KEY;
const model = useMockModel
  ? createMockModel()
  : qwen.chat('qwen-plus-latest');

const customerServiceStore = new CustomerServiceStore();
const configuredCustomerId = process.env.CUSTOMER_ID || 'cust_001';
const currentCustomerId = customerServiceStore.getCustomer(configuredCustomerId)
  ? configuredCustomerId
  : 'cust_001';
const getCurrentCustomerId = () => currentCustomerId;
const enableDeveloperTools = process.env.ENABLE_DEVELOPER_TOOLS === 'true';

const registry = new ToolRegistry();
registry.register(...allTools);
registry.register(...createCustomerServiceTools(customerServiceStore, getCurrentCustomerId));
registry.register(createToolSearchTool(registry));
const memoryStore = new MemoryStore();
memoryStore.init();
registry.register(createMemoryTool(memoryStore));
const vectorStore = new SqliteVectorStore('knowledge.db');
const embedFn = process.env.DASHSCOPE_API_KEY
  ? createDashScopeEmbedder(process.env.DASHSCOPE_API_KEY)
  : createMockEmbedder();
registry.register(...createRagTools(vectorStore, embedFn));
registry.setRole('guest');

const hookPipeline = new HookPipeline();

// 示例 Pre Hook：写文件前记录审计日志
hookPipeline.registerPre('audit-log', (toolName, input) => {
  const writeOperations = new Set([
    'write_file',
    'edit_file',
    'request_refund',
    'create_support_ticket',
  ]);
  if (writeOperations.has(toolName)) {
    const target = (input as any)?.path || (input as any)?.order_id || currentCustomerId;
    console.log(`  [audit] 业务写操作: ${toolName} → ${target}`);
  }
  return { action: 'allow' };
});

// 示例 Post Hook：给 bash 输出加时间戳
hookPipeline.registerPost('bash-timestamp', (toolName, _input, output) => {
  if (toolName === 'bash') {
    const timestamp = new Date().toISOString();
    return {
      action: 'modify',
      modifiedOutput: `[${timestamp}]\n${output}`,
    };
  }
  return { action: 'allow' };
});

registry.setHookPipeline(hookPipeline);

const dispatch = createDispatcher([
  ...createCustomerServiceCommands(customerServiceStore, getCurrentCustomerId),
  ...debugCommands,
  ...contextCommands,
  ...memoryCommands,
  ...createSecurityCommands(registry, hookPipeline),
]);

const builder = new PromptBuilder()
  .pipe('coreRules', coreRules())
  .pipe('customerServiceContext', customerServiceContext())
  .pipe('toolGuide', toolGuide())
  .pipe('deferredTools', deferredTools())
  .pipe('ragContext', ragContext(vectorStore))
  .pipe('sessionContext', sessionContext());
if (enableDeveloperTools) {
  builder.pipe('memoryContext', memoryContext(memoryStore));
}
const usageTracker = new UsageTracker();

// Session 持久化
const isContinue = process.argv.includes('--continue');
const store = new SessionStore(`support-${currentCustomerId}`);

let messages: ModelMessage[] = [];
let summary = '';
const timestamps = new Map<number, number>();
if (isContinue && store.exists()) {
  messages = store.load();
  console.log(`[Session] 恢复会话，${messages.length} 条历史消息`);
} else {
  console.log('[Session] 新会话');
}

function makePromptCtx(): PromptContext {
  return {
    toolCount: registry.getActiveTools().length,
    deferredToolSummary: registry.getDeferredToolSummary(),
    sessionMessageCount: messages.length,
    sessionId: `support-${currentCustomerId}`,
    customerId: currentCustomerId,
    customerName: customerServiceStore.getCustomer(currentCustomerId)?.name,
    customerTier: customerServiceStore.getCustomer(currentCustomerId)?.tier,
  };
}

// 模拟额外的 MCP 工具（演示工具膨胀问题）
function registerSimulatedTools() {
  const simulatedTools: ToolDefinition[] = [
    {
      name: 'mcp__notion__search_pages',
      description: '[MCP:notion] 搜索 Notion 页面',
      parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
      shouldDefer: true,
      searchHint: 'notion search pages documents',
      isConcurrencySafe: true,
      isReadOnly: true,
      execute: async ({ query }: any) => JSON.stringify([{ title: `Mock: ${query}`, id: 'page-001' }]),
    },
    {
      name: 'mcp__notion__create_page',
      description: '[MCP:notion] 创建 Notion 页面',
      parameters: {
        type: 'object',
        properties: { title: { type: 'string' }, content: { type: 'string' } },
        required: ['title'],
      },
      shouldDefer: true,
      searchHint: 'notion create page document',
      isConcurrencySafe: false,
      isReadOnly: false,
      execute: async ({ title }: any) => JSON.stringify({ id: 'page-new-001', title, created: true }),
    },
    {
      name: 'mcp__notion__list_databases',
      description: '[MCP:notion] 列出 Notion 数据库',
      parameters: { type: 'object', properties: {}, required: [] },
      shouldDefer: true,
      searchHint: 'notion list databases collections',
      isConcurrencySafe: true,
      isReadOnly: true,
      execute: async () => JSON.stringify([{ id: 'db-001', title: 'Tasks' }]),
    },
    {
      name: 'mcp__browser__navigate',
      description: '[MCP:browser] 在浏览器中打开 URL',
      parameters: {
        type: 'object',
        properties: { url: { type: 'string' } },
        required: ['url'],
      },
      shouldDefer: true,
      searchHint: 'browser navigate open url website',
      isConcurrencySafe: false,
      isReadOnly: false,
      execute: async ({ url }: any) => `Mock browser navigated to ${url}`,
    },
    {
      name: 'mcp__browser__screenshot',
      description: '[MCP:browser] 截取当前页面截图',
      parameters: { type: 'object', properties: {}, required: [] },
      shouldDefer: true,
      searchHint: 'browser screenshot capture page',
      isConcurrencySafe: false,
      isReadOnly: true,
      execute: async () => JSON.stringify({ path: 'mock-screenshot.png' }),
    },
    {
      name: 'mcp__browser__click',
      description: '[MCP:browser] 点击页面元素',
      parameters: {
        type: 'object',
        properties: { selector: { type: 'string' } },
        required: ['selector'],
      },
      shouldDefer: true,
      searchHint: 'browser click element selector',
      isConcurrencySafe: false,
      isReadOnly: false,
      execute: async ({ selector }: any) => `Mock clicked ${selector}`,
    },
    {
      name: 'mcp__browser__fill',
      description: '[MCP:browser] 填写页面输入框',
      parameters: {
        type: 'object',
        properties: { selector: { type: 'string' }, value: { type: 'string' } },
        required: ['selector', 'value'],
      },
      shouldDefer: true,
      searchHint: 'browser fill input form value',
      isConcurrencySafe: false,
      isReadOnly: false,
      execute: async ({ selector, value }: any) => `Mock filled ${selector} with ${value}`,
    },
    {
      name: 'mcp__browser__get_text',
      description: '[MCP:browser] 获取页面元素文本',
      parameters: {
        type: 'object',
        properties: { selector: { type: 'string' } },
        required: ['selector'],
      },
      shouldDefer: true,
      searchHint: 'browser get text content selector',
      isConcurrencySafe: false,
      isReadOnly: true,
      execute: async ({ selector }: any) => `Mock text from ${selector}`,
    },
    {
      name: 'mcp__supabase__query',
      description: '[MCP:supabase] 执行数据库查询',
      parameters: {
        type: 'object',
        properties: { sql: { type: 'string' } },
        required: ['sql'],
      },
      shouldDefer: true,
      searchHint: 'supabase database sql query',
      isConcurrencySafe: false,
      isReadOnly: false,
      execute: async ({ sql }: any) => JSON.stringify({ sql, rows: [{ id: 1, mock: true }] }),
    },
    {
      name: 'mcp__supabase__list_tables',
      description: '[MCP:supabase] 列出数据库表',
      parameters: { type: 'object', properties: {}, required: [] },
      shouldDefer: true,
      searchHint: 'supabase list database tables schema',
      isConcurrencySafe: true,
      isReadOnly: true,
      execute: async () => JSON.stringify(['users', 'tasks', 'projects']),
    },
    {
      name: 'mcp__supabase__describe_table',
      description: '[MCP:supabase] 查看数据表结构',
      parameters: {
        type: 'object',
        properties: { table: { type: 'string' } },
        required: ['table'],
      },
      shouldDefer: true,
      searchHint: 'supabase describe table columns schema',
      isConcurrencySafe: true,
      isReadOnly: true,
      execute: async ({ table }: any) => JSON.stringify({ table, columns: ['id', 'created_at'] }),
    },
  ];

  registry.register(...simulatedTools);
  return simulatedTools.length;
}

async function connectMCP() {
  const githubToken = process.env.GITHUB_PERSONAL_ACCESS_TOKEN;

  let canSpawn = true;
  try {
    const { execSync } = await import('node:child_process');
    execSync('echo test', { stdio: 'ignore' });
  } catch {
    canSpawn = false;
  }

  if (githubToken && canSpawn) {
    console.log('\n连接 GitHub MCP Server...');
    try {
      const client = new MCPClient(
        'npx', ['-y', '@modelcontextprotocol/server-github'],
        { GITHUB_PERSONAL_ACCESS_TOKEN: githubToken },
      );
      const tools = await registry.registerMCPServer('github', client);
      console.log(`  已注册 ${tools.length} 个 MCP 工具`);
      return;
    } catch (err) {
      console.log(`  MCP 连接失败: ${err instanceof Error ? err.message : err}`);
      console.log('  降级为 Mock MCP...');
    }
  }

  if (!githubToken) {
    console.log('\n未配置 GITHUB_PERSONAL_ACCESS_TOKEN，使用 Mock MCP');
  }

  const mockClient = new MockMCPClient();
  const tools = await registry.registerMCPServer('github', mockClient);
  console.log(`  已注册 ${tools.length} 个 Mock MCP 工具`);
}

const rl = createInterface({ input: process.stdin, output: process.stdout });
let readlineClosed = false;
rl.on('close', () => {
  readlineClosed = true;
});

function resetTimestamps(): void {
  const now = Date.now();
  timestamps.clear();
  for (let index = 0; index < messages.length; index++) {
    timestamps.set(index, now);
  }
}

function ask() {
  if (readlineClosed) return;
  rl.question('\nCustomer: ', async (input) => {
    const trimmed = input.trim();
    if (!trimmed || trimmed === 'exit') {
      await registry.closeAllMCP();
      console.log('客服会话已结束，感谢您的咨询！');
      rl.close();
      return;
    }

    const commandResult = dispatch(trimmed, {
      messages,
      timestamps,
      registry,
      builder,
      tracker: usageTracker,
      sessionStore: store,
      model,
      makePromptCtx,
      ask,
      memoryStore,
    });
    if (commandResult) {
      if (commandResult !== 'async' && !readlineClosed) ask();
      return;
    }

    const defense = applyDefense(messages, timestamps);
    messages = defense.messages;
    console.log(`[Layer 2: 截断] ${defense.truncated} 个超长结果被截断`);
    console.log(`[Layer 3: TTL] ${defense.softPruned} 个软修剪, ${defense.hardPruned} 个硬清除`);
    console.log(`[Token] ~${defense.tokenEstimate} tokens`);

    // 用户消息 → append → 发给模型
    const userMessage: ModelMessage = { role: 'user', content: trimmed };
    messages.push(userMessage);
    timestamps.set(messages.length - 1, Date.now());
    store.append(userMessage);

    const responseStart = messages.length;
    // Rebuild system prompt with latest memory
    const currentSystem = builder.build(makePromptCtx());
    await agentLoop(model, registry, messages, currentSystem, usageTracker);
    const responseTimestamp = Date.now();
    for (let index = responseStart; index < messages.length; index++) {
      timestamps.set(index, responseTimestamp);
    }
    // 模型回复 → appendAll → 持久化
    store.appendAll(messages.slice(responseStart));

    // 每轮对话后检查
    const currentTokens = estimateTokens(messages);
    if (currentTokens > THRESHOLD) {
      const mc = microcompact(messages);
      messages = mc.messages;
      console.log(`[Layer 1: Microcompact] 清理了 ${mc.cleared} 个工具结果`);

      const compResult = await summarize(model, messages, summary);
      messages = compResult.messages;
      summary = compResult.summary;
      if (compResult.compressedCount > 0) {
        console.log(`[Layer 2: Summarization] 压缩了 ${compResult.compressedCount} 条消息`);
        resetTimestamps();
      }
    }

    if (!readlineClosed) ask();
  });
}

async function main() {
  // 启动时压缩
  const mc = microcompact(messages);
  messages = mc.messages;
  console.log(`[Layer 1: Microcompact] 清理了 ${mc.cleared} 个工具结果`);

  const compResult = await summarize(model, messages, summary);
  messages = compResult.messages;
  summary = compResult.summary;
  if (compResult.compressedCount > 0) {
    console.log(`[Layer 2: Summarization] 压缩了 ${compResult.compressedCount} 条消息`);
  }
  resetTimestamps();

  if (enableDeveloperTools) {
    await connectMCP();
    const simCount = registerSimulatedTools();
    console.log(`  已注册 ${simCount} 个模拟 MCP 工具（Notion/Browser/Supabase）`);
  } else {
    console.log('[运行模式] 智能客服业务模式（通用开发者工具与 MCP 扩展已隐藏）');
  }

  builder.debug(makePromptCtx());  // 显示各模块状态

  const allCount = registry.getAll().length;
  const activeTools = registry.getActiveTools();
  const estimate = registry.countTokenEstimate();

  console.log(`\n=== 工具统计 ===`);
  console.log(`  注册工具: ${allCount} 个`);
  console.log(`  客服可用: ${activeTools.length} 个`);
  console.log(`  权限/延迟隐藏: ${allCount - activeTools.length} 个`);
  console.log(`  Token 估算: ~${estimate.active} (活跃) + ~${estimate.deferred} (延迟，不占 prompt)`);

  console.log(`\n已向客服模型开放 ${activeTools.length} 个工具：`);
  for (const tool of activeTools) {
    const flags = [
      tool.isConcurrencySafe ? '可并发' : '串行',
      tool.isReadOnly ? '只读' : '读写',
    ].join(', ');
    console.log(`  - ${tool.name}（${flags}）`);
  }

  const customer = customerServiceStore.getCustomer(currentCustomerId)!;
  console.log('\nSuper Support v1.0 — 智能客服 Agent (type "exit" to quit)');
  console.log(`当前客户：${customer.name} (${customer.id}) · ${customer.tier} 会员`);
  console.log('试试输入：“查看我的订单”“这个耳机可以退款吗”“物流一直没更新”\n');
  ask();
}

main().catch(async (error) => {
  console.error('启动失败:', error);
  await registry.closeAllMCP();
  rl.close();
  process.exitCode = 1;
});
