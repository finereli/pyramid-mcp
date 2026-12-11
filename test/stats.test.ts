import { env } from 'cloudflare:test';
import { describe, it, expect } from 'vitest';

const fresh = () => env.STATS_DO!.get(env.STATS_DO!.idFromName('stats-' + crypto.randomUUID()));

describe('StatsDO', () => {
  it('counts visits per page and source, and signups per day', async () => {
    const s = fresh();
    await s.visit('/', 'direct');
    await s.visit('/', 'whatsapp.finereli.com');
    await s.visit('/', 'whatsapp.finereli.com');
    await s.visit('/five-layers', 'internal');
    expect(await s.signup()).toBe(1);
    expect(await s.signup()).toBe(2);
    const sum = await s.summary(7);
    expect(sum.visits).toEqual({ landing: 3, article: 1 });
    expect(sum.signups).toBe(2);
    expect(sum.signupsAllTime).toBe(2);
    expect(sum.sources[0]).toEqual({ source: 'whatsapp.finereli.com', n: 2 });
    expect(sum.perDay).toHaveLength(1);
    expect(sum.perDay[0]!.signups).toBe(2);
  });

  it('a tenth signup without email configured still counts', async () => {
    const s = fresh();
    for (let i = 0; i < 9; i++) await s.signup();
    expect(await s.signup()).toBe(10);
  });
});

describe('a new pyramid counts as a signup', () => {
  it('sealing an empty pyramid adds one; opening it again does not', async () => {
    const stats = env.STATS_DO!.get(env.STATS_DO!.idFromName('global'));
    const before = (await stats.summary(1)).signupsAllTime;
    const u = env.MEMORY_DO.get(env.MEMORY_DO.idFromName('user-' + crypto.randomUUID()));
    const key = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    expect(await u.unlock(key)).toBe('ok');
    await new Promise((r) => setTimeout(r, 200));
    expect((await stats.summary(1)).signupsAllTime).toBe(before + 1);
    expect(await u.unlock(key)).toBe('ok');
    await new Promise((r) => setTimeout(r, 200));
    expect((await stats.summary(1)).signupsAllTime).toBe(before + 1);
  });
});

describe('email addresses', () => {
  it('keeps one current address per person', async () => {
    const s = fresh();
    await s.remember('sub-1', 'a@example.com');
    await s.remember('sub-2', 'b@example.com');
    await s.remember('sub-1', 'a2@example.com');
    const list = await s.emails();
    expect(list.map((p) => p.email)).toEqual(['a2@example.com', 'b@example.com']);
  });
});
