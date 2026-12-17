const assert = require("node:assert/strict");
const { createHash, randomBytes, randomUUID } = require("node:crypto");
const { once } = require("node:events");
const { mkdtemp, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { test } = require("node:test");
const { WebSocket } = require("ws");
const { createChatServer } = require("../dist/server");

async function listen(databasePath) {
  const chat = createChatServer(databasePath);
  chat.server.listen(0, "127.0.0.1");
  await once(chat.server, "listening");
  return { ...chat, url: `ws://127.0.0.1:${chat.server.address().port}/chat` };
}

async function nextEvent(socket) {
  const [data] = await once(socket, "message");
  return JSON.parse(data.toString());
}

async function enter(url, token = randomBytes(32).toString("base64url")) {
  const socket = new WebSocket(url);
  await once(socket, "open");
  const response = nextEvent(socket);
  socket.send(JSON.stringify({ type: "join", token }));
  const joined = await response;
  assert.equal(joined.type, "joined");
  return { socket, token, joined };
}

async function request(socket, action) {
  const requestId = randomUUID();
  const response = nextEvent(socket);
  socket.send(JSON.stringify({ ...action, requestId }));
  const result = await response;
  assert.equal(result.requestId, requestId);
  return result;
}

async function leave(socket) {
  const closed = once(socket, "close");
  socket.close();
  await closed;
}

test("two anonymous members exchange plain text and return to the same room", { timeout: 5000 }, async (t) => {
  const room = await listen(":memory:");
  t.after(room.close);
  const alice = await enter(room.url);
  const bob = await enter(room.url);
  assert.match(alice.joined.nickname, /^dev-[0-9a-f]{8}$/);
  assert.notEqual(alice.joined.nickname, bob.joined.nickname);

  const text = "Olá!\n<b>texto puro</b>";
  const received = nextEvent(bob.socket);
  const sent = await request(alice.socket, { type: "send", text });
  const remote = await received;
  assert.equal(sent.type, "message");
  assert.equal(sent.message.own, true);
  assert.deepEqual(remote, {
    type: "message",
    message: { ...sent.message, own: false },
  });
  assert.equal(remote.message.text, text);
  assert.equal(remote.message.nickname, alice.joined.nickname);
  assert.equal("identity" in remote.message, false);

  await leave(bob.socket);
  const invalid = await request(alice.socket, { type: "send", text: " " });
  assert.equal(invalid.code, "invalid_message");
  const returned = await enter(room.url, bob.token);
  assert.equal(returned.joined.nickname, bob.joined.nickname);
  assert.deepEqual(returned.joined.messages, [remote.message]);
});

test("nickname reservation is case-insensitive and survives disconnects and restart", { timeout: 5000 }, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "carpal-tunnel-"));
  const databasePath = join(directory, "room.sqlite");
  let room = await listen(databasePath);
  t.after(async () => {
    try {
      if (room.server.listening) {
        await room.close();
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  const first = await enter(room.url);
  const second = await enter(room.url);
  const outcomes = await Promise.all([
    request(first.socket, { type: "rename", nickname: "Lúcia" }),
    request(second.socket, { type: "rename", nickname: "lúcia" }),
  ]);
  const winner = outcomes.findIndex((outcome) => outcome.type === "nickname");
  assert.notEqual(winner, -1);
  assert.equal(outcomes[1 - winner].code, "nickname_taken");
  const owner = [first, second][winner];
  const other = [first, second][1 - winner];
  const expectedNickname = outcomes[winner].nickname;
  await leave(owner.socket);
  await room.close();

  room = await listen(databasePath);
  const rejoinedOther = await enter(room.url, other.token);
  const conflict = await request(rejoinedOther.socket, { type: "rename", nickname: "LÚCIA" });
  assert.equal(conflict.code, "nickname_taken");
  const rejoinedOwner = await enter(room.url, owner.token);
  assert.equal(rejoinedOwner.joined.nickname, expectedNickname);
});

test("midnight and noon in Tokyo release accounts with over 24 hours of inactivity", { timeout: 5000 }, async (t) => {
  const hourMs = 60 * 60 * 1000;
  t.mock.timers.enable({
    apis: ["Date", "setTimeout"],
    now: new Date("2026-12-14T23:00:00+09:00"),
  });
  const room = await listen(":memory:");
  t.after(room.close);

  const midnightGuest = await enter(room.url);
  await request(midnightGuest.socket, { type: "rename", nickname: "MidnightGuest" });
  await request(midnightGuest.socket, { type: "send", text: "Mensagem antes da limpeza" });
  await leave(midnightGuest.socket);

  t.mock.timers.tick(hourMs);
  const noonGuest = await enter(room.url);
  await request(noonGuest.socket, { type: "rename", nickname: "NoonGuest" });

  t.mock.timers.tick(12 * hourMs);
  t.mock.timers.tick(12 * hourMs - 1);
  const observer = await enter(room.url);
  const claimNickname = (nickname) => request(observer.socket, { type: "rename", nickname });
  assert.equal((await claimNickname("MidnightGuest")).code, "nickname_taken");

  t.mock.timers.tick(1);
  assert.equal((await claimNickname("MidnightGuest")).type, "nickname");
  assert.equal((await claimNickname("NoonGuest")).code, "nickname_taken");
  const returned = await enter(room.url, midnightGuest.token);
  assert.match(returned.joined.nickname, /^dev-[0-9a-f]{8}$/);
  assert.equal(returned.joined.messages[0].own, false);

  t.mock.timers.tick(12 * hourMs - 1);
  assert.equal((await claimNickname("NoonGuest")).code, "nickname_taken");
  const expired = once(noonGuest.socket, "close");
  t.mock.timers.tick(1);
  await expired;
  assert.equal((await claimNickname("NoonGuest")).type, "nickname");
});

test("migration preserves legacy nicknames and successful activity renews the timestamp", { timeout: 5000 }, async (t) => {
  t.mock.timers.enable({
    apis: ["Date", "setTimeout"],
    now: new Date("2026-12-15T10:00:00+09:00"),
  });
  const directory = await mkdtemp(join(tmpdir(), "carpal-tunnel-"));
  const databasePath = join(directory, "room.sqlite");
  const database = new DatabaseSync(databasePath);
  let room;
  t.after(async () => {
    try {
      await room?.close();
    } finally {
      database.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  database.exec(`
    CREATE TABLE participants (
      identity TEXT PRIMARY KEY,
      nickname TEXT NOT NULL,
      nickname_key TEXT NOT NULL UNIQUE
    );
  `);
  const token = randomBytes(32).toString("base64url");
  const identity = createHash("sha256").update(token).digest("hex");
  database.prepare("INSERT INTO participants VALUES (?, ?, ?)").run(identity, "Antigo", "antigo");

  room = await listen(databasePath);
  const activity = database.prepare("SELECT last_activity_at FROM participants WHERE identity = ?");
  assert.equal(activity.get(identity).last_activity_at, Date.now());

  t.mock.timers.tick(1000);
  const member = await enter(room.url, token);
  assert.equal(member.joined.nickname, "Antigo");
  assert.equal(activity.get(identity).last_activity_at, Date.now());

  t.mock.timers.tick(1000);
  assert.equal((await request(member.socket, { type: "send", text: "Olá" })).type, "message");
  assert.equal(activity.get(identity).last_activity_at, Date.now());

  t.mock.timers.tick(1000);
  assert.equal((await request(member.socket, { type: "rename", nickname: "Novo" })).type, "nickname");
  const lastActivity = activity.get(identity).last_activity_at;
  assert.equal(lastActivity, Date.now());

  t.mock.timers.tick(1000);
  assert.equal((await request(member.socket, { type: "send", text: " " })).code, "invalid_message");
  assert.equal(activity.get(identity).last_activity_at, lastActivity);
});
