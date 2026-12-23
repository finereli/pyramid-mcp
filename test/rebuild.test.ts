import { env } from 'cloudflare:test';
import { describe, it, expect } from 'vitest';

const newKey = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

describe('rebuilding summaries in place', () => {
  it('shows the old summaries until the new ones are built, then drops them', async () => {
    const u = env.MEMORY_DO.get(env.MEMORY_DO.idFromName('rebuild-' + crypto.randomUUID()));
    await u.unlock(newKey());
    await u.enableStubSynthesis();
    await u.createModel('alpha', 'one topic');
    await u.createModel('beta', 'another topic');
    for (let i = 0; i < 30; i++) {
      await u.addObservation(`Alpha note ${i} ${crypto.randomUUID()}`, ['alpha']);
      await u.addObservation(`Beta note ${i} ${crypto.randomUUID()}`, ['beta']);
    }
    await u.advanceAll();
    const alpha = (await u.getModel('alpha'))!;
    const before = (await u.listViewForModel(alpha.id)).summaries.map(s => s.id);
    expect(before.length).toBeGreaterThan(0);

    await u.startRebuild();
    // Nothing new yet: the old summaries still show.
    const mid = (await u.listViewForModel(alpha.id)).summaries.map(s => s.id);
    expect(mid).toEqual(expect.arrayContaining(before));

    // Both models advance together, and each drops its old summaries once done.
    const r = await u.advanceAll({ perModelCalls: 100, concurrency: 4 });
    expect(r.remaining).toBe(false);
    expect(r.perModel.alpha?.tier0).toBeGreaterThan(0);
    expect(r.perModel.beta?.tier0).toBeGreaterThan(0);
    const after = (await u.listViewForModel(alpha.id)).summaries.map(s => s.id);
    expect(after.length).toBeGreaterThan(0);
    expect(after.some(id => before.includes(id))).toBe(false);
  });
});
