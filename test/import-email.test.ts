import { describe, it, expect } from 'vitest';
import { doneMail } from '../src/import/email.js';
import { assistantId, connectSteps } from '../src/import/assistants.js';

describe('the done email', () => {
  it('puts the assistant they are moving to first, and the one they left as an option', () => {
    const m = doneMail(268, { from: 'claude', to: 'chatgpt' });
    expect(m.text).toContain('add Pyramid to ChatGPT, so it starts out knowing what you told Claude');
    expect(m.text).toContain("If you'd like to keep using Claude too");
    expect(m.text.indexOf('ChatGPT: ')).toBeLessThan(m.text.indexOf('Claude: '));
    expect(m.text).not.toContain('Grok: '); // only the two assistants in the move
    expect(m.html).toContain('268');
  });

  it('lists every assistant when it does not know where they are going', () => {
    const m = doneMail(5, { from: 'claude' });
    for (const n of ['ChatGPT', 'Grok', 'Gemini', 'Claude']) expect(m.text).toContain(`${n}: `);
    expect(m.text.indexOf('Claude: ')).toBeGreaterThan(m.text.indexOf('Gemini: ')); // the old one last
  });
});

describe('assistants', () => {
  it('accepts only known ids', () => {
    expect(assistantId('chatgpt')).toBe('chatgpt');
    expect(assistantId('<script>')).toBeUndefined();
    expect(connectSteps({ to: 'gemini', from: 'grok' }).map((s) => s.id)).toEqual(['gemini', 'claude', 'chatgpt', 'grok']);
  });
});
