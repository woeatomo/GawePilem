import 'server-only';
import { ProviderError, type ProviderSetting } from '@atomo/ai-gateway';
import { estimate, requiresConfirmation, type Category, type Estimate } from '@atomo/credits';
import { chargeAndEnqueue, chunks, CreditError, jobFail, jobRunning, jobSucceed, type Json, type Job } from '@atomo/db';
import {
  buildPrompt, moderateText, moderationMessage, OUTPUT_SCHEMAS, sceneHeading, findModelContext,
  type CharactersOutput, type OutlineOutput, type PromoKit, type ShotlistOutput,
} from './engine';
import { GRAPHIC_TEMPLATE_META, graphicSpecSchema, timelineSchema, type GraphicSpec, type Timeline } from '@atomo/timeline';
import { formatTs, sceneSpans } from '../promo';
import type { Session } from '../auth';
import { enqueueMedia } from '../queue';
import { loadRates, loadSecretSetting, gateway } from '../settings';
import { supabaseAdmin } from '../supabase/server';
import type { ProjectBundle, ScriptContent } from '../project';
import { ACTION_META, actionParams, quantities, type ActionId, type ActionParams } from './actions';
import { projectContext, quantityContext } from './context';

export class ActionError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export interface ExecuteInput {
  session: Session;
  bundle: ProjectBundle;
  action: ActionId;
  rawParams: unknown;
  expectedTotal: number | null;
  confirmed: boolean;
  idempotencyKey: string;
}

export type ExecuteResult =
  | { kind: 'stream'; job: Job; stream: ReadableStream<Uint8Array> }
  | { kind: 'json'; job: Job; data: unknown }
  | { kind: 'queued'; job: Job };

const CREDIT_HTTP: Record<string, number> = { insufficient_credits: 402, rate_changed: 409, budget_cap: 409, forbidden: 403, not_found: 404 };

/** Hitung estimasi server-side dari data project + tarif DB + mode billing per kategori. */
export async function estimateAction(
  s: Session,
  b: ProjectBundle,
  action: ActionId,
  params: unknown,
): Promise<{ estimate: Estimate; settings: Partial<Record<Category, ProviderSetting>> }> {
  const items = quantities(action, params, quantityContext(b));
  const rates = await loadRates(s.db);
  const settings: Partial<Record<Category, ProviderSetting>> = {};
  for (const it of items) settings[it.category] ??= await loadSecretSetting(s.workspaceId, it.category);
  const e = estimate(
    items.map((it) => ({ category: it.category, quantity: it.quantity, tier: settings[it.category]!.tier, billingMode: settings[it.category]!.mode })),
    rates,
  );
  return { estimate: e, settings };
}

function moderationInput(action: ActionId, p: Record<string, unknown>): string {
  return [p.topic, p.instruction].filter((x): x is string => typeof x === 'string').join('\n');
}

export async function executeAction(input: ExecuteInput): Promise<ExecuteResult> {
  const { session: s, bundle: b, action } = input;
  const parsed = actionParams[action].safeParse(input.rawParams ?? {});
  if (!parsed.success) throw new ActionError(400, 'bad_params', parsed.error.issues[0]?.message ?? 'Parameter tidak valid');
  const params = parsed.data as Record<string, unknown>;

  // Moderasi prompt sebelum uang dipotong.
  const modText = moderationInput(action, params);
  if (modText) {
    const m = moderateText(modText);
    if (m.verdict !== 'allow') {
      await supabaseAdmin().from('moderation_events').insert({
        workspace_id: s.workspaceId, user_id: s.userId, stage: action, verdict: m.verdict, categories: m.categories, excerpt: modText.slice(0, 500),
      });
      if (m.verdict === 'block') throw new ActionError(422, 'moderation_blocked', moderationMessage(m));
    }
  }

  // Viewer tidak boleh menjalankan aksi berbayar yang menulis ke project.
  const { data: member } = await s.db.from('workspace_members').select('role').eq('workspace_id', b.project.workspace_id).eq('user_id', s.userId).maybeSingle();
  if (!member || member.role === 'viewer') throw new ActionError(403, 'forbidden', 'Peran kamu hanya bisa melihat project ini.');

  // Validasi prasyarat per aksi (sebelum charge).
  precheck(action, params, b);

  const { estimate: est, settings } = await estimateAction(s, b, action, params);
  if (requiresConfirmation(est.total) && !input.confirmed)
    throw new ActionError(409, 'needs_confirmation', `Aksi ini memakai ${est.total} kredit. Konfirmasi dulu.`, { estimate: est });
  if (input.expectedTotal !== null && input.expectedTotal !== est.total)
    throw new ActionError(409, 'estimate_changed', 'Estimasi biaya berubah. Periksa lagi sebelum melanjutkan.', { estimate: est });

  const primary = est.lines[0]!.category;
  const setting = settings[primary]!;
  const admin = supabaseAdmin();
  let job: Job;
  try {
    job = await chargeAndEnqueue(admin, {
      userId: s.userId,
      workspaceId: s.workspaceId,
      projectId: b.project.id,
      episodeId: b.episode.id,
      type: ACTION_META[action].jobType,
      action,
      items: est.lines.map((l) => ({ category: l.category, tier: l.tier, quantity: l.quantity })),
      billing: Object.fromEntries(Object.entries(settings).map(([c, st]) => [c, st!.mode])),
      provider: setting.provider,
      model: setting.model,
      // Klip: catat shot yang ditagih sebagai video AI; worker hanya memakai model video AI untuk shot ini.
      input: { params, template: action, ...(action === 'clip' ? { aiShotIds: aiShotIds(params, b) } : {}) } as Record<string, unknown>,
      idempotencyKey: input.idempotencyKey,
      expectedTotal: est.total,
    });
  } catch (e) {
    if (e instanceof CreditError) {
      const msg =
        e.code === 'insufficient_credits' ? 'Saldo kredit tidak cukup untuk aksi ini.' :
        e.code === 'budget_cap' ? 'Budget cap kategori ini di project sudah tercapai.' :
        e.code === 'rate_changed' ? 'Tarif baru saja berubah. Periksa estimasi lagi.' : e.message;
      throw new ActionError(CREDIT_HTTP[e.code] ?? 500, e.code, msg, { estimate: est });
    }
    throw e;
  }
  // Idempotency: job lama dikembalikan apa adanya.
  if (job.status !== 'queued') return { kind: 'json', job, data: job.output };

  const meta = ACTION_META[action];
  if (meta.kind === 'media') {
    const data = mediaJob(action, params, job.id, s.workspaceId, b.episode.id);
    // Tandai aset sebagai antre dulu supaya UI langsung menampilkan status.
    if (data.kind === 'keyframe') for (const c of chunks(data.shotIds)) await admin.from('shots').update({ keyframe_status: 'queued' }).in('id', c);
    if (data.kind === 'clip') for (const c of chunks(data.shotIds)) await admin.from('shots').update({ clip_status: 'queued', clip_progress: 0 }).in('id', c);
    try {
      await enqueueMedia(data);
    } catch (e) {
      // Antrean tidak tersedia: kembalikan kredit, jangan biarkan job menggantung.
      await jobFail(admin, job.id, `Antrean tidak tersedia: ${(e as Error).message}`);
      if (data.kind === 'keyframe') for (const c of chunks(data.shotIds)) await admin.from('shots').update({ keyframe_status: 'empty' }).in('id', c);
      if (data.kind === 'clip') for (const c of chunks(data.shotIds)) await admin.from('shots').update({ clip_status: 'empty' }).in('id', c);
      throw new ActionError(503, 'queue_down', 'Antrean render sedang tidak tersedia. Kredit sudah dikembalikan, coba lagi sebentar.');
    }
    return { kind: 'queued', job };
  }

  await jobRunning(admin, job.id);
  const fail = async (err: unknown) => {
    const pe = err instanceof ProviderError ? err : null;
    const message = pe ? pe.userMessage : 'Terjadi kesalahan saat memproses.';
    const refunded = await jobFail(admin, job.id, pe ? `${pe.code}: ${pe.message}` : String((err as Error)?.message ?? err)).catch(() => 0);
    return { message, refunded };
  };

  const built = buildPrompt({
    stage: action as Parameters<typeof buildPrompt>[0]['stage'],
    project: projectContext(b, contextScenes(action, params, b)),
    vars: promptVars(action, params, b),
    variationSeed: b.episode.id,
    contextTokens: findModelContext(setting.model),
  });
  const req = { messages: built.messages, maxTokens: built.maxTokens, temperature: action === 'research' ? 0.7 : 0.85 };

  if (meta.kind === 'stream') {
    const enc = new TextEncoder();
    const line = (o: unknown) => enc.encode(JSON.stringify(o) + '\n');
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        // Kalau user menutup tab, generate tetap diselesaikan & disimpan (sudah dibayar); kirim ke client diabaikan.
        let open = true;
        const send = (o: unknown) => {
          if (!open) return;
          try {
            controller.enqueue(line(o));
          } catch {
            open = false;
          }
        };
        try {
          const st = (await gateway()).textStream(setting, { ...req, stream: true });
          let text = '';
          for await (const d of st) {
            text += d;
            send({ t: 'delta', v: d });
          }
          const final = await st.final();
          const m = await st.meta;
          await persistText(action, params, b, final.text || text, s);
          await jobSucceed(admin, job.id, { chars: (final.text || text).length, usage: { ...final.usage }, model: m.model, fallbackFrom: m.fallbackFrom ?? null });
          send({ t: 'done', jobId: job.id, cost: job.cost });
        } catch (err) {
          const f = await fail(err);
          send({ t: 'error', message: f.message, refunded: f.refunded });
        } finally {
          if (open) {
            try {
              controller.close();
            } catch {
              /* stream sudah ditutup client */
            }
          }
        }
      },
    });
    return { kind: 'stream', job, stream };
  }

  try {
    const schema = OUTPUT_SCHEMAS[action as keyof typeof OUTPUT_SCHEMAS];
    const r = await (await gateway()).structured(setting, req, schema);
    const saved = await persistStructured(action, params, b, r.data, s);
    await jobSucceed(admin, job.id, { repaired: r.repaired, model: r.meta.model, summary: saved });
    return { kind: 'json', job: { ...job, status: 'succeeded' }, data: r.data };
  } catch (err) {
    const f = await fail(err);
    throw new ActionError(502, 'ai_failed', `${f.message} Kredit ${f.refunded} sudah dikembalikan.`, { refunded: f.refunded });
  }
}

function precheck(action: ActionId, p: Record<string, unknown>, b: ProjectBundle) {
  const scenes = b.script?.content.scenes ?? [];
  if ((action === 'scene' || action === 'rewrite') && !scenes[(p.sceneNo as number) - 1])
    throw new ActionError(400, 'no_scene', 'Scene tidak ditemukan. Buat outline dulu.');
  if (action === 'rewrite' && !scenes[(p.sceneNo as number) - 1]?.body) throw new ActionError(400, 'empty_scene', 'Scene ini belum ditulis.');
  if (action === 'shotlist') {
    const n = p.sceneNo as number | undefined;
    if (n !== undefined && !scenes[n - 1]?.body) throw new ActionError(400, 'empty_scene', `Scene ${n} belum ditulis.`);
    if (!scenes.some((s) => s.body)) throw new ActionError(400, 'no_script', 'Tulis naskah dulu sebelum membuat shot list.');
    const affected = n === undefined ? b.shots : b.shots.filter((s) => s.scene_no === n);
    if (affected.length && !p.replace) throw new ActionError(409, 'shots_exist', 'Shot list sudah ada. Konfirmasi untuk mengganti.');
    if (affected.some((s) => s.clip_status === 'ready') && p.replace)
      throw new ActionError(409, 'clips_exist', 'Beberapa shot sudah dirender jadi video. Hapus manual dulu agar render tidak hilang.');
  }
  if (action === 'characters' && !b.bible?.research && !b.bible?.topic) throw new ActionError(400, 'no_research', 'Isi ide dan riset dulu.');
  if (action === 'charref') {
    const c = b.characters.find((x) => x.id === p.characterId);
    if (!c) throw new ActionError(404, 'not_found', 'Karakter tidak ditemukan.');
    if (c.locked_at) throw new ActionError(409, 'locked', 'Karakter terkunci. Buka kunci dulu untuk membuat ulang wajah.');
  }
  if (action === 'keyframe' || action === 'clip') {
    const ids = new Set(p.shotIds as string[]);
    const shots = b.shots.filter((s) => ids.has(s.id));
    if (shots.length !== ids.size) throw new ActionError(404, 'not_found', 'Ada shot yang tidak ditemukan.');
    // Motion graphic tidak menggambar karakter, frame kunci opsional (hanya untuk latar).
    const pictured = action === 'clip' ? shots.filter((s) => s.motion !== 'graphic') : shots;
    const needLock = pictured.flatMap((s) => s.character_ids).filter((id) => !b.characters.find((c) => c.id === id)?.locked_at);
    if (needLock.length) throw new ActionError(409, 'unlocked_characters', 'Kunci wajah & suara semua karakter di shot ini dulu (tahap Cerita & karakter).');
    if (action === 'clip') {
      if (pictured.some((s) => s.keyframe_status !== 'ready')) throw new ActionError(409, 'no_keyframe', 'Buat frame kunci dulu untuk semua shot yang dipilih.');
      if (pictured.some((s) => !s.approved)) throw new ActionError(409, 'not_approved', 'Setujui storyboard shot ini dulu. Video adalah tahap termahal.');
      if (shots.some((s) => s.motion === 'graphic' && !graphicSpecSchema.safeParse(s.graphic).success))
        throw new ActionError(409, 'no_graphic', 'Lengkapi isi motion graphic dulu untuk semua shot motion graphic yang dipilih.');
    }
  }
  if (action === 'graphic') {
    const shot = b.shots.find((s) => s.id === p.shotId);
    if (!shot) throw new ActionError(404, 'not_found', 'Shot tidak ditemukan.');
    if (shot.clip_status === 'queued' || shot.clip_status === 'running') throw new ActionError(409, 'clip_busy', 'Klip shot ini sedang dirender. Tunggu selesai dulu.');
  }
  if (action === 'edit' && !b.timeline) throw new ActionError(409, 'no_timeline', 'Rakit timeline dulu sebelum mengedit dengan perintah.');
  if (action === 'vo' && b.characters.some((c) => !c.voice_id))
    throw new ActionError(409, 'no_voice', 'Pilih dan kunci suara untuk setiap karakter dulu.');
}

function contextScenes(action: ActionId, p: Record<string, unknown>, b: ProjectBundle): { scenes?: 'all' | number[] } {
  const n = p.sceneNo as number | undefined;
  if (action === 'scene' && n) return { scenes: [n - 1, n + 1].filter((x) => x > 0 && x <= (b.script?.content.scenes.length ?? 0)) };
  if (action === 'shotlist' && n) return { scenes: [n] };
  if (action === 'graphic') {
    const shot = b.shots.find((x) => x.id === p.shotId);
    return shot ? { scenes: [shot.scene_no] } : {};
  }
  if (action === 'shotlist' || action === 'continuity' || action === 'publish_meta' || action === 'promo') return { scenes: 'all' };
  return {};
}

function promptVars(action: ActionId, p: Record<string, unknown>, b: ProjectBundle): Record<string, string | number> {
  const scenes = b.script?.content.scenes ?? [];
  const n = (p.sceneNo as number) ?? 1;
  switch (action) {
    case 'research':
      return { topic: p.topic as string };
    case 'characters':
      return { count: (p.count as number) ?? 3 };
    case 'outline':
      return { episodeNumber: b.episode.number };
    case 'scene':
      return { sceneNo: n, sceneSummary: `${scenes[n - 1]?.heading ?? ''}\n${b.script?.content.summaries?.[n - 1] ?? ''}`.trim() };
    case 'rewrite':
      return { sceneNo: n, instruction: p.instruction as string, sceneText: scenes[n - 1]?.body ?? '' };
    case 'edit':
      return { instruction: p.instruction as string, timeline: compactTimeline(b) };
    case 'graphic': {
      const shot = b.shots.find((x) => x.id === p.shotId);
      return {
        durationSec: Number(shot?.duration_sec ?? 4),
        shotDescription: shot?.description ?? '',
        dialog: shot?.dialog?.trim() || '-',
        template: (p.template as string | undefined) ?? 'bebas (pilih yang paling cocok)',
      };
    }
    case 'promo': {
      const t = b.timeline && timelineSchema.safeParse(b.timeline.data);
      const spans = t && t.success ? sceneSpans(t.data, new Map(b.shots.map((x) => [x.id, x.scene_no]))) : [];
      const at = new Map(spans.map((x) => [x.sceneNo, x]));
      return {
        sceneTimes: scenes
          .map((sc, i) => {
            const sp = at.get(i + 1);
            return `SC${i + 1}${sp ? ` [${formatTs(sp.start)}–${formatTs(sp.end)}]` : ''} ${sceneHeading(sc.heading)}: ${b.script?.content.summaries?.[i] ?? ''}`.trim();
          })
          .join('\n'),
      };
    }
    case 'shotlist': {
      if (p.sceneNo === undefined) return { scope: 'seluruh episode' };
      // Target per scene: bagi rata durasi episode, minimal 10 detik.
      const perScene = Math.max(10, Math.round(b.project.target_duration_sec / Math.max(1, scenes.length)));
      return { scope: `HANYA scene ${n} (${scenes[n - 1]?.heading ?? ''}); semua sceneNo = ${n}`, targetSec: perScene };
    }
    default:
      return {};
  }
}

/** Timeline ringkas untuk prompt edit: id + waktu + label shot/dialog, tanpa URL aset. */
function compactTimeline(b: ProjectBundle): string {
  const t = b.timeline?.data as Timeline | undefined;
  if (!t) return '{}';
  const shot = new Map(b.shots.map((s, i) => [s.id, `#${i + 1} SC${s.scene_no} ${s.shot_type}: ${s.description}`]));
  return JSON.stringify({
    fps: t.fps,
    video: t.tracks.video.map((v) => ({ shotId: v.shotId, in: v.in, out: v.out, transition: v.transition ?? 'cut', label: shot.get(v.shotId) ?? '' })),
    dialog: t.tracks.dialog.map((d) => ({ lineId: d.lineId, start: d.start })),
    music: t.tracks.music.map((m) => ({ id: m.assetId, gainDb: m.gainDb, duck: m.duckUnderDialog })),
    subtitle: t.tracks.subtitle.map((x, i) => ({ index: i, start: x.start, end: x.end, text: x.text })),
  });
}

/** Shot yang ditagih sebagai video AI pada aksi klip (sama dengan dasar estimasi). */
function aiShotIds(p: Record<string, unknown>, b: ProjectBundle): string[] {
  const ids = new Set(p.shotIds as string[]);
  return b.shots.filter((s) => ids.has(s.id) && s.motion !== 'camera' && s.motion !== 'graphic').map((s) => s.id);
}

function mediaJob(action: ActionId, p: Record<string, unknown>, jobId: string, workspaceId: string, episodeId: string) {
  switch (action) {
    case 'charref':
      return { kind: 'charref' as const, jobId, workspaceId, characterId: (p as ActionParams<'charref'>).characterId };
    case 'keyframe':
      return { kind: 'keyframe' as const, jobId, workspaceId, shotIds: (p as ActionParams<'keyframe'>).shotIds };
    case 'clip':
      return { kind: 'clip' as const, jobId, workspaceId, shotIds: (p as ActionParams<'clip'>).shotIds };
    case 'vo':
      return { kind: 'vo' as const, jobId, workspaceId, episodeId, lineIds: (p as ActionParams<'vo'>).lineIds };
    default:
      throw new ActionError(400, 'bad_action', 'Aksi media tidak dikenal');
  }
}

// ---------------- persistensi ----------------

async function saveScript(s: Session, b: ProjectBundle, content: ScriptContent, note: string) {
  const version = (b.script?.version ?? 0) + 1;
  const { error } = await s.db.from('scripts').insert({
    episode_id: b.episode.id, workspace_id: b.project.workspace_id, version, content: content as unknown as { [k: string]: Json }, note, created_by: s.userId,
  });
  if (error) throw new Error(`Gagal menyimpan naskah: ${error.message}`);
  b.script = { id: '', version, content };
}

async function persistText(action: ActionId, p: Record<string, unknown>, b: ProjectBundle, text: string, s: Session) {
  const clean = text.replace(/^```\w*\n?|```$/g, '').trim();
  if (action === 'research') {
    const { error } = await s.db.from('series_bible').upsert({ project_id: b.project.id, workspace_id: b.project.workspace_id, topic: p.topic as string, research: clean });
    if (error) throw new Error(error.message);
    return;
  }
  const n = p.sceneNo as number;
  const content = structuredClone(b.script!.content);
  content.scenes[n - 1] = { heading: sceneHeading(clean) || content.scenes[n - 1]!.heading, body: clean };
  await saveScript(s, b, content, action === 'scene' ? `AI menulis scene ${n}` : `AI menulis ulang scene ${n}: ${p.instruction as string}`);
}

export const VOICE_FOR_HINT: Record<string, string> = {
  perempuan_lembut: 'EXAVITQu4vr4xnSDxMaL',
  perempuan_matang: 'XrExE9yKIg1WjnnlVkGX',
  laki_hangat: 'TX3LPaxmHKxFdv7VOQHJ',
  laki_berat: 'pNInz6obpgDQGcFmaJgB',
  anak: 'jBpfuIE2acCO8z3wKNLl',
  narator: 'onwK4e9ZLuTAKqWW03F9',
};

async function persistStructured(action: ActionId, p: Record<string, unknown>, b: ProjectBundle, data: unknown, s: Session): Promise<string> {
  const ws = b.project.workspace_id;
  switch (action) {
    case 'characters': {
      const d = data as CharactersOutput;
      await s.db.from('series_bible').upsert({ project_id: b.project.id, workspace_id: ws, logline: d.logline, premise: d.premise });
      const existing = new Set(b.characters.map((c) => c.name.toLowerCase()));
      const rows = d.characters
        .filter((c) => !existing.has(c.name.toLowerCase()))
        .map((c) => ({
          project_id: b.project.id, workspace_id: ws, name: c.name, age: c.age, role: c.role, traits: c.traits, look: c.look,
          backstory: c.backstory, speech_style: c.speechStyle, sample_line: c.sampleLine,
          voice_provider: 'elevenlabs', voice_id: VOICE_FOR_HINT[c.voiceHint] ?? null,
        }));
      if (rows.length) {
        const { error } = await s.db.from('characters').insert(rows);
        if (error) throw new Error(error.message);
      }
      return `${rows.length} karakter baru`;
    }
    case 'outline': {
      const d = data as OutlineOutput;
      await s.db.from('episodes').update({ title: d.episodeTitle, synopsis: d.synopsis }).eq('id', b.episode.id);
      await saveScript(s, b, {
        title: d.episodeTitle, synopsis: d.synopsis, hook: d.hook, cliffhanger: d.cliffhanger,
        scenes: d.scenes.map((sc) => ({ heading: sc.heading, body: '' })),
        summaries: d.scenes.map((sc) => sc.summary),
      }, 'Outline AI');
      return `${d.scenes.length} scene`;
    }
    case 'shotlist': {
      const d = data as ShotlistOutput;
      const byName = new Map(b.characters.map((c) => [c.name.toLowerCase(), c.id]));
      const sceneCount = b.script?.content.scenes.length ?? 1;
      const only = p.sceneNo as number | undefined;
      if (only !== undefined) {
        if (b.shots.some((x) => x.scene_no === only)) await s.db.from('shots').delete().eq('episode_id', b.episode.id).eq('scene_no', only);
      } else if (b.shots.length) await s.db.from('shots').delete().eq('episode_id', b.episode.id);
      const order = new Map<number, number>();
      const rows = d.shots.map((sh) => {
        const sceneNo = only ?? Math.min(Math.max(1, sh.sceneNo), sceneCount);
        const idx = order.get(sceneNo) ?? 0;
        order.set(sceneNo, idx + 1);
        return {
          episode_id: b.episode.id, workspace_id: ws, scene_no: sceneNo, order_index: idx, shot_type: sh.shotType, camera: sh.camera,
          duration_sec: sh.durationSec, description: sh.description, dialog: sh.dialog,
          prompt: JSON.stringify({ image: sh.imagePrompt, motion: sh.motionPrompt }), camera_move: sh.cameraMove,
          // Shot motion graphic tanpa isi yang valid jatuh ke gerak kamera dari frame kunci.
          motion: sh.motionType === 'graphic' && !sh.graphic ? 'camera' : sh.motionType,
          graphic: sh.motionType === 'graphic' && sh.graphic ? (sh.graphic as unknown as Json) : null,
          character_ids: sh.characters.map((n) => byName.get(n.toLowerCase())).filter((x): x is string => Boolean(x)),
        };
      });
      const { error } = await s.db.from('shots').insert(rows);
      if (error) throw new Error(error.message);
      await s.db.from('episodes').update({ title: b.episode.title }).eq('id', b.episode.id);
      return `${rows.length} shot`;
    }
    case 'promo': {
      const { error } = await s.db.from('episodes').update({ promo: data as Json }).eq('id', b.episode.id);
      if (error) throw new Error(error.message);
      return `${(data as PromoKit).titles.length} judul, ${(data as PromoKit).shorts.length} kandidat Shorts`;
    }
    case 'graphic': {
      // Tema & latar pilihan kreator dipertahankan; AI hanya mengisi template dan isinya.
      const shot = b.shots.find((x) => x.id === p.shotId);
      const prev = graphicSpecSchema.safeParse(shot?.graphic);
      const spec = graphicSpecSchema.parse({ ...(data as GraphicSpec), ...(prev.success ? { theme: prev.data.theme, backdrop: prev.data.backdrop } : {}) });
      const { error } = await s.db.from('shots').update({ graphic: spec as unknown as Json, motion: 'graphic' }).eq('id', p.shotId as string);
      if (error) throw new Error(error.message);
      return `motion graphic ${GRAPHIC_TEMPLATE_META[spec.template].label.toLowerCase()}`;
    }
    case 'edit':
      // Usulan tidak langsung diterapkan: kreator menerima atau membatalkan di editor.
      return `${(data as { ops: unknown[] }).ops.length} operasi diusulkan`;
    default:
      return 'ok';
  }
}
