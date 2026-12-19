// One encrypted version's files, read in the page (DESIGN.md "Encrypted code
// browser"). The viewer reads its manifest and the file artifact's download
// through it, and the encrypted code browser reads its listing and sources.
// It holds the CryptoKey; its callers get this interface, never the key.
//
// Security invariants:
// * Every request names an object only by the version number and its opaque
//   name (/__redrop/v/<N>/<object>). No path, file name or type leaves the
//   page, and the manifest's object names never leave this module.
// * No byte is released before it is authenticated. Objects up to
//   BUFFER_LIMIT are decrypted whole first; a larger one streams one
//   authenticated segment at a time and ends with an error at the first
//   damaged or missing one. Every object is bound to its artifact, version
//   and path, so a swapped object fails like a tampered one.
// * Nothing outlives the server's decision: listing() fetches and
//   authenticates the manifest again on every call, and read() fetches the
//   object again, through the same gates, so revocation, expiry and older
//   versions being closed stop every later step.
import { BUFFER_LIMIT, fileBinding, manifestBinding, openBytes, openStream, type Binding } from './decrypt.ts'
import { fail, httpFailure } from './failure.ts'
import { parseManifest, type Manifest, type ManifestKind } from './manifest.ts'
import { versionURL } from './protocol.ts'

// A file as the manifest lists it, without its object name.
export interface SnapshotFile {
  readonly path: string
  readonly type: string // the content type the CLI chose
  readonly size: number // plaintext bytes
}

export interface SnapshotListing {
  readonly kind: ManifestKind
  readonly title: string
  readonly entry: string // the start page, or "" for a bundle without one
  readonly files: readonly SnapshotFile[]
}

export interface EncryptedSnapshot {
  readonly version: number
  // listing fetches and authenticates the version's manifest.
  listing(signal?: AbortSignal): Promise<SnapshotListing>
  // read returns a file of the last listing as authenticated plaintext. A
  // path the last listing does not hold fails as "gone".
  read(path: string, signal?: AbortSignal): Promise<ReadableStream<Uint8Array>>
}

export type ObjectFetch = (url: string, init: RequestInit) => Promise<Response>

export interface SnapshotOptions {
  fetch: ObjectFetch
  key: CryptoKey
  artifact: string
  version: number
}

// openSnapshot reads version o.version of the artifact with o.key. It
// fetches nothing until a method is called.
export function openSnapshot(o: SnapshotOptions): EncryptedSnapshot {
  let manifest: Manifest | null = null
  const object = async (name: string, signal?: AbortSignal): Promise<Response> => {
    const res = await o.fetch(versionURL(o.version, name), { credentials: 'same-origin', cache: 'no-store', signal })
    if (!res.ok) throw httpFailure(res.status)
    return res
  }
  const whole = async (res: Response, b: Binding) => openBytes(new Uint8Array(await res.arrayBuffer()), o.key, b)
  return {
    version: o.version,
    async listing(signal) {
      const m = parseManifest(await whole(await object('manifest', signal), manifestBinding(o.artifact, o.version)))
      manifest = m
      return { kind: m.kind, title: m.title, entry: m.entry, files: m.files.map(f => ({ path: f.path, type: f.type, size: f.size })) }
    },
    async read(path, signal) {
      const file = manifest?.byPath[path]
      if (!file) throw fail('gone')
      const res = await object(file.object, signal)
      const binding = fileBinding(o.artifact, o.version, path)
      if (file.size <= BUFFER_LIMIT) {
        const plain = await whole(res, binding)
        return new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(plain)
            controller.close()
          },
        })
      }
      if (!res.body) throw fail('other')
      return openStream(res.body, o.key, binding)
    },
  }
}
