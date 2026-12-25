export interface CachedEntry<T> {
  etag: string
  data: T
}

export async function fetchRevalidated<T>(
  url: string,
  prev?: CachedEntry<T>,
): Promise<CachedEntry<T>> {
  const headers: Record<string, string> = {}
  if (prev?.etag) headers['If-None-Match'] = prev.etag

  const response = await fetch(url, { headers })
  if (response.status === 304 && prev) return prev
  if (!response.ok) throw new Error(`Request failed: ${response.status}`)

  const etag = response.headers.get('ETag') ?? ''
  const data = (await response.json()) as T
  return { etag, data }
}
