import { z } from 'zod';
import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth';
import { jsonError } from '@/lib/http';
import { isActive, kickPipeline } from '@/lib/pipeline/run';
import { supabaseAdmin } from '@/lib/supabase/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Loop yang tidak bergerak selama ini dianggap putus dan dipicu ulang dari halaman progres. */
const STALE_MS = 3 * 60_000;

async function load(id: string) {
  const s = await getSession();
  if (!s) return { error: jsonError(401, 'unauthorized', 'Silakan masuk dulu.') } as const;
  if (!z.string().uuid().safeParse(id).success) return { error: jsonError(404, 'not_found', 'Tidak ditemukan') } as const;
  // RLS: hanya anggota workspace yang bisa membaca.
  const { data: p } = await s.db.from('pipelines').select('*').eq('id', id).maybeSingle();
  if (!p) return { error: jsonError(404, 'not_found', 'Produksi tidak ditemukan') } as const;
  return { s, p } as const;
}

export async function GET(_: Request, ctx: { params: Promise<{ id: string }> }) {
  const r = await load((await ctx.params).id);
  if ('error' in r) return r.error;
  const { s, p } = r;
  if (isActive(p.status) && Date.now() - new Date(p.updated_at).getTime() > STALE_MS) await kickPipeline(p).catch(() => undefined);
  const [{ data: render }, { data: shots }] = await Promise.all([
    p.render_id ? s.db.from('renders').select('id, status, url, progress, error').eq('id', p.render_id).maybeSingle() : Promise.resolve({ data: null }),
    s.db.from('shots').select('keyframe_status, clip_status, motion').eq('episode_id', p.episode_id),
  ]);
  const count = (f: (x: NonNullable<typeof shots>[number]) => boolean) => (shots ?? []).filter(f).length;
  return NextResponse.json({
    id: p.id, status: p.status, step: p.step, error: p.error, budget: p.budget, spent: p.spent, log: p.log, projectId: p.project_id,
    updatedAt: p.updated_at, render,
    shots: { total: shots?.length ?? 0, frames: count((x) => x.keyframe_status === 'ready' || x.motion === 'graphic'), clips: count((x) => x.clip_status === 'ready') },
  }, { headers: { 'cache-control': 'no-store' } });
}

const op = z.discriminatedUnion('op', [
  z.object({ op: z.literal('cancel') }),
  /** Lanjutkan pipeline yang dijeda (budget/saldo) atau gagal; addBudget menaikkan batas kredit. */
  z.object({ op: z.literal('resume'), addBudget: z.number().int().min(0).max(100_000).default(0) }),
]);

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const r = await load((await ctx.params).id);
  if ('error' in r) return r.error;
  const { s, p } = r;
  const b = op.safeParse(await req.json().catch(() => null));
  if (!b.success) return jsonError(400, 'bad_request', 'Body tidak valid');
  const { data: member } = await s.db.from('workspace_members').select('role').eq('workspace_id', p.workspace_id).eq('user_id', s.userId).maybeSingle();
  if (!member || member.role === 'viewer') return jsonError(403, 'forbidden', 'Peran kamu hanya bisa melihat.');
  const admin = supabaseAdmin();

  if (b.data.op === 'cancel') {
    if (!isActive(p.status) && p.status !== 'paused') return jsonError(409, 'not_active', 'Produksi ini sudah berhenti.');
    // Job media yang sudah berjalan tetap selesai (sudah dibayar); hasilnya tersimpan di project.
    await admin.from('pipelines').update({ status: 'cancelled', finished_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq('id', p.id);
    return NextResponse.json({ status: 'cancelled' });
  }
  if (p.status !== 'paused' && p.status !== 'failed') return jsonError(409, 'not_paused', 'Produksi ini tidak sedang dijeda.');
  // Gagal: percobaan dihitung ulang dari nol supaya langkah yang gagal dicoba lagi.
  const { error } = await admin
    .from('pipelines')
    .update({
      status: 'running', error: null, finished_at: null, locked_until: null, updated_at: new Date().toISOString(),
      budget: p.budget + b.data.addBudget, ...(p.status === 'failed' ? { attempts: {} } : {}),
    })
    .eq('id', p.id)
    .in('status', ['paused', 'failed']);
  // Pipeline lain sudah aktif untuk episode ini (unique index).
  if (error) return jsonError(409, 'conflict', 'Ada produksi lain yang sedang berjalan untuk episode ini.');
  await kickPipeline(p).catch(() => undefined);
  return NextResponse.json({ status: 'running' });
}
