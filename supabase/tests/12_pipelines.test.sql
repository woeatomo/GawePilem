-- Produksi otomatis: format explainer, satu pipeline aktif per episode, kunci giliran atomik, client hanya membaca.
\set QUIET on
create or replace function pg_temp.assert(cond boolean, msg text) returns void language plpgsql as $$
begin if cond is not true then raise exception 'GAGAL: %', msg; end if; end $$;

insert into auth.users (id, email) values ('77777777-7777-7777-7777-777777777777', 'pipe@test.id'), ('88888888-8888-8888-8888-888888888888', 'lain@test.id');
insert into public.projects (workspace_id, title, format)
select id, 'Kenapa Langit Biru', 'explainer' from public.workspaces where owner_id = '77777777-7777-7777-7777-777777777777';
insert into public.episodes (project_id, workspace_id, number)
select id, workspace_id, 1 from public.projects where title = 'Kenapa Langit Biru';
insert into public.pipelines (workspace_id, user_id, project_id, episode_id, kind, budget, input)
select e.workspace_id, '77777777-7777-7777-7777-777777777777', e.project_id, e.id, 'explainer', 200, '{"topic":"langit"}'
from public.episodes e join public.projects p on p.id = e.project_id where p.title = 'Kenapa Langit Biru';

do $$
declare pid uuid; n int;
begin
  select id into pid from public.pipelines limit 1;
  -- Pipeline aktif kedua untuk episode yang sama ditolak.
  begin
    insert into public.pipelines (workspace_id, user_id, project_id, episode_id, kind, budget)
    select workspace_id, user_id, project_id, episode_id, 'explainer', 10 from public.pipelines where id = pid;
    raise exception 'GAGAL: dua pipeline aktif per episode';
  exception when unique_violation then null;
  end;
  begin
    update public.pipelines set kind = 'sulap' where id = pid;
    raise exception 'GAGAL: kind tidak dikenal diterima';
  exception when check_violation then null;
  end;
  begin
    update public.pipelines set spent = -1 where id = pid;
    raise exception 'GAGAL: spent negatif diterima';
  exception when check_violation then null;
  end;
  -- Klaim pertama dapat, klaim kedua (masih terkunci) kosong, setelah kunci lewat dapat lagi.
  select count(*) into n from public.claim_pipeline(pid, 60);
  perform pg_temp.assert(n = 1, 'klaim pertama');
  select count(*) into n from public.claim_pipeline(pid, 60);
  perform pg_temp.assert(n = 0, 'klaim ganda ditolak');
  update public.pipelines set locked_until = now() - interval '1 second' where id = pid;
  select count(*) into n from public.claim_pipeline(pid, 60);
  perform pg_temp.assert(n = 1, 'klaim setelah kunci kedaluwarsa');
  -- Pipeline selesai tidak bisa diklaim.
  update public.pipelines set status = 'done', locked_until = null where id = pid;
  select count(*) into n from public.claim_pipeline(pid, 60);
  perform pg_temp.assert(n = 0, 'pipeline selesai tidak diklaim');
  update public.pipelines set status = 'running' where id = pid;
end $$;

-- Pemilik membaca, tidak bisa menulis ataupun klaim; user lain tidak melihat.
begin;
set local role authenticated;
set local request.jwt.claim.sub = '77777777-7777-7777-7777-777777777777';
select pg_temp.assert((select count(*) from public.pipelines) = 1, 'pemilik melihat pipeline');
do $$ begin
  begin
    update public.pipelines set spent = 0, budget = 999999;
    raise exception 'GAGAL: client mengubah budget';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.claim_pipeline((select id from public.pipelines limit 1), 60);
    raise exception 'GAGAL: client memanggil claim_pipeline';
  exception when insufficient_privilege then null;
  end;
end $$;
rollback;
begin;
set local role authenticated;
set local request.jwt.claim.sub = '88888888-8888-8888-8888-888888888888';
select pg_temp.assert((select count(*) from public.pipelines) = 0, 'user lain tidak melihat pipeline');
rollback;
select 'pipeline produksi otomatis ok' as result;
