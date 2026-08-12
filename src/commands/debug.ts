import { estimateMessageTokens } from '../context/defense.js';
import type { CommandHandler } from './index.js';

export const debugCommands: CommandHandler[] = [
  (cmd, ctx) => {
    if (cmd !== 'status') return false;

    const toolResults = ctx.messages.filter((message) => message.role === 'tool').length;
    const memoryCount = ctx.memoryStore?.list().length ?? 0;
    const tokens = estimateMessageTokens(ctx.messages);
    console.log(
      `\n[状态] ${ctx.messages.length} 条消息 (${toolResults} 条工具结果), `
      + `~${tokens} tokens, ${memoryCount} 条记忆\n`,
    );
    return true;
  },
];

