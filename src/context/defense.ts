import type { ModelMessage } from 'ai';

const CONTEXT_WINDOW = 200_000;

export class TokenTracker {
  private lastPreciseCount = 0;  // 上次 API 返回的精确值
  private pendingChars = 0;       // 新增消息的字符数

  updateFromAPI(promptTokens: number): void {
    this.lastPreciseCount = promptTokens;
    this.pendingChars = 0;  // 精确值到了，清零增量
  }

  addMessage(content: string): void {
    this.pendingChars += content.length;
  }

  get estimatedTokens(): number {
    return this.lastPreciseCount + Math.ceil(this.pendingChars / 4);
  }
}

function countStringChars(value: unknown): number {
  if (typeof value === 'string') return value.length;
  if (Array.isArray(value)) {
    return value.reduce((total, item) => total + countStringChars(item), 0);
  }
  if (typeof value === 'object' && value !== null) {
    return Object.values(value).reduce<number>(
      (total, item) => total + countStringChars(item),
      0,
    );
  }
  return 0;
}

function outputToText(output: unknown): string {
  if (typeof output === 'string') return output;
  if (
    typeof output === 'object'
    && output !== null
    && 'value' in output
  ) {
    const value = (output as { value: unknown }).value;
    if (typeof value === 'string') return value;
    return JSON.stringify(value) ?? String(value);
  }
  return JSON.stringify(output) ?? String(output);
}

export interface PruneResult {
  messages: ModelMessage[];
  softPruned: number;
  hardPruned: number;
}

export interface DefenseResult extends PruneResult {
  truncated: number;
  compacted: number;
  tokenEstimate: number;
}

interface TTLPruneConfig {
  softTTLMs: number;
  hardTTLMs: number;
  keepHeadTail?: number;
}

type ToolMessage = Extract<ModelMessage, { role: 'tool' }>;

function softPruneMessage(
  message: ToolMessage,
  keepHeadTail: number,
): { message: ToolMessage; pruned: boolean } {
  let pruned = false;
  const content = message.content.map((part) => {
    if (part.type !== 'tool-result') return part;

    const output = outputToText(part.output);
    if (output.length <= keepHeadTail * 2) return part;

    pruned = true;
    const head = output.slice(0, keepHeadTail);
    const tail = output.slice(-keepHeadTail);
    return {
      ...part,
      output: {
        type: 'text' as const,
        value: `${head}\n\n[soft pruned]\n\n${tail}`,
      },
    };
  });

  return {
    message: pruned ? { ...message, content } : message,
    pruned,
  };
}

export function estimateMessageTokens(messages: ModelMessage[]): number {
  let chars = 0;
  for (const msg of messages) {
    chars += countStringChars(msg.content);
  }
  return Math.ceil((chars / 4) * 1.2);  // 1.2x 中文安全系数
}

export function truncateToolResults(
  messages: ModelMessage[],
  config = {
    maxSingleResult: CONTEXT_WINDOW * 0.5 * 2,  // 50% 窗口，2 chars/token
    contextBudgetChars: CONTEXT_WINDOW * 0.75 * 4, // 75% 窗口，4 chars/token
  },
): { messages: ModelMessage[]; truncated: number; compacted: number } {
  let truncated = 0;
  let compacted = 0;

  // Pass 1: 单条截断——超过窗口 50% 的工具结果做 Head/Tail 分割
  const result: ModelMessage[] = messages.map((message): ModelMessage => {
    if (message.role !== 'tool') return message;

    let messageChanged = false;
    const newContent = message.content.map((part) => {
      if (part.type !== 'tool-result') return part;

      const output = outputToText(part.output);
      if (output.length <= config.maxSingleResult) return part;

      truncated++;
      messageChanged = true;
      const maxChars = config.maxSingleResult;
      const head = output.slice(0, Math.floor(maxChars * 0.6));
      const tail = output.slice(-Math.floor(maxChars * 0.4));
      return {
        ...part,
        output: {
          type: 'text' as const,
          value: `${head}\n\n[truncated: ${output.length} → ${maxChars} chars]\n\n${tail}`,
        },
      };
    });

    return messageChanged ? { ...message, content: newContent } : message;
  });

  // Pass 2: 总量预算——如果总字符数还超 75%，从最老的 tool result 开始清理
  let totalChars = result.reduce(
    (sum, message) => sum + countStringChars(message.content),
    0,
  );

  if (totalChars > config.contextBudgetChars) {
    for (let index = 0; index < result.length && totalChars > config.contextBudgetChars; index++) {
      const message = result[index];
      if (message.role !== 'tool') continue;

      let removedChars = 0;
      let replacementChars = 0;
      let messageChanged = false;
      const content = message.content.map((part) => {
        if (part.type !== 'tool-result') return part;

        const output = outputToText(part.output);
        const replacement = `[compacted: ${part.toolName || 'unknown'} output removed to free context]`;
        removedChars += output.length;
        replacementChars += replacement.length;
        messageChanged = true;
        return {
          ...part,
          output: { type: 'text' as const, value: replacement },
        };
      });

      if (!messageChanged) continue;
      result[index] = { ...message, content };
      totalChars -= removedChars - replacementChars;
      compacted++;
    }
  }

  return { messages: result, truncated, compacted };
}

export function ttlPrune(
  messages: ModelMessage[],
  timestamps: Map<number, number>,  // 消息索引 → 创建时间戳
  config: TTLPruneConfig = {
    softTTLMs: 5 * 60_000,
    hardTTLMs: 10 * 60_000,
    keepHeadTail: 1500,
  },
): PruneResult {
  const now = Date.now();
  let softPruned = 0;
  let hardPruned = 0;
  const keepHeadTail = config.keepHeadTail ?? 1500;

  const result = messages.map((message, index): ModelMessage => {
    // 只修剪 tool 结果，user/assistant 消息永不修剪
    if (message.role !== 'tool') return message;

    const age = now - (timestamps.get(index) || now);

    // 保留错误经验——失败的工具结果永不修剪
    const outputText = message.content
      .filter((part) => part.type === 'tool-result')
      .map((part) => outputToText(part.output))
      .join('');
    if (/error|失败|不存在|denied|timeout/i.test(outputText)) return message;

    if (age >= config.hardTTLMs) {
      let messageChanged = false;
      const content = message.content.map((part) => {
        if (part.type !== 'tool-result') return part;
        messageChanged = true;
        return {
          ...part,
          output: {
            type: 'text' as const,
            value: `[tool result expired: ${part.toolName || 'unknown'}]`,
          },
        };
      });
      if (messageChanged) {
        hardPruned++;
        return { ...message, content };
      }
      return message;
    }

    if (age >= config.softTTLMs) {
      const softResult = softPruneMessage(message, keepHeadTail);
      if (softResult.pruned) softPruned++;
      return softResult.message;
    }

    return message;
  });

  return { messages: result, softPruned, hardPruned };
}

export function applyDefense(
  messages: ModelMessage[],
  timestamps: Map<number, number>,
): DefenseResult {
  const truncation = truncateToolResults(messages);
  const pruning = ttlPrune(truncation.messages, timestamps);

  return {
    messages: pruning.messages,
    truncated: truncation.truncated,
    compacted: truncation.compacted,
    softPruned: pruning.softPruned,
    hardPruned: pruning.hardPruned,
    tokenEstimate: estimateMessageTokens(pruning.messages),
  };
}
