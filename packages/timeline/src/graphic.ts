import { z } from 'zod';
import { assColor, assTime, escapeAss } from './ass';
import { outputSize, type Quality } from './compile';
import { joinCommand, type RemoteCommand } from './remote';
import type { Timeline } from './schema';

/**
 * Motion graphic: shot tanpa model video AI. Animasi (angka naik, kata muncul, batang tumbuh)
 * digambar libass dari file ASS di atas latar polos atau frame kunci yang diredupkan, lalu
 * dirender FFmpeg (Rendi) jadi klip biasa. Deterministik dan tanpa biaya video AI.
 */

const line = (max: number) => z.string().trim().min(1).max(max);
const opt = (max: number) => z.string().trim().max(max).optional();
const num = z.number().finite().min(-1e12).max(1e12);

export const GRAPHIC_THEMES = ['malam', 'kertas', 'neon'] as const;
export type GraphicTheme = (typeof GRAPHIC_THEMES)[number];

const common = {
  theme: z.enum(GRAPHIC_THEMES).default('malam'),
  /** solid = latar warna tema; frame = frame kunci shot, diburamkan & diredupkan. */
  backdrop: z.enum(['solid', 'frame']).default('solid'),
};

export const statGraphicSchema = z.object({
  template: z.literal('stat'),
  value: num,
  decimals: z.number().int().min(0).max(2).default(0),
  prefix: opt(8),
  suffix: opt(12),
  label: line(80),
  source: opt(80),
  ...common,
});

export const kineticGraphicSchema = z.object({
  template: z.literal('kinetic'),
  /** Kata atau frasa di antara *bintang* diberi warna aksen. */
  text: line(160),
  ...common,
});

export const barsGraphicSchema = z.object({
  template: z.literal('bars'),
  title: opt(60),
  unit: opt(12),
  decimals: z.number().int().min(0).max(2).default(0),
  items: z.array(z.object({ label: line(24), value: z.number().finite().min(0).max(1e12) })).min(2).max(6),
  source: opt(80),
  ...common,
});

export const graphicSpecSchema = z.discriminatedUnion('template', [statGraphicSchema, kineticGraphicSchema, barsGraphicSchema]);
export type GraphicSpec = z.infer<typeof graphicSpecSchema>;
export type GraphicTemplate = GraphicSpec['template'];

export const GRAPHIC_TEMPLATE_META: Record<GraphicTemplate, { label: string; hint: string }> = {
  stat: { label: 'Angka besar', hint: 'Satu angka naik dari nol, dengan keterangan dan sumber.' },
  kinetic: { label: 'Teks kinetik', hint: 'Kalimat muncul kata demi kata; *kata* diberi warna aksen.' },
  bars: { label: 'Perbandingan batang', hint: '2–6 batang tumbuh bergantian, nilai terbesar disorot.' },
};

export const GRAPHIC_THEME_META: Record<GraphicTheme, { label: string; bg: string; ink: string; muted: string; accent: string; track: string }> = {
  malam: { label: 'Malam (amber)', bg: '#12161C', ink: '#F3F0E8', muted: '#8A8F98', accent: '#F0A63A', track: '#3A4250' },
  kertas: { label: 'Kertas', bg: '#F4EAD5', ink: '#17313B', muted: '#6B6B6B', accent: '#E4572E', track: '#C9BBA0' },
  neon: { label: 'Neon', bg: '#0B0B14', ink: '#FFFFFF', muted: '#7C7C9A', accent: '#3DF5E0', track: '#2A2A44' },
};

/** Contoh isi awal per template (dipakai UI saat kreator memilih template). */
export function sampleGraphic(template: GraphicTemplate): GraphicSpec {
  switch (template) {
    case 'stat':
      return { template, value: 72, decimals: 0, suffix: '%', label: 'penonton berhenti menonton di 3 detik pertama', theme: 'malam', backdrop: 'solid' };
    case 'kinetic':
      return { template, text: 'Yang kamu lihat *bukan* yang sebenarnya terjadi.', theme: 'malam', backdrop: 'solid' };
    case 'bars':
      return { template, title: 'Waktu layar per hari', unit: 'jam', decimals: 1, items: [{ label: 'Remaja', value: 7.4 }, { label: 'Dewasa', value: 5.1 }, { label: 'Lansia', value: 2.3 }], theme: 'malam', backdrop: 'solid' };
  }
}

/** Format angka gaya Indonesia: 12.345,6 */
export function formatNumber(v: number, decimals = 0): string {
  const fixed = Math.abs(v).toFixed(decimals);
  const [int, frac] = fixed.split('.');
  const grouped = int!.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${v < 0 ? '-' : ''}${grouped}${frac ? `,${frac}` : ''}`;
}

const easeOut = (x: number) => 1 - Math.pow(1 - x, 3);
const r = Math.round;

interface Ctx { W: number; H: number; u: number; D: number; c: (typeof GRAPHIC_THEME_META)[GraphicTheme] }

function header(W: number, H: number, u: number, theme: GraphicTheme, framed: boolean): string {
  const c = GRAPHIC_THEME_META[theme];
  // Di atas frame kunci, teks diberi outline gelap supaya tetap terbaca.
  const ol = (size: number) => (framed ? Math.max(1, r(size / 22)) : 0);
  const m = r(W * 0.09);
  const style = (name: string, font: string, size: number, color: string, bold: boolean) =>
    `Style: ${name},${font},${r(size)},${assColor(color)},${assColor(color)},&H00000000,&H80000000,${bold ? -1 : 0},0,0,0,100,100,0,0,1,${name === 'Shape' ? 0 : ol(size)},${framed && name !== 'Shape' ? 1 : 0},5,${m},${m},0,1`;
  return `[Script Info]
ScriptType: v4.00+
PlayResX: ${W}
PlayResY: ${H}
WrapStyle: 0
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
${style('Big', 'Bricolage Grotesque', u * 0.2, c.ink, true)}
${style('Title', 'Bricolage Grotesque', u * 0.06, c.ink, true)}
${style('Body', 'IBM Plex Sans', u * 0.055, c.ink, false)}
${style('Small', 'IBM Plex Sans', u * 0.032, framed ? c.ink : c.muted, false)}
${style('Shape', 'IBM Plex Sans', 20, c.ink, false)}

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;
}

const ev = (start: number, end: number, style: string, text: string, layer = 0) => `Dialogue: ${layer},${assTime(start)},${assTime(end)},${style},,0,0,0,,${text}`;
const rect = (w: number, h: number) => `m 0 0 l ${r(w)} 0 l ${r(w)} ${r(h)} l 0 ${r(h)}`;

function source(x: Ctx, text: string | undefined, at: number): string[] {
  if (!text) return [];
  return [ev(at, x.D, 'Small', `{\\an2\\pos(${r(x.W / 2)},${r(x.H - x.H * 0.07)})\\fad(300,0)}Sumber: ${escapeAss(text)}`)];
}

function statEvents(x: Ctx, s: z.infer<typeof statGraphicSchema>): string[] {
  const t0 = 0.25;
  const t1 = Math.max(t0 + 0.4, Math.min(1.8, x.D * 0.55));
  const final = `${s.prefix ?? ''}${formatNumber(s.value, s.decimals)}${s.suffix ?? ''}`;
  // Perkecil angka panjang supaya muat satu baris.
  const size = Math.min(x.u * 0.22, (x.W * 0.84) / Math.max(1, final.length * 0.62));
  const cy = x.H * 0.44;
  const out: string[] = [];
  const steps = Math.max(6, Math.round((t1 - t0) * 15));
  for (let k = 0; k <= steps; k++) {
    const a = t0 + ((t1 - t0) * k) / steps;
    const b = k === steps ? x.D : t0 + ((t1 - t0) * (k + 1)) / steps;
    const v = k === steps ? s.value : s.value * easeOut(k / steps);
    const pop = k === steps ? '\\t(0,140,\\fscx108\\fscy108)\\t(140,320,\\fscx100\\fscy100)' : '';
    const text = `${s.prefix ?? ''}${formatNumber(v, s.decimals)}${s.suffix ?? ''}`;
    out.push(ev(a, b, 'Big', `{\\an5\\pos(${r(x.W / 2)},${r(cy)})\\fs${r(size)}\\c${assColor(x.c.accent)}${pop}}${escapeAss(text)}`));
  }
  const barW = x.W * 0.28;
  const lineY = cy + size * 0.62;
  out.push(ev(t1 - 0.1, x.D, 'Shape', `{\\an7\\pos(${r(x.W / 2 - barW / 2)},${r(lineY)})\\p1\\bord0\\shad0\\c${assColor(x.c.accent)}\\fscx0\\t(0,350,0.5,\\fscx100)}${rect(barW, x.u * 0.012)}{\\p0}`));
  out.push(ev(t0 + 0.45, x.D, 'Body', `{\\an8\\pos(${r(x.W / 2)},${r(lineY + x.u * 0.05)})\\fad(300,0)}${escapeAss(s.label)}`));
  return [...out, ...source(x, s.source, t1)];
}

/** Pecah teks jadi kata; frasa di antara *bintang* ditandai sebagai aksen. */
export function kineticWords(text: string): { w: string; accent: boolean }[] {
  const out: { w: string; accent: boolean }[] = [];
  let on = false;
  for (const raw of text.split(/\s+/).filter(Boolean)) {
    let w = raw;
    const opens = w.startsWith('*');
    if (opens) {
      on = true;
      w = w.slice(1);
    }
    const closes = /\*[^\p{L}\p{N}]*$/u.test(w);
    const accent = on;
    if (closes) {
      w = w.replace(/\*([^\p{L}\p{N}]*)$/u, '$1');
      on = false;
    }
    w = w.replace(/\*/g, '');
    if (w) out.push({ w, accent });
  }
  return out;
}

function kineticEvents(x: Ctx, s: z.infer<typeof kineticGraphicSchema>): string[] {
  const words = kineticWords(s.text);
  if (!words.length) return [];
  const chars = s.text.length;
  const size = x.u * (chars <= 40 ? 0.11 : chars <= 90 ? 0.09 : 0.075);
  const start = 0.2;
  const step = Math.max(0.12, Math.min(0.45, (x.D * 0.6) / words.length));
  const out: string[] = [];
  // Semua kata selalu ada di layout (yang belum muncul transparan), jadi baris tidak bergeser saat kata bertambah.
  words.forEach((_, k) => {
    const a = start + k * step;
    const b = k === words.length - 1 ? x.D : start + (k + 1) * step;
    if (a >= x.D) return;
    const text = words
      .map((w, i) => {
        const color = `\\c${assColor(w.accent ? x.c.accent : x.c.ink)}`;
        if (i < k) return `{${color}\\alpha&H00&\\blur0}${escapeAss(w.w)}`;
        if (i > k) return `{${color}\\alpha&HFF&}${escapeAss(w.w)}`;
        return `{${color}\\alpha&HFF&\\blur6\\t(0,160,\\alpha&H00&\\blur0)}${escapeAss(w.w)}`;
      })
      .join(' ');
    out.push(ev(a, Math.min(b, x.D), 'Title', `{\\an5\\q0\\pos(${r(x.W / 2)},${r(x.H / 2)})\\fs${r(size)}}${text}`));
  });
  return out;
}

function barsEvents(x: Ctx, s: z.infer<typeof barsGraphicSchema>): string[] {
  const out: string[] = [];
  const n = s.items.length;
  const max = Math.max(...s.items.map((i) => i.value), 1e-9);
  const area = x.H * (x.H > x.W ? 0.56 : 0.6);
  const rh = Math.min(x.u * 0.3, area / n);
  // Blok batang di tengah layar (sedikit turun bila ada judul).
  const top = (x.H - n * rh) / 2 + (s.title ? x.u * 0.04 : 0);
  const bh = rh * 0.45;
  const x0 = x.W * 0.1;
  const valueText = (v: number) => `${formatNumber(v, s.decimals)}${s.unit ? ` ${s.unit}` : ''}`;
  const valueSize = Math.min(x.u * 0.055, Math.max(x.u * 0.034, rh * 0.34));
  // Sisakan ruang untuk teks nilai di kanan batang terpanjang (perkiraan lebar huruf 0,58 em).
  const widest = Math.max(...s.items.map((i) => valueText(i.value).length)) * valueSize * 0.58 + x.u * 0.04;
  const maxW = Math.max(x.W * 0.3, Math.min(x.W * 0.62, x.W * 0.9 - x0 - widest));
  const grow = Math.max(0.4, Math.min(1.2, x.D * 0.4));
  const labelSize = Math.max(x.u * 0.034, rh * 0.2);
  if (s.title) out.push(ev(0.1, x.D, 'Title', `{\\an2\\pos(${r(x.W / 2)},${r(top - x.u * 0.1)})\\fad(250,0)}${escapeAss(s.title)}`));
  s.items.forEach((it, i) => {
    const d = 0.3 + i * 0.15;
    if (d >= x.D) return;
    const y = top + i * rh + rh * 0.42;
    const w = Math.max(4, (maxW * it.value) / max);
    const color = it.value === max ? x.c.accent : x.c.track;
    out.push(ev(d, x.D, 'Body', `{\\an1\\pos(${r(x0)},${r(y - x.u * 0.01)})\\fs${r(labelSize)}\\fad(200,0)}${escapeAss(it.label)}`));
    out.push(ev(d, x.D, 'Shape', `{\\an7\\pos(${r(x0)},${r(y)})\\p1\\bord0\\shad0\\c${assColor(color)}\\fscx0\\t(0,${r(grow * 1000)},0.5,\\fscx100)}${rect(w, bh)}{\\p0}`));
    const value = valueText(it.value);
    const vAt = Math.min(x.D, d + grow * 0.8);
    out.push(ev(vAt, x.D, 'Body', `{\\an4\\pos(${r(x0 + w + x.u * 0.025)},${r(y + bh / 2)})\\b1\\fs${r(valueSize)}\\fad(200,0)}${escapeAss(value)}`));
  });
  return [...out, ...source(x, s.source, Math.min(x.D, 0.3 + n * 0.15 + grow))];
}

/** File ASS animasi motion graphic untuk satu shot. */
export function graphicToAss(spec: GraphicSpec, o: { width: number; height: number; durationSec: number }): string {
  const W = o.width;
  const H = o.height;
  const u = Math.min(W, H);
  const x: Ctx = { W, H, u, D: Math.max(0.5, o.durationSec), c: GRAPHIC_THEME_META[spec.theme] };
  const events = spec.template === 'stat' ? statEvents(x, spec) : spec.template === 'kinetic' ? kineticEvents(x, spec) : barsEvents(x, spec);
  return header(W, H, u, spec.theme, spec.backdrop === 'frame') + events.join('\n') + '\n';
}

/** Perintah FFmpeg remote: latar (warna tema atau frame kunci redup) + animasi ASS → klip MP4. */
export function graphicClipCommand(o: {
  spec: GraphicSpec; assUrl: string; frameUrl?: string | null; durationSec: number; aspect: Timeline['aspect']; quality?: Quality; fps?: number; outputName: string;
}): RemoteCommand {
  const { width: W, height: H } = outputSize(o.aspect, o.quality ?? '720p');
  const fps = o.fps ?? 30;
  const D = Math.max(0.5, o.durationSec);
  const frames = Math.max(1, Math.round(D * fps));
  const useFrame = o.spec.backdrop === 'frame' && Boolean(o.frameUrl);
  const bg = GRAPHIC_THEME_META[o.spec.theme].bg.replace('#', '0x');
  const inputs = useFrame
    ? ['-loop', '1', '-framerate', String(fps), '-i', '{{in_img}}']
    : ['-f', 'lavfi', '-i', `color=c=${bg}:s=${W}x${H}:r=${fps}:d=${D}`];
  const pre = useFrame ? `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},gblur=sigma=14,eq=brightness=-0.35:saturation=0.55,` : '';
  const vf = `${pre}subtitles='{{in_sub}}',fps=${fps},format=yuv420p`;
  const args = ['-hide_banner', '-y', ...inputs, '-vf', vf, '-frames:v', String(frames), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '{{out_1}}'];
  return {
    command: joinCommand(args),
    inputFiles: { in_sub: o.assUrl, ...(useFrame ? { in_img: o.frameUrl! } : {}) },
    outputFiles: { out_1: o.outputName },
    duration: D,
  };
}
