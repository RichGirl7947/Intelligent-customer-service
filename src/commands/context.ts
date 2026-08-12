import { estimateMessageTokens } from '../context/defense.js';
import { renderContextMatrix } from '../usage-tracker.js';
import type { CommandHandler } from './index.js';

const CONTEXT_WINDOW = 200_000;
const AUTOCOMPACT_BUFFER = 10_000;

export const contextCommands: CommandHandler[] = [
  (cmd, ctx) => {
    if (cmd !== '/context') return false;

    const systemTokens = Math.ceil(ctx.builder.build(ctx.makePromptCtx()).length / 4);
    const toolTokens = ctx.registry.countTokenEstimate().active;
    const messageTokens = estimateMessageTokens(ctx.messages);
    const usedTokens = systemTokens + toolTokens + messageTokens;
    const freeTokens = Math.max(0, CONTEXT_WINDOW - usedTokens - AUTOCOMPACT_BUFFER);

    console.log('\n' + renderContextMatrix({
      windowTokens: CONTEXT_WINDOW,
      slices: [
        { kind: 'system', tokens: systemTokens },
        { kind: 'tools', tokens: toolTokens },
        { kind: 'messages', tokens: messageTokens },
        { kind: 'free', tokens: freeTokens },
        { kind: 'buffer', tokens: AUTOCOMPACT_BUFFER },
      ],
    }) + '\n');
    return true;
  },

  (cmd, ctx) => {
    if (cmd !== '/usage') return false;

    const totals = ctx.tracker.totals();
    const cacheInput = totals.inputTokens + totals.cacheReadTokens;
    const hitRate = cacheInput > 0 ? totals.cacheReadTokens / cacheInput : 0;
    const savedRate = totals.baselineCost > 0
      ? totals.savedCost / totals.baselineCost
      : 0;

    console.log(`
Usage Summary
${totals.steps} 步累计

Input         ${totals.inputTokens} tokens
Cache write   ${totals.cacheWriteTokens} tokens
Cache read    ${totals.cacheReadTokens} tokens (${(hitRate * 100).toFixed(1)}% hit)
Output        ${totals.outputTokens} tokens

Cost          $${totals.cost.toFixed(6)}
Without cache $${totals.baselineCost.toFixed(6)}
Saved         $${totals.savedCost.toFixed(6)} (${(savedRate * 100).toFixed(1)}% off)
`);
    return true;
  },
];

