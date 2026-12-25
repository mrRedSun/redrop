package ui_test

import (
	"encoding/json"
	"io/fs"
	"maps"
	"net/http/httptest"
	"os"
	"reflect"
	"slices"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/mrRedSun/redrop/internal/content/ui"
	"github.com/mrRedSun/redrop/internal/content/ui/uitest"
	"github.com/mrRedSun/redrop/internal/webcontract"
)

func fixture(t *testing.T) fstest.MapFS {
	t.Helper()
	out := fstest.MapFS{}
	if err := fs.WalkDir(uitest.FS(), ".", func(name string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		b, err := fs.ReadFile(uitest.FS(), name)
		out[name] = &fstest.MapFile{Data: b}
		return err
	}); err != nil {
		t.Fatal(err)
	}
	return out
}

func TestManifestValidation(t *testing.T) {
	for _, tc := range []struct {
		name string
		edit func(fstest.MapFS)
	}{
		{"missing manifest", func(f fstest.MapFS) { delete(f, "manifest.json") }},
		{"invalid json", func(f fstest.MapFS) { f["manifest.json"].Data = []byte(`{`) }},
		{"unknown field", func(f fstest.MapFS) { f["manifest.json"].Data = []byte(`{"unexpected":true}`) }},
		{"trailing data", func(f fstest.MapFS) { f["manifest.json"].Data = append(f["manifest.json"].Data, []byte(` {}`)...) }},
		{"unsupported version", func(f fstest.MapFS) {
			f["manifest.json"].Data = []byte(strings.ReplaceAll(string(f["manifest.json"].Data), `"version":3`, `"version":2`))
		}},
		{"missing file", func(f fstest.MapFS) { delete(f, "assets/page-12345678.js") }},
		{"missing security script", func(f fstest.MapFS) { delete(f, "security/e2e-sw.js") }},
		{"empty security script", func(f fstest.MapFS) { f["security/e2e-helper.js"].Data = nil }},
		{"oversized security script", func(f fstest.MapFS) { f["security/e2e-intake.js"].Data = make([]byte, (4<<20)+1) }},
		{"empty file", func(f fstest.MapFS) { f["assets/page-12345678.js"].Data = nil }},
		{"oversized file", func(f fstest.MapFS) { f["assets/page-12345678.js"].Data = make([]byte, (4<<20)+1) }},
		{"missing dependency", func(f fstest.MapFS) {
			f["manifest.json"].Data = []byte(strings.Replace(string(f["manifest.json"].Data), `"imports":[]`, `"imports":["assets/missing-12345678.js"]`, 1))
		}},
		{"wrong dependency type", func(f fstest.MapFS) {
			f["manifest.json"].Data = []byte(strings.Replace(string(f["manifest.json"].Data), `"imports":[]`, `"imports":["assets/card-12345678.css"]`, 1))
		}},
		{"missing entry", func(f fstest.MapFS) {
			f["manifest.json"].Data = []byte(strings.ReplaceAll(string(f["manifest.json"].Data), `"entries":{"page":`, `"entries":{"other":`))
		}},
		{"missing frame entry", func(f fstest.MapFS) {
			f["manifest.json"].Data = []byte(strings.ReplaceAll(string(f["manifest.json"].Data), `"frame":"assets/frame-12345678.js"`, `"other":"assets/frame-12345678.js"`))
		}},
		{"missing file entry", func(f fstest.MapFS) {
			f["manifest.json"].Data = []byte(strings.ReplaceAll(string(f["manifest.json"].Data), `"file":"assets/file-12345678.js"`, `"other":"assets/file-12345678.js"`))
		}},
		{"style entry", func(f fstest.MapFS) {
			f["manifest.json"].Data = []byte(strings.Replace(string(f["manifest.json"].Data), `"page":"assets/page-12345678.js"`, `"page":"assets/page-12345678.css"`, 1))
		}},
		{"missing browse entry", func(f fstest.MapFS) {
			f["manifest.json"].Data = []byte(strings.ReplaceAll(string(f["manifest.json"].Data), `"browse":"assets/browse-12345678.js"`, `"other":"assets/browse-12345678.js"`))
		}},
		{"unnamed worker", func(f fstest.MapFS) {
			f["manifest.json"].Data = []byte(strings.ReplaceAll(string(f["manifest.json"].Data), `"markdown":"assets/markdown-worker-12345678.js"`, `"markdown":"assets/highlight-worker-12345678.js"`))
		}},
		{"worker names a script", func(f fstest.MapFS) {
			f["manifest.json"].Data = []byte(strings.ReplaceAll(string(f["manifest.json"].Data), `"markdown":"assets/markdown-worker-12345678.js"`, `"markdown":"assets/panel-12345678.js"`))
		}},
		{"invalid worker name", func(f fstest.MapFS) {
			f["manifest.json"].Data = []byte(strings.ReplaceAll(string(f["manifest.json"].Data), `"markdown":"assets/markdown`, `"Mark down":"assets/markdown`))
		}},
		{"worker with stylesheet", func(f fstest.MapFS) {
			f["manifest.json"].Data = []byte(strings.ReplaceAll(string(f["manifest.json"].Data), `"assets/markdown-worker-12345678.js":{"type":"worker","imports":["assets/policy-12345678.js"],"dynamicImports":[],"css":[]`, `"assets/markdown-worker-12345678.js":{"type":"worker","imports":["assets/policy-12345678.js"],"dynamicImports":[],"css":["assets/page-12345678.css"]`))
		}},
		{"worker edge to a script", func(f fstest.MapFS) {
			f["manifest.json"].Data = []byte(strings.ReplaceAll(string(f["manifest.json"].Data), `"workers":["assets/highlight-worker-12345678.js",`, `"workers":["assets/panel-12345678.js",`))
		}},
		{"unreachable file", func(f fstest.MapFS) {
			f["manifest.json"].Data = []byte(strings.ReplaceAll(string(f["manifest.json"].Data), `"css":["assets/frame-12345678.css"]`, `"css":[]`))
		}},
		{"missing font", func(f fstest.MapFS) { delete(f, "assets/sans-12345678.woff2") }},
		{"font named as a stylesheet", func(f fstest.MapFS) {
			f["manifest.json"].Data = []byte(strings.Replace(string(f["manifest.json"].Data), `"css":["assets/review-12345678.css"]`, `"css":["assets/sans-12345678.woff2"]`, 1))
		}},
		{"script names a font", func(f fstest.MapFS) {
			f["manifest.json"].Data = []byte(strings.Replace(string(f["manifest.json"].Data), `"assets/finish-12345678.js":{"type":"script","imports":[],"dynamicImports":[],"css":[],"workers":[]}`, `"assets/finish-12345678.js":{"type":"script","imports":[],"dynamicImports":[],"css":[],"workers":[],"fonts":["assets/sans-12345678.woff2"]}`, 1))
		}},
		{"stylesheet names a script as a font", func(f fstest.MapFS) {
			f["manifest.json"].Data = []byte(strings.Replace(string(f["manifest.json"].Data), `"fonts":["assets/sans-12345678.woff2"]`, `"fonts":["assets/finish-12345678.js"]`, 1))
		}},
		{"font with dependencies", func(f fstest.MapFS) {
			f["manifest.json"].Data = []byte(strings.Replace(string(f["manifest.json"].Data), `"assets/sans-12345678.woff2":{"type":"font","imports":[]`, `"assets/sans-12345678.woff2":{"type":"font","imports":["assets/finish-12345678.js"]`, 1))
		}},
		{"font typed as a script", func(f fstest.MapFS) {
			f["manifest.json"].Data = []byte(strings.Replace(string(f["manifest.json"].Data), `"assets/sans-12345678.woff2":{"type":"font"`, `"assets/sans-12345678.woff2":{"type":"script"`, 1))
		}},
		{"unreachable font", func(f fstest.MapFS) {
			f["manifest.json"].Data = []byte(strings.ReplaceAll(string(f["manifest.json"].Data), `"fonts":["assets/sans-12345678.woff2"]`, `"fonts":[]`))
		}},
		{"missing encrypted entry", func(f fstest.MapFS) {
			f["manifest.json"].Data = []byte(strings.ReplaceAll(string(f["manifest.json"].Data), `"encrypted":"assets/encrypted-12345678.js"`, `"other":"assets/encrypted-12345678.js"`))
		}},
		{"missing gate entry", func(f fstest.MapFS) {
			f["manifest.json"].Data = []byte(strings.ReplaceAll(string(f["manifest.json"].Data), `"gate":"assets/gate-12345678.js"`, `"other":"assets/gate-12345678.js"`))
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := fixture(t)
			tc.edit(f)
			if _, err := ui.Load(f); err == nil {
				t.Fatal("accepted invalid build")
			}
		})
	}
	for _, file := range []string{"../page-12345678.js", "assets/../page-12345678.js", "assets/evil.js", "assets/page-12345678.js?x", "assets/page-12345678.js#x", "assets/page-12345678.js;script-src 'self'", "assets/%2fpage-12345678.js", `assets/\page-12345678.js`, "https://example.com/page-12345678.js"} {
		t.Run(file, func(t *testing.T) {
			f := fixture(t)
			f["manifest.json"].Data = []byte(strings.ReplaceAll(string(f["manifest.json"].Data), "assets/page-12345678.js", strings.Trim(string(mustJSON(t, file)), `"`)))
			if _, err := ui.Load(f); err == nil {
				t.Fatal("accepted unsafe manifest path")
			}
		})
	}
}

func mustJSON(t *testing.T, v any) []byte {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func TestExactAssets(t *testing.T) {
	a, err := ui.Load(uitest.FS())
	if err != nil {
		t.Fatal(err)
	}
	entry := a.Entry("page")
	if entry.Script != "/__redrop/assets/page-12345678.js" || len(entry.CSS) != 1 {
		t.Fatal(entry)
	}
	for _, method := range []string{"GET", "HEAD"} {
		r := httptest.NewRequest(method, entry.Script, nil)
		w := httptest.NewRecorder()
		if !a.Serve(w, r, "") || w.Code != 200 || w.Header().Get("Location") != "" {
			t.Fatal(w)
		}
		if method == "HEAD" && w.Body.Len() != 0 {
			t.Fatal("HEAD body")
		}
		if w.Header().Get("X-Content-Type-Options") != "nosniff" || w.Header().Get("Content-Type") != "text/javascript; charset=utf-8" || !strings.Contains(w.Header().Get("Cache-Control"), "immutable") {
			t.Fatal(w.Header())
		}
		r.Header.Set("If-None-Match", w.Header().Get("ETag"))
		w = httptest.NewRecorder()
		if !a.Serve(w, r, "") || w.Code != 304 || w.Body.Len() != 0 {
			t.Fatal("conditional response")
		}
	}
	for _, target := range []string{"/__redrop/assets/", "/__redrop/assets/missing-12345678.js", "/__redrop/assets/../page-12345678.js", "/__redrop/assets/%70age-12345678.js", "/__redrop/assets/page-12345678.js?x", "/__redrop/assets/page-12345678.js/", "/assets/page-12345678.js", "/__redrop/assets/index.html"} {
		w := httptest.NewRecorder()
		if a.Serve(w, httptest.NewRequest("GET", target, nil), "") || w.Body.Len() != 0 || len(w.Header()) != 0 {
			t.Fatalf("not an exact lookup: %s", target)
		}
	}
	entry.CSS[0] = "mutated"
	if reflect.DeepEqual(entry, a.Entry("page")) {
		t.Fatal("entry exposes mutable build state")
	}
}

// A font is served like every hashed asset, as font/woff2; the review and
// marketing entries list it as font-src, and pages whose stylesheets name none list no font.
func TestFontAsset(t *testing.T) {
	a, err := ui.Load(uitest.FS())
	if err != nil {
		t.Fatal(err)
	}
	const font = "/__redrop/assets/sans-12345678.woff2"
	for _, name := range []string{ui.ReviewEntry, ui.MarketingEntry} {
		if got := a.Entry(name).Fonts; !reflect.DeepEqual(got, []string{font}) {
			t.Fatalf("%s fonts %v", name, got)
		}
	}
	for _, name := range []string{ui.PageEntry, ui.GateEntry, ui.FrameEntry, ui.FileEntry, ui.EncryptedEntry, ui.BrowseEntry, ui.EncryptedBrowseEntry} {
		if got := a.Entry(name).Fonts; len(got) != 0 {
			t.Fatalf("%s fonts %v", name, got)
		}
	}
	w := httptest.NewRecorder()
	if !a.Serve(w, httptest.NewRequest("GET", font, nil), "https://r.example") || w.Code != 200 || w.Body.String() != "wOF2 fixture" {
		t.Fatal(w)
	}
	for name, want := range map[string]string{
		"Content-Type":                 "font/woff2",
		"X-Content-Type-Options":       "nosniff",
		"Cache-Control":                "private, max-age=31536000, immutable",
		"Cross-Origin-Resource-Policy": "same-origin",
		"Content-Security-Policy":      "default-src 'none'; base-uri 'none'; frame-ancestors 'none'",
	} {
		if got := w.Header().Get(name); got != want {
			t.Errorf("%s %q, want %q", name, got, want)
		}
	}
	if _, _, ok := a.Stylesheet(font); ok {
		t.Fatal("font served as a stylesheet")
	}
}

// StylesOnly keeps an entry's stylesheet and drops its scripts; Stylesheet
// returns only a listed stylesheet's bytes.
func TestStylesOnlyAndStylesheet(t *testing.T) {
	a, err := ui.Load(fixture(t))
	if err != nil {
		t.Fatal(err)
	}
	page := a.Entry(ui.PageEntry)
	styles := page.StylesOnly()
	if styles.Script != "" || len(styles.Scripts) != 0 || !reflect.DeepEqual(styles.CSS, page.CSS) || !reflect.DeepEqual(styles.Styles, page.Styles) {
		t.Fatalf("styles only: %+v", styles)
	}
	if body, etag, ok := a.Stylesheet(page.CSS[0]); !ok || string(body) != ".card { max-width: 420px }" || etag == "" {
		t.Fatalf("stylesheet: %q %q %t", body, etag, ok)
	}
	for _, path := range []string{page.Script, "/__redrop/assets/missing-12345678.css", "assets/card-12345678.css"} {
		if _, _, ok := a.Stylesheet(path); ok {
			t.Fatalf("%s served as a stylesheet", path)
		}
	}
}

func TestManifestDependencyClosure(t *testing.T) {
	f := fixture(t)
	var m map[string]any
	if err := json.Unmarshal(f["manifest.json"].Data, &m); err != nil {
		t.Fatal(err)
	}
	assets := m["assets"].(map[string]any)
	assets["assets/page-12345678.js"].(map[string]any)["dynamicImports"] = []string{"assets/lazy-12345678.js"}
	assets["assets/lazy-12345678.js"] = map[string]any{"type": "script", "imports": []string{"assets/page-12345678.js"}, "css": []string{"assets/lazy-12345678.css"}}
	assets["assets/lazy-12345678.css"] = map[string]any{"type": "style"}
	// A worker's own imports belong to the worker policy, not the page's.
	assets["assets/lazy-12345678.js"].(map[string]any)["workers"] = []string{"assets/worker-12345678.js"}
	m["workers"].(map[string]any)["extra"] = "assets/worker-12345678.js"
	assets["assets/worker-12345678.js"] = map[string]any{"type": "worker", "imports": []string{"assets/grammar-12345678.js"}}
	assets["assets/grammar-12345678.js"] = map[string]any{"type": "script"}
	for name, body := range map[string]string{
		"assets/lazy-12345678.js":    `export const lazy = true`,
		"assets/lazy-12345678.css":   `.lazy { color: red }`,
		"assets/worker-12345678.js":  `importScripts()`,
		"assets/grammar-12345678.js": `export const grammar = 1`,
	} {
		f[name] = &fstest.MapFile{Data: []byte(body)}
	}
	f["manifest.json"].Data = mustJSON(t, m)
	a, err := ui.Load(f)
	if err != nil {
		t.Fatal(err)
	}
	want := ui.Entry{
		Script:  "/__redrop/assets/page-12345678.js",
		CSS:     []string{"/__redrop/assets/card-12345678.css"},
		Scripts: []string{"/__redrop/assets/lazy-12345678.js", "/__redrop/assets/page-12345678.js"},
		Styles:  []string{"/__redrop/assets/card-12345678.css", "/__redrop/assets/lazy-12345678.css"},
		Workers: []string{"/__redrop/assets/grammar-12345678.js", "/__redrop/assets/worker-12345678.js"},
	}
	if got := a.Entry("page"); !reflect.DeepEqual(got, want) {
		t.Fatalf("closure and tags:\n got %+v\nwant %+v", got, want)
	}
}

// Security scripts are loaded by name only and never served as share assets:
// their stable URLs belong to the content and intake handlers.
func TestSecurityScripts(t *testing.T) {
	a, err := ui.Load(uitest.FS())
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{webcontract.SecurityWorkerScript, webcontract.SecurityIntakeScript, webcontract.SecurityHelperScript} {
		s := a.Security(name)
		if len(s.Body) == 0 || !strings.HasPrefix(s.ETag, `"`) {
			t.Fatalf("%s: %+v", name, s)
		}
		for _, target := range []string{webcontract.AssetsPath + name, webcontract.AssetsPath + "../security/" + name, "/__redrop/security/" + name} {
			if w := httptest.NewRecorder(); a.Serve(w, httptest.NewRequest("GET", target, nil), "") {
				t.Fatalf("%s served as a share asset", target)
			}
		}
	}
	defer func() {
		if recover() == nil {
			t.Fatal("an unknown security script name must panic")
		}
	}()
	a.Security("viewer.js")
}

// TestWorkerPolicy checks a dedicated worker's response policy: exactly its
// own imports on the request's origin, nothing for any other asset, and
// nothing at all without a valid origin.
func TestWorkerPolicy(t *testing.T) {
	a, err := ui.Load(uitest.FS())
	if err != nil {
		t.Fatal(err)
	}
	worker := a.Worker(ui.HighlightWorker)
	if worker != "/__redrop/assets/highlight-worker-12345678.js" || a.Worker(ui.MarkdownWorker) != "/__redrop/assets/markdown-worker-12345678.js" {
		t.Fatal(worker)
	}
	// Each worker and its static imports, which browsers check against the
	// page's worker-src; not its lazy grammar chunk.
	if got := a.Entry(ui.BrowseEntry).Workers; !reflect.DeepEqual(got, []string{worker, a.Worker(ui.MarkdownWorker), "/__redrop/assets/policy-12345678.js"}) {
		t.Fatalf("browse worker-src %v", got)
	}
	// The review page starts the same workers, and its policy lists its lazy chunk.
	review := a.Entry(ui.ReviewEntry)
	if !reflect.DeepEqual(review.Workers, a.Entry(ui.BrowseEntry).Workers) || !reflect.DeepEqual(review.CSS, []string{"/__redrop/assets/review-12345678.css"}) ||
		!reflect.DeepEqual(review.Scripts, []string{"/__redrop/assets/finish-12345678.js", "/__redrop/assets/render-12345678.js", "/__redrop/assets/review-12345678.js"}) {
		t.Fatalf("review entry %+v", review)
	}
	for _, name := range []string{ui.PageEntry, ui.GateEntry, ui.FrameEntry, ui.FileEntry, ui.EncryptedEntry} {
		if got := a.Entry(name).Workers; len(got) != 0 {
			t.Fatalf("%s starts workers %v", name, got)
		}
	}
	const origin = "http://abc.usercontent.example:8080"
	serve := func(path, origin string) string {
		w := httptest.NewRecorder()
		if !a.Serve(w, httptest.NewRequest("GET", path, nil), origin) || w.Code != 200 {
			t.Fatalf("%s: %d", path, w.Code)
		}
		return w.Header().Get("Content-Security-Policy")
	}
	want := "default-src 'none'; script-src " + origin + "/__redrop/assets/go-12345678.js " + origin + "/__redrop/assets/policy-12345678.js; base-uri 'none'; frame-ancestors 'none'"
	if got := serve(worker, origin); got != want {
		t.Fatalf("worker policy\n got %s\nwant %s", got, want)
	}
	const closed = "default-src 'none'; base-uri 'none'; frame-ancestors 'none'"
	for _, bad := range []string{"", "http://evil.example; script-src *", "javascript:alert(1)", "https://UPPER.example", "https://a.example/path"} {
		if got := serve(worker, bad); got != closed {
			t.Fatalf("origin %q: %s", bad, got)
		}
	}
	if got := serve("/__redrop/assets/browse-12345678.js", origin); got != closed {
		t.Fatalf("document script policy %s", got)
	}
	defer func() {
		if recover() == nil {
			t.Fatal("unknown worker name accepted")
		}
	}()
	a.Worker("other")
}

// TestBuildNames: a build holds exactly the entries, workers and security
// scripts that the contract names, which the web build and Go both read. It
// runs on the fixture build, and on the real one when this checkout has built
// it (npm run build in web/).
func TestBuildNames(t *testing.T) {
	check := func(t *testing.T, root fs.FS) {
		raw, err := fs.ReadFile(root, "manifest.json")
		if err != nil {
			t.Fatal(err)
		}
		var m struct{ Entries, Workers map[string]string }
		if err := json.Unmarshal(raw, &m); err != nil {
			t.Fatal(err)
		}
		if got := slices.Sorted(maps.Keys(m.Entries)); !slices.Equal(got, slices.Sorted(slices.Values(webcontract.Entries))) {
			t.Errorf("entries %v, contract %v", got, webcontract.Entries)
		}
		if got := slices.Sorted(maps.Keys(m.Workers)); !slices.Equal(got, slices.Sorted(slices.Values(webcontract.Workers))) {
			t.Errorf("workers %v, contract %v", got, webcontract.Workers)
		}
		scripts, err := fs.ReadDir(root, "security")
		if err != nil {
			t.Fatal(err)
		}
		var got []string
		for _, s := range scripts {
			got = append(got, s.Name())
		}
		if !slices.Equal(slices.Sorted(slices.Values(got)), slices.Sorted(slices.Values(webcontract.SecurityScripts))) {
			t.Errorf("security scripts %v, contract %v", got, webcontract.SecurityScripts)
		}
	}
	t.Run("fixture", func(t *testing.T) { check(t, uitest.FS()) })
	t.Run("embedded", func(t *testing.T) {
		root := os.DirFS("dist") // what go:embed compiles in
		if _, err := fs.Stat(root, "manifest.json"); err != nil {
			t.Skip("no share build in this checkout: run npm run build in web/")
		}
		check(t, root)
	})
}
