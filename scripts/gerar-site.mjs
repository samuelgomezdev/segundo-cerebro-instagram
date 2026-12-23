// Gera em site/ a demonstração estática publicada no GitHub Pages. Usa só os salvos fictícios.
import { cpSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDb } from '../lib/db.mjs';
import { buildGraph } from '../lib/graph.mjs';
import { loadDemo } from '../server.mjs';

const root = join(import.meta.dirname, '..'), site = join(root, 'site');
rmSync(site, { recursive: true, force: true });
cpSync(join(root, 'public'), site, { recursive: true });
const html = readFileSync(join(site, 'index.html'), 'utf8');
writeFileSync(join(site, 'index.html'), html.replace('<html lang="pt-BR">', '<html lang="pt-BR" data-static>'));
const db = openDb(':memory:');
loadDemo(db);
writeFileSync(join(site, 'graph.json'), JSON.stringify({ ...buildGraph(db.items(), db.collections(), db.links()), demo: true }));
console.log('Demonstração gerada em site/');
