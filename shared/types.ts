// Types shared by the Pages Functions backend (functions/) and the React frontend (src/).
// Type-only module: nothing here may produce runtime code.

export type SortKey = 'newest' | 'oldest' | 'name';
export type MediaKind = 'image' | 'video';
export type MediaTypeFilter = 'all' | MediaKind;

export interface FolderInfo {
  id: string;
  name: string;
  /** null only for the configured root folder. */
  parentId: string | null;
  /** Slash-separated path starting with the root folder's name. */
  path: string;
  /** 0 for the root folder. */
  depth: number;
}

export interface FoldersResponse {
  rootId: string;
  /** Root first, then every descendant folder in depth-first, natural-sorted order. */
  folders: FolderInfo[];
  generatedAt: string;
}

export interface MediaItem {
  id: string;
  name: string;
  mimeType: string;
  kind: MediaKind;
  /** Bytes. */
  size: number | null;
  createdTime: string | null;
  modifiedTime: string | null;
  /** Display dimensions (already swapped for 90°/270° EXIF rotation). */
  width: number | null;
  height: number | null;
  durationMs: number | null;
  folderId: string | null;
  folderPath: string | null;
  md5: string | null;
  description: string | null;
  webViewLink: string | null;
  hasThumbnail: boolean;
  /** Starred in the gallery (stored as the service account's Drive star). */
  starred: boolean;
  camera: string | null;
  takenTime: string | null;
}

export interface SettingsResponse {
  /** Folders hidden (with their subfolders) from All media, Starred and parent-folder views. */
  excludedFolderIds: string[];
  /** False when the server has no KV binding, so settings can't be saved. */
  settingsAvailable: boolean;
  /** False until the owner sign-in for deleting is configured. */
  canDelete: boolean;
}

/** Per-file outcome of a star / trash / restore request. */
export interface BatchResponse {
  results: Array<{
    id: string;
    ok: boolean;
    error?: { code: string; message: string };
    /** Delete only: IDs of JSON sidecars trashed along with this file (restore them on Undo). */
    sidecars?: string[];
  }>;
}

export interface GenerationLora {
  name: string;
  /** null when the file doesn't record one. */
  strength: number | null;
}

export interface GenerationParam {
  label: string;
  value: string;
}

/** Generation settings read from a file's JSON sidecar (or its job folder's metadata.json). */
export interface GenerationInfo {
  /** The preset / model name, e.g. "CyberRealistic Pony v18". */
  model: string | null;
  /** Checkpoint file, Civitai version or Hugging Face repo, when recorded. */
  checkpoint: string | null;
  loras: GenerationLora[];
  prompt: string | null;
  negativePrompt: string | null;
  /** Seed, steps, guidance, size… in display order, already formatted. */
  params: GenerationParam[];
  finishedAt: string | null;
}

/** GET /api/generation/:id */
export interface GenerationResponse {
  generation: GenerationInfo | null;
  source: {
    /** Name of the JSON file the data came from. */
    name: string;
    /** True for a job folder's metadata.json, which describes every file of that job. */
    shared: boolean;
  } | null;
  /** The JSON file as stored, for the "raw" view. */
  raw: unknown;
}

export interface KindCounts {
  image: number;
  video: number;
}

export interface FacetCount {
  name: string;
  count: number;
}

/** GET /api/summary: totals and filter options for a view. */
export interface SummaryResponse {
  counts: {
    /** Everything in the view (folder, subfolders, hidden folders applied), before any filter. */
    scope: KindCounts;
    /** Starred files in the view. */
    starred: KindCounts;
    /** Files that pass every filter: what the gallery shows. */
    matching: KindCounts;
  };
  /** True when the view was too large to count completely; counts are lower bounds. */
  truncated: boolean;
  /** Models in the view, with how many files would match if picked (other filters applied). */
  models: FacetCount[];
  loras: FacetCount[];
  /** JSON files in the view not read yet; POST /api/generation/scan reads them. */
  pendingMetadata: number;
}

/** POST /api/generation/scan */
export interface GenerationScanResponse {
  /** JSON files read by this call. */
  indexed: number;
  /** About how many are still unread. */
  remaining: number;
}

export interface ImagesResponse {
  items: MediaItem[];
  /** Opaque; pass back as `cursor` to fetch the next page. null when there are no more results. */
  nextCursor: string | null;
}

export interface ApiErrorBody {
  error: { code: string; message: string };
}
