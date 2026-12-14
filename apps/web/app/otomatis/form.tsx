'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { CATEGORY_META, type Estimate } from '@atomo/credits';
import { findStyle, VISUAL_STYLES } from '@atomo/prompt-engine';
import { Modal } from '@/components/ui';
import { fmt } from '@/lib/format';
import { durationLabel, EXPLAINER_DURATIONS, EXPLAINER_GENRES } from '@/lib/pipeline/stages';

interface Quote {
  estimate: Estimate;
  budget: number;
  balance: number;
}

const cap = (s: string) => s[0]!.toUpperCase() + s.slice(1);
const IDEAS = [
  'Kenapa langit berwarna biru di siang hari dan jingga saat senja?',
  'Bagaimana QRIS bekerja dari scan sampai uang masuk ke penjual?',
  'Sejarah singkat rempah Nusantara dan kenapa bangsa Eropa memperebutkannya.',
];

/** Form produksi otomatis: isi topik, lihat estimasi penuh, satu konfirmasi, lalu jalan sendiri sampai MP4. */
export function AutoForm() {
  const router = useRouter();
  const [topic, setTopic] = useState('');
  const [durationSec, setDuration] = useState(60);
  const [aspect, setAspect] = useState<'9:16' | '16:9' | '1:1'>('9:16');
  const [style, setStyle] = useState('kartun 2D');
  const [genre, setGenre] = useState<(typeof EXPLAINER_GENRES)[number]>('edukasi');
  const [quote, setQuote] = useState<Quote | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const form = { topic: topic.trim(), durationSec, aspect, style, genre };

  // Estimasi hanya bergantung pada durasi + tier user; dihitung server agar sama persis dengan yang ditagih.
  useEffect(() => {
    const ctl = new AbortController();
    fetch('/api/pipeline', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ form: { ...form, topic: 'estimasi biaya produksi otomatis' }, estimateOnly: true }),
      signal: ctl.signal,
    })
      .then(async (r) => (r.ok ? setQuote((await r.json()) as Quote) : null))
      .catch(() => undefined);
    return () => ctl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [durationSec]);

  const start = async () => {
    if (!quote) return;
    setBusy(true);
    setErr(null);
    try {
      const r = await fetch('/api/pipeline', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ form, confirmed: true, expectedTotal: quote.estimate.total }),
      });
      const j = (await r.json().catch(() => ({}))) as { pipelineId?: string; error?: { message: string; quote?: Quote } };
      if (!r.ok || !j.pipelineId) {
        if (j.error?.quote) setQuote(j.error.quote);
        setErr(j.error?.message ?? 'Gagal memulai produksi.');
        setConfirm(false);
        return;
      }
      router.push(`/otomatis/${j.pipelineId}`);
    } catch {
      setErr('Koneksi terputus. Coba lagi.');
    } finally {
      setBusy(false);
    }
  };

  const tooShort = form.topic.length < 10;
  const short = quote ? quote.balance < quote.estimate.total : false;

  return (
    <section className="card">
      <div className="card-h">
        <h2>Video explainer animasi</h2>
        <span className="small muted">Riset → naskah narasi → ilustrasi → suara → animasi → MP4</span>
      </div>
      <div className="stack-sm">
        <div>
          <label className="lbl" htmlFor="auto-topic">Topik yang mau dijelaskan</label>
          <textarea id="auto-topic" rows={3} maxLength={2000} value={topic} onChange={(e) => setTopic(e.target.value)} placeholder="Contoh: kenapa langit biru di siang hari? Untuk penonton remaja, gaya santai." />
          <div className="quick" style={{ marginTop: 6 }}>
            {IDEAS.map((i) => <button key={i} type="button" onClick={() => setTopic(i)}>{i.length > 48 ? `${i.slice(0, 46)}…` : i}</button>)}
          </div>
        </div>
        <div className="grid2">
          <div className="grid3">
            <div>
              <label className="lbl" htmlFor="auto-dur">Durasi</label>
              <select id="auto-dur" value={durationSec} onChange={(e) => setDuration(Number(e.target.value))}>
                {EXPLAINER_DURATIONS.map((d) => <option key={d} value={d}>{durationLabel(d)}</option>)}
              </select>
            </div>
            <div>
              <label className="lbl" htmlFor="auto-aspect">Rasio</label>
              <select id="auto-aspect" value={aspect} onChange={(e) => setAspect(e.target.value as typeof aspect)}>
                <option value="9:16">9:16 (Shorts, TikTok)</option>
                <option value="16:9">16:9 (YouTube)</option>
                <option value="1:1">1:1</option>
              </select>
            </div>
            <div>
              <label className="lbl" htmlFor="auto-genre">Kategori</label>
              <select id="auto-genre" value={genre} onChange={(e) => setGenre(e.target.value as typeof genre)}>
                {EXPLAINER_GENRES.map((g) => <option key={g} value={g}>{cap(g)}</option>)}
              </select>
            </div>
          </div>
          <div>
            <label className="lbl" htmlFor="auto-style">Gaya visual</label>
            <select id="auto-style" value={style} onChange={(e) => setStyle(e.target.value)}>
              {[...new Set(VISUAL_STYLES.map((s) => s.group))].map((g) => (
                <optgroup key={g} label={g}>
                  {VISUAL_STYLES.filter((s) => s.group === g).map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
                </optgroup>
              ))}
            </select>
            <p className="small muted" style={{ marginTop: 6 }}>{findStyle(style).blurb}</p>
          </div>
        </div>
        {genre === 'anak' && <p className="note">Kategori anak otomatis ditandai &ldquo;made for kids&rdquo; saat publish ke YouTube.</p>}

        <div className="card" style={{ background: 'var(--bg)' }}>
          <div className="card-h" style={{ marginBottom: 6 }}>
            <h3>Estimasi biaya</h3>
            <span className="mono">{quote ? `${fmt(quote.estimate.total)} kredit` : '…'}</span>
          </div>
          {quote && (
            <>
              <table className="tarif">
                <tbody>
                  {quote.estimate.lines.map((l, i) => (
                    <tr key={i}>
                      <td>{CATEGORY_META[l.category].label}</td>
                      <td className="muted small">± {fmt(l.quantity)} {CATEGORY_META[l.category].unitShort} × {l.unitCredits}</td>
                      <td className="num-r">{l.billingMode === 'byok' ? 'BYOK' : fmt(l.credits)}</td>
                    </tr>
                  ))}
                  <tr>
                    <td>Video AI</td>
                    <td className="muted small">tidak dipakai: gerak kamera & motion graphic</td>
                    <td className="num-r">0</td>
                  </tr>
                </tbody>
              </table>
              <p className="small faint" style={{ marginTop: 8 }}>
                Kredit dipotong per langkah sesuai pemakaian nyata. Produksi berhenti otomatis (dijeda) sebelum melewati batas {fmt(quote.budget)} kredit. Langkah yang gagal di provider dikembalikan otomatis.
              </p>
            </>
          )}
        </div>
        {short && <p className="note warn">Saldo {fmt(quote!.balance)} kredit belum cukup. <a href="/saldo">Top-up dulu</a>.</p>}
        {err && <p className="note crit" role="alert">{err}</p>}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button className="btn primary" type="button" disabled={tooShort || !quote || short || busy} onClick={() => setConfirm(true)}>
            Buat video otomatis{quote ? ` · ±${fmt(quote.estimate.total)} kr` : ''}
          </button>
        </div>
      </div>

      <Modal open={confirm} onClose={() => setConfirm(false)} label="Konfirmasi produksi otomatis">
        <h2>Mulai produksi otomatis?</h2>
        <p className="muted">
          Video {durationLabel(durationSec)} tentang <b style={{ color: 'var(--text)' }}>{form.topic.slice(0, 120)}</b> akan dibuat sampai MP4 tanpa berhenti.
          Perkiraan <b className="mono" style={{ color: 'var(--text)' }}>{fmt(quote?.estimate.total ?? 0)}</b> kredit, batas maksimal <b className="mono" style={{ color: 'var(--text)' }}>{fmt(quote?.budget ?? 0)}</b> kredit.
        </p>
        <p className="small faint">Kamu bisa menutup halaman; proses tetap berjalan di server. Hasil tiap tahap tersimpan di project dan bisa diedit sesudahnya.</p>
        <div className="acts">
          <button className="btn ghost" onClick={() => setConfirm(false)}>Batal</button>
          <button className="btn primary" disabled={busy} onClick={start}>{busy ? 'Memulai…' : `Mulai · ±${fmt(quote?.estimate.total ?? 0)} kr`}</button>
        </div>
      </Modal>
    </section>
  );
}
