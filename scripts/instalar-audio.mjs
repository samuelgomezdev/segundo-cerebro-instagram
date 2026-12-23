// Instala o Whisper em um ambiente isolado (.venv), sem mexer no Python do computador.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..'), win = process.platform === 'win32';
const run = (cmd, args, hint) => { if (spawnSync(cmd, args, { cwd: root, stdio: 'inherit' }).status !== 0) { console.error(hint); process.exit(1); } };
run('ffmpeg', ['-version'], 'Instale o ffmpeg e tente de novo: https://ffmpeg.org/download.html');
run(win ? 'python' : 'python3', ['-m', 'venv', '.venv'], 'Instale o Python 3 e tente de novo: https://www.python.org');
// O faster-whisper 1.2.1 não abre áudio com o PyAV mais novo.
run(join(root, '.venv', ...(win ? ['Scripts', 'python.exe'] : ['bin', 'python'])), ['-m', 'pip', 'install', 'faster-whisper==1.2.1', 'av<16'], 'A instalação falhou.');
console.log('Pronto. O modelo de voz é baixado na primeira transcrição.');
