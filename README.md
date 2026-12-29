# Carpal Tunnel

Uma sala pública de mensagens de texto no VS Code. Abra o Carpal Tunnel na barra lateral principal e ative o controle **Ficar on-line** para entrar. A extensão atribui um nickname aleatório na primeira conexão. Use **Alterar** para escolher outro.

A extensão usa uma identidade aleatória guardada no VS Code e começa off-line a cada nova janela. O servidor mantém as 60 mensagens mais recentes em memória enquanto estiver em execução.

O servidor atualiza a última atividade ao entrar na sala, enviar uma mensagem ou alterar o nickname. Às **00:00** e às **12:00**, no horário de Tóquio, ele esquece as identidades com mais de **24 horas** de inatividade e libera seus nicknames. Quem voltar depois da limpeza recebe um nickname aleatório. Em bancos de versões anteriores, a contagem para as reservas existentes começa na migração.

## Posicionar a sala

- Arraste a aba **Sala pública** ou use **View: Move View** na paleta de comandos para movê-la entre a barra lateral principal, a barra lateral secundária e o painel.
- Use **Carpal Tunnel: Abrir sala no editor** para colocá-la em uma aba do editor. As duas visualizações compartilham a conexão e as mensagens na mesma janela do VS Code.

## Rodar localmente

Use Node.js 22.13 ou mais recente para o servidor e VS Code 1.96 ou mais recente para a extensão.

```sh
npm ci
npm run build
npm run start:server
```

O servidor local atende em `ws://127.0.0.1:3000/chat`. Execute **Carpal Tunnel** pelo menu de depuração do VS Code para abrir uma instância com a extensão em desenvolvimento.

Para gerar o pacote de instalação, execute `npm run package:vsix`. No VS Code, use **Extensions: Install from VSIX...** e selecione `carpal-tunnel-0.1.0.vsix`.

## Piloto

Execute uma instância do servidor com um endereço WebSocket compartilhado. A configuração `carpalTunnel.serverUrl` deve apontar para esse mesmo endereço em todas as instalações. Para distribuir um pacote já configurado, preencha o valor padrão dessa configuração em `package.json` antes de empacotar.

Em uma hospedagem com TLS, encaminhe as conexões WebSocket do caminho `/chat` ao servidor. O caminho `GET /health` responde com o estado do serviço. Use `CARPAL_TUNNEL_HOST` e `CARPAL_TUNNEL_PORT` para definir a interface e a porta. A pasta `.carpal-tunnel` contém o banco de nicknames. Defina `CARPAL_TUNNEL_DATA_DIR` para guardá-lo em um volume persistente.

Execute `npm test` para verificar a troca de mensagens, a reserva de nicknames e a limpeza das identidades inativas.

## Documentação do repositório

- [Instruções para agentes](https://github.com/amilnosredna/carpal-tunnel/blob/work/AGENTS.md)
- [Arquitetura](https://github.com/amilnosredna/carpal-tunnel/blob/work/docs/architecture.md)
- [Operação do piloto na Kagoya](https://github.com/amilnosredna/carpal-tunnel/blob/work/docs/runbook-kagoya.md)
