// Package uitest supplies an explicit, tiny build manifest for Go unit fixtures.
// Browser tests use ui.Embedded instead, so mocked bytes cannot mask build drift.
package uitest

import (
	"io/fs"
	"testing/fstest"
)

func FS() fs.FS {
	return fstest.MapFS{
		"manifest.json": {Data: []byte(`{"version":1,` +
			`"entries":{"page":"assets/page-12345678.js","frame":"assets/frame-12345678.js","file":"assets/file-12345678.js","encrypted":"assets/encrypted-12345678.js"},` +
			`"assets":{"assets/page-12345678.js":{"type":"script","imports":[],"dynamicImports":[],"css":["assets/page-12345678.css"],"workers":[]},` +
			`"assets/page-12345678.css":{"type":"style","imports":[],"dynamicImports":[],"css":[],"workers":[]},` +
			`"assets/frame-12345678.js":{"type":"script","imports":["assets/panel-12345678.js"],"dynamicImports":[],"css":[],"workers":[]},` +
			`"assets/file-12345678.js":{"type":"script","imports":["assets/panel-12345678.js"],"dynamicImports":["assets/media-12345678.js"],"css":[],"workers":[]},` +
			`"assets/encrypted-12345678.js":{"type":"script","imports":["assets/panel-12345678.js"],"dynamicImports":[],"css":[],"workers":[]},` +
			`"assets/panel-12345678.js":{"type":"script","imports":[],"dynamicImports":[],"css":[],"workers":[]},` +
			`"assets/media-12345678.js":{"type":"script","imports":["assets/panel-12345678.js"],"dynamicImports":[],"css":[],"workers":[]}}}`)},
		"assets/page-12345678.js":      {Data: []byte(`document.documentElement.dataset.fixture = "true";`)},
		"assets/page-12345678.css":     {Data: []byte(`[data-share-theme][hidden] { display: none }`)},
		"assets/frame-12345678.js":     {Data: []byte(`import "./panel-12345678.js";`)},
		"assets/file-12345678.js":      {Data: []byte(`import "./panel-12345678.js";`)},
		"assets/encrypted-12345678.js": {Data: []byte(`import "./panel-12345678.js";`)},
		"assets/panel-12345678.js":     {Data: []byte(`export const panel = true;`)},
		"assets/media-12345678.js":     {Data: []byte(`export const media = true;`)},
		// The end-to-end security scripts, served at stable URLs.
		"security/e2e-sw.js":     {Data: []byte(`self.fixtureWorker = true;`)},
		"security/e2e-intake.js": {Data: []byte(`window.fixtureIntake = true;`)},
		"security/e2e-helper.js": {Data: []byte(`window.fixtureHelper = true;`)},
	}
}
