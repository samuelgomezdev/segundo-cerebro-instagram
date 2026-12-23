const COLORS = ['#f0b45b', '#5fb8e8', '#7fcf8a', '#ee8272', '#b79cf0', '#4fcbbd', '#e88fc0', '#c9cf5c', '#8fa6f5', '#d9a07a'];
const GREY = '#8a949e';
// Na demonstração online não há app local: os dados vêm de um arquivo pronto.
const STATIC = 'static' in document.documentElement.dataset;
const $ = (id) => document.getElementById(id);
const canvas = $('graph'), ctx = canvas.getContext('2d');
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
const norm = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

let data = { nodes: [], links: [], collections: [] };
let nodes = [], links = [], byId = new Map(), near = new Map();
let lastStatus = null;
let selected = null, hover = null, matches = null, heat = 0, frame = 0, signature = '';
const view = { x: 0, y: 0, k: 1 };

function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null) e.setAttribute(k, v);
  }
  e.append(...kids.filter((k) => k !== null && k !== undefined));
  return e;
}
const dot = (color) => { const d = el('span', { class: 'dot' }); d.style.background = color; return d; };
const color = (n) => byId.get(n.type === 'area' ? n.id : n.area)?.color ?? GREY;
const radius = (n) => (n.type === 'area' ? 17 + Math.sqrt(n.count) * 1.1 : n.type === 'topic' ? 8 + Math.sqrt(n.count) * 1.3 : n.type === 'entity' ? 6 : 5.5);

/* ---------- Dados ---------- */

async function load() {
  const next = await (await fetch(STATIC ? 'graph.json' : 'api/graph')).json();
  const sig = JSON.stringify([next.nodes.length, next.links.length, next.pending, next.nodes.filter((n) => n.screen).length, next.nodes.filter((n) => n.details?.points.length || n.details?.missing || n.details?.places.length).length, next.nodes.reduce((t, n) => t + (n.entities?.filter((e) => e.direct).length ?? 0), 0), next.total, next.collections]);
  if (sig === signature) return;
  signature = sig;
  const old = byId;
  data = next;
  nodes = data.nodes;
  byId = new Map(nodes.map((n) => [n.id, n]));
  links = data.links.map((l) => ({ source: byId.get(l.source), target: byId.get(l.target) }));
  near = new Map(nodes.map((n) => [n.id, new Set()]));
  for (const l of links) { near.get(l.source.id).add(l.target); near.get(l.target.id).add(l.source); }

  const areas = nodes.filter((n) => n.type === 'area');
  areas.forEach((a, i) => { a.color = a.label === 'Outros' ? GREY : COLORS[i % COLORS.length]; a.angle = (i / areas.length) * Math.PI * 2; });
  const ring = 60 + Math.sqrt(nodes.length) * 16;
  nodes.forEach((n, i) => {
    const prev = old.get(n.id);
    const home = byId.get(n.type === 'area' ? n.id : n.area);
    const spread = n.type === 'area' ? 0 : 40 + (i % 13) * 9;
    n.r = radius(n);
    n.x = prev?.x ?? Math.cos(home.angle) * ring + Math.cos(i * 2.4) * spread;
    n.y = prev?.y ?? Math.sin(home.angle) * ring + Math.sin(i * 2.4) * spread;
    n.vx = n.vy = 0;
    n.text = norm([n.label, n.summary, n.caption, n.username, ...(n.collections ?? []), ...(n.entities ?? []).map((e) => e.name),
      n.screen, ...(n.details ? [...n.details.points, ...n.details.ingredients, ...n.details.places.flatMap((p) => [p.name, p.address])] : [])].filter(Boolean).join(' '));
  });

  const first = !old.size;
  heat = first ? 1 : 0.35;
  const warm = performance.now() + 700;
  while (heat > (calm ? 0.02 : 0.12) && performance.now() < warm) step();
  if (first) fit();

  const select = $('collection'), current = select.value;
  select.replaceChildren(el('option', { value: '' }, 'Todas as coleções'), ...data.collections.map((c) => el('option', { value: c }, c)));
  select.value = data.collections.includes(current) ? current : '';
  showEmpty();
  filter();
  if (selected) { selected = byId.get(selected.id) ?? null; open(selected, false); }
  draw();
}

function showEmpty() {
  const box = $('empty');
  box.hidden = nodes.length > 0;
  if (!box.hidden && data.total) box.replaceChildren(el('h2', {}, 'Organizando seus vídeos'), el('p', {}, `${data.total} salvos recebidos. A IA está lendo as legendas e criando as áreas. O grafo aparece aqui sozinho.`));
  else if (!box.hidden) {
    box.replaceChildren(el('h2', {}, 'Conecte o seu Instagram'), el('ol', {},
      el('li', {}, 'Abra chrome://extensions e ative o Modo do desenvolvedor.'),
      el('li', {}, 'Clique em Carregar sem compactação e escolha a pasta extension deste projeto.'),
      el('li', {}, 'Com o Instagram logado, abra Perfil > Salvos e role até o fim para trazer os nomes das coleções.'),
      el('li', {}, 'Clique no ícone da extensão e em Sincronizar agora.')));
  }
}

async function refreshStatus() {
  if (STATIC) { $('status').textContent = `Demonstração com ${data.total} salvos fictícios`; return; }
  let text;
  try {
    const s = lastStatus = await (await fetch('api/status')).json();
    const when = s.lastSync ? new Date(s.lastSync).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : null;
    text = s.demo ? `Demonstração com ${s.total} salvos fictícios`
      : s.job.running ? (s.job.total ? `${s.job.stage ?? 'Organizando'}: ${s.job.done} de ${s.job.total}` : 'Preparando a organização…')
      : s.job.error ? `A IA parou: ${s.job.error}`
      : when ? `${s.total} salvos, sincronizados em ${when}` : 'Nada sincronizado ainda';
    if (!s.demo) await load();
  } catch { lastStatus = null; text = 'O app local não está respondendo'; }
  $('status').textContent = text;
}

/* ---------- Física ---------- */

function step() {
  const n = nodes.length;
  for (let i = 0; i < n; i++) {
    const a = nodes[i];
    for (let j = i + 1; j < n; j++) {
      const b = nodes[j];
      const dx = a.x - b.x || 0.1, dy = a.y - b.y || 0.1;
      const d2 = dx * dx + dy * dy;
      if (d2 > 90000) continue;
      let f = (a.r * b.r * 2.6 * heat) / (d2 + 30);
      const gap = a.r + b.r + 5;
      if (d2 < gap * gap) f += 0.09;
      const fx = Math.max(-6, Math.min(6, dx * f)), fy = Math.max(-6, Math.min(6, dy * f));
      a.vx += fx; a.vy += fy; b.vx -= fx; b.vy -= fy;
    }
  }
  for (const { source: s, target: t } of links) {
    const want = s.type === 'area' ? 95 : s.type === 'topic' ? 38 : 80;
    const dx = t.x - s.x, dy = t.y - s.y, d = Math.hypot(dx, dy) || 1;
    const f = ((d - want) / d) * (s.type === 'entity' ? 0.012 : 0.09) * heat;
    t.vx -= dx * f; t.vy -= dy * f;
    const back = s.type === 'area' ? 0.3 : 0.15;
    s.vx += dx * f * back; s.vy += dy * f * back;
  }
  for (const a of nodes) {
    a.vx -= a.x * 0.005 * heat; a.vy -= a.y * 0.005 * heat;
    a.vx *= 0.6; a.vy *= 0.6;
    if (a !== drag?.node) { a.x += a.vx; a.y += a.vy; }
  }
  heat *= 0.988;
}

/* ---------- Desenho ---------- */

function draw() { if (!frame) frame = requestAnimationFrame(paint); }

function paint() {
  frame = 0;
  if (heat > 0.02) { step(); draw(); }
  const dpr = devicePixelRatio || 1, w = canvas.clientWidth, h = canvas.clientHeight;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  ctx.translate(w / 2 + view.x, h / 2 + view.y);
  ctx.scale(view.k, view.k);

  const focus = hover ?? selected;
  const lit = focus ? new Set([focus, ...near.get(focus.id)]) : null;
  const strong = (n) => (lit ? lit.has(n) : !matches || matches.has(n));

  for (const l of links) {
    const on = lit ? l.source === focus || l.target === focus : strong(l.source) && strong(l.target);
    ctx.globalAlpha = on ? (lit ? 0.8 : 0.28) : 0.06;
    ctx.strokeStyle = color(l.target);
    ctx.lineWidth = (on && lit ? 1.6 : 0.9) / Math.sqrt(view.k);
    ctx.beginPath(); ctx.moveTo(l.source.x, l.source.y); ctx.lineTo(l.target.x, l.target.y); ctx.stroke();
  }
  for (const n of nodes) {
    ctx.globalAlpha = strong(n) ? 1 : 0.13;
    ctx.fillStyle = color(n);
    ctx.beginPath();
    if (n.type === 'entity') { ctx.moveTo(n.x, n.y - n.r * 1.3); ctx.lineTo(n.x + n.r * 1.3, n.y); ctx.lineTo(n.x, n.y + n.r * 1.3); ctx.lineTo(n.x - n.r * 1.3, n.y); ctx.closePath(); }
    else ctx.arc(n.x, n.y, n.r, 0, Math.PI * 2);
    if (n.type === 'topic') { ctx.fillStyle = '#0f1317'; ctx.fill(); ctx.strokeStyle = color(n); ctx.lineWidth = 2.5; ctx.stroke(); } else ctx.fill();
    if (n === selected) { ctx.strokeStyle = '#fff'; ctx.lineWidth = 2 / view.k; ctx.beginPath(); ctx.arc(n.x, n.y, n.r + 4 / view.k, 0, Math.PI * 2); ctx.stroke(); }
  }
  labels(w, h, lit, focus, strong);
}

// Rótulos em tamanho de tela, por prioridade, sem sobrepor uns aos outros.
function labels(w, h, lit, focus, strong) {
  const dpr = devicePixelRatio || 1;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.textAlign = 'center'; ctx.textBaseline = 'top'; ctx.lineJoin = 'round';
  const wanted = nodes.filter((n) => strong(n) && (n === focus || n.type === 'area' || (lit?.has(n) && lit.size < 40)
    || (n.type === 'topic' && view.k > 0.55) || (n.type === 'entity' && view.k > 1.1) || (n.type === 'video' && (view.k > 2 || matches?.size < 25))));
  const rank = { area: 1, topic: 2, entity: 3, video: 4 };
  wanted.sort((a, b) => (a === focus ? 0 : rank[a.type]) - (b === focus ? 0 : rank[b.type]) || (b.count ?? 0) - (a.count ?? 0));
  const placed = [];
  for (const n of wanted) {
    const x = w / 2 + view.x + n.x * view.k, y = h / 2 + view.y + (n.y + n.r) * view.k + 4;
    if (x < -80 || x > w + 80 || y < -30 || y > h + 30) continue;
    const size = n.type === 'area' ? 16 : n.type === 'topic' ? 13 : 12;
    ctx.font = `${n.type === 'area' ? 600 : 400} ${size}px "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif`;
    const text = n.label.length > 42 ? `${n.label.slice(0, 40)}…` : n.label;
    const half = ctx.measureText(text).width / 2 + 3;
    const box = [x - half, y - 1, x + half, y + size + 3];
    if (placed.some((p) => box[0] < p[2] && box[2] > p[0] && box[1] < p[3] && box[3] > p[1])) continue;
    placed.push(box);
    ctx.globalAlpha = 1;
    ctx.strokeStyle = '#0f1317'; ctx.lineWidth = 4; ctx.strokeText(text, x, y);
    ctx.fillStyle = n.type === 'area' || n === focus ? '#fff' : '#cbd2d9'; ctx.fillText(text, x, y);
  }
}

// Enquadra um conjunto de pontos, com folga para os rótulos.
function frameNodes(list, max) {
  if (!list.length) return;
  const xs = list.map((n) => n.x), ys = list.map((n) => n.y);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const w = Math.max(80, canvas.clientWidth - 170), h = Math.max(80, canvas.clientHeight - 150);
  view.k = Math.min(max, Math.max(0.15, Math.min(w / (x1 - x0 + 1), h / (y1 - y0 + 1))));
  view.x = (-(x0 + x1) / 2) * view.k; view.y = (-(y0 + y1) / 2) * view.k - 10;
  draw();
}
const fit = () => frameNodes(nodes, 2);

function zoom(factor, cx = 0, cy = 0) {
  const k = Math.min(6, Math.max(0.12, view.k * factor));
  view.x = cx - ((cx - view.x) / view.k) * k; view.y = cy - ((cy - view.y) / view.k) * k; view.k = k;
  draw();
}

/* ---------- Mouse e toque ---------- */

let drag = null;
const pointers = new Map();
const local = (e) => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2]; };
function hit(e) {
  const [px, py] = local(e), x = (px - view.x) / view.k, y = (py - view.y) / view.k;
  let best = null, dist = Infinity;
  for (const n of nodes) {
    const d = Math.hypot(n.x - x, n.y - y) - n.r;
    if (d < 6 / view.k && d < dist) { best = n; dist = d; }
  }
  return best;
}
canvas.addEventListener('pointerdown', (e) => {
  canvas.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, local(e));
  drag = pointers.size === 1 ? { node: hit(e), from: local(e), last: local(e), moved: false } : null;
});
canvas.addEventListener('pointermove', (e) => {
  const p = local(e);
  if (pointers.size === 2 && pointers.has(e.pointerId)) {
    const gap = () => { const [a, b] = [...pointers.values()]; return Math.hypot(a[0] - b[0], a[1] - b[1]); };
    const before = gap(); pointers.set(e.pointerId, p);
    const [a, b] = [...pointers.values()];
    return zoom(gap() / (before || 1), (a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
  }
  if (!drag) {
    const n = hit(e);
    if (n !== hover) { hover = n; canvas.classList.toggle('over', !!n); draw(); }
    return;
  }
  if (Math.hypot(p[0] - drag.from[0], p[1] - drag.from[1]) > 4) drag.moved = true;
  if (!drag.moved) return;
  canvas.classList.add('drag');
  const dx = p[0] - drag.last[0], dy = p[1] - drag.last[1];
  drag.last = p;
  if (drag.node) { drag.node.x += dx / view.k; drag.node.y += dy / view.k; heat = Math.max(heat, 0.15); }
  else { view.x += dx; view.y += dy; }
  draw();
});
const release = (e) => {
  pointers.delete(e.pointerId);
  canvas.classList.remove('drag');
  if (e.type === 'pointerup' && drag && !drag.moved) open(drag.node);
  drag = null;
};
canvas.addEventListener('pointerup', release);
canvas.addEventListener('pointercancel', release);
canvas.addEventListener('pointerleave', () => { if (!drag && hover) { hover = null; draw(); } });
canvas.addEventListener('wheel', (e) => { e.preventDefault(); zoom(Math.exp(-e.deltaY * 0.0014), ...local(e)); }, { passive: false });

/* ---------- Lista e filtros ---------- */

function filter() {
  const words = norm($('search').value).split(/\s+/).filter(Boolean), col = $('collection').value;
  if (!words.length && !col) matches = null;
  else {
    const found = nodes.filter((n) => words.every((w) => n.text.includes(w)) && (!col || n.collections?.includes(col)));
    matches = new Set(found);
    for (const n of found) if (n.type === 'video') near.get(n.id).forEach((m) => { if (m.type === 'topic') matches.add(m).add(byId.get(m.area)); });
  }
  tree(words.length > 0 || !!col);
  draw();
}

const item = (n, cls) => el('button', { type: 'button', class: `row ${cls}`, 'data-id': n.id, onclick: () => open(n) },
  cls === 'topic' ? null : dot(color(n)), el('span', { class: 'name' }, n.label), n.count ? el('span', { class: 'count' }, String(n.count)) : null);

function tree(searching) {
  const box = $('tree');
  if (searching) {
    const videos = [...matches].filter((n) => n.type === 'video');
    box.replaceChildren(el('p', { class: 'hint' }, videos.length === 1 ? '1 vídeo' : `${videos.length} vídeos`), ...videos.slice(0, 200).map((v) => item(v, 'video')));
  } else {
    const at = selected && (selected.type === 'area' ? selected.id : selected.area);
    box.replaceChildren(...nodes.filter((n) => n.type === 'area').flatMap((a) => [item(a, 'area'),
      ...(a.id === at ? nodes.filter((n) => n.type === 'topic' && n.area === a.id).sort((x, y) => y.count - x.count).map((t) => item(t, 'topic')) : [])]));
  }
  box.querySelectorAll('[data-id]').forEach((b) => b.setAttribute('aria-current', String(b.dataset.id === selected?.id)));
}

/* ---------- Painel ---------- */

function open(n, move = true) {
  const changed = n !== selected;
  selected = n;
  tree(!!matches);
  const panel = $('panel');
  panel.hidden = !n;
  if (n && (changed || !panel.childElementCount)) { panel.replaceChildren(...details(n)); panel.scrollTop = 0; if (move) panel.focus({ preventScroll: true }); }
  if (n && move) frameNodes([n, ...near.get(n.id)], 1.8);
  draw();
}

const chips = (list) => el('div', { class: 'chips' }, ...list.map((n) => el('button', { type: 'button', class: 'chip', onclick: () => open(n) }, n.label, n.count ? el('small', {}, ` ${n.count}`) : null)));
const outside = (href, ...kids) => el('a', { href, target: '_blank', rel: 'noopener noreferrer' }, ...kids);

function details(n) {
  const area = byId.get(n.area), around = [...near.get(n.id)];
  const of = (type) => around.filter((m) => m.type === type);
  const top = el('div', { class: 'top' },
    area ? el('button', { type: 'button', class: 'where', onclick: () => open(area) }, dot(area.color), area.label) : el('span', { class: 'where' }, dot(color(n)), 'Área'),
    el('button', { type: 'button', class: 'close', 'aria-label': 'Fechar detalhes', onclick: () => open(null) }, '×'));

  if (n.type !== 'video') {
    const videos = n.type === 'area' ? nodes.filter((m) => m.type === 'video' && m.area === n.id) : of('video');
    const topics = nodes.filter((m) => m.type === 'topic' && m.area === n.id).sort((a, b) => b.count - a.count);
    return [top, el('h2', {}, n.label), el('p', { class: 'meta' }, videos.length === 1 ? '1 vídeo' : `${videos.length} vídeos`),
      ...(n.url ? [el('ul', { class: 'sites' }, el('li', {}, outside(n.url, el('strong', {}, n.direct ? 'Abrir o site' : 'Pesquisar'), el('span', {}, n.direct ? pretty(n.url) : WHERE[n.kind] ?? 'Google'))))] : []),
      ...(topics.length ? [el('h3', {}, 'Tópicos'), chips(topics)] : []),
      el('h3', {}, 'Vídeos'), ...videos.map((v) => item(v, 'video'))];
  }

  const d = { points: [], ingredients: [], places: [], copy: '', missing: '', ...n.details };
  const url = `https://www.instagram.com/p/${encodeURIComponent(n.code)}/`;
  const time = n.duration ? `${Math.floor(n.duration / 60)}:${String(Math.round(n.duration % 60)).padStart(2, '0')}` : null;
  const sites = n.entities.filter((e) => e.direct);
  // Um lugar com ficha própria não precisa aparecer de novo na lista de citados.
  const shown = d.places.map((p) => norm(p.name));
  const seen = (name) => shown.some((s) => s.includes(norm(name)) || norm(name).includes(s));
  const places = [...d.places, ...(n.place && !d.places.length ? [{ ...n.place }] : [])];
  const others = n.entities.filter((e) => !e.direct && !(e.kind === 'lugar' && seen(e.name)));
  const related = new Map();
  for (const hub of [...of('topic'), ...of('entity')]) for (const v of near.get(hub.id)) if (v.type === 'video' && v !== n) related.set(v, (related.get(v) ?? 0) + (hub.type === 'entity' ? 2 : 1));
  const best = [...related].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([v]) => v);
  const block = (title, ...kids) => [el('h3', {}, title), ...kids];
  const little = !d.points.length && !d.ingredients.length && !d.places.length && !d.copy;

  const media = el('button', { type: 'button', class: 'media', onclick: () => media.replaceWith(el('iframe', { src: `${url}embed/`, title: n.label, allow: 'encrypted-media; fullscreen', allowfullscreen: '' })) },
    el('img', { src: `thumb/${n.code}`, alt: '', onerror: (e) => e.target.remove() }), el('span', { class: 'play' }, 'Assistir aqui'));

  return [top, el('h2', {}, n.label),
    el('p', { class: 'meta' }, [`@${n.username}`, time, ...n.collections].filter(Boolean).join(', ')),
    el('p', {}, n.summary),
    ...(sites.length ? block('Sites', el('ul', { class: 'sites' }, ...sites.map((s) => el('li', {}, outside(s.url, el('strong', {}, s.name), el('span', {}, pretty(s.url))))))) : []),
    ...(places.length ? block(places.length === 1 ? 'Lugar' : 'Lugares', el('ul', { class: 'places' }, ...places.map((p) => el('li', {},
      el('strong', {}, p.name), ...[p.address, p.hours, p.price].filter(Boolean).map((x) => el('span', {}, x)), outside(p.url, 'Ver no mapa'))))) : []),
    ...(d.ingredients.length ? block('Ingredientes', el('ul', { class: 'text' }, ...d.ingredients.map((x) => el('li', {}, x)))) : []),
    ...(d.points.length ? block(d.ordered ? 'Passo a passo' : 'Detalhes', el(d.ordered ? 'ol' : 'ul', { class: 'text' }, ...d.points.map((x) => el('li', {}, x)))) : []),
    ...(d.copy ? block('Para copiar', el('pre', {}, d.copy), copyButton(d.copy)) : []),
    d.missing ? el('p', { class: 'missing' }, el('strong', {}, 'Só no Instagram: '), d.missing) : null,
    ...(data.demo ? [el('p', { class: 'meta' }, 'Este vídeo é fictício.')] : [media, el('p', { class: 'meta' }, outside(url, 'Abrir no Instagram'))]),
    ...(others.length ? block('Pesquisar o que foi citado', el('ul', { class: 'links' }, ...others.map((r) => el('li', {}, outside(r.url, el('span', {}, r.name), el('span', {}, WHERE[r.kind] ?? 'Google')))))) : []),
    ...(of('topic').length ? block('Tópicos', chips(of('topic'))) : []),
    ...(best.length ? block('Relacionados', ...best.map((v) => item(v, 'video'))) : []),
    n.screen ? el('details', little ? { open: '' } : {}, el('summary', {}, 'Texto que aparece na tela'), el('div', { class: 'caption' }, n.screen)) : null,
    n.caption ? el('details', little ? { open: '' } : {}, el('summary', {}, 'Legenda original'), el('div', { class: 'caption' }, n.caption)) : null].filter(Boolean);
}

const WHERE = { lugar: 'Maps', filme: 'onde assistir', livro: 'Google Livros' };
const pretty = (url) => url.replace(/^https:\/\/(www\.)?/, '').replace(/\/$/, '');
function copyButton(value) {
  const b = el('button', { type: 'button', class: 'chip', onclick: async () => {
    try { await navigator.clipboard.writeText(value); b.textContent = 'Copiado'; } catch { b.textContent = 'Selecione o texto e use Ctrl+C'; }
    setTimeout(() => { b.textContent = 'Copiar'; }, 2000);
  } }, 'Copiar');
  return b;
}

/* ---------- Manual ---------- */

function nextStep(s) {
  if (STATIC || s?.demo) return 'Esta é uma demonstração. Clique em uma área, depois em um tópico e em um vídeo para ver como funciona.';
  if (!s) return 'O app foi fechado. Abra de novo o arquivo "Abrir Segundo Cerebro" na pasta do projeto.';
  if (!s.lastSync) return 'Falta conectar o Instagram. Siga a parte "Instalar em um computador novo", no fim deste manual.';
  if (s.job.running) return `Nada. O app está trabalhando (${s.job.stage ?? 'organizando'}: ${s.job.done} de ${s.job.total}). Deixe a janela preta aberta.`;
  if (s.job.error) return `A IA parou: ${s.job.error} Veja "Se algo der errado", mais abaixo.`;
  const hours = (Date.now() - Date.parse(s.lastSync)) / 3.6e6;
  if (hours > 24) return `A última atualização foi há ${Math.floor(hours / 24) === 1 ? '1 dia' : `${Math.floor(hours / 24)} dias`}. Abra o Chrome, clique no ícone da extensão e em Sincronizar agora.`;
  return 'Nada. Está tudo em dia, e os próximos salvos entram sozinhos.';
}

/* ---------- Início ---------- */

$('search').addEventListener('input', filter);
$('collection').addEventListener('change', filter);
$('zoomIn').addEventListener('click', () => zoom(1.4));
$('zoomOut').addEventListener('click', () => zoom(1 / 1.4));
$('fit').addEventListener('click', fit);
$('helpOpen').addEventListener('click', () => { $('now').textContent = nextStep(lastStatus); $('help').showModal(); $('help').scrollTop = 0; });
$('helpClose').addEventListener('click', () => $('help').close());
$('help').addEventListener('click', (e) => { if (e.target === $('help')) $('help').close(); });
addEventListener('keydown', (e) => { if (e.key === 'Escape' && selected && !$('help').open) open(null); });
new ResizeObserver(draw).observe(canvas);
await load().catch(() => {});
refreshStatus();
if (!STATIC) setInterval(() => { if (!document.hidden) refreshStatus(); }, 5000);
