import { describe, expect, it } from "vitest";
import { stripThinking } from "./strip-thinking";

async function run(chunks: string[]) { let out = ""; async function* gen() { for (const c of chunks) yield c; } for await (const t of stripThinking(gen())) out += t; return out; }

describe("stripThinking", () => {
  it("passes a normal answer through unchanged", async () => {
    expect(await run(["Yes, ", "calls are ", "recorded with a notice."])).toBe("Yes, calls are recorded with a notice.");
  });
  it("keeps an answer that starts with Okay,", async () => {
    expect(await run(["Okay, ", "we do send a WhatsApp ", "message after a call."])).toBe("Okay, we do send a WhatsApp message after a call.");
  });
  it("keeps a very short answer", async () => { expect(await run(["Yes."])).toBe("Yes."); });
  it("drops reasoning that ends with </think>", async () => {
    expect(await run(["Okay, the user ", "asks about templates. I should answer.", "</thi", "nk>", "Yes, we have templates."])).toBe("Yes, we have templates.");
  });
  it("drops a <think> block", async () => {
    expect(await run(["<think>", "hmm the answer", "</think>\n\n", "Sure."])).toBe("Sure.");
  });
  it("sends nothing when the reasoning never ends", async () => {
    expect(await run(["Okay, the user asks about templates and I keep going"])).toBe("");
  });
});
