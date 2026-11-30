import { env } from 'cloudflare:test';
import { describe, it, expect } from 'vitest';

function freshUser() {
  const id = env.MEMORY_DO.idFromName('vec-' + crypto.randomUUID());
  return env.MEMORY_DO.get(id);
}

describe('in-DO cosine search', () => {
  it('ranks the most similar embedded observation first', async () => {
    const u = freshUser();
    // Synthetic 4-dim vectors (not pre-normalized — the DO normalizes on store).
    await u.addObservation('aligned with query', ['world'], 'direct', [0.9, 0.1, 0, 0]);
    await u.addObservation('orthogonal', ['world'], 'direct', [0, 1, 0, 0]);
    await u.addObservation('off-axis', ['world'], 'direct', [0.2, 0, 0.9, 0]);

    const hits = await u.searchObservations([1, 0, 0, 0], 10, 0); // pure similarity
    expect(hits[0]!.text).toBe('aligned with query');
    expect(hits.length).toBe(3);
    // scores ascend (lower = closer)
    expect(hits[0]!.score).toBeLessThanOrEqual(hits[1]!.score);
    expect(hits[1]!.score).toBeLessThanOrEqual(hits[2]!.score);
  });

  it('excludes observations that have no embedding', async () => {
    const u = freshUser();
    await u.addObservation('embedded', ['world'], 'direct', [1, 0, 0, 0]);
    await u.addObservation('not embedded', ['world']); // no vector
    const hits = await u.searchObservations([1, 0, 0, 0], 10, 0);
    expect(hits.map(h => h.text)).toEqual(['embedded']);
  });

  it('idsMissingEmbedding finds the un-embedded ones for backfill', async () => {
    const u = freshUser();
    await u.addObservation('has vector', ['world'], 'direct', [1, 0, 0, 0]);
    await u.addObservation('needs vector', ['world']);
    const missing = await u.idsMissingEmbedding();
    expect(missing.map(m => m.text)).toEqual(['needs vector']);
  });

  it('can backfill an embedding after the fact', async () => {
    const u = freshUser();
    const res = await u.addObservation('backfill me', ['world']);
    expect(res.ok).toBe(true);
    if (res.ok) {
      await u.setObservationEmbedding(res.id, [1, 0, 0, 0]);
      const hits = await u.searchObservations([1, 0, 0, 0], 10, 0);
      expect(hits.map(h => h.text)).toContain('backfill me');
    }
  });
});

describe('recall weights (2026-11-30)', () => {
  const DAY = 86_400_000;
  it('at the default recency an exact match from months ago beats a loose one from today; at 0.3 it did not', async () => {
    const u = freshUser();
    const now = Date.now();
    await u.bulkLoad([], [
      { text: 'exact, from June', timestamp: now - 170 * DAY, models: ['world'], embedding: [1, 0, 0, 0] },
      { text: 'loose, from today', timestamp: now, models: ['world'], embedding: [0.8, 0.6, 0, 0] },
    ]);
    expect((await u.searchObservations([1, 0, 0, 0], 2, 0.3))[0]!.text).toBe('loose, from today');
    expect((await u.searchObservations([1, 0, 0, 0], 2, 0.05))[0]!.text).toBe('exact, from June');
    expect((await u.searchObservations([1, 0, 0, 0], 2, 0))[0]!.text).toBe('exact, from June');
  });

  it('summaryBoost lifts summaries over equally close notes', async () => {
    const u = freshUser();
    await u.enableStubSynthesis('ok');
    const r = await u.addObservation('a raw note', ['world'], 'direct', [0.8, 0.6, 0, 0]);
    const m = (await u.getModel('world'))!;
    const sid = await u.insertSummary(m.id, { tier: 0, text: 'an arc', startTimestamp: Date.now(), endTimestamp: Date.now(), sourceCount: 1 }, [{ type: 'observation', id: (r as { id: string }).id }]);
    await u.setSummaryEmbedding(sid, [0.75, 0.66, 0, 0]);
    expect((await u.searchObservations([1, 0, 0, 0], 2, 0, true, undefined, 0))[0]!.text).toBe('a raw note');
    expect((await u.searchObservations([1, 0, 0, 0], 2, 0, true, undefined, 0.5))[0]!.text).toBe('an arc');
  });

  it("another agent's self summaries stay out of recall", async () => {
    const u = freshUser();
    await u.enableStubSynthesis('ok');
    await u.ensureSelfModel('coder');
    const r = await u.addObservation('a coder self note', ['self:coder'], 'direct', [1, 0, 0, 0]);
    const m = (await u.getModel('self:coder'))!;
    const sid = await u.insertSummary(m.id, { tier: 0, text: 'old coder self arc', startTimestamp: Date.now(), endTimestamp: Date.now(), sourceCount: 1 }, [{ type: 'observation', id: (r as { id: string }).id }]);
    await u.setSummaryEmbedding(sid, [1, 0, 0, 0]);
    const reader = (await u.searchObservations([1, 0, 0, 0], 10, 0, true, 'reader')).map(h => h.text);
    expect(reader).not.toContain('old coder self arc');
    expect(reader).not.toContain('a coder self note');
    const coder = (await u.searchObservations([1, 0, 0, 0], 10, 0, true, 'coder')).map(h => h.text);
    expect(coder).toContain('old coder self arc');
  });
});
