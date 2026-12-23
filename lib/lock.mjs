import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

// Evita que o app e o comando npm façam o mesmo trabalho pesado ao mesmo tempo. Devolve null se já houver outro.
export async function withLock(file, fn) {
  mkdirSync(dirname(file), { recursive: true });
  try { writeFileSync(file, String(process.pid), { flag: 'wx' }); } catch {
    let alive = true;
    try { process.kill(Number(readFileSync(file, 'utf8')), 0); } catch { alive = false; }
    if (alive) return null;
    writeFileSync(file, String(process.pid));
  }
  try { return await fn(); } finally { rmSync(file, { force: true }); }
}
