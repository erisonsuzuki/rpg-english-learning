import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "../route";

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  groqChat: vi.fn(),
}));

vi.mock("@/utils/supabase/server", () => ({
  createSupabaseServerClient: async () => ({ auth: { getUser: mocks.getUser } }),
}));
vi.mock("@/lib/providers/groq", () => ({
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

  it("returns a generic message when the provider fails", async () => {
    mocks.groqChat.mockRejectedValue(new Error("Provider diagnostic detail"));
    const response = await POST(request(JSON.stringify({
      messages: [{ role: "user", content: "Hello!" }],
    })));
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: "Unable to complete the request." });
  });
});
