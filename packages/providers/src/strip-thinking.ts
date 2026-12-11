/**
 * Some chat models (AskG1 among them) sometimes write their reasoning first ("Okay, the user asks about ...") and end it with </think> before
 * the real answer. On a phone call that would be spoken aloud. This drops everything up to and including </think>, and drops a
 * <think>...</think> block, while letting a normal answer through after a few characters (so the first word is barely delayed).
 * If the stream ends while still inside reasoning, nothing is sent, so the caller's failover treats it as "said nothing".
 */
const OPENER = /^\s*(?:(?:okay|ok|so|alright|hmm|well)[\s,.:]*)?(?:the\s+)?(?:user|caller|customer)\b|^\s*(?:let me|i need to|i should|we need to|first,? i)\b/i;
const END = "</think>";
const DECIDE_AT = 16;

export async function* stripThinking(source: AsyncIterable<string>): AsyncGenerator<string> {
  let mode: "probe" | "think" | "pass" = "probe", buf = "";
  for await (const token of source) {
    if (mode === "pass") { yield token; continue; }
    buf += token;
    const end = buf.indexOf(END);
    if (end >= 0) { mode = "pass"; const rest = buf.slice(end + END.length).replace(/^\s+/, ""); buf = ""; if (rest) yield rest; continue; }
    if (mode === "think") continue;
    const head = buf.replace(/^\s+/, "");
    if (head.startsWith("<think>")) { mode = "think"; continue; }
    if ("<think>".startsWith(head)) continue; // could still become <think>
    if (head.length < DECIDE_AT && !OPENER.test(head)) continue;
    if (OPENER.test(head)) { mode = "think"; continue; }
    mode = "pass"; const out = buf; buf = ""; yield out;
  }
  if (mode === "probe" && buf) yield buf;
}
