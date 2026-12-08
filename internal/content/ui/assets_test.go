package ui_test

import (
	"encoding/json"
	"io/fs"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/mrRedSun/redrop/internal/content/ui"
	"github.com/mrRedSun/redrop/internal/content/ui/uitest"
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
			f["manifest.json"].Data = []byte(strings.ReplaceAll(string(f["manifest.json"].Data), `"version":1`, `"version":2`))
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
		{"unreachable file", func(f fstest.MapFS) {
			f["manifest.json"].Data = []byte(strings.ReplaceAll(string(f["manifest.json"].Data), `"css":["assets/frame-12345678.css"]`, `"css":[]`))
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
		if !a.Serve(w, r) || w.Code != 200 || w.Header().Get("Location") != "" {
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
		if !a.Serve(w, r) || w.Code != 304 || w.Body.Len() != 0 {
			t.Fatal("conditional response")
		}
	}
	for _, target := range []string{"/__redrop/assets/", "/__redrop/assets/missing-12345678.js", "/__redrop/assets/../page-12345678.js", "/__redrop/assets/%70age-12345678.js", "/__redrop/assets/page-12345678.js?x", "/__redrop/assets/page-12345678.js/", "/assets/page-12345678.js", "/__redrop/assets/index.html"} {
		w := httptest.NewRecorder()
		if a.Serve(w, httptest.NewRequest("GET", target, nil)) || w.Body.Len() != 0 || len(w.Header()) != 0 {
			t.Fatalf("not an exact lookup: %s", target)
		}
	}
	entry.CSS[0] = "mutated"
	if reflect.DeepEqual(entry, a.Entry("page")) {
		t.Fatal("entry exposes mutable build state")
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
		Workers: []string{"/__redrop/assets/worker-12345678.js"},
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
	for _, name := range []string{ui.WorkerScript, ui.IntakeScript, ui.HelperScript} {
		s := a.Security(name)
		if len(s.Body) == 0 || !strings.HasPrefix(s.ETag, `"`) {
			t.Fatalf("%s: %+v", name, s)
		}
		for _, target := range []string{ui.Prefix + name, ui.Prefix + "../security/" + name, "/__redrop/security/" + name} {
			if w := httptest.NewRecorder(); a.Serve(w, httptest.NewRequest("GET", target, nil)) {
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
