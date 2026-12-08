// Package uitest supplies an explicit, tiny build manifest for Go unit fixtures.
// Browser tests use ui.Embedded instead, so mocked bytes cannot mask build drift.
package uitest

import (
	"io/fs"
	"testing/fstest"
)

func FS() fs.FS {
	return fstest.MapFS{
		"manifest.json":            {Data: []byte(`{"version":1,"entries":{"page":"assets/page-12345678.js"},"assets":{"assets/page-12345678.js":{"type":"script","imports":[],"dynamicImports":[],"css":["assets/page-12345678.css"],"workers":[]},"assets/page-12345678.css":{"type":"style","imports":[],"dynamicImports":[],"css":[],"workers":[]}}}`)},
		"assets/page-12345678.js":  {Data: []byte(`document.documentElement.dataset.fixture = "true";`)},
		"assets/page-12345678.css": {Data: []byte(`[data-share-theme][hidden] { display: none }`)},
	}
}
