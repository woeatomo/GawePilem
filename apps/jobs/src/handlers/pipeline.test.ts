import { describe, expect, it } from 'vitest';
import type { Ctx } from '../ctx';
import type { JobMessage } from '../messages';
import { pipelineTick } from './pipeline';

const PID = '00000000-0000-4000-8000-000000000001';
const WS = '00000000-0000-4000-8000-000000000002';

function ctx() {
  const sent: { msg: JobMessage; delay?: number }[] = [];
  const c = {
    env: { APP_URL: 'https://web.test/', WORKER_TOKEN: 'rahasia' },
    send: async (msg: JobMessage, delay?: number) => void sent.push({ msg, delay }),
    log: () => undefined,
  } as unknown as Ctx;
  return { c, sent };
}
const msg = (fails?: number) => ({ kind: 'pipeline' as const, jobId: `pl-${PID}`, workspaceId: WS, pipelineId: PID, ...(fails ? { fails } : {}) });

describe('giliran produksi otomatis di Worker', () => {
  it('memanggil endpoint internal bertoken lalu menjadwalkan giliran berikutnya', async () => {
    const { c, sent } = ctx();
    let called: { url: string; auth: string | null } | null = null;
    await pipelineTick(c, msg(), async (url, init) => {
      called = { url: String(url), auth: new Headers(init?.headers).get('authorization') };
      return Response.json({ active: true, delaySec: 10, status: 'waiting' });
    });
    expect(called).toEqual({ url: 'https://web.test/api/internal/pipeline-tick', auth: 'Bearer rahasia' });
    expect(sent).toEqual([{ msg: msg(), delay: 10 }]);
  });

  it('berhenti saat pipeline selesai / dijeda', async () => {
    const { c, sent } = ctx();
    await pipelineTick(c, msg(3), async () => Response.json({ active: false, delaySec: 0, status: 'done' }));
    expect(sent).toHaveLength(0);
  });

  it('web gagal: coba lagi dengan jeda makin panjang, menyerah setelah batas (cron melanjutkan)', async () => {
    const { c, sent } = ctx();
    await pipelineTick(c, msg(), async () => new Response('x', { status: 502 }));
    expect(sent[0]).toEqual({ msg: msg(1), delay: 15 });
    await pipelineTick(c, msg(2), async () => {
      throw new Error('timeout');
    });
    expect(sent[1]).toEqual({ msg: msg(3), delay: 45 });
    await pipelineTick(c, msg(10), async () => new Response('x', { status: 500 }));
    expect(sent).toHaveLength(2);
  });
});
