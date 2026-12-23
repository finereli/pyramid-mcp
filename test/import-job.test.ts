import { env, runDurableObjectAlarm } from 'cloudflare:test';
import { describe, it, expect } from 'vitest';
import { parseNotes } from '../src/import/steps.js';

const day = (d: number) => Date.UTC(2026, 8, 1) + d * 86_400_000;
const conv = (id: string, d: number, text = 'We talked about the Lisbon trip with Maya.') => ({
  id, source: 'chatgpt' as const, title: `Chat ${id}`, startedAt: day(d), endedAt: day(d) + 60_000,
  messages: [{ role: 'user' as const, text, at: day(d) }, { role: 'assistant' as const, text: 'Noted.', at: day(d) + 60_000 }],
});

/** Run alarms until the import stops running (the scheduled alarm may also fire on its own). */
async function finish(stub: DurableObjectStub<import('../src/memory-do.js').MemoryDO>) {
  const until = Date.now() + 15_000;
  while ((await stub.importStatus()).state === 'running' && Date.now() < until) {
    await runDurableObjectAlarm(stub);
    await new Promise((r) => setTimeout(r, 20));
  }
}

describe('import job', () => {
  it('turns staged conversations into notes with their original dates, then finishes', async () => {
    const stub = env.MEMORY_DO.get(env.MEMORY_DO.idFromName('import-' + crypto.randomUUID()));
    await stub.enableStubSynthesis();
    const r = await stub.stageImport({ digest: [conv('a', 0), conv('b', 10)], replay: [conv('c', 40)] });
    expect(r).toEqual({ ok: true, conversations: 3, windows: 3 });
    expect((await stub.importStatus()).reading).toBe(day(0) + 60_000); // the oldest comes first
    await finish(stub);
    const st = await stub.importStatus();
    expect(st.state).toBe('done');
    expect(st.active?.work).toBeGreaterThan(0); // timed by the steps that ran, so pauses don't count
    expect(st.active?.whole).toBe(true);
    expect(st.notes).toBe(0); // done rows are cleared when the import finishes
    const model = (await stub.listModels()).find((m) => m.name === 'imported-topic');
    expect(model).toBeTruthy();
    const notes = await stub.listObservationsForModel(model!.id);
    expect(notes.map((n) => n.timestamp).sort()).toEqual([day(0) + 60_000, day(10) + 60_000, day(40) + 60_000]);
  });

  it('refuses a memory that already has summaries', async () => {
    const stub = env.MEMORY_DO.get(env.MEMORY_DO.idFromName('import-' + crypto.randomUUID()));
    await stub.enableStubSynthesis();
    const notes = Array.from({ length: 40 }, (_, i) => ({ text: `Note number ${i} about the person.`, timestamp: day(i), models: ['user'] }));
    await stub.bulkLoad([], notes);
    await stub.advanceAll({ maxCalls: 5 });
    const again = await stub.stageImport({ digest: [conv('z', 100)], replay: [] });
    expect(again.ok).toBe(false);
  });
});

describe('parseNotes', () => {
  it('reads fenced JSON, keeps known and new topics, defaults to user, drops junk', () => {
    const raw = 'Here you go:\n```json\n{"notes":[{"text":"Eli wants to move to Portugal in December.","models":["travel","nonsense"]},{"text":"short"},{"text":"Maya changed jobs in the spring.","models":[]}],"new_models":[{"name":"travel","description":"Trips and moves"},{"name":"Bad Name!","description":"x"},{"name":"self","description":"no"}]}\n```';
    const { notes, newModels } = parseNotes(raw, new Set(['user', 'world']));
    expect(newModels).toEqual([{ name: 'travel', description: 'Trips and moves' }]);
    expect(notes).toEqual([
      { text: 'Eli wants to move to Portugal in December.', models: ['travel'] },
      { text: 'Maya changed jobs in the spring.', models: ['user'] },
    ]);
    expect(parseNotes('not json', new Set()).notes).toEqual([]);
  });
});

describe('recall falls back on imported conversations', () => {
  it('returns the original words of an imported conversation', async () => {
    const stub = env.MEMORY_DO.get(env.MEMORY_DO.idFromName('import-' + crypto.randomUUID()));
    await stub.enableStubSynthesis();
    await stub.stageImport({ digest: [conv('q', 0, 'The sourdough starter needs feeding with rye flour every twelve hours, says my baker friend Ilse.')], replay: [] });
    await finish(stub);
    const qv = await stub.embed('how often to feed the sourdough starter with rye flour');
    const hits = await stub.searchImportChunks(qv, 2, 0.3);
    expect(hits[0]?.text).toContain('Ilse');
  });
});

describe('import into a sealed memory', () => {
  it('runs past the first summaries (their topic names are sealed too)', { timeout: 150_000 }, async () => {
    const stub = env.MEMORY_DO.get(env.MEMORY_DO.idFromName('import-sealed-' + crypto.randomUUID()));
    const key = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    expect(await stub.unlock(key)).toBe('ok');
    await stub.enableStubSynthesis();
    const convs = Array.from({ length: 40 }, (_, i) => conv(`s${i}`, i, `Day ${i}: we talked about the Lisbon trip with Maya, and the rye starter.`));
    await stub.stageImport({ digest: convs.slice(0, 20), replay: convs.slice(20) }, 'someone@example.com');
    const until = Date.now() + 140_000;
    while ((await stub.importStatus()).state === 'running' && Date.now() < until) {
      await stub.unlock(key);
      await runDurableObjectAlarm(stub);
    }
    const st = await stub.importStatus();
    expect(st.error).toBeUndefined();
    expect(st.state).toBe('done');
    expect((await stub.usage()).summaries).toBeGreaterThan(0);
    // The glimpse: topic names (opened) and counts, never notes.
    expect(st.topics?.find((t) => t.name === 'imported-topic')?.notes).toBeGreaterThan(0);
    expect(st.topics?.some((t) => t.name === 'user')).toBe(false);
  });
});
