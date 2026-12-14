import type { Metadata } from 'next';
import Link from 'next/link';
import { AccountPage, loadAccount } from '@/lib/account';
import { fmt } from '@/lib/format';
import { PIPELINE_STATUS_LABEL } from '@/lib/pipeline/stages';
import { AutoForm } from './form';

export const metadata: Metadata = { title: 'Produksi otomatis' };

export default async function Otomatis() {
  const data = await loadAccount();
  const { data: runs } = await data.session.db
    .from('pipelines')
    .select('id, status, step, spent, budget, created_at, projects(title)')
    .order('created_at', { ascending: false })
    .limit(10);
  return (
    <AccountPage data={data} active="otomatis" title="Produksi otomatis">
      <header className="vhead">
        <div>
          <p className="eyebrow">OTOMATIS</p>
          <h1>Produksi otomatis</h1>
          <p className="lede">
            Tulis topiknya, setujui estimasi sekali, dan Pilem Studio menyelesaikan riset, naskah narasi, ilustrasi, suara narator, animasi, sampai MP4 siap publish. Tanpa video AI, jadi jauh lebih hemat kredit.
          </p>
        </div>
      </header>
      <AutoForm />
      <section className="card">
        <div className="card-h">
          <h2>Riwayat</h2>
          <span className="small muted">Autopilot episode cerita menyusul</span>
        </div>
        {runs?.length ? (
          <table className="tarif">
            <tbody>
              {runs.map((r) => (
                <tr key={r.id}>
                  <td><Link href={`/otomatis/${r.id}`}>{r.projects?.title ?? 'Tanpa judul'}</Link></td>
                  <td className="muted small">{new Date(r.created_at).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Jakarta' })}</td>
                  <td className="small">{PIPELINE_STATUS_LABEL[r.status] ?? r.status}</td>
                  <td className="num-r">{fmt(r.spent)} / {fmt(r.budget)} kr</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="muted small">Belum ada produksi otomatis.</p>
        )}
      </section>
    </AccountPage>
  );
}
