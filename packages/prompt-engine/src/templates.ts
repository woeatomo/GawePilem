import type { Stage } from './schemas';

export interface PromptTemplate {
  stage: Stage;
  genre: string; // '*' = semua genre
  format: string; // '*' = semua format
  version: number;
  body: string;
  weight: number;
}

/**
 * Template bawaan v1. Disalin ke tabel prompt_templates saat seed; runtime memilih
 * dari DB (dengan bobot A/B) dan jatuh ke sini bila DB kosong.
 * Placeholder: {{nama}}. Bagian konteks ({{context}}) diisi oleh context builder.
 */
export const BUILTIN_TEMPLATES: readonly PromptTemplate[] = [
  {
    stage: 'research', genre: '*', format: '*', version: 1, weight: 100,
    body: `Kamu peneliti cerita untuk tim produksi film AI di Indonesia.
Tugas: riset untuk ide berikut sebelum naskah ditulis.

IDE KREATOR:
{{topic}}

Format: {{format}} · Genre: {{genre}} · Gaya visual: {{style}} · Bahasa: {{language}}

{{genreGuide}}

Tulis hasil riset dalam Markdown dengan bagian persis berikut (judul diakhiri titik dua):
Latar & budaya:
- 3–5 poin spesifik (tempat, kebiasaan, cara bicara) yang membuat cerita terasa nyata.
Mitos/elemen yang bisa dipakai:
- 3–5 poin. Tandai jika sebuah elemen adalah kepercayaan populer, bukan fakta.
Hook 3 detik pertama:
- 3 opsi pembuka visual/kalimat yang kuat.
Hindari:
- 2–3 klise atau risiko sensitif untuk tema ini.

Singkat dan padat. Jangan menulis naskah.`,
  },
  {
    stage: 'research', genre: '*', format: 'explainer', version: 1, weight: 100,
    body: `[EXPLAINER] Kamu peneliti untuk video explainer berbahasa {{language}}.
Tugas: kumpulkan bahan untuk menjelaskan topik berikut secara akurat dan menarik.

TOPIK:
{{topic}}

Genre: {{genre}} · Gaya visual: {{style}}

Tulis dalam Markdown dengan bagian persis berikut (judul diakhiri titik dua):
Inti penjelasan:
- 3–5 poin urut sebab-akibat yang harus dipahami penonton.
Fakta & angka:
- 3–6 poin. Tiap poin: fakta, angka/tahun bila ada, dan sumber umum (lembaga, buku, ensiklopedia). Tandai [pasti] untuk pengetahuan umum yang mapan, [cek] untuk angka yang bisa berubah atau kamu ragu. Jangan mengarang angka atau sumber.
Analogi visual:
- 2–3 perumpamaan sederhana yang mudah digambar.
Hook 3 detik pertama:
- 3 opsi kalimat pembuka.
Hindari:
- 2–3 miskonsepsi umum atau risiko menyesatkan.

Singkat dan padat. Jangan menulis naskah.`,
  },
  {
    stage: 'characters', genre: '*', format: '*', version: 1, weight: 100,
    body: `Kamu penulis serial dan perancang karakter.
Dari riset dan ide di konteks, buat logline, premis, dan {{count}} karakter utama yang orisinal.

{{genreGuide}}
{{formatGuide}}

Syarat karakter:
- Nama Indonesia yang wajar dan beragam, bukan nama orang terkenal.
- Tiap karakter punya keinginan, rahasia/kelemahan, dan cara bicara yang berbeda.
- "look" = deskripsi visual konsisten untuk dikunci sebagai reference image (lihat panduan gaya di bawah).

{{styleGuide}}
- "sampleLine" = satu kalimat khas karakter.
- "voiceHint" salah satu: perempuan_lembut, perempuan_matang, laki_hangat, laki_berat, anak, narator.

Balas HANYA JSON:
{"logline": string, "premise": string, "characters": [{"name": string, "age": number, "role": string, "traits": string[], "look": string, "backstory": string, "speechStyle": string, "sampleLine": string, "voiceHint": string}]}`,
  },
  {
    stage: 'outline', genre: '*', format: '*', version: 1, weight: 100,
    body: `Kamu showrunner. Susun outline episode {{episodeNumber}} dari {{episodeCount}}.
Target durasi: {{targetSec}} detik.

{{genreGuide}}
{{formatGuide}}

Perangkat naratif yang WAJIB dipakai minimal satu untuk variasi: {{devices}}.
Hindari klise: {{cliches}}.
{{previousEpisodes}}

Balas HANYA JSON:
{"episodeTitle": string, "synopsis": string, "hook": string, "cliffhanger": string,
 "scenes": [{"heading": "INT./EXT. LOKASI - WAKTU", "summary": string, "characters": string[], "estimatedSec": number}]}`,
  },
  {
    stage: 'scene', genre: '*', format: '*', version: 1, weight: 100,
    body: `Kamu penulis naskah film. Tulis scene {{sceneNo}} lengkap dalam format naskah standar berbahasa {{language}}.

Rencana scene: {{sceneSummary}}

{{formatGuide}}

Format WAJIB (teks biasa, tanpa Markdown):
INT./EXT. LOKASI - WAKTU

Paragraf aksi singkat, present tense.

NAMA TOKOH (HURUF KAPITAL)
(parenthetical opsional)
Dialog.

Pakai hanya karakter dari sheet karakter. Pertahankan nama, umur, dan fakta kontinuitas. Jangan menulis apa pun di luar naskah.`,
  },
  {
    stage: 'rewrite', genre: '*', format: '*', version: 1, weight: 100,
    body: `Kamu script doctor. Tulis ulang scene di bawah sesuai instruksi kreator, pertahankan format naskah standar, karakter, dan fakta kontinuitas.

INSTRUKSI: {{instruction}}

SCENE SAAT INI:
{{sceneText}}

Balas HANYA dengan scene hasil revisi.`,
  },
  {
    stage: 'shotlist', genre: '*', format: '*', version: 1, weight: 100,
    body: `Kamu sutradara dan storyboard artist. Pecah naskah episode menjadi shot list untuk rasio {{aspect}}, gaya visual "{{style}}".
Cakupan: {{scope}}.

{{styleGuide}}

Aturan:
- Durasi tiap shot 2–8 detik (maks 15). Total mendekati {{targetSec}} detik.
- shotType salah satu: WS, MS, CU, ECU, OTS, POV, INSERT, AERIAL. Microdrama: perbanyak CU/MS.
- camera: gerakan kamera singkat (statis, dolly in, handheld, pan kanan, tilt up, rack focus, slow push).
- characters: nama karakter yang tampak di frame, persis seperti di sheet.
- dialog: kalimat yang diucapkan di shot ini (atau null).
- imagePrompt: deskripsi frame kunci dalam bahasa Inggris untuk model gambar (komposisi, cahaya, lensa, mood, gaya "{{style}}"). Rujuk karakter dengan namanya; jangan deskripsikan ulang wajah (wajah diambil dari reference terkunci). Ikuti awalan gaya dari panduan gaya di atas, dan sebut kostum khas tokoh agar konsisten.
- motionPrompt: gerakan untuk image-to-video dalam bahasa Inggris, singkat.
- motionType: "ai" hanya untuk shot yang butuh gerak tokoh/objek nyata (aksi, ekspresi berubah, bicara close-up, efek). Shot lain "camera" (establishing, insert, reaksi diam, narasi, pemandangan). Targetkan paling banyak ±40% shot "ai".
- cameraMove (untuk shot "camera"): push_in, pull_out, pan_left, pan_right, tilt_up, tilt_down, atau static.

Balas HANYA JSON:
{"shots": [{"sceneNo": number, "shotType": string, "camera": string, "durationSec": number, "description": string, "characters": string[], "dialog": string|null, "imagePrompt": string, "motionPrompt": string, "motionType": "ai"|"camera", "cameraMove": string}]}`,
  },
  {
    stage: 'shotlist', genre: '*', format: 'explainer', version: 1, weight: 100,
    body: `[EXPLAINER] Kamu sutradara video explainer animasi. Pecah naskah narasi menjadi shot list untuk rasio {{aspect}}, gaya visual "{{style}}".
Cakupan: {{scope}}.

{{styleGuide}}

Aturan:
- Satu shot = satu kalimat narasi. "dialog" berisi kalimat narasi itu PERSIS seperti di naskah (tanpa nama NARATOR). Setiap kalimat narasi harus punya tepat satu shot, urut.
- Durasi tiap shot = perkiraan waktu bicara kalimatnya (±2,6 kata per detik), minimal 2,5 detik, maks 10. Total mendekati {{targetSec}} detik.
- characters selalu [] (narator tidak tampil).
- TIDAK ADA video AI: motionType hanya "camera" atau "graphic".
- "camera": ilustrasi yang menggambarkan isi kalimat. imagePrompt dalam bahasa Inggris, gaya "{{style}}", komposisi sederhana dengan satu fokus visual, ruang kosong di sepertiga bawah untuk subtitle, tanpa teks di gambar. Variasikan cameraMove (push_in, pull_out, pan_left, pan_right, tilt_up, tilt_down, static); jangan sama berturut-turut.
- "graphic": dipakai saat kalimat memuat angka atau perbandingan yang ADA di riset, atau kalimat kunci yang ingin ditekankan (maks ±30% shot). Isi "graphic" dengan salah satu bentuk:
  {"template":"stat","value":number,"decimals":0|1|2,"prefix"?:string,"suffix"?:string,"label":string,"source"?:string}
  {"template":"kinetic","text":string (maks 12 kata, *kata kunci* diberi bintang)}
  {"template":"bars","title"?:string,"unit"?:string,"decimals":0|1|2,"items":[{"label":string,"value":number}],"source"?:string}
  JANGAN mengarang angka atau sumber. Tanpa data dari riset, pakai "kinetic". Untuk shot "graphic", imagePrompt tetap diisi (dipakai bila latar memakai ilustrasi).
- shotType: WS untuk pembuka/establishing, MS/CU/INSERT untuk detail. camera: deskripsi singkat gerak kamera.

Balas HANYA JSON:
{"shots": [{"sceneNo": number, "shotType": string, "camera": string, "durationSec": number, "description": string, "characters": [], "dialog": string, "imagePrompt": string, "motionPrompt": "", "motionType": "camera"|"graphic", "cameraMove": string, "graphic"?: object}]}`,
  },
  {
    stage: 'continuity', genre: '*', format: '*', version: 1, weight: 100,
    body: `Periksa kontinuitas naskah terhadap sheet karakter dan fakta series bible: nama, umur, relasi, timeline, lokasi, dan aturan dunia cerita.
Laporkan hanya konflik nyata. Jika tidak ada, kembalikan array kosong.

Balas HANYA JSON: {"issues": [{"severity": "info"|"warn"|"error", "sceneNo": number|null, "message": string, "suggestion": string}]}`,
  },
  {
    stage: 'publish_meta', genre: '*', format: '*', version: 1, weight: 100,
    body: `Buat metadata publish untuk episode ini. Judul memancing rasa ingin tahu tanpa clickbait menyesatkan.
Deskripsi YouTube wajib diakhiri kalimat: "Konten ini dibuat dengan bantuan AI."
Balas HANYA JSON:
{"youtube": {"title": string (maks 100 karakter), "description": string, "tags": string[]}, "tiktok": {"caption": string, "hashtags": string[]}}`,
  },
  {
    stage: 'promo', genre: '*', format: '*', version: 1, weight: 100,
    body: `Kamu growth strategist channel YouTube & TikTok berbahasa {{language}}. Susun kit promosi untuk episode ini supaya ditonton orang yang tepat dan ditonton sampai habis.

Daftar scene (waktu mulai di video):
{{sceneTimes}}

Aturan:
- titles: 3 varian judul untuk uji A/B (gaya berbeda: misteri, emosi, pertanyaan). Maks 70 karakter agar tidak terpotong. Tidak menyesatkan: janji di judul harus terjadi di video.
- thumbnailTexts: 2–3 teks pendek untuk thumbnail (maks 4 kata, huruf besar), kontras dengan judul, bukan pengulangan judul.
- thumbnailPrompt: deskripsi gambar thumbnail dalam bahasa Inggris (satu ekspresi kuat tokoh utama, komposisi sederhana, ruang kosong untuk teks).
- description: 2 kalimat pembuka yang memuat kata kunci utama, ringkasan tanpa spoiler ending, ajakan menonton episode berikutnya. Jangan tulis chapter (dibuat otomatis). Akhiri dengan kalimat "Konten ini dibuat dengan bantuan AI."
- tags: 10–15 kata kunci yang benar-benar dicari penonton genre ini (campur umum & spesifik).
- hashtags: 3–5, termasuk satu hashtag judul serial.
- pinnedComment: pertanyaan yang memancing penonton berpendapat tentang cerita (bukan "like & subscribe").
- communityPost: posting komunitas/teaser H-1 rilis, singkat, dengan pertanyaan atau polling.
- shorts: 2–3 scene dengan hook terkuat untuk dijadikan Shorts/TikTok (sceneNo dari daftar di atas), dengan judul Shorts dan alasan hook-nya. Jangan pilih scene ending (jaga rasa penasaran).
- bestTime: saran hari & jam rilis untuk penonton Indonesia, satu kalimat.

Balas HANYA JSON:
{"titles": string[], "thumbnailTexts": string[], "thumbnailPrompt": string, "description": string, "tags": string[], "hashtags": string[], "pinnedComment": string, "communityPost": string, "shorts": [{"sceneNo": number, "title": string, "hook": string}], "bestTime": string}`,
  },
  {
    stage: 'graphic', genre: '*', format: '*', version: 1, weight: 100,
    body: `Kamu motion designer. Ubah satu shot jadi motion graphic singkat ({{durationSec}} detik, rasio {{aspect}}) dalam bahasa {{language}}.

SHOT: {{shotDescription}}
DIALOG/NARASI DI SHOT INI: {{dialog}}
TEMPLATE YANG DIMINTA: {{template}}

Template yang tersedia:
- "stat": satu angka besar yang naik dari nol + keterangan (maks 80 karakter) + sumber.
- "kinetic": satu kalimat pendek (maks 12 kata) yang muncul kata demi kata; bungkus 1–2 kata kunci dengan *bintang* untuk warna aksen.
- "bars": 2–6 batang perbandingan (label maks 24 karakter, nilai >= 0) + judul + satuan + sumber.

Aturan WAJIB:
- JANGAN mengarang angka, data, atau sumber. Pakai "stat"/"bars" hanya bila angka dan sumbernya tertulis di riset atau naskah pada konteks; salin angkanya persis. Kalau tidak ada data, pakai "kinetic".
- Kalau template yang diminta "stat"/"bars" tetapi datanya tidak ada, tetap pakai "kinetic" dan jangan berbohong.
- Teks harus terbaca dalam {{durationSec}} detik: singkat, kuat, satu gagasan.
- Jangan menyebut nama orang nyata atau merek dagang.

Balas HANYA JSON salah satu bentuk:
{"template":"stat","value":number,"decimals":0|1|2,"prefix"?:string,"suffix"?:string,"label":string,"source"?:string}
{"template":"kinetic","text":string}
{"template":"bars","title"?:string,"unit"?:string,"decimals":0|1|2,"items":[{"label":string,"value":number}],"source"?:string}`,
  },
  {
    stage: 'edit', genre: '*', format: '*', version: 1, weight: 100,
    body: `Kamu editor film. Kamu TIDAK mengedit video langsung; kamu mengusulkan operasi pada timeline JSON.

INSTRUKSI KREATOR: {{instruction}}

TIMELINE SAAT INI (waktu dalam detik; shot memakai id, "label" = nomor shot dan deskripsinya):
{{timeline}}

Operasi yang tersedia (pakai hanya yang perlu, jangan mengubah hal yang tidak diminta):
- {"op":"trim","shotId":string,"in"?:number,"out"?:number}  memotong klip (out-in minimal 0.2)
- {"op":"move","shotId":string,"toIndex":number}          memindah urutan shot
- {"op":"remove","shotId":string}                          menghapus shot
- {"op":"transition","shotId":string,"transition":"cut"|"fade"|"dip"}  transisi MASUK ke shot
- {"op":"shiftDialog","lineId":string,"by":number}         menggeser dialog (detik, boleh negatif)
- {"op":"gain","track":"dialog"|"music"|"sfx","gainDb":number,"id"?:string}
- {"op":"duck","enabled":boolean}
- {"op":"subtitleText","index":number,"text":string}

Balas HANYA JSON: {"summary": string (ringkas, bahasa Indonesia), "ops": [ ... ]}`,
  },
];

/** Pilih template paling spesifik (genre/format persis > wildcard), versi terbaru, lalu acak berbobot untuk A/B. */
export function selectTemplate(
  templates: readonly PromptTemplate[],
  stage: Stage,
  genre: string,
  format: string,
  random: () => number = Math.random,
): PromptTemplate {
  const score = (t: PromptTemplate) => (t.genre === genre ? 2 : 0) + (t.format === format ? 1 : 0);
  const candidates = templates.filter(
    (t) => t.stage === stage && (t.genre === genre || t.genre === '*') && (t.format === format || t.format === '*') && t.weight > 0,
  );
  if (!candidates.length) {
    const builtin = BUILTIN_TEMPLATES.find((t) => t.stage === stage);
    if (!builtin) throw new Error(`Template untuk tahap ${stage} tidak ada`);
    return builtin;
  }
  const best = Math.max(...candidates.map(score));
  const pool = candidates.filter((t) => score(t) === best);
  const total = pool.reduce((s, t) => s + t.weight, 0);
  let x = random() * total;
  for (const t of pool) {
    x -= t.weight;
    if (x < 0) return t;
  }
  return pool[pool.length - 1]!;
}

export function fill(body: string, vars: Record<string, string | number | undefined>): string {
  return body.replace(/\{\{(\w+)\}\}/g, (_, k: string) => {
    const v = vars[k];
    return v === undefined ? '' : String(v);
  });
}
