-- Gaya subtitle per render: 'word' (sorot per kata + pop), 'karaoke' (sapuan satu baris), 'plain', 'none'.
-- null = bawaan menurut rasio (lihat defaultCaptionStyle di packages/timeline).
alter table public.renders
  add column caption_style text check (caption_style in ('word', 'karaoke', 'plain', 'none'));

-- renders tetap hanya ditulis server (service_role); client hanya membaca.
revoke insert, update, delete on public.renders from anon, authenticated;
grant select on public.renders to authenticated;
