import { test } from "node:test";
import assert from "node:assert/strict";

// Must be set before the dynamic import: index.ts reads these at module load.
process.env.LETAICODE_OFFLINE = "1";
process.env.LETAICODE_DIRECT = "1";
delete process.env.LETAICODE_RELAY_PORT;
delete process.env.LETAICODE_UPSTREAM;
delete process.env.LETAICODE_CLAUDE_UPSTREAM;

const { default: register } = await import("./index.ts");

type Registration = { id: string; cfg: Record<string, unknown> };

test("registration seam (direct mode): UA lives under headers, never as a top-level key", async () => {
  const calls: Registration[] = [];
  const pi = {
    registerProvider: (id: string, cfg: Record<string, unknown>) => { calls.push({ id, cfg }); },
    on: () => {},
    registerCommand: () => {},
  };
  await register(pi as never);
  assert.equal(calls.length, 4);
  for (const { id, cfg } of calls) {
    const headers = cfg.headers as Record<string, string> | undefined;
    assert.ok(headers && headers["User-Agent"]?.startsWith("Mozilla/5.0"), `${id}: missing headers["User-Agent"]`);
    assert.equal("User-Agent" in cfg, false, `${id}: top-level User-Agent leaked`);
  }
  const claude = calls.find((c) => c.id === "letaicode-claude")!.cfg;
  assert.equal(claude.api, "anthropic-messages");
  assert.equal(claude.baseUrl, "https://callyouai.com/claude");
  assert.equal("streamSimple" in claude, false);
  for (const c of calls.filter((x) => x.id !== "letaicode-claude")) {
    assert.equal(c.cfg.api, "openai-completions");
    assert.equal(typeof c.cfg.streamSimple, "function");
  }
});
