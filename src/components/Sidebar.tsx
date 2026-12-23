import { useMemo } from 'react';
import type { ApiError } from '../lib/api';
import type { FolderInfo, FoldersResponse } from '../types';
import { AlertIcon, ChevronRightIcon, EyeIcon, EyeOffIcon, FolderIcon, LibraryIcon, StarIcon } from './Icons';
import { SidebarResizer } from './SidebarResizer';

interface TreeNode {
  folder: FolderInfo;
  children: TreeNode[];
}

function buildTree(folders: FolderInfo[]): TreeNode | null {
  const nodes = new Map<string, TreeNode>(folders.map((folder) => [folder.id, { folder, children: [] }]));
  let root: TreeNode | null = null;
  // The API returns folders depth-first and sorted, so pushing in order preserves sorting.
  for (const folder of folders) {
    const node = nodes.get(folder.id);
    if (!node) continue;
    if (folder.parentId === null) root = node;
    else nodes.get(folder.parentId)?.children.push(node);
  }
  return root;
}

interface SidebarProps {
  folders: FoldersResponse | null;
  loading: boolean;
  error: ApiError | null;
  selectedId: string | null;
  starredOnly: boolean;
  onSelect: (id: string | null) => void;
  onSelectStarred: () => void;
  /** Folders whose expansion differs from the default (root expanded, everything else collapsed). */
  toggled: ReadonlySet<string>;
  onToggle: (id: string) => void;
  recursive: boolean;
  onRecursiveChange: (value: boolean) => void;
  excluded: ReadonlySet<string>;
  /** False when the server can't store settings (no KV binding). */
  canExclude: boolean;
  onExcludedChange: (id: string, excluded: boolean) => void;
  /** Width in px (desktop); the drag handle reports changes through onWidthChange. */
  width: number;
  onWidthChange: (width: number) => void;
  className?: string;
}

export function Sidebar({
  folders,
  loading,
  error,
  selectedId,
  starredOnly,
  onSelect,
  onSelectStarred,
  toggled,
  onToggle,
  recursive,
  onRecursiveChange,
  excluded,
  canExclude,
  onExcludedChange,
  width,
  onWidthChange,
  className = '',
}: SidebarProps) {
  const tree = useMemo(() => (folders ? buildTree(folders.folders) : null), [folders]);
  const folderCount = folders ? folders.folders.length - 1 : 0;
  const hiddenCount = folders ? folders.folders.filter((f) => excluded.has(f.id)).length : 0;
  const allActive = selectedId === null && !starredOnly;
  const starredActive = selectedId === null && starredOnly;

  return (
    <aside className={`sidebar ${className}`} aria-label="Folders">
      <nav className="sidebar-nav">
        <button
          type="button"
          className={`nav-item${allActive ? ' is-active' : ''}`}
          onClick={() => onSelect(null)}
          aria-current={allActive ? 'page' : undefined}
        >
          <LibraryIcon size={18} />
          <span>All media</span>
        </button>
        <button
          type="button"
          className={`nav-item${starredActive ? ' is-active' : ''}`}
          onClick={onSelectStarred}
          aria-current={starredActive ? 'page' : undefined}
        >
          <StarIcon size={18} />
          <span>Starred</span>
        </button>

        <div className="sidebar-heading">
          <span>Folders</span>
          {folderCount > 0 && (
            <span className="sidebar-count">
              {hiddenCount > 0 && <span title="Hidden from All media and Starred">{hiddenCount} hidden · </span>}
              {folderCount}
            </span>
          )}
        </div>

        {loading && !folders && (
          <div className="sidebar-placeholder">
            {[70, 55, 62, 48].map((w, i) => (
              <span key={i} className="skeleton-line" style={{ width: `${w}%` }} />
            ))}
          </div>
        )}
        {error && !folders && (
          <div className="sidebar-error" role="alert">
            <AlertIcon size={16} />
            <span>{error.message}</span>
          </div>
        )}
        {tree && (
          <ul className="tree" role="tree">
            <FolderBranch
              node={tree}
              selectedId={selectedId}
              onSelect={onSelect}
              toggled={toggled}
              onToggle={onToggle}
              excluded={excluded}
              hiddenByAncestor={false}
              canExclude={canExclude}
              onExcludedChange={onExcludedChange}
            />
          </ul>
        )}
      </nav>

      <label className="sidebar-option">
        <input type="checkbox" checked={recursive} onChange={(e) => onRecursiveChange(e.target.checked)} />
        <span className="switch" aria-hidden="true" />
        <span>Include subfolders</span>
      </label>

      <SidebarResizer width={width} onChange={onWidthChange} />
    </aside>
  );
}

interface FolderBranchProps {
  node: TreeNode;
  selectedId: string | null;
  onSelect: (id: string) => void;
  toggled: ReadonlySet<string>;
  onToggle: (id: string) => void;
  excluded: ReadonlySet<string>;
  hiddenByAncestor: boolean;
  canExclude: boolean;
  onExcludedChange: (id: string, excluded: boolean) => void;
}

function FolderBranch({
  node,
  selectedId,
  onSelect,
  toggled,
  onToggle,
  excluded,
  hiddenByAncestor,
  canExclude,
  onExcludedChange,
}: FolderBranchProps) {
  const { folder, children } = node;
  const isRoot = folder.parentId === null;
  const expanded = isRoot ? !toggled.has(folder.id) : toggled.has(folder.id);
  const hasChildren = children.length > 0;
  const selected = selectedId === folder.id;
  const isExcluded = excluded.has(folder.id);

  const rowClasses = ['tree-row'];
  if (selected) rowClasses.push('is-active');
  if (isExcluded) rowClasses.push('is-excluded');
  else if (hiddenByAncestor) rowClasses.push('is-excluded-inherited');

  const hideLabel = isExcluded ? `Show ${folder.name} in All media` : `Hide ${folder.name} from All media`;
  const hideTitle = !canExclude
    ? 'Hiding folders needs the GALLERY_KV binding (see README)'
    : isExcluded
      ? 'Hidden from All media, Starred and parent folders. Click to show again.'
      : hiddenByAncestor
        ? 'Already hidden because a parent folder is hidden'
        : 'Hide this folder (and its subfolders) from All media, Starred and parent folders';

  return (
    <li role="treeitem" aria-expanded={hasChildren ? expanded : undefined} aria-selected={selected}>
      <div className={rowClasses.join(' ')} style={{ paddingLeft: 6 + folder.depth * 14 }}>
        {hasChildren ? (
          <button
            type="button"
            className={`tree-toggle${expanded ? ' is-open' : ''}`}
            onClick={() => onToggle(folder.id)}
            aria-label={expanded ? `Collapse ${folder.name}` : `Expand ${folder.name}`}
          >
            <ChevronRightIcon size={14} />
          </button>
        ) : (
          <span className="tree-toggle-spacer" />
        )}
        <button type="button" className="tree-label" onClick={() => onSelect(folder.id)} title={folder.path}>
          <FolderIcon size={16} />
          <span>{folder.name}</span>
        </button>
        {!isRoot && (
          <button
            type="button"
            className={`tree-exclude${isExcluded ? ' is-on' : ''}`}
            onClick={() => onExcludedChange(folder.id, !isExcluded)}
            disabled={!canExclude}
            aria-label={hideLabel}
            aria-pressed={isExcluded}
            title={hideTitle}
          >
            {isExcluded ? <EyeOffIcon size={15} /> : <EyeIcon size={15} />}
          </button>
        )}
      </div>
      {hasChildren && expanded && (
        <ul role="group">
          {children.map((child) => (
            <FolderBranch
              key={child.folder.id}
              node={child}
              selectedId={selectedId}
              onSelect={onSelect}
              toggled={toggled}
              onToggle={onToggle}
              excluded={excluded}
              hiddenByAncestor={hiddenByAncestor || isExcluded}
              canExclude={canExclude}
              onExcludedChange={onExcludedChange}
            />
          ))}
        </ul>
      )}
    </li>
  );
}
