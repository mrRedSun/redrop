// Package uitest supplies an explicit, tiny build manifest for Go unit fixtures.
// Browser tests use ui.Embedded instead, so mocked bytes cannot mask build drift.
package uitest

import (
	"io/fs"
	"testing/fstest"
)

func FS() fs.FS {
	return fstest.MapFS{
		"manifest.json": {Data: []byte(`{"version":2,` +
			`"entries":{"page":"assets/page-12345678.js","frame":"assets/frame-12345678.js","file":"assets/file-12345678.js","browse":"assets/browse-12345678.js"},` +
			`"workers":{"highlight":"assets/highlight-worker-12345678.js","markdown":"assets/markdown-worker-12345678.js"},` +
			`"assets":{"assets/page-12345678.js":{"type":"script","imports":[],"dynamicImports":[],"css":["assets/page-12345678.css"],"workers":[]},` +
			`"assets/page-12345678.css":{"type":"style","imports":[],"dynamicImports":[],"css":[],"workers":[]},` +
			`"assets/frame-12345678.js":{"type":"script","imports":["assets/panel-12345678.js"],"dynamicImports":[],"css":[],"workers":[]},` +
			`"assets/file-12345678.js":{"type":"script","imports":["assets/panel-12345678.js"],"dynamicImports":["assets/media-12345678.js"],"css":[],"workers":[]},` +
			`"assets/panel-12345678.js":{"type":"script","imports":[],"dynamicImports":[],"css":[],"workers":[]},` +
			`"assets/media-12345678.js":{"type":"script","imports":["assets/panel-12345678.js"],"dynamicImports":[],"css":[],"workers":[]},` +
			`"assets/browse-12345678.js":{"type":"script","imports":["assets/panel-12345678.js"],"dynamicImports":["assets/render-12345678.js"],"css":["assets/browse-12345678.css"],"workers":["assets/highlight-worker-12345678.js","assets/markdown-worker-12345678.js"]},` +
			`"assets/browse-12345678.css":{"type":"style","imports":[],"dynamicImports":[],"css":[],"workers":[]},` +
			`"assets/render-12345678.js":{"type":"script","imports":[],"dynamicImports":[],"css":[],"workers":[]},` +
			`"assets/highlight-worker-12345678.js":{"type":"worker","imports":["assets/policy-12345678.js"],"dynamicImports":["assets/go-12345678.js"],"css":[],"workers":[]},` +
			`"assets/markdown-worker-12345678.js":{"type":"worker","imports":["assets/policy-12345678.js"],"dynamicImports":[],"css":[],"workers":[]},` +
			`"assets/policy-12345678.js":{"type":"script","imports":[],"dynamicImports":[],"css":[],"workers":[]},` +
			`"assets/go-12345678.js":{"type":"script","imports":[],"dynamicImports":[],"css":[],"workers":[]}}}`)},
		"assets/page-12345678.js":             {Data: []byte(`document.documentElement.dataset.fixture = "true";`)},
		"assets/page-12345678.css":            {Data: []byte(`[data-share-theme][hidden] { display: none }`)},
		"assets/frame-12345678.js":            {Data: []byte(`import "./panel-12345678.js";`)},
		"assets/file-12345678.js":             {Data: []byte(`import "./panel-12345678.js";`)},
		"assets/panel-12345678.js":            {Data: []byte(`export const panel = true;`)},
		"assets/media-12345678.js":            {Data: []byte(`export const media = true;`)},
		"assets/browse-12345678.js":           {Data: []byte(`import "./panel-12345678.js";`)},
		"assets/browse-12345678.css":          {Data: []byte(`.rd-browse { display: grid }`)},
		"assets/render-12345678.js":           {Data: []byte(`export const render = true;`)},
		"assets/highlight-worker-12345678.js": {Data: []byte(`import "./policy-12345678.js";`)},
		"assets/markdown-worker-12345678.js":  {Data: []byte(`import "./policy-12345678.js";`)},
		"assets/policy-12345678.js":           {Data: []byte(`export const policy = 1;`)},
		"assets/go-12345678.js":               {Data: []byte(`export default function go() {}`)},
	}
}
