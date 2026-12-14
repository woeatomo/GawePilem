import { z } from 'zod';
import { NextResponse } from 'next/server';
import { captionStyleSchema } from '@atomo/timeline';
import { getSession } from '@/lib/auth';
import { jsonError } from '@/lib/http';
import { loadProject } from '@/lib/project';
import { rateLimit } from '@/lib/ratelimit';
import { QUALITY_BY_PLAN, RenderError, startRender } from '@/lib/render';

export const runtime = 'nodejs';

/** Rakit otomatis timeline dari shot + VO, simpan sebagai versi, lalu antrekan render FFmpeg (tanpa biaya kredit). */
export async function POST(req: Request) {
  const s = await getSession();
  if (!s) return jsonError(401, 'unauthorized', 'Silakan masuk dulu.');
  if (await rateLimit(`render:${s.userId}`, 6, 60)) return jsonError(429, 'rate_limited', 'Terlalu sering render. Coba lagi sebentar.');
  const p = z.object({ projectId: z.string().uuid(), episode: z.number().int().positive(), quality: z.enum(['480p', '720p', '1080p']), idempotencyKey: z.string().min(8), mode: z.enum(['auto', 'latest']).default('latest'),
    captionStyle: captionStyleSchema.optional(),
    teaser: z.object({ start: z.number().min(0), end: z.number().positive(), aspect: z.enum(['9:16', '16:9', '1:1']).default('9:16'), reframe: z.enum(['crop', 'blur']).default('blur') }).optional(),
  }).safeParse(await req.json().catch(() => null));
  if (!p.success) return jsonError(400, 'bad_request', 'Body tidak valid');
  if (!QUALITY_BY_PLAN[s.profile.plan]?.includes(p.data.quality)) return jsonError(403, 'plan', 'Resolusi ini butuh paket Creator ke atas.');

  const t = p.data.teaser;
  if (t && (t.end - t.start < 1 || t.end - t.start > 180)) return jsonError(400, 'bad_range', 'Durasi teaser 1–180 detik (batas YouTube Shorts 3 menit).');
  const b = await loadProject(s.db, p.data.projectId, p.data.episode);
  try {
    const r = await startRender(s, b, p.data);
    return NextResponse.json(r, { status: 202 });
  } catch (e) {
    if (e instanceof RenderError) return jsonError(e.status, e.code, e.message);
    throw e;
  }
}
