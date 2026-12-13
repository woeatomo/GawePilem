-- Motion graphic: shot tanpa model video AI (angka besar, teks kinetik, perbandingan batang).
-- Animasi digambar libass di atas latar polos / frame kunci, dirender FFmpeg (Rendi). Tidak memotong kredit video.
alter table public.shots drop constraint if exists shots_motion_check;
alter table public.shots add constraint shots_motion_check check (motion in ('ai', 'camera', 'graphic'));

-- Spesifikasi template (divalidasi zod graphicSpecSchema di server sebelum disimpan & dirender).
alter table public.shots add column graphic jsonb
  check (graphic is null or (jsonb_typeof(graphic) = 'object' and pg_column_size(graphic) <= 8192));

-- Kolom baru ikut grant tabel shots (editor workspace via RLS); tegaskan ulang secara eksplisit.
revoke all on public.shots from anon;
grant select, insert, update, delete on public.shots to authenticated;
