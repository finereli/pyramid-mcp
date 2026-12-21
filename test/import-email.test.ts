import { describe, it, expect } from 'vitest';
import { doneMail } from '../src/import/email.js';
import { assistantId, connectSteps } from '../src/import/assistants.js';

describe('the done email', () => {
  it('puts the assistant they are moving to first, and the one they left as an option', () => {
    const m = doneMail(268, { from: 'claude', to: 'chatgpt' });
    expect(m.text).toContain('add Pyramid to ChatGPT, so it starts out knowing what you told Claude');
    expect(m.text).toContain("If you'd like to keep using Claude too");
    expect(m.text.indexOf('ChatGPT:\n')).toBeLessThan(m.text.indexOf('Claude:\n'));
    expect(m.text).toContain('Name it Pyramid, and under Connection enter https://pyramid.finereli.com/mcp');
    expect(m.text).not.toContain('Grok:'); // only the two assistants in the move
    expect(m.html).toContain('268');
  });

  it('lists every assistant when it does not know where they are going', () => {
    const m = doneMail(5, { from: 'claude' });
    for (const n of ['ChatGPT', 'Grok', 'Claude']) expect(m.text).toContain(`${n}:\n`);
    expect(m.text.indexOf('Claude:\n')).toBeGreaterThan(m.text.indexOf('Grok:\n')); // the old one last
  });
});

describe('assistants', () => {
  it('accepts only known ids', () => {
    expect(assistantId('chatgpt')).toBe('chatgpt');
    expect(assistantId('<script>')).toBeUndefined();
    expect(connectSteps({ to: 'grok', from: 'claude' }).map((s) => s.id)).toEqual(['grok', 'claude']);
    expect(connectSteps({ from: 'claude' }).map((s) => s.id)).toEqual(['chatgpt', 'grok', 'claude']);
    expect(assistantId('gemini')).toBe('gemini');
    expect(assistantId('other')).toBeUndefined(); // not something you move to
  });
});
