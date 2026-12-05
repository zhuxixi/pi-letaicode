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

test("A5 endBlock releases the whole unclosed block (ruling)", () => {
  const f = new ThinkingTagFilter();
  const payload = "a".repeat(3000);
  assert.equal(f.feed("<thinking>" + payload).text, "");
  assert.equal(f.endBlock(), "<thinking>" + payload);
  assert.equal(f.flush(), "");
});

test("A6 ignores empty deltas and keeps whitespace-only deltas verbatim", () => {
  const f = new ThinkingTagFilter();
  assert.equal(f.feed("").text, "");
  assert.equal(f.feed("\n ").text, "\n ");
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

test("R1 Important: Unicode case-folding does not shift the close-tag index", () => {
  assert.equal(run(["<thinking>İ</thinking>", "ok"]).out, "ok");
  assert.equal(run(["<thinking>ß</thinking>ok"]).out, "ok");
});

test("stray leading </thinking> is passed through (no-loss)", () => {
  assert.equal(run(["</thinking>", "ok"]).out, "</thinking>ok");
  assert.equal(run(["<thinking>x</thinking></thinking>ok"]).out, "</thinking>ok");
});
