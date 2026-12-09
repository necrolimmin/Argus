import type { Folder } from "../api/types";

export interface FolderNode extends Folder {
  children: FolderNode[];
  depth: number;
}

/**
 * The folders as a tree. Folders whose parent is not in the list (a viewer
 * sees only some) become roots.
 */
export function folderTree(folders: Folder[]): FolderNode[] {
  const byId = new Map<string, FolderNode>();
  folders.forEach((f) => byId.set(f.id, { ...f, children: [], depth: 0 }));
  const roots: FolderNode[] = [];
  byId.forEach((node) => {
    const parent = node.parent_id ? byId.get(node.parent_id) : undefined;
    if (parent) parent.children.push(node);
    else roots.push(node);
  });
  const sort = (nodes: FolderNode[], depth: number) => {
    nodes.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    nodes.forEach((n) => {
      n.depth = depth;
      sort(n.children, depth + 1);
    });
  };
  sort(roots, 0);
  return roots;
}

/** Depth-first list, for selects. */
export function flattenFolders(nodes: FolderNode[]): FolderNode[] {
  return nodes.flatMap((n) => [n, ...flattenFolders(n.children)]);
}

/** The ids of a folder and every folder below it. */
export function folderSubtree(node: FolderNode): string[] {
  return [node.id, ...node.children.flatMap(folderSubtree)];
}

/** "Gates / North": the folder's name with the folders above it. */
export function folderPath(folders: Folder[], id: string | null): string {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const names: string[] = [];
  let cur = id ? byId.get(id) : undefined;
  while (cur) {
    names.unshift(cur.name);
    cur = cur.parent_id ? byId.get(cur.parent_id) : undefined;
  }
  return names.join(" / ");
}
