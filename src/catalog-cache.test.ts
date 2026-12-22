import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CatalogModel } from "./catalog.ts";
import {
  DEFAULT_CATALOG_CACHE_TTL_MS,
  defaultCatalogCachePath,
  isCatalogCacheFresh,
  parseCatalogCacheTtlMs,
  readCachedCatalog,
  shouldFetchCatalog,
  writeCachedCatalog,
} from "./catalog-cache.ts";

const SAMPLE_MODELS: CatalogModel[] = [
  { modelId: "claude-opus-5", keyType: "CLAUDECODE", inputPrice: 4, outputPrice: 20, supportsImages: true },
  { modelId: "gpt-6.2-sol", keyType: "CODEX", inputPrice: 2, outputPrice: 10, supportsImages: true },
  { modelId: "gpt-image-2", keyType: "CODEX", inputPrice: 1.2, outputPrice: 1.2, supportsImages: false, isImageModel: true },
];

test("defaultCatalogCachePath honors PI_CODING_AGENT_DIR and falls back to home", () => {
  assert.equal(
    defaultCatalogCachePath({ PI_CODING_AGENT_DIR: "/tmp/custom-pi" }, "/home/tester"),
    "/tmp/custom-pi/cache/pi-letaicode-catalog.json",
  );
  assert.equal(
    defaultCatalogCachePath({}, "/home/tester"),
    "/home/tester/.pi/agent/cache/pi-letaicode-catalog.json",
  );
});

test("parseCatalogCacheTtlMs parses non-negative numbers and falls back to default", () => {
  assert.equal(parseCatalogCacheTtlMs(undefined), DEFAULT_CATALOG_CACHE_TTL_MS);
  assert.equal(parseCatalogCacheTtlMs(""), DEFAULT_CATALOG_CACHE_TTL_MS);
  assert.equal(parseCatalogCacheTtlMs("not-a-number"), DEFAULT_CATALOG_CACHE_TTL_MS);
  assert.equal(parseCatalogCacheTtlMs("-100"), DEFAULT_CATALOG_CACHE_TTL_MS);
  assert.equal(parseCatalogCacheTtlMs("0"), 0);
  assert.equal(parseCatalogCacheTtlMs("60000"), 60000);
});

test("writeCachedCatalog + readCachedCatalog round-trips valid entries and fails closed on invalid input", () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-letaicode-cache-"));
  try {
    const cachePath = join(dir, "nested", "catalog.json");
    const now = 1_700_000_000_000;
    writeCachedCatalog(SAMPLE_MODELS, cachePath, now);
    const loaded = readCachedCatalog(cachePath);
    assert.ok(loaded);
    assert.equal(loaded.fetchedAt, now);
    assert.deepEqual(loaded.models, SAMPLE_MODELS);

    // Corrupt JSON fails closed to null.
    writeFileSync(cachePath, "{bad json", "utf8");
    assert.equal(readCachedCatalog(cachePath), null);

    // Empty models array fails closed to null.
    writeFileSync(cachePath, JSON.stringify({ fetchedAt: now, models: [] }), "utf8");
    assert.equal(readCachedCatalog(cachePath), null);

    // Unknown key types are dropped; when none survive, fails closed to null.
    writeFileSync(
      cachePath,
      JSON.stringify({ fetchedAt: now, models: [{ modelId: "x", keyType: "UNKNOWN" }] }),
      "utf8",
    );
    assert.equal(readCachedCatalog(cachePath), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("isCatalogCacheFresh enforces TTL and clock-skew guard", () => {
  const now = 1_700_000_000_000;
  const fresh = { fetchedAt: now - 1000, models: SAMPLE_MODELS.slice(0, 1) };
  assert.equal(isCatalogCacheFresh(fresh, now, DEFAULT_CATALOG_CACHE_TTL_MS), true);
  assert.equal(isCatalogCacheFresh(fresh, now, 0), false);

  const stale = { fetchedAt: now - DEFAULT_CATALOG_CACHE_TTL_MS - 1, models: SAMPLE_MODELS.slice(0, 1) };
  assert.equal(isCatalogCacheFresh(stale, now, DEFAULT_CATALOG_CACHE_TTL_MS), false);

  const futureSkew = { fetchedAt: now + 120_000, models: SAMPLE_MODELS.slice(0, 1) };
  assert.equal(isCatalogCacheFresh(futureSkew, now, DEFAULT_CATALOG_CACHE_TTL_MS), false);
  assert.equal(isCatalogCacheFresh(null, now, DEFAULT_CATALOG_CACHE_TTL_MS), false);
});

test("shouldFetchCatalog respects allowNetwork, offline, cache freshness, and force", () => {
  const now = 1_700_000_000_000;
  const fresh = { fetchedAt: now - 1000, models: SAMPLE_MODELS.slice(0, 1) };
  const stale = { fetchedAt: now - DEFAULT_CATALOG_CACHE_TTL_MS - 1, models: SAMPLE_MODELS.slice(0, 1) };

  // Never hits network when offline or allowNetwork is false (e.g. startup init).
  assert.equal(shouldFetchCatalog({ offline: false, allowNetwork: false, cached: null, now }), false);
  assert.equal(shouldFetchCatalog({ offline: false, allowNetwork: false, force: true, cached: null, now }), false);
  assert.equal(shouldFetchCatalog({ offline: true, allowNetwork: true, force: true, cached: null, now }), false);

  // Skips network when cache is fresh unless force is set.
  assert.equal(shouldFetchCatalog({ offline: false, allowNetwork: true, cached: fresh, now }), false);
  assert.equal(shouldFetchCatalog({ offline: false, allowNetwork: true, force: true, cached: fresh, now }), true);

  // Fetches when allowNetwork is true and cache is missing or stale.
  assert.equal(shouldFetchCatalog({ offline: false, allowNetwork: true, cached: null, now }), true);
  assert.equal(shouldFetchCatalog({ offline: false, allowNetwork: true, cached: stale, now }), true);
});
