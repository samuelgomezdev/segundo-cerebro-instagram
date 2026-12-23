// Preenche os detalhes e os sites dos salvos fictícios com a mesma IA do app.
import { readFileSync, writeFileSync } from 'node:fs';
import { openDb } from '../lib/db.mjs';
import { enrich } from '../lib/enrich.mjs';
import { loadDemo } from '../server.mjs';

const file = new URL('../demo/salvos.json', import.meta.url);
const demo = JSON.parse(readFileSync(file, 'utf8'));
const db = openDb(':memory:');
loadDemo(db);
await enrich(db);
demo.items = demo.items.map((it) => ({ ...it, details: db.item(it.code).details }));
demo.links = db.links();
writeFileSync(file, `${JSON.stringify(demo, null, 1)}\n`);
