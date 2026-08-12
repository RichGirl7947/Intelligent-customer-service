import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  UsageTracker,
  computeCost,
  normalizeUsage,
  renderContextMatrix,
} from '../src/usage-tracker.js';

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe('usage normalization', () => {
  it('subtracts OpenAI cached tokens from total input', () => {
    expect(normalizeUsage({
      inputTokens: 100,
      outputTokens: 20,
      cachedInputTokens: 30,
    })).toEqual({
      inputTokens: 70,
      outputTokens: 20,
      cacheReadTokens: 30,
      cacheWriteTokens: 0,
    });
  });

  it('reads Anthropic cache writes without changing normal input', () => {
    expect(normalizeUsage({
      inputTokens: 100,
      outputTokens: 20,
      cacheCreationInputTokens: 40,
    })).toEqual({
      inputTokens: 100,
      outputTokens: 20,
      cacheReadTokens: 0,
      cacheWriteTokens: 40,
    });
  });
});

describe('UsageTracker', () => {
  it('computes actual, baseline and saved cost', () => {
    const usage = {
      inputTokens: 1_000,
      outputTokens: 100,
      cacheReadTokens: 1_000,
      cacheWriteTokens: 0,
    };
    const tracker = new UsageTracker();

    expect(computeCost('mock-model', usage)).toBeCloseTo(0.0016);
    tracker.record('mock-model', usage);

    expect(tracker.totals()).toMatchObject({
      steps: 1,
      inputTokens: 1_000,
      outputTokens: 100,
      cacheReadTokens: 1_000,
      cost: expect.closeTo(0.0016),
      baselineCost: expect.closeTo(0.0025),
      savedCost: expect.closeTo(0.0009),
    });
  });

  it('appends one JSON object per line when persistence is enabled', () => {
    const directory = mkdtempSync(join(tmpdir(), 'super-agent-usage-'));
    temporaryDirectories.push(directory);
    const logPath = join(directory, 'usage.jsonl');
    const tracker = new UsageTracker(logPath);

    tracker.record('mock-model', {
      inputTokens: 10,
      outputTokens: 5,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    });
    tracker.record('mock-model', {
      inputTokens: 20,
      outputTokens: 10,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    });

    const lines = readFileSync(logPath, 'utf8').trim().split('\n');
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[0])).toMatchObject({ model: 'mock-model', inputTokens: 10 });
  });

  it('renders a strict 16 by 16 context matrix', () => {
    const rendered = renderContextMatrix({
      slices: [
        { kind: 'system', tokens: 100_000 },
        { kind: 'tools', tokens: 100_000 },
        { kind: 'messages', tokens: 300_000 },
        { kind: 'free', tokens: 400_000 },
        { kind: 'buffer', tokens: 100_000 },
      ],
    });
    const plain = rendered.replace(/\u001b\[[0-9;]*m/g, '');
    const rows = plain.split('\n').slice(0, 16);

    expect(rows).toHaveLength(16);
    expect(rows.every(row => row.split(' ').length === 16)).toBe(true);
  });
});
