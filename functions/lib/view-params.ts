import type { MediaTypeFilter } from '../../shared/types';
import { HttpError, isValidDriveId } from './http';

const TYPES: readonly MediaTypeFilter[] = ['all', 'image', 'video'];
const MAX_FACET_LENGTH = 200;

/** Filters shared by GET /api/images and GET /api/summary. */
export interface ViewParams {
  folderId: string | null;
  recursive: boolean;
  type: MediaTypeFilter;
  search: string;
  starred: boolean;
  model: string | null;
  lora: string | null;
}

function facet(params: URLSearchParams, name: string): string | null {
  const value = params.get(name)?.trim();
  if (!value) return null;
  if (value.length > MAX_FACET_LENGTH) throw new HttpError(400, `invalid_${name}`, `${name} is too long.`);
  return value;
}

export function readViewParams(params: URLSearchParams): ViewParams {
  const folderId = params.get('folder')?.trim() || null;
  if (folderId && !isValidDriveId(folderId)) {
    throw new HttpError(400, 'invalid_folder', 'Invalid folder ID.');
  }
  const type = (params.get('type') ?? 'all') as MediaTypeFilter;
  if (!TYPES.includes(type)) throw new HttpError(400, 'invalid_type', `type must be one of: ${TYPES.join(', ')}.`);

  return {
    folderId,
    recursive: !['0', 'false', 'no'].includes((params.get('recursive') ?? '1').toLowerCase()),
    type,
    search: (params.get('q') ?? '').trim().slice(0, 200),
    starred: ['1', 'true'].includes((params.get('starred') ?? '').toLowerCase()),
    model: facet(params, 'model'),
    lora: facet(params, 'lora'),
  };
}
