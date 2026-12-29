# Arquitetura do Carpal Tunnel

O piloto da série `0.1` oferece uma sala pública de texto dentro do VS Code para testes entre pessoas conhecidas. Cada janela inicia off-line. Ao escolher **Ficar on-line**, a instalação entra na sala com uma identidade anônima. Ela recebe um nickname aleatório na primeira entrada ou depois que sua reserva anterior expira.

## Extensão e servidor

- [`src/extension.ts`](../src/extension.ts) registra a sala na barra lateral principal e a opção de abri-la como aba do editor. A visualização da barra lateral pode ser movida para a barra lateral secundária ou para o painel. As visualizações montadas na mesma janela compartilham a sessão. [`media/`](../media/) contém o JavaScript e o CSS da interface.
- [`src/chat-session.ts`](../src/chat-session.ts) administra conexão, reconexão e estado da sala. O endereço vem de `carpalTunnel.serverUrl`, cujo padrão é `ws://127.0.0.1:3000/chat`. A instalação guarda um token aleatório por endereço WebSocket no `SecretStorage` do VS Code.
- [`src/server.ts`](../src/server.ts) roda em Node.js com `ws` e `node:sqlite`. O servidor atende a uma sala, confirma envios e distribui mensagens aos clientes conectados. [`src/protocol.ts`](../src/protocol.ts) define os eventos JSON, os formatos e os limites compartilhados.

| Entrada | Comportamento |
| --- | --- |
| `GET /health` | Retorna HTTP 200 com `{"status":"ok"}`. |
| WebSocket em `/chat` | O cliente envia `join` com seu token. O servidor responde `joined` com nickname e histórico. A sessão fica on-line após receber essa resposta. |
| `send` no WebSocket | Depois de aceitar o texto, o servidor emite `message` para todos os clientes, inclusive o remetente. O `requestId` permite que o remetente confirme a ação. A interface exibe a mensagem quando recebe o evento do servidor. |
| `rename` no WebSocket | Reserva o nickname escolhido se estiver disponível. A comparação de nicknames ignora maiúsculas e minúsculas. |

## Dados e expiração

- **SQLite.** O arquivo `room.sqlite` guarda o hash do token, a reserva de nickname e o horário da última atividade. A localização padrão é `.carpal-tunnel/room.sqlite`. `CARPAL_TUNNEL_DATA_DIR` muda o diretório.
- **Atividade.** Entrar na sala, enviar um texto aceito e trocar o nickname com sucesso atualizam o horário. Na migração de um banco antigo, a contagem das reservas existentes começa no momento da migração.
- **Limpeza.** O próprio processo do servidor agenda a rotina para 00h e 12h no horário de Tóquio (`Asia/Tokyo`). A rotina remove as reservas com mais de 24 horas de inatividade, libera os nicknames e encerra as conexões dessas identidades. Pelo intervalo entre execuções, uma reserva pode durar quase 36 horas desde a última atividade. Na próxima entrada após a limpeza, a identidade recebe um nickname aleatório.
- **Mensagens.** As 60 mais recentes ficam em memória e são reenviadas quando um cliente entra. Reiniciar o servidor zera o histórico. Após a limpeza de uma identidade, suas mensagens ainda podem aparecer com o nickname da época do envio até saírem do histórico.

O [guia da Kagoya](runbook-kagoya.md) descreve a exposição HTTP do piloto e o volume do SQLite. A suíte em [`test/server.test.cjs`](../test/server.test.cjs) verifica entrega de mensagens, reservas, reinício, expiração e migração.
