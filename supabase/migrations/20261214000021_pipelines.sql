-- Produksi otomatis: state machine per episode (explainer animasi; nanti autopilot cerita).
-- Langkah dimajukan server (halaman progres & Worker job lewat endpoint internal bertoken), satu langkah per giliran.
alter type public.film_format add value if not exists 'explainer';

create table public.pipelines (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  project_id uuid not null references public.projects (id) on delete cascade,
  episode_id uuid not null references public.episodes (id) on delete cascade,
  kind text not null check (kind in ('explainer', 'story')),
  status text not null default 'running' check (status in ('running', 'waiting', 'paused', 'failed', 'done', 'cancelled')),
  step text not null default 'research',
  -- Masukan kreator (topik, durasi, gaya) dan catatan percobaan per langkah.
  input jsonb not null default '{}' check (jsonb_typeof(input) = 'object'),
  attempts jsonb not null default '{}' check (jsonb_typeof(attempts) = 'object'),
  log jsonb not null default '[]' check (jsonb_typeof(log) = 'array'),
  -- Batas kredit yang disetujui kreator di awal; pipeline berhenti (paused) sebelum melampauinya.
  budget integer not null check (budget >= 0),
  spent integer not null default 0 check (spent >= 0),
  -- Job media yang sedang ditunggu (keyframe/VO/klip); langkah berikutnya baru direncanakan setelah job ini final.
  job_id uuid references public.jobs (id) on delete set null,
  render_id uuid references public.renders (id) on delete set null,
  error text,
  locked_until timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  finished_at timestamptz
);
create index pipelines_workspace_idx on public.pipelines (workspace_id, created_at desc);
create index pipelines_active_idx on public.pipelines (status) where status in ('running', 'waiting');
-- Satu pipeline aktif per episode.
create unique index pipelines_one_active_per_episode on public.pipelines (episode_id) where status in ('running', 'waiting', 'paused');

alter table public.pipelines enable row level security;
create policy pipelines_read on public.pipelines for select to authenticated using (public.is_workspace_member(workspace_id));
-- Ditulis server saja (service_role): status, biaya, dan kunci tidak boleh diubah client.
revoke all on public.pipelines from anon, authenticated;
grant select on public.pipelines to authenticated;

-- Kunci giliran (jam DB): hanya satu pemanggil yang memajukan pipeline dalam satu waktu.
create function public.claim_pipeline(p_id uuid, p_seconds integer default 120)
returns setof public.pipelines
language sql
security definer
set search_path = ''
as $$
  update public.pipelines
     set locked_until = now() + make_interval(secs => greatest(10, least(p_seconds, 600)))
   where id = p_id
     and status in ('running', 'waiting')
     and (locked_until is null or locked_until < now())
  returning *;
$$;
revoke all on function public.claim_pipeline(uuid, integer) from public, anon, authenticated;
grant execute on function public.claim_pipeline(uuid, integer) to service_role;
