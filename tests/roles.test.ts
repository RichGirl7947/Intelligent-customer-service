import { describe, expect, it } from 'vitest';
import { canUseTool, filterToolsForRole } from '../src/security/roles.js';

describe('role-based tool access', () => {
  it('allows owners to use every tool', () => {
    expect(canUseTool('owner', 'bash')).toBe(true);
    expect(canUseTool('owner', 'unknown_tool')).toBe(true);
  });

  it('blocks bash for collaborators', () => {
    expect(canUseTool('collaborator', 'bash')).toBe(false);
    expect(canUseTool('collaborator', 'write_file')).toBe(true);
  });

  it('exposes only the guest allowlist', () => {
    expect(filterToolsForRole(
      ['list_my_orders', 'request_refund', 'write_file', 'bash', 'rag_search'],
      'guest',
    )).toEqual(['list_my_orders', 'request_refund', 'rag_search']);
  });
});
