import { describe, expect, it } from 'vitest';
import { SAMPLE_EXPLAINER_OUTLINE, SAMPLE_EXPLAINER_RESEARCH, SAMPLE_EXPLAINER_SCENES, sampleExplainerShots } from '@atomo/prompt-engine';
import { graphicSpecSchema } from '@atomo/timeline';
import type { Row } from '@atomo/db';
import type { ProjectBundle } from '../project';
import { dialogLines } from '../ai/context';
import { fittedDurations, kineticFrom, MAX_ATTEMPTS, nextStep, stageOf, type PlanInput, type PlanStep } from './plan';

function emptyBundle(): ProjectBundle {
  return {
    project: { id: 'p', workspace_id: 'w', title: 'Langit', format: 'explainer', genre: 'edukasi', aspect_ratio: '9:16', visual_style: 'kartun 2d', language: 'id', target_duration_sec: 60, episode_count: 1 } as Row<'projects'>,
    bible: null,
    episodes: [],
    episode: { id: 'e', number: 1 } as Row<'episodes'>,
    characters: [],
    script: null,
    shots: [],
    audio: [],
    renders: [],
    timeline: null,
  };
}

let seq = 0;
const uid = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`;

/** Terapkan satu langkah ke bundle in-memory, meniru hasil runner + worker dalam mode mock. */
function apply(b: ProjectBundle, st: PlanStep, state: { render: PlanInput['render']; failFrames?: boolean }) {
  if (st.kind === 'ai') {
    switch (st.action) {
      case 'research':
        b.bible = { research: SAMPLE_EXPLAINER_RESEARCH, topic: 'Kenapa langit biru' } as Row<'series_bible'>;
        return;
      case 'outline':
        b.script = { id: 's', version: 1, content: { scenes: SAMPLE_EXPLAINER_OUTLINE.scenes.map((s) => ({ heading: s.heading, body: '' })) } };
        return;
      case 'scene': {
        const n = st.params.sceneNo as number;
        b.script!.content.scenes[n - 1] = { heading: b.script!.content.scenes[n - 1]!.heading, body: SAMPLE_EXPLAINER_SCENES[n - 1]! };
        return;
      }
      case 'shotlist': {
        const n = st.params.sceneNo as number;
        sampleExplainerShots(n).shots.forEach((sh, i) =>
          b.shots.push({
            id: uid(), scene_no: n, order_index: i, duration_sec: sh.durationSec, dialog: sh.dialog, description: sh.description,
            // AI kadang tetap memberi "ai" / tokoh: planner harus menormalkannya.
            motion: n === 1 && i === 0 ? 'ai' : sh.motionType, graphic: sh.graphic ?? null, character_ids: n === 1 && i === 0 ? ['c-narator'] : [],
            keyframe_status: 'empty', clip_status: 'empty', approved: false,
          } as unknown as Row<'shots'>),
        );
        return;
      }
      case 'keyframe':
        for (const s of b.shots) if ((st.params.shotIds as string[]).includes(s.id)) s.keyframe_status = state.failFrames ? 'failed' : 'ready';
        return;
      case 'vo':
        for (const l of dialogLines(b))
          if ((st.params.lineIds as string[]).includes(l.id))
            b.audio.push({ id: uid(), line_id: l.id, text: l.text, status: 'ready', duration_ms: Math.round(l.estimatedSec * 1000) } as unknown as Row<'audio_tracks'>);
        return;
      case 'clip':
        for (const s of b.shots) if ((st.params.shotIds as string[]).includes(s.id)) s.clip_status = 'ready';
        return;
    }
    throw new Error(`aksi tak terduga ${st.action}`);
  }
  if (st.kind === 'db') {
    const d = st.db;
    if (d.op === 'narrator') b.characters.push({ id: 'c-narator', name: 'Narator', locked_at: 'now', voice_id: 'v' } as unknown as Row<'characters'>);
    if (d.op === 'normalize')
      for (const s of b.shots)
        if (d.shotIds.includes(s.id)) Object.assign(s, { motion: s.motion === 'ai' ? 'camera' : s.motion, character_ids: [] });
    if (d.op === 'approve') for (const s of b.shots) if (d.shotIds.includes(s.id)) s.approved = true;
    if (d.op === 'fit') for (const s of b.shots) if (d.durations[s.id] !== undefined) s.duration_sec = d.durations[s.id]!;
    if (d.op === 'fallback_graphic') for (const s of b.shots) if (d.graphics[s.id]) Object.assign(s, { motion: 'graphic', graphic: d.graphics[s.id] });
    return;
  }
  if (st.kind === 'render') state.render = { status: 'ready', url: 'https://x/v.mp4' };
}

function run(opts: { failFrames?: boolean } = {}) {
  seq = 0;
  const b = emptyBundle();
  const attempts: Record<string, number> = {};
  const state: { render: PlanInput['render']; failFrames?: boolean } = { render: null, failFrames: opts.failFrames };
  const steps: PlanStep[] = [];
  for (let i = 0; i < 60; i++) {
    const st = nextStep({ kind: 'explainer', input: { topic: 'Kenapa langit biru di siang hari' }, bundle: b, attempts, render: state.render });
    steps.push(st);
    if (st.kind === 'done' || st.kind === 'fail') break;
    if (st.kind !== 'wait') attempts[st.key] = (attempts[st.key] ?? 0) + 1;
    apply(b, st, state);
  }
  return { b, steps, keys: steps.map((s) => s.key) };
}

describe('perencana pipeline explainer', () => {
  it('berjalan dari kosong sampai video jadi, urutan langkah benar, tanpa video AI', () => {
    const { b, steps, keys } = run();
    expect(steps.at(-1)?.kind).toBe('done');
    expect(keys).toEqual([
      'research', 'narrator', 'outline', 'scene:1', 'scene:2', 'scene:3', 'shotlist:1', 'shotlist:2', 'shotlist:3',
      'normalize', 'keyframes', 'approve', 'vo', 'fit', 'clips', 'render', 'done',
    ]);
    expect(b.shots.every((s) => s.motion !== 'ai' && s.character_ids.length === 0)).toBe(true);
    // Shot angka besar dari riset tetap motion graphic dan tidak digambar.
    const gfx = b.shots.filter((s) => s.motion === 'graphic');
    expect(gfx).toHaveLength(1);
    const kf = steps.find((s) => s.key === 'keyframes');
    expect(kf?.kind === 'ai' && (kf.params.shotIds as string[]).includes(gfx[0]!.id)).toBe(false);
    // Semua kalimat narasi punya VO, dan durasi shot cukup untuk narasinya.
    expect(dialogLines(b).every((l) => b.audio.some((a) => a.line_id === l.id))).toBe(true);
    const fit = fittedDurations(b);
    for (const s of b.shots) if (fit[s.id] !== undefined) expect(Number(s.duration_sec)).toBe(fit[s.id]);
    expect(keys.map(stageOf)).toContain('frames');
  });

  it('parameter langkah AI lolos validasi aksi', async () => {
    const { actionParams } = await import('../ai/actions');
    for (const st of run().steps)
      if (st.kind === 'ai') expect(actionParams[st.action].safeParse(st.params).success, st.key).toBe(true);
  });

  it('ilustrasi yang terus gagal diganti teks kinetik, video tetap jadi', () => {
    const { b, keys, steps } = run({ failFrames: true });
    expect(keys.filter((k) => k === 'keyframes')).toHaveLength(MAX_ATTEMPTS - 1);
    expect(keys).toContain('fallback_graphic');
    expect(steps.at(-1)?.kind).toBe('done');
    expect(b.shots.every((s) => s.motion === 'graphic' && graphicSpecSchema.safeParse(s.graphic).success)).toBe(true);
  });

  it('menunggu job media yang sedang berjalan dan gagal setelah batas percobaan', () => {
    const b = emptyBundle();
    b.bible = { research: 'x' } as Row<'series_bible'>;
    b.characters = [{ id: 'n', name: 'Narator', locked_at: 'now', voice_id: 'v' } as unknown as Row<'characters'>];
    b.script = { id: 's', version: 1, content: { scenes: [{ heading: 'A', body: SAMPLE_EXPLAINER_SCENES[0]! }] } };
    b.shots = [{ id: 'a', scene_no: 1, motion: 'camera', character_ids: [], keyframe_status: 'running', clip_status: 'empty', approved: false, dialog: 'x', description: 'x', duration_sec: 3 } as unknown as Row<'shots'>];
    const base = { kind: 'explainer' as const, input: { topic: 'Kenapa langit biru' }, bundle: b, render: null };
    expect(nextStep({ ...base, attempts: {} }).kind).toBe('wait');
    b.shots[0]!.keyframe_status = 'empty';
    expect(nextStep({ ...base, attempts: { keyframes: 1 } }).kind).toBe('ai');
    expect(nextStep({ ...base, attempts: { keyframes: MAX_ATTEMPTS } })).toMatchObject({ kind: 'fail', key: 'keyframes' });
    expect(nextStep({ ...base, kind: 'story', attempts: {} }).kind).toBe('fail');
  });

  it('render gagal dicoba ulang, render berjalan ditunggu', () => {
    const { b } = run();
    const base = { kind: 'explainer' as const, input: { topic: 'Kenapa langit biru' }, bundle: b, attempts: { render: 1 } };
    expect(nextStep({ ...base, render: { status: 'running', url: null } }).kind).toBe('wait');
    expect(nextStep({ ...base, render: { status: 'failed', url: null } }).kind).toBe('render');
  });

  it('teks kinetik cadangan valid dan ringkas', () => {
    const g = kineticFrom('Cahaya biru   terhambur ke segala arah langit sehingga seluruh kubah langit tampak biru cerah sepanjang siang hari');
    expect(graphicSpecSchema.safeParse(g).success).toBe(true);
    expect(g.template === 'kinetic' && g.text.split(' ').length).toBe(12);
  });
});
