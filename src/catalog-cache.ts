/**
 * Disk cache and network-fetch policy for the LetAiCode model catalog.
 *
 * Kept dependency-free (Node built-ins + type-only imports) so startup cache
 * checks stay fast and unit-testable without loading Pi runtime modules.
 */
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { CatalogModel, KeyType } from "./catalog.ts";

export interface CachedCatalog {
  fetchedAt: number;
  models: CatalogModel[];
}

export interface ShouldFetchCatalogOptions {
  offline: boolean;
  allowNetwork: boolean;
  force?: boolean;
  cached: CachedCatalog | null;
  now?: number;
  ttlMs?: number;
}

export const DEFAULT_CATALOG_CACHE_TTL_MS = 6 * 60 * 60 * 1000;

const VALID_KEY_TYPES = new Set<string>(["CLAUDECODE", "CODEX", "GEMINI", "GUOMO"]);

export function parseCatalogCacheTtlMs(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === "") return DEFAULT_CATALOG_CACHE_TTL_MS;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : DEFAULT_CATALOG_CACHE_TTL_MS;
}

export function defaultCatalogCachePath(
  env: Record<string, string | undefined> = process.env,
  home: string = homedir(),
): string {
  const agentDir = env.PI_CODING_AGENT_DIR?.trim() || join(home, ".pi", "agent");
  return join(agentDir, "cache", "pi-letaicode-catalog.json");
}

export function readCachedCatalog(cachePath: string = defaultCatalogCachePath()): CachedCatalog | null {
  try {
    const raw = JSON.parse(readFileSync(cachePath, "utf8")) as {
      fetchedAt?: unknown;
      models?: unknown;
    };
    if (typeof raw?.fetchedAt !== "number" || !Number.isFinite(raw.fetchedAt)) return null;
    if (!Array.isArray(raw.models) || raw.models.length === 0) return null;
    const models: CatalogModel[] = [];
    for (const item of raw.models) {
      if (!item || typeof item !== "object") continue;
      const m = item as Record<string, unknown>;
      if (typeof m.modelId !== "string" || !m.modelId) continue;
      if (typeof m.keyType !== "string" || !VALID_KEY_TYPES.has(m.keyType)) continue;
      models.push({
        modelId: m.modelId,
        keyType: m.keyType as KeyType,
        inputPrice: typeof m.inputPrice === "number" && Number.isFinite(m.inputPrice) ? m.inputPrice : 0,
        outputPrice: typeof m.outputPrice === "number" && Number.isFinite(m.outputPrice) ? m.outputPrice : 0,
        supportsImages: m.supportsImages === true,
        ...(m.isImageModel === true ? { isImageModel: true } : {}),
      });
    }
    return models.length > 0 ? { fetchedAt: raw.fetchedAt, models } : null;
  } catch {
    return null;
  }
}

export function isCatalogCacheFresh(
  cached: CachedCatalog | null,
  now: number = Date.now(),
  ttlMs: number = DEFAULT_CATALOG_CACHE_TTL_MS,
): boolean {
  if (!cached || cached.models.length === 0) return false;
  if (!Number.isFinite(ttlMs) || ttlMs <= 0) return false;
  return cached.fetchedAt <= now + 60_000 && now - cached.fetchedAt < ttlMs;
}

export function shouldFetchCatalog(opts: ShouldFetchCatalogOptions): boolean {
  if (opts.offline || !opts.allowNetwork) return false;
  if (opts.force === true) return true;
  return !isCatalogCacheFresh(opts.cached, opts.now ?? Date.now(), opts.ttlMs ?? DEFAULT_CATALOG_CACHE_TTL_MS);
}

export function writeCachedCatalog(
  models: CatalogModel[],
  cachePath: string = defaultCatalogCachePath(),
  now: number = Date.now(),
): void {
  if (!Array.isArray(models) || models.length === 0) return;
  const tmp = `${cachePath}.${process.pid}.${now}.tmp`;
  try {
    mkdirSync(dirname(cachePath), { recursive: true });
    writeFileSync(tmp, `${JSON.stringify({ fetchedAt: now, models })}\n`, "utf8");
    renameSync(tmp, cachePath);
  } catch {
    try {
      unlinkSync(tmp);
    } catch {
      /* temp file may not have been created */
    }
    /* best-effort cache persistence; never break startup or refresh */
  }
}
