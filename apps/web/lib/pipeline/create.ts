import 'server-only';
import { z } from 'zod';
import { CATEGORIES, EXPLAINER_MAX_SEC, EXPLAINER_MIN_SEC, explainerEstimate, pipelineBudget, type Category, type Estimate, type Tier } from '@atomo/credits';
import { getBalance, type Json } from '@atomo/db';
import { moderateText, moderationMessage, VISUAL_STYLES } from '@atomo/prompt-engine';
import type { Session } from '../auth';
import { loadPublicSettings, loadRates } from '../settings';
import { supabaseAdmin } from '../supabase/server';
import { kickPipeline } from './run';

/** Topik explainer yang didukung (genre bebas di DB; ini pilihan di form). */
export const EXPLAINER_GENRES = ['edukasi', 'sains', 'sejarah', 'teknologi', 'bisnis', 'kesehatan', 'anak'] as const;

export const explainerFormSchema = z.object({
  topic: z.string().trim().min(10, 'Tulis topik minimal 10 karakter').max(2000),
  durationSec: z.number().int().min(EXPLAINER_MIN_SEC).max(EXPLAINER_MAX_SEC),
  aspect: z.enum(['9:16', '16:9', '1:1']),
  style: z.string().refine((s) => VISUAL_STYLES.some((v) => v.id === s), 'Gaya visual tidak dikenal'),
  genre: z.enum(EXPLAINER_GENRES),
});
export type ExplainerForm = z.infer<typeof explainerFormSchema>;

export interface ExplainerQuote {
  estimate: Estimate;
  budget: number;
  balance: number;
}

/** Estimasi biaya penuh di awal (satu konfirmasi), memakai tier & mode BYOK user. */
export async function explainerQuote(s: Session, durationSec: number): Promise<ExplainerQuote> {
  const [settings, rates, balance] = await Promise.all([loadPublicSettings(s.db, s.workspaceId), loadRates(s.db), getBalance(s.db, s.userId)]);
  const tiers = Object.fromEntries(CATEGORIES.map((c) => [c, settings[c].tier])) as Record<Category, Tier>;
  const modes = Object.fromEntries(CATEGORIES.map((c) => [c, settings[c].mode])) as Record<Category, 'saldo' | 'byok'>;
  const estimate = explainerEstimate(durationSec, tiers, rates, modes);
  return { estimate, budget: pipelineBudget(estimate.total), balance };
}

export class PipelineError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

/** Buat project explainer + episode + pipeline, lalu mulai loop di Worker job. */
export async function createExplainer(s: Session, form: ExplainerForm, quote: ExplainerQuote): Promise<{ pipelineId: string; projectId: string }> {
  const m = moderateText(form.topic);
  if (m.verdict === 'block') throw new PipelineError(422, 'moderation_blocked', moderationMessage(m));
  const title = form.topic.replace(/\s+/g, ' ').slice(0, 80).replace(/[?.!,;:]+$/, '');
  const { data: project, error } = await s.db
    .from('projects')
    .insert({
      workspace_id: s.workspaceId, title, format: 'explainer', genre: form.genre, aspect_ratio: form.aspect, visual_style: form.style,
      episode_count: 1, target_duration_sec: form.durationSec, created_by: s.userId,
    })
    .select('id')
    .single();
  if (error || !project) throw new PipelineError(500, 'db', error?.message ?? 'Gagal membuat project');
  const [{ data: ep, error: ee }] = await Promise.all([
    s.db.from('episodes').insert({ project_id: project.id, workspace_id: s.workspaceId, number: 1, title }).select('id').single(),
    s.db.from('series_bible').insert({ project_id: project.id, workspace_id: s.workspaceId, topic: form.topic }),
  ]);
  if (ee || !ep) throw new PipelineError(500, 'db', ee?.message ?? 'Gagal membuat episode');

  const admin = supabaseAdmin();
  const { data: pl, error: pe } = await admin
    .from('pipelines')
    .insert({
      workspace_id: s.workspaceId, user_id: s.userId, project_id: project.id, episode_id: ep.id, kind: 'explainer', budget: quote.budget,
      input: { topic: form.topic, durationSec: form.durationSec, estimate: quote.estimate.total } as Json,
    })
    .select('id, workspace_id')
    .single();
  if (pe || !pl) throw new PipelineError(500, 'db', pe?.message ?? 'Gagal membuat pipeline');
  try {
    await kickPipeline(pl);
  } catch {
    // Antrean belum siap: sapuan cron Worker job akan melanjutkan; halaman progres juga bisa memicu.
  }
  return { pipelineId: pl.id, projectId: project.id };
}
