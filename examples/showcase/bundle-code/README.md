# Cache Middleware Sample

A compact multi-language folder published to demonstrate redrop's `--browse-files` code browser:

- [`server.go`](server.go) sets strong `ETag` headers and answers conditional `If-None-Match` requests with `304 Not Modified`.
- [`client.ts`](client.ts) wraps `fetch` with in-memory revalidation.
- [`schema.sql`](schema.sql) stores cached summary snapshots with a strict TTL check constraint.

Try clicking any file in the tree and selecting a line range to create a `#L` deep link.
