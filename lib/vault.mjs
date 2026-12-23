// Exporta a mesma rede como notas em Markdown, para abrir a pasta no Obsidian.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';

const DIRS = { area: 'Áreas', topic: 'Tópicos', video: 'Vídeos', entity: 'Citações' };
const safe = (s) => s.replace(/[\\/:*?"<>|#^[\]\n\r]/g, ' ').replace(/\s+/g, ' ').trim().replace(/\.+$/, '').slice(0, 90) || 'Sem título';
const inline = (s) => s.replace(/[[\]]/g, '').replace(/\s+/g, ' ');

function detailLines(d) {
  const out = [];
  const add = (title, lines) => { if (lines.length) out.push(`## ${title}`, ...lines, ''); };
  add(d.ordered ? 'Passo a passo' : 'Detalhes', d.points.map((p, i) => `${d.ordered ? `${i + 1}.` : '-'} ${inline(p)}`));
  add('Ingredientes', d.ingredients.map((p) => `- ${inline(p)}`));
  add('Lugares', d.places.map((p) => `- [${inline(p.name)}](<${p.url}>)${[p.address, p.hours, p.price].filter(Boolean).map((x) => `, ${inline(x)}`).join('')}`));
  if (d.copy) add('Para copiar', d.copy.split('\n').map((l) => `    ${l}`));
  if (d.missing) out.push(`Só no Instagram: ${inline(d.missing)}`, '');
  return out;
}

export function exportVault(graph, dir) {
  const path = new Map(), used = new Set();
  for (const n of graph.nodes) {
    let name = safe(n.label);
    if (used.has(`${n.type}/${name.toLowerCase()}`)) name = `${name} (${n.code ?? n.id.length})`;
    used.add(`${n.type}/${name.toLowerCase()}`);
    path.set(n.id, `${DIRS[n.type]}/${name}`);
  }
  const link = (id, label) => `[[${path.get(id)}|${inline(label)}]]`;
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const near = new Map(graph.nodes.map((n) => [n.id, []]));
  for (const l of graph.links) { near.get(l.source).push(l.target); near.get(l.target).push(l.source); }

  const files = new Map();
  for (const n of graph.nodes) {
    const others = near.get(n.id).map((id) => byId.get(id));
    const bullets = (type) => others.filter((o) => o.type === type).map((o) => `- ${link(o.id, o.label)}`).join('\n');
    let body;
    if (n.type === 'video') {
      body = ['---', `autor: ${JSON.stringify(n.username)}`, `link: https://www.instagram.com/p/${n.code}/`,
        `colecoes: ${JSON.stringify(n.collections)}`, '---', '', n.summary, '', ...detailLines(n.details),
        `[Ver no Instagram](https://www.instagram.com/p/${n.code}/)`, '',
        `Área: ${link(n.area, byId.get(n.area).label)}`, '', '## Tópicos', bullets('topic'), '',
        ...(n.entities.length ? ['## Citados', ...n.entities.map((e) => `- [${inline(e.name)}](<${e.url}>) (${e.kind})`), ''] : []),
        ...(n.screen ? ['## Texto na tela', n.screen.split('\n').map((l) => `> ${l.replace(/\[\[/g, '[ [')}`).join('\n'), ''] : []),
        '## Legenda original', n.caption.split('\n').map((l) => `> ${l.replace(/\[\[/g, '[ [')}`).join('\n')].join('\n');
    } else {
      body = [n.url ? `[Pesquisar](<${n.url}>)\n` : '', n.type === 'area' ? `## Tópicos\n${bullets('topic')}` : '',
        n.type === 'topic' ? `Área: ${link(n.area, byId.get(n.area).label)}\n` : '',
        n.type === 'area' ? '' : `## Vídeos\n${bullets('video')}`].filter(Boolean).join('\n');
    }
    files.set(`${path.get(n.id)}.md`, `${body}\n`);
  }

  // Só remove notas que este programa gerou antes; notas criadas pela pessoa ficam intactas.
  const manifest = join(dir, '.gerado.json');
  let before = [];
  try { before = JSON.parse(readFileSync(manifest, 'utf8')); } catch { /* primeira exportação */ }
  for (const f of before) if (!files.has(f)) rmSync(join(dir, f), { force: true });
  for (const [f, body] of files) { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), body); }
  writeFileSync(manifest, JSON.stringify([...files.keys()]));
  return files.size;
}
