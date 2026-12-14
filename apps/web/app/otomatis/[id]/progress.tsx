'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { fmt } from '@/lib/format';
import { EXPLAINER_STAGES, PIPELINE_STATUS_LABEL, stageOf, type LogEntry } from '@/lib/pipeline/stages';

interface Status {
  id: string;
  status: string;
  step: string;
  error: string | null;
  budget: number;
  spent: number;
  log: LogEntry[];
  render: { id: string; status: string; url: string | null; progress: number | null; error: string | null } | null;
  shots: { total: number; frames: number; clips: number };
}

const ACTIVE = ['running', 'waiting'];

export function Progress({ id, projectId, aspect }: { id: string; projectId: string; aspect: string }) {
  const [s, setS] = useState<Status | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await fetch(`/api/pipeline/${id}`, { cache: 'no-store' }).catch(() => null);
    if (r?.ok) setS((await r.json()) as Status);
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);
  const active = s ? ACTIVE.includes(s.status) : true;
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => void load(), 4000);
    return () => clearInterval(t);
  }, [active, load]);

  const act = async (body: Record<string, unknown>) => {
    setBusy(true);
    setErr(null);
    const r = await fetch(`/api/pipeline/${id}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
    if (!r?.ok) setErr(((await r?.json().catch(() => null)) as { error?: { message: string } } | null)?.error?.message ?? 'Gagal. Coba lagi.');
    await load();
    setBusy(false);
  };

  if (!s) return <section className="card"><p className="muted">Memuat progres…</p></section>;

  const cur = s.status === 'done' ? 'done' : stageOf(s.step);
  const curIdx = cur === 'done' ? EXPLAINER_STAGES.length : EXPLAINER_STAGES.findIndex((x) => x.id === cur);
  const last = [...s.log].reverse().find((l) => l.key === s.step) ?? s.log.at(-1);
  const pct = Math.round((Math.max(0, curIdx) / EXPLAINER_STAGES.length) * 100);
  const videoUrl = s.render?.status === 'ready' ? s.render.url : null;

  return (
    <>
      <section className="card">
        <div className="card-h">
          <h2>{PIPELINE_STATUS_LABEL[s.status] ?? s.status}</h2>
          <span className="mono small">{fmt(s.spent)} / {fmt(s.budget)} kredit</span>
        </div>
        <div className="bar" aria-label="Progres" role="progressbar" aria-valuenow={s.status === 'done' ? 100 : pct} aria-valuemin={0} aria-valuemax={100}>
          <i style={{ width: `${s.status === 'done' ? 100 : pct}%` }} />
        </div>
        <ol className="stack-sm" style={{ listStyle: 'none', padding: 0, margin: '14px 0 0' }}>
          {EXPLAINER_STAGES.map((st, i) => {
            const state = i < curIdx ? 'done' : i === curIdx && active ? 'now' : i === curIdx ? 'stop' : 'todo';
            const extra =
              st.id === 'frames' && s.shots.total ? ` · ${s.shots.frames}/${s.shots.total} shot` :
              st.id === 'clips' && s.shots.total ? ` · ${s.shots.clips}/${s.shots.total} shot` :
              st.id === 'render' && s.render && s.render.status !== 'ready' && s.render.progress ? ` · ${Math.round(s.render.progress)}%` : '';
            return (
              <li key={st.id} className="row" style={{ color: state === 'todo' ? 'var(--faint)' : 'var(--text)' }}>
                <span className="mono" style={{ width: 18, color: state === 'done' ? 'var(--good)' : state === 'now' ? 'var(--accent)' : state === 'stop' ? 'var(--crit)' : 'var(--faint)' }}>
                  {state === 'done' ? '✓' : state === 'now' ? '●' : state === 'stop' ? '■' : '○'}
                </span>
                <span>{st.label}<span className="muted small">{extra}</span></span>
                {state === 'now' && last && <span className="small muted">· {last.label}</span>}
              </li>
            );
          })}
        </ol>
        {active && <p className="small faint" style={{ marginTop: 12 }}>Proses berjalan di server. Halaman ini boleh ditutup; kembali kapan saja dari menu Produksi otomatis.</p>}
        {s.error && <p className={`note ${s.status === 'paused' ? 'warn' : 'crit'}`} role="alert" style={{ marginTop: 12 }}>{s.error}</p>}
        {err && <p className="note crit" role="alert" style={{ marginTop: 12 }}>{err}</p>}
        <div className="row" style={{ justifyContent: 'flex-end', marginTop: 12 }}>
          {(active || s.status === 'paused') && <button className="btn ghost" disabled={busy} onClick={() => act({ op: 'cancel' })}>Hentikan</button>}
          {s.status === 'paused' && (
            <>
              <button className="btn" disabled={busy} onClick={() => act({ op: 'resume' })}>Lanjutkan</button>
              <button className="btn primary" disabled={busy} onClick={() => act({ op: 'resume', addBudget: Math.ceil(s.budget * 0.5) })}>Naikkan batas +{fmt(Math.ceil(s.budget * 0.5))} kr & lanjutkan</button>
            </>
          )}
          {s.status === 'failed' && <button className="btn primary" disabled={busy} onClick={() => act({ op: 'resume' })}>Coba lagi dari langkah terakhir</button>}
        </div>
      </section>

      {videoUrl && (
        <section className="card">
          <div className="card-h">
            <h2>Video jadi</h2>
            <div className="row">
              <a className="btn ghost sm" href={videoUrl} download>Unduh MP4</a>
              <Link className="btn ghost sm" href={`/studio/${projectId}/editor`}>Edit di editor</Link>
              <Link className="btn primary sm" href={`/studio/${projectId}/publish`}>Publish</Link>
            </div>
          </div>
          <video src={videoUrl} controls playsInline style={{ width: '100%', maxHeight: 560, background: '#000', borderRadius: 8, aspectRatio: aspect.replace(':', ' / ') }} />
        </section>
      )}

      <section className="card">
        <h2>Catatan langkah</h2>
        {s.log.length ? (
          <table className="tarif">
            <tbody>
              {[...s.log].reverse().map((l, i) => (
                <tr key={i}>
                  <td className="mono small muted">{new Date(l.t).toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta' })}</td>
                  <td style={{ color: l.ok ? 'var(--text)' : 'var(--crit)' }}>{l.ok ? '✓' : '✕'} {l.label}</td>
                  <td className="small muted">{l.msg ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="muted small">Menunggu langkah pertama…</p>
        )}
      </section>
    </>
  );
}
