/**
 * ThinkingTagFilter — strips a leading literal `<thinking>…</thinking>` block
 * from the first text block of an assistant message.
 *
 * Pure state machine: no I/O, no environment access. The caller owns the
 * "which block / which message" decision (see src/provider.ts).
 *
 * States:
 *   judging    – still at the head of the block; leading whitespace is emitted
 *                verbatim, tag blocks are swallowed, anything else ends the
 *                judging period and passes through.
 *   inside     – inside an open tag block; the whole unclosed block (opening
 *                tag included) is held until the closing tag arrives, until the
 *                buffer cap is hit, or until the block ends.
 *   passthrough – judging is over; every later delta is returned verbatim.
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
  /** Text whose fate is undecided (partial opening tag, or an unclosed block). */
  private buffer = "";

  /** Feed one text delta. Returns the text to emit. */
  feed(delta: string): FilterResult {
    if (this.state === "passthrough" || delta.length === 0) {
      return { text: delta, swallowed: false };
    }
    this.buffer += delta;
    let swallowed = false;
    let emit = "";

    for (;;) {
      if (this.state === "judging") {
        // Leading whitespace is model-emitted content: release it verbatim and
        // keep judging, so the tag may still follow on the next delta.
        const ws = /^\s*/.exec(this.buffer)![0];
        emit += ws;
        this.buffer = this.buffer.slice(ws.length);
        if (this.buffer.length === 0) break;

        const lower = this.buffer.toLowerCase();
        if (lower.startsWith(OPEN)) {
          // Full opening tag: keep the whole buffer so an unclosed block can be
          // released verbatim later.
          this.state = "inside";
          continue;
        }
        if (OPEN.startsWith(lower)) {
          // Partial opening tag split across deltas: hold it.
          break;
        }
        // Not a tag: judging ends, pass the rest through untouched.
        emit += this.buffer;
        this.buffer = "";
        this.state = "passthrough";
        break;
      }

      // this.state === "inside"
      // Search the ORIGINAL buffer so the match index stays aligned with the
      // original string even when Unicode lowercasing changes code-unit length.
      const idx = this.buffer.search(/<\/thinking>/i);
      if (idx !== -1) {
        // Drop everything up to and including the closing tag.
        this.buffer = this.buffer.slice(idx + CLOSE.length);
        swallowed = true;
        this.state = "judging";
        continue;
      }
      if (this.buffer.length > MAX_HEADER_BUFFER) {
        // Never closed within the cap: release the whole block verbatim.
        emit += this.buffer;
        this.buffer = "";
        this.state = "passthrough";
        break;
      }
      // Still inside and under the cap: hold everything for now.
      break;
    }

    return { text: emit, swallowed };
  }

  /** End of the text block: stop judging and release anything still held. */
  endBlock(): string {
    if (this.state === "passthrough") {
      return "";
    }
    const held = this.buffer;
    this.buffer = "";
    this.state = "passthrough";
    return held;
  }

  /** Stream ended without endBlock(): same as endBlock(). */
  flush(): string {
    return this.endBlock();
  }
}
