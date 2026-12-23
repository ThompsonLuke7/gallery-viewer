// The generation index: model and LoRA names read from every JSON sidecar, kept in KV so
// filtering by model / LoRA doesn't have to download hundreds of JSON files per request.
//
// It is a cache, keyed by JSON file ID + modifiedTime: a new or edited sidecar shows up as
// "pending" until POST /api/generation/scan reads it (the browser does that in the background).
// Losing an update (two scans writing at once) only means those files get read again.

import type { GenerationScanResponse, KindCounts, SummaryResponse } from '../../shared/types';
import type { Env } from './env';
import { type IndexEntry, type JsonFileRef, parseGeneration, resolveIndexed } from './generation';
import {
  type GenerationFilter,
  type ViewScope,
  downloadJsonFile,
  folderOf,
  getJsonCatalog,
  mapWithConcurrency,
  mediaKindOf,
  nameMatches,
  resolveViewScope,
  scanScopeMedia,
  searchTerms,
} from './google-drive';
import { HttpError } from './http';

const INDEX_KEY = 'generation-index:v1';
/** How long an isolate trusts its copy of the index before reading KV again. */
const INDEX_TTL_MS = 10 * 1000;
/**
 * JSON downloads per scan request. With the folder tree, listings and KV calls this stays under
 * the 50 subrequests a Workers free-plan request may make.
 */
const SCAN_BATCH = 25;
const MAX_FACETS = 500;

interface StoredIndex {
  v: 1;
  e: Record<string, IndexEntry>;
}

let memory: { entries: Map<string, IndexEntry>; readAt: number } | null = null;

function isEntry(value: unknown): value is IndexEntry {
  if (typeof value !== 'object' || value === null) return false;
  const entry = value as Partial<IndexEntry>;
  return (
    typeof entry.t === 'string' &&
    (entry.g === 0 || entry.g === 1) &&
    (entry.m === undefined || typeof entry.m === 'string') &&
    (entry.l === undefined || (Array.isArray(entry.l) && entry.l.every((x) => typeof x === 'string')))
  );
}

/** Reads the index from KV. Throws when KV fails, so callers never overwrite it with less. */
async function readStored(kv: KVNamespace): Promise<Map<string, IndexEntry>> {
  const stored = await kv.get<Partial<StoredIndex>>(INDEX_KEY, 'json');
  const entries = new Map<string, IndexEntry>();
  if (stored?.v === 1 && stored.e && typeof stored.e === 'object') {
    for (const [id, entry] of Object.entries(stored.e)) if (isEntry(entry)) entries.set(id, entry);
  }
  return entries;
}

/** The index as this isolate last saw it (re-read from KV every few seconds). */
export async function readGenerationIndex(env: Env): Promise<ReadonlyMap<string, IndexEntry>> {
  if (!env.GALLERY_KV) {
    // Without KV the index lives only as long as this isolate (local experiments).
    memory ??= { entries: new Map(), readAt: Date.now() };
    return memory.entries;
  }
  if (memory && Date.now() - memory.readAt < INDEX_TTL_MS) return memory.entries;
  try {
    memory = { entries: await readStored(env.GALLERY_KV), readAt: Date.now() };
  } catch (err) {
    console.error('Failed to read the generation index from KV', err);
    if (!memory) return new Map();
  }
  return memory.entries;
}

/** Merges new entries into the stored index (dropping IDs no longer listed) and saves it. */
async function saveEntries(env: Env, additions: Map<string, IndexEntry>, liveIds: ReadonlySet<string> | null): Promise<void> {
  if (additions.size === 0) return;
  let base: Map<string, IndexEntry>;
  if (env.GALLERY_KV) {
    // Re-read right before writing so a concurrent scan's work is kept.
    base = await readStored(env.GALLERY_KV);
  } else {
    base = memory?.entries ?? new Map();
  }
  for (const [id, entry] of additions) base.set(id, entry);
  if (liveIds) for (const id of base.keys()) if (!liveIds.has(id)) base.delete(id);

  if (env.GALLERY_KV) {
    const stored: StoredIndex = { v: 1, e: Object.fromEntries(base) };
    await env.GALLERY_KV.put(INDEX_KEY, JSON.stringify(stored));
  }
  memory = { entries: base, readAt: Date.now() };
}

/** Downloads JSON files and records what they say. Files that fail transiently stay pending. */
async function indexFiles(env: Env, refs: JsonFileRef[]): Promise<Map<string, IndexEntry>> {
  const read = await mapWithConcurrency(refs, 6, async (ref): Promise<[string, IndexEntry] | null> => {
    try {
      const info = parseGeneration(await downloadJsonFile(env, ref));
      if (!info) return [ref.id, { t: ref.modifiedTime, g: 0 }];
      const entry: IndexEntry = { t: ref.modifiedTime, g: 1 };
      if (info.model) entry.m = info.model;
      if (info.loras.length) entry.l = info.loras.map((lora) => lora.name);
      return [ref.id, entry];
    } catch (err) {
      if (err instanceof HttpError && err.status === 404) return [ref.id, { t: ref.modifiedTime, g: 0 }];
      console.warn('Could not read metadata file; will retry later', err instanceof Error ? err.message : err);
      return null;
    }
  });
  return new Map(read.filter((pair): pair is [string, IndexEntry] => pair !== null));
}

export async function loadGenerationFilter(
  env: Env,
  scope: ViewScope,
  model: string | null,
  lora: string | null,
): Promise<GenerationFilter> {
  const [catalog, entries] = await Promise.all([getJsonCatalog(env, scope.tree), readGenerationIndex(env)]);
  return { catalog, entries, model, lora };
}

/* -------------------------------------------------------------------------------------------- */
/* Summary: counts and filter options for a view                                                 */
/* -------------------------------------------------------------------------------------------- */

export interface SummaryOptions {
  folderId: string | null;
  recursive: boolean;
  type: 'all' | 'image' | 'video';
  search: string;
  starred: boolean;
  model: string | null;
  lora: string | null;
  excludedFolderIds: readonly string[];
}

const emptyCounts = (): KindCounts => ({ image: 0, video: 0 });

function sortedFacets(counts: Map<string, number>, selected: string | null) {
  if (selected !== null && !counts.has(selected)) counts.set(selected, 0);
  return [...counts]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'en', { numeric: true, sensitivity: 'base' }))
    .slice(0, MAX_FACETS);
}

export async function summarizeView(env: Env, options: SummaryOptions): Promise<SummaryResponse> {
  const scope = await resolveViewScope(env, options.folderId, options.recursive, options.excludedFolderIds);
  const [{ files, truncated }, filter] = await Promise.all([
    scanScopeMedia(env, scope),
    loadGenerationFilter(env, scope, options.model, options.lora),
  ]);
  const terms = searchTerms(options.search);
  const counts = { scope: emptyCounts(), starred: emptyCounts(), matching: emptyCounts() };
  const models = new Map<string, number>();
  const loras = new Map<string, number>();
  const pending = new Set<string>();

  for (const file of files) {
    const kind = mediaKindOf(file.mimeType);
    if (!kind) continue;
    counts.scope[kind]++;
    if (file.starred) counts.starred[kind]++;

    const folderId = folderOf(file, scope.set);
    const status = resolveIndexed(file.name, folderId ? filter.catalog.byFolder.get(folderId) : undefined, filter.entries);
    if (status.state === 'pending') pending.add(status.json.id);

    const passesOthers =
      (options.type === 'all' || options.type === kind) &&
      (!options.starred || file.starred) &&
      nameMatches(file.name, terms);
    if (!passesOthers) continue;

    const model = status.state === 'ok' ? (status.entry.m ?? null) : null;
    const fileLoras = status.state === 'ok' ? (status.entry.l ?? []) : [];
    const modelOk = options.model === null || model === options.model;
    const loraOk = options.lora === null || fileLoras.includes(options.lora);
    // Each list counts what picking that entry would show, given the other list's choice.
    if (loraOk && model) models.set(model, (models.get(model) ?? 0) + 1);
    if (modelOk) for (const name of fileLoras) loras.set(name, (loras.get(name) ?? 0) + 1);
    if (modelOk && loraOk) counts.matching[kind]++;
  }

  return {
    counts,
    truncated: truncated || filter.catalog.truncated,
    models: sortedFacets(models, options.model),
    loras: sortedFacets(loras, options.lora),
    pendingMetadata: pending.size,
  };
}

/* -------------------------------------------------------------------------------------------- */
/* Scan: read unread sidecars, a batch at a time                                                 */
/* -------------------------------------------------------------------------------------------- */

/**
 * Reads up to SCAN_BATCH unread JSON sidecars of files anywhere under the root, the ones in the
 * given view first. Call repeatedly until `remaining` is 0.
 */
export async function scanGenerationMetadata(
  env: Env,
  focus: { folderId: string | null; recursive: boolean },
): Promise<GenerationScanResponse> {
  const root = await resolveViewScope(env, null, true, []);
  const focusSet = focus.folderId ? (await resolveViewScope(env, focus.folderId, focus.recursive, [])).set : null;
  const [{ files }, catalog, entries] = await Promise.all([
    scanScopeMedia(env, root),
    getJsonCatalog(env, root.tree),
    readGenerationIndex(env),
  ]);

  const focused: JsonFileRef[] = [];
  const others: JsonFileRef[] = [];
  const seen = new Set<string>();
  for (const file of files) {
    const folderId = folderOf(file, root.set);
    const status = resolveIndexed(file.name, folderId ? catalog.byFolder.get(folderId) : undefined, entries);
    if (status.state !== 'pending' || seen.has(status.json.id)) continue;
    seen.add(status.json.id);
    (focusSet && folderId && focusSet.has(folderId) ? focused : others).push(status.json);
  }
  const queue = [...focused, ...others];
  if (queue.length === 0) return { indexed: 0, remaining: 0 };

  const additions = await indexFiles(env, queue.slice(0, SCAN_BATCH));
  let liveIds: Set<string> | null = null;
  if (!catalog.truncated) {
    liveIds = new Set();
    for (const folder of catalog.byFolder.values()) for (const ref of folder.values()) liveIds.add(ref.id);
  }
  await saveEntries(env, additions, liveIds);
  return { indexed: additions.size, remaining: Math.max(0, queue.length - additions.size) };
}
