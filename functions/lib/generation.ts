// Generation metadata written by the Colab studio next to its outputs, and how a picture or video
// is paired with it. Pure functions only: no Drive or KV access here.
//
// The studio writes two layouts:
//   - image jobs: `image_01_seed42.png` + `image_01_seed42.json` (one sidecar per picture)
//   - video jobs: a folder with `video.mp4`, `video_30fps.mp4`, `opening_frame.png`, upscales…
//     and one `metadata.json` describing the whole job
// Both hold { request: { preset, prompt, negative_prompt, loras: [{ name, strength, … }], … },
// settings: { steps, guidance, width, height, … }, … }.

import type { GenerationInfo, GenerationLora, GenerationParam } from '../../shared/types';

/** A JSON file in a gallery folder, as listed by Drive. */
export interface JsonFileRef {
  id: string;
  name: string;
  modifiedTime: string;
  size: number;
}

/** Lower-cased file name → file, for one folder. */
export type FolderJson = ReadonlyMap<string, JsonFileRef>;

/** What the index remembers about one JSON file. */
export interface IndexEntry {
  /** modifiedTime of the version that was read. */
  t: string;
  /** 1 = generation metadata, 0 = some other JSON (skipped when pairing). */
  g: 0 | 1;
  /** Model (preset) name. */
  m?: string;
  /** LoRA names. */
  l?: string[];
}

export type GenerationStatus =
  | { state: 'none' }
  /** The JSON that decides it hasn't been read (or changed since). */
  | { state: 'pending'; json: JsonFileRef }
  | { state: 'ok'; json: JsonFileRef; entry: IndexEntry };

/** Sidecars bigger than this aren't generation metadata (the studio's are a few KB). */
export const MAX_SIDECAR_BYTES = 512 * 1024;
const FOLDER_METADATA = 'metadata.json';
/** Characters that may follow a sidecar's name in a derived file: image_01_seed42_upscaled.png */
const NAME_BOUNDARY = new Set(['_', '-', '.', ' ']);

function stripExtension(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

/**
 * JSON files that may describe `mediaName`, best first:
 *   1. same name: image_01_seed42.png → image_01_seed42.json
 *   2. a derived file's source: image_01_seed42_upscaled_2048.png → image_01_seed42.json,
 *      video_30fps.mp4 → video.json
 *   3. the job folder's metadata.json (video jobs)
 * Callers take the first one that turns out to be generation metadata.
 */
export function sidecarCandidates(mediaName: string, folderJson: FolderJson | undefined): JsonFileRef[] {
  if (!folderJson || folderJson.size === 0) return [];
  const stem = stripExtension(mediaName.toLowerCase());
  const out: JsonFileRef[] = [];

  const exact = exactSidecar(mediaName, folderJson);
  if (exact) out.push(exact);

  let source: JsonFileRef | null = null;
  let sourceLength = 0;
  for (const [name, ref] of folderJson) {
    const jsonStem = name.slice(0, -'.json'.length);
    if (
      jsonStem.length > sourceLength &&
      jsonStem.length < stem.length &&
      stem.startsWith(jsonStem) &&
      NAME_BOUNDARY.has(stem[jsonStem.length])
    ) {
      source = ref;
      sourceLength = jsonStem.length;
    }
  }
  if (source && source !== exact) out.push(source);

  const folderMetadata = folderJson.get(FOLDER_METADATA);
  if (folderMetadata && !out.includes(folderMetadata)) out.push(folderMetadata);
  return out;
}

/** The JSON file with the same name as `mediaName` (image_01.png → image_01.json), if any. */
function exactSidecar(mediaName: string, folderJson: FolderJson): JsonFileRef | undefined {
  const lowerName = mediaName.toLowerCase();
  return folderJson.get(`${stripExtension(lowerName)}.json`) ?? folderJson.get(`${lowerName}.json`);
}

/** True when `json` is a folder-wide metadata.json rather than this file's own sidecar. */
export function isSharedSidecar(json: Pick<JsonFileRef, 'name'>): boolean {
  return json.name.toLowerCase() === FOLDER_METADATA;
}

/** Pairs a file with its indexed metadata. */
export function resolveIndexed(
  mediaName: string,
  folderJson: FolderJson | undefined,
  entries: ReadonlyMap<string, IndexEntry>,
): GenerationStatus {
  for (const json of sidecarCandidates(mediaName, folderJson)) {
    const entry = entries.get(json.id);
    if (!entry || entry.t !== json.modifiedTime) return { state: 'pending', json };
    if (entry.g === 1) return { state: 'ok', json, entry };
  }
  return { state: 'none' };
}

/* -------------------------------------------------------------------------------------------- */
/* Deleting                                                                                      */
/* -------------------------------------------------------------------------------------------- */

/** One folder's state, for working out which JSON files a delete leaves behind. */
export interface FolderSnapshot {
  /** The folder's JSON files that aren't trashed. */
  json: FolderJson;
  /** Names of the folder's pictures and videos that stay. */
  keptMedia: readonly string[];
}

/**
 * The JSON file that goes with `mediaName` when it is deleted: a same-name JSON whatever it holds,
 * else the first other candidate not known to be some unrelated JSON (an unread one counts).
 */
export function ownSidecar(
  mediaName: string,
  folderJson: FolderJson | undefined,
  entries: ReadonlyMap<string, IndexEntry>,
): JsonFileRef | null {
  if (!folderJson || folderJson.size === 0) return null;
  const exact = exactSidecar(mediaName, folderJson);
  if (exact) return exact;
  for (const json of sidecarCandidates(mediaName, folderJson)) {
    const entry = entries.get(json.id);
    if (entry && entry.t === json.modifiedTime && entry.g === 0) continue;
    return json;
  }
  return null;
}

/**
 * JSON files that deleting `deleted` leaves without a picture or video, keyed by the deleted file
 * each belonged to. A JSON file stays while any kept file in its folder could still use it: an
 * upscale keeps its source's sidecar, and a video job's metadata.json goes with the job's last file.
 */
export function orphanedSidecars(
  deleted: ReadonlyArray<{ id: string; name: string; folderId: string }>,
  folders: ReadonlyMap<string, FolderSnapshot>,
  entries: ReadonlyMap<string, IndexEntry>,
): Map<string, JsonFileRef> {
  const out = new Map<string, JsonFileRef>();
  const claimed = new Set<string>();
  const inUse = new Map<string, Set<string>>();
  for (const file of deleted) {
    const folder = folders.get(file.folderId);
    if (!folder) continue;
    const json = ownSidecar(file.name, folder.json, entries);
    if (!json || claimed.has(json.id)) continue;
    let used = inUse.get(file.folderId);
    if (!used) {
      used = new Set();
      for (const name of folder.keptMedia) {
        for (const candidate of sidecarCandidates(name, folder.json)) used.add(candidate.id);
      }
      inUse.set(file.folderId, used);
    }
    if (used.has(json.id)) continue;
    claimed.add(json.id);
    out.set(file.id, json);
  }
  return out;
}

/* -------------------------------------------------------------------------------------------- */
/* Parsing                                                                                       */
/* -------------------------------------------------------------------------------------------- */

type JsonObject = Record<string, unknown>;

const MAX_TEXT_LENGTH = 20_000;
const MAX_NAME_LENGTH = 200;
const MAX_LORAS = 40;

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown, max = MAX_TEXT_LENGTH): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : null;
}

function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function positive(value: unknown): number | null {
  const n = finite(value);
  return n !== null && n > 0 ? n : null;
}

/** "civitai:123/456" stays as is; "loras/Detail Tweaker.safetensors" → "Detail Tweaker". */
function nameFromFile(file: string | null): string | null {
  if (!file) return null;
  if (/^civitai:/i.test(file)) return file;
  const base = file.split(/::|[\\/]/).pop() ?? file;
  return stripExtension(base) || null;
}

function readLoras(value: unknown): GenerationLora[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: GenerationLora[] = [];
  for (const entry of value) {
    if (out.length >= MAX_LORAS) break;
    let name: string | null;
    let strength: number | null = null;
    if (typeof entry === 'string') {
      name = nameFromFile(text(entry, MAX_NAME_LENGTH));
    } else if (isObject(entry)) {
      name =
        text(entry.name, MAX_NAME_LENGTH) ??
        nameFromFile(text(entry.file ?? entry.high ?? entry.low ?? entry.path, MAX_NAME_LENGTH));
      strength = finite(entry.strength) ?? finite(entry.weight);
    } else {
      continue;
    }
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push({ name, strength });
  }
  return out;
}

function formatNumber(n: number): string {
  return Number.isInteger(n) ? String(n) : String(Number(n.toFixed(3)));
}

function formatSeconds(seconds: number): string {
  if (seconds < 90) return `${seconds.toFixed(1)} s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes} min ${Math.round(seconds - minutes * 60)} s`;
}

/** Ignores the studio's "use the preset's value" placeholders. */
function meaningful(value: string | null): string | null {
  return value && !/^preset default$/i.test(value) ? value : null;
}

function checkpointOf(raw: JsonObject): string | null {
  const checkpoint = raw.checkpoint;
  if (typeof checkpoint === 'string') return text(checkpoint, MAX_NAME_LENGTH);
  if (isObject(checkpoint)) {
    const high = isObject(checkpoint.high) ? checkpoint.high : null;
    const file = text(checkpoint.file, MAX_NAME_LENGTH) ?? text(high?.file, MAX_NAME_LENGTH);
    if (file) return nameFromFile(file);
  }
  return text(raw.source, MAX_NAME_LENGTH) ?? text(raw.model_repo, MAX_NAME_LENGTH);
}

/**
 * Reads the studio's JSON (and similar shapes: settings at the top level, `model` instead of
 * `preset`). Returns null for JSON that isn't generation metadata (run state, narration, …).
 */
export function parseGeneration(raw: unknown): GenerationInfo | null {
  if (!isObject(raw)) return null;
  const request = isObject(raw.request) ? raw.request : raw;
  const settings = isObject(raw.settings) ? raw.settings : {};
  const lightning = isObject(raw.lightning) ? raw.lightning : {};

  const prompt = text(request.prompt) ?? text(raw.prompt) ?? text(settings.prompt);
  const model =
    text(request.preset, MAX_NAME_LENGTH) ??
    text(raw.preset, MAX_NAME_LENGTH) ??
    text(request.model, MAX_NAME_LENGTH) ??
    (typeof raw.model === 'string' ? text(raw.model, MAX_NAME_LENGTH) : null);
  if (!prompt && !model) return null;

  const loras = readLoras(request.loras ?? raw.loras ?? raw.additional_wan_loras);
  const negativePrompt = text(request.negative_prompt) ?? text(raw.negative_prompt);

  const params: GenerationParam[] = [];
  const add = (label: string, value: string | null) => {
    if (value) params.push({ label, value });
  };

  const width = positive(settings.width) ?? positive(request.width);
  const height = positive(settings.height) ?? positive(request.height);
  const seed = finite(raw.seed) ?? finite(settings.seed) ?? finite(request.seed);
  const steps = positive(settings.steps) ?? positive(request.steps);
  // The request's guidance is -1 for "preset default"; settings hold the value actually used.
  const requestGuidance = finite(request.guidance);
  const guidance = finite(settings.guidance) ?? (requestGuidance !== null && requestGuidance >= 0 ? requestGuidance : null);
  const strength = finite(settings.strength);
  const frames = positive(settings.num_frames) ?? positive(request.frames);
  const fps = positive(settings.fps);
  const referenceImages = positive(request.reference_images);
  const seconds = positive(raw.seconds) ?? positive(raw.generation_and_export_seconds) ?? positive(raw.diffusion_seconds);

  add('Mode', text(settings.mode, 80) ?? text(request.mode, 80) ?? text(raw.input_mode, 80));
  add('Seed', seed !== null ? String(seed) : null);
  add('Size', width && height ? `${width} × ${height}` : null);
  add('Steps', steps !== null ? formatNumber(steps) : null);
  add('Guidance', guidance !== null ? formatNumber(guidance) : null);
  add('Scheduler', meaningful(text(settings.scheduler, 80) ?? text(request.scheduler, 80)));
  add('Sampler', meaningful(text(request.sampler, 80) ?? text(lightning.sampler, 80)));
  add('Strength', strength !== null ? formatNumber(strength) : null);
  add('Frames', frames !== null ? `${frames}${fps ? ` at ${formatNumber(fps)} fps` : ''}` : null);
  add('Quality', text(request.quality, 80));
  add('Aspect', text(request.aspect, 80));
  add('Text encoder', meaningful(text(request.text_encoder, 80)));
  add('Reference images', referenceImages !== null ? String(referenceImages) : null);
  add('Generation time', seconds !== null ? formatSeconds(seconds) : null);
  add('GPU', text(raw.gpu, 80));

  return {
    model,
    checkpoint: checkpointOf(raw),
    loras,
    prompt,
    negativePrompt,
    params,
    finishedAt: text(raw.finished_at, 64),
  };
}

/** Parses JSON written by Python, which may contain NaN / Infinity. */
export function parseJsonText(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    try {
      return JSON.parse(body.replace(/-?\bInfinity\b|\bNaN\b/g, 'null'));
    } catch {
      return undefined;
    }
  }
}
