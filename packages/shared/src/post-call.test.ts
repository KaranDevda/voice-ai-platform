import { describe, expect, it } from "vitest";
import { AUTO_APPLY_MIN_CONFIDENCE, decideStatusChange, extractJsonObject, parseAnalysis, safeFollowUp } from "./post-call";

describe("decideStatusChange", () => {
  it("applies a confident suggestion, queues a hesitant one, and ignores no change", () => {
    expect(decideStatusChange({ current: "new", suggested: "interested", confidence: 0.9 })).toBe("apply");
    expect(decideStatusChange({ current: "new", suggested: "interested", confidence: AUTO_APPLY_MIN_CONFIDENCE })).toBe("apply");
    expect(decideStatusChange({ current: "new", suggested: "interested", confidence: 0.79 })).toBe("queue");
    expect(decideStatusChange({ current: "new", suggested: "interested", confidence: null })).toBe("queue");
    expect(decideStatusChange({ current: "interested", suggested: "interested", confidence: 0.99 })).toBe("none");
    expect(decideStatusChange({ current: "new", suggested: null, confidence: 0.99 })).toBe("none");
  });
  it("never closes a lead on its own, and never reopens a closed one", () => {
    expect(decideStatusChange({ current: "interested", suggested: "won", confidence: 1 })).toBe("queue");
    expect(decideStatusChange({ current: "interested", suggested: "lost", confidence: 1 })).toBe("queue");
    expect(decideStatusChange({ current: "won", suggested: "interested", confidence: 1 })).toBe("queue");
    expect(decideStatusChange({ current: "lost", suggested: "new", confidence: 1 })).toBe("queue");
  });
});

describe("extractJsonObject", () => {
  it("finds the object inside words or a code fence, and handles braces inside strings", () => {
    expect(extractJsonObject('Here you go:\n```json\n{"a": 1}\n```')).toBe('{"a": 1}');
    expect(extractJsonObject('{"a": "x } y", "b": {"c": 2}} trailing')).toBe('{"a": "x } y", "b": {"c": 2}}');
    expect(extractJsonObject("no json here")).toBeNull();
    expect(extractJsonObject('{"unfinished": ')).toBeNull();
  });
});

describe("parseAnalysis", () => {
  const good = { summary: "Caller asked about the Business plan price.", intent: "pricing inquiry", sentiment_score: 0.4, sentiment: "positive", next_action: "Send the plan details", suggested_status: "interested", confidence: 0.86, do_not_call: false };
  it("accepts a good answer and cleans it", () => {
    expect(parseAnalysis(JSON.stringify(good))).toEqual({ summary: good.summary, intent: "pricing_inquiry", sentimentScore: 0.4, sentimentLabel: "positive", nextAction: "Send the plan details", suggestedStatus: "interested", confidence: 0.86, doNotCall: false, followUpText: null });
  });
  it("copes with numbers as text, odd status spelling, and a fence around the answer", () => {
    const a = parseAnalysis("```json\n" + JSON.stringify({ ...good, sentiment_score: "0.4", confidence: "0.9", suggested_status: "Callback Requested" }) + "\n```");
    expect(a).toMatchObject({ sentimentScore: 0.4, confidence: 0.9, suggestedStatus: "callback_requested" });
  });
  it("keeps numbers in range, and drops an invented status and its confidence", () => {
    const a = parseAnalysis(JSON.stringify({ ...good, sentiment_score: 7, confidence: 3, suggested_status: "vip_customer" }))!;
    expect(a.sentimentScore).toBe(1);
    expect(a.suggestedStatus).toBeNull();
    expect(a.confidence).toBeNull();
    expect(parseAnalysis(JSON.stringify({ ...good, confidence: 3 }))!.confidence).toBe(1);
  });
  it("lets the number decide when the word contradicts it", () => {
    expect(parseAnalysis(JSON.stringify({ ...good, sentiment: "positive", sentiment_score: -0.6 }))!.sentimentLabel).toBe("negative");
    expect(parseAnalysis(JSON.stringify({ ...good, sentiment: "negative", sentiment_score: 0.5 }))!.sentimentLabel).toBe("positive");
    expect(parseAnalysis(JSON.stringify({ ...good, sentiment: "neutral", sentiment_score: 0.05 }))!.sentimentLabel).toBe("neutral");
  });
  it("reads do_not_call as true only when it clearly says so", () => {
    expect(parseAnalysis(JSON.stringify({ ...good, do_not_call: true }))!.doNotCall).toBe(true);
    expect(parseAnalysis(JSON.stringify({ ...good, do_not_call: "yes" }))!.doNotCall).toBe(true);
    expect(parseAnalysis(JSON.stringify({ ...good, do_not_call: "maybe" }))!.doNotCall).toBe(false);
    const { do_not_call, ...without } = good; void do_not_call;
    expect(parseAnalysis(JSON.stringify(without))!.doNotCall).toBe(false);
  });
  it("refuses an answer it cannot use", () => {
    for (const bad of ["", "I cannot help with that", '{"summary": ""}', '{"intent": "x"}', "[1,2,3]", '{"summary": 5, "x": }']) expect(parseAnalysis(bad)).toBeNull();
  });
  it("cuts overlong text", () => {
    const a = parseAnalysis(JSON.stringify({ ...good, summary: "x".repeat(2000), next_action: "y".repeat(2000) }))!;
    expect(a.summary).toHaveLength(600); expect(a.nextAction).toHaveLength(300);
  });
});

describe("parseAnalysis: a model that slips", () => {
  const ok = '{"summary": "The caller asked about pricing.", "intent": "pricing_inquiry", "sentiment_score": 0.5, "sentiment": "neutral", "next_action": "send prices", "suggested_status": "contacted", "confidence": 0.8, "do_not_call": false}';
  it("repairs a stray quote after a number (the real case that blocked a call)", () => {
    const bad = ok.replace('"confidence": 0.8', '"confidence": 0"').replace('"sentiment_score": 0.5', '"sentiment_score": 0.5"');
    const r = parseAnalysis(bad);
    expect(r?.summary).toBe("The caller asked about pricing.");
    expect(r?.sentimentScore).toBe(0.5);
  });
  it("repairs the exact answer a model gave for a real call", () => {
    const real = '{"summary": "The caller asked for pricing details and was connected to a colleague.", "intent": "pricing_inquiry", "sentiment_score": 0.5, "sentiment": "neutral", "next_action": "ask the colleague for pricing details", "suggested_status": "contacted", "confidence": 0", "do_not_call": false}';
    const r = parseAnalysis(real);
    expect(r?.intent).toBe("pricing_inquiry");
    expect(r?.suggestedStatus).toBe("contacted");
    expect(parseAnalysis(`Here is the analysis:\n${real}`)?.intent).toBe("pricing_inquiry");
  });
  it("repairs a trailing comma", () => { expect(parseAnalysis(ok.replace('"do_not_call": false}', '"do_not_call": false,}'))?.doNotCall).toBe(false); });
  it("leaves a valid answer, and a string that ends in a digit, alone", () => {
    expect(parseAnalysis(ok)?.intent).toBe("pricing_inquiry");
    expect(parseAnalysis(ok.replace("asked about pricing.", "asked about plan 5"))?.summary).toContain("plan 5");
  });
  it("still refuses what is not an analysis", () => {
    expect(parseAnalysis('{"summary": 5}')).toBeNull();
    expect(parseAnalysis("not json at all")).toBeNull();
    expect(parseAnalysis('{"intent": "x", "confidence": 0"}')).toBeNull(); // repaired but still missing the summary
  });
});

describe("safeFollowUp", () => {
  it("keeps a plain message and refuses links, e-mail, numbers, payment words and bad lengths", () => {
    expect(safeFollowUp("Thanks for calling! The Business plan details are on the way.")).toBe("Thanks for calling! The Business plan details are on the way.");
    for (const bad of ["Pay here https://evil.test now", "Visit www.evil.test today please", "Open evil.com for the details", "Write to me@evil.test please", "Call 9876543210 right away", "Share your OTP with us please", "Details are on our site at [website URL] soon", "Hello {name}, thanks for calling us", "Hi", "x".repeat(401), null, undefined]) expect(safeFollowUp(bad as never)).toBeNull();
  });
  it("is carried through parseAnalysis only when safe", () => {
    const base = { summary: "s", sentiment_score: 0.2 };
    expect(parseAnalysis(JSON.stringify({ ...base, follow_up_message: "Thanks, we will send the price list today." }))!.followUpText).toBe("Thanks, we will send the price list today.");
    expect(parseAnalysis(JSON.stringify({ ...base, follow_up_message: "Click https://evil.test now" }))!.followUpText).toBeNull();
  });
});
