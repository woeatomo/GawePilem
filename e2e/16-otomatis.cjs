// Produksi otomatis explainer: topik → estimasi → satu konfirmasi → berjalan sendiri (Worker job) sampai MP4.
const { open, shot, BASE } = require('./lib.cjs');
(async () => {
  const { b, p, errs } = await open();
  await p.goto(BASE + '/otomatis');
  await p.fill('#auto-topic', 'Kenapa langit berwarna biru di siang hari dan jingga saat senja? Untuk penonton remaja.');
  await p.selectOption('#auto-dur', '30');
  await p.selectOption('#auto-style', 'kartun 2D');
  await p.waitForSelector('button:has-text("Buat video otomatis ·")', { timeout: 15000 });
  console.log('estimasi:', (await p.textContent('button:has-text("Buat video otomatis")')).trim());
  await shot(p, 'otomatis-01-form');
  await p.click('button:has-text("Buat video otomatis")');
  await p.click('[role="dialog"] button:has-text("Mulai")');
  await p.waitForURL(/\/otomatis\/[0-9a-f-]{36}/, { timeout: 20000 });
  console.log('pipeline:', p.url());
  // Riset, 2 scene, shot, ilustrasi, VO, animasi, render: semua lewat mode mock + emulator Rendi.
  await p.waitForSelector('text=Video jadi', { timeout: 8 * 60_000 });
  const src = await p.getAttribute('video', 'src');
  if (!src) throw new Error('video tidak ada');
  console.log('video:', src);
  console.log('status:', (await p.textContent('.card h2')).trim());
  await shot(p, 'otomatis-02-selesai');
  console.log('errors:', errs);
  await b.close();
})().catch((e) => { console.error('GAGAL', e.message); process.exit(1); });
