import 'server-only';
import { z } from 'zod';
import type { DB, Json, Row } from '@atomo/db';
import type { Session } from '../auth';
import { ActionError, estimateAction, executeAction, VOICE_FOR_HINT } from '../ai/execute';
import { loadProject } from '../project';
import { enqueueMedia } from '../queue';
import { bestQuality, RenderError, startRender } from '../render';
import { supabaseAdmin } from '../supabase/server';
import { MAX_ATTEMPTS, NARRATOR_NAME, nextStep, type DbOp, type PipelineKind, type PlanStep } from './plan';

/** Masukan kreator yang disimpan di pipelines.input. */
export const pipelineInputSchema = z.object({
  topic: z.string().trim().min(10).max(2000),
  durationSec: z.number().int().min(30).max(600),
});

export interface LogEntry {
  t: string;
  key: string;
  label: string;
  ok: boolean;
  msg?: string;
}

export interface TickResult {
  /** true = pipeline masih berjalan, panggil lagi setelah delaySec. */
  active: boolean;
  delaySec: number;
  status: string;
}

const LOCK_SEC = 300;
const LOG_MAX = 40;
const MAX_ERRORS = 8;
const ACTIVE = ['running', 'waiting'];
/** Job media yang menggantung lebih lama dari ini dianggap gagal (worker sudah me-refund atau akan me-refund). */
const STALE_JOB_MS = 60 * 60 * 1000;

/** Biaya yang benar-benar terpakai: job pipeline ini yang tidak di-refund penuh. */
async function spentOf(db: DB, p: Row<'pipelines'>): Promise<number> {
  const { data } = await db
    .from('jobs')
    .select('cost, status')
    .eq('user_id', p.user_id)
    .like('idempotency_key', `pl:${p.id}:%`)
    .neq('status', 'refunded');
  return (data ?? []).reduce((a, j) => a + j.cost, 0);
}

/** Sesi server atas nama pemilik pipeline (dipakai Worker job yang tidak membawa cookie user). */
async function ownerSession(db: DB, p: Row<'pipelines'>): Promise<Session> {
  const { data: profile } = await db.from('profiles').select('*').eq('id', p.user_id).single();
  if (!profile) throw new Error('Profil pemilik tidak ditemukan');
  return { db, userId: p.user_id, email: profile.email, profile, workspaceId: p.workspace_id };
}

async function applyDb(db: DB, p: Row<'pipelines'>, op: DbOp): Promise<void> {
  const fail = (e: { message: string } | null) => {
    if (e) throw new Error(e.message);
  };
  switch (op.op) {
    case 'narrator': {
      const { data: ex } = await db.from('characters').select('id, locked_at').eq('project_id', p.project_id).ilike('name', NARRATOR_NAME).maybeSingle();
      const voice = { voice_provider: 'elevenlabs', voice_id: VOICE_FOR_HINT.narator! };
      if (ex) {
        // Kunci dibuka dulu (trigger menolak ganti suara karakter terkunci), lalu dikunci lagi.
        if (ex.locked_at) fail((await db.from('characters').update({ locked_at: null }).eq('id', ex.id)).error);
        fail((await db.from('characters').update({ ...voice, locked_at: new Date().toISOString() }).eq('id', ex.id)).error);
      } else {
        fail((await db.from('characters').insert({
          project_id: p.project_id, workspace_id: p.workspace_id, name: NARRATOR_NAME, role: 'Narator (hanya suara)', look: '', backstory: '',
          speech_style: 'Hangat, jelas, tempo sedang', sample_line: '', traits: [], ...voice, locked_at: new Date().toISOString(),
        })).error);
      }
      return;
    }
    case 'normalize': {
      const { data: shots } = await db.from('shots').select('id, motion, graphic').in('id', op.shotIds);
      for (const s of shots ?? []) {
        const toCamera = s.motion === 'ai' || s.motion === 'graphic';
        fail((await db.from('shots').update({ character_ids: [], ...(toCamera ? { motion: 'camera', graphic: null } : {}) }).eq('id', s.id)).error);
      }
      return;
    }
    case 'approve':
      fail((await db.from('shots').update({ approved: true }).in('id', op.shotIds)).error);
      return;
    case 'fit':
      for (const [id, d] of Object.entries(op.durations)) fail((await db.from('shots').update({ duration_sec: d }).eq('id', id)).error);
      return;
    case 'fallback_graphic':
      for (const [id, g] of Object.entries(op.graphics))
        fail((await db.from('shots').update({ motion: 'graphic', graphic: g as unknown as Json, clip_status: 'empty', clip_url: null }).eq('id', id)).error);
      return;
  }
}

/** Habiskan stream NDJSON aksi teks; kembalikan pesan error bila generate gagal. */
async function drain(stream: ReadableStream<Uint8Array>): Promise<string | null> {
  const reader = stream.getReader();
  const dec = new TextDecoder();
  let buf = '';
  let err: string | null = null;
  for (;;) {
    const { done, value } = await reader.read();
    if (value) buf += dec.decode(value, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop() ?? '';
    for (const l of lines) {
      try {
        const o = JSON.parse(l) as { t?: string; message?: string };
        if (o.t === 'error') err = o.message ?? 'Generate gagal';
      } catch {
        /* baris tidak lengkap diabaikan */
      }
    }
    if (done) break;
  }
  return err;
}

/** Kirim giliran berikutnya ke antrean Worker job (loop pipeline di sisi server). */
export async function kickPipeline(p: Pick<Row<'pipelines'>, 'id' | 'workspace_id'>, delaySec = 0): Promise<void> {
  await enqueueMedia({ kind: 'pipeline', jobId: `pl-${p.id}`, workspaceId: p.workspace_id, pipelineId: p.id, ...(delaySec ? { delaySec } : {}) });
}

/**
 * Majukan pipeline satu langkah. Aman dipanggil berulang & bersamaan: hanya pemegang kunci
 * (claim_pipeline) yang bekerja; yang lain langsung pulang dengan active=false.
 */
export async function advancePipeline(id: string): Promise<TickResult> {
  const db = supabaseAdmin();
  const { data: claimed, error: ce } = await db.rpc('claim_pipeline', { p_id: id, p_seconds: LOCK_SEC });
  if (ce) throw new Error(ce.message);
  const p = claimed?.[0];
  if (!p) {
    const { data: cur } = await db.from('pipelines').select('status').eq('id', id).maybeSingle();
    return { active: false, delaySec: 0, status: cur?.status ?? 'missing' };
  }

  const attempts = { ...((p.attempts ?? {}) as Record<string, number>) };
  const log = Array.isArray(p.log) ? ([...p.log] as unknown as LogEntry[]) : [];
  const note = (e: Omit<LogEntry, 't'>) => {
    log.push({ t: new Date().toISOString(), ...e });
    while (log.length > LOG_MAX) log.shift();
  };
  const patch: Partial<Row<'pipelines'>> = {};
  let result: TickResult = { active: true, delaySec: 1, status: 'running' };
  const finish = (status: 'done' | 'failed' | 'paused', error: string | null) => {
    patch.status = status;
    patch.error = error;
    if (status !== 'paused') patch.finished_at = new Date().toISOString();
    result = { active: false, delaySec: 0, status };
  };

  try {
    // Masih menunggu job media sebelumnya (gambar / VO / klip)?
    if (p.job_id) {
      const { data: job } = await db.from('jobs').select('status, created_at, error').eq('id', p.job_id).maybeSingle();
      const pending = job && (job.status === 'queued' || job.status === 'running');
      if (pending && Date.now() - new Date(job.created_at).getTime() < STALE_JOB_MS) {
        patch.status = 'waiting';
        result = { active: true, delaySec: 10, status: 'waiting' };
        return result;
      }
      if (job && job.status !== 'succeeded') note({ key: p.step, label: 'Job media', ok: false, msg: job.error ?? (pending ? 'Terlalu lama, dicoba ulang' : 'Gagal') });
      patch.job_id = null;
    }

    const input = pipelineInputSchema.parse(p.input);
    const s = await ownerSession(db, p);
    const { data: ep } = await db.from('episodes').select('number').eq('id', p.episode_id).single();
    const bundle = await loadProject(db, p.project_id, ep?.number ?? 1);
    const { data: render } = p.render_id ? await db.from('renders').select('status, url').eq('id', p.render_id).maybeSingle() : { data: null };
    const step: PlanStep = nextStep({ kind: p.kind as PipelineKind, input, bundle, attempts, render: render ?? null });
    patch.step = step.key;
    const tried = (attempts[step.key] ?? 0) + 1;

    switch (step.kind) {
      case 'done':
        note({ key: 'done', label: step.label, ok: true });
        finish('done', null);
        break;
      case 'fail':
        note({ key: step.key, label: step.label, ok: false, msg: step.error });
        finish('failed', step.error);
        break;
      case 'wait':
        patch.status = 'waiting';
        result = { active: true, delaySec: step.key === 'render' ? 15 : 10, status: 'waiting' };
        break;
      case 'db':
        attempts[step.key] = tried;
        if (tried > MAX_ATTEMPTS + 2) {
          finish('failed', `Langkah "${step.label}" tidak berhasil.`);
          break;
        }
        await applyDb(db, p, step.db);
        note({ key: step.key, label: step.label, ok: true });
        patch.status = 'running';
        break;
      case 'render': {
        attempts.render = tried;
        const r = await startRender(s, bundle, { quality: bestQuality(s.profile.plan), mode: 'auto', idempotencyKey: `pl:${p.id}:render:${tried}` });
        patch.render_id = r.renderId;
        patch.status = 'waiting';
        note({ key: 'render', label: step.label, ok: true });
        result = { active: true, delaySec: 15, status: 'waiting' };
        break;
      }
      case 'ai': {
        // Rem biaya: jangan melewati budget yang disetujui kreator di awal.
        const { estimate } = await estimateAction(s, bundle, step.action, step.params);
        const spent = await spentOf(db, p);
        patch.spent = spent;
        if (spent + estimate.total > p.budget) {
          const msg = `Butuh ${estimate.total} kredit lagi untuk "${step.label}", melebihi budget ${p.budget} kredit (terpakai ${spent}). Naikkan budget untuk melanjutkan.`;
          note({ key: step.key, label: step.label, ok: false, msg });
          finish('paused', msg);
          break;
        }
        attempts[step.key] = tried;
        // Simpan percobaan dulu: kalau proses mati di tengah generate, percobaan tetap terhitung.
        await db.from('pipelines').update({ attempts, step: step.key }).eq('id', p.id);
        const r = await executeAction({
          session: s, bundle, action: step.action, rawParams: step.params, confirmed: true, expectedTotal: null,
          idempotencyKey: `pl:${p.id}:${step.key}:${tried}`,
        });
        if (r.kind === 'stream') {
          const err = await drain(r.stream);
          note({ key: step.key, label: step.label, ok: !err, ...(err ? { msg: err } : {}) });
        } else if (r.kind === 'queued') {
          patch.job_id = r.job.id;
          patch.status = 'waiting';
          note({ key: step.key, label: step.label, ok: true });
          result = { active: true, delaySec: 8, status: 'waiting' };
        } else {
          note({ key: step.key, label: step.label, ok: true });
        }
        patch.spent = await spentOf(db, p);
        break;
      }
    }
  } catch (e) {
    const key = patch.step ?? p.step;
    if (e instanceof ActionError && ['insufficient_credits', 'budget_cap'].includes(e.code)) {
      note({ key, label: 'Kredit', ok: false, msg: e.message });
      finish('paused', e.message);
    } else if (e instanceof ActionError && ['moderation_blocked', 'forbidden'].includes(e.code)) {
      note({ key, label: 'Ditolak', ok: false, msg: e.message });
      finish('failed', e.message);
    } else {
      const known = e instanceof ActionError || e instanceof RenderError;
      const msg = known ? e.message : 'Kesalahan server, dicoba lagi.';
      if (!known) console.error('[pipeline]', id, e);
      note({ key, label: 'Langkah gagal', ok: false, msg });
      // Langkah dicoba lagi pada giliran berikutnya; nextStep menghentikan setelah MAX_ATTEMPTS.
      // Error tak terduga (DB, data rusak) dibatasi sendiri supaya loop tidak berputar selamanya.
      attempts._errors = (attempts._errors ?? 0) + (known ? 0 : 1);
      if (attempts._errors > MAX_ERRORS) finish('failed', 'Produksi otomatis berhenti karena kesalahan server berulang. Coba lanjutkan lagi nanti.');
      else result = { active: true, delaySec: 20, status: 'running' };
    }
  } finally {
    await db
      .from('pipelines')
      .update({ ...patch, attempts, log: log as unknown as Json, locked_until: null, updated_at: new Date().toISOString() })
      .eq('id', p.id)
      // Dibatalkan kreator di tengah langkah: jangan dihidupkan lagi.
      .in('status', ACTIVE);
  }
  return result;
}

export function isActive(status: string): boolean {
  return ACTIVE.includes(status);
}
