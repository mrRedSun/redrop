package content

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/mrRedSun/redrop/internal/content/ui/uitest"
	"github.com/mrRedSun/redrop/internal/store"
	"github.com/mrRedSun/redrop/internal/webcontract"
)

// browseFixture is the shared fixture with bundles that have an entry page
// and browsing turned on: "code" (open, two versions, older versions
// viewable), "gated" (limited views) and "e2e" (end-to-end encrypted).
type browseFixture struct {
	*fixture
	slugs map[string]string
}

// Stored bytes the tests compare against exactly.
var (
	crlfSource   = "package main\r\n\r\nfunc main() {}\r\n// <script>alert(1)</script>\r\nlast"
	readmeSource = "# Title\n\nSee [next](docs/next.md) and ![logo](img/logo.png).\n"
)

func browseFiles() map[string]string {
	files := map[string]string{
		"README.md":           readmeSource,
		"src/main.go":         crlfSource,
		"src/a%41.txt":        "unbrowsable name",
		"src/<b>.go":          "package b",
		"docs/readme.MD":      "lower readme",
		"docs/Readme.md":      "mixed readme",
		"docs/next.md":        "next",
		"bin.dat":             "abc\x00def",
		"empty.txt":           "",
		"big.txt":             strings.Repeat("0123456789abcde\n", 10_000), // 160,000 bytes
		"img/logo.png":        "\x89PNG\r\n\x1a\n",
		"txt/README.txt":      "plain readme",
		"late-binary.txt":     strings.Repeat("a", 40<<10) + "\x00",
		"huge.txt":            strings.Repeat("x", 8<<20+5),
		"index.html":          "<!doctype html><p>site</p>",
		"many/placeholder.go": "package many",
	}
	for i := 0; i < 205; i++ {
		files["many/f"+strconv.Itoa(1000+i)+".txt"] = "x"
	}
	return files
}

func newBrowseFixture(t *testing.T) *browseFixture {
	t.Helper()
	f := &browseFixture{fixture: newFixture(t, uitest.Assets(t)), slugs: map[string]string{}}
	for id, na := range map[string]store.NewArtifact{
		"code":  {OldVersions: true},
		"gated": {MaxViews: 5},
		"e2e":   {E2E: true, E2EKeyCheck: "fixture-key-check"},
	} {
		na.ID, na.Title, na.BrowseFiles = id, "Fixture code", true
		f.slugs[id] = f.publish(publication{NewArtifact: na, Entry: "index.html", Files: browseFiles()}).Slug
	}
	f.addVersion("code", "bundle", "index.html", map[string]string{"index.html": "v2", "src/main.go": "package v2\n"})
	return f
}

// restart builds a new handler, as after a settings change.
func (f *browseFixture) restart() { f.start() }

// get requests target on the artifact's host. dest is Sec-Fetch-Dest ("" to
// omit Fetch Metadata); header pairs follow.
func (f *browseFixture) get(id, target, dest string, header ...string) *httptest.ResponseRecorder {
	f.t.Helper()
	host := "zzzzzzzzzzzzzzzzzzzzzzzzzz.usercontent.example"
	if id != "" {
		host = f.artifact(id).Slug + ".usercontent.example"
	}
	r := httptest.NewRequest(http.MethodGet, "https://"+host+target, nil)
	r.RemoteAddr = "192.0.2.1:12345"
	if dest != "" {
		r.Header.Set("Sec-Fetch-Dest", dest)
		r.Header.Set("Sec-Fetch-Site", "same-origin")
	}
	for i := 0; i+1 < len(header); i += 2 {
		r.Header.Set(header[i], header[i+1])
	}
	w := httptest.NewRecorder()
	f.h.ServeHTTP(w, r)
	return w
}

func directiveOf(csp, name string) []string {
	for _, part := range strings.Split(csp, ";") {
		fields := strings.Fields(part)
		if len(fields) > 0 && fields[0] == name {
			return fields[1:]
		}
	}
	return nil
}

func TestBrowseDirectory(t *testing.T) {
	f := newBrowseFixture(t)
	w := f.get("code", "/__redrop/browse/?redrop-version=1", "document")
	if w.Code != http.StatusOK || w.Header().Get("Content-Type") != "text/html; charset=utf-8" {
		t.Fatalf("status %d %s", w.Code, w.Body)
	}
	body := w.Body.String()
	// Directories first, then files, bytewise; each file links its view and raw bytes.
	order := []string{`>docs/</a>`, `>img/</a>`, `>many/</a>`, `>src/</a>`, `>txt/</a>`, `>README.md</a>`, `>big.txt</a>`}
	last := -1
	for _, item := range order {
		at := strings.Index(body, item)
		if at < 0 || at < last {
			t.Fatalf("row %s missing or out of order", item)
		}
		last = at
	}
	for _, want := range []string{
		`href="/__redrop/browse/README.md?redrop-version=1"`,
		`href="/__redrop/v/1/README.md"`,
		`data-tree-url="/__redrop/browse/docs/?redrop-format=tree&amp;redrop-version=1"`,
		`data-version="1"`, `data-pin`,
		`Viewing version 1`,
		// The README below the listing: escaped source, the rendered slot and the snapshot's images.
		`<pre class="rd-readme-source" data-text># Title`,
		`data-images="[&#34;img/logo.png&#34;]"`,
		`data-source="/__redrop/source/README.md?redrop-version=1"`,
	} {
		if !strings.Contains(body, want) {
			t.Errorf("missing %s", want)
		}
	}
	csp := w.Header().Get("Content-Security-Policy")
	self := "https://" + f.artifact("code").Slug + ".usercontent.example"
	if got := directiveOf(csp, "worker-src"); strings.Join(got, " ") != self+"/__redrop/assets/highlight-worker-12345678.js "+self+"/__redrop/assets/markdown-worker-12345678.js "+self+"/__redrop/assets/policy-12345678.js" {
		t.Fatalf("worker-src %v", got)
	}
	if got := directiveOf(csp, "script-src"); strings.Join(got, " ") != self+"/__redrop/assets/browse-12345678.js "+self+"/__redrop/assets/panel-12345678.js "+self+"/__redrop/assets/render-12345678.js" {
		t.Fatalf("script-src %v", got)
	}
	if got := directiveOf(csp, "connect-src"); strings.Join(got, " ") != self+"/__redrop/browse/ "+self+"/__redrop/source/" {
		t.Fatalf("connect-src %v", got)
	}
	if got := directiveOf(csp, "style-src"); strings.Join(got, " ") != self+"/__redrop/assets/browse-12345678.css" {
		t.Fatalf("style-src %v", got)
	}
	for _, forbidden := range []string{"'self' 'unsafe", "unsafe-inline", "unsafe-eval", "unsafe-hashes", "'sha", "'nonce", "strict-dynamic", "blob:", "*"} {
		if strings.Contains(csp, forbidden) {
			t.Fatalf("policy has %s: %s", forbidden, csp)
		}
	}
	if !strings.HasPrefix(csp, "default-src 'none'") || strings.Join(directiveOf(csp, "form-action"), " ") != "'none'" {
		t.Fatalf("policy %s", csp)
	}
	// The README selection: README.md, then a case-insensitive match (bytewise
	// first: "Readme.md" < "readme.MD"), then README.txt.
	for dir, want := range map[string]string{"docs/": "mixed readme", "txt/": "plain readme", "src/": ""} {
		body := f.get("code", "/__redrop/browse/"+dir+"?redrop-version=1", "document").Body.String()
		if want == "" && strings.Contains(body, "data-readme") || want != "" && !strings.Contains(body, `data-text>`+want) {
			t.Errorf("%s README: want %q", dir, want)
		}
	}
}

func TestBrowseFile(t *testing.T) {
	f := newBrowseFixture(t)
	body := f.get("code", "/__redrop/browse/src/main.go?redrop-version=1", "document").Body.String()
	// One line per CRLF, line endings kept as character references, text escaped.
	for _, want := range []string{
		`<span class="rd-line" id="L1"><a class="rd-ln" href="#L1" tabindex="-1" aria-hidden="true" data-n="1"></a><span class="rd-lc">package main&#13;` + "\n</span></span>",
		`id="L4"><a class="rd-ln" href="#L4" tabindex="-1" aria-hidden="true" data-n="4"></a><span class="rd-lc">// &lt;script&gt;alert(1)&lt;/script&gt;&#13;`,
		`id="L5"><a class="rd-ln" href="#L5" tabindex="-1" aria-hidden="true" data-n="5"></a><span class="rd-lc">last</span></span></code>`,
		`data-loaded-lines="5"`, `data-complete`, `data-etag="&#34;`,
		`aria-current="page">main.go</a>`,
		`href="/__redrop/v/1/src/main.go"`, `href="/__redrop/v/1/src/main.go?download"`,
		`data-source="/__redrop/source/src/main.go?redrop-version=1"`,
		`<a href="/__redrop/browse/?redrop-version=1">Parent folder</a>`,
		`<a href="/__redrop/v/1/src/a%2541.txt">a%41.txt</a> <span class="rd-meta">raw file</span>`,
		`&lt;b&gt;.go`,
	} {
		if !strings.Contains(body, want) {
			t.Errorf("missing %s", want)
		}
	}
	if strings.Contains(body, "<script>alert") || strings.Contains(body, "<b>.go") {
		t.Fatal("source or a name was not escaped")
	}
	for name, want := range map[string]string{
		"empty.txt":      "This file is empty.",
		"bin.dat":        "binary or not valid UTF-8",
		"big.txt":        `Showing the first 2000 lines (32.0 kB) of 160.0 kB.`,
		"src/%3Cb%3E.go": `<h1 id="rd-doc-title" class="rd-doc-title">`,
	} {
		w := f.get("code", "/__redrop/browse/"+name+"?redrop-version=1", "document")
		if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), want) {
			t.Errorf("%s: status %d, missing %q", name, w.Code, want)
		}
	}
	// The raw link answers the stored bytes, unchanged by the code browser.
	if raw := f.get("code", "/__redrop/v/1/README.md", "iframe"); raw.Body.String() != readmeSource || raw.Header().Get("Content-Type") != "text/markdown; charset=utf-8" {
		t.Fatalf("raw README: %q %s", raw.Body.String(), raw.Header().Get("Content-Type"))
	}
	// A Markdown file shows its source and the rendered/source switch as links.
	md := f.get("code", "/__redrop/browse/README.md?redrop-version=1", "document").Body.String()
	for _, want := range []string{`href="/__redrop/browse/README.md?redrop-version=1&amp;redrop-view=rendered" aria-current="page">Rendered`, `data-markdown data-images=`, `id="L1"`} {
		if !strings.Contains(md, want) {
			t.Errorf("markdown view: missing %s", want)
		}
	}
	source := f.get("code", "/__redrop/browse/README.md?redrop-version=1&redrop-view=source", "document").Body.String()
	if strings.Contains(source, "data-markdown ") || !strings.Contains(source, `redrop-view=source" aria-current="page">Source`) {
		t.Error("the source choice still renders")
	}
	// A directory named without its slash redirects, keeping the query.
	w := f.get("code", "/__redrop/browse/src?redrop-version=1&redrop-view=source", "document")
	if w.Code != http.StatusMovedPermanently || w.Header().Get("Location") != "/__redrop/browse/src/?redrop-version=1&redrop-view=source" {
		t.Fatalf("directory redirect %d %q", w.Code, w.Header().Get("Location"))
	}
	// Default links follow the current version; pinned links stay pinned.
	current := f.get("code", "/__redrop/browse/src/main.go", "document").Body.String()
	if !strings.Contains(current, "package v2") || !strings.Contains(current, `data-source="/__redrop/source/src/main.go?redrop-version=2"`) ||
		strings.Contains(current, "Viewing version") || !strings.Contains(current, `href="/__redrop/browse/"`) || strings.Contains(current, `href="/__redrop/browse/?redrop-version=2"`) {
		t.Fatal("the current view pins its links")
	}
}

func TestBrowseUniformMisses(t *testing.T) {
	f := newBrowseFixture(t)
	want := f.get("", "/", "document")
	if want.Code != http.StatusNotFound {
		t.Fatal(want.Code)
	}
	paths := []string{
		"/__redrop/browse", "/__redrop/source", "/__redrop/source/", "/__redrop/browse/missing.go",
		"/__redrop/browse/src/../README.md", "/__redrop/browse/src/%2e%2e/README.md", "/__redrop/browse/src%2Fmain.go",
		"/__redrop/browse/src%5Cmain.go", "/__redrop/browse/%2e%2e/", "/__redrop/browse/./README.md",
		"/__redrop/browse/__redrop/v/1/", "/__redrop/browse/src/%252e%252e/",
		"/__redrop/browse/nope/", "/__redrop/browse/?redrop-version=0", "/__redrop/browse/?redrop-version=01",
		"/__redrop/browse/?redrop-version=9", "/__redrop/browse/?redrop-version=1&redrop-version=1",
		"/__redrop/browse/?redrop-cursor=forged", "/__redrop/browse/README.md?redrop-format=tree",
		"/__redrop/source/README.md", "/__redrop/source/README.md?redrop-version=x", "/__redrop/source/src/",
		"/__redrop/source/missing.txt?redrop-version=1",
	}
	for _, p := range paths {
		for _, id := range []string{"code", "e2e", ""} {
			got := f.get(id, p, "document")
			if got.Code != want.Code || got.Body.String() != want.Body.String() {
				t.Errorf("%s on %q: status %d, not the uniform miss", p, id, got.Code)
			}
		}
	}
	// An encrypted artifact has no server-rendered view: its one browse page
	// is the encrypted code browser (e2e_browse.go), which names no file.
	if got := f.get("e2e", "/__redrop/browse/", "document"); got.Code != http.StatusOK || !strings.Contains(got.Body.String(), `id="rd-e2e-browse"`) || strings.Contains(got.Body.String(), "rd-files") {
		t.Fatalf("e2e browse: %d", got.Code)
	}
}

func TestBrowseOldVersionsOff(t *testing.T) {
	f := newBrowseFixture(t)
	if w := f.get("code", "/__redrop/source/src/main.go?redrop-version=1", "empty"); w.Code != http.StatusOK || w.Body.String() != crlfSource {
		t.Fatalf("old version source while allowed: %d", w.Code)
	}
	f.update("code", store.ArtifactUpdate{OldVersions: ptr(false)})
	for _, p := range []string{"/__redrop/source/src/main.go?redrop-version=1", "/__redrop/browse/?redrop-version=1"} {
		if w := f.get("code", p, "empty"); w.Code != http.StatusNotFound {
			t.Fatalf("%s with older versions off: %d", p, w.Code)
		}
	}
	// The current version stays readable; when it stops being current, its
	// reads stop too: an ETag is not an access grant.
	w := f.get("code", "/__redrop/source/src/main.go?redrop-version=2", "empty")
	if w.Code != http.StatusOK {
		t.Fatal(w.Code)
	}
	etag := w.Header().Get("ETag")
	f.setCurrent("code", 1)
	if w := f.get("code", "/__redrop/source/src/main.go?redrop-version=2", "empty", "If-Match", etag); w.Code != http.StatusNotFound {
		t.Fatalf("formerly current version: %d", w.Code)
	}
	if w := f.get("code", "/__redrop/browse/", "document"); w.Code != http.StatusOK || strings.Contains(w.Body.String(), "data-pin") {
		t.Fatal("pinned links offered while older versions are off")
	}
}

func TestSourceEndpoint(t *testing.T) {
	f := newBrowseFixture(t)
	w := f.get("code", "/__redrop/source/src/main.go?redrop-version=1", "empty")
	h := w.Header()
	if w.Code != http.StatusOK || w.Body.String() != crlfSource {
		t.Fatalf("status %d, exact bytes %t", w.Code, w.Body.String() == crlfSource)
	}
	for name, want := range map[string]string{
		"Content-Type": "text/plain; charset=utf-8", "X-Content-Type-Options": "nosniff",
		"Cache-Control": "private, no-cache", "Content-Security-Policy": "default-src 'none'; sandbox",
		"Cross-Origin-Resource-Policy": "same-origin", "Access-Control-Allow-Origin": "",
	} {
		if h.Get(name) != want {
			t.Errorf("%s = %q, want %q", name, h.Get(name), want)
		}
	}
	etag := h.Get("ETag")
	if !regexp.MustCompile(`^"[0-9a-f]{64}"$`).MatchString(etag) {
		t.Fatalf("ETag %q", etag)
	}
	// A stale snapshot precondition is refused, never answered with other bytes.
	if w := f.get("code", "/__redrop/source/src/main.go?redrop-version=2", "empty", "If-Match", etag); w.Code != http.StatusPreconditionFailed || strings.Contains(w.Body.String(), "package") {
		t.Fatalf("stale If-Match: %d", w.Code)
	}
	if w := f.get("code", "/__redrop/source/src/main.go?redrop-version=1", "empty", "If-Match", etag); w.Code != http.StatusOK {
		t.Fatalf("matching If-Match: %d", w.Code)
	}
	if w := f.get("code", "/__redrop/source/src/main.go?redrop-version=1", "empty", "If-None-Match", etag); w.Code != http.StatusNotModified || w.Body.Len() != 0 {
		t.Fatalf("revalidation: %d", w.Code)
	}
	// Bounded to the enhanced cap, cut on a code point.
	if w := f.get("code", "/__redrop/source/huge.txt?redrop-version=1", "empty"); w.Code != http.StatusOK || w.Body.Len() != 8<<20 {
		t.Fatalf("huge: %d, %d bytes", w.Code, w.Body.Len())
	}
	if w := f.get("code", "/__redrop/source/empty.txt?redrop-version=1", "empty"); w.Code != http.StatusOK || w.Body.Len() != 0 {
		t.Fatalf("empty: %d", w.Code)
	}
	// Binary before the first chunk is an error status; after it, an abort.
	if w := f.get("code", "/__redrop/source/bin.dat?redrop-version=1", "empty"); w.Code != http.StatusUnsupportedMediaType || strings.Contains(w.Body.String(), "abc") {
		t.Fatalf("binary: %d", w.Code)
	}
	func() {
		defer func() {
			if r := recover(); r != http.ErrAbortHandler {
				t.Fatalf("late binary: recovered %v, want the abort", r)
			}
		}()
		f.get("code", "/__redrop/source/late-binary.txt?redrop-version=1", "empty")
	}()
	if w := f.get("code", "/__redrop/source/src/main.go?redrop-version=1", "empty"); w.Body.String() != crlfSource {
		t.Fatal("source after an abort")
	}
}

func TestBrowseCounting(t *testing.T) {
	f := newBrowseFixture(t)
	before := f.views("code")
	for _, req := range []struct{ target, dest string }{
		{"/__redrop/source/src/main.go?redrop-version=1", "empty"},
		{"/__redrop/browse/docs/?redrop-format=tree&redrop-version=1", "empty"},
		{"/__redrop/browse/src/main.go", "iframe"},
	} {
		f.get("code", req.target, req.dest)
	}
	if got := f.views("code"); got != before {
		t.Fatalf("subresources counted %d views", got-before)
	}
	f.get("code", "/__redrop/browse/src/main.go", "document")
	if got := f.views("code"); got != before+1 {
		t.Fatalf("top-level visit counted %d views", got-before)
	}
}

func TestBrowseGate(t *testing.T) {
	f := newBrowseFixture(t)
	target := "/__redrop/browse/src/main.go?redrop-version=1"
	w := f.get("gated", target, "document")
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `name="next" value="/__redrop/browse/src/main.go?redrop-version=1"`) {
		t.Fatalf("gate keeps the destination: %d", w.Code)
	}
	if safeNext(target) != target || safeNext("/__redrop/source/src/main.go?redrop-version=1") != "/" || safeNext("/__redrop/browse/../x") != "/" || safeNext("/__redrop/v/1/") != "/" {
		t.Fatal("safeNext")
	}
	// Open redirects back to the view; the browser keeps the #L10 fragment of the form action.
	r := httptest.NewRequest(http.MethodPost, "https://"+f.artifact("gated").Slug+".usercontent.example/__redrop/open", strings.NewReader("next="+url.QueryEscape(target)))
	r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	r.Header.Set("Sec-Fetch-Site", "same-origin")
	r.RemoteAddr = "192.0.2.1:12345"
	open := httptest.NewRecorder()
	f.h.ServeHTTP(open, r)
	if open.Code != http.StatusSeeOther || open.Header().Get("Location") != target {
		t.Fatalf("open: %d %q", open.Code, open.Header().Get("Location"))
	}
	// Typed fetches get no gate page and record no link-preview impression.
	before := f.artifact("gated").Previews
	for _, p := range []string{"/__redrop/source/src/main.go?redrop-version=1", "/__redrop/browse/?redrop-format=tree"} {
		w := f.get("gated", p, "empty", "User-Agent", "Slackbot-LinkExpanding 1.0")
		if w.Code != http.StatusForbidden || strings.Contains(w.Body.String(), "<form") {
			t.Fatalf("%s: %d", p, w.Code)
		}
	}
	if f.artifact("gated").Previews != before {
		t.Fatal("typed fetches recorded gate impressions")
	}
}

func TestBrowseTreeAndPaging(t *testing.T) {
	f := newBrowseFixture(t)
	w := f.get("code", "/__redrop/browse/many/?redrop-format=tree&redrop-version=1", "empty")
	if w.Code != http.StatusOK || w.Header().Get("Content-Type") != "application/json; charset=utf-8" || w.Header().Get("Content-Security-Policy") != "default-src 'none'; sandbox" {
		t.Fatalf("tree: %d %v", w.Code, w.Header())
	}
	var page struct {
		Entries []struct {
			Name, Browse, Raw, Tree string
			Dir                     bool
		}
		Next string
	}
	if err := json.Unmarshal(w.Body.Bytes(), &page); err != nil {
		t.Fatal(err)
	}
	if len(page.Entries) != 200 || page.Entries[0].Name != "f1000.txt" || page.Entries[0].Browse != "/__redrop/browse/many/f1000.txt?redrop-version=1" || page.Entries[0].Raw != "/__redrop/v/1/many/f1000.txt" {
		t.Fatalf("first page: %d entries, %+v", len(page.Entries), page.Entries[0])
	}
	if !strings.HasPrefix(page.Next, "/__redrop/browse/many/?") || !strings.Contains(page.Next, "redrop-format=tree") {
		t.Fatalf("next %q", page.Next)
	}
	w = f.get("code", page.Next, "empty")
	if err := json.Unmarshal(w.Body.Bytes(), &page); err != nil || len(page.Entries) != 6 || page.Next != "" {
		t.Fatalf("second page: %v %d %q", err, len(page.Entries), page.Next)
	}
	// The HTML listing pages the same way, with ordinary links.
	html := f.get("code", "/__redrop/browse/many/?redrop-version=1", "document").Body.String()
	if strings.Count(html, `<td class="rd-num">`) != 200 || !strings.Contains(html, `">Next files</a>`) {
		t.Fatal("HTML listing paging")
	}
	src := f.get("code", "/__redrop/browse/src/?redrop-format=tree&redrop-version=1", "empty").Body.String()
	if !strings.Contains(src, `"name":"a%41.txt","dir":false,"size":16,"icon":"document","label":"Text","browse":"","raw":"/__redrop/v/1/src/a%2541.txt"`) {
		t.Fatalf("an unbrowsable name is raw only: %s", src)
	}
}

func TestBrowseLinks(t *testing.T) {
	f := newBrowseFixture(t)
	// A folder's listing links its code view, pinned to the older version.
	w := f.get("code", "/__redrop/v/1/docs/", "iframe")
	if !strings.Contains(w.Body.String(), `<a href="/__redrop/browse/docs/?redrop-version=1">Browse files</a>`) {
		t.Fatalf("listing: %s", w.Body)
	}
	// The viewer panel of a bundle links its files.
	viewer := f.get("code", "/", "document").Body.String()
	if !strings.Contains(viewer, `<a href="/__redrop/browse/">Browse files</a>`) {
		t.Fatal("viewer panel has no browse link")
	}
}

func TestSourceLines(t *testing.T) {
	for _, tt := range []struct {
		text string
		want []string
	}{
		{"", nil},
		{"a", []string{"a"}},
		{"a\n", []string{"a\n"}},
		{"a\r\nb\rc\n\nd", []string{"a&#13;\n", "b&#13;", "c\n", "\n", "d"}},
		{"<&>\"'", []string{"&lt;&amp;&gt;&#34;&#39;"}},
	} {
		var got []string
		for i, line := range sourceLines(tt.text) {
			if line.N != i+1 {
				t.Fatal("numbering")
			}
			got = append(got, string(line.HTML))
		}
		if strings.Join(got, "|") != strings.Join(tt.want, "|") {
			t.Errorf("%q: got %q want %q", tt.text, got, tt.want)
		}
	}
}

// TestFileTypes: every type draws an icon the contract lists, with a label the
// folder column's JSON can carry.
func TestFileTypes(t *testing.T) {
	types := []fileType{folderType, otherType}
	for _, typ := range typesByExtension {
		types = append(types, typ)
	}
	for _, typ := range types {
		if !slices.Contains(webcontract.FileTypeIcons, typ.Icon) || len(webcontract.Icons[typ.Icon]) == 0 {
			t.Errorf("type %s has icon %q, which the contract does not draw", typ.Label, typ.Icon)
		}
		if typ.Label == "" || len(typ.Label) > 64 {
			t.Errorf("label %q", typ.Label)
		}
	}
	for name, want := range map[string]fileType{"a.PNG": {"Image", "image"}, "notes.text": {"Text", "document"}, "Makefile": otherType} {
		if got := typeOf(name); got != want {
			t.Errorf("typeOf(%q) = %v, want %v", name, got, want)
		}
	}
}

// TestBrowseRowParity: a folder's entries come from the same rows in the
// listing page, the folder column and its JSON, so what a name links to, its
// icon and its type label cannot differ between what the server renders and
// what the page's script fetches.
func TestBrowseRowParity(t *testing.T) {
	f := newBrowseFixture(t)
	const dir = "/__redrop/browse/src/"
	var tree struct {
		Entries []treeEntry
	}
	if err := json.Unmarshal(f.get("code", dir+"?redrop-format=tree&redrop-version=1", "empty").Body.Bytes(), &tree); err != nil {
		t.Fatal(err)
	}
	html := f.get("code", dir+"?redrop-version=1", "document").Body.String()
	if len(tree.Entries) < 3 {
		t.Fatalf("fixture lost its entries: %+v", tree.Entries)
	}
	for _, e := range tree.Entries {
		typ := typeOf(e.Name)
		if e.Dir {
			typ = folderType
		}
		if e.Icon != typ.Icon || e.Label != typ.Label {
			t.Errorf("%s: JSON says %s/%s, the type table %s/%s", e.Name, e.Icon, e.Label, typ.Icon, typ.Label)
		}
		for _, link := range []string{e.Browse, e.Raw, e.Tree} {
			// Ampersands are escaped in attributes; the rest of a link is not.
			if link != "" && e.Tree != link && !strings.Contains(html, `href="`+strings.ReplaceAll(link, "&", "&amp;")+`"`) {
				t.Errorf("%s: the listing does not link %s", e.Name, link)
			}
		}
		if !strings.Contains(html, "<td>"+typ.Label+"</td>") {
			t.Errorf("%s: the listing does not show the label %q", e.Name, typ.Label)
		}
		if e.Dir && !strings.Contains(html, `data-tree-url="`+strings.ReplaceAll(e.Tree, "&", "&amp;")+`"`) {
			t.Errorf("%s: the folder column does not carry %s", e.Name, e.Tree)
		}
	}
}
