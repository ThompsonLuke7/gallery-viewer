export type * from '../shared/types';

import type { MediaTypeFilter, SortKey } from '../shared/types';

export interface MediaQuery {
  folderId: string | null;
  recursive: boolean;
  sort: SortKey;
  search: string;
  type: MediaTypeFilter;
  starredOnly: boolean;
}
