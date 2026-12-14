import 'server-only';
import { chargeAndEnqueue, jobFail, type Json } from '@atomo/db';
import { timelineSchema, type CaptionStyle } from '@atomo/timeline';
import type { Session } from './auth';
import { buildTimeline } from './assemble';
import type { ProjectBundle } from './project';
import { enqueueMedia } from './queue';
import { supabaseAdmin } from './supabase/server';

export type RenderQuality = '480p' | '720p' | '1080p';

export const QUALITY_BY_PLAN: Record<string, RenderQuality[]> = {
  free: ['480p', '720p'], creator: ['480p', '720p', '1080p'], pro: ['480p', '720p', '1080p'], studio: ['480p', '720p', '1080p'],
};

/** Resolusi tertinggi yang diizinkan paket. */
export function bestQuality(plan: string): RenderQuality {
  return QUALITY_BY_PLAN[plan]?.includes('1080p') ? '1080p' : '720p';
}

export class RenderError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

export interface StartRenderInput {
  quality: RenderQuality;
  idempotencyKey: string;
  mode: 'auto' | 'latest';
  captionStyle?: CaptionStyle;
  teaser?: { start: number; end: number; aspect: '9:16' | '16:9' | '1:1'; reframe: 'crop' | 'blur' };
}

/** Rakit otomatis timeline dari shot + VO (atau pakai versi tersimpan), lalu antrekan render FFmpeg (tanpa biaya kredit). */
export async function startRender(s: Session, b: ProjectBundle, p: StartRenderInput): Promise<{ renderId: string; jobId: string; missing: string[] }> {
  if (!b.shots.length) throw new RenderError(400, 'no_shots', 'Belum ada shot untuk dirakit.');
  const admin = supabaseAdmin();
  let tl: { id: string };
  let missing: string[] = [];
  if (p.mode === 'latest' && b.timeline && timelineSchema.safeParse(b.timeline.data).success) {
    tl = { id: b.timeline.id };
  } else {
    const built = buildTimeline(b);
    missing = built.missing;
    const valid = timelineSchema.safeParse(built.timeline);
    if (!valid.success) throw new RenderError(400, 'bad_timeline', `Timeline tidak valid: ${valid.error.issues[0]?.message}`);
    const { data: ins, error: te } = await s.db
      .from('timelines')
      .insert({ episode_id: b.episode.id, workspace_id: b.project.workspace_id, version: (b.timeline?.version ?? 0) + 1, data: valid.data as unknown as { [k: string]: Json }, source: 'auto', note: missing.length ? `Belum lengkap: ${missing.length} item` : 'Rakit otomatis', created_by: s.userId })
      .select('id')
      .single();
    if (te || !ins) throw new RenderError(500, 'db', te?.message ?? 'Gagal menyimpan timeline');
    tl = ins;
  }

  const job = await chargeAndEnqueue(admin, {
    userId: s.userId, workspaceId: s.workspaceId, projectId: b.project.id, episodeId: b.episode.id, type: 'render', action: 'render',
    items: [], billing: {}, provider: 'ffmpeg', model: p.quality, input: { timelineId: tl.id }, idempotencyKey: p.idempotencyKey, expectedTotal: 0,
  });
  const t = p.teaser;
  const { data: r, error: re } = await admin
    .from('renders')
    .insert({
      episode_id: b.episode.id, workspace_id: b.project.workspace_id, timeline_id: tl.id, resolution: p.quality, status: 'queued', caption_style: p.captionStyle ?? null,
      ...(t
        ? { variant: 'teaser', aspect_ratio: t.aspect, range_start: t.start, range_end: t.end, reframe: t.aspect === b.project.aspect_ratio ? 'crop' : t.reframe }
        : { variant: 'master', aspect_ratio: b.project.aspect_ratio }),
    })
    .select('id')
    .single();
  if (re || !r) throw new RenderError(500, 'db', re?.message ?? 'Gagal membuat render');
  if (!t) await admin.from('episodes').update({ status: 'edit' }).eq('id', b.episode.id);
  try {
    await enqueueMedia({ kind: 'render', jobId: job.id, workspaceId: s.workspaceId, renderId: r.id });
  } catch {
    await jobFail(admin, job.id, 'Antrean render tidak tersedia');
    await admin.from('renders').update({ status: 'failed', error: 'Antrean render tidak tersedia' }).eq('id', r.id);
    throw new RenderError(503, 'queue_down', 'Antrean render sedang tidak tersedia. Coba lagi sebentar.');
  }
  return { renderId: r.id, jobId: job.id, missing };
}
