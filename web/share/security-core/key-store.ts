// The browser's key store (DESIGN.md "Where the key goes in the browser").
// An artifact's origin keeps its key only as a non-extractable CryptoKey in
// IndexedDB, so the viewer's own reloads and the visitor's work for KEY_TTL_MS
// after the full link was last opened. A same-origin script can use such a
// key while it runs, but can't read its bytes.
//
// The format is a compatibility contract with workers and pages already in
// visitors' browsers: database "redrop-e2e", object store "keys", records
// {key: CryptoKey, at: epoch ms} keyed by artifact ID, and INTAKE_KEY for the
// helper's hand-off. Do not change it without a migration.
import { E2EError } from './errors.ts'

const KEY_DB = 'redrop-e2e'
const KEY_STORE = 'keys'
export const KEY_TTL_MS = 12 * 60 * 60 * 1000

// INTAKE_KEY names the key the intake helper stores on an artifact's origin
// until the viewer adopts it for the artifact. Artifact IDs are 16 base32
// characters, so it never collides with one.
export const INTAKE_KEY = 'intake'

export interface KeyStore {
  // put keeps key for name from now on.
  put(name: string, key: CryptoKey, now: number): Promise<void>
  // get returns name's key while it is fresh, else null, and forgets a
  // stale or malformed record.
  get(name: string, now: number): Promise<CryptoKey | null>
  remove(name: string): Promise<void>
}

interface StoredKey {
  key: unknown
  at: unknown
}

const refused = () => new E2EError('storage', 'IndexedDB refused')

// openKeyDB opens the database with its store. The artifact shares this
// origin's IndexedDB and may have made a database of the same name without
// the store; the store is then added in a version upgrade, and an upgrade
// that still lacks it is refused rather than retried forever.
function openKeyDB(idb: IDBFactory, version: number): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let open: IDBOpenDBRequest
    try {
      open = version ? idb.open(KEY_DB, version) : idb.open(KEY_DB)
    } catch {
      reject(new E2EError('storage', 'IndexedDB is not available'))
      return
    }
    open.onupgradeneeded = () => {
      if (!open.result.objectStoreNames.contains(KEY_STORE)) open.result.createObjectStore(KEY_STORE)
    }
    open.onerror = () => reject(refused())
    open.onblocked = () => reject(refused())
    open.onsuccess = () => {
      const db = open.result
      if (db.objectStoreNames.contains(KEY_STORE)) {
        resolve(db)
        return
      }
      const next = db.version + 1
      db.close()
      if (version) {
        reject(refused())
        return
      }
      openKeyDB(idb, next).then(resolve, reject)
    }
  })
}

// transact runs one transaction on the store. run may call set with the
// transaction's result; the promise settles once the transaction completes.
async function transact<T>(
  idb: IDBFactory | undefined,
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore, set: (value: T) => void) => void,
): Promise<T | undefined> {
  if (!idb) throw new E2EError('storage', 'IndexedDB is not available')
  const db = await openKeyDB(idb, 0)
  return new Promise((resolve, reject) => {
    let out: T | undefined
    let tx: IDBTransaction
    try {
      tx = db.transaction(KEY_STORE, mode)
      run(tx.objectStore(KEY_STORE), value => { out = value })
    } catch {
      db.close()
      reject(refused())
      return
    }
    tx.oncomplete = () => {
      db.close()
      resolve(out)
    }
    tx.onerror = () => {
      db.close()
      reject(refused())
    }
    tx.onabort = () => {
      db.close()
      reject(refused())
    }
  })
}

// fresh reports whether a stored record holds a CryptoKey stored within the
// TTL. Key text, or anything else an artifact wrote there, is never a key,
// and a clock that went back makes a record stale.
function fresh(record: unknown, now: number): record is StoredKey & { key: CryptoKey } {
  if (typeof record !== 'object' || record === null) return false
  const { key, at } = record as StoredKey
  return key instanceof CryptoKey && typeof at === 'number' && now >= at && now - at < KEY_TTL_MS
}

// createKeyStore returns the key store over the IndexedDB that indexedDB()
// returns when used; undefined means the browser has none (storage failure).
export function createKeyStore(indexedDB: () => IDBFactory | undefined): KeyStore {
  return {
    async put(name, key, now) {
      const record: StoredKey = { key, at: now }
      await transact(indexedDB(), 'readwrite', store => { store.put(record, name) })
    },
    async get(name, now) {
      const key = await transact<CryptoKey>(indexedDB(), 'readwrite', (store, set) => {
        const request = store.get(name)
        request.onsuccess = () => {
          const record: unknown = request.result
          if (fresh(record, now)) set(record.key)
          else if (record) store.delete(name)
        }
      })
      return key ?? null
    },
    async remove(name) {
      await transact(indexedDB(), 'readwrite', store => { store.delete(name) })
    },
  }
}
