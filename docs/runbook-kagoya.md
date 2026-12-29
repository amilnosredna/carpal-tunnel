# Operar o piloto na Kagoya

## Instalação atual

O piloto roda em uma instância Kagoya com Debian 13 (`trixie`), no diretório `/opt/carpal-tunnel`. O grupo de segurança permite SSH na porta 22 a partir do IP do administrador e HTTP na porta 80. O Caddy recebe HTTP e WebSocket sem TLS e encaminha as conexões para o serviço `chat` na porta interna 3000. O acesso da extensão é `ws://IP_DO_VPS/chat`.

O teste inicial confirmou a resposta de `/health` e um envio pela extensão. O SHA da versão implantada no VPS ainda precisa ser registrado. Os arquivos em [`deploy/kagoya/`](../deploy/kagoya/) formam a configuração de referência para reproduzir o piloto. Aponte os exemplos para o IP do seu VPS e mantenha a chave SSH fora do repositório.

## Preparar uma instalação nova

Use o usuário `debian` e a chave privada local para acessar o VPS.

```sh
ssh -i "$HOME/.ssh/CHAVE_SSH" debian@IP_DO_VPS
```

Instale Docker Engine e o plugin Docker Compose pelo repositório oficial do Docker para Debian. No arquivo `/etc/apt/sources.list.d/docker.sources`, configure `Suites: trixie` e use em `Architectures:` o valor retornado por `dpkg --print-architecture`. Confirme com `sudo docker version` e `sudo docker compose version`. [Instalação do Docker no Debian](https://docs.docker.com/engine/install/debian/)

Em um VPS novo, prepare o diretório do projeto e clone a branch de trabalho.

```sh
sudo install -d -o "$(id -un)" -g "$(id -gn)" /opt/carpal-tunnel
git clone --branch work https://github.com/amilnosredna/carpal-tunnel.git /opt/carpal-tunnel
cd /opt/carpal-tunnel
sudo docker compose -f deploy/kagoya/compose.yaml config --quiet
sudo docker compose -f deploy/kagoya/compose.yaml up -d --build
```

O Compose usa o nome de projeto `carpal-tunnel`. O Caddy publica a porta 80. O contêiner `chat` monta o volume `carpal-tunnel_chat-data` em `/data`, com o banco em `/data/room.sqlite`.

## Adotar no VPS em uso

Se os arquivos originais estão na raiz de `/opt/carpal-tunnel`, use o Compose atual para identificar o projeto e o volume do contêiner em execução. Compare também as configurações de porta, dados e proxy com os arquivos versionados.

```sh
cd /opt/carpal-tunnel
sudo docker compose ls
sudo docker inspect --format '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Type}} {{.Name}}{{end}}{{end}}' \
  "$(sudo docker compose ps -q chat)"
```

Na configuração de referência, o projeto é `carpal-tunnel` e o segundo comando deve informar `volume carpal-tunnel_chat-data`. Se o projeto ativo tiver outro nome, passe `-p NOME_DO_PROJETO` aos comandos do Compose para continuar usando o mesmo projeto. Se o volume tiver um nome diferente do que o novo Compose resolver para `chat-data`, declare-o como volume externo com o nome encontrado. Preserve os arquivos originais e faça backup do SQLite com o Compose atual antes da primeira troca.

No checkout em `work`, traga os arquivos versionados com `git pull --ff-only origin work`. Use `sudo docker compose -f deploy/kagoya/compose.yaml up -d --build` para adotar a configuração. Nas operações seguintes, mantenha esse caminho de Compose e o volume identificado.

## Verificar e diagnosticar

Execute na raiz do checkout.

```sh
sudo docker compose -f deploy/kagoya/compose.yaml ps
curl -fsS http://127.0.0.1/health
sudo docker compose -f deploy/kagoya/compose.yaml logs --tail=50 chat caddy
```

O `curl` deve retornar `{"status":"ok"}`. Para validar o acesso externo, consulte `http://IP_DO_VPS/health` fora do VPS. Em duas instalações de teste do VS Code, defina `carpalTunnel.serverUrl` como `ws://IP_DO_VPS/chat`, coloque as duas on-line e confirme que uma mensagem de teste enviada por uma chega à outra.

O log da aplicação mostra a subida do servidor e eventuais falhas na limpeza de contas. Confirme a entrega pelo chat. Os avisos do Caddy sobre HTTPS automático, HTTP/2 e HTTP/3 são esperados na configuração do piloto que escuta apenas HTTP.

## Atualizar e recuperar

Antes de atualizar, registre o último commit validado e mantenha uma cópia do SQLite. A cópia abaixo pausa `chat` para obter um banco consistente. Se a pilha ainda usa o Compose da raiz, execute os mesmos comandos com o arquivo ativo.

```sh
backup_dir=$(mktemp -d "$HOME/carpal-tunnel-backup.XXXXXXXXXX")
sudo docker compose -f deploy/kagoya/compose.yaml stop chat &&
  sudo docker compose -f deploy/kagoya/compose.yaml cp chat:/data/room.sqlite "$backup_dir/room.sqlite"
sudo docker compose -f deploy/kagoya/compose.yaml start chat
```

Verifique a cópia em `$backup_dir` antes de seguir. Para atualizar um checkout em `work`, faça um avanço sem merge e recrie a pilha com o mesmo projeto e volume.

```sh
git pull --ff-only origin work &&
  sudo docker compose -f deploy/kagoya/compose.yaml up -d --build
```

Repita as verificações de HTTP e WebSocket e registre a saída de `git rev-parse HEAD` como a revisão implantada após a validação. Para reverter o código, use um checkout da revisão anterior validada e reconstrua com o Compose correspondente, mantendo o mesmo volume. Se a reversão exigir voltar os dados, faça uma nova cópia do estado atual, indique em `restore_dir` a pasta do backup escolhido e pare `chat`. A restauração substitui as reservas de nickname e os horários de atividade pelo conteúdo do backup.

```sh
restore_dir=/caminho/para/o/backup/escolhido
sudo docker compose -f deploy/kagoya/compose.yaml stop chat
sudo docker compose -f deploy/kagoya/compose.yaml run --rm --no-deps -T --user root \
  --volume "$restore_dir:/backup:ro" chat sh -ec '
    install -o node -g node -m 0600 /backup/room.sqlite /data/room.sqlite.restore
    mv /data/room.sqlite.restore /data/room.sqlite
  '
sudo docker compose -f deploy/kagoya/compose.yaml start chat
```

Valide novamente a sala após a recuperação. O backup recupera as identidades, os nicknames e os horários de atividade. O histórico de mensagens começa vazio a cada reinício.
