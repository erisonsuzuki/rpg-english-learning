import type { ChatMessage } from "@/lib/types";

export type ProviderUsage = {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
};

export type ProviderResult = {
  content: string;
  model: string;
  usage?: ProviderUsage;
};

const FAST_MODEL = "openai/gpt-oss-20b";
const LARGE_MODEL = "openai/gpt-oss-120b";

const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";

export type GroqFeature = "chat" | "character" | "review" | "summary";

type GroqChatOptions = {
  model?: string;
  fallbackModels?: string[];
};

export class GroqRequestError extends Error {
  constructor(message: string, readonly upstreamStatus?: number) {
    super(message);
    this.name = "GroqRequestError";
  }
}

function getModelForFeature(feature: GroqFeature): string {
  const sharedPrimary = process.env.GROQ_MODEL;

  if (feature === "chat") {
    return process.env.GROQ_MODEL_CHAT || sharedPrimary || FAST_MODEL;
  }
  if (feature === "character") {
    return process.env.GROQ_MODEL_CHARACTER || sharedPrimary || LARGE_MODEL;
  }
  if (feature === "review") {
    return process.env.GROQ_MODEL_REVIEW || sharedPrimary || LARGE_MODEL;
  }
  return process.env.GROQ_MODEL_SUMMARY || sharedPrimary || LARGE_MODEL;
}

function getFallbackModel(primary: string): string {
  return process.env.GROQ_MODEL_FALLBACK ||
    (primary === LARGE_MODEL ? FAST_MODEL : LARGE_MODEL);
}

export function getGroqModelPolicy(feature: GroqFeature): {
  model: string;
  fallbackModels: string[];
} {
  const model = getModelForFeature(feature);
  return {
    model,
    fallbackModels: [getFallbackModel(model)],
  };
}

async function requestGroqModel(
  apiKey: string,
  messages: ChatMessage[],
  model: string
): Promise<ProviderResult> {
  const response = await fetch(GROQ_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      messages,
      temperature: 0.7,
    }),
  });

  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new GroqRequestError(`Groq error: ${response.status}`, response.status);
  }

  const data = await response.json();
  const content = data?.choices?.[0]?.message?.content;
  const usage: ProviderUsage | undefined = data?.usage
    ? {
        promptTokens: data.usage.prompt_tokens,
        completionTokens: data.usage.completion_tokens,
        totalTokens: data.usage.total_tokens,
      }
    : undefined;

  if (!content) {
    throw new GroqRequestError("Groq returned empty content");
  }

  return {
    content: content.trim(),
    model: data?.model || model,
    usage,
  };
}

export async function groqChat(
  messages: ChatMessage[],
  options?: GroqChatOptions
): Promise<ProviderResult> {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) {
    throw new Error("Missing GROQ_API_KEY");
  }

  const model = options?.model || process.env.GROQ_MODEL || FAST_MODEL;
  const fallbackModels = options?.fallbackModels?.length
    ? options.fallbackModels
    : [getFallbackModel(model)];
  const modelCandidates = [model, ...fallbackModels.filter((item) => item !== model)];

  let lastError: unknown;
  for (const modelCandidate of modelCandidates) {
    try {
      return await requestGroqModel(apiKey, messages, modelCandidate);
    } catch (error) {
      if (!(error instanceof GroqRequestError)) {
        throw error;
      }
      lastError = error;
    }
  }

  throw lastError instanceof Error ? lastError : new Error("Groq request failed");
}
