import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { NextResponse } from 'next/server';
import { env } from '@/lib/env';
import { jsonError } from '@/lib/http';
import { advancePipeline } from '@/lib/pipeline/run';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

function tokenOk(header: string | null): boolean {
  const given = Buffer.from((header ?? '').replace(/^Bearer\s+/i, ''));
  const want = Buffer.from(env().WORKER_TOKEN);
  return given.length === want.length && timingSafeEqual(given, want);
}

/** Dipanggil Worker job (Bearer WORKER_TOKEN): majukan satu pipeline satu langkah. */
export async function POST(req: Request) {
  if (!tokenOk(req.headers.get('authorization'))) return jsonError(401, 'unauthorized', 'Token tidak valid');
  const p = z.object({ pipelineId: z.string().uuid() }).safeParse(await req.json().catch(() => null));
  if (!p.success) return jsonError(400, 'bad_request', 'Body tidak valid');
  return NextResponse.json(await advancePipeline(p.data.pipelineId));
}
