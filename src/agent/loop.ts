import { streamText, type ModelMessage } from 'ai';
import { ToolRegistry } from '../tools/registry.js';
import { normalizeUsage, type UsageTracker } from '../usage-tracker.js';
import { detect, recordCall, recordResult, resetHistory } from './loop-detection.js';
import { isRetryable, calculateDelay, sleep } from './retry.js';

const MAX_STEPS = 15;
const MAX_RETRIES = 3;
const TOKEN_BUDGET = 50000;

export async function agentLoop(
  model: any,
  registry: ToolRegistry,
  messages: ModelMessage[],
  system: string,
  tracker?: UsageTracker,
) {
  let step = 0;
  let usedTokens = 0;
  const modelId = typeof model?.modelId === 'string' ? model.modelId : 'unknown-model';
  resetHistory();

  while (step < MAX_STEPS) {
    step++;
    console.log(`\n--- Step ${step} ---`);

    let hasToolCall = false;
    let fullText = '';
    let shouldBreak = false;
    let lastToolCall: { name: string; input: unknown } | null = null;
    let stepResponse: Awaited<ReturnType<typeof streamText>['response']>;
    let stepUsage: Awaited<ReturnType<typeof streamText>['usage']>;

    // 步骤级重试：包裹整个 stream 消费过程
    for (let attempt = 1; ; attempt++) {
      try {
        const result = streamText({
          model,
          system,
          tools: registry.toAISDKFormat(),
          messages,
          maxRetries: 0,
          onError: () => {},
        });

        for await (const part of result.fullStream) {
          switch (part.type) {
            case 'text-delta':
              process.stdout.write(part.text);
              fullText += part.text;
              break;

            case 'tool-call': {
              hasToolCall = true;
              lastToolCall = { name: part.toolName, input: part.input };
              console.log(`  [调用: ${part.toolName}(${JSON.stringify(part.input)})]`);

              const detection = detect(part.toolName, part.input);
              if (detection.stuck) {
                console.log(`  ${detection.message}`);
                if (detection.level === 'critical') {
                  shouldBreak = true;
                } else {
                  messages.push({
                    role: 'user' as const,
                    content: `[系统提醒] ${detection.message}。请换一个思路解决问题，不要重复同样的操作。`,
                  });
                }
              }
              recordCall(part.toolName, part.input);
              break;
            }

            case 'tool-result':
              {
                const serialized = JSON.stringify(part.output) ?? String(part.output);
                const preview = serialized.length > 120
                  ? `${serialized.slice(0, 120)}...`
                  : serialized;
                console.log(`  [结果: ${preview}]`);
              }
              if (lastToolCall) {
                recordResult(lastToolCall.name, lastToolCall.input, part.output);
              }
              break;
          }
        }

        stepResponse = await result.response;
        stepUsage = await result.usage;
        break;
      } catch (error) {
        if (attempt > MAX_RETRIES || !isRetryable(error as Error)) throw error;
        const delay = calculateDelay(attempt);
        console.log(`  [重试] 第 ${attempt}/${MAX_RETRIES} 次失败，${delay}ms 后重试...`);
        await sleep(delay);
        hasToolCall = false;
        fullText = '';
        shouldBreak = false;
        lastToolCall = null;
      }
    }

    if (shouldBreak) {
      console.log('\n[循环检测触发，Agent 已停止]');
      break;
    }

    messages.push(...stepResponse!.messages);

    const norm = normalizeUsage(stepUsage);
    const stepRecord = tracker?.record(modelId, norm);

    if (norm.cacheReadTokens > 0) {
      const cost = stepRecord ? ` · $${stepRecord.cost.toFixed(5)}` : '';
      console.log(`  [cache hit] read ${norm.cacheReadTokens} tokens${cost}`);
    }

    // Token 预算追踪：四类 Token 都计入总消耗。
    usedTokens += norm.inputTokens
      + norm.outputTokens
      + norm.cacheReadTokens
      + norm.cacheWriteTokens;
    const pct = Math.round(usedTokens / TOKEN_BUDGET * 100);
    console.log(`  [Token] ${usedTokens}/${TOKEN_BUDGET} (${pct}%)`);
    if (usedTokens > TOKEN_BUDGET) {
      console.log('\n[Token 预算耗尽，强制停止]');
      break;
    }

    if (!hasToolCall) {
      if (fullText) console.log();
      break;
    }

    console.log('  → 继续下一步...');
  }

  if (step >= MAX_STEPS) {
    console.log('\n[达到最大步数限制，强制停止]');
  }
}
