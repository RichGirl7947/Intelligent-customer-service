import { describe, expect, it, vi } from 'vitest';
import { HookPipeline } from '../src/security/hooks.js';

describe('HookPipeline', () => {
  it('passes modified input through the pre-hook pipeline', async () => {
    const pipeline = new HookPipeline();
    pipeline.registerPre('add-one', (_tool, input) => ({
      action: 'modify',
      modifiedInput: { value: (input as { value: number }).value + 1 },
    }));
    pipeline.registerPre('double', (_tool, input) => ({
      action: 'modify',
      modifiedInput: { value: (input as { value: number }).value * 2 },
    }));

    await expect(pipeline.runPre('calculator', { value: 2 })).resolves.toEqual({
      action: 'modify',
      modifiedInput: { value: 6 },
    });
  });

  it('stops pre hooks after a block', async () => {
    const pipeline = new HookPipeline();
    const lateHook = vi.fn(() => ({ action: 'allow' as const }));
    pipeline.registerPre('guard', () => ({ action: 'block', reason: 'denied' }));
    pipeline.registerPre('late-hook', lateHook);

    const result = await pipeline.runPre('bash', {});

    expect(result).toEqual({ action: 'block', reason: 'denied' });
    expect(lateHook).not.toHaveBeenCalled();
  });

  it('isolates hook errors and continues the pipeline', async () => {
    const pipeline = new HookPipeline();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    pipeline.registerPre('broken', () => {
      throw new Error('hook failed');
    });
    pipeline.registerPre('healthy', () => ({
      action: 'modify',
      modifiedInput: { ok: true },
    }));

    const result = await pipeline.runPre('demo', {});

    expect(result.modifiedInput).toEqual({ ok: true });
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('hook failed'));
    errorSpy.mockRestore();
  });

  it('passes modified output through post hooks', async () => {
    const pipeline = new HookPipeline();
    pipeline.registerPost('first', (_tool, _input, output) => ({
      action: 'modify',
      modifiedOutput: `${output}-first`,
    }));
    pipeline.registerPost('second', (_tool, _input, output) => ({
      action: 'modify',
      modifiedOutput: `${output}-second`,
    }));

    const result = await pipeline.runPost('demo', {}, 'start');

    expect(result.modifiedOutput).toBe('start-first-second');
    expect(pipeline.list()).toEqual({
      pre: [],
      post: ['first', 'second'],
    });
  });
});
