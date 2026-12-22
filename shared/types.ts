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
  results: Array<{ id: string; ok: boolean; error?: { code: string; message: string } }>;
}

export interface ImagesResponse {
  items: MediaItem[];
  /** Opaque; pass back as `cursor` to fetch the next page. null when there are no more results. */
  nextCursor: string | null;
}

export interface ApiErrorBody {
  error: { code: string; message: string };
}
