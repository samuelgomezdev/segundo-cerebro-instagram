// Duas formas de usar o Claude:
//  - cli: o Claude Code já logado no computador (usa o plano da pessoa)
//  - api: ANTHROPIC_API_KEY ou `ant auth login` (cobrança por uso)
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';

const provider = () => process.env.IA_PROVEDOR || (process.env.ANTHROPIC_API_KEY ? 'api' : 'cli');
const model = () => process.env.IA_MODELO || 'claude-opus-5-6';

export class AiUnavailable extends Error {}

// web: true libera só a pesquisa na web.
export async function ask(request) {
  return provider() === 'api' ? askApi(request) : askCli(request);
}

function askCli({ system, prompt, schema, web }) {
  // Sem ferramentas (no máximo a pesquisa na web), sem MCP e sem configurações locais: as legendas são texto de
  // terceiros e não podem levar o modelo a executar nada.
  const args = ['-p', '--model', model(), '--effort', 'low', '--output-format', 'json',
    '--safe-mode', '--strict-mcp-config', '--no-session-persistence', '--tools', web ? 'WebSearch' : '', ...(web ? ['--allowedTools', 'WebSearch'] : []),
    '--system-prompt', system, '--json-schema', JSON.stringify(schema)];
  return new Promise((resolve, reject) => {
    const child = spawn(process.env.CLAUDE_BIN || 'claude', args, { cwd: tmpdir(), windowsHide: true });
    let out = '', err = '';
    const timer = setTimeout(() => child.kill(), 8 * 60_000);
    child.stdout.setEncoding('utf8').on('data', (d) => { out += d; });
    child.stderr.setEncoding('utf8').on('data', (d) => { err += d; });
    child.stdin.on('error', () => {});
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e.code === 'ENOENT'
        ? new AiUnavailable('Claude Code não encontrado. Instale-o e faça login, ou defina ANTHROPIC_API_KEY.') : e);
    });
    child.on('close', () => {
      clearTimeout(timer);
      let res;
      try { res = JSON.parse(out); } catch { return reject(new Error(`O Claude não respondeu: ${(err || out).slice(0, 300)}`)); }
      if (res.is_error) {
        const msg = String(res.result ?? res.subtype).slice(0, 300);
        return reject(/limit|log ?in|auth|credit/i.test(msg) ? new AiUnavailable(msg) : new Error(msg));
      }
      if (!res.structured_output) return reject(new Error('Resposta fora do formato esperado.'));
      resolve(res.structured_output);
    });
    child.stdin.end(prompt);
  });
}

async function askApi({ system, prompt, schema, web }) {
  const { default: Anthropic } = await import('@anthropic-ai/sdk');
  const client = new Anthropic(), messages = [{ role: 'user', content: prompt }];
  try {
    const send = () => client.beta.messages.stream({
      model: model(),
      max_tokens: 64000,
      system,
      messages,
      ...(web && { tools: [{ type: 'web_search_20260318', name: 'web_search', max_uses: 12 }] }),
      output_config: { effort: 'low', format: { type: 'json_schema', schema } },
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
    }).finalMessage();
    let res = await send();
    // Pesquisas longas podem pausar: devolve o que veio e continua.
    for (let i = 0; res.stop_reason === 'pause_turn' && i < 5; i++) { messages.push({ role: 'assistant', content: res.content }); res = await send(); }
    if (res.stop_reason !== 'end_turn') throw new Error(`Resposta incompleta: ${res.stop_reason}`);
    return JSON.parse(res.content.filter((b) => b.type === 'text').map((b) => b.text).join(''));
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.RateLimitError
      || e instanceof Anthropic.PermissionDeniedError) throw new AiUnavailable(e.message);
    throw e;
  }
}
