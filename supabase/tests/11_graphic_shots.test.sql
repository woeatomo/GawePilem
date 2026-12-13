-- Motion graphic: motion 'graphic' & kolom graphic diterima; nilai lain dan JSON non-objek ditolak; gaya subtitle render divalidasi.
do $$
declare ws uuid; p uuid; e uuid; s uuid;
begin
  select id into ws from public.workspaces limit 1;
  insert into public.projects (workspace_id, title, aspect_ratio) values (ws, 'Dokumenter', '9:16') returning id into p;
  insert into public.episodes (project_id, workspace_id, number) values (p, ws, 1) returning id into e;
  insert into public.shots (episode_id, workspace_id, scene_no, order_index, shot_type, duration_sec, motion, graphic)
  values (e, ws, 1, 0, 'GFX', 4, 'graphic', '{"template":"kinetic","text":"Halo"}') returning id into s;
  begin
    update public.shots set motion = 'hologram' where id = s;
    raise exception 'GAGAL: motion tidak dikenal diterima';
  exception when check_violation then null;
  end;
  begin
    update public.shots set graphic = '[1,2]' where id = s;
    raise exception 'GAGAL: graphic non-objek diterima';
  exception when check_violation then null;
  end;
  if (select count(*) from pg_constraint where conrelid = 'public.shots'::regclass and conname = 'shots_motion_check') <> 1 then
    raise exception 'GAGAL: constraint motion ganda / hilang';
  end if;
  insert into public.renders (episode_id, workspace_id, aspect_ratio, resolution, caption_style) values (e, ws, '9:16', '720p', 'word');
  begin
    insert into public.renders (episode_id, workspace_id, aspect_ratio, resolution, caption_style) values (e, ws, '9:16', '720p', 'kedip');
    raise exception 'GAGAL: gaya subtitle tidak dikenal diterima';
  exception when check_violation then null;
  end;
end $$;
select 'motion graphic & gaya subtitle ok' as result;
