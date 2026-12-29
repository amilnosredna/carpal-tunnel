# Instruções para agentes

O piloto é desenvolvido no branch `work`. Use `lima-codex` como nome de autor e committer nos commits feitos por agentes.

## Onde trabalhar

- `src/extension.ts` registra as visualizações do VS Code e guarda a identidade da instalação. `media/` contém a interface da sala.
- `src/chat-session.ts` mantém o estado da sessão e a conexão WebSocket. `src/protocol.ts` define os eventos e as validações compartilhadas com o servidor.
- `src/server.ts` atende a sala, mantém o histórico em memória e gerencia as reservas de nickname no SQLite. `test/server.test.cjs` cobre o protocolo e a persistência.
- O [README](README.md) cobre uso, desenvolvimento local e empacotamento. Consulte a [arquitetura](docs/architecture.md) para entender os contratos do piloto e o [guia da Kagoya](docs/runbook-kagoya.md) para trabalhar em `deploy/kagoya/`.

## Desenvolvimento e validação

- Use Node.js 22.13 ou mais recente e VS Code 1.96 ou mais recente. Instale as dependências com `npm ci` e execute `npm test`, que também compila o TypeScript.
- Para validar a interface, inicie o servidor local com `npm run start:server` após compilar. Abra a configuração de depuração **Carpal Tunnel** no VS Code. Confira o controle on-line/off-line, o envio e a movimentação da sala entre as regiões do VS Code quando estiverem no escopo da mudança.
- Ao alterar o protocolo, valide cliente e servidor. Ao alterar o deploy, valide `/health` e a troca de mensagens por `/chat` através do Caddy. Atualize a documentação que descreve o comportamento alterado.
- Use `npm run package:vsix` quando a mudança exigir validar o pacote de instalação.

## Contratos do piloto

- A sala é pública, anônima e de texto. Cada janela começa off-line. A sala abre na barra lateral principal, pode ser movida para outras regiões e pode ser aberta no editor.
- O nickname é aleatório na primeira entrada e pode ser trocado. A reserva é única sem distinguir maiúsculas de minúsculas. Preserve a persistência no SQLite e a limpeza de contas com mais de 24 horas de inatividade às 00h e às 12h de Tóquio.
- O histórico de mensagens fica em memória. Mantenha tokens, chaves de acesso, bancos e backups fora do Git. Use valores de exemplo nos arquivos públicos do deploy.
