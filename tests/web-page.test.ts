import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('customer service web console', () => {
  const html = readFileSync(resolve('app/index.html'), 'utf8');
  const script = readFileSync(resolve('app/script.js'), 'utf8');

  it('contains the interview dashboard and chat workspace', () => {
    expect(html).toContain('智能客服工作台');
    expect(html).toContain('id="chat-messages"');
    expect(html).toContain('id="order-list"');
    expect(html).toContain('id="trace-list"');
  });

  it('connects the page to business APIs', () => {
    expect(script).toContain("fetch('/api/bootstrap')");
    expect(script).toContain("fetch('/api/chat'");
  });
});
