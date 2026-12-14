import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AccountPage, loadAccount } from '@/lib/account';
import { Progress } from './progress';

export const metadata: Metadata = { title: 'Progres produksi otomatis' };

export default async function PipelinePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const data = await loadAccount();
  const { data: p } = await data.session.db.from('pipelines').select('id, project_id, input, projects(title, aspect_ratio)').eq('id', id).maybeSingle();
  if (!p) notFound();
  const title = p.projects?.title ?? 'Produksi otomatis';
  return (
    <AccountPage data={data} active="otomatis" title="Produksi otomatis">
      <header className="vhead">
        <div>
          <p className="eyebrow"><Link href="/otomatis">PRODUKSI OTOMATIS</Link></p>
          <h1>{title}</h1>
        </div>
        <Link className="btn ghost sm" href={`/studio/${p.project_id}/riset`}>Buka project</Link>
      </header>
      <Progress id={p.id} projectId={p.project_id} aspect={p.projects?.aspect_ratio ?? '9:16'} />
    </AccountPage>
  );
}
