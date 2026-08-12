import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

export interface ModelPricing {
  input: number;       // $/1M tokens (cache miss)
  output: number;
  cacheWrite: number;
  cacheRead: number;
}

export interface StepUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export interface StepRecord extends StepUsage {
  ts: number;
  model: string;
  cost: number;
}

export interface UsageTotals extends StepUsage {
  steps: number;
  cost: number;
  baselineCost: number;
  savedCost: number;
}

export const PRICE_TABLE: Record<string, ModelPricing> = {
  'claude-sonnet-4-7': { input: 3.00,  output: 15.00, cacheWrite: 3.75,  cacheRead: 0.30 },
  'claude-haiku-4-5':  { input: 1.00,  output: 5.00,  cacheWrite: 1.25,  cacheRead: 0.10 },
  'gpt-5':             { input: 5.00,  output: 15.00, cacheWrite: 5.00,  cacheRead: 1.25 },
  'deepseek-v3-2':     { input: 0.27,  output: 1.10,  cacheWrite: 0.27,  cacheRead: 0.027 },
  'qwen3-6-plus':      { input: 0.40,  output: 1.20,  cacheWrite: 0.40,  cacheRead: 0.04 },
  'mock-model':        { input: 1.00,  output: 5.00,  cacheWrite: 1.25,  cacheRead: 0.10 },
};

export function computeCost(model: string, usage: StepUsage): number {
  const pricing = PRICE_TABLE[model];
  if (!pricing) return 0;

  return (
    usage.inputTokens * pricing.input
    + usage.outputTokens * pricing.output
    + usage.cacheWriteTokens * pricing.cacheWrite
    + usage.cacheReadTokens * pricing.cacheRead
  ) / 1_000_000;
}

function computeBaselineCost(model: string, usage: StepUsage): number {
  const pricing = PRICE_TABLE[model];
  if (!pricing) return 0;

  const allInputTokens = usage.inputTokens
    + usage.cacheReadTokens
    + usage.cacheWriteTokens;

  return (
    allInputTokens * pricing.input
    + usage.outputTokens * pricing.output
  ) / 1_000_000;
}

export class UsageTracker {
  private steps: StepRecord[] = [];
  private jsonlPath?: string;

  constructor(jsonlPath?: string) {
    if (jsonlPath) {
      this.jsonlPath = resolve(jsonlPath);
      mkdirSync(dirname(this.jsonlPath), { recursive: true });
    }
  }

  record(model: string, usage: StepUsage): StepRecord {
    const cost = computeCost(model, usage);
    const record: StepRecord = {
      ts: Date.now(),
      model,
      cost,
      ...usage,
    };

    this.steps.push(record);
    if (this.jsonlPath) {
      appendFileSync(this.jsonlPath, `${JSON.stringify(record)}\n`, 'utf8');
    }

    return record;
  }

  totals(): UsageTotals {
    const totals: UsageTotals = {
      steps: this.steps.length,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      cost: 0,
      baselineCost: 0,
      savedCost: 0,
    };

    for (const step of this.steps) {
      totals.inputTokens += step.inputTokens;
      totals.outputTokens += step.outputTokens;
      totals.cacheReadTokens += step.cacheReadTokens;
      totals.cacheWriteTokens += step.cacheWriteTokens;
      totals.cost += step.cost;
      totals.baselineCost += computeBaselineCost(step.model, step);
    }

    totals.savedCost = totals.baselineCost - totals.cost;
    return totals;
  }
}

export type ContextSliceKind = 'system' | 'tools' | 'messages' | 'free' | 'buffer';

export interface ContextSlice {
  kind: ContextSliceKind;
  tokens: number;
}

export interface ContextSnapshot {
  /** 模型上下文窗口大小；默认按 1M Token 渲染。 */
  windowTokens?: number;
  /** 切片会按照数组中的顺序从左到右、从上到下填充。 */
  slices: ContextSlice[];
}

const MATRIX_SIDE = 16;
const MATRIX_CELLS = MATRIX_SIDE * MATRIX_SIDE;
const DEFAULT_CONTEXT_WINDOW = 1_000_000;
const RESET_COLOR = '\x1b[0m';

const CONTEXT_CELL: Record<ContextSliceKind, string> = {
  system: '\x1b[34m●\x1b[0m',
  tools: '\x1b[36m●\x1b[0m',
  messages: '\x1b[32m●\x1b[0m',
  free: '\x1b[2m○\x1b[0m',
  buffer: '\x1b[33m▢\x1b[0m',
};

/**
 * 将上下文窗口渲染成 16×16 终端矩阵。
 * 每格在默认 1M 窗口下约代表 3,906 Token。
 */
export function renderContextMatrix(snapshot: ContextSnapshot): string {
  const windowTokens = Number.isFinite(snapshot.windowTokens)
    && (snapshot.windowTokens ?? 0) > 0
    ? snapshot.windowTokens!
    : DEFAULT_CONTEXT_WINDOW;

  const cells: string[] = [];
  let cumulativeTokens = 0;
  let filledCells = 0;

  for (const slice of snapshot.slices) {
    const tokens = Number.isFinite(slice.tokens) ? Math.max(0, slice.tokens) : 0;
    cumulativeTokens = Math.min(windowTokens, cumulativeTokens + tokens);

    // 按累计边界取整，确保所有切片合计始终不会超过 256 格。
    const targetCells = Math.min(
      MATRIX_CELLS,
      Math.round(cumulativeTokens / windowTokens * MATRIX_CELLS),
    );
    while (filledCells < targetCells) {
      cells.push(CONTEXT_CELL[slice.kind]);
      filledCells++;
    }

    if (filledCells === MATRIX_CELLS) break;
  }

  // 快照未显式提供完整 free 区域时，剩余格子自动显示为空闲。
  while (cells.length < MATRIX_CELLS) cells.push(CONTEXT_CELL.free);

  const rows: string[] = [];
  for (let row = 0; row < MATRIX_SIDE; row++) {
    rows.push(cells.slice(row * MATRIX_SIDE, (row + 1) * MATRIX_SIDE).join(' '));
  }

  const tokensPerCell = Math.round(windowTokens / MATRIX_CELLS);
  const legend = [
    `${CONTEXT_CELL.system} system`,
    `${CONTEXT_CELL.tools} tools`,
    `${CONTEXT_CELL.messages} messages`,
    `${CONTEXT_CELL.free} free`,
    `${CONTEXT_CELL.buffer} buffer`,
  ].join('  ');

  return `${rows.join('\n')}\n${RESET_COLOR}${legend}\n≈ ${tokensPerCell.toLocaleString('en-US')} tokens/cell`;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null
    ? value as Record<string, unknown>
    : undefined;
}

function asTokenCount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(0, value)
    : undefined;
}

export function normalizeUsage(usage: any): StepUsage {
  const source = asRecord(usage);
  if (!source) {
    return { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
  }

  const legacyInput = asRecord(source.inputTokens);
  const legacyOutput = asRecord(source.outputTokens);
  const inputDetails = asRecord(source.inputTokenDetails);
  const providerMetadata = asRecord(source.providerMetadata);
  const openaiMetadata = asRecord(providerMetadata?.openai);
  const anthropicMetadata = asRecord(providerMetadata?.anthropic);

  const inputTotal = asTokenCount(source.inputTokens)
    ?? asTokenCount(legacyInput?.total)
    ?? 0;
  const outputTokens = asTokenCount(source.outputTokens)
    ?? asTokenCount(legacyOutput?.total)
    ?? 0;

  const cacheReadTokens = asTokenCount(source.cachedInputTokens)
    ?? asTokenCount(openaiMetadata?.cachedTokens)
    ?? asTokenCount(inputDetails?.cacheReadTokens)
    ?? asTokenCount(legacyInput?.cacheRead)
    ?? asTokenCount(source.cacheReadTokens)
    ?? 0;
  const cacheWriteTokens = asTokenCount(source.cacheCreationInputTokens)
    ?? asTokenCount(anthropicMetadata?.cacheCreationInputTokens)
    ?? asTokenCount(inputDetails?.cacheWriteTokens)
    ?? asTokenCount(legacyInput?.cacheWrite)
    ?? asTokenCount(source.cacheWriteTokens)
    ?? 0;

  const explicitNoCache = asTokenCount(inputDetails?.noCacheTokens)
    ?? asTokenCount(legacyInput?.noCache);
  let inputTokens = explicitNoCache ?? inputTotal;

  // OpenAI 将缓存命中包含在 inputTokens 中；明确给出非缓存数时则无需再减。
  if (explicitNoCache === undefined && cacheReadTokens && inputTokens >= cacheReadTokens) {
    inputTokens -= cacheReadTokens;
  }

  return {
    inputTokens: Math.max(0, inputTokens),
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
  };
}
