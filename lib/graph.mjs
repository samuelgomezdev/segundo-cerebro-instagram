import { EMPTY } from './enrich.mjs';
import { norm } from './weblink.mjs';

const search = (q) => `https://www.google.com/search?q=${encodeURIComponent(q)}`;
const maps = (q) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}`;

// direct: leva ao site em si; os demais levam a uma busca no lugar mais útil para cada tipo.
export function entityLink(entity, city, sites = new Map()) {
  const url = entity.url ?? sites.get(norm(entity.name));
  if (url) return { url, direct: true };
  const q = encodeURIComponent(entity.name);
  if (entity.kind === 'lugar') return { url: maps([entity.name, city].filter(Boolean).join(' ')), direct: false };
  if (entity.kind === 'filme') return { url: `https://www.justwatch.com/br/busca?q=${q}`, direct: false };
  if (entity.kind === 'livro') return { url: `https://www.google.com/search?tbm=bks&q=${q}`, direct: false };
  return { url: search(entity.kind === 'outro' ? entity.name : `${entity.name} ${entity.kind}`), direct: false };
}

const withMaps = (d) => ({ ...d, places: d.places.map((p) => ({ ...p, url: maps([p.name, p.address].filter(Boolean).join(', ')) })) });

// Monta a rede: área -> tópico -> vídeo, mais as citações que aparecem em 2 ou mais vídeos.
export function buildGraph(items, collections, siteLinks = []) {
  const sites = new Map(siteLinks.filter((l) => l.url).map((l) => [l.key, l.url]));
  const names = new Map(collections.map((c) => [c.id, c.name]));
  const nodes = [], links = [], areas = new Map(), topics = new Map(), entities = new Map();
  let pending = 0;

  for (const it of items) {
    if (!it.ai) { pending++; continue; }
    const id = `v:${it.code}`;
    const { title, summary, area, entities: found } = it.ai;
    const areaId = `a:${norm(area)}`;
    if (!areas.has(areaId)) areas.set(areaId, { id: areaId, type: 'area', label: area, count: 0 });
    areas.get(areaId).count++;

    nodes.push({
      id, type: 'video', label: title, summary, area: areaId, code: it.code, username: it.username,
      caption: it.caption, screen: it.screen ?? '', duration: it.duration, takenAt: it.takenAt, firstSeen: it.firstSeen,
      collections: it.collections.map((c) => names.get(c)).filter(Boolean),
      place: it.location && { name: it.location.name, url: maps([it.location.name, it.location.city].filter(Boolean).join(' ')) },
      entities: found.map((e) => ({ name: e.name, kind: e.kind, ...entityLink(e, it.location?.city, sites) })),
      details: withMaps(it.details ?? EMPTY),
    });

    if (!it.ai.topics.length) links.push({ source: areaId, target: id });
    for (const name of it.ai.topics) {
      const tid = `t:${norm(name)}`;
      if (!topics.has(tid)) topics.set(tid, { label: name, videos: [], areas: new Map() });
      const t = topics.get(tid);
      t.videos.push(id);
      t.areas.set(areaId, (t.areas.get(areaId) ?? 0) + 1);
    }
    for (const e of new Map(found.map((x) => [norm(x.name), x])).values()) {
      const eid = `e:${norm(e.name)}`;
      if (!entities.has(eid)) entities.set(eid, { ...e, area: areaId, ...entityLink(e, it.location?.city, sites), videos: [] });
      entities.get(eid).videos.push(id);
    }
  }

  for (const [id, t] of topics) {
    const area = [...t.areas].sort((a, b) => b[1] - a[1])[0][0];
    nodes.push({ id, type: 'topic', label: t.label, area, count: t.videos.length });
    links.push({ source: area, target: id });
    t.videos.forEach((v) => links.push({ source: id, target: v }));
  }
  for (const [id, e] of entities) {
    if (e.videos.length < 2) continue;
    nodes.push({ id, type: 'entity', label: e.name, kind: e.kind, area: e.area, url: e.url, direct: e.direct, count: e.videos.length });
    e.videos.forEach((v) => links.push({ source: id, target: v }));
  }
  const ordered = [...areas.values()].sort((a, b) => b.count - a.count);
  return { nodes: [...ordered, ...nodes], links, collections: [...new Set(names.values())].sort(), pending, total: items.length };
}
