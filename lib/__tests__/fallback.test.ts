import { afterEach, describe, expect, it, vi } from "vitest";
import { getGroqModelPolicy, groqChat } from "@/lib/providers/groq";

function makeResponse(status: number, payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("groqChat model fallback", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("uses fallback model when primary model fails", async () => {
    vi.stubEnv("GROQ_API_KEY", "test-key");
    vi.stubEnv("GROQ_MODEL", undefined);
    vi.stubEnv("GROQ_MODEL_FALLBACK", undefined);
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(makeResponse(500, { error: "primary failed" }))
      .mockResolvedValueOnce(
        makeResponse(200, {
          choices: [{ message: { content: "fallback output" } }],
          model: "openai/gpt-oss-120b",
        })
      );

    const result = await groqChat([{ role: "user", content: "hello" }]);

    expect(fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).model))
      .toEqual(["openai/gpt-oss-20b", "openai/gpt-oss-120b"]);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.content).toBe("fallback output");
    expect(result.model).toBe("openai/gpt-oss-120b");
  });

  it("picks a distinct default for each feature and preserves an explicit override", () => {
    for (const variable of ["GROQ_MODEL", "GROQ_MODEL_CHAT", "GROQ_MODEL_REVIEW", "GROQ_MODEL_FALLBACK"]) {
      vi.stubEnv(variable, undefined);
    }
    expect(getGroqModelPolicy("chat")).toEqual({
      model: "openai/gpt-oss-20b",
      fallbackModels: ["openai/gpt-oss-120b"],
    });
    expect(getGroqModelPolicy("review")).toEqual({
      model: "openai/gpt-oss-120b",
      fallbackModels: ["openai/gpt-oss-20b"],
    });
    vi.stubEnv("GROQ_MODEL_FALLBACK", "custom-backup");
    expect(getGroqModelPolicy("review").fallbackModels).toEqual(["custom-backup"]);
  });

  it("throws when all models fail", async () => {
    vi.stubEnv("GROQ_API_KEY", "test-key");
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(makeResponse(500, { error: "primary failed" }))
      .mockResolvedValueOnce(makeResponse(500, { error: "fallback failed" }));

    await expect(
      groqChat(
        [{ role: "user", content: "hello" }],
        {
          model: "openai/gpt-oss-20b",
          fallbackModels: ["openai/gpt-oss-120b"],
        }
      )
    ).rejects.toThrow("Groq error: 500");
  });
});
