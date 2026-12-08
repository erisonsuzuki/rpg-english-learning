import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "../route";

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  groqChat: vi.fn(),
}));

vi.mock("@/utils/supabase/server", () => ({
  createSupabaseServerClient: async () => ({ auth: { getUser: mocks.getUser } }),
}));
vi.mock("@/lib/providers/groq", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/providers/groq")>(),
  getGroqModelPolicy: () => ({ model: "test-model" }),
  groqChat: mocks.groqChat,
}));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: () => ({ ok: true }),
}));

function request(body: string) {
  return new Request("https://app.example/api/chat", { method: "POST", body });
}

describe("chat request validation", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getUser.mockResolvedValue({ data: { user: { id: "test-user" } } });
  });

  it("rejects invalid JSON before calling the model", async () => {
    const response = await POST(request("{"));
    expect(response.status).toBe(400);
    expect(mocks.groqChat).not.toHaveBeenCalled();
  });

  it("rejects requests that exceed the body limit", async () => {
    const response = await POST(request(JSON.stringify({ text: "x".repeat(600_000) })));
    expect(response.status).toBe(413);
    expect(mocks.groqChat).not.toHaveBeenCalled();
  });

  it("accepts the normal chat request format", async () => {
    mocks.groqChat.mockResolvedValue({ content: "Welcome back!", model: "test-model" });
    const response = await POST(request(JSON.stringify({
      messages: [{ role: "user", content: "Hello!" }],
      character: { name: "Ada" },
    })));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ output: "Welcome back!" });
  });

  it.each([
    ["ASCII", "a".repeat(8_000), "z"],
    ["emoji across the cutoff", "a".repeat(7_999), "🐉"],
  ])("bounds a saved backstory with %s", async (_description, prefix, overflow) => {
    mocks.groqChat.mockResolvedValue({ content: "Welcome back!", model: "test-model" });
    const response = await POST(request(JSON.stringify({
      messages: [{ role: "user", content: "Hello!" }],
      character: { backstory: `${prefix}${overflow}` },
    })));

    expect(response.status).toBe(200);
    const [systemMessage] = mocks.groqChat.mock.calls[0][0];
    const backstoryLine = systemMessage.content.split("\n").find(
      (line: string) => line.startsWith("Backstory: ")
    );
    expect(backstoryLine).toBe(`Backstory: ${prefix}`);
  });

  it("returns a generic message when the provider fails", async () => {
    mocks.groqChat.mockRejectedValue(new Error("Provider diagnostic detail"));
    const response = await POST(request(JSON.stringify({
      messages: [{ role: "user", content: "Hello!" }],
    })));
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: "Unable to complete the request." });
  });

  it("logs only safe diagnostics for an upstream HTTP failure", async () => {
    const { groqChat } = await vi.importActual<typeof import("@/lib/providers/groq")>(
      "@/lib/providers/groq"
    );
    mocks.groqChat.mockImplementation(groqChat);
    vi.stubEnv("GROQ_API_KEY", "test-key");
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      new Response("Provider diagnostic detail", { status: 429 })
    );
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const response = await POST(request(JSON.stringify({
        messages: [{ role: "user", content: "Hello!" }],
      })));

      expect(response.status).toBe(502);
      expect(await response.json()).toEqual({ error: "Unable to complete the request." });
      expect(warn.mock.calls).toEqual([["LLM request failed", {
        feature: "chat",
        errorType: "GroqRequestError",
        upstreamStatus: 429,
      }]]);
    } finally {
      warn.mockRestore();
      fetch.mockRestore();
      vi.unstubAllEnvs();
    }
  });
});
