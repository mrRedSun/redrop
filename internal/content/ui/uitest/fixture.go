// Package uitest supplies an explicit, tiny build manifest for Go unit fixtures.
// Browser tests use ui.Embedded instead, so mocked bytes cannot mask build drift.
package uitest

import (
	"io/fs"
	"testing/fstest"
)

// FS mirrors the real build's shape: one stylesheet per page kind (the page
// and gate entries share the card stylesheet), a shared panel chunk, the
// encrypted entries' guard chunk, which evaluates before everything else,
// the file entry's lazy media chunk, the two code browsers' named workers
// with a shared static import and a lazy grammar chunk, and the review
// page's entry with its own stylesheet, a lazy chunk and the same workers,
// and the marketing page's entry with its theme chunk, a lazy islands
// chunk and its own stylesheet naming the review page's font.
func FS() fs.FS {
	return fstest.MapFS{
		"manifest.json": {Data: []byte(`{"version":3,` +
			`"entries":{"page":"assets/page-12345678.js","gate":"assets/gate-12345678.js","frame":"assets/frame-12345678.js","file":"assets/file-12345678.js","encrypted":"assets/encrypted-12345678.js","browse":"assets/browse-12345678.js","encrypted-browse":"assets/encrypted-browse-12345678.js","review":"assets/review-12345678.js","marketing":"assets/marketing-12345678.js"},` +
			`"workers":{"highlight":"assets/highlight-worker-12345678.js","markdown":"assets/markdown-worker-12345678.js"},` +
			`"assets":{"assets/page-12345678.js":{"type":"script","imports":[],"dynamicImports":[],"css":["assets/card-12345678.css"],"workers":[]},` +
			`"assets/gate-12345678.js":{"type":"script","imports":[],"dynamicImports":[],"css":["assets/card-12345678.css"],"workers":[]},` +
			`"assets/card-12345678.css":{"type":"style","imports":[],"dynamicImports":[],"css":[],"workers":[]},` +
			`"assets/frame-12345678.js":{"type":"script","imports":["assets/panel-12345678.js"],"dynamicImports":[],"css":["assets/frame-12345678.css"],"workers":[]},` +
			`"assets/frame-12345678.css":{"type":"style","imports":[],"dynamicImports":[],"css":[],"workers":[]},` +
			`"assets/file-12345678.js":{"type":"script","imports":["assets/panel-12345678.js"],"dynamicImports":["assets/media-12345678.js"],"css":["assets/file-12345678.css"],"workers":[]},` +
			`"assets/file-12345678.css":{"type":"style","imports":[],"dynamicImports":[],"css":[],"workers":[]},` +
			`"assets/encrypted-12345678.js":{"type":"script","imports":["assets/guard-12345678.js","assets/panel-12345678.js"],"dynamicImports":[],"css":["assets/frame-12345678.css"],"workers":[]},` +
			`"assets/guard-12345678.js":{"type":"script","imports":[],"dynamicImports":[],"css":[],"workers":[]},` +
			`"assets/panel-12345678.js":{"type":"script","imports":[],"dynamicImports":[],"css":[],"workers":[]},` +
			`"assets/media-12345678.js":{"type":"script","imports":["assets/panel-12345678.js"],"dynamicImports":[],"css":[],"workers":[]},` +
			`"assets/browse-12345678.js":{"type":"script","imports":["assets/panel-12345678.js"],"dynamicImports":["assets/render-12345678.js"],"css":["assets/browse-12345678.css"],"workers":["assets/highlight-worker-12345678.js","assets/markdown-worker-12345678.js"]},` +
			`"assets/encrypted-browse-12345678.js":{"type":"script","imports":["assets/guard-12345678.js"],"dynamicImports":["assets/render-12345678.js"],"css":["assets/browse-12345678.css"],"workers":["assets/highlight-worker-12345678.js","assets/markdown-worker-12345678.js"]},` +
			`"assets/browse-12345678.css":{"type":"style","imports":[],"dynamicImports":[],"css":[],"workers":[]},` +
			`"assets/render-12345678.js":{"type":"script","imports":[],"dynamicImports":[],"css":[],"workers":[]},` +
			`"assets/highlight-worker-12345678.js":{"type":"worker","imports":["assets/policy-12345678.js"],"dynamicImports":["assets/go-12345678.js"],"css":[],"workers":[]},` +
			`"assets/markdown-worker-12345678.js":{"type":"worker","imports":["assets/policy-12345678.js"],"dynamicImports":[],"css":[],"workers":[]},` +
			`"assets/policy-12345678.js":{"type":"script","imports":[],"dynamicImports":[],"css":[],"workers":[]},` +
			`"assets/go-12345678.js":{"type":"script","imports":[],"dynamicImports":[],"css":[],"workers":[]},` +
			`"assets/review-12345678.js":{"type":"script","imports":["assets/render-12345678.js"],"dynamicImports":["assets/finish-12345678.js"],"css":["assets/review-12345678.css"],"workers":["assets/highlight-worker-12345678.js","assets/markdown-worker-12345678.js"]},` +
			`"assets/review-12345678.css":{"type":"style","imports":[],"dynamicImports":[],"css":[],"workers":[],"fonts":["assets/sans-12345678.woff2"]},` +
			`"assets/sans-12345678.woff2":{"type":"font","imports":[],"dynamicImports":[],"css":[],"workers":[],"fonts":[]},` +
			`"assets/finish-12345678.js":{"type":"script","imports":[],"dynamicImports":[],"css":[],"workers":[]},` +
			`"assets/marketing-12345678.js":{"type":"script","imports":["assets/theme-12345678.js"],"dynamicImports":["assets/islands-12345678.js"],"css":["assets/marketing-12345678.css"],"workers":[]},` +
			`"assets/islands-12345678.js":{"type":"script","imports":[],"dynamicImports":[],"css":[],"workers":[]},` +
			`"assets/theme-12345678.js":{"type":"script","imports":[],"dynamicImports":[],"css":[],"workers":[]},` +
			`"assets/marketing-12345678.css":{"type":"style","imports":[],"dynamicImports":[],"css":[],"workers":[],"fonts":["assets/sans-12345678.woff2"]}}}`)},
		"assets/page-12345678.js":             {Data: []byte(`document.documentElement.dataset.fixture = "true";`)},
		"assets/gate-12345678.js":             {Data: []byte(`document.documentElement.dataset.gate = "true";`)},
		"assets/card-12345678.css":            {Data: []byte(`.card { max-width: 420px }`)},
		"assets/frame-12345678.js":            {Data: []byte(`import "./panel-12345678.js";`)},
		"assets/frame-12345678.css":           {Data: []byte(`.rd-frame { border: 0 }`)},
		"assets/file-12345678.js":             {Data: []byte(`import "./panel-12345678.js";`)},
		"assets/file-12345678.css":            {Data: []byte(`.rd-controls { display: flex }`)},
		"assets/encrypted-12345678.js":        {Data: []byte(`import "./guard-12345678.js";import "./panel-12345678.js";`)},
		"assets/guard-12345678.js":            {Data: []byte(`export const guard = true;`)},
		"assets/panel-12345678.js":            {Data: []byte(`export const panel = true;`)},
		"assets/media-12345678.js":            {Data: []byte(`export const media = true;`)},
		"assets/browse-12345678.js":           {Data: []byte(`import "./panel-12345678.js";`)},
		"assets/encrypted-browse-12345678.js": {Data: []byte(`import "./guard-12345678.js";`)},
		"assets/browse-12345678.css":          {Data: []byte(`.rd-browse { display: grid }`)},
		"assets/render-12345678.js":           {Data: []byte(`export const render = true;`)},
		"assets/highlight-worker-12345678.js": {Data: []byte(`import "./policy-12345678.js";`)},
		"assets/markdown-worker-12345678.js":  {Data: []byte(`import "./policy-12345678.js";`)},
		"assets/policy-12345678.js":           {Data: []byte(`export const policy = 1;`)},
		"assets/go-12345678.js":               {Data: []byte(`export default function go() {}`)},
		"assets/review-12345678.js":           {Data: []byte(`import "./render-12345678.js";`)},
		"assets/review-12345678.css":          {Data: []byte(`@font-face { font-family: Sans; src: url(./sans-12345678.woff2) }`)},
		"assets/sans-12345678.woff2":          {Data: []byte("wOF2 fixture")},
		"assets/finish-12345678.js":           {Data: []byte(`export const finish = true;`)},
		"assets/marketing-12345678.js":        {Data: []byte(`document.documentElement.dataset.marketing = "true";`)},
		"assets/theme-12345678.js":            {Data: []byte(`export const theme = true;`)},
		"assets/islands-12345678.js":          {Data: []byte(`export const islands = true;`)},
		"assets/marketing-12345678.css":       {Data: []byte(`@font-face { font-family: Sans; src: url(./sans-12345678.woff2) } .mk { display: grid }`)},
		// The end-to-end security scripts, served at stable URLs.
		"security/e2e-sw.js":     {Data: []byte(`self.fixtureWorker = true;`)},
		"security/e2e-intake.js": {Data: []byte(`window.fixtureIntake = true;`)},
		"security/e2e-helper.js": {Data: []byte(`window.fixtureHelper = true;`)},
	}
}
