import { randomUUID } from "node:crypto";
import { EventEmitter } from "vscode";
import { WebSocket } from "ws";
import {
  ChatMessage,
  ClientAction,
  ClientEvent,
  historyLimit,
  isChatMessage,
  normalizeNickname,
  normalizeText,
  parseObject,
  roomErrors,
} from "./protocol";

type Status = "offline" | "connecting" | "online" | "reconnecting";
type ActionResult = string | undefined;

export class ChatSession {
  private readonly changes = new EventEmitter<void>();
  readonly onDidChange = this.changes.event;

  private status: Status = "offline";
  private messages: ChatMessage[] = [];
  private nickname?: string;
  private notice?: string;
  private socket?: WebSocket;
  private reconnectTimer?: NodeJS.Timeout;
  private retries = 0;
  private attempt = 0;
  private readonly pending = new Map<string, {
    timer: NodeJS.Timeout;
    resolve: (result: ActionResult) => void;
  }>();

  constructor(
    private readonly serverUrl: () => string,
    private readonly tokenFor: (serverUrl: string) => Promise<string>,
  ) {}

  get state() {
    return {
      status: this.status,
      nickname: this.nickname,
      messages: this.messages,
      notice: this.notice,
    };
  }

  setOnline(online: boolean): void {
    if (online === (this.status !== "offline")) {
      return;
    }

    this.notice = undefined;
    if (!online) {
      this.disconnect();
      this.changes.fire();
      return;
    }

    this.retries = 0;
    this.status = "connecting";
    this.changes.fire();
    void this.connect();
  }

  resetServer(): void {
    const wasOnline = this.status !== "offline";
    this.disconnect();
    this.messages = [];
    this.nickname = undefined;
    this.notice = undefined;
    if (wasOnline) {
      this.setOnline(true);
    } else {
      this.changes.fire();
    }
  }

  sendText(value: unknown): Promise<ActionResult> {
    const text = normalizeText(value);
    return text ? this.request({ type: "send", text }) : Promise.resolve(roomErrors.invalid_message);
  }

  rename(value: unknown): Promise<ActionResult> {
    const nickname = normalizeNickname(value);
    return nickname
      ? this.request({ type: "rename", nickname })
      : Promise.resolve(roomErrors.invalid_nickname);
  }

  dispose(): void {
    this.disconnect();
    this.changes.dispose();
  }

  private async connect(): Promise<void> {
    const attempt = ++this.attempt;
    let endpoint: URL;
    try {
      endpoint = new URL(this.serverUrl());
      if (!["ws:", "wss:"].includes(endpoint.protocol) ||
        endpoint.username || endpoint.password || endpoint.hash) {
        throw new Error("Invalid WebSocket URL");
      }
    } catch {
      this.failToConnect("Configure o endereço WebSocket do servidor do Carpal Tunnel.");
      return;
    }

    let token: string;
    try {
      token = await this.tokenFor(endpoint.href);
    } catch {
      if (attempt === this.attempt) {
        this.failToConnect("O VS Code não conseguiu acessar a identidade desta instalação.");
      }
      return;
    }

    if (attempt !== this.attempt) {
      return;
    }

    const socket = new WebSocket(endpoint, {
      handshakeTimeout: 8_000,
      maxPayload: 512 * 1024,
      perMessageDeflate: false,
    });
    this.socket = socket;
    let joinTimer: NodeJS.Timeout | undefined;

    socket.once("open", () => {
      if (this.socket === socket) {
        const event: ClientEvent = { type: "join", token };
        socket.send(JSON.stringify(event));
        joinTimer = setTimeout(() => socket.terminate(), 8_000);
      }
    });
    socket.on("message", (data, binary) => {
      if (this.socket !== socket || binary) {
        return;
      }

      const event = parseObject(data.toString());
      if (!event) {
        return;
      }

      if (event.type === "joined") {
        const nickname = normalizeNickname(event.nickname);
        if (!nickname || !Array.isArray(event.messages)) {
          socket.terminate();
          return;
        }

        clearTimeout(joinTimer);
        this.status = "online";
        this.retries = 0;
        this.nickname = nickname;
        this.messages = event.messages.slice(-historyLimit).filter(isChatMessage);
        this.changes.fire();
      } else if (this.status === "online") {
        this.receive(event);
      }
    });
    socket.on("error", () => {
      socket.terminate();
    });
    socket.once("close", () => {
      clearTimeout(joinTimer);
      if (this.socket !== socket) {
        return;
      }

      this.socket = undefined;
      this.finishPending("A conexão com a sala foi interrompida.");
      this.status = "reconnecting";
      this.changes.fire();
      const delay = Math.min(1000 * 2 ** this.retries, 10_000);
      this.retries = Math.min(this.retries + 1, 4);
      this.reconnectTimer = setTimeout(() => void this.connect(), delay);
    });
  }

  private receive(event: Record<string, unknown>): void {
    const { requestId } = event;
    if (event.type === "message" && isChatMessage(event.message)) {
      this.messages = [...this.messages, event.message].slice(-historyLimit);
      this.changes.fire();
      this.finishRequest(requestId);
    } else if (event.type === "nickname") {
      const nickname = normalizeNickname(event.nickname);
      if (nickname) {
        this.nickname = nickname;
        this.changes.fire();
        this.finishRequest(requestId);
      }
    } else if (event.type === "error") {
      const code = event.code;
      const message = typeof code === "string" && Object.hasOwn(roomErrors, code)
        ? roomErrors[code as keyof typeof roomErrors]
        : "O servidor recusou a ação.";
      this.finishRequest(requestId, message);
    }
  }

  private request(action: ClientAction): Promise<ActionResult> {
    const socket = this.socket;
    if (this.status !== "online" || socket?.readyState !== WebSocket.OPEN) {
      return Promise.resolve("Fique on-line para conversar.");
    }

    const requestId = randomUUID();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.finishRequest(requestId, "O servidor demorou para confirmar a ação.");
      }, 8_000);
      this.pending.set(requestId, { resolve, timer });
      const event: ClientEvent = { ...action, requestId };
      socket.send(JSON.stringify(event), (error) => {
        if (error) {
          this.finishRequest(requestId, "A conexão com a sala foi interrompida.");
        }
      });
    });
  }

  private finishRequest(requestId: unknown, result?: string): void {
    if (typeof requestId !== "string") {
      return;
    }

    const pending = this.pending.get(requestId);
    if (pending) {
      clearTimeout(pending.timer);
      this.pending.delete(requestId);
      pending.resolve(result);
    }
  }

  private finishPending(result: string): void {
    for (const requestId of this.pending.keys()) {
      this.finishRequest(requestId, result);
    }
  }

  private failToConnect(message: string): void {
    this.disconnect();
    this.notice = message;
    this.changes.fire();
  }

  private disconnect(): void {
    this.attempt++;
    clearTimeout(this.reconnectTimer);
    const socket = this.socket;
    this.socket = undefined;
    this.status = "offline";
    socket?.close();
    this.finishPending("A conexão com a sala foi encerrada.");
  }
}
