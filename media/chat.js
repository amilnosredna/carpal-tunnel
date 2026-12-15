(() => {
  const vscode = acquireVsCodeApi();
  const online = document.getElementById("online");
  const status = document.getElementById("status");
  const identity = document.getElementById("identity");
  const nickname = document.getElementById("nickname");
  const editNickname = document.getElementById("edit-nickname");
  const connectionNotice = document.getElementById("connection-notice");
  const connectionError = document.getElementById("connection-error");
  const serverSettings = document.getElementById("server-settings");
  const messages = document.getElementById("messages");
  const empty = document.getElementById("empty");
  const composer = document.getElementById("composer");
  const draft = document.getElementById("draft");
  const send = document.getElementById("send");
  const sendError = document.getElementById("send-error");
  const timeFormatter = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
  const statuses = {
    offline: "Off-line",
    connecting: "Conectando…",
    online: "On-line",
    reconnecting: "Reconectando…",
  };
  const emptyStates = {
    offline: "Fique on-line para conversar.",
    connecting: "Conectando à sala pública…",
    online: "Ainda não há mensagens.",
    reconnecting: "Aguardando o servidor…",
  };
  let connected = false;
  let pending;
  let requestId = 0;
  draft.value = vscode.getState()?.draft ?? "";

  function updateComposer() {
    draft.disabled = !connected;
    send.disabled = !connected || !draft.value.trim() || pending !== undefined;
  }

  function showSendError(message) {
    sendError.textContent = message ?? "";
    sendError.hidden = !message;
  }

  function appendMessage(message) {
    const item = document.createElement("article");
    item.className = message.own ? "message own" : "message";
    item.dataset.id = message.id;

    const metadata = document.createElement("header");
    metadata.className = "message-header";
    const author = document.createElement("strong");
    author.textContent = message.own ? `${message.nickname} (você)` : message.nickname;
    const time = document.createElement("time");
    time.dateTime = new Date(message.sentAt).toISOString();
    time.textContent = timeFormatter.format(message.sentAt);
    metadata.append(author, time);

    const text = document.createElement("p");
    text.textContent = message.text;
    item.append(metadata, text);
    messages.append(item);
  }

  function renderMessages(items) {
    const follow = messages.scrollHeight - messages.scrollTop - messages.clientHeight < 32;
    const visibleIds = new Set(items.map((message) => message.id));
    for (const item of [...messages.children]) {
      if (!visibleIds.has(item.dataset.id)) {
        item.remove();
      }
    }
    for (const message of items.slice(messages.childElementCount)) {
      appendMessage(message);
    }
    if (follow) {
      messages.scrollTop = messages.scrollHeight;
    }
  }

  online.addEventListener("change", () => {
    showSendError();
    vscode.postMessage({ type: "online", online: online.checked });
  });
  editNickname.addEventListener("click", () => vscode.postMessage({ type: "editNickname" }));
  serverSettings.addEventListener("click", () => vscode.postMessage({ type: "serverSettings" }));
  draft.addEventListener("input", () => {
    vscode.setState({ draft: draft.value });
    updateComposer();
  });
  draft.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      composer.requestSubmit();
    }
  });
  composer.addEventListener("submit", (event) => {
    event.preventDefault();
    if (send.disabled) {
      return;
    }

    pending = { requestId: ++requestId, draft: draft.value };
    showSendError();
    updateComposer();
    vscode.postMessage({ type: "send", requestId, text: pending.draft });
  });

  window.addEventListener("message", ({ data: event }) => {
    if (event.type === "state") {
      connected = event.status === "online";
      online.checked = event.status !== "offline";
      status.textContent = statuses[event.status];
      identity.hidden = !event.nickname;
      nickname.textContent = event.nickname ?? "";
      editNickname.disabled = !connected;
      connectionError.textContent = event.notice ?? "";
      connectionNotice.hidden = !event.notice;
      empty.hidden = event.messages.length > 0;
      empty.textContent = emptyStates[event.status];
      renderMessages(event.messages);
      updateComposer();
    } else if (event.type === "sendResult" && pending && event.requestId === pending.requestId) {
      if (!event.error && draft.value === pending.draft) {
        draft.value = "";
        vscode.setState({ draft: "" });
      }
      showSendError(event.error);
      pending = undefined;
      updateComposer();
    }
  });

  vscode.postMessage({ type: "ready" });
})();
