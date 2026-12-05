/**
 * Stream wrapper for LetAiCode providers.
 *
 * Delegates to pi-ai's built-in openai-completions streamSimple and rewrites
 * the shared `partial` message in place so that a leading literal
 * `<thinking>…</thinking>` block never reaches the visible reply, the session
 * file, or the next turn's model context.
 *
 * Only the first text block of each message is judged (its `contentIndex` is
 * a GLOBAL position across all block kinds, locked on the first `text_start`).
 * All other events, and all non-text payload fields, pass through untouched.
 */
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai/compat";
import type { AssistantMessage, AssistantMessageEvent, ProviderStreams } from "@earendil-works/pi-ai/compat";
import { ThinkingTagFilter } from "./normalize.ts";

type StreamSimple = ProviderStreams["streamSimple"];

/** True when the user asked to keep raw tags (forensics / upstream reports). */
export function keepThinkingTags(): boolean {
  return process.env.LETAICODE_KEEP_THINKING_TAGS === "1";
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
            emittedText += r.text;
            // The inner stream already appended the RAW delta to the block.
            // Always overwrite it with what we have emitted so far, so a fully
            // swallowed delta can't leak through the shared partial on the very
            // next forwarded event (e.g. toolcall_start).
            setText(e.partial, emittedText);
            if (r.text.length > 0) out.push({ ...e, delta: r.text });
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
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    reasoning: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}
