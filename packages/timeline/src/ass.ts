import { z } from 'zod';
import type { Subtitle, Timeline } from './schema';

/**
 * Gaya subtitle saat render.
 * - word: per kata (kata aktif amber + efek pop, kata berikutnya abu-abu, 2–6 kata per tampilan)
 * - karaoke: satu baris penuh dengan sapuan warna \k
 * - plain: teks biasa
 * - none: tanpa subtitle (watermark tetap ditulis)
 */
export const captionStyleSchema = z.enum(['word', 'karaoke', 'plain', 'none']);
export type CaptionStyle = z.infer<typeof captionStyleSchema>;

export const CAPTION_STYLE_LABEL: Record<CaptionStyle, string> = {
  word: 'Per kata (sorot + pop)',
  karaoke: 'Karaoke satu baris',
  plain: 'Teks biasa',
  none: 'Tanpa subtitle',
};

/** Gaya bawaan bila render tidak memilih: per kata untuk vertikal, teks biasa untuk lanskap. */
export function defaultCaptionStyle(aspect: string): CaptionStyle {
  return aspect === '9:16' || aspect === '1:1' ? 'word' : 'plain';
}

export function assTime(sec: number): string {
  const cs = Math.round(Math.max(0, sec) * 100);
  const h = Math.floor(cs / 360000);
  const m = Math.floor(cs / 6000) % 60;
  const s = Math.floor(cs / 100) % 60;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}`;
}

export function escapeAss(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\{/g, '(').replace(/\}/g, ')').replace(/\r?\n/g, '\\N');
}

/** Warna ASS (&HAABBGGRR) dari hex #RRGGBB. */
export function assColor(hex: string): string {
  const h = hex.replace('#', '');
  return `&H00${h.slice(4, 6)}${h.slice(2, 4)}${h.slice(0, 2)}&`.toUpperCase();
}

export interface WordCaptionOpts {
  /** Maks kata per tampilan. */
  maxWords?: number;
  /** Maks karakter per tampilan. */
  maxChars?: number;
  /** Jeda (detik) antar-kata yang memaksa tampilan baru. */
  maxGap?: number;
  /** Tahan tampilan terakhir setelah kata terakhir (detik), tanpa menabrak tampilan berikutnya. */
  hold?: number;
  activeColor?: string;
  pastColor?: string;
  futureColor?: string;
  /** Skala awal kata aktif (%), menyusut ke 100 dalam popMs. 100 = tanpa pop. */
  popScale?: number;
  popMs?: number;
}

interface TimedWord { w: string; start: number; end: number }
export interface WordChunk { words: TimedWord[]; start: number; end: number }

const PUNCT_ONLY = /^[\p{P}\p{S}]+$/u;

/** Ratakan semua subtitle jadi daftar kata bertimestamp (kata tanda baca saja ditempel ke kata sebelumnya). */
export function timedWords(subs: readonly Subtitle[]): TimedWord[] {
  const out: TimedWord[] = [];
  for (const s of [...subs].sort((a, b) => a.start - b.start)) {
    const words = s.words?.length
      ? s.words.filter((w) => w.w.trim()).map((w) => ({ t: w.t, w: w.w.trim() }))
      : spread(s);
    const items: TimedWord[] = [];
    words.forEach((w, i) => {
      const next = words[i + 1]?.t;
      const end = Math.min(s.end, next ?? s.end);
      if (PUNCT_ONLY.test(w.w) && items.length) {
        const prev = items[items.length - 1]!;
        prev.w += w.w;
        prev.end = Math.max(prev.end, end);
        return;
      }
      items.push({ w: w.w, start: Math.max(s.start, w.t), end: Math.max(Math.max(s.start, w.t) + 0.05, end) });
    });
    out.push(...items);
  }
  return out;
}

/** Subtitle tanpa timestamp per kata: bagi durasi menurut panjang kata. */
function spread(s: Subtitle): { t: number; w: string }[] {
  const ws = s.text.split(/\s+/).filter(Boolean);
  const total = ws.reduce((a, w) => a + w.length + 1, 0) || 1;
  let t = s.start;
  return ws.map((w) => {
    const item = { t, w };
    t += ((s.end - s.start) * (w.length + 1)) / total;
    return item;
  });
}

/** Kelompokkan kata jadi tampilan pendek: putus di akhir kalimat, jeda panjang, atau batas kata/karakter. */
export function chunkWords(words: readonly TimedWord[], o: Pick<WordCaptionOpts, 'maxWords' | 'maxChars' | 'maxGap'> = {}): WordChunk[] {
  const maxWords = o.maxWords ?? 4;
  const maxChars = o.maxChars ?? 24;
  const maxGap = o.maxGap ?? 0.6;
  const out: WordChunk[] = [];
  let cur: TimedWord[] = [];
  const flush = () => {
    if (cur.length) out.push({ words: cur, start: cur[0]!.start, end: cur[cur.length - 1]!.end });
    cur = [];
  };
  for (const w of words) {
    const prev = cur[cur.length - 1];
    const chars = cur.reduce((n, x) => n + x.w.length + 1, 0) + w.w.length;
    const endsSentence = prev && /[.!?…]["')\]]?$/.test(prev.w);
    if (prev && (cur.length >= maxWords || chars > maxChars || w.start - prev.end > maxGap || endsSentence)) flush();
    cur.push(w);
  }
  flush();
  return out;
}

/**
 * Event ASS subtitle per kata: satu event per kata aktif, kata yang sudah lewat putih,
 * kata aktif amber dengan efek pop kecil, kata berikutnya abu-abu.
 */
export function wordCaptionEvents(subs: readonly Subtitle[], o: WordCaptionOpts = {}, style = 'Default'): string[] {
  const hold = o.hold ?? 0.25;
  const on = assColor(o.activeColor ?? '#F0A63A');
  const past = assColor(o.pastColor ?? '#FFFFFF');
  const future = assColor(o.futureColor ?? '#8A8A8A');
  const pop = o.popScale ?? 112;
  const popMs = o.popMs ?? 120;
  const chunks = chunkWords(timedWords(subs), o);
  const lines: string[] = [];
  chunks.forEach((c, ci) => {
    const nextStart = chunks[ci + 1]?.start ?? Infinity;
    const chunkEnd = Math.min(c.end + hold, nextStart);
    c.words.forEach((_, ai) => {
      const start = c.words[ai]!.start;
      const end = ai < c.words.length - 1 ? c.words[ai + 1]!.start : chunkEnd;
      if (end - start < 0.01) return;
      const text = c.words
        .map((w, i) => {
          const word = escapeAss(w.w);
          if (i < ai) return `{\\c${past}}${word}`;
          if (i > ai) return `{\\c${future}}${word}`;
          const anim = pop > 100 ? `\\fscx${pop}\\fscy${pop}\\t(0,${popMs},\\fscx100\\fscy100)` : '';
          return `{\\c${on}${anim}}${word}{\\fscx100\\fscy100}`;
        })
        .join(' ');
      lines.push(`Dialogue: 0,${assTime(start)},${assTime(end)},${style},,0,0,0,,${text}`);
    });
  });
  return lines;
}

/**
 * Subtitle gaya short-form (ASS).
 * style 'word' = sorot per kata, 'karaoke' = sapuan \k satu baris, 'plain' = teks biasa, 'none' = tanpa subtitle.
 * `karaoke: true` (lama) setara style 'karaoke'.
 */
export function toAss(
  subs: readonly Subtitle[],
  size: { width: number; height: number },
  opts: { style?: CaptionStyle; karaoke?: boolean; font?: string; watermark?: { text: string; untilSec: number }; word?: WordCaptionOpts } = {},
): string {
  const style: CaptionStyle = opts.style ?? (opts.karaoke ? 'karaoke' : 'plain');
  const vertical = size.height > size.width;
  const wordMode = style === 'word';
  // Per kata lebih besar & tebal: hanya 2–4 kata di layar.
  const fontSize = Math.round((vertical ? size.width : size.height) * (vertical ? (wordMode ? 0.072 : 0.062) : wordMode ? 0.062 : 0.055));
  const marginV = Math.round(size.height * (vertical ? (wordMode ? 0.24 : 0.2) : 0.08));
  const font = opts.font ?? 'IBM Plex Sans';
  const outline = Math.max(2, Math.round(fontSize / (wordMode ? 9 : 12)));
  const header = `[Script Info]
ScriptType: v4.00+
PlayResX: ${size.width}
PlayResY: ${size.height}
WrapStyle: 0
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Watermark,${font},${Math.round(fontSize * 0.45)},&H8CFFFFFF,&H8CFFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,9,${Math.round(size.width * 0.03)},${Math.round(size.width * 0.03)},${Math.round(size.height * 0.025)},1
Style: Default,${font},${fontSize},&H00FFFFFF,&H003AA6F0,&H00000000,&H64000000,-1,0,0,0,100,100,0,0,1,${outline},${wordMode ? 2 : 1},2,${Math.round(size.width * 0.08)},${Math.round(size.width * 0.08)},${marginV},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;
  let lines: string[];
  if (style === 'none') lines = [];
  else if (style === 'word') lines = wordCaptionEvents(subs, { maxWords: vertical ? 4 : 6, maxChars: vertical ? 24 : 40, ...opts.word });
  else
    lines = [...subs]
      .sort((a, b) => a.start - b.start)
      .map((s) => {
        let text: string;
        if (style === 'karaoke' && s.words?.length) {
          text = s.words
            .map((w, i) => {
              const next = s.words![i + 1]?.t ?? s.end;
              return `{\\k${Math.max(1, Math.round((next - w.t) * 100))}}${escapeAss(w.w)}`;
            })
            .join(' ');
        } else text = escapeAss(s.text);
        return `Dialogue: 0,${assTime(s.start)},${assTime(s.end)},Default,,0,0,0,,${text}`;
      });
  if (opts.watermark) lines.unshift(`Dialogue: 1,${assTime(0)},${assTime(opts.watermark.untilSec + 1)},Watermark,,0,0,0,,${escapeAss(opts.watermark.text)}`);
  return header + lines.join('\n') + '\n';
}

export type { Timeline };
