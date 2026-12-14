import { graphicSpecSchema, sampleGraphic, type GraphicSpec } from '@atomo/timeline';
import type { ActionId } from '../ai/actions';
import { dialogLines } from '../ai/context';
import { assignLines } from '../assemble';
import type { ProjectBundle } from '../project';

/**
 * Perencana produksi otomatis: murni, tanpa I/O. Membaca kondisi project saat ini dan
 * memutuskan SATU langkah berikutnya. Karena tidak menyimpan state sendiri, pipeline bisa
 * dilanjutkan dari titik mana pun (tab ditutup, worker restart, langkah gagal lalu dicoba ulang).
 */

export const PIPELINE_KINDS = ['explainer', 'story'] as const;
export type PipelineKind = (typeof PIPELINE_KINDS)[number];

export type DbOp =
  | { op: 'narrator' }
  | { op: 'normalize'; shotIds: string[] }
  | { op: 'approve'; shotIds: string[] }
  | { op: 'fit'; durations: Record<string, number> }
  | { op: 'fallback_graphic'; graphics: Record<string, GraphicSpec> };

export type PlanStep =
  | { kind: 'ai'; key: string; label: string; action: ActionId; params: Record<string, unknown> }
  | { kind: 'db'; key: string; label: string; db: DbOp }
  | { kind: 'render'; key: 'render'; label: string }
  | { kind: 'wait'; key: string; label: string }
  | { kind: 'done'; key: 'done'; label: string }
  | { kind: 'fail'; key: string; label: string; error: string };

export interface PlanInput {
  kind: PipelineKind;
  input: { topic: string };
  bundle: ProjectBundle;
  /** Percobaan per kunci langkah (mis. "scene:2", "keyframes"). */
  attempts: Record<string, number>;
  /** Render milik pipeline ini (null = belum dimulai). */
  render: { status: string; url: string | null } | null;
}

/** Maksimal percobaan satu langkah sebelum pipeline dinyatakan gagal. */
export const MAX_ATTEMPTS = 3;
export const NARRATOR_NAME = 'Narator';

const LEAD = 0.2;
const TAIL = 0.3;
const GAP = 0.15;

/** Durasi shot yang pas dengan narasi yang ditempel ke shot itu (detik, 0,1 presisi). */
export function fittedDurations(b: ProjectBundle): Record<string, number> {
  const per = new Map<string, number[]>();
  for (const { line, shotId } of assignLines(b)) {
    if (!shotId) continue;
    const track = b.audio.find((a) => a.line_id === line.id && a.status === 'ready' && a.text === line.text);
    const sec = track?.duration_ms ? track.duration_ms / 1000 : line.estimatedSec;
    per.set(shotId, [...(per.get(shotId) ?? []), sec]);
  }
  const out: Record<string, number> = {};
  for (const [id, secs] of per) {
    const need = LEAD + secs.reduce((a, x) => a + x, 0) + GAP * (secs.length - 1) + TAIL;
    out[id] = Math.min(15, Math.max(2, Math.round(need * 10) / 10));
  }
  return out;
}

const pictured = (s: ProjectBundle['shots'][number]) => s.motion !== 'graphic';

function explainerStep(p: PlanInput): PlanStep {
  const b = p.bundle;
  const tried = (k: string) => p.attempts[k] ?? 0;

  if (!b.bible?.research?.trim()) return { kind: 'ai', key: 'research', label: 'Riset topik', action: 'research', params: { topic: p.input.topic } };

  const narrator = b.characters.find((c) => c.name.toLowerCase() === NARRATOR_NAME.toLowerCase());
  if (!narrator || !narrator.locked_at || !narrator.voice_id) return { kind: 'db', key: 'narrator', label: 'Menyiapkan suara narator', db: { op: 'narrator' } };

  const scenes = b.script?.content.scenes ?? [];
  if (!scenes.length) return { kind: 'ai', key: 'outline', label: 'Menyusun alur', action: 'outline', params: {} };

  const unwritten = scenes.findIndex((s) => !s.body?.trim());
  if (unwritten >= 0) return { kind: 'ai', key: `scene:${unwritten + 1}`, label: `Menulis narasi scene ${unwritten + 1}/${scenes.length}`, action: 'scene', params: { sceneNo: unwritten + 1 } };

  const noShots = scenes.findIndex((_, i) => !b.shots.some((s) => s.scene_no === i + 1));
  if (noShots >= 0) return { kind: 'ai', key: `shotlist:${noShots + 1}`, label: `Memecah scene ${noShots + 1}/${scenes.length} jadi shot`, action: 'shotlist', params: { sceneNo: noShots + 1, replace: false } };

  // Explainer: tidak pernah memakai video AI dan tidak menampilkan tokoh (narator hanya suara).
  const odd = b.shots.filter((s) => s.motion === 'ai' || s.character_ids.length > 0 || (s.motion === 'graphic' && !graphicSpecSchema.safeParse(s.graphic).success));
  if (odd.length) return { kind: 'db', key: 'normalize', label: 'Menyesuaikan shot untuk explainer', db: { op: 'normalize', shotIds: odd.map((s) => s.id) } };

  const needFrame = b.shots.filter((s) => pictured(s) && (s.keyframe_status === 'empty' || s.keyframe_status === 'failed'));
  if (needFrame.length) {
    // Ilustrasi yang terus gagal diganti teks kinetik dari narasinya, supaya video tetap jadi.
    if (tried('keyframes') >= MAX_ATTEMPTS - 1 && needFrame.every((s) => s.keyframe_status === 'failed')) {
      const graphics = Object.fromEntries(needFrame.map((s) => [s.id, kineticFrom(s.dialog ?? s.description)]));
      return { kind: 'db', key: 'fallback_graphic', label: 'Mengganti ilustrasi yang gagal dengan teks kinetik', db: { op: 'fallback_graphic', graphics } };
    }
    return { kind: 'ai', key: 'keyframes', label: `Menggambar ${needFrame.length} ilustrasi`, action: 'keyframe', params: { shotIds: needFrame.map((s) => s.id) } };
  }
  if (b.shots.some((s) => s.keyframe_status === 'queued' || s.keyframe_status === 'running')) return { kind: 'wait', key: 'keyframes', label: 'Menunggu ilustrasi selesai' };

  const unapproved = b.shots.filter((s) => pictured(s) && s.keyframe_status === 'ready' && !s.approved);
  if (unapproved.length) return { kind: 'db', key: 'approve', label: 'Menyetujui storyboard', db: { op: 'approve', shotIds: unapproved.map((s) => s.id) } };

  const lines = dialogLines(b);
  const missingVo = lines.filter((l) => !b.audio.some((a) => a.line_id === l.id && a.status === 'ready' && a.text === l.text));
  if (missingVo.length) return { kind: 'ai', key: 'vo', label: `Merekam narasi (${missingVo.length} kalimat)`, action: 'vo', params: { lineIds: missingVo.map((l) => l.id) } };

  // Durasi shot mengikuti panjang narasi SEBELUM klip dirender (klip tidak membeku di tengah kalimat).
  const fit = fittedDurations(b);
  const changes = Object.fromEntries(
    Object.entries(fit).filter(([id, d]) => {
      const s = b.shots.find((x) => x.id === id);
      return s && s.clip_status !== 'ready' && s.clip_status !== 'queued' && s.clip_status !== 'running' && Math.abs(Number(s.duration_sec) - d) > 0.05;
    }),
  );
  if (Object.keys(changes).length) return { kind: 'db', key: 'fit', label: 'Menyamakan durasi shot dengan narasi', db: { op: 'fit', durations: changes } };

  const needClip = b.shots.filter((s) => s.clip_status === 'empty' || s.clip_status === 'failed');
  if (needClip.length) return { kind: 'ai', key: 'clips', label: `Menganimasikan ${needClip.length} shot`, action: 'clip', params: { shotIds: needClip.map((s) => s.id) } };
  if (b.shots.some((s) => s.clip_status === 'queued' || s.clip_status === 'running')) return { kind: 'wait', key: 'clips', label: 'Menunggu animasi shot selesai' };

  if (!p.render || p.render.status === 'failed') return { kind: 'render', key: 'render', label: 'Merakit & merender video' };
  if (p.render.status !== 'ready') return { kind: 'wait', key: 'render', label: 'Menunggu render video' };
  return { kind: 'done', key: 'done', label: 'Video selesai' };
}

/** Teks kinetik dari kalimat narasi (maks 12 kata), dipakai saat ilustrasi gagal dibuat. */
export function kineticFrom(text: string): GraphicSpec {
  const words = text.replace(/\s+/g, ' ').trim().split(' ').filter(Boolean).slice(0, 12).join(' ');
  return words ? { ...sampleGraphic('kinetic'), text: words.slice(0, 160) } as GraphicSpec : sampleGraphic('kinetic');
}

/** Langkah berikutnya. Kunci langkah yang sudah dicoba MAX_ATTEMPTS kali menghasilkan 'fail'. */
export function nextStep(p: PlanInput): PlanStep {
  if (p.kind !== 'explainer') return { kind: 'fail', key: 'kind', label: 'Belum tersedia', error: 'Autopilot cerita belum tersedia.' };
  const step = explainerStep(p);
  if ((step.kind === 'ai' || step.kind === 'render') && (p.attempts[step.key] ?? 0) >= MAX_ATTEMPTS)
    return { kind: 'fail', key: step.key, label: step.label, error: `Langkah "${step.label}" gagal ${MAX_ATTEMPTS} kali.` };
  return step;
}

/** Urutan tahap untuk indikator progres di UI. */
export const EXPLAINER_STAGES = [
  { id: 'research', label: 'Riset' },
  { id: 'script', label: 'Naskah narasi' },
  { id: 'shots', label: 'Shot list' },
  { id: 'frames', label: 'Ilustrasi' },
  { id: 'vo', label: 'Narasi suara' },
  { id: 'clips', label: 'Animasi' },
  { id: 'render', label: 'Render' },
] as const;

/** Petakan kunci langkah ke tahap UI. */
export function stageOf(key: string): (typeof EXPLAINER_STAGES)[number]['id'] | 'done' {
  if (key === 'research') return 'research';
  if (key === 'narrator' || key === 'outline' || key.startsWith('scene:')) return 'script';
  if (key.startsWith('shotlist:') || key === 'normalize') return 'shots';
  if (key === 'keyframes' || key === 'approve' || key === 'fallback_graphic') return 'frames';
  if (key === 'vo' || key === 'fit') return 'vo';
  if (key === 'clips') return 'clips';
  if (key === 'render') return 'render';
  return 'done';
}
