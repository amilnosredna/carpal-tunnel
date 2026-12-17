import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { WebSocket, WebSocketServer } from "ws";
import {
  ChatMessage,
  ServerEvent,
  historyLimit,
  normalizeNickname,
  normalizeText,
  parseObject,
} from "./protocol";

interface Member {
  identity: string;
  nickname: string;
  lastMessageAt: number;
}

type StoredMessage = Omit<ChatMessage, "own"> & { identity?: string };

const hourMs = 60 * 60 * 1_000;
const inactivityLimit = 24 * hourMs;
const cleanupInterval = 12 * hourMs;
const tokyoUtcOffset = 9 * hourMs;

function messageFor({ identity, ...message }: StoredMessage, recipient: Member): ChatMessage {
  return { ...message, own: identity === recipient.identity };
}

function send(socket: WebSocket, event: ServerEvent): void {
  if (socket.readyState !== WebSocket.OPEN) {
    return;
  }

  if (socket.bufferedAmount > 1024 * 1024) {
    socket.terminate();
    return;
  }

  socket.send(JSON.stringify(event));
}

export function createChatServer(databasePath: string) {
  const database = new DatabaseSync(databasePath);
  database.exec("PRAGMA busy_timeout = 5000; BEGIN IMMEDIATE;");
  try {
    database.exec(`
      CREATE TABLE IF NOT EXISTS participants (
        identity TEXT PRIMARY KEY,
        nickname TEXT NOT NULL,
        nickname_key TEXT NOT NULL UNIQUE,
        last_activity_at INTEGER NOT NULL
      );
    `);
    const columns = database.prepare("PRAGMA table_info(participants)").all();
    if (!columns.some((column) => column.name === "last_activity_at")) {
      const migratedAt = Date.now();
      database.exec(`
        ALTER TABLE participants ADD COLUMN last_activity_at INTEGER NOT NULL DEFAULT ${migratedAt};
      `);
    }
    database.exec("COMMIT;");
  } catch (error) {
    database.exec("ROLLBACK;");
    database.close();
    throw error;
  }

  const refreshNickname = database.prepare(
    "UPDATE participants SET last_activity_at = ? WHERE identity = ? RETURNING nickname",
  );
  const addNickname = database.prepare(
    "INSERT OR IGNORE INTO participants (identity, nickname, nickname_key, last_activity_at) VALUES (?, ?, ?, ?)",
  );
  const changeNickname = database.prepare(
    "UPDATE OR IGNORE participants SET nickname = ?, nickname_key = ?, last_activity_at = ? WHERE identity = ?",
  );
  const recordActivity = database.prepare(
    "UPDATE participants SET last_activity_at = ? WHERE identity = ?",
  );
  const forgetParticipants = database.prepare(
    "DELETE FROM participants WHERE last_activity_at < ? RETURNING identity",
  );

  function assignNickname(identity: string): string {
    const joinedAt = Date.now();
    for (;;) {
      const existing = refreshNickname.get(joinedAt, identity);
      if (typeof existing?.nickname === "string") {
        return existing.nickname;
      }

      const nickname = `dev-${randomBytes(4).toString("hex")}`;
      if (addNickname.run(identity, nickname, nickname, joinedAt).changes === 1) {
        return nickname;
      }
    }
  }

  const server = createServer((request, response) => {
    if (request.method === "GET" && request.url === "/health") {
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end('{"status":"ok"}');
      return;
    }

    response.writeHead(404);
    response.end();
  });
  const room = new WebSocketServer({
    noServer: true,
    maxPayload: 8 * 1024,
    perMessageDeflate: false,
  });
  const members = new Map<WebSocket, Member>();
  const liveSockets = new WeakSet<WebSocket>();
  const history: StoredMessage[] = [];

  function forgetInactiveParticipants(): void {
    const forgotten = new Set(
      forgetParticipants.all(Date.now() - inactivityLimit).map((participant) => participant.identity),
    );
    if (!forgotten.size) {
      return;
    }

    for (const [socket, member] of members) {
      if (forgotten.has(member.identity)) {
        members.delete(socket);
        socket.close(1000, "Participant expired");
      }
    }
    for (const message of history) {
      if (message.identity !== undefined && forgotten.has(message.identity)) {
        delete message.identity;
      }
    }
  }

  server.on("upgrade", (request, socket, head) => {
    if (request.url !== "/chat") {
      socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
      return;
    }

    room.handleUpgrade(request, socket, head, (client) => {
      room.emit("connection", client, request);
    });
  });

  room.on("connection", (socket) => {
    liveSockets.add(socket);
    const joinDeadline = setTimeout(() => socket.close(1008, "Join required"), 10_000);
    socket.on("pong", () => liveSockets.add(socket));
    socket.on("error", () => socket.terminate());
    socket.on("close", () => {
      clearTimeout(joinDeadline);
      members.delete(socket);
    });

    socket.on("message", (data, binary) => {
      const event = binary ? undefined : parseObject(data.toString());
      if (!event) {
        socket.close(1008, "Invalid operation");
        return;
      }

      const member = members.get(socket);
      if (!member) {
        if (event.type !== "join" || typeof event.token !== "string" ||
          !/^[A-Za-z0-9_-]{43}$/.test(event.token)) {
          socket.close(1008, "Invalid join");
          return;
        }

        const identity = createHash("sha256").update(event.token).digest("hex");
        const nickname = assignNickname(identity);
        const newMember = { identity, nickname, lastMessageAt: 0 };
        members.set(socket, newMember);
        clearTimeout(joinDeadline);
        send(socket, {
          type: "joined",
          nickname,
          messages: history.map((message) => messageFor(message, newMember)),
        });
        return;
      }

      const { requestId } = event;
      if (typeof requestId !== "string" || requestId.length === 0 || requestId.length > 64) {
        socket.close(1008, "Invalid request");
        return;
      }

      if (event.type === "rename") {
        const nickname = normalizeNickname(event.nickname);
        if (!nickname) {
          send(socket, { type: "error", requestId, code: "invalid_nickname" });
          return;
        }

        if (changeNickname.run(nickname, nickname.toLowerCase(), Date.now(), member.identity).changes === 0) {
          send(socket, { type: "error", requestId, code: "nickname_taken" });
          return;
        }

        for (const [recipient, connected] of members) {
          if (connected.identity === member.identity) {
            connected.nickname = nickname;
            send(recipient, {
              type: "nickname",
              nickname,
              requestId: recipient === socket ? requestId : undefined,
            });
          }
        }
        return;
      }

      if (event.type !== "send") {
        socket.close(1008, "Unknown operation");
        return;
      }

      const text = normalizeText(event.text);
      if (!text) {
        send(socket, { type: "error", requestId, code: "invalid_message" });
        return;
      }

      const sentAt = Date.now();
      if (sentAt - member.lastMessageAt < 300) {
        send(socket, { type: "error", requestId, code: "rate_limited" });
        return;
      }

      recordActivity.run(sentAt, member.identity);
      member.lastMessageAt = sentAt;
      const message = {
        id: randomUUID(),
        nickname: member.nickname,
        identity: member.identity,
        text,
        sentAt,
      };
      history.push(message);
      if (history.length > historyLimit) {
        history.shift();
      }

      for (const [recipient, connected] of members) {
        send(recipient, {
          type: "message",
          message: messageFor(message, connected),
          requestId: recipient === socket ? requestId : undefined,
        });
      }
    });
  });

  const heartbeat = setInterval(() => {
    for (const socket of room.clients) {
      if (liveSockets.delete(socket) && socket.readyState === WebSocket.OPEN) {
        socket.ping();
      } else {
        socket.terminate();
      }
    }
  }, 25_000);

  let cleanupTimer: NodeJS.Timeout;
  function scheduleCleanup(): void {
    const timeSinceCleanup = (Date.now() + tokyoUtcOffset) % cleanupInterval;
    cleanupTimer = setTimeout(() => {
      try {
        forgetInactiveParticipants();
      } catch (error) {
        console.error("Falha ao limpar participantes inativos.", error);
      }
      scheduleCleanup();
    }, cleanupInterval - timeSinceCleanup);
  }
  scheduleCleanup();

  server.once("close", () => {
    clearInterval(heartbeat);
    clearTimeout(cleanupTimer);
    room.close();
    database.close();
  });

  return {
    server,
    close: () => new Promise<void>((resolve, reject) => {
      for (const socket of room.clients) {
        socket.terminate();
      }
      server.close((error) => error ? reject(error) : resolve());
    }),
  };
}

if (require.main === module) {
  const host = process.env.CARPAL_TUNNEL_HOST ?? "0.0.0.0";
  const port = Number(process.env.CARPAL_TUNNEL_PORT ?? 3000);
  const directory = process.env.CARPAL_TUNNEL_DATA_DIR ?? ".carpal-tunnel";
  mkdirSync(directory, { recursive: true, mode: 0o700 });

  const chat = createChatServer(join(directory, "room.sqlite"));
  chat.server.listen(port, host, () => {
    console.log(`Carpal Tunnel ouvindo em ${host}:${port}`);
  });
  process.once("SIGINT", () => void chat.close());
  process.once("SIGTERM", () => void chat.close());
}
