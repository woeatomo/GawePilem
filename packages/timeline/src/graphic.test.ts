import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { formatNumber, graphicClipCommand, graphicSpecSchema, graphicToAss, kineticWords, sampleGraphic, type GraphicSpec } from './graphic';
import { splitCommand } from './remote';

const V = { width: 720, height: 1280, durationSec: 4 };

describe('motion graphic: spesifikasi', () => {
  it('contoh tiap template lolos skema, default tema & latar terisi', () => {
    for (const t of ['stat', 'kinetic', 'bars'] as const) expect(graphicSpecSchema.parse(sampleGraphic(t)).template).toBe(t);
    const s = graphicSpecSchema.parse({ template: 'kinetic', text: 'Halo' });
    expect(s.theme).toBe('malam');
    expect(s.backdrop).toBe('solid');
  });
  it('menolak data tidak wajar', () => {
    expect(graphicSpecSchema.safeParse({ template: 'bars', items: [{ label: 'a', value: 1 }] }).success).toBe(false);
    expect(graphicSpecSchema.safeParse({ template: 'bars', items: [{ label: 'a', value: -1 }, { label: 'b', value: 2 }] }).success).toBe(false);
    expect(graphicSpecSchema.safeParse({ template: 'stat', value: Infinity, label: 'x' }).success).toBe(false);
    expect(graphicSpecSchema.safeParse({ template: 'video', text: 'x' }).success).toBe(false);
  });
  it('format angka Indonesia', () => {
    expect(formatNumber(1234567)).toBe('1.234.567');
    expect(formatNumber(7.45, 1)).toBe('7,5');
    expect(formatNumber(-1200.5, 2)).toBe('-1.200,50');
  });
  it('kata aksen di antara bintang, termasuk frasa dan tanda baca', () => {
    expect(kineticWords('Ini *bukan* kebetulan')).toEqual([{ w: 'Ini', accent: false }, { w: 'bukan', accent: true }, { w: 'kebetulan', accent: false }]);
    expect(kineticWords('Dia *sudah lama*, kan?').map((x) => `${x.w}:${x.accent}`)).toEqual(['Dia:false', 'sudah:true', 'lama,:true', 'kan?:false']);
  });
});

describe('motion graphic: ASS', () => {
  it('stat: angka naik bertahap sampai nilai akhir + pop, label & sumber', () => {
    const ass = graphicToAss(graphicSpecSchema.parse({ template: 'stat', value: 1500, label: 'kreator', source: 'Data X' }), V);
    expect(ass).toContain('PlayResX: 720');
    expect(ass).toMatch(/}0\n/);
    expect(ass).toMatch(/\\t\(0,140,\\fscx108\\fscy108\)[^\n]*}1\.500\n/);
    expect(ass).toContain('Sumber: Data X');
    expect(ass).toContain('kreator');
  });
  it('kinetic: satu event per kata, kata berikutnya transparan (layout tetap)', () => {
    const ass = graphicToAss(graphicSpecSchema.parse({ template: 'kinetic', text: 'Satu *dua* tiga' }), V);
    const events = ass.split('\n').filter((l) => l.startsWith('Dialogue:'));
    expect(events).toHaveLength(3);
    expect(events[0]).toContain('\\alpha&HFF&}dua');
    expect(events[2]).toContain('\\c&H003AA6F0&\\alpha&H00&\\blur0}dua');
    expect(events[2]).toContain('0:00:04.00,Title');
  });
  it('bars: batang tumbuh, terbesar pakai warna aksen, nilai dengan satuan', () => {
    const ass = graphicToAss(graphicSpecSchema.parse(sampleGraphic('bars')), V);
    expect(ass.match(/\\p1/g)).toHaveLength(3);
    const m = ass.match(/\\c&H003AA6F0&\\fscx0\\t\(0,\d+,0\.5,\\fscx100\)\}m 0 0 l (\d+) 0/);
    expect(m).not.toBeNull();
    // Batang terpanjang + teks nilai muat di layar 9:16.
    const v = ass.match(/\\an4\\pos\((\d+),\d+\)\\b1\\fs(\d+)/)!;
    expect(Number(v[1])).toBe(72 + Number(m![1]) + 18);
    expect(Number(v[1]) + '7,4 jam'.length * 0.58 * Number(v[2])).toBeLessThan(720 * 0.92);
    expect(ass).toContain('7,4 jam');
  });
  it('teks kreator tidak bisa menyisipkan tag ASS', () => {
    const ass = graphicToAss(graphicSpecSchema.parse({ template: 'kinetic', text: 'a {\\fs300} b' }), V);
    expect(ass).not.toContain('{\\fs300}');
  });
});

describe('motion graphic: perintah FFmpeg', () => {
  const spec = graphicSpecSchema.parse(sampleGraphic('stat'));
  it('latar polos memakai warna tema; latar frame memakai gambar', () => {
    const solid = graphicClipCommand({ spec, assUrl: 'https://x/a.ass', durationSec: 3, aspect: '9:16', outputName: 'o.mp4' });
    expect(solid.command).toContain('color=c=0x12161C:s=720x1280:r=30:d=3');
    expect(solid.inputFiles).toEqual({ in_sub: 'https://x/a.ass' });
    const framed = graphicClipCommand({ spec: { ...spec, backdrop: 'frame' }, assUrl: 'https://x/a.ass', frameUrl: 'https://x/f.png', durationSec: 3, aspect: '16:9', outputName: 'o.mp4' });
    expect(framed.inputFiles.in_img).toBe('https://x/f.png');
    expect(framed.command).toContain('gblur');
    // Latar frame tanpa frame kunci jatuh ke latar polos.
    expect(graphicClipCommand({ spec: { ...spec, backdrop: 'frame' }, assUrl: 'a', durationSec: 3, aspect: '9:16', outputName: 'o' }).inputFiles.in_img).toBeUndefined();
  });

  const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
  const dir = mkdtempSync(join(tmpdir(), 'gfx-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const cases: [string, GraphicSpec, '9:16' | '16:9', boolean][] = [
    ['stat', spec, '9:16', false],
    ['kinetic', graphicSpecSchema.parse(sampleGraphic('kinetic')), '16:9', false],
    ['bars', graphicSpecSchema.parse({ ...sampleGraphic('bars'), backdrop: 'frame', theme: 'kertas' }), '9:16', true],
  ];
  it.skipIf(!hasFfmpeg).each(cases)('render nyata %s (%s)', (name, s, aspect, frame) => {
    const size = aspect === '9:16' ? { width: 480, height: 854 } : { width: 854, height: 480 };
    const ass = join(dir, `${name}.ass`);
    writeFileSync(ass, graphicToAss(s, { ...size, durationSec: 2 }));
    const img = join(dir, 'f.png');
    if (frame) execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=640x360', '-frames:v', '1', img]);
    const c = graphicClipCommand({ spec: s, assUrl: 'x', frameUrl: frame ? 'y' : null, durationSec: 2, aspect, quality: '480p', outputName: 'o.mp4' });
    const out = join(dir, `${name}.mp4`);
    const args = splitCommand(c.command).map((a) => a.replace('{{in_sub}}', ass).replace('{{in_img}}', img).replace('{{out_1}}', out));
    execFileSync('ffmpeg', args, { stdio: 'pipe' });
    const probe = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,nb_frames', '-of', 'csv=p=0', out]).toString().trim();
    expect(probe).toBe(`${size.width},${size.height},60`);
  });
});
