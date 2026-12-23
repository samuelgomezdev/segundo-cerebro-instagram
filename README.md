# Segundo cérebro do Instagram

Você salva vídeos no Instagram e nunca mais os encontra. Este projeto lê os seus salvos, usa IA para resumir e agrupar cada um, e mostra tudo em um grafo clicável, no estilo do Obsidian.

**[Abrir a demonstração online](https://samuelgomezdev.github.io/segundo-cerebro-instagram/)**, com salvos fictícios.

[![Grafo com áreas, tópicos e vídeos de exemplo](docs/demo.png)](https://samuelgomezdev.github.io/segundo-cerebro-instagram/)

- **Áreas, tópicos e vídeos ligados entre si.** Clique em um ponto para ver o resumo, os vídeos relacionados e o que foi citado (lugares, ferramentas, livros, filmes).
- **Assista ali mesmo** ou abra o post no Instagram.
- **Atualização automática.** A extensão verifica os salvos a cada hora e cerca de 30 segundos depois que você salva algo pelo navegador.
- **Cofre do Obsidian.** A mesma rede é gravada como notas em `vault/`.

## Rodar a demonstração no seu computador

Precisa do [Node.js](https://nodejs.org) 22.13 ou mais novo.

```
npm install
npm run demo
```

Abra http://127.0.0.1:47801.

## Usar com a sua conta

1. **Prepare a IA**, de uma das formas:
   - Claude Code instalado e logado (`claude auth login`), usando o seu plano;
   - API da Anthropic, com `ANTHROPIC_API_KEY` definida e cobrança por uso.
2. **Abra o app** com `npm start` e deixe-o aberto.
3. **Instale a extensão.** Em `chrome://extensions`, ative o Modo do desenvolvedor, clique em *Carregar sem compactação* e escolha a pasta `extension`.
4. **Abra Perfil > Salvos** no Instagram, já logado, e role até o fim. É dali que saem os nomes das coleções.
5. Acompanhe em http://127.0.0.1:47800.

| Variável | Para que serve | Padrão |
|---|---|---|
| `IA_PROVEDOR` | `cli` (Claude Code) ou `api` | `api` se houver `ANTHROPIC_API_KEY` |
| `IA_MODELO` | Modelo do Claude | `claude-opus-5-6` |

`npm run organizar -- --refazer` recria as áreas e reclassifica tudo.

## Como funciona

```
Instagram (navegador logado) → extensão → app local (SQLite) → IA → grafo e notas
```

A extensão usa a sessão que já está aberta no navegador. Ela não pede senha e não lê o cookie de sessão; lê só o número da conta, para não misturar contas diferentes. Uma vez por semana ela relê a lista inteira e tira do grafo o que você deixou de salvar.

## Privacidade

Os dados ficam em `data/` e `vault/`, no seu computador e fora do Git. Para organizar, o app envia à IA a legenda, o autor, o local, a coleção e as falas legendadas de cada vídeo.

## Limites

- O Instagram não tem API oficial para salvos. O projeto usa os mesmos endereços internos do site, que podem mudar sem aviso, e a coleta automatizada pode contrariar os termos de uso. As leituras são espaçadas, mas o risco é de quem usa.
- A IA lê a legenda do post e, quando o Instagram fornece, a legenda falada. Ela não assiste às imagens.
- Salvos feitos no celular aparecem na verificação seguinte, com o navegador e o app abertos.

## Testes

```
npm test
npm run test:extensao
```

O segundo abre um Chrome isolado com um Instagram simulado; feche o app antes.
