// Roda a organização por IA sem abrir o app. Com --refazer, recria as áreas e reclassifica tudo.
import { join } from 'node:path';
import { openDb } from '../lib/db.mjs';
import { buildGraph } from '../lib/graph.mjs';
import { enrich } from '../lib/enrich.mjs';
import { organize } from '../lib/organize.mjs';
import { readScreens } from '../lib/screen.mjs';
import { transcribe } from '../lib/transcribe.mjs';
import { exportVault } from '../lib/vault.mjs';

const root = join(import.meta.dirname, '..');
const db = openDb(join(root, 'data', 'cerebro.db'));
if (process.argv.includes('--refazer')) db.resetAi();
const heard = await transcribe(db);
if (heard) console.log(`${heard.done} vídeos ouvidos, ${heard.failed} indisponíveis${heard.error ? `: ${heard.error}` : ''}`);
const seen = await readScreens(db);
if (seen) console.log(`${seen.done} telas lidas, ${seen.failed} indisponíveis${seen.error ? `: ${seen.error}` : ''}`);
const first = await organize(db);
const r = first.stopped ? first : (await enrich(db)) ?? first;
console.log(`${r.done} concluídos na última etapa, ${r.failed} com falha${r.error ? `: ${r.error}` : ''}`);
console.log(`${exportVault(buildGraph(db.items(), db.collections(), db.links()), join(root, 'vault'))} notas em vault/`);
