import { expect, it } from "vitest";
import { parseReviewRequest } from "@/lib/llm-request";

it("ignores unused legacy profile data in review requests", () => {
  const request = parseReviewRequest({
    character: { backstory: "a".repeat(8_001) },
    level: "Intermediate",
    messageLimit: 20,
  });

  expect(request.character).toBeUndefined();
  expect(request).toMatchObject({ level: "Intermediate", messageLimit: 20 });
});
