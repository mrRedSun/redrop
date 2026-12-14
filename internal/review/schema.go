package review

import _ "embed"

// Schema is guide.json's JSON Schema (draft 2020-12): closed objects, enums,
// patterns, limits and required members. It checks structure only; Check
// also binds the guide to its diff. `redrop review schema` prints it.
//
//go:embed guide.schema.json
var Schema []byte
