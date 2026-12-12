import { describe, expect, it } from 'vitest';
import { captionStyleSchema, chunkWords, defaultCaptionStyle, timedWords, toAss, wordCaptionEvents } from './ass';
import type { Subtitle } from './schema';

const sub = (start: number, end: number, words: [number, string][]): Subtitle => ({ start, end, text: words.map((w) => w[1]).join(' '), words: words.map(([t, w]) => ({ t, w })) });

describe('subtitle per kata', () => {
  it('kata tanda baca saja ditempel ke kata sebelumnya', () => {
    const w = timedWords([sub(0, 2, [[0, 'Halo'], [0.5, '—'], [0.8, 'dunia']])]);
    expect(w.map((x) => x.w)).toEqual(['Halo—', 'dunia']);
    expect(w[1]!.end).toBe(2);
  });

  it('subtitle tanpa timestamp kata dibagi rata menurut panjang kata', () => {
    const w = timedWords([{ start: 1, end: 3, text: 'aa bb' }]);
    expect(w.map((x) => x.start)).toEqual([1, 2]);
  });

  it('putus tampilan di akhir kalimat, jeda panjang, dan batas kata', () => {
    const w = timedWords([sub(0, 2.4, [[0, 'Satu.'], [0.4, 'dua'], [0.8, 'tiga'], [1.2, 'empat'], [1.6, 'lima'], [2, 'enam']]), sub(4, 5, [[4, 'tujuh']])]);
    const c = chunkWords(w, { maxWords: 4, maxChars: 40, maxGap: 0.6 });
    expect(c.map((x) => x.words.map((y) => y.w).join(' '))).toEqual(['Satu.', 'dua tiga empat lima', 'enam', 'tujuh']);
  });

  it('satu event per kata aktif: lewat putih, aktif amber + pop, berikutnya abu-abu', () => {
    const ev = wordCaptionEvents([sub(0.3, 1.5, [[0.3, 'Jangan'], [0.9, 'dijawab']])]);
    expect(ev).toHaveLength(2);
    expect(ev[0]).toBe('Dialogue: 0,0:00:00.30,0:00:00.90,Default,,0,0,0,,{\\c&H003AA6F0&\\fscx112\\fscy112\\t(0,120,\\fscx100\\fscy100)}Jangan{\\fscx100\\fscy100} {\\c&H008A8A8A&}dijawab');
    // Kata terakhir ditahan 0,25 dtk setelah subtitle selesai.
    expect(ev[1]).toContain('0:00:00.90,0:00:01.75,');
    expect(ev[1]).toContain('{\\c&H00FFFFFF&}Jangan {\\c&H003AA6F0&');
  });

  it('tahan tampilan tidak menabrak tampilan berikutnya', () => {
    const ev = wordCaptionEvents([sub(0, 1, [[0, 'Satu.']]), sub(1.1, 2, [[1.1, 'Dua']])]);
    expect(ev[0]).toContain('0:00:00.00,0:00:01.10,');
  });

  it('kurung kurawal di naskah tidak jadi tag ASS', () => {
    const ev = wordCaptionEvents([sub(0, 1, [[0, '{x}']])]);
    expect(ev[0]).toContain('(x)');
  });

  it('toAss: style word, none, dan bawaan per rasio', () => {
    const subs = [sub(0, 1, [[0, 'Halo'], [0.5, 'kamu']])];
    const word = toAss(subs, { width: 1080, height: 1920 }, { style: 'word' });
    expect(word.match(/^Dialogue: 0,/gm)).toHaveLength(2);
    expect(word).toContain('Style: Default,IBM Plex Sans,78,');
    const none = toAss(subs, { width: 1080, height: 1920 }, { style: 'none', watermark: { text: 'Pilem Studio', untilSec: 1 } });
    expect(none).not.toContain('Dialogue: 0,');
    expect(none).toContain('Watermark,,0,0,0,,Pilem Studio');
    expect(defaultCaptionStyle('9:16')).toBe('word');
    expect(defaultCaptionStyle('16:9')).toBe('plain');
    expect(captionStyleSchema.safeParse('kedip').success).toBe(false);
  });
});
