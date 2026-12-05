import { test } from "node:test";
import assert from "node:assert/strict";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai/compat";
import type { AssistantMessage, AssistantMessageEvent, TextContent } from "@earendil-works/pi-ai/compat";
import { wrapStreamSimple } from "./provider.ts";

// --- helpers ---------------------------------------------------------------

type Stream = ReturnType<typeof createAssistantMessageEventStream>;
type Step = (s: Stream, msg: AssistantMessage) => void;

function makeMessage(): AssistantMessage {
  return {
    role: "assistant",
    content: [],
    api: "openai-completions",
    provider: "letaicode-codex",
    model: "gpt-6.2-sol",
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      reasoning: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop",
    timestamp: Date.now(),
  };
}

/** The single text block (creating it if absent). */
function textBlock(msg: AssistantMessage): TextContent {
  let b = msg.content.find((c): c is TextContent => c.type === "text");
  if (!b) {
    b = { type: "text", text: "" };
    msg.content.push(b);
  }
  return b;
}

/** Drives a synthetic inner stream through the wrap and collects forwarded events. */
function drive(script: Step[]) {
  const inner = createAssistantMessageEventStream();
  const msg = makeMessage();
  const wrapped = wrapStreamSimple(() => inner);
  const events: AssistantMessageEvent[] = [];
  const outer = wrapped({} as never, { messages: [] } as never);
  void (async () => {
    for await (const ev of outer) events.push(ev);
  })();
  for (const step of script) step(inner, msg);
  // Let microtasks flush.
  return new Promise<{ events: AssistantMessageEvent[]; msg: AssistantMessage }>((r) =>
    setTimeout(() => r({ events, msg }), 0),
  );
}

const start: Step = (s, msg) => s.push({ type: "start", partial: msg });

const textStart: Step = (s, msg) => {
  const b = textBlock(msg);
  s.push({ type: "text_start", contentIndex: msg.content.indexOf(b), partial: msg });
};

const textDelta = (t: string): Step => (s, msg) => {
  const b = textBlock(msg);
  b.text += t;
  s.push({ type: "text_delta", contentIndex: msg.content.indexOf(b), delta: t, partial: msg });
};

const textEnd: Step = (s, msg) => {
  const b = textBlock(msg);
  s.push({ type: "text_end", contentIndex: msg.content.indexOf(b), content: b.text, partial: msg });
};

const thinking = (t: string): Step => (s, msg) => {
  msg.content.unshift({ type: "thinking", thinking: t, thinkingSignature: "reasoning_content" });
  s.push({ type: "thinking_start", contentIndex: 0, partial: msg });
  s.push({ type: "thinking_delta", contentIndex: 0, delta: t, partial: msg });
  s.push({ type: "thinking_end", contentIndex: 0, content: t, partial: msg });
};

const toolcall: Step = (s, msg) => {
  msg.content.push({ type: "toolCall", id: "c1", name: "bash", arguments: {} });
  const i = msg.content.length - 1;
  s.push({ type: "toolcall_start", contentIndex: i, partial: msg });
  s.push({ type: "toolcall_delta", contentIndex: i, delta: "{}", partial: msg });
  s.push({
    type: "toolcall_end",
    contentIndex: i,
    toolCall: { type: "toolCall", id: "c1", name: "bash", arguments: {} },
    partial: msg,
  });
};

/** Pushes only `toolcall_start` (no delta/end), for the swallowed-delta fix test. */
const toolcallStart: Step = (s, msg) => {
  msg.content.push({ type: "toolCall", id: "c1", name: "bash", arguments: {} });
  s.push({ type: "toolcall_start", contentIndex: msg.content.length - 1, partial: msg });
};

const done: Step = (s, msg) => {
  s.push({ type: "done", reason: "stop", message: msg });
  s.end(msg);
};

function assertSequenceLegal(events: AssistantMessageEvent[]) {
  let ended = -1;
  for (const e of events) {
    if (e.type === "text_end") ended = e.contentIndex;
    if (e.type === "text_delta") assert.notEqual(e.contentIndex, ended, "text_delta after text_end");
  }
}

function textDeltas(events: AssistantMessageEvent[]) {
  return events
    .filter((e) => e.type === "text_delta")
    .map((e) => (e as Extract<AssistantMessageEvent, { type: "text_delta" }>).delta)
    .join("");
}

// --- tests -----------------------------------------------------------------

test("A7-① normal leak: tag removed everywhere, sequence legal", async () => {
  const { events, msg } = await drive([
    start,
    textStart,
    textDelta("<thinking>**Plan**</thinking>"),
    textDelta("hello"),
    textEnd,
    done,
  ]);
  assertSequenceLegal(events);
  assert.equal(textDeltas(events), "hello");
  const te = events.find((e) => e.type === "text_end") as Extract<AssistantMessageEvent, { type: "text_end" }>;
  assert.equal(te.content, "hello");
  const d = events.find((e) => e.type === "done") as Extract<AssistantMessageEvent, { type: "done" }>;
  assert.equal(textBlock(d.message).text, "hello");
  assert.equal(textBlock(msg).text, "hello", "partial mutated in place");
  // Non-text payload must pass through untouched on a normal leak stream.
  assert.deepEqual(d.message.usage, msg.usage);
  assert.equal(d.reason, "stop");
});

test("P0: partial is clean on the event right after a swallowed delta", async () => {
  // thinking tag and tool call can arrive in the same chunk; the forwarded
  // toolcall_start must not expose the raw tag through the shared partial.
  // `partial` is the same live message for every event, so we must observe it
  // right after toolcall_start is forwarded — before done/text_end clean it.
  const inner = createAssistantMessageEventStream();
  const msg = makeMessage();
  const wrapped = wrapStreamSimple(() => inner);
  const outer = wrapped({} as never, { messages: [] } as never);
  const events: AssistantMessageEvent[] = [];
  void (async () => {
    for await (const ev of outer) events.push(ev);
  })();

  inner.push({ type: "start", partial: msg });
  const b = textBlock(msg);
  inner.push({ type: "text_start", contentIndex: msg.content.indexOf(b), partial: msg });
  b.text = "<thinking>**Plan**</thinking>";
  inner.push({ type: "text_delta", contentIndex: msg.content.indexOf(b), delta: "<thinking>**Plan**</thinking>", partial: msg });
  toolcallStart(inner, msg); // forwarded; partial must be clean at this point

  // Drain the wrapper through toolcall_start, then inspect the live partial.
  await new Promise((r) => setTimeout(r, 0));
  const textBlocks = msg.content.filter((c) => c.type === "text");
  assert.equal(textBlocks.length, 1);
  assert.equal((textBlocks[0] as TextContent).text, "", "partial text must be '' right after a fully swallowed delta");

  // Close the stream so the wrapper's async consumer doesn't hang.
  inner.push({ type: "done", reason: "stop", message: msg });
  inner.end(msg);
  await new Promise((r) => setTimeout(r, 0));
});

test("A7-② whole block is just a tag", async () => {
  const { events } = await drive([start, textStart, textDelta("<thinking>x</thinking>"), textEnd, done]);
  assertSequenceLegal(events);
  assert.equal(textDeltas(events), "");
  assert.equal((events.find((e) => e.type === "text_end") as Extract<AssistantMessageEvent, { type: "text_end" }>).content, "");
});

test("A7-③ unclosed tag: text_end carries the original text", async () => {
  const { events } = await drive([start, textStart, textDelta("<thinking>abc"), textEnd, done]);
  assertSequenceLegal(events);
  assert.equal(
    (events.find((e) => e.type === "text_end") as Extract<AssistantMessageEvent, { type: "text_end" }>).content,
    "<thinking>abc",
  );
  // The unclosed block is held by the filter and released via text_end.content;
  // no text_delta is emitted (the "no text_delta after text_end" rule).
  assert.equal(textDeltas(events), "", "residual is merged into text_end.content, never as a delta");
});

test("A7-④ thinking first, then tagged text", async () => {
  // contentIndex is a GLOBAL position across all block kinds: the thinking
  // block occupies content[0], so the text block lands at content[1]. The
  // wrapper must lock onto that index from the first text_start.
  const { events, msg } = await drive([
    start,
    thinking("reason"),
    textStart,
    textDelta("<thinking>x</thinking>real"),
    textEnd,
    done,
  ]);
  assert.equal(msg.content[0].type, "thinking", "precondition: text is not block 0");
  assert.equal(textDeltas(events), "real");
  assert.equal(msg.content.filter((c) => c.type === "thinking").length, 1);
  const te = events.find((e) => e.type === "text_end") as Extract<AssistantMessageEvent, { type: "text_end" }>;
  assert.equal(te.content, "real");
  assert.equal((msg.content[1] as TextContent).text, "real");
});

test("A7-⑤ no text_end: done releases the residual", async () => {
  const { events } = await drive([start, textStart, textDelta("<thinking>abc"), done]);
  const d = events.find((e) => e.type === "done") as Extract<AssistantMessageEvent, { type: "done" }>;
  assert.equal(textBlock(d.message).text, "<thinking>abc");
});

test("A7-⑥ two messages in a row are independent", async () => {
  const { events } = await drive([start, textStart, textDelta("<thinking>a</thinking>one"), textEnd, done]);
  const first = events.find((e) => e.type === "done") as Extract<AssistantMessageEvent, { type: "done" }>;
  assert.equal(textBlock(first.message).text, "one");
  // Second message through a fresh wrap: state must not leak from the first.
  const inner2 = createAssistantMessageEventStream();
  const msg2 = makeMessage();
  const wrapped = wrapStreamSimple(() => inner2);
  const outer2 = wrapped({} as never, { messages: [] } as never);
  const events2: AssistantMessageEvent[] = [];
  void (async () => {
    for await (const ev of outer2) events2.push(ev);
  })();
  inner2.push({ type: "start", partial: msg2 });
  inner2.push({ type: "text_start", contentIndex: 0, partial: msg2 });
  textBlock(msg2).text = "<thinking>b</thinking>two";
  inner2.push({ type: "text_delta", contentIndex: 0, delta: "<thinking>b</thinking>two", partial: msg2 });
  inner2.push({ type: "text_end", contentIndex: 0, content: "<thinking>b</thinking>two", partial: msg2 });
  inner2.push({ type: "done", reason: "stop", message: msg2 });
  inner2.end(msg2);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(textDeltas(events2), "two");
  assert.equal(textBlock(msg2).text, "two");
});

test("A8 tool call first, text after: no stripping", async () => {
  const { events } = await drive([start, toolcall, textStart, textDelta("discuss <thinking> usage"), textEnd, done]);
  assert.equal(textDeltas(events), "discuss <thinking> usage");
});

test("A8 interleaved: text_start then toolcall (no delta yet) ends judging", async () => {
  const { events } = await drive([start, textStart, toolcall, textDelta("<thinking>x</thinking>late"), textEnd, done]);
  assert.equal(textDeltas(events), "<thinking>x</thinking>late");
});

test("A9 inner throws synchronously: the same error propagates", () => {
  const boom = new Error("no api key");
  const wrapped = wrapStreamSimple(() => {
    throw boom;
  });
  assert.throws(
    () => wrapped({} as never, { messages: [] } as never),
    (e: unknown) => e === boom,
  );
});

test("A9 error event: error.error text is filtered, reason untouched", async () => {
  const { events } = await drive([
    start,
    textStart,
    textDelta("<thinking>x</thinking>partial answer"),
    (s, m) => {
      (m as { stopReason: string }).stopReason = "error";
      s.push({ type: "error", reason: "error", error: m });
      s.end(m);
    },
  ]);
  const err = events.find((e) => e.type === "error") as Extract<AssistantMessageEvent, { type: "error" }>;
  assert.equal(err.reason, "error");
  assert.equal(textBlock(err.error).text, "partial answer");
});

test("A13 opt-out: LETAICODE_KEEP_THINKING_TAGS=1 leaves everything verbatim", async () => {
  process.env.LETAICODE_KEEP_THINKING_TAGS = "1";
  try {
    const { events, msg } = await drive([start, textStart, textDelta("<thinking>x</thinking>raw"), textEnd, done]);
    assert.equal(textDeltas(events), "<thinking>x</thinking>raw");
    assert.equal(textBlock(msg).text, "<thinking>x</thinking>raw");
  } finally {
    delete process.env.LETAICODE_KEEP_THINKING_TAGS;
  }
});

test('Review Focus 4: only the exact string "1" opts out', async () => {
  for (const v of ["true", "0", "yes"]) {
    process.env.LETAICODE_KEEP_THINKING_TAGS = v;
    try {
      const { events } = await drive([start, textStart, textDelta("<thinking>x</thinking>ok"), textEnd, done]);
      assert.equal(textDeltas(events), "ok", `value=${v}`);
    } finally {
      delete process.env.LETAICODE_KEEP_THINKING_TAGS;
    }
  }
});

test("Review Focus 5: a second text block is never judged", async () => {
  const inner = createAssistantMessageEventStream();
  const msg = makeMessage();
  const wrapped = wrapStreamSimple(() => inner);
  const outer = wrapped({} as never, { messages: [] } as never);
  const events: AssistantMessageEvent[] = [];
  void (async () => {
    for await (const ev of outer) events.push(ev);
  })();
  // contentIndex is global: thinking=0, first text=1, second text=2.
  msg.content.push(
    { type: "thinking", thinking: "r", thinkingSignature: "reasoning_content" },
    { type: "text", text: "" },
    { type: "text", text: "" },
  );
  inner.push({ type: "thinking_start", contentIndex: 0, partial: msg });
  inner.push({ type: "thinking_end", contentIndex: 0, content: "r", partial: msg });
  inner.push({ type: "start", partial: msg });
  inner.push({ type: "text_start", contentIndex: 1, partial: msg });
  (msg.content[1] as TextContent).text = "<thinking>a</thinking>first";
  inner.push({ type: "text_delta", contentIndex: 1, delta: "<thinking>a</thinking>first", partial: msg });
  inner.push({ type: "text_end", contentIndex: 1, content: "<thinking>a</thinking>first", partial: msg });
  inner.push({ type: "text_start", contentIndex: 2, partial: msg });
  (msg.content[2] as TextContent).text = "<thinking>b</thinking>second";
  inner.push({ type: "text_delta", contentIndex: 2, delta: "<thinking>b</thinking>second", partial: msg });
  inner.push({ type: "text_end", contentIndex: 2, content: "<thinking>b</thinking>second", partial: msg });
  inner.push({ type: "done", reason: "stop", message: msg });
  inner.end(msg);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal((msg.content[1] as TextContent).text, "first");
  assert.equal((msg.content[2] as TextContent).text, "<thinking>b</thinking>second");
});

test("A7 thinking events are forwarded byte-for-byte", async () => {
  const { events } = await drive([start, thinking("xyz"), textStart, textDelta("ok"), textEnd, done]);
  const fwd = events
    .filter((e) => e.type === "thinking_delta")
    .map((e) => (e as Extract<AssistantMessageEvent, { type: "thinking_delta" }>).delta);
  assert.deepEqual(fwd, ["xyz"]);
  assert.equal(events.filter((e) => e.type === "thinking_start").length, 1);
  assert.equal(
    (events.find((e) => e.type === "thinking_end") as Extract<AssistantMessageEvent, { type: "thinking_end" }>).content,
    "xyz",
  );
});
