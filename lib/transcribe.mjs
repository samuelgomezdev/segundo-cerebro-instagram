// Ouve os vídeos cuja legenda diz pouco. Opcional: só roda se o Whisper estiver instalado (npm run instalar-audio).
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { constants, cpus, setPriority } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { isMediaUrl } from './sanitize.mjs';

const ROOT = join(import.meta.dirname, '..');
const PYTHON = join(ROOT, '.venv', ...(process.platform === 'win32' ? ['Scripts', 'python.exe'] : ['bin', 'python']));
export const canTranscribe = () => existsSync(PYTHON);

const SHORT = 200;
const emptyDetails = (d) => d && !d.points.length && !d.places.length && !d.ingredients.length && !d.copy;
export const needsAudio = (it) => it.transcript === null && !!it.video && (it.caption.length < SHORT || emptyDetails(it.details));

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    let err = '';
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(err.slice(-200)))));
  });
}

// Guarda só o áudio. Devolve null se o endereço expirou; a próxima sincronização traz um novo.
export async function fetchAudio(it, dir) {
  const file = join(dir, `${it.code}.m4a`), video = join(dir, `${it.code}.mp4`);
  if (existsSync(file) && statSync(file).size > 0) return file;
  if (!isMediaUrl(it.video)) return null;
  try {
    const res = await fetch(it.video, { redirect: 'error', signal: AbortSignal.timeout(120_000) });
    if (!res.ok || Number(res.headers.get('content-length')) > 300e6) return null;
    await writeFile(video, Buffer.from(await res.arrayBuffer()));
    await run('ffmpeg', ['-y', '-loglevel', 'error', '-i', video, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'aac', '-b:a', '48k', file]);
    return file;
  } catch (e) {
    rmSync(file, { force: true });
    // Vídeo sem faixa de áudio: não há o que ouvir.
    return /does not contain any stream|matches no streams/i.test(e.message) ? '' : null;
  } finally { rmSync(video, { force: true }); }
}

// Evita que o app e o comando npm transcrevam os mesmos vídeos ao mesmo tempo.
function lock(file) {
  try {
    writeFileSync(file, String(process.pid), { flag: 'wx' });
    return true;
  } catch {
    try { process.kill(Number(readFileSync(file, 'utf8')), 0); return false; } catch { writeFileSync(file, String(process.pid)); return true; }
  }
}

export async function transcribe(db, options = {}) {
  const dataDir = options.dataDir ?? join(ROOT, 'data'), file = join(dataDir, 'transcricao.lock');
  if (!canTranscribe() || !db.items().some(needsAudio) || !lock(file)) return null;
  try { return await listen(db, { ...options, dataDir }); } finally { rmSync(file, { force: true }); }
}

async function listen(db, { dataDir, limit = Infinity, onProgress = () => {}, log = console.log, model = process.env.WHISPER_MODELO || 'small' } = {}) {
  const todo = db.items().filter(needsAudio).slice(0, limit);
  const result = { stage: 'Ouvindo os vídeos', total: todo.length, done: 0, failed: 0, error: null };
  onProgress(result);
  const dir = join(dataDir, 'audio');
  mkdirSync(dir, { recursive: true });

  const queue = [...todo], ready = new Map();
  await Promise.all(Array.from({ length: 3 }, async () => {
    while (queue.length) {
      const it = queue.shift(), file = await fetchAudio(it, dir);
      if (file) ready.set(it.code, file);
      else if (file === '') { db.setTranscript(it.code, ''); result.done++; } else result.failed++;
    }
  }));
  log(`Áudio: ${ready.size} baixados, ${result.failed} indisponíveis`);
  if (!ready.size) return result;

  const threads = Math.max(2, Math.floor(cpus().length / 2) - 1);
  const child = spawn(PYTHON, [join(ROOT, 'scripts', 'transcrever.py'), model, join(dataDir, 'whisper'), String(threads)], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  // Prioridade baixa: o computador continua utilizável durante a transcrição.
  try { setPriority(child.pid, constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* sem permissão: segue normal */ }
  let err = '';
  child.stderr.on('data', (d) => { err = (err + d).slice(-400); });
  child.stdin.on('error', () => {});
  const closed = new Promise((r) => { child.on('error', r); child.on('close', r); });
  for (const [id, file] of ready) child.stdin.write(`${JSON.stringify({ id, file })}\n`);
  child.stdin.end();

  for await (const line of createInterface({ input: child.stdout })) {
    const r = JSON.parse(line);
    if (r.ready) continue;
    if (r.error) { result.failed++; log(`Áudio ${r.id}: ${r.error}`); } else {
      const text = r.text.trim();
      db.setTranscript(r.id, text);
      result.done++;
      rmSync(ready.get(r.id), { force: true });
    }
    onProgress(result);
    if (result.done % 10 === 0) log(`Áudio: ${result.done}/${result.total}`);
  }
  await closed;
  if (result.done + result.failed < result.total) result.error = `A transcrição parou: ${err.trim().split('\n').pop() || 'sem detalhes'}`;
  return result;
}
