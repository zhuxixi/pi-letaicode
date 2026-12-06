import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type RequestListener, type Server } from "node:http";
import { probeRelay, isRelayHealthy } from "./relay.ts";

async function listen(handler: RequestListener): Promise<{ server: Server; port: number }> {
  const server = createServer(handler);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("no port");
  return { server, port: addr.port };
}
async function close(server: Server): Promise<void> { await new Promise((r) => server.close(r)); }
function json(body: string): RequestListener {
  return (_req, res) => {
    res.writeHead(200, { "content-type": "application/json" }); res.end(body);
  };
}

test("probeRelay: compatible when /healthz advertises ok+claude", async () => {
  const { server, port } = await listen(json('{"ok":true,"claude":true}'));
  try { assert.equal(await probeRelay(port), "compatible"); assert.equal(await isRelayHealthy(port), true); }
  finally { await close(server); }
});
test("probeRelay: stale for a pre-change relay body ({ok:true} without claude)", async () => {
  const { server, port } = await listen(json('{"ok":true}'));
  try { assert.equal(await probeRelay(port), "stale"); assert.equal(await isRelayHealthy(port), false); }
  finally { await close(server); }
});
test("probeRelay: none when nothing listens", async () => {
  const { server, port } = await listen(json("{}"));
  await close(server);
  assert.equal(await probeRelay(port), "none");
});
test("probeRelay: stale when a listener accepts but never answers", async () => {
  const { server, port } = await listen(() => { /* never respond */ });
  try { assert.equal(await probeRelay(port, 200), "stale"); }
  finally { await close(server); }
});
