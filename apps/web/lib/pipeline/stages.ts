// Murni & aman untuk client: tahap progres produksi otomatis.

/** Satu baris catatan langkah di pipelines.log. */
export interface LogEntry {
  t: string;
  key: string;
  label: string;
  ok: boolean;
  msg?: string;
}

/** Topik explainer di form (genre bebas di DB). 'anak' otomatis 'made for kids' saat publish. */
export const EXPLAINER_GENRES = ['edukasi', 'sains', 'sejarah', 'teknologi', 'bisnis', 'kesehatan', 'anak'] as const;

/** Pilihan durasi video explainer (detik). */
export const EXPLAINER_DURATIONS = [30, 45, 60, 90, 120, 180, 300, 600] as const;

export function durationLabel(sec: number): string {
  return sec < 60 ? `${sec} detik` : `${sec / 60} menit`;
}

export const PIPELINE_STATUS_LABEL: Record<string, string> = {
  running: 'Berjalan', waiting: 'Menunggu proses', paused: 'Dijeda', failed: 'Gagal', done: 'Selesai', cancelled: 'Dibatalkan',
};

/** Urutan tahap untuk indikator progres di UI. */
export const EXPLAINER_STAGES = [
  { id: 'research', label: 'Riset' },
  { id: 'script', label: 'Naskah narasi' },
  { id: 'shots', label: 'Shot list' },
  { id: 'frames', label: 'Ilustrasi' },
  { id: 'vo', label: 'Narasi suara' },
  { id: 'clips', label: 'Animasi' },
  { id: 'render', label: 'Render' },
] as const;

/** Petakan kunci langkah ke tahap UI. */
export function stageOf(key: string): (typeof EXPLAINER_STAGES)[number]['id'] | 'done' {
  if (key === 'research') return 'research';
  if (key === 'narrator' || key === 'outline' || key.startsWith('scene:')) return 'script';
  if (key.startsWith('shotlist:') || key === 'normalize') return 'shots';
  if (key === 'keyframes' || key === 'approve' || key === 'fallback_graphic') return 'frames';
  if (key === 'vo' || key === 'fit') return 'vo';
  if (key === 'clips') return 'clips';
  if (key === 'render') return 'render';
  return 'done';
}
