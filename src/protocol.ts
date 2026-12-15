export const maxTextLength = 1_000;
export const maxNicknameLength = 24;
export const historyLimit = 60;

export interface ChatMessage {
  id: string;
  nickname: string;
  text: string;
  sentAt: number;
  own: boolean;
}

export type ClientAction =
  | { type: "rename"; nickname: string }
  | { type: "send"; text: string };

export type ClientEvent =
  | { type: "join"; token: string }
  | (ClientAction & { requestId: string });

export const roomErrors = {
  invalid_nickname: "Use 3 a 24 letras, números, hífens ou sublinhados.",
  nickname_taken: "Esse nickname já está em uso.",
  invalid_message: "Escreva uma mensagem de até 1.000 caracteres.",
  rate_limited: "Aguarde um instante para enviar outra mensagem.",
} as const;

export type ServerEvent =
  | { type: "joined"; nickname: string; messages: ChatMessage[] }
  | { type: "nickname"; nickname: string; requestId?: string }
  | { type: "message"; message: ChatMessage; requestId?: string }
  | { type: "error"; code: keyof typeof roomErrors; requestId: string };

export function normalizeNickname(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }

  const nickname = value.trim().normalize("NFKC");
  const length = [...nickname].length;
  return length >= 3 && length <= maxNicknameLength &&
    /^[\p{L}\p{N}][\p{L}\p{N}_-]*$/u.test(nickname)
    ? nickname
    : undefined;
}

export function normalizeText(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }

  const text = value.trim();
  return text && text.length <= maxTextLength ? text : undefined;
}

export function parseObject(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text);
    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
      return value as Record<string, unknown>;
    }
  } catch {
    return undefined;
  }
}

export function isChatMessage(value: unknown): value is ChatMessage {
  if (value === null || typeof value !== "object") {
    return false;
  }

  const message = value as Partial<ChatMessage>;
  return (
    typeof message.id === "string" &&
    normalizeNickname(message.nickname) !== undefined &&
    normalizeText(message.text) !== undefined &&
    typeof message.sentAt === "number" &&
    Number.isFinite(message.sentAt) &&
    Math.abs(message.sentAt) <= 8.64e15 &&
    typeof message.own === "boolean"
  );
}
