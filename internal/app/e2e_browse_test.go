package app

import (
	"context"
	"net/url"
	"path/filepath"
	"strings"
	"testing"

	"github.com/mrRedSun/redrop/internal/client"
	"github.com/mrRedSun/redrop/internal/content/ui"
	"github.com/mrRedSun/redrop/internal/content/ui/uitest"
	"github.com/mrRedSun/redrop/pkg/api"
)

const e2eBrowse = "/__redrop/browse/?redrop-e2e=1"

// TestE2EBrowsePage: an end-to-end encrypted link's code browser is one
// page that names no file (DESIGN.md "Encrypted code browser"). The server
// answers it after the usual gates, with the decryption data and the owner's
// browse setting, under a policy that connects only to the version space;
// every path, folder JSON and source request is the uniform miss.
func TestE2EBrowsePage(t *testing.T) {
	h := newHarness(t)
	c := client.New(h.srv.URL, h.setupAdmin())
	ctx := context.Background()
	dir := t.TempDir()
	writeFile(t, dir, "site/index.html", "<!doctype html><title>Secret plans</title><p>"+e2eSecret+"</p>")
	writeFile(t, dir, "site/docs/notes.txt", e2eSecret+" in a note")
	a, key, err := c.ShareE2E(ctx, &client.Source{Path: filepath.Join(dir, "site")}, client.PublishOptions{}, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	host := "http://" + hostOf(t, a.URL)
	entry := uitest.Assets(t).Entry(ui.EncryptedBrowseEntry)

	r := h.fetchContent(a.URL, e2eBrowse, nil, docHeaders...)
	expectStatus(t, r, 200, "encrypted code browser")
	page := body(r)
	for _, secret := range []string{e2eSecret, "notes.txt", "docs", "index.html", "Secret plans", key.String()} {
		if strings.Contains(page, secret) {
			t.Fatalf("the page holds %q: %s", secret, page)
		}
	}
	if !strings.Contains(page, `<script type="module" src="`+entry.Script+`"></script>`) || strings.Contains(page, "data-browse-files") {
		t.Fatalf("page: %s", page)
	}
	if viewerAttr(t, page, "artifact") != a.ID || viewerAttr(t, page, "version") != "1" || viewerAttr(t, page, "current") != "1" ||
		viewerAttr(t, page, "key-check") != a.E2EKeyCheck || viewerAttr(t, page, "src") != "/__redrop/v/1/" {
		t.Fatalf("page data: %s", page)
	}
	csp := r.Header.Get("Content-Security-Policy")
	for _, want := range []string{"script-src " + host + entry.Script + " ", "worker-src " + host + entry.Workers[0] + " ", "connect-src " + host + "/__redrop/v/;", "frame-ancestors 'none'"} {
		if !strings.Contains(csp, want) {
			t.Fatalf("CSP %q lacks %q", csp, want)
		}
	}
	for _, refused := range []string{"'unsafe-inline'", "'self' 'unsafe", "/__redrop/browse/ ", "/__redrop/source/", "/__redrop/feedback", "frame-src", "e2e-sw.js"} {
		if strings.Contains(csp, refused) {
			t.Fatalf("CSP %q allows %q", csp, refused)
		}
	}
	if got, err := c.GetArtifact(ctx, a.ID); err != nil || got.Views != 1 {
		t.Fatalf("a top-level browse visit counts once: %+v %v", got, err)
	}

	// The server has no names to answer: paths, the folder JSON, the source
	// stream and anything but a page load are the uniform miss.
	for _, p := range []string{"/__redrop/browse/docs/", "/__redrop/browse/docs/notes.txt", "/__redrop/browse/?redrop-e2e=1&redrop-format=tree",
		"/__redrop/browse/?redrop-e2e=1&redrop-cursor=1", "/__redrop/source/docs/notes.txt?redrop-version=1", "/__redrop/source/0?redrop-version=1"} {
		expectStatus(t, h.fetchContent(a.URL, p, nil, docHeaders...), 404, p)
	}
	for _, headers := range [][]string{fetchHeaders, frameHeaders, nil} {
		expectStatus(t, h.fetchContent(a.URL, e2eBrowse, nil, headers...), 404, "not a page load")
	}
	// A key that arrived in the query gets the damaged link page.
	if r := h.fetchContent(a.URL, "/__redrop/browse/?k="+key.String(), nil, docHeaders...); r.StatusCode != 400 || !strings.Contains(body(r), "This link is damaged") {
		t.Fatalf("damaged link: %d", r.StatusCode)
	}

	// The viewer's panel links here, hidden until its script applies the
	// browse rule; the owner's setting reaches both pages.
	viewer := body(h.fetchContent(a.URL, "/", nil, docHeaders...))
	if !strings.Contains(viewer, `<p class="rd-browse-files" id="rd-e2e-browse-files" hidden><a href="`+strings.ReplaceAll(e2eBrowse, "&", "&amp;")+`">Browse files</a></p>`) || strings.Contains(viewer, "data-browse-files") {
		t.Fatalf("viewer panel: %s", viewer)
	}
	on := true
	if _, err := c.UpdateArtifact(ctx, a.ID, &api.UpdateArtifactRequest{BrowseFiles: &on}); err != nil {
		t.Fatal(err)
	}
	for _, p := range []string{"/", e2eBrowse} {
		if page := body(h.fetchContent(a.URL, p, nil, docHeaders...)); !strings.Contains(page, " data-browse-files") {
			t.Fatalf("%s lacks the owner's setting: %s", p, page)
		}
	}

	// Older versions follow ?redrop-version, only while viewers may open them.
	if _, err := c.UpdateE2E(ctx, a.ID, key, &client.Source{Path: filepath.Join(dir, "site")}, client.VersionOptions{}, nil); err != nil {
		t.Fatal(err)
	}
	old := e2eBrowse + "&redrop-version=1"
	expectStatus(t, h.fetchContent(a.URL, old, nil, docHeaders...), 404, "older version while closed")
	if _, err := c.UpdateArtifact(ctx, a.ID, &api.UpdateArtifactRequest{OldVersions: &on}); err != nil {
		t.Fatal(err)
	}
	r = h.fetchContent(a.URL, old, nil, docHeaders...)
	expectStatus(t, r, 200, "older version")
	page = body(r)
	if viewerAttr(t, page, "version") != "1" || viewerAttr(t, page, "current") != "2" || !strings.Contains(page, "Viewing version 1 of 2") ||
		!strings.Contains(page, `href="`+strings.ReplaceAll(e2eBrowse, "&", "&amp;")+`"`) || !strings.Contains(page, " data-pin") {
		t.Fatalf("older version page: %s", page)
	}
}

// TestE2EBrowseGate: a gated link shows its gate on the browse page, and
// Open returns to it; revoking ends it like every other page of the link.
func TestE2EBrowseGate(t *testing.T) {
	h := newHarness(t)
	c := client.New(h.srv.URL, h.setupAdmin())
	ctx := context.Background()
	page := writeFile(t, t.TempDir(), "notes.md", "# "+e2eSecret)
	a, _, err := c.ShareE2E(ctx, &client.Source{Path: page}, client.PublishOptions{Password: "hunter22"}, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	r := h.fetchContent(a.URL, e2eBrowse, nil, docHeaders...)
	if r.StatusCode != 200 || !strings.Contains(body(r), "password protected") {
		t.Fatal("no gate on the browse page")
	}
	r = h.content("POST", a.URL, "/__redrop/open", url.Values{"password": {"hunter22"}, "next": {e2eBrowse}}, "")
	expectStatus(t, r, 303, "open")
	if got := r.Header.Get("Location"); got != e2eBrowse {
		t.Fatalf("Open returns to %q", got)
	}
	visit := r.Cookies()
	if !strings.Contains(body(h.fetchContent(a.URL, e2eBrowse, visit, docHeaders...)), "data-e2e") {
		t.Fatal("no browse page during the visit")
	}
	revoked := true
	if _, err := c.UpdateArtifact(ctx, a.ID, &api.UpdateArtifactRequest{Revoked: &revoked}); err != nil {
		t.Fatal(err)
	}
	for _, p := range []string{e2eBrowse, "/__redrop/v/1/manifest"} {
		expectStatus(t, h.fetchContent(a.URL, p, visit, docHeaders...), 404, "revoked "+p)
	}
}
