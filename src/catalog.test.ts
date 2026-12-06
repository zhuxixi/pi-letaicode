import { test } from "node:test";
import assert from "node:assert/strict";
import { buildModels, STATIC_CATALOG } from "./catalog.ts";

type Model = Record<string, unknown>;
const claudeModels = (): Model[] => buildModels(STATIC_CATALOG, "CLAUDECODE") as unknown as Model[];
const byId = (id: string) => claudeModels().find((m) => m.id === id)!;

const ADAPTIVE = [
  "claude-opus-5", "claude-opus-5-5", "claude-sonnet-5-5", "claude-sonnet-5",
  "claude-fable-5", "claude-fable-5-1", "claude-fable-5-2",
  "claude-opus-4-8", "claude-opus-4-7", "claude-opus-4-6",
  "claude-sonnet-4-6", "claude-sonnet-4-5",
];
const LEGACY = ["claude-opus-4-5", "claude-haiku-4-5"];

test("A1: adaptive Claude models carry compat.forceAdaptiveThinking === true", () => {
  for (const id of ADAPTIVE) assert.deepEqual(byId(id).compat, { forceAdaptiveThinking: true }, id);
});

test("A1: legacy Claude models carry compat.forceAdaptiveThinking === false", () => {
  for (const id of LEGACY) assert.deepEqual(byId(id).compat, { forceAdaptiveThinking: false }, id);
});

test("A1: gpt-image-2.5-sunburst is still emitted under CLAUDECODE and carries no compat", () => {
  const m = byId("gpt-image-2.5-sunburst");
  assert.ok(m);
  assert.equal("compat" in m, false);
});

test("A1: non-CLAUDECODE models carry no compat field", () => {
  for (const keyType of ["CODEX", "GEMINI", "GUOMO"] as const) {
    for (const m of buildModels(STATIC_CATALOG, keyType) as unknown as Model[]) {
      assert.equal("compat" in m, false, `${keyType}/${String(m.id)}`);
    }
  }
});

test("A2: legacy models get maxTokens 64000; every other Claude model keeps 128000", () => {
  for (const id of LEGACY) assert.equal(byId(id).maxTokens, 64000, id);
  for (const id of ADAPTIVE) assert.equal(byId(id).maxTokens, 128000, id);
});

test("A3: Claude thinkingLevelMap is identity for six levels and hides minimal", () => {
  const tlm = byId("claude-opus-5-5").thinkingLevelMap as Record<string, string | null>;
  assert.deepEqual(tlm, { off: "off", minimal: null, low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" });
  assert.deepEqual(byId("claude-opus-4-5").thinkingLevelMap, tlm);
});

test("Review-Focus 3: an unknown CLAUDECODE model from the live catalog defaults to adaptive", () => {
  const live = [
    ...STATIC_CATALOG,
    { modelId: "claude-opus-9", keyType: "CLAUDECODE" as const, inputPrice: 1, outputPrice: 1, supportsImages: true },
  ];
  const m = (buildModels(live, "CLAUDECODE") as unknown as Model[]).find((x) => x.id === "claude-opus-9")!;
  assert.deepEqual(m.compat, { forceAdaptiveThinking: true });
  assert.deepEqual(m.thinkingLevelMap, { off: "off", minimal: null, low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" });
});
