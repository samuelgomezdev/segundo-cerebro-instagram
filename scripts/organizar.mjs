// Roda a organização por IA sem abrir o app. Com --refazer, recria as áreas e reclassifica tudo.
import { join } from 'node:path';
import { openDb } from '../lib/db.mjs';
import { buildGraph } from '../lib/graph.mjs';
import { organize } from '../lib/organize.mjs';
import { exportVault } from '../lib/vault.mjs';

const root = join(import.meta.dirname, '..');
const db = openDb(join(root, 'data', 'cerebro.db'));
if (process.argv.includes('--refazer')) db.resetAi();
const r = await organize(db);
console.log(`${r.done} organizados, ${r.failed} com falha${r.error ? `: ${r.error}` : ''}`);
console.log(`${exportVault(buildGraph(db.items(), db.collections()), join(root, 'vault'))} notas em vault/`);
