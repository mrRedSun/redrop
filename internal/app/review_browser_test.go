package app

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/mrRedSun/redrop/internal/client"
	"github.com/mrRedSun/redrop/internal/config"
	"github.com/mrRedSun/redrop/pkg/api"
)

// TestReviewBrowser runs web/scripts/review-server-browser.ts in Chromium
// against the real app, the embedded share build and the review page's
// strict policy, on disposable state. The script answers a review at desktop
// and phone sizes (an option, a line comment, a verdict, the finish), sees a
// second tab get the stale-state message, sees a revoked link stop writes,
// and checks the no-JavaScript fallback, with no policy violation or
// unexpected console error. This test then reads what the publisher reads:
// the committed events, in order, with the line comment's quote. Run it with
// npm run test:browser in web/ after npm run build.
func TestReviewBrowser(t *testing.T) {
	if os.Getenv("REDROP_BROWSER_TESTS") != "1" {
		t.Skip("run npm run test:browser in web after npm run build")
	}
	root, err := filepath.Abs("../..")
	if err != nil {
		t.Fatal(err)
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := strconv.Itoa(ln.Addr().(*net.TCPAddr).Port)
	t.Setenv("REDROP_DATA_DIR", t.TempDir())
	t.Setenv("REDROP_PUBLIC_URL", "http://127.0.0.1:"+port)
	// Artifact hosts are <slug>.localhost: loopback, and a secure context.
	t.Setenv("REDROP_CONTENT_URL", "http://localhost:"+port)
	// One network sends every tab's responses here; the bucket is not under test.
	t.Setenv("REDROP_REVIEW_BURST", "200")
	t.Setenv("REDROP_REVIEW_PER_MINUTE", "600")
	cfg, err := config.Load()
	if err != nil {
		t.Fatal(err)
	}
	a, err := New(cfg, slog.New(slog.DiscardHandler), Options{}) // the embedded build
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { a.Close() })
	srv := httptest.NewUnstartedServer(a.Handler())
	srv.Listener.Close()
	srv.Listener = ln
	srv.Start()
	t.Cleanup(srv.Close)
	h := &harness{t: t, srv: srv, app: a}
	c := client.New(srv.URL, h.setupAdmin())
	ctx := context.Background()

	// The demo's sample guide: five stops, questions with options, excerpts.
	sample := filepath.Join(root, "web/packages/review/demo/public")
	files, err := client.ReadReviewFiles(filepath.Join(sample, "guide.json"), filepath.Join(sample, "change.diff"))
	if err != nil {
		t.Fatal(err)
	}
	reviews := map[string]*api.Artifact{}
	for _, name := range []string{"desktop", "phone", "revoked"} {
		if reviews[name], err = c.PublishReview(ctx, files, client.ReviewOptions{}); err != nil {
			t.Fatal(err)
		}
	}

	// The script asks for the revocation here, so no API token reaches it.
	control := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != "/revoke" {
			http.NotFound(w, r)
			return
		}
		if _, err := c.UpdateArtifact(r.Context(), reviews["revoked"].ID, &api.UpdateArtifactRequest{Revoked: ptr(true)}); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		io.WriteString(w, "revoked")
	}))
	t.Cleanup(control.Close)

	args := map[string]string{"control": control.URL}
	for name, art := range reviews {
		args[name] = art.URL
	}
	argFile := filepath.Join(t.TempDir(), "review-browser.json")
	b, _ := json.Marshal(args)
	if err := os.WriteFile(argFile, b, 0o600); err != nil {
		t.Fatal(err)
	}
	runCtx, cancel := context.WithTimeout(ctx, 6*time.Minute)
	defer cancel()
	cmd := exec.CommandContext(runCtx, "node", filepath.Join(root, "web/scripts/review-server-browser.ts"), argFile)
	cmd.Dir = filepath.Join(root, "web")
	out, err := cmd.CombinedOutput()
	t.Log(string(out))
	if err != nil {
		t.Fatalf("browser checks: %v", err)
	}

	// What the publisher reads: each answered review's events, in order.
	for _, name := range []string{"desktop", "phone"} {
		events := reviewEventsOf(t, c, reviews[name].ID)
		var types []string
		for _, e := range events {
			types = append(types, e.Type)
		}
		if got := strings.Join(types, " "); got != "answer.set comment.added verdict.set review.finished" {
			t.Fatalf("%s events: %s", name, got)
		}
		answer, comment, verdict, finish := events[0], events[1], events[2], events[3]
		if answer.Name != "Pat" || answer.OptionID == nil || *answer.OptionID == "" || comment.Name != "Pat" {
			t.Errorf("%s: answer %+v, comment name %q", name, answer, comment.Name)
		}
		if comment.Target.Kind != "line" || comment.Quote == nil || strings.TrimSpace(comment.Quote.Text) == "" || comment.Body != "Check this line ("+name+")." {
			t.Errorf("%s: comment %+v", name, comment)
		}
		if verdict.Verdict != "looks-good" || finish.Verdict != "approve" || finish.Summary != "Ship it." {
			t.Errorf("%s: verdict %+v, finish %+v", name, verdict, finish)
		}
	}
	// The stale tab sent nothing, and the revoked link took nothing.
	if events := reviewEventsOf(t, c, reviews["revoked"].ID); len(events) != 0 {
		t.Fatalf("a revoked link took %d events", len(events))
	}
}

// reviewEvent is the part of a committed event this test reads.
type reviewEvent struct {
	Type     string  `json:"type"`
	Name     string  `json:"name"`
	OptionID *string `json:"optionId"`
	Body     string  `json:"body"`
	Verdict  string  `json:"verdict"`
	Summary  string  `json:"summary"`
	Target   struct {
		Kind string `json:"kind"`
	} `json:"target"`
	Quote *struct {
		Text string `json:"text"`
	} `json:"quote"`
}

func reviewEventsOf(t *testing.T, c *client.Client, id string) []reviewEvent {
	t.Helper()
	page, err := c.ReviewEvents(context.Background(), id, 1, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	var out []reviewEvent
	for i, record := range page.Events {
		if record.Seq != i+1 {
			t.Fatalf("event %d has sequence number %d", i, record.Seq)
		}
		var e reviewEvent
		if err := json.Unmarshal(record.Event, &e); err != nil {
			t.Fatal(err)
		}
		out = append(out, e)
	}
	return out
}
