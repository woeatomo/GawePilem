'use client';

import { useState, useTransition } from 'react';
import {
  formatNumber, GRAPHIC_TEMPLATE_META, GRAPHIC_THEME_META, GRAPHIC_THEMES, graphicSpecSchema, kineticWords, sampleGraphic,
  type GraphicSpec, type GraphicTemplate, type GraphicTheme,
} from '@atomo/timeline';
import { updateShot } from '@/app/actions';
import { AIButton } from '@/components/use-ai';
import { useToast } from '@/components/ui';

const TEMPLATES = Object.keys(GRAPHIC_TEMPLATE_META) as GraphicTemplate[];

/** Isi awal saat shot diubah jadi motion graphic: teks kinetik dari dialog shot bila ada. */
export function initialGraphic(dialog: string | null): GraphicSpec {
  const text = dialog?.replace(/\s+/g, ' ').trim().slice(0, 160);
  return text ? { ...sampleGraphic('kinetic'), text } as GraphicSpec : sampleGraphic('kinetic');
}

/** Pratinjau statis frame akhir (perkiraan; hasil akhir digambar libass saat render klip). */
export function GraphicPreview({ spec, keyframeUrl }: { spec: GraphicSpec; keyframeUrl: string | null }) {
  const c = GRAPHIC_THEME_META[spec.theme];
  const framed = spec.backdrop === 'frame' && keyframeUrl;
  const shadow = framed ? '0 1px 3px rgba(0,0,0,.9)' : undefined;
  return (
    <div aria-label="Pratinjau motion graphic" style={{ position: 'absolute', inset: 0, background: c.bg, color: c.ink, display: 'grid', placeItems: 'center', overflow: 'hidden', textShadow: shadow, containerType: 'inline-size' }}>
      {framed && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={keyframeUrl} alt="" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover', filter: 'blur(6px) brightness(.6) saturate(.55)' }} />
      )}
      <div style={{ position: 'relative', width: '84%', textAlign: 'center', fontFamily: 'var(--font-display, inherit)' }}>
        {spec.template === 'stat' && (
          <>
            <div style={{ color: c.accent, fontWeight: 800, fontSize: '19cqw', lineHeight: 1 }}>{`${spec.prefix ?? ''}${formatNumber(spec.value, spec.decimals)}${spec.suffix ?? ''}`}</div>
            <div style={{ height: '1.2cqw', width: '30%', background: c.accent, margin: '3cqw auto' }} />
            <div style={{ fontSize: '5.5cqw' }}>{spec.label}</div>
          </>
        )}
        {spec.template === 'kinetic' && (
          <div style={{ fontWeight: 800, fontSize: spec.text.length <= 40 ? '10cqw' : spec.text.length <= 90 ? '8cqw' : '6.5cqw', lineHeight: 1.15 }}>
            {kineticWords(spec.text).map((w, i) => <span key={i} style={{ color: w.accent ? c.accent : undefined }}>{w.w} </span>)}
          </div>
        )}
        {spec.template === 'bars' && (
          <div style={{ textAlign: 'left' }}>
            {spec.title && <div style={{ fontWeight: 800, fontSize: '6cqw', textAlign: 'center', marginBottom: '5cqw' }}>{spec.title}</div>}
            {spec.items.map((it, i) => {
              const max = Math.max(...spec.items.map((x) => x.value), 1e-9);
              return (
                <div key={i} style={{ marginBottom: '3.5cqw' }}>
                  <div style={{ fontSize: '4cqw' }}>{it.label}</div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '2cqw' }}>
                    <div style={{ height: '6cqw', width: `${Math.max(2, (it.value / max) * 62)}%`, background: it.value === max ? c.accent : c.track }} />
                    <b style={{ fontSize: '4.5cqw', whiteSpace: 'nowrap' }}>{formatNumber(it.value, spec.decimals)}{spec.unit ? ` ${spec.unit}` : ''}</b>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
      {'source' in spec && spec.source && <div style={{ position: 'absolute', bottom: '5%', fontSize: '3.2cqw', color: framed ? c.ink : c.muted }}>Sumber: {spec.source}</div>}
    </div>
  );
}

const num = (v: string) => (v.trim() === '' ? NaN : Number(v.replace(/\./g, '').replace(',', '.')));

/** Form isi motion graphic satu shot: pilih template, isi manual, atau isi otomatis dengan AI. */
export function GraphicEditor({ shotId, spec, disabled }: { shotId: string; spec: GraphicSpec; disabled: boolean }) {
  const [draft, setDraft] = useState<GraphicSpec>(spec);
  const [pending, start] = useTransition();
  const toast = useToast();
  const dirty = JSON.stringify(draft) !== JSON.stringify(spec);
  const set = (patch: Partial<GraphicSpec>) => setDraft((d) => ({ ...d, ...patch }) as GraphicSpec);
  const switchTemplate = (t: GraphicTemplate) => {
    if (t === draft.template) return;
    setDraft({ ...sampleGraphic(t), theme: draft.theme, backdrop: draft.backdrop } as GraphicSpec);
  };
  const save = () =>
    start(async () => {
      const v = graphicSpecSchema.safeParse(draft);
      if (!v.success) return void toast(`Belum valid: ${v.error.issues[0]?.path.join('.') || ''} ${v.error.issues[0]?.message ?? ''}`.trim(), 'err');
      const r = await updateShot(shotId, { motion: 'graphic', graphic: v.data });
      toast(r?.ok ? 'Motion graphic disimpan. Render klipnya di Produksi visual.' : (r?.message ?? 'Gagal menyimpan'), r?.ok ? 'ok' : 'err');
    });
  const off = disabled || pending;
  const field = { padding: '3px 6px', fontSize: 12 } as const;

  return (
    <div className="graphic-editor" style={{ display: 'grid', gap: 6, padding: 8, border: '1px solid var(--line-2)', borderRadius: 8 }}>
      <div className="row" style={{ gap: 4, flexWrap: 'wrap' }} role="group" aria-label="Template motion graphic">
        {TEMPLATES.map((t) => (
          <button key={t} className={`btn sm ${draft.template === t ? 'primary' : 'ghost'}`} aria-pressed={draft.template === t} disabled={off} title={GRAPHIC_TEMPLATE_META[t].hint} onClick={() => switchTemplate(t)}>
            {GRAPHIC_TEMPLATE_META[t].label}
          </button>
        ))}
      </div>
      <p className="small faint" style={{ margin: 0 }}>{GRAPHIC_TEMPLATE_META[draft.template].hint}</p>

      {draft.template === 'kinetic' && (
        <textarea aria-label="Teks kinetik" rows={2} maxLength={160} value={draft.text} disabled={off} onChange={(e) => set({ text: e.target.value })} style={field} placeholder="Tulis kalimat; *kata* jadi warna aksen" />
      )}
      {draft.template === 'stat' && (
        <>
          <div className="row" style={{ gap: 4 }}>
            <input aria-label="Awalan" placeholder="Rp" maxLength={8} value={draft.prefix ?? ''} disabled={off} onChange={(e) => set({ prefix: e.target.value || undefined })} style={{ ...field, width: 52 }} />
            <input aria-label="Angka" inputMode="decimal" value={Number.isFinite(draft.value) ? String(draft.value).replace('.', ',') : ''} disabled={off} onChange={(e) => set({ value: num(e.target.value) })} style={{ ...field, flex: 1 }} />
            <input aria-label="Akhiran" placeholder="%" maxLength={12} value={draft.suffix ?? ''} disabled={off} onChange={(e) => set({ suffix: e.target.value || undefined })} style={{ ...field, width: 64 }} />
            <select aria-label="Desimal" value={draft.decimals} disabled={off} onChange={(e) => set({ decimals: Number(e.target.value) })} style={{ ...field, width: 'auto' }}>
              {[0, 1, 2].map((d) => <option key={d} value={d}>{d} desimal</option>)}
            </select>
          </div>
          <input aria-label="Keterangan" placeholder="Keterangan angka" maxLength={80} value={draft.label} disabled={off} onChange={(e) => set({ label: e.target.value })} style={field} />
        </>
      )}
      {draft.template === 'bars' && (
        <>
          <div className="row" style={{ gap: 4 }}>
            <input aria-label="Judul" placeholder="Judul" maxLength={60} value={draft.title ?? ''} disabled={off} onChange={(e) => set({ title: e.target.value || undefined })} style={{ ...field, flex: 1 }} />
            <input aria-label="Satuan" placeholder="satuan" maxLength={12} value={draft.unit ?? ''} disabled={off} onChange={(e) => set({ unit: e.target.value || undefined })} style={{ ...field, width: 70 }} />
          </div>
          {draft.items.map((it, i) => (
            <div className="row" style={{ gap: 4 }} key={i}>
              <input aria-label={`Label batang ${i + 1}`} maxLength={24} value={it.label} disabled={off} onChange={(e) => set({ items: draft.items.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)) })} style={{ ...field, flex: 1 }} />
              <input aria-label={`Nilai batang ${i + 1}`} inputMode="decimal" value={Number.isFinite(it.value) ? String(it.value).replace('.', ',') : ''} disabled={off} onChange={(e) => set({ items: draft.items.map((x, j) => (j === i ? { ...x, value: num(e.target.value) } : x)) })} style={{ ...field, width: 80 }} />
              <button className="btn sm ghost" aria-label={`Hapus batang ${i + 1}`} disabled={off || draft.items.length <= 2} onClick={() => set({ items: draft.items.filter((_, j) => j !== i) })}>✕</button>
            </div>
          ))}
          {draft.items.length < 6 && <button className="btn sm ghost" disabled={off} onClick={() => set({ items: [...draft.items, { label: `Item ${draft.items.length + 1}`, value: 1 }] })}>+ Batang</button>}
        </>
      )}
      {draft.template !== 'kinetic' && (
        <input aria-label="Sumber data" placeholder="Sumber data (wajib untuk angka faktual)" maxLength={80} value={draft.source ?? ''} disabled={off} onChange={(e) => set({ source: e.target.value || undefined })} style={field} />
      )}
      <div className="row" style={{ gap: 4, flexWrap: 'wrap' }}>
        <select aria-label="Tema" value={draft.theme} disabled={off} onChange={(e) => set({ theme: e.target.value as GraphicTheme })} style={{ ...field, width: 'auto' }}>
          {GRAPHIC_THEMES.map((t) => <option key={t} value={t}>{GRAPHIC_THEME_META[t].label}</option>)}
        </select>
        <select aria-label="Latar" value={draft.backdrop} disabled={off} onChange={(e) => set({ backdrop: e.target.value as GraphicSpec['backdrop'] })} style={{ ...field, width: 'auto' }}>
          <option value="solid">Latar polos</option>
          <option value="frame">Latar frame kunci (buram)</option>
        </select>
      </div>
      <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
        <button className="btn sm primary" disabled={off || !dirty} onClick={save}>{pending ? 'Menyimpan…' : dirty ? 'Simpan' : 'Tersimpan'}</button>
        <AIButton action="graphic" params={{ shotId, template: draft.template }} items={[{ category: 'naskah', quantity: 1 }]} label="Isi dengan AI" variant="secondary" size="sm" disabled={off} />
      </div>
    </div>
  );
}
