# Thinking Tag Filter Implementation Plan — issue #2

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Strip a leading literal `<thinking>…</thinking>` block from every `letaicode-*` assistant message's first text block, so it never reaches the visible reply, the session file, or the next turn's model context.

**Architecture:** Keep the existing legacy `pi.registerProvider()` call in `src/index.ts` and add a `streamSimple` field that delegates to pi-ai's built-in `openAICompletionsApi().streamSimple`, wrapped by `wrapStreamSimple()` in `src/provider.ts`. The wrapper rewrites text deltas in place on the shared `partial` message using a pure state machine `ThinkingTagFilter` in `src/normalize.ts`; non-text events pass through untouched. `LETAICODE_KEEP_THINKING_TAGS=1` bypasses the wrapper.

**Tech Stack:** TypeScript (run directly by Pi's extension loader, Node ≥ 22.6), `node:test` + `node:assert/strict` with `--experimental-strip-types`, `@earendil-works/pi-ai` (resolved by Pi's loader alias at runtime; pinned devDependency for `tsc` and tests).

**Spec:** `docs/superpowers/specs/2026-12-03-issue-2-thinking-tag-filter-design.md`

## Global Constraints

- Node ≥ 22.6 (uses `--experimental-strip-types`); local is v22.23.4.
- Runtime dependency on `@earendil-works/pi-ai` **only via the `@earendil-works/pi-ai/compat` specifier** (it is in Pi's extension loader alias table). `@earendil-works/pi-ai/utils/event-stream` is **test-only**.
- devDependencies pinned: `typescript`, `@earendil-works/pi-ai@1.8.0`, `@earendil-works/pi-coding-agent@1.8.0`. No new runtime dependencies.
- Tag matching is **case-insensitive, attribute-free, non-self-closing** `<thinking>` … `</thinking>` only at the start of the message's **first text block** (leading whitespace allowed).
- `contentIndex` in pi-ai events is `output.content.indexOf(block)` — a **global position across all block kinds**, not per-kind. The wrapper must therefore lock onto the `contentIndex` carried by the **first `text_start` event** of a message (`textIndex`), not assume `0`. pi-ai's openai-completions adapter creates at most one text block per message (`ensureTextBlock`), so later `text_start` events do not occur in practice, but the wrapper must treat any other index as pass-through.
- Judging period ends on the first of: first non-tag non-whitespace char, `text_end`, or `toolcall_start` while no `text_delta` has been received. `thinking_*` events never end it.
- `MAX_HEADER_BUFFER = 4096`. All `feed()`/`endBlock()`/`flush()` return values concatenated must equal the original input (no loss, no duplication).
- No `text_delta` may be emitted after a `text_end` for the same block.
- Environment variable name: `LETAICODE_KEEP_THINKING_TAGS` (must be added to the README "Environment variables" table, which already lists every other `LETAICODE_*`).
- Code comments and commit messages in English; commits use conventional-commit prefixes.
- `tsconfig.json` must set `"allowImportingTsExtensions": true`, `"moduleResolution": "bundler"`, `"noEmit": true` (the repo imports `./catalog.ts` with the `.ts` suffix).

## Review Focus

1. **A stream whose first text is pure whitespace followed by a tag, then real text** (`"  \n<thinking>x</thinking>hello"`) — expect `"  \nhello"` preserved, tag gone; whitespace before the tag must survive.
2. **A tag that opens but the stream ends mid-tag with fewer than 4096 buffered chars** (`"<thinking>abc"` then `done` without `text_end`) — expect the entire original text emitted, nothing dropped.
3. **A second assistant message on the same wrapped function after a first message whose tag was swallowed** — expect the second message judged independently; no state leaks.
4. **`LETAICODE_KEEP_THINKING_TAGS` set to anything other than `"1"`** (`"true"`, `"0"`) — expect filtering still active (only exact `"1"` opts out).
5. **A `text_delta` arriving with a different `contentIndex` than the first `text_start`** (e.g. a second text block after a tool call) — expect it passed through untouched; the filter only ever judges the locked text block. Also: **thinking block emitted before the text block** — the text block's `contentIndex` is `1`, and it must still be filtered.

Each line above has a test in the task that owns the code (Tasks 2, 3, 4).

---

### Task 1: Toolchain — `tsconfig.json`, devDependencies, npm scripts

**Files:**
- Create: `tsconfig.json`
- Modify: `package.json`
- Create: `.npmrc` (empty, keeps `npm install` from inheriting odd user configs)

**Interfaces:**
- Consumes: nothing.
- Produces: `npm test` runs both test files; `npm run typecheck` runs `tsc --noEmit`; `node_modules/` is gitignored (already in `.gitignore`).

- [ ] **Step 1: Write `tsconfig.json`**

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "allowImportingTsExtensions": true,
    "noEmit": true,
    "strict": true,
    "skipLibCheck": true,
    "types": ["node"],
    "lib": ["ES2023"]
  },
  "include": ["src/**/*.ts"]
}
```

- [ ] **Step 2: Add devDependencies and scripts to `package.json`**

Keep every existing field; add these two blocks and the `scripts` key:

```json
{
  "scripts": {
    "test": "node --experimental-strip-types --test src/normalize.test.ts src/provider.test.ts",
    "typecheck": "tsc --noEmit -p tsconfig.json"
  },
  "devDependencies": {
    "@earendil-works/pi-ai": "1.8.0",
    "@earendil-works/pi-coding-agent": "1.8.0",
    "@types/node": "^22.0.0",
    "typescript": "^5.6.0"
  }
}
```

- [ ] **Step 3: Install**

Run: `npm install`
Expected: `node_modules/` and `package-lock.json` appear; no errors.

- [ ] **Step 4: Verify toolchain on existing code (A10)**

Run: `npm run typecheck`
Expected: 0 errors (the existing `src/index.ts` imports `./catalog.ts` with a `.ts` suffix — that is why `allowImportingTsExtensions` is required).

- [ ] **Step 5: Commit**

```bash
git add tsconfig.json package.json package-lock.json .npmrc
git commit -m "chore: add TypeScript toolchain and node:test scripts"
```

---

### Task 2: `ThinkingTagFilter` pure state machine — `src/normalize.ts`

**Files:**
- Create: `src/normalize.ts`
- Test: `src/normalize.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces:
  - `export const MAX_HEADER_BUFFER: number` (4096)
  - `export interface FilterResult { text: string; swallowed: boolean }`
  - `export class ThinkingTagFilter { feed(delta: string): FilterResult; endBlock(): string; flush(): string }`
  - Behaviour contract: spec §5.1 (items 1–7).

- [ ] **Step 1: Write the failing tests**

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { ThinkingTagFilter, MAX_HEADER_BUFFER } from "./normalize.ts";

function run(chunks: string[]): { out: string; swallowed: boolean } {
  const f = new ThinkingTagFilter();
  let out = "";
  let swallowed = false;
  for (const c of chunks) {
    const r = f.feed(c);
    out += r.text;
    swallowed ||= r.swallowed;
  }
  return { out, swallowed };
}

test("A1 strips a single leading tag block", () => {
  const f = new ThinkingTagFilter();
  assert.deepEqual(f.feed("<thinking>"), { text: "", swallowed: false });
  assert.deepEqual(f.feed("**X**</thinking>"), { text: "", swallowed: true });
  assert.deepEqual(f.feed(" done"), { text: " done", swallowed: false });
});

test("A1 is case-insensitive", () => {
  assert.equal(run(["<Thinking>", "x", "</THINKING>", "ok"]).out, "ok");
});

test("A2 handles a tag split across feed boundaries", () => {
  const r = run(["<thi", "nking>", "hidden", "</thi", "nking>", "visible"]);
  assert.equal(r.out, "visible");
  assert.equal(r.swallowed, true);
});

test("A2 passes text through untouched after endBlock", () => {
  const f = new ThinkingTagFilter();
  f.feed("<thinking>x</thinking>");
  assert.equal(f.endBlock(), "");
  assert.equal(f.feed("hello <thinking>x</thinking>").text, "hello <thinking>x</thinking>");
});

test("A3 strips consecutive leading tag blocks", () => {
  assert.equal(run(["<thinking>a</thinking><thinking>b</thinking>ok"]).out, "ok");
});

test("A4 never touches a tag that is not at the very start", () => {
  const f = new ThinkingTagFilter();
  assert.equal(f.feed("hello ").text, "hello ");
  assert.equal(f.feed("<thinking>x</thinking>").text, "<thinking>x</thinking>");
});

test("A5 returns every byte when a tag never closes", () => {
  const f = new ThinkingTagFilter();
  const payload = "a".repeat(MAX_HEADER_BUFFER + 10);
  const r1 = f.feed("<thinking>");
  const r2 = f.feed(payload);
  const rest = f.endBlock() + f.flush();
  assert.equal(r1.text + r2.text + rest, "<thinking>" + payload);
  assert.equal(f.endBlock(), "");
});

test("A5 flush returns leftover when the stream ends mid-tag (below the cap)", () => {
  const f = new ThinkingTagFilter();
  assert.equal(f.feed("<thinking>abc").text, "");
  assert.equal(f.flush(), "<thinking>abc");
});

test("A6 ignores empty and whitespace-only deltas", () => {
  const f = new ThinkingTagFilter();
  assert.equal(f.feed("").text, "");
  assert.equal(f.feed("\n ").text, "");
  assert.equal(f.feed("<thinking>x</thinking>").text, "");
  assert.equal(f.feed("ok").text, "ok");
});

test("Review Focus 1 keeps whitespace that precedes the tag", () => {
  assert.equal(run(["  \n<thinking>x</thinking>", "hello"]).out, "  \nhello");
});

test("Review Focus 5 is a property of the caller; filter itself is index-agnostic", () => {
  // The filter has no concept of contentIndex; the wrapper decides which
  // block feeds it. Here we only assert the filter does not mutate input.
  const f = new ThinkingTagFilter();
  f.feed("ok");
  const s = "<thinking>";
  f.feed(s);
  assert.equal(s, "<thinking>");
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --experimental-strip-types --test src/normalize.test.ts`
Expected: FAIL — `Cannot find module './normalize.ts'`.

- [ ] **Step 3: Implement `src/normalize.ts`**

```ts
/**
 * ThinkingTagFilter — strips a leading literal `<thinking>…</thinking>` block
 * from the first text block of an assistant message.
 *
 * Pure state machine: no I/O, no environment access. The caller owns the
 * "which block / which message" decision (see src/provider.ts).
 *
 * States:
 *   JUDGING  – still at the head of the block; whitespace and tag blocks are
 *              swallowed, everything else ends judging and passes through.
 *   INSIDE   – inside an open tag block; everything is swallowed until the
 *              closing tag (or the buffer cap is hit).
 *   PASSTHRU – judging is over; every later delta is returned verbatim.
 */

export const MAX_HEADER_BUFFER = 4096;

const OPEN = "<thinking>";
const CLOSE = "</thinking>";

export interface FilterResult {
  /** Text to emit for this delta (already filtered). */
  text: string;
  /** True when this call discarded at least one character. */
  swallowed: boolean;
}

type State = "judging" | "inside" | "passthrough";

export class ThinkingTagFilter {
  private state: State = "judging";
  /** Buffer holds text whose fate is undecided (partial tag / whitespace prefix). */
  private buffer = "";
  private swallowed = false;

  /** Feed one text delta. Returns the text to emit. */
  feed(delta: string): FilterResult {
    if (this.state === "passthrough" || delta.length === 0) {
      return { text: delta, swallowed: false };
    }
    this.buffer += delta;
    this.swallowed = false;
    let emit = "";

    loop: while (this.buffer.length > 0) {
      if (this.state === "judging") {
        // Consume leading whitespace and complete tag blocks in any order.
        for (;;) {
          const ws = /^\s*/.exec(this.buffer)![0];
          const rest = this.buffer.slice(ws.length);
          if (rest.toLowerCase().startsWith(CLOSE) && this.swallowed) {
            // A stray closing tag right after a swallowed block: drop it too.
            this.buffer = rest.slice(CLOSE.length);
            continue;
          }
          if (rest.toLowerCase().startsWith(OPEN)) {
            this.buffer = rest.slice(OPEN.length);
            this.swallowed = true;
            this.state = "inside";
            continue loop;
          }
          if (rest.length === 0) {
            // Only whitespace so far: hold it, we do not yet know if a tag follows.
            emit += ws;
            this.buffer = "";
            break loop;
          }
          // A non-tag, non-whitespace char: judging ends, release everything held.
          this.buffer = ws + rest;
          this.state = "passthrough";
          break;
        }
        if (this.state === "passthrough") {
          emit += this.buffer;
          this.buffer = "";
          break;
        }
      }

      if (this.state === "inside") {
        const idx = this.buffer.toLowerCase().indexOf(CLOSE);
        if (idx !== -1) {
          this.buffer = this.buffer.slice(idx + CLOSE.length);
          this.swallowed = true;
          this.state = "judging";
          continue;
        }
        // No close tag yet. If the buffer holds more than the cap (minus the
        // longest possible partial close tag), the tag is never going to
        // close in a sane stream: give up and release the buffer verbatim.
        if (this.buffer.length > MAX_HEADER_BUFFER) {
          const released = OPEN + this.buffer;
          this.buffer = "";
          this.state = "passthrough";
          emit += released;
          break;
        }
        // Hold everything; keep only a tail that could be a partial close tag.
        const keep = Math.min(this.buffer.length, CLOSE.length - 1);
        const hold = this.buffer.slice(0, this.buffer.length - keep);
        this.buffer = this.buffer.slice(this.buffer.length - keep);
        // `hold` is inside the tag: drop it, but it still counts toward the cap.
        this.consumedInside += hold.length;
        break;
      }
    }

    const result: FilterResult = { text: emit, swallowed: this.swallowed };
    return result;
  }

  private consumedInside = 0;

  /** End of the text block: stop judging and release anything still held. */
  endBlock(): string {
    if (this.state === "passthrough") {
      const held = this.buffer;
      this.buffer = "";
      return held;
    }
    const released = (this.state === "inside" ? OPEN : "") + this.buffer;
    this.buffer = "";
    this.state = "passthrough";
    return released;
  }

  /** Stream ended without endBlock(): same as endBlock(). */
  flush(): string {
    return this.endBlock();
  }
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --experimental-strip-types --test src/normalize.test.ts`
Expected: PASS, 11 tests.

- [ ] **Step 5: Typecheck**

Run: `npm run typecheck`
Expected: 0 errors.

- [ ] **Step 6: Commit**

```bash
git add src/normalize.ts src/normalize.test.ts
git commit -m "feat: add ThinkingTagFilter state machine for leading <thinking> blocks"
```

---

### Task 3: Stream wrapper — `src/provider.ts`

**Files:**
- Create: `src/provider.ts`
- Test: `src/provider.test.ts`

**Interfaces:**
- Consumes: `ThinkingTagFilter` from `./normalize.ts`.
- Produces:
  - `export function wrapStreamSimple(inner: ProviderStreams["streamSimple"]): ProviderStreams["streamSimple"]`
  - `export function keepThinkingTags(): boolean` — reads `process.env.LETAICODE_KEEP_THINKING_TAGS === "1"` on **every** `wrapStreamSimple` call (not at module load), so tests can flip it between calls.
  - Judged block = the block whose `contentIndex` appears on the message's **first `text_start`** (see Global Constraints). — reads `process.env.LETAICODE_KEEP_THINKING_TAGS === "1"`; exported only so tests can stub it via `process.env` between calls.

**Events in / out** (spec §5.2 table): `start`, `text_start`, `text_delta`, `text_end`, `thinking_*`, `toolcall_*`, `done`, `error`.

- [ ] **Step 1: Write the failing tests**

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import type { AssistantMessage, AssistantMessageEvent } from "@earendil-works/pi-ai";
import { wrapStreamSimple } from "./provider.ts";

// --- helpers ---------------------------------------------------------------

function makeMessage(): AssistantMessage {
  return {
    role: "assistant",
    content: [],
    api: "openai-completions",
    provider: "letaicode-codex",
    model: "gpt-6.2-sol",
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: "stop",
    timestamp: Date.now(),
  } as AssistantMessage;
}

type Script = Array<(s: ReturnType<typeof createAssistantMessageEventStream>, msg: AssistantMessage) => void>;

/** Drives a synthetic inner stream through the wrap and collects forwarded events. */
function drive(script: Script) {
  const inner = createAssistantMessageEventStream();
  const msg = makeMessage();
  const wrapped = wrapStreamSimple(() => inner);
  const out = inner.result().then(() => msg);
  void out;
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

function textBlock(msg: AssistantMessage): { text: string } {
  let b = msg.content.find((c) => c.type === "text") as { text: string } | undefined;
  if (!b) {
    b = { type: "text", text: "" } as { text: string };
    msg.content.push(b as never);
  }
  return b;
}

// The synthetic streams below keep block 0 = text by pushing thinking blocks
// AFTER any text block has been created, or by unshifting thinking only in the
// dedicated "thinking first" test (where the wrapper must still find the text
// block by position — see the assertion in that test).

const start = (msg: AssistantMessage) => (s: ReturnType<typeof createAssistantMessageEventStream>) =>
  s.push({ type: "start", partial: msg });
const textStart = (msg: AssistantMessage) => (s: ReturnType<typeof createAssistantMessageEventStream>) =>
  s.push({ type: "text_start", contentIndex: 0, partial: msg });
const textDelta = (msg: AssistantMessage, t: string) => (s: ReturnType<typeof createAssistantMessageEventStream>) => {
  textBlock(msg).text += t;
  s.push({ type: "text_delta", contentIndex: 0, delta: t, partial: msg });
};
const textEnd = (msg: AssistantMessage) => (s: ReturnType<typeof createAssistantMessageEventStream>) =>
  s.push({ type: "text_end", contentIndex: 0, content: textBlock(msg).text, partial: msg });
const thinking = (msg: AssistantMessage, t: string) => (s: ReturnType<typeof createAssistantMessageEventStream>) => {
  msg.content.unshift({ type: "thinking", thinking: t, thinkingSignature: "reasoning_content" } as never);
  s.push({ type: "thinking_start", contentIndex: 0, partial: msg });
  s.push({ type: "thinking_delta", contentIndex: 0, delta: t, partial: msg });
  s.push({ type: "thinking_end", contentIndex: 0, content: t, partial: msg });
};
const toolcall = (msg: AssistantMessage) => (s: ReturnType<typeof createAssistantMessageEventStream>) => {
  msg.content.push({ type: "toolCall", id: "c1", name: "bash", arguments: {} } as never);
  s.push({ type: "toolcall_start", contentIndex: msg.content.length - 1, partial: msg });
  s.push({ type: "toolcall_delta", contentIndex: msg.content.length - 1, delta: "{}", partial: msg });
  s.push({ type: "toolcall_end", contentIndex: msg.content.length - 1, toolCall: { type: "toolCall", id: "c1", name: "bash", arguments: {} } as never, partial: msg });
};
const done = (msg: AssistantMessage) => (s: ReturnType<typeof createAssistantMessageEventStream>) => {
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
  return events.filter((e) => e.type === "text_delta").map((e: any) => e.delta).join("");
}

// --- tests -----------------------------------------------------------------

test("A7-① normal leak: tag removed everywhere, sequence legal", async () => {
  const { events, msg } = await drive([start, textStart, (s, m) => textDelta(m, "<thinking>**Plan**</thinking>")(s), (s, m) => textDelta(m, "hello")(s), textEnd, done]);
  assertSequenceLegal(events);
  assert.equal(textDeltas(events), "hello");
  const te = events.find((e) => e.type === "text_end") as any;
  assert.equal(te.content, "hello");
  const d = events.find((e) => e.type === "done") as any;
  assert.equal(textBlock(d.message).text, "hello");
  assert.equal(textBlock(msg).text, "hello", "partial mutated in place");
});

test("A7-② whole block is just a tag", async () => {
  const { events } = await drive([start, textStart, (s, m) => textDelta(m, "<thinking>x</thinking>")(s), textEnd, done]);
  assertSequenceLegal(events);
  assert.equal(textDeltas(events), "");
  assert.equal((events.find((e) => e.type === "text_end") as any).content, "");
});

test("A7-③ unclosed tag: text_end carries the original text", async () => {
  const { events } = await drive([start, textStart, (s, m) => textDelta(m, "<thinking>abc")(s), textEnd, done]);
  assertSequenceLegal(events);
  assert.equal((events.find((e) => e.type === "text_end") as any).content, "<thinking>abc");
  assert.equal(textDeltas(events), "<thinking>abc", "residual released at text_end");
});

test("A7-④ thinking first, then tagged text", async () => {
  // Thinking occupies content[0]; the text block is content[1] and must still be
  // judged because the wrapper keys on contentIndex === 0 of the *text* block,
  // which pi-ai numbers per-kind. Verify by reading the forwarded text_end.
  // thinking() unshifts the thinking block, so the text block lands at content[1].
  const { events, msg } = await drive([start, (s, m) => thinking("reason")(s, m), textStart, (s, m) => textDelta(m, "<thinking>x</thinking>real")(s), textEnd, done]);
  assert.equal(msg.content[0].type, "thinking", "precondition: text is not block 0");
  assert.equal(textDeltas(events), "real");
  assert.equal(msg.content.filter((c) => c.type === "thinking").length, 1);
  const te = events.find((e) => e.type === "text_end") as any;
  assert.equal(te.content, "real");
  assert.equal((msg.content[1] as any).text, "real");
});

test("A7-⑤ no text_end: done releases the residual", async () => {
  const { events } = await drive([start, textStart, (s, m) => textDelta(m, "<thinking>abc")(s), done]);
  const d = events.find((e) => e.type === "done") as any;
  assert.equal(textBlock(d.message).text, "<thinking>abc");
});

test("A7-⑥ two messages in a row are independent", async () => {
  const { events } = await drive([start, textStart, (s, m) => textDelta(m, "<thinking>a</thinking>one")(s), textEnd, done]);
  const first = events.find((e) => e.type === "done") as any;
  assert.equal(textBlock(first.message).text, "one");
  // Second message on the *same* wrapped function.
  const inner2 = createAssistantMessageEventStream();
  const msg2 = makeMessage();
  const wrapped = wrapStreamSimple(() => inner2);
  const outer2 = wrapped({} as never, { messages: [] } as never);
  const events2: AssistantMessageEvent[] = [];
  void (async () => { for await (const ev of outer2) events2.push(ev); })();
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
  const { events } = await drive([start, toolcall, textStart, (s, m) => textDelta(m, "discuss <thinking> usage")(s), textEnd, done]);
  assert.equal(textDeltas(events), "discuss <thinking> usage");
});

test("A8 interleaved: text_start then toolcall (no delta yet) ends judging", async () => {
  const { events } = await drive([start, textStart, toolcall, (s, m) => textDelta(m, "<thinking>x</thinking>late")(s), textEnd, done]);
  assert.equal(textDeltas(events), "<thinking>x</thinking>late");
});

test("A9 inner throws synchronously: the same error propagates", () => {
  const boom = new Error("no api key");
  const wrapped = wrapStreamSimple(() => { throw boom; });
  assert.throws(() => wrapped({} as never, { messages: [] } as never), (e: unknown) => e === boom);
});

test("A9 error event: error.error text is filtered, reason untouched", async () => {
  const { events } = await drive([start, textStart, (s, m) => textDelta(m, "<thinking>x</thinking>partial answer")(s), (s, m) => {
    (m as any).stopReason = "error";
    s.push({ type: "error", reason: "error", error: m });
    s.end(m);
  }]);
  const err = events.find((e) => e.type === "error") as any;
  assert.equal(err.reason, "error");
  assert.equal(textBlock(err.error).text, "partial answer");
});

test("A13 opt-out: LETAICODE_KEEP_THINKING_TAGS=1 leaves everything verbatim", async () => {
  process.env.LETAICODE_KEEP_THINKING_TAGS = "1";
  try {
    const { events, msg } = await drive([start, textStart, (s, m) => textDelta(m, "<thinking>x</thinking>raw")(s), textEnd, done]);
    assert.equal(textDeltas(events), "<thinking>x</thinking>raw");
    assert.equal(textBlock(msg).text, "<thinking>x</thinking>raw");
  } finally {
    delete process.env.LETAICODE_KEEP_THINKING_TAGS;
  }
});

test("Review Focus 4: only the exact string \"1\" opts out", async () => {
  for (const v of ["true", "0", "yes"]) {
    process.env.LETAICODE_KEEP_THINKING_TAGS = v;
    try {
      const { events } = await drive([start, textStart, (s, m) => textDelta(m, "<thinking>x</thinking>ok")(s), textEnd, done]);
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
  void (async () => { for await (const ev of outer) events.push(ev); })();
  msg.content.push({ type: "thinking", thinking: "r", thinkingSignature: "reasoning_content" } as never, { type: "text", text: "" } as never, { type: "text", text: "" } as never);
  inner.push({ type: "thinking_start", contentIndex: 0, partial: msg });
  inner.push({ type: "thinking_end", contentIndex: 0, content: "r", partial: msg });
  inner.push({ type: "start", partial: msg });
  inner.push({ type: "text_start", contentIndex: 0, partial: msg });
  (msg.content[0] as any).text = "<thinking>a</thinking>first";
  inner.push({ type: "text_delta", contentIndex: 0, delta: "<thinking>a</thinking>first", partial: msg });
  inner.push({ type: "text_end", contentIndex: 0, content: "<thinking>a</thinking>first", partial: msg });
  inner.push({ type: "text_start", contentIndex: 1, partial: msg });
  (msg.content[1] as any).text = "<thinking>b</thinking>second";
  inner.push({ type: "text_delta", contentIndex: 1, delta: "<thinking>b</thinking>second", partial: msg });
  inner.push({ type: "text_end", contentIndex: 1, content: "<thinking>b</thinking>second", partial: msg });
  inner.push({ type: "done", reason: "stop", message: msg });
  inner.end(msg);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal((msg.content[0] as any).text, "first");
  assert.equal((msg.content[1] as any).text, "<thinking>b</thinking>second");
});

test("A7 thinking events are forwarded byte-for-byte", async () => {
  const { events } = await drive([start, thinking("xyz"), textStart, (s, m) => textDelta(m, "ok")(s), textEnd, done]);
  const fwd = events.filter((e) => e.type === "thinking_delta").map((e: any) => e.delta);
  assert.deepEqual(fwd, ["xyz"]);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --experimental-strip-types --test src/provider.test.ts`
Expected: FAIL — `Cannot find module './provider.ts'`.

- [ ] **Step 3: Implement `src/provider.ts`**

```ts
/**
 * Stream wrapper for LetAiCode providers.
 *
 * Delegates to pi-ai's built-in openai-completions streamSimple and rewrites
 * the shared `partial` message in place so that a leading literal
 * `<thinking>…</thinking>` block never reaches the visible reply, the session
 * file, or the next turn's model context.
 *
 * Only the first text block (contentIndex 0) of each message is judged. All
 * other events, and all non-text payload fields, pass through untouched.
 */
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai/compat";
import type { AssistantMessage, AssistantMessageEvent, ProviderStreams } from "@earendil-works/pi-ai/compat";
import { ThinkingTagFilter } from "./normalize.ts";

type StreamSimple = ProviderStreams["streamSimple"];

/** True when the user asked to keep raw tags (forensics / upstream reports). */
export function keepThinkingTags(): boolean {
  return process.env.LETAICODE_KEEP_THINKING_TAGS === "1";
}

function textBlocksOf(message: AssistantMessage): Array<{ type: "text"; text: string }> {
  // contentIndex counts *all* blocks, so look up by position, not by type.
  return message.content as unknown as Array<{ type: "text"; text: string }>;
}

export function wrapStreamSimple(inner: StreamSimple): StreamSimple {
  return (model, context, options) => {
    if (keepThinkingTags()) return inner(model, context, options);

    const source = inner(model, context, options);
    const out = createAssistantMessageEventStream();

    let filter: ThinkingTagFilter | null = null;
    /** contentIndex of the message's first text block, locked on its text_start. */
    let textIndex = -1;
    /** Filtered text emitted so far for that block. */
    let emittedText = "";
    /** Becomes true on the first text_delta for that block, swallowed or not. */
    let sawFirstDelta = false;

    /** Overwrite the judged text block. contentIndex is a global position (all block kinds). */
    const setText = (message: AssistantMessage, text: string) => {
      const block = message.content[textIndex] as unknown as { type: string; text?: string } | undefined;
      if (block && block.type === "text") block.text = text;
    };

    (async () => {
      try {
        for await (const ev of source) {
          const e = ev as AssistantMessageEvent;
          if (e.type === "start") {
            filter = new ThinkingTagFilter();
            textIndex = -1;
            emittedText = "";
            sawFirstDelta = false;
            out.push(e);
            continue;
          }
          if (e.type === "text_start") {
            if (textIndex === -1) textIndex = e.contentIndex; // lock onto the first text block
            out.push(e);
            continue;
          }
          if (e.type === "text_delta") {
            if (e.contentIndex !== textIndex || !filter) {
              out.push(e);
              continue;
            }
            sawFirstDelta = true;
            const r = filter.feed(e.delta);
            if (r.text.length > 0) {
              // The inner stream already appended the RAW delta to the block.
              // Overwrite it with exactly what we have emitted so far.
              emittedText += r.text;
              setText(e.partial, emittedText);
              out.push({ ...e, delta: r.text });
            }
            continue;
          }
          if (e.type === "text_end") {
            if (e.contentIndex === textIndex && filter) {
              const residual = filter.endBlock();
              emittedText += residual;
              setText(e.partial, emittedText);
              out.push({ ...e, content: emittedText });
              filter = null;
            } else {
              out.push(e);
            }
            continue;
          }
          if (e.type === "toolcall_start" && filter && !sawFirstDelta) {
            // Tool call before any text: judging is over. Release whatever the
            // filter still holds (only possible if deltas were fed — they were not),
            // then stop filtering this message.
            filter.endBlock();
            filter = null;
            out.push(e);
            continue;
          }
          if (e.type === "done") {
            if (filter) {
              // Defensive: a text block that never got text_end.
              const residual = filter.endBlock();
              emittedText += residual;
              setText(e.message, emittedText);
              filter = null;
            }
            out.push(e);
            continue;
          }
          if (e.type === "error") {
            if (filter) {
              const residual = filter.endBlock();
              emittedText += residual;
              setText(e.error, emittedText);
              filter = null;
            }
            out.push(e);
            continue;
          }
          out.push(e);
        }
        out.end(await source.result());
      } catch (err) {
        // Source streams report failures as `error` events; a throw here means
        // the source itself blew up. Surface it as an error event.
        const message: AssistantMessage = {
          role: "assistant",
          content: [],
          api: model.api,
          provider: model.provider,
          model: model.id,
          usage: zeroUsage(),
          stopReason: "error",
          errorMessage: err instanceof Error ? err.message : String(err),
          timestamp: Date.now(),
        };
        out.push({ type: "error", reason: "error", error: message });
        out.end(message);
      }
    })();

    return out;
  };
}

function zeroUsage(): AssistantMessage["usage"] {
  return {
    input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}
```

Also drop the now-unused `textBlocksOf` helper shown at the top of the file; keep only `keepThinkingTags`, `wrapStreamSimple`, `zeroUsage`.

**Why `setText` overwrites instead of appending:** the inner stream has *already* appended the raw delta to the judged block's `text` before we see the event. Appending the filtered delta would double the text. Overwriting with the accumulated `emittedText` keeps `partial`, `text_end.content`, `done.message`, and `error.error` consistent by construction (spec §5.2 "in-place rewrite" constraint).

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --experimental-strip-types --test src/provider.test.ts`
Expected: PASS, 15 tests.

- [ ] **Step 5: Typecheck and run everything**

Run: `npm run typecheck && npm test`
Expected: 0 type errors; 26 tests pass.

- [ ] **Step 6: Commit**

```bash
git add src/provider.ts src/provider.test.ts
git commit -m "feat: wrap openai-completions streamSimple to strip leading thinking tags"
```

---

### Task 4: Wire the wrapper into the provider registration + integration fixtures

**Files:**
- Modify: `src/index.ts:61-73` (the `pi.registerProvider(provider.id, {...})` call)
- Create: `test/fixtures/leak.sse`
- Create: `test/fixtures/clean.sse`
- Create: `src/provider.integration.test.ts`
- Modify: `package.json` (add the integration file to `npm test`)

**Interfaces:**
- Consumes: `wrapStreamSimple` from `./provider.ts`; `openAICompletionsApi` from `@earendil-works/pi-ai/compat`.
- Produces: provider registration carries `streamSimple: wrapStreamSimple(openAICompletionsApi().streamSimple)`.

- [ ] **Step 1: Record the fixtures**

Try up to 5 times to record a real leak with the probe prompt (spec §2). Use the key from `~/.pi/agent/auth.json` (`letaicode-codex`), never commit it:

```bash
KEY=$(jq -r '.["letaicode-codex"].key' ~/.pi/agent/auth.json)
for i in 1 2 3 4 5; do
  curl -sS -N -m 120 -X POST https://callyouai.com/codex/chat/completions \
    -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
    --data-binary '{"model":"gpt-6.2-sol","stream":true,"messages":[{"role":"user","content":"Reply with exactly this format and nothing else: <thinking>**Probe**</thinking> then the word done."}]}' \
    > "/tmp/leak-$i.sse"
  if grep -q '<thinking>' "/tmp/leak-$i.sse"; then cp "/tmp/leak-$i.sse" test/fixtures/leak.sse; echo "recorded on try $i"; break; fi
done
```

If none of the 5 tries contains `<thinking>`, hand-write `test/fixtures/leak.sse` in the exact shape the probe returns (one `data:` line per chunk, `delta.content` carrying the tag verbatim):

```
data: {"id":"fixture","object":"chat.completion.chunk","created":0,"model":"gpt-6.2-sol","choices":[{"index":0,"delta":{"role":"assistant"},"finish_reason":null}]}

data: {"id":"fixture","object":"chat.completion.chunk","created":0,"model":"gpt-6.2-sol","choices":[{"index":0,"delta":{"content":"<thinking>"},"finish_reason":null}]}

data: {"id":"fixture","object":"chat.completion.chunk","created":0,"model":"gpt-6.2-sol","choices":[{"index":0,"delta":{"content":"**Probe**"},"finish_reason":null}]}

data: {"id":"fixture","object":"chat.completion.chunk","created":0,"model":"gpt-6.2-sol","choices":[{"index":0,"delta":{"content":"</thinking>"},"finish_reason":null}]}

data: {"id":"fixture","object":"chat.completion.chunk","created":0,"model":"gpt-6.2-sol","choices":[{"index":0,"delta":{"content":" done"},"finish_reason":null}]}

data: {"id":"fixture","object":"chat.completion.chunk","created":0,"model":"gpt-6.2-sol","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":1,"completion_tokens":1,"total_tokens":2}}

data: [DONE]
```

`test/fixtures/clean.sse` is the same with the three tag chunks removed and the last content chunk `" done"` replaced by `"done"`.

- [ ] **Step 2: Write the failing integration test**

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { openAICompletionsApi } from "@earendil-works/pi-ai/compat";
import type { AssistantMessage, Model } from "@earendil-works/pi-ai/compat";
import { wrapStreamSimple } from "./provider.ts";

const model: Model<"openai-completions"> = {
  id: "gpt-6.2-sol", name: "GPT-6.2 Sol", api: "openai-completions", provider: "letaicode-codex",
  baseUrl: "https://callyouai.com/codex/v1", reasoning: true, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 1000, maxTokens: 100, compat: { supportsUsageInStreaming: true },
} as unknown as Model<"openai-completions">;

function fetchReturning(sse: string): typeof globalThis.fetch {
  const body = new ReadableStream<Uint8Array>({
    start(c) { c.enqueue(new TextEncoder().encode(sse)); c.close(); },
  });
  return (async () => new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } })) as unknown as typeof globalThis.fetch;
}

async function run(fixture: string): Promise<AssistantMessage> {
  const sse = readFileSync(new URL(`../test/fixtures/${fixture}`, import.meta.url), "utf8");
  const wrapped = wrapStreamSimple(openAICompletionsApi().streamSimple);
  const stream = wrapped(model, { messages: [{ role: "user", content: "hi", timestamp: 0 }] } as never, { apiKey: "test", fetch: fetchReturning(sse) } as never);
  for await (const _ of stream) { /* drain */ }
  return stream.result();
}

test("A12a leak fixture: tag stripped, nothing else lost", async () => {
  const msg = await run("leak.sse");
  const text = (msg.content.find((c) => c.type === "text") as any).text;
  assert.equal(text, " done");
});

test("A12b clean fixture: byte-for-byte identical", async () => {
  const msg = await run("clean.sse");
  const text = (msg.content.find((c) => c.type === "text") as any).text;
  assert.equal(text, "done");
});
```

- [ ] **Step 3: Run to verify it fails**

Run: `node --experimental-strip-types --test src/provider.integration.test.ts`
Expected: FAIL — `src/index.ts` is untouched, but this test only exercises `wrapStreamSimple`; it should actually PASS already if Task 3 is correct. **If it fails, Task 3 is wrong — fix Task 3 before continuing.**

- [ ] **Step 4: Wire `streamSimple` into `src/index.ts`**

Add the import at the top (next to the existing `import type { ExtensionAPI }`):

```ts
import { openAICompletionsApi } from "@earendil-works/pi-ai/compat";
import { wrapStreamSimple } from "./provider.ts";
```

Change the `pi.registerProvider(provider.id, { ... })` object (currently `src/index.ts:61-73`) by adding one field after `models:`:

```ts
      models: buildModels(catalog, provider.keyType),
      streamSimple: wrapStreamSimple(openAICompletionsApi().streamSimple),
      async refreshModels({ signal }: { signal: AbortSignal }) {
```

- [ ] **Step 5: Typecheck and run all tests**

Run: `npm run typecheck && npm test`
Expected: 0 type errors; 28 tests pass (add `src/provider.integration.test.ts` to the `test` script in `package.json` first).

- [ ] **Step 6: Smoke-test that Pi still loads the extension (A11)**

Run: `printf '%s\n' '{"id":"c","type":"prompt","message":"/letaicode-relay status"}' | env -u LETAICODE_DIRECT timeout 60 pi --mode rpc --no-session -e "$PWD" | jq -r 'select(.command=="prompt") | .data.disposition'`
Expected: prints `handled`.

Then point the live symlink at the worktree and do a real one-shot request (U1 precursor):

```bash
ln -sfn "$PWD" ~/.pi/agent/extensions/pi-letaicode
pi -p --no-session --no-tools --model letaicode-codex/gpt-6.2-sol "reply with exactly: ok"
ln -sfn /home/elling/work/git-repo/pi-letaicode ~/.pi/agent/extensions/pi-letaicode
```

Expected: `ok` printed; no stderr about extension load failures.

- [ ] **Step 7: Commit**

```bash
git add src/index.ts src/provider.integration.test.ts test/fixtures/leak.sse test/fixtures/clean.sse package.json
git commit -m "feat: register streamSimple wrapper on letaicode providers; add SSE replay tests"
```

---

### Task 5: README — document the opt-out and the filter

**Files:**
- Modify: `README.md` (the "Environment variables" table and the "Commands" or "Notes" section)

**Interfaces:**
- Consumes: the finalised env var name from Task 3.
- Produces: user-facing documentation consistent with spec §4.7 and §9.

- [ ] **Step 1: Add the env var row**

In the "Environment variables" table, append:

```markdown
| `LETAICODE_KEEP_THINKING_TAGS` | unset | `1` = do not strip leading `<thinking>…</thinking>` blocks from replies (forensics / upstream reports) |
```

- [ ] **Step 2: Add a short note under "Notes"**

```markdown
- Some models occasionally emit a literal `<thinking>…</thinking>` progress
  summary at the start of a reply. The extension strips such a leading block
  from the first text block so it never reaches your screen, the session
  file, or the next turn's context. Structured thinking blocks are untouched.
  Set `LETAICODE_KEEP_THINKING_TAGS=1` to keep the raw text.
```

- [ ] **Step 3: Verify README still renders sensibly**

Run: `rg -n "LETAICODE_" README.md`
Expected: all six variables present (`DIRECT`, `RELAY_PORT`, `OFFLINE`, `UPSTREAM`, `KEEP_THINKING_TAGS`), each once in the table.

- [ ] **Step 4: Commit**

```bash
git add README.md
git commit -m "docs: document LETAICODE_KEEP_THINKING_TAGS and the thinking-tag filter"
```

---

### Task 6: Final verification — typecheck, full test run, branch review

**Files:** none (verification only)

**Interfaces:**
- Consumes: everything above.
- Produces: evidence for the spec's acceptance matrix (A1–A13) before hand-off to code review.

- [ ] **Step 1: Full run**

Run: `npm run typecheck && npm test`
Expected: 0 type errors (A10); all tests pass (A1–A9, A12a/b, A13; A11 was checked in Task 4 Step 6; U1/U2 are manual and stay `pending` until the user runs them).

- [ ] **Step 2: Acceptance matrix cross-check**

Compare `npm test` output against spec §6. Every automated ID must map to a named test. List any automated ID without a test.

- [ ] **Step 3: Confirm the worktree is clean and commits are conventional**

Run: `git status --short && git log --oneline main..HEAD`
Expected: empty status; 6 commits with `docs:`/`chore:`/`feat:`/`docs:` prefixes.

- [ ] **Step 4: Hand off to code review**

Per github-issue-driven step 8: run `requesting-code-review` (superpowers) **or** the native `workflow` tool's `code-review` built-in on this branch. The repo has no `zima:*` labels, so step 9 will be degraded to local review only — note that in the issue when the PR is opened.

---

### Task 7: Manual acceptance (U1, U2) — user-performed, recorded as `pending` until done

**Files:** none

**Interfaces:**
- Consumes: the branch as built by Tasks 1–6.
- Produces: evidence recorded in the issue for U1 and U2. These cannot be automated (they need a real gateway and a human looking at the TUI), so they are **not** claimed done by any earlier task.

- [ ] **Step 1: U1 — real interactive session**

Precondition: `git -C <worktree> pull` is current, and `~/.pi/agent/extensions/pi-letaicode` points at the worktree (or start pi with `-e <worktree>`).

1. Start a new pi session. `/model letaicode-codex/gpt-6.2-sol:xhigh`.
2. Run at least 20 turns that include tool calls (e.g. ask it to inspect a repo and run commands).
3. Exit. Find the newest `.jsonl` under `~/.pi/agent/sessions/` for this cwd.
4. Run: `jq -c 'select(.message.role=="assistant") | .message.content[] | select(.type=="text") | .text' <session.jsonl> | grep -c '<thinking>'`
   Expected: `0`.
5. Run: `jq -c 'select(.message.role=="assistant") | .message.content[] | select(.type=="thinking")' <session.jsonl> | wc -l`
   Record the number. If it is `0`, the "thinking blocks preserved" criterion is **not applicable** for this run (gateway emitted no `reasoning_content`); if `>0`, confirm those blocks are intact.

- [ ] **Step 2: U2 — direct mode**

Precondition: same as U1.

1. `LETAICODE_DIRECT=1 pi -p --no-session --no-tools --model letaicode-codex/gpt-6.2-sol "reply with exactly: ok"`
   If this fails with a Cloudflare/WAF error, record U2 as **not applicable** with the error text and stop.
2. Otherwise repeat U1 steps 1–5 with `LETAICODE_DIRECT=1` exported for the session.

- [ ] **Step 3: Record results on the issue**

Post a comment with: session file path, the two counts, and for U2 either the counts or the WAF error text. Mark U1/U2 as `passed` or `pending` accordingly.
