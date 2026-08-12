import { describe, expect, it, vi } from 'vitest';
import { HookPipeline } from '../src/security/hooks.js';
import {
  ToolRegistry,
  truncateResult,
  type ToolDefinition,
} from '../src/tools/registry.js';

function tool(name: string, execute?: ToolDefinition['execute']): ToolDefinition {
  return {
    name,
    description: `Tool ${name}`,
    parameters: { type: 'object', properties: {} },
    execute: execute ?? (async () => `${name}:ok`),
  };
}

describe('ToolRegistry', () => {
  it('filters active tools by role', () => {
    const registry = new ToolRegistry();
    registry.register(tool('list_my_orders'), tool('request_refund'), tool('write_file'), tool('bash'));

    registry.setRole('guest');
    expect(registry.getActiveTools().map(item => item.name)).toEqual([
      'list_my_orders',
      'request_refund',
    ]);

    registry.setRole('collaborator');
    expect(registry.getActiveTools().map(item => item.name)).toEqual([
      'list_my_orders',
      'request_refund',
      'write_file',
    ]);
  });

  it('activates deferred tools only after discovery', () => {
    const registry = new ToolRegistry();
    registry.register({ ...tool('deferred'), shouldDefer: true });

    expect(registry.getActiveTools()).toHaveLength(0);
    expect(registry.searchTools('deferred')).toHaveLength(1);
    expect(registry.getActiveTools().map(item => item.name)).toEqual(['deferred']);
  });

  it('applies pre and post hooks around tool execution', async () => {
    const registry = new ToolRegistry();
    const pipeline = new HookPipeline();
    pipeline.registerPre('rewrite', () => ({
      action: 'modify',
      modifiedInput: { value: 42 },
    }));
    pipeline.registerPost('decorate', (_name, _input, output) => ({
      action: 'modify',
      modifiedOutput: `[checked] ${output}`,
    }));
    registry.setHookPipeline(pipeline);
    registry.register(tool('demo', async input => `value=${input.value}`));

    const result = await registry.toAISDKFormat().demo.execute({ value: 1 });

    expect(result).toBe('[checked] value=42');
  });

  it('does not execute a tool blocked by a pre hook', async () => {
    const execute = vi.fn(async () => 'unexpected');
    const registry = new ToolRegistry();
    const pipeline = new HookPipeline();
    pipeline.registerPre('deny', () => ({ action: 'block', reason: 'policy' }));
    registry.setHookPipeline(pipeline);
    registry.register(tool('demo', execute));

    const result = await registry.toAISDKFormat().demo.execute({});

    expect(result).toBe('[Hook 拦截] policy');
    expect(execute).not.toHaveBeenCalled();
  });

  it('rejects dangerous bash commands before execution', async () => {
    const execute = vi.fn(async () => 'unexpected');
    const registry = new ToolRegistry();
    registry.register(tool('bash', execute));

    const result = await registry.toAISDKFormat().bash.execute({
      command: 'rm -rf build',
    });

    expect(result).toContain('[拒绝执行]');
    expect(result).toContain('强制删除文件');
    expect(execute).not.toHaveBeenCalled();
  });

  it('keeps the head and tail when truncating results', () => {
    const result = truncateResult('0123456789', 6);
    expect(result).toContain('012');
    expect(result).toContain('789');
    expect(result).toContain('省略 4 字符');
  });
});
