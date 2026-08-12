import type { ModelMessage } from 'ai';
import { agentLoop } from '../agent/loop.js';
import type { CommandHandler } from './index.js';

export const memoryCommands: CommandHandler[] = [
  (cmd, ctx) => {
    if (cmd !== '/memory' && cmd !== 'memory') return false;
    if (!ctx.memoryStore) {
      console.log('\n[记忆系统] MemoryStore 尚未启用。\n');
      return true;
    }

    const entries = ctx.memoryStore.list();
    console.log(`\n[记忆系统] 共 ${entries.length} 条记忆`);
    for (const entry of entries) {
      console.log(`  [${entry.type}] ${entry.name} — ${entry.description}`);
    }
    console.log('');
    return true;
  },

  (cmd, ctx) => {
    if (!cmd.startsWith('/memory search ')) return false;
    if (!ctx.memoryStore) {
      console.log('\n[记忆系统] MemoryStore 尚未启用。\n');
      return true;
    }

    const query = cmd.slice('/memory search '.length).trim();
    const results = ctx.memoryStore.search(query);
    console.log(`\n[记忆搜索] "${query}" → ${results.length} 条结果`);
    for (const entry of results) {
      console.log(`  [${entry.type}] ${entry.name} — ${entry.description}`);
    }
    console.log('');
    return true;
  },

  (cmd, ctx) => {
    if (cmd !== '/dream' && cmd !== 'dream') return false;

    void (async () => {
      console.log('\n[dream] 开始记忆整理...');
      const dreamPrompt = [
        '请对记忆库做一次完整的整理（dream），按以下阶段执行：',
        '',
        '**阶段 1：定位** — 用 memory lint 扫描全库（结果已包含内容预览和问题清单，不需要逐条 read）。',
        '**阶段 2：整理** — 根据 lint 报告直接操作：',
        '  - 路径过期且长期未用的，直接 memory delete（传 filename）删掉',
        '  - 同名重复的，用 memory save 保存合并后的版本（同名自动覆盖），再 delete 多余的',
        '  - 内容仍然有效但描述不准确的，用 memory save 覆盖更新',
        '**阶段 3：报告** — 用一段文字总结这次整理做了什么。',
        '',
        '注意：read 和 delete 都需要传 filename（如 project_deploy-process.md），不是 name。',
      ].join('\n');

      const userMessage: ModelMessage = { role: 'user', content: dreamPrompt };
      ctx.messages.push(userMessage);
      ctx.timestamps.set(ctx.messages.length - 1, Date.now());
      ctx.sessionStore.append(userMessage);

      const responseStart = ctx.messages.length;
      const currentSystem = ctx.builder.build(ctx.makePromptCtx());
      try {
        await agentLoop(
          ctx.model,
          ctx.registry,
          ctx.messages,
          currentSystem,
          ctx.tracker,
        );

        const responseTimestamp = Date.now();
        for (let index = responseStart; index < ctx.messages.length; index++) {
          ctx.timestamps.set(index, responseTimestamp);
        }
        ctx.sessionStore.appendAll(ctx.messages.slice(responseStart));
        console.log('  [dream 完成]\n');
      } catch (error) {
        console.error('\n[dream] 整理失败：', error);
      } finally {
        ctx.ask();
      }
    })();

    return 'async';
  },
];
