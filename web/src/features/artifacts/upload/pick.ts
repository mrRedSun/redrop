import { skipEntry } from './skip-rules'
import type { Picked, PickedFile } from './selection'

/**
 * Lists what the user dropped or chose, with paths relative to the pick.
 * Nothing is read here, only listed. A dropped folder's skipped directories
 * (node_modules, .git, secret folders) are not entered at all.
 */

/** The subset of the File and Directory Entries API used here (browsers expose it on DataTransferItem). */
export interface Entry {
  readonly name: string
  readonly isFile: boolean
  readonly isDirectory: boolean
}
interface FileEntry extends Entry {
  file(success: (file: File) => void, failure: (error: unknown) => void): void
}
interface DirectoryEntry extends Entry {
  createReader(): { readEntries(success: (entries: Entry[]) => void, failure: (error: unknown) => void): void }
}

const fileOf = (entry: FileEntry) => new Promise<File>((resolve, reject) => entry.file(resolve, reject))

async function childrenOf(entry: DirectoryEntry): Promise<Entry[]> {
  const reader = entry.createReader()
  const all: Entry[] = []
  // readEntries returns batches (about 100 at a time in Chromium) until an empty one.
  for (;;) {
    const batch = await new Promise<Entry[]>((resolve, reject) => reader.readEntries(resolve, reject))
    if (batch.length === 0) return all
    all.push(...batch)
  }
}

/** Walks dropped entries. `path` is relative to the drop, so a dropped folder's name comes first. */
export async function fromEntries(entries: ReadonlyArray<Entry>): Promise<Picked> {
  const files: PickedFile[] = []
  const skippedDirs: string[] = []
  const walk = async (entry: Entry, path: string, depth: number): Promise<void> => {
    if (entry.isFile) {
      files.push({ path, file: await fileOf(entry as FileEntry) })
    } else if (entry.isDirectory) {
      // The picked folder itself is checked by plan(); below it, skip as the CLI's walk does.
      if (depth > 0 && skipEntry(path.slice(path.indexOf('/') + 1), true).skip) {
        skippedDirs.push(path)
        return
      }
      if (depth >= 64) throw new Error(`${path}: folders are nested more than 64 deep`)
      for (const child of await childrenOf(entry as DirectoryEntry)) await walk(child, `${path}/${child.name}`, depth + 1)
    }
  }
  for (const entry of entries) await walk(entry, entry.name, 0)
  return { roots: entries.map((e) => e.name), files, skippedDirs }
}

/**
 * Entries of a drop. Must run synchronously inside the drop event: the
 * browser empties the DataTransfer afterwards. Falls back to plain files
 * when entries are unavailable.
 */
export function entriesOf(data: DataTransfer): Entry[] | File[] {
  const items = [...data.items].filter((i) => i.kind === 'file')
  const entries = items.map((i) => i.webkitGetAsEntry?.() as Entry | null | undefined)
  if (entries.length > 0 && entries.every((e) => e != null)) return entries as Entry[]
  return [...data.files]
}

/** Files from a file input. Folder inputs (`webkitdirectory`) carry each file's path under the chosen folder. */
export function fromFiles(list: ReadonlyArray<File>): Picked {
  const files = list.map((file) => ({ path: file.webkitRelativePath || file.name, file }))
  const roots = [...new Set(files.map((f) => f.path.split('/')[0]))]
  return { roots, files, skippedDirs: [] }
}

/** Whether this browser can choose a whole folder (not iOS Safari, for one). */
export const canPickFolders = (): boolean => typeof HTMLInputElement !== 'undefined' && 'webkitdirectory' in HTMLInputElement.prototype
