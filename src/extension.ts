import { createHash, randomBytes } from "node:crypto";
import * as vscode from "vscode";
import { ChatSession } from "./chat-session";
import { maxNicknameLength, maxTextLength, normalizeNickname, roomErrors } from "./protocol";

const viewId = "carpalTunnel.room";
const editorViewType = "carpalTunnel.editor";
const serverSetting = "carpalTunnel.serverUrl";
const settingsCommand = "carpalTunnel.serverSettings";

async function loadToken(secrets: vscode.SecretStorage, serverUrl: string): Promise<string> {
  const serverKey = createHash("sha256").update(serverUrl).digest("hex");
  const key = `carpalTunnel.identity.${serverKey}`;
  const saved = await secrets.get(key);
  if (saved && /^[A-Za-z0-9_-]{43}$/.test(saved)) {
    return saved;
  }

  const token = randomBytes(32).toString("base64url");
  await secrets.store(key, token);
  return token;
}

export function activate(context: vscode.ExtensionContext): void {
  const media = vscode.Uri.joinPath(context.extensionUri, "media");
  const tokens = new Map<string, Promise<string>>();
  const session = new ChatSession(
    () => vscode.workspace.getConfiguration().get<string>(serverSetting, ""),
    (serverUrl) => {
      const cached = tokens.get(serverUrl);
      if (cached) {
        return cached;
      }

      const pending = loadToken(context.secrets, serverUrl);
      tokens.set(serverUrl, pending);
      void pending.catch(() => tokens.delete(serverUrl));
      return pending;
    },
  );

  async function editNickname(): Promise<void> {
    if (session.state.status !== "online") {
      return;
    }

    const nickname = await vscode.window.showInputBox({
      title: "Escolher nickname",
      prompt: `Use de 3 a ${maxNicknameLength} caracteres. Comece com uma letra ou um número.`,
      value: session.state.nickname,
      validateInput: (value) => normalizeNickname(value) ? undefined : roomErrors.invalid_nickname,
    });
    if (nickname !== undefined) {
      const error = await session.rename(nickname);
      if (error) {
        void vscode.window.showWarningMessage(error);
      }
    }
  }

  function mount(webview: vscode.Webview): vscode.Disposable {
    webview.options = { enableScripts: true, localResourceRoots: [media] };
    const postState = () => void webview.postMessage({ type: "state", ...session.state });
    const changes = session.onDidChange(postState);
    const messages = webview.onDidReceiveMessage(async (value: unknown) => {
      if (value === null || typeof value !== "object") {
        return;
      }

      const event = value as Record<string, unknown>;
      if (event.type === "ready") {
        postState();
      } else if (event.type === "online" && typeof event.online === "boolean") {
        session.setOnline(event.online);
      } else if (event.type === "send" && typeof event.requestId === "number") {
        const error = await session.sendText(event.text);
        void webview.postMessage({ type: "sendResult", requestId: event.requestId, error });
      } else if (event.type === "editNickname") {
        await editNickname();
      } else if (event.type === "serverSettings") {
        await vscode.commands.executeCommand(settingsCommand);
      }
    });
    webview.html = renderRoom(webview, media);
    return vscode.Disposable.from(changes, messages);
  }

  let editor: vscode.WebviewPanel | undefined;
  function attachEditor(panel: vscode.WebviewPanel): void {
    editor = panel;
    panel.iconPath = vscode.Uri.joinPath(media, "chat.png");
    const room = mount(panel.webview);
    panel.onDidDispose(() => {
      room.dispose();
      if (editor === panel) {
        editor = undefined;
      }
    });
  }

  context.subscriptions.push(
    session,
    vscode.window.registerWebviewViewProvider(viewId, {
      resolveWebviewView(view) {
        const room = mount(view.webview);
        view.onDidDispose(() => room.dispose());
      },
    }),
    vscode.commands.registerCommand("carpalTunnel.openInEditor", () => {
      if (editor) {
        editor.reveal();
        return;
      }

      attachEditor(vscode.window.createWebviewPanel(
        editorViewType,
        "Carpal Tunnel · Sala pública",
        vscode.ViewColumn.Active,
      ));
    }),
    vscode.window.registerWebviewPanelSerializer(editorViewType, {
      async deserializeWebviewPanel(panel) {
        attachEditor(panel);
      },
    }),
    vscode.commands.registerCommand(settingsCommand, () =>
      vscode.commands.executeCommand("workbench.action.openSettings", serverSetting),
    ),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration(serverSetting)) {
        session.resetServer();
      }
    }),
  );
}

function renderRoom(webview: vscode.Webview, media: vscode.Uri): string {
  const script = webview.asWebviewUri(vscode.Uri.joinPath(media, "chat.js"));
  const stylesheet = webview.asWebviewUri(vscode.Uri.joinPath(media, "chat.css"));
  const nonce = randomBytes(16).toString("base64");

  return `<!doctype html>
<html lang="pt-BR">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta http-equiv="Content-Security-Policy"
      content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
    <link rel="stylesheet" href="${stylesheet}">
    <title>Carpal Tunnel</title>
  </head>
  <body>
    <header class="room-header">
      <label class="connection">
        <input id="online" class="switch" type="checkbox" role="switch" aria-label="Ficar on-line">
        <span id="status" role="status">Off-line</span>
      </label>
      <div class="identity" id="identity" hidden>
        <span id="nickname"></span>
        <button class="link" id="edit-nickname" type="button" aria-label="Alterar nickname">Alterar</button>
      </div>
    </header>
    <div id="connection-notice" class="notice" hidden>
      <span id="connection-error" role="alert"></span>
      <button class="link" id="server-settings" type="button">Configurar servidor</button>
    </div>
    <main class="conversation">
      <div id="messages" class="messages" role="log" aria-label="Mensagens"></div>
      <p id="empty" class="empty">Fique on-line para conversar.</p>
    </main>
    <form id="composer" class="composer">
      <div class="compose-row">
        <textarea id="draft" aria-label="Mensagem" placeholder="Escreva uma mensagem"
          maxlength="${maxTextLength}" rows="2" disabled></textarea>
        <button id="send" type="submit" disabled>Enviar</button>
      </div>
      <p id="send-error" class="notice" role="alert" hidden></p>
    </form>
    <script nonce="${nonce}" src="${script}"></script>
  </body>
</html>`;
}
