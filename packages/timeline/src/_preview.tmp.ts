import { writeFileSync } from 'node:fs';
import { splitSubtitle } from './assemble';
import { toAss } from './ass';
const subs = [...splitSubtitle('Jangan pernah jawab telepon dari nomor itu.', 0.2, 2.6), ...splitSubtitle('Kenapa? Karena dia sudah meninggal tiga tahun lalu!', 3.0, 3.2)];
writeFileSync(process.argv[2]!, toAss(subs, { width: 1080, height: 1920 }, { style: 'word', watermark: { text: 'Pilem Studio', untilSec: 6 } }));
