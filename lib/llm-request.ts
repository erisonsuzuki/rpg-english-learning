import type { CharacterProfile, ChatMessage, PromptContext } from "@/lib/types";

const MAX_BODY_BYTES = 512 * 1024;
const MAX_CONTEXT_FIELD_CHARS = 8_000;
const CONTEXT_FIELDS = [
  "level", "uiLanguage", "correctionStyle", "rpgTheme", "learningGoal", "narratorPersona",
] as const;
const CHARACTER_FIELDS = ["name", "class", "backstory", "stats", "weakness"] as const;

export class LlmRequestError extends Error {
  constructor(message: string, readonly status: 400 | 413) {
    super(message);
    this.name = "LlmRequestError";
  }
}

function invalid(): never {
  throw new LlmRequestError("Invalid request data.", 400);
}

function tooLarge(): never {
  throw new LlmRequestError("Request body is too large.", 413);
}

export async function readLlmJson(request: Request): Promise<unknown> {
  const length = request.headers.get("content-length");
  if (length !== null && Number(length) > MAX_BODY_BYTES) tooLarge();
  if (!request.body) invalid();

  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let text = "";

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_BODY_BYTES) {
        await reader.cancel().catch(() => undefined);
        tooLarge();
      }
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode()) as unknown;
  } catch (error) {
    if (error instanceof LlmRequestError) throw error;
    invalid();
  } finally {
    reader.releaseLock();
  }
}

function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) invalid();
  return value as Record<string, unknown>;
}

function optionalText(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length > MAX_CONTEXT_FIELD_CHARS) invalid();
  return value;
}

function optionalNumber(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value)) invalid();
  return value;
}

function promptContext(body: Record<string, unknown>): PromptContext {
  const context: PromptContext = {};
  for (const field of CONTEXT_FIELDS) {
    context[field] = optionalText(body[field]);
  }
  return context;
}

function parseChatCharacter(value: unknown): CharacterProfile | undefined {
  if (value == null) return undefined;

  const character = record(value);
  const filtered: CharacterProfile = {};
  for (const field of CHARACTER_FIELDS) {
    const text = character[field];
    if (text === undefined) continue;
    if (typeof text !== "string") invalid();
    // Drop an incomplete surrogate pair if the cutoff splits a character.
    filtered[field] = text.slice(0, MAX_CONTEXT_FIELD_CHARS).replace(/[\uD800-\uDBFF]$/u, "");
  }
  return filtered;
}

export function parseChatRequest(value: unknown): PromptContext & { messages: ChatMessage[] } {
  const body = record(value);
  if (!Array.isArray(body.messages)) invalid();
  const messages = body.messages.map((value): ChatMessage => {
    const { role, content } = record(value);
    if ((role !== "user" && role !== "assistant") || typeof content !== "string") invalid();
    return { role, content };
  });
  return { ...promptContext(body), character: parseChatCharacter(body.character), messages };
}

export function parseReviewRequest(value: unknown): PromptContext & {
  messageLimit?: number;
  limits?: { vocabulary?: number; sentences?: number };
} {
  const body = record(value);
  const limits = body.limits === undefined ? {} : record(body.limits);
  return {
    ...promptContext(body),
    messageLimit: optionalNumber(body.messageLimit),
    limits: {
      vocabulary: optionalNumber(limits.vocabulary),
      sentences: optionalNumber(limits.sentences),
    },
  };
}

export function parseCharacterRequest(value: unknown): {
  answers: Record<string, string>;
  languagePreference?: string;
} {
  const body = record(value);
  const entries = Object.entries(record(body.answers));
  const answers = Object.fromEntries(entries.map(([key, value]): [string, string] => {
    if (key.length > 200 || typeof value !== "string") invalid();
    return [key, value];
  }));
  return { answers, languagePreference: optionalText(body.languagePreference) };
}
