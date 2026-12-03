import { quotePathForShell } from '@shared/fileTree';

/** E13: the drag type of a file or folder dragged from the explorer (its absolute path). */
export const TREE_PATH_TYPE = 'application/x-unimux-path';

/**
 * E13/E11: what dropping onto a terminal pastes: the dropped paths, each quoted for the pane's
 * shell and separated by spaces. Files come from the explorer (TREE_PATH_TYPE) or from Windows
 * File Explorer (`files`, whose paths the preload reads). Null when nothing droppable came.
 */
export function droppedPathsText(
  dt: Pick<DataTransfer, 'types' | 'getData'> & { files: ArrayLike<File> },
  shellName: string | undefined,
  pathForFile: (file: File) => string,
): string | null {
  const paths: string[] = [];
  if (Array.from(dt.types).includes(TREE_PATH_TYPE)) {
    const p = dt.getData(TREE_PATH_TYPE);
    if (p) paths.push(p);
  } else {
    for (const f of Array.from(dt.files)) {
      const p = pathForFile(f);
      if (p) paths.push(p);
    }
  }
  return paths.length > 0 ? paths.map((p) => quotePathForShell(p, shellName)).join(' ') : null;
}

/** Whether a drag carries something a terminal accepts (checked on dragover, before the data is readable). */
export function isFileDrag(dt: Pick<DataTransfer, 'types'>): boolean {
  const types = Array.from(dt.types);
  return types.includes(TREE_PATH_TYPE) || types.includes('Files');
}
