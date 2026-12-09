import { FALLBACK_TYPE, TYPES_BY_EXTENSION, type FileType } from './file-types.gen.ts'
export { FOLDER_TYPE } from './file-types.gen.ts'

/** Match Go path.Ext: the final dot of the final segment, including dotfiles. */
export function fileTypeForPath(path: string): FileType {
  const name = path.slice(path.lastIndexOf('/') + 1)
  const dot = name.lastIndexOf('.')
  const ext = dot < 0 ? '' : name.slice(dot).toLowerCase()
  return Object.hasOwn(TYPES_BY_EXTENSION, ext) ? TYPES_BY_EXTENSION[ext]! : FALLBACK_TYPE
}
