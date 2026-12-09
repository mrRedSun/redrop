// Shared by the offline generators: write generated files, or with --check
// fail on drift instead of writing.
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

/** The web/ directory; generator inputs and outputs are relative to it. */
export const web = fileURLToPath(new URL('../', import.meta.url))

/** Write each output, or compare it with the file on disk when check is set. */
export async function emit(outputs, check, command) {
  for (const [name, content] of Object.entries(outputs)) {
    const file = path.resolve(web, name)
    if (check) {
      const current = await readFile(file, 'utf8').catch(() => '')
      if (current !== content) throw new Error(`Generated file drift: ${name}. Run ${command}`)
    } else {
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(file, content)
    }
  }
}

/** Read and parse one JSON source under web/. */
export async function readSource(name) {
  return JSON.parse(await readFile(path.join(web, name), 'utf8'))
}

/** True when the importing module is the script node was started with. */
export const isMain = url => Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(url)
