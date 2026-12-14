import { z } from 'zod';
import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth';
import { jsonError } from '@/lib/http';
import { createExplainer, explainerFormSchema, explainerQuote, PipelineError } from '@/lib/pipeline/create';
import { clientIp, rateLimit } from '@/lib/ratelimit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const body = z.object({
  form: explainerFormSchema,
  /** true = hanya hitung estimasi. */
  estimateOnly: z.boolean().default(false),
  expectedTotal: z.number().int().nonnegative().nullable().default(null),
  confirmed: z.boolean().default(false),
});

/** Produksi otomatis explainer: estimasi penuh di awal, satu konfirmasi, lalu berjalan sendiri sampai MP4. */
export async function POST(req: Request) {
  const s = await getSession();
  if (!s) return jsonError(401, 'unauthorized', 'Silakan masuk dulu.');
  if (!s.profile.age_confirmed_at) return jsonError(403, 'onboarding', 'Selesaikan onboarding dulu.');
  const [wu, wi] = await Promise.all([rateLimit(`pipe:u:${s.userId}`, 20, 60), rateLimit(`ai:ip:${clientIp(req.headers)}`, 60, 60)]);
  if (wu || wi) return jsonError(429, 'rate_limited', `Terlalu banyak permintaan. Coba lagi dalam ${Math.max(wu, wi)} detik.`);
  const p = body.safeParse(await req.json().catch(() => null));
  if (!p.success) return jsonError(400, 'bad_request', p.error.issues[0]?.message ?? 'Body tidak valid');

  const quote = await explainerQuote(s, p.data.form.durationSec);
  if (p.data.estimateOnly) return NextResponse.json(quote);
  // Satu konfirmasi untuk seluruh produksi, dengan angka yang sama persis seperti yang dilihat kreator.
  if (!p.data.confirmed) return jsonError(409, 'needs_confirmation', 'Konfirmasi biaya dulu.', { quote });
  if (p.data.expectedTotal !== quote.estimate.total) return jsonError(409, 'estimate_changed', 'Estimasi biaya berubah. Periksa lagi sebelum melanjutkan.', { quote });
  if (quote.balance < quote.estimate.total) return jsonError(402, 'insufficient_credits', `Saldo ${quote.balance} kredit, butuh sekitar ${quote.estimate.total} kredit. Top up dulu.`, { quote });
  try {
    const r = await createExplainer(s, p.data.form, quote);
    return NextResponse.json(r, { status: 201 });
  } catch (e) {
    if (e instanceof PipelineError) return jsonError(e.status, e.code, e.message);
    throw e;
  }
}
