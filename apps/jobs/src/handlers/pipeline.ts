import { z } from 'zod';
import type { Ctx } from '../ctx';
import type { JobMessage } from '../messages';

type PipelineMsg = Extract<JobMessage, { kind: 'pipeline' }>;

const tickResponse = z.object({ active: z.boolean(), delaySec: z.number().min(0).max(900), status: z.string() });

/** Gagal menghubungi web berturut-turut lebih dari ini: loop berhenti, sapuan cron yang melanjutkan. */
const MAX_FAILS = 10;

/**
 * Satu giliran produksi otomatis. Langkah dikerjakan di web (aksi AI, estimasi, kredit hanya ada di sana);
 * Worker memanggil endpoint internal bertoken lalu menjadwalkan giliran berikutnya lewat pesan tertunda.
 */
export async function pipelineTick(ctx: Ctx, msg: PipelineMsg, doFetch: typeof fetch = (i, init) => fetch(i, init)): Promise<void> {
  const next = (delaySec: number, fails = 0) => ctx.send({ kind: 'pipeline', jobId: msg.jobId, workspaceId: msg.workspaceId, pipelineId: msg.pipelineId, ...(fails ? { fails } : {}) }, delaySec);
  let res: Response;
  try {
    res = await doFetch(`${ctx.env.APP_URL.replace(/\/$/, '')}/api/internal/pipeline-tick`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${ctx.env.WORKER_TOKEN}` },
      body: JSON.stringify({ pipelineId: msg.pipelineId }),
      // Satu langkah AI teks (riset / shot list) bisa memakan beberapa menit.
      signal: AbortSignal.timeout(6 * 60_000),
    });
  } catch (e) {
    return retry(ctx, msg, next, `jaringan: ${(e as Error).message}`);
  }
  if (!res.ok) return retry(ctx, msg, next, `HTTP ${res.status}`);
  const body = tickResponse.safeParse(await res.json().catch(() => null));
  if (!body.success) return retry(ctx, msg, next, 'respons tidak valid');
  if (body.data.active) await next(Math.max(1, body.data.delaySec));
  else ctx.log('pipeline berhenti', { pipelineId: msg.pipelineId, status: body.data.status });
}

async function retry(ctx: Ctx, msg: PipelineMsg, next: (d: number, f?: number) => Promise<void>, why: string) {
  const fails = (msg.fails ?? 0) + 1;
  ctx.log('pipeline tick gagal', { pipelineId: msg.pipelineId, fails, why });
  if (fails <= MAX_FAILS) await next(Math.min(300, 15 * fails), fails);
}

/** Cron: lanjutkan pipeline aktif yang loop-nya mati (tidak tersentuh > 10 menit). */
export async function sweepPipelines(ctx: Ctx): Promise<void> {
  const before = new Date(Date.now() - 10 * 60_000).toISOString();
  const { data } = await ctx.admin.from('pipelines').select('id, workspace_id').in('status', ['running', 'waiting']).lt('updated_at', before).limit(200);
  for (const p of data ?? []) await ctx.send({ kind: 'pipeline', jobId: `pl-${p.id}`, workspaceId: p.workspace_id, pipelineId: p.id });
  if (data?.length) ctx.log('pipeline dilanjutkan cron', { count: data.length });
}
