package app

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/mrRedSun/redrop/internal/client"
	"github.com/mrRedSun/redrop/internal/content/ui"
	"github.com/mrRedSun/redrop/internal/content/ui/uitest"
	"github.com/mrRedSun/redrop/internal/review"
	"github.com/mrRedSun/redrop/internal/store"
	"github.com/mrRedSun/redrop/pkg/api"
)

// Review guides on the content host (DESIGN.md "Review guides"): publishing
// the kind, the page and downloads, and the two response endpoints with
// their checks, run through the real handler.

func reviewFixture(t *testing.T) client.ReviewFiles {
	t.Helper()
	dir := filepath.Join("..", "review", "testdata")
	f, err := client.ReadReviewFiles(filepath.Join(dir, "tiny-guide.json"), filepath.Join(dir, "tiny.diff"))
	if err != nil {
		t.Fatal(err)
	}
	return f
}

func (h *harness) publishReview(c *client.Client, opts client.ReviewOptions) *api.Artifact {
	h.t.Helper()
	a, err := c.PublishReview(context.Background(), reviewFixture(h.t), opts)
	if err != nil {
		h.t.Fatal(err)
	}
	return a
}

// eventID is a 22-character id, distinct for each n.
func eventID(prefix string, n int) string {
	s := fmt.Sprintf("%s%d", prefix, n)
	return s + strings.Repeat("x", 22-len(s))
}

func (h *harness) reviewPost(artifactURL, path string, payload any, cookies ...*http.Cookie) (*http.Response, string) {
	h.t.Helper()
	return h.send("POST", artifactURL, path, payload, sameOrigin(artifactURL), cookies...)
}

func appendBody(version, seq int, event map[string]any) map[string]any {
	return map[string]any{"version": version, "expectedSeq": seq, "event": event}
}

func verdictEvent(id string) map[string]any {
	return map[string]any{"v": 1, "type": "verdict.set", "id": id, "stopId": "docs", "verdict": "looks-good"}
}

func TestReviewPublishAndServe(t *testing.T) {
	h := newHarness(t)
	c := client.New(h.srv.URL, h.setupAdmin())
	a := h.publishReview(c, client.ReviewOptions{})
	if a.Kind != api.KindReview || a.Title != "Review guide" || a.Files != 2 {
		t.Fatalf("artifact %+v", a)
	}
	// The page: after the gate (none here), the review entry with its data
	// attributes, and a fallback that names the review, links its files and
	// says who can read responses.
	r, page := h.send("GET", a.URL, "/", nil, nav)
	expectStatus(t, r, http.StatusOK, "review page")
	entry := uitest.Entry(t, ui.ReviewEntry)
	for _, want := range []string{
		"Greet() with an empty name", "The server operator can read this review.", `data-version="1"`, `data-current="1"`,
		`data-state="/__redrop/review/state"`, `data-events="/__redrop/review/events"`, "guide.json?redrop-version=1",
		`data-highlight-worker="/__redrop/assets/highlight-worker-12345678.js"`, `data-markdown-worker="/__redrop/assets/markdown-worker-12345678.js"`,
		`<script type="module" src="` + entry.Script + `">`, `<link rel="stylesheet" href="` + entry.CSS[0] + `">`,
	} {
		if !strings.Contains(page, want) {
			t.Fatalf("page lacks %q:\n%s", want, page)
		}
	}
	origin := strings.TrimSuffix(a.URL, "/")
	wantPolicy := "default-src 'none'; script-src " + uitest.Sources(origin, entry.Scripts) + "; style-src " + uitest.Sources(origin, entry.Styles) +
		"; font-src " + uitest.Sources(origin, entry.Fonts) +
		"; img-src " + origin + "/__redrop/apple-touch-icon.png " + origin + "/__redrop/favicon.ico " + origin + "/__redrop/favicon.svg" +
		"; worker-src " + uitest.Sources(origin, entry.Workers) +
		"; connect-src " + origin + "/change.diff " + origin + "/guide.json " + origin + "/__redrop/review/events " + origin + "/__redrop/review/state" +
		"; form-action 'none'; base-uri 'none'; frame-ancestors 'none'"
	if csp := r.Header.Get("Content-Security-Policy"); csp != wantPolicy {
		t.Fatalf("page policy\n got %s\nwant %s", csp, wantPolicy)
	}
	// The typed downloads are the exact bytes, as data.
	files := reviewFixture(t)
	for name, want := range map[string][]byte{"/guide.json": files.Guide, "/change.diff": files.Diff} {
		r, got := h.send("GET", a.URL, name, nil, map[string]string{"Sec-Fetch-Dest": "empty"})
		expectStatus(t, r, http.StatusOK, name)
		if got != string(want) || r.Header.Get("Content-Security-Policy") != "sandbox; default-src 'none'; frame-ancestors 'none'" ||
			r.Header.Get("Cross-Origin-Resource-Policy") != "same-origin" || r.Header.Get("Cache-Control") != "private, no-store" ||
			r.Header.Get("X-Content-Type-Options") != "nosniff" || r.Header.Get("ETag") == "" {
			t.Fatalf("%s: %d bytes, headers %v", name, len(got), r.Header)
		}
	}
	if ct := h.content("GET", a.URL, "/change.diff", nil, "").Header.Get("Content-Type"); ct != "text/plain; charset=utf-8" {
		t.Fatalf("diff type %q", ct)
	}
	if v := h.views(c, a.ID); v != 1 {
		t.Fatalf("views %d: only the page counts", v)
	}
	// Nothing else is on the link: no site, versions path, browser or feedback.
	for _, p := range []string{"/index.html", "/greet.go", "/__redrop/v/1/guide.json", "/__redrop/browse/", "/__redrop/source/guide.json"} {
		r, _ := h.send("GET", a.URL, p, nil, nav)
		if r.StatusCode != http.StatusNotFound {
			t.Fatalf("%s: %d", p, r.StatusCode)
		}
	}
	want, wantBody := h.send("POST", a.URL, "/__redrop/nope", okComment(1), sameOrigin(a.URL))
	got, gotBody := h.send("POST", a.URL, "/__redrop/feedback", okComment(1), sameOrigin(a.URL))
	sameResponse(t, "feedback on a review", got, gotBody, want, wantBody)
	// Older versions only as viewers may open them.
	if r, _ := h.send("GET", a.URL, "/guide.json?redrop-version=1", nil, nav); r.StatusCode != http.StatusOK {
		t.Fatalf("the current version by number: %d", r.StatusCode)
	}
}

// An earlier round's page is read-only: it names the current version, and
// its policy reaches the two members but not the review endpoints.
func TestReviewEarlierRoundPage(t *testing.T) {
	h := newHarness(t)
	c := client.New(h.srv.URL, h.setupAdmin())
	a := h.publishReview(c, client.ReviewOptions{OldVersions: true})
	if _, err := c.PublishReviewVersion(context.Background(), a.ID, reviewFixture(t), 1, true, ""); err != nil {
		t.Fatal(err)
	}
	r, page := h.send("GET", a.URL, "/?redrop-version=1", nil, nav)
	expectStatus(t, r, http.StatusOK, "earlier round")
	for _, want := range []string{`data-version="1"`, `data-current="2"`, "read-only: version 2 is the current round", "change.diff?redrop-version=1"} {
		if !strings.Contains(page, want) {
			t.Fatalf("page lacks %q:\n%s", want, page)
		}
	}
	csp := r.Header.Get("Content-Security-Policy")
	origin := strings.TrimSuffix(a.URL, "/")
	if !strings.Contains(csp, "; connect-src "+origin+"/change.diff "+origin+"/guide.json; ") || strings.Contains(csp, "/__redrop/review/") {
		t.Fatalf("earlier round policy %s", csp)
	}
	r, page = h.send("GET", a.URL, "/", nil, nav)
	if !strings.Contains(page, `data-version="2"`) || !strings.Contains(r.Header.Get("Content-Security-Policy"), origin+"/__redrop/review/events") {
		t.Fatalf("current round page %s", r.Header.Get("Content-Security-Policy"))
	}
}

func rawArchive(t *testing.T, members map[string]string, order ...string) string {
	t.Helper()
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gz)
	for _, name := range order {
		tw.WriteHeader(&tar.Header{Name: name, Mode: 0o644, Typeflag: tar.TypeReg, Size: int64(len(members[name]))})
		tw.Write([]byte(members[name]))
	}
	tw.Close()
	gz.Close()
	path := filepath.Join(t.TempDir(), "review.tar.gz")
	if err := os.WriteFile(path, buf.Bytes(), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestReviewPublicationRules(t *testing.T) {
	h := newHarness(t)
	c := client.New(h.srv.URL, h.setupAdmin())
	ctx := context.Background()
	files := reviewFixture(t)
	publishRaw := func(path string, mutate func(*api.CreateArtifactRequest)) error {
		id, sum, err := c.UploadFile(ctx, path, nil)
		if err != nil {
			t.Fatal(err)
		}
		req := &api.CreateArtifactRequest{PublishRequest: api.PublishRequest{UploadID: id, SHA256: sum, Kind: api.KindReview}}
		if mutate != nil {
			mutate(req)
		}
		_, err = c.CreateArtifact(ctx, req)
		return err
	}
	members := map[string]string{"guide.json": string(files.Guide), "change.diff": string(files.Diff), "extra.txt": "x"}
	for name, tc := range map[string]struct {
		order  []string
		mutate func(*api.CreateArtifactRequest)
		status int
		want   string
	}{
		"the members in either order": {[]string{"change.diff", "guide.json"}, nil, 0, ""},
		"an extra member":             {[]string{"guide.json", "change.diff", "extra.txt"}, nil, 400, "only guide.json and change.diff"},
		"a missing member":            {[]string{"guide.json"}, nil, 400, "both guide.json and change.diff"},
		"feedback":                    {[]string{"guide.json", "change.diff"}, func(r *api.CreateArtifactRequest) { r.Feedback = true }, 400, "feedback"},
		"end-to-end":                  {[]string{"guide.json", "change.diff"}, func(r *api.CreateArtifactRequest) { r.E2E = &api.E2EPublish{KeyCheck: "x", Version: 1} }, 400, "end-to-end"},
		"an entry page":               {[]string{"guide.json", "change.diff"}, func(r *api.CreateArtifactRequest) { r.Entry = "guide.json" }, 400, "entry"},
	} {
		err := publishRaw(rawArchive(t, members, tc.order...), tc.mutate)
		if tc.status == 0 {
			if err != nil {
				t.Fatalf("%s: %v", name, err)
			}
			continue
		}
		if client.StatusOf(err) != tc.status || !strings.Contains(err.Error(), tc.want) {
			t.Fatalf("%s: %v", name, err)
		}
	}
	stale := client.ReviewFiles{Guide: files.Guide, Diff: bytes.Replace(files.Diff, []byte("Says hello."), []byte("Says hi."), 1)}
	if _, err := c.PublishReview(ctx, stale, client.ReviewOptions{}); client.StatusOf(err) != 400 || !strings.Contains(err.Error(), "diff_sha256") {
		t.Fatalf("stale bytes: %v", err)
	}
	// Versions stay on one side of the line, in both directions.
	a := h.publishReview(c, client.ReviewOptions{})
	if _, err := c.Update(ctx, a.ID, &client.Source{Path: writeTemp(t, "index.html", "<p>x</p>")}, nil); client.ErrorCode(err) != api.CodeNotReview {
		t.Fatalf("an html version of a review: %v", err)
	}
	page := h.share(c, "<p>x</p>", client.PublishOptions{})
	if _, err := c.PublishReviewVersion(ctx, page.ID, files, 1, false, ""); client.ErrorCode(err) != api.CodeNotReview {
		t.Fatalf("a review version of a page: %v", err)
	}
	// An open round needs supersede and the right expected version.
	if _, err := c.PublishReviewVersion(ctx, a.ID, files, 1, false, ""); client.ErrorCode(err) != api.CodeReviewOpen {
		t.Fatalf("over an open round: %v", err)
	}
	if _, err := c.PublishReviewVersion(ctx, a.ID, files, 2, true, ""); client.ErrorCode(err) != api.CodeStaleVersion {
		t.Fatalf("a wrong expected version: %v", err)
	}
	v2, err := c.PublishReviewVersion(ctx, a.ID, files, 1, true, "Round two")
	if err != nil || v2.Version != 2 || v2.URL != a.URL {
		t.Fatalf("supersede: %+v %v", v2, err)
	}
	if _, err := c.ActivateVersion(ctx, a.ID, 1); client.ErrorCode(err) != api.CodeReviewOpen {
		t.Fatalf("rollback from an open round: %v", err)
	}
	for _, p := range []api.UpdateArtifactRequest{{Feedback: ptr(true)}, {SPA: ptr(true)}, {BrowseFiles: ptr(true)}} {
		if _, err := c.UpdateArtifact(ctx, a.ID, &p); client.StatusOf(err) != 400 {
			t.Fatalf("a viewer setting a review lacks: %v", err)
		}
	}
	if _, err := c.HoldLive(ctx, a.ID, "0123456789abcdef"); client.StatusOf(err) != 409 {
		t.Fatalf("live reload on a review: %v", err)
	}
}

func ptr[T any](v T) *T { return &v }

func writeTemp(t *testing.T, name, text string) string {
	t.Helper()
	p := filepath.Join(t.TempDir(), name)
	if err := os.WriteFile(p, []byte(text), 0o600); err != nil {
		t.Fatal(err)
	}
	return p
}

func TestReviewEndpointsClosedLikeUnknownPaths(t *testing.T) {
	h := newHarness(t)
	c := client.New(h.srv.URL, h.setupAdmin())
	page := h.share(c, "<p>x</p>", client.PublishOptions{})
	revoked := h.publishReview(c, client.ReviewOptions{})
	expired := h.publishReview(c, client.ReviewOptions{})
	open := h.publishReview(c, client.ReviewOptions{})
	if _, err := c.UpdateArtifact(context.Background(), revoked.ID, &api.UpdateArtifactRequest{Revoked: ptr(true)}); err != nil {
		t.Fatal(err)
	}
	h.expire(expired.ID)
	unknown := strings.Replace(open.URL, open.URL[len("http://"):strings.Index(open.URL, ".")], "amber-otter-quilt-river", 1)
	for name, a := range map[string]string{"not a review": page.URL, "revoked": revoked.URL, "expired": expired.URL, "unknown slug": unknown} {
		for _, path := range []string{"/__redrop/review/state", "/__redrop/review/events"} {
			hdr := sameOrigin(a)
			want, wantBody := h.send("POST", page.URL, "/__redrop/nope", map[string]any{"version": 1}, with(hdr, "Origin", strings.TrimSuffix(page.URL, "/")))
			got, gotBody := h.send("POST", a, path, map[string]any{"version": 1}, hdr)
			sameResponse(t, name+" "+path, got, gotBody, want, wantBody)
		}
	}
	for _, path := range []string{"/__redrop/review/state", "/__redrop/review/events"} {
		want, wantBody := h.send("GET", open.URL, "/__redrop/nope", nil, nav)
		got, gotBody := h.send("GET", open.URL, path, nil, nav)
		sameResponse(t, "GET "+path, got, gotBody, want, wantBody)
		r, _ := h.send("OPTIONS", open.URL, path, nil, map[string]string{"Origin": "https://evil.example", "Access-Control-Request-Method": "POST"})
		expectStatus(t, r, http.StatusMethodNotAllowed, "preflight")
		noCORS(t, r, "preflight")
	}
}

func TestReviewEndpointsRefuseOtherOriginsAndBodies(t *testing.T) {
	t.Setenv("REDROP_REVIEW_BURST", "100")
	h := newHarness(t)
	c := client.New(h.srv.URL, h.setupAdmin())
	a := h.publishReview(c, client.ReviewOptions{})
	other := h.publishReview(c, client.ReviewOptions{})
	hdr := sameOrigin(a.URL)
	state := map[string]any{"version": 1}
	for name, tc := range map[string]struct {
		hdr  map[string]string
		want int
	}{
		"no Origin":                   {with(hdr, "Origin", ""), http.StatusForbidden},
		"another artifact's Origin":   {with(hdr, "Origin", strings.TrimSuffix(other.URL, "/"), "Sec-Fetch-Site", "same-site"), http.StatusForbidden},
		"cross-site with this Origin": {with(hdr, "Sec-Fetch-Site", "cross-site"), http.StatusForbidden},
		"the dashboard":               {with(hdr, "Origin", "http://app.test", "Sec-Fetch-Site", "cross-site"), http.StatusForbidden},
		"form post":                   {with(hdr, "Content-Type", "application/x-www-form-urlencoded"), http.StatusUnsupportedMediaType},
		"text/plain":                  {with(hdr, "Content-Type", "text/plain"), http.StatusUnsupportedMediaType},
		"JSON with charset":           {with(hdr, "Content-Type", "application/json; charset=utf-8"), http.StatusOK},
		"no Fetch Metadata":           {with(hdr, "Sec-Fetch-Site", "", "Sec-Fetch-Mode", "", "Sec-Fetch-Dest", ""), http.StatusOK},
	} {
		r, b := h.send("POST", a.URL, "/__redrop/review/state", state, tc.hdr)
		expectStatus(t, r, tc.want, name)
		noCORS(t, r, name)
		if !strings.Contains(r.Header.Get("Content-Type"), "application/json") || r.Header.Get("Cache-Control") != "no-store" {
			t.Fatalf("%s: not a JSON no-store answer: %v %q", name, r.Header, b)
		}
	}
	for name, tc := range map[string]struct {
		path, body string
		want       int
	}{
		"a state body over 1 KiB":     {"/__redrop/review/state", `{"version":1,"pad":"` + strings.Repeat("x", 1100) + `"}`, http.StatusRequestEntityTooLarge},
		"an event body over 64 KiB":   {"/__redrop/review/events", `{"version":1,"expectedSeq":0,"event":{"body":"` + strings.Repeat("x", 70<<10) + `"}}`, http.StatusRequestEntityTooLarge},
		"trailing data":               {"/__redrop/review/state", `{"version":1} {}`, http.StatusBadRequest},
		"a duplicate member":          {"/__redrop/review/state", `{"version":1,"version":1}`, http.StatusBadRequest},
		"an unknown member":           {"/__redrop/review/state", `{"version":1,"x":1}`, http.StatusBadRequest},
		"stop.viewed":                 {"/__redrop/review/events", `{"version":1,"expectedSeq":0,"event":{"v":1,"type":"stop.viewed","id":"` + eventID("a", 1) + `","stopId":"docs"}}`, http.StatusBadRequest},
		"a client time":               {"/__redrop/review/events", `{"version":1,"expectedSeq":0,"event":{"v":1,"type":"verdict.set","id":"` + eventID("a", 1) + `","at":"2026-12-14T12:00:00Z","stopId":"docs","verdict":null}}`, http.StatusBadRequest},
		"an unknown stop":             {"/__redrop/review/events", `{"version":1,"expectedSeq":0,"event":{"v":1,"type":"verdict.set","id":"` + eventID("a", 1) + `","stopId":"nope","verdict":null}}`, http.StatusBadRequest},
		"lines the diff doesn't show": {"/__redrop/review/events", `{"version":1,"expectedSeq":0,"event":{"v":1,"type":"comment.added","id":"` + eventID("a", 1) + `","commentId":"` + eventID("c", 1) + `","stopId":"default-name","target":{"kind":"line","path":"greet.go","side":"new","start":8,"end":12},"body":"x"}}`, http.StatusBadRequest},
	} {
		r, _ := h.send("POST", a.URL, tc.path, tc.body, hdr)
		expectStatus(t, r, tc.want, name)
	}
}

func TestReviewResponsesFlow(t *testing.T) {
	t.Setenv("REDROP_REVIEW_BURST", "100")
	h := newHarness(t)
	c := client.New(h.srv.URL, h.setupAdmin())
	a := h.publishReview(c, client.ReviewOptions{})
	r, b := h.reviewPost(a.URL, "/__redrop/review/state", map[string]any{"version": 1})
	expectStatus(t, r, http.StatusOK, "state")
	if b != `{"version":1,"state":"open","lastSeq":0,"review":{"comments":[],"answers":[],"verdicts":[],"finished":null}}`+"\n" {
		t.Fatalf("empty state %s", b)
	}
	line := map[string]any{"kind": "line", "path": "greet.go", "side": "new", "start": 5, "end": 6}
	comment := map[string]any{"v": 1, "type": "comment.added", "id": eventID("e", 1), "name": "Sam", "commentId": eventID("c", 1), "stopId": "default-name", "target": line, "body": " Why? \u202e"}
	r, first := h.reviewPost(a.URL, "/__redrop/review/events", appendBody(1, 0, comment))
	expectStatus(t, r, http.StatusCreated, "comment")
	var ack struct {
		Seq   int            `json:"seq"`
		Event map[string]any `json:"event"`
	}
	json.Unmarshal([]byte(first), &ack)
	if ack.Seq != 1 || ack.Event["body"] != "Why?" || ack.Event["at"] == nil || ack.Event["quote"].(map[string]any)["text"] != "\tif name == \"\" {\n\t\tname = \"world\"" {
		t.Fatalf("acknowledgment %s", first)
	}
	// A lost acknowledgment: the same request replays the same answer.
	r, again := h.reviewPost(a.URL, "/__redrop/review/events", appendBody(1, 0, comment))
	expectStatus(t, r, http.StatusOK, "replay")
	if again != first {
		t.Fatalf("replay %s, want %s", again, first)
	}
	changed := map[string]any{}
	for k, v := range comment {
		changed[k] = v
	}
	changed["body"] = "Something else"
	r, b = h.reviewPost(a.URL, "/__redrop/review/events", appendBody(1, 1, changed))
	expectStatus(t, r, http.StatusConflict, "same id, other content")
	if !strings.Contains(b, `"id_conflict"`) {
		t.Fatalf("%s", b)
	}
	r, b = h.reviewPost(a.URL, "/__redrop/review/events", appendBody(1, 0, verdictEvent(eventID("e", 2))))
	expectStatus(t, r, http.StatusConflict, "stale sequence")
	if !strings.Contains(b, `"stale_state"`) {
		t.Fatalf("%s", b)
	}
	finish := map[string]any{"v": 1, "type": "review.finished", "id": eventID("e", 3), "verdict": "request-changes", "summary": "Add a test."}
	r, finished := h.reviewPost(a.URL, "/__redrop/review/events", appendBody(1, 1, finish))
	expectStatus(t, r, http.StatusCreated, "finish")
	r, b = h.reviewPost(a.URL, "/__redrop/review/events", appendBody(1, 2, verdictEvent(eventID("e", 4))))
	expectStatus(t, r, http.StatusConflict, "after finish")
	if !strings.Contains(b, `"finished"`) {
		t.Fatalf("%s", b)
	}
	// The finish's acknowledgment can be recovered after it was lost.
	r, b = h.reviewPost(a.URL, "/__redrop/review/events", appendBody(1, 1, finish))
	expectStatus(t, r, http.StatusOK, "a lost finish acknowledgment")
	if b != finished {
		t.Fatalf("finish replay %s, want %s", b, finished)
	}
	r, b = h.reviewPost(a.URL, "/__redrop/review/state", map[string]any{"version": 1})
	if !strings.Contains(b, `"state":"finished"`) || !strings.Contains(b, `"lastSeq":2`) || !strings.Contains(b, `"name":"Sam"`) {
		t.Fatalf("finished state %s", b)
	}
	// A second round supersedes nothing (the first is finished); the old tab can't write into it.
	files := reviewFixture(t)
	if _, err := c.PublishReviewVersion(context.Background(), a.ID, files, 1, false, ""); err != nil {
		t.Fatal(err)
	}
	r, b = h.reviewPost(a.URL, "/__redrop/review/events", appendBody(1, 2, verdictEvent(eventID("e", 5))))
	if r.StatusCode != http.StatusConflict || !strings.Contains(b, `"stale_version"`) {
		t.Fatalf("an old tab after a new round: %d %s", r.StatusCode, b)
	}
	r, b = h.reviewPost(a.URL, "/__redrop/review/state", map[string]any{"version": 2})
	if r.StatusCode != 200 || !strings.Contains(b, `"lastSeq":0`) {
		t.Fatalf("the new round starts empty: %s", b)
	}
	if views := h.views(c, a.ID); views != 0 {
		t.Fatalf("responses counted %d views", views)
	}
}

func TestReviewAccessFollowsTheLink(t *testing.T) {
	t.Setenv("REDROP_REVIEW_BURST", "100")
	h := newHarness(t)
	c := client.New(h.srv.URL, h.setupAdmin())
	ctx := context.Background()
	a := h.publishReview(c, client.ReviewOptions{Password: "hunter22"})
	r, b := h.reviewPost(a.URL, "/__redrop/review/state", map[string]any{"version": 1})
	if r.StatusCode != http.StatusForbidden || !strings.Contains(b, `"access_required"`) {
		t.Fatalf("locked: %d %s", r.StatusCode, b)
	}
	r = h.content("POST", a.URL, "/__redrop/open", url.Values{"password": {"hunter22"}, "next": {"/"}}, "")
	expectStatus(t, r, http.StatusSeeOther, "unlock")
	visit := r.Cookies()
	r, _ = h.reviewPost(a.URL, "/__redrop/review/events", appendBody(1, 0, verdictEvent(eventID("e", 1))), visit...)
	expectStatus(t, r, http.StatusCreated, "unlocked")
	// A password change ends the visit.
	if _, err := c.UpdateArtifact(ctx, a.ID, &api.UpdateArtifactRequest{Password: ptr("correct-horse")}); err != nil {
		t.Fatal(err)
	}
	r, _ = h.reviewPost(a.URL, "/__redrop/review/events", appendBody(1, 1, verdictEvent(eventID("e", 2))), visit...)
	expectStatus(t, r, http.StatusForbidden, "after a password change")
	// The owner's preview may respond too, as with feedback.
	r = h.do("POST", "/api/v1/artifacts/"+a.ID+"/preview", nil, true)
	expectStatus(t, r, http.StatusOK, "preview link")
	link, _ := url.Parse(decode[api.PreviewLink](t, r).URL)
	r = h.content("GET", a.URL, link.Path+"?"+link.RawQuery, nil, "")
	expectStatus(t, r, http.StatusSeeOther, "redeem the preview")
	r, _ = h.reviewPost(a.URL, "/__redrop/review/events", appendBody(1, 1, verdictEvent(eventID("e", 2))), r.Cookies()...)
	expectStatus(t, r, http.StatusCreated, "owner preview")
	// Revocation ends every visit at once.
	r = h.content("POST", a.URL, "/__redrop/open", url.Values{"password": {"correct-horse"}, "next": {"/"}}, "")
	visit = r.Cookies()
	if _, err := c.UpdateArtifact(ctx, a.ID, &api.UpdateArtifactRequest{Revoked: ptr(true)}); err != nil {
		t.Fatal(err)
	}
	r, _ = h.reviewPost(a.URL, "/__redrop/review/events", appendBody(1, 2, verdictEvent(eventID("e", 3))), visit...)
	expectStatus(t, r, http.StatusMethodNotAllowed, "revoked: the generic answer")
}

func TestReviewRateLimit(t *testing.T) {
	t.Setenv("REDROP_REVIEW_BURST", "2")
	t.Setenv("REDROP_REVIEW_PER_MINUTE", "1")
	h := newHarness(t)
	c := client.New(h.srv.URL, h.setupAdmin())
	a := h.publishReview(c, client.ReviewOptions{})
	for range 2 {
		r, _ := h.reviewPost(a.URL, "/__redrop/review/state", map[string]any{"version": 1})
		expectStatus(t, r, http.StatusOK, "within the burst")
	}
	r, b := h.reviewPost(a.URL, "/__redrop/review/state", map[string]any{"version": 1})
	if r.StatusCode != http.StatusTooManyRequests || r.Header.Get("Retry-After") == "" || !strings.Contains(b, "rate_limited") {
		t.Fatalf("over the burst: %d %v %s", r.StatusCode, r.Header, b)
	}
}

func TestReviewCommentCap(t *testing.T) {
	t.Setenv("REDROP_REVIEW_BURST", "1000")
	h := newHarness(t)
	c := client.New(h.srv.URL, h.setupAdmin())
	a := h.publishReview(c, client.ReviewOptions{})
	for i := range 500 {
		ev := map[string]any{"v": 1, "type": "comment.added", "id": eventID("e", i), "commentId": eventID("c", i), "stopId": "docs", "target": map[string]any{"kind": "stop"}, "body": "x"}
		r, b := h.reviewPost(a.URL, "/__redrop/review/events", appendBody(1, i, ev))
		if r.StatusCode != http.StatusCreated {
			t.Fatalf("comment %d: %d %s", i, r.StatusCode, b)
		}
	}
	ev := map[string]any{"v": 1, "type": "comment.added", "id": eventID("e", 500), "commentId": eventID("c", 500), "stopId": "docs", "target": map[string]any{"kind": "stop"}, "body": "x"}
	r, b := h.reviewPost(a.URL, "/__redrop/review/events", appendBody(1, 500, ev))
	if r.StatusCode != http.StatusConflict || !strings.Contains(b, `"review_full"`) {
		t.Fatalf("comment 501: %d %s", r.StatusCode, b)
	}
	// The finish still fits.
	fin := map[string]any{"v": 1, "type": "review.finished", "id": eventID("f", 1), "verdict": "comment", "summary": ""}
	r, _ = h.reviewPost(a.URL, "/__redrop/review/events", appendBody(1, 500, fin))
	expectStatus(t, r, http.StatusCreated, "finish after the cap")
}

// Two tabs racing on one sequence number: exactly one wins, the others are
// told the round changed. Retries of one event id commit it once.
func TestReviewConcurrentAppends(t *testing.T) {
	t.Setenv("REDROP_REVIEW_BURST", "1000")
	h := newHarness(t)
	c := client.New(h.srv.URL, h.setupAdmin())
	a := h.publishReview(c, client.ReviewOptions{})
	race := func(n int, event func(i int) map[string]any) []int {
		codes := make(chan int, n)
		for i := range n {
			go func() {
				r, _ := h.reviewPost(a.URL, "/__redrop/review/events", appendBody(1, 0, event(i)))
				codes <- r.StatusCode
			}()
		}
		out := make([]int, 0, n)
		for range n {
			out = append(out, <-codes)
		}
		return out
	}
	count := func(codes []int, want int) int {
		n := 0
		for _, c := range codes {
			if c == want {
				n++
			}
		}
		return n
	}
	codes := race(8, func(i int) map[string]any { return verdictEvent(eventID("r", i)) })
	if count(codes, http.StatusCreated) != 1 || count(codes, http.StatusConflict) != 7 {
		t.Fatalf("racing tabs: %v", codes)
	}
	st, err := c.ReviewStatus(context.Background(), a.ID, 1)
	if err != nil || st.LastSeq != 1 {
		t.Fatalf("status %+v %v", st, err)
	}
	b := h.publishReview(c, client.ReviewOptions{})
	a = b
	codes = race(8, func(int) map[string]any { return verdictEvent(eventID("same", 1)) })
	if count(codes, http.StatusCreated)+count(codes, http.StatusOK) != 8 || count(codes, http.StatusCreated) < 1 {
		t.Fatalf("retries of one id: %v", codes)
	}
	if st, _ := c.ReviewStatus(context.Background(), b.ID, 1); st.LastSeq != 1 {
		t.Fatalf("one id committed %d times", st.LastSeq)
	}
}

var updateReviewState = flag.Bool("update-review-state", false, "rewrite internal/review/testdata/state-bidi.json")

// TestReviewBidiMarksAreRemoved posts a comment and a name holding the
// implicit bidirectional marks the page refuses (LRM, RLM, ALM) and checks
// that the state the server returns has none. The state is kept as
// internal/review/testdata/state-bidi.json, which the page's decoder loads
// (web/review/contract/fixtures.test.ts): one stored field must never stop
// the round from loading for every reviewer. Regenerate it with
//
//	go test ./internal/app -run TestReviewBidiMarksAreRemoved -update-review-state
func TestReviewBidiMarksAreRemoved(t *testing.T) {
	t.Setenv("REDROP_REVIEW_BURST", "100")
	h := newHarness(t)
	c := client.New(h.srv.URL, h.setupAdmin())
	a := h.publishReview(c, client.ReviewOptions{})
	ev := map[string]any{"v": 1, "type": "comment.added", "id": eventID("e", 1), "name": "Sam\u200E", "commentId": eventID("c", 1), "stopId": "docs", "target": map[string]any{"kind": "stop"}, "body": "looks fine\u200F \u061Cok"}
	r, b := h.reviewPost(a.URL, "/__redrop/review/events", appendBody(1, 0, ev))
	expectStatus(t, r, http.StatusCreated, "comment")
	if strings.ContainsAny(b, "\u061C\u200E\u200F") {
		t.Fatalf("acknowledgment keeps a mark: %q", b)
	}
	answer := map[string]any{"v": 1, "type": "answer.set", "id": eventID("e", 2), "name": "\u200FSam", "stopId": "default-name", "questionId": "spaces", "optionId": nil, "body": "\u200EYes."}
	r, _ = h.reviewPost(a.URL, "/__redrop/review/events", appendBody(1, 1, answer))
	expectStatus(t, r, http.StatusCreated, "answer")
	only := map[string]any{"v": 1, "type": "comment.edited", "id": eventID("e", 3), "commentId": eventID("c", 1), "body": "\u200F"}
	r, b = h.reviewPost(a.URL, "/__redrop/review/events", appendBody(1, 2, only))
	expectStatus(t, r, http.StatusBadRequest, "a body of only a mark")
	r, b = h.reviewPost(a.URL, "/__redrop/review/state", map[string]any{"version": 1})
	expectStatus(t, r, http.StatusOK, "state")
	if strings.ContainsAny(b, "\u061C\u200E\u200F") || !strings.Contains(b, `"body":"looks fine ok","name":"Sam"`) || !strings.Contains(b, `"body":"Yes.","name":"Sam"`) {
		t.Fatalf("state %q", b)
	}
	// Server times differ per run; the fixture holds fixed ones.
	golden := regexp.MustCompile(`"(createdAt|at)":"[^"]+"`).ReplaceAllString(b, `"$1":"2026-12-14T11:57:19.882Z"`)
	path := filepath.Join("..", "review", "testdata", "state-bidi.json")
	if *updateReviewState {
		if err := os.WriteFile(path, []byte(golden), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if want, err := os.ReadFile(path); err != nil || string(want) != golden {
		t.Fatalf("%s is out of date (%v); regenerate with -update-review-state:\n%s", path, err, golden)
	}
}

// The round cache never serves a fold from before a committed event, even
// one committed outside this service's append path (another writer on the
// database): every read compares the cached fold with the round row it just
// read and reads the events after it.
func TestReviewFoldCacheFollowsTheLog(t *testing.T) {
	t.Setenv("REDROP_REVIEW_BURST", "100")
	h := newHarness(t)
	c := client.New(h.srv.URL, h.setupAdmin())
	a := h.publishReview(c, client.ReviewOptions{})
	state := func() string {
		t.Helper()
		r, b := h.reviewPost(a.URL, "/__redrop/review/state", map[string]any{"version": 1})
		expectStatus(t, r, http.StatusOK, "state")
		return b
	}
	r, _ := h.reviewPost(a.URL, "/__redrop/review/events", appendBody(1, 0, verdictEvent(eventID("e", 1))))
	expectStatus(t, r, http.StatusCreated, "verdict")
	if b := state(); !strings.Contains(b, `"lastSeq":1`) || !strings.Contains(b, `"verdict":"looks-good"`) {
		t.Fatalf("state %s", b)
	}
	ctx := context.Background()
	art, err := h.app.db.Artifacts().ArtifactByID(ctx, a.ID)
	if err != nil {
		t.Fatal(err)
	}
	e, err := review.DecodeCommitted([]byte(`{"v":1,"type":"verdict.set","id":"` + eventID("e", 2) + `","at":"2026-12-14T11:57:19.882Z","stopId":"docs","verdict":"needs-changes"}`))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := h.app.db.Reviews().AppendReviewEvent(ctx, store.ReviewAppend{ArtifactID: a.ID, Version: 1, AccessGen: art.AccessGen, ExpectedSeq: 1,
		EventID: e.ID, RequestHash: "x", Type: e.Type, At: time.Now(), Payload: e.Canonical()}); err != nil {
		t.Fatal(err)
	}
	if b := state(); !strings.Contains(b, `"lastSeq":2`) || !strings.Contains(b, `"verdict":"needs-changes"`) {
		t.Fatalf("state after an outside commit %s", b)
	}
	// The fold is current, so an append decided on the old sequence is refused.
	r, b := h.reviewPost(a.URL, "/__redrop/review/events", appendBody(1, 1, verdictEvent(eventID("e", 3))))
	if r.StatusCode != http.StatusConflict || !strings.Contains(b, "stale_state") {
		t.Fatalf("stale append %d %s", r.StatusCode, b)
	}
	st, err := c.ReviewStatus(ctx, a.ID, 1)
	if err != nil || st.LastSeq != 2 || st.Verdicts != 1 {
		t.Fatalf("status %+v %v", st, err)
	}
}
