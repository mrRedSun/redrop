package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/mrRedSun/redrop/internal/review"
	"github.com/mrRedSun/redrop/pkg/api"
)

// redrop review: the offline commands, publication, and the monitor loop
// against a real server (newCLIServer).

var (
	reviewGuidePath = filepath.Join("..", "..", "internal", "review", "testdata", "tiny-guide.json")
	reviewDiffPath  = filepath.Join("..", "..", "internal", "review", "testdata", "tiny.diff")
)

// runOffline runs the CLI with no server and no saved login: a command that
// tried to reach a server would fail with "not configured".
func runOffline(t *testing.T, args ...string) (string, string, error) {
	t.Helper()
	var err error
	out, errOut := captureCLIOutput(t, func() {
		cmd := newRootCmd()
		cmd.SetArgs(args)
		err = cmd.Execute()
	})
	return out, errOut, err
}

func exitFields(t *testing.T, err error) map[string]any {
	t.Helper()
	ee, ok := err.(*exitError)
	if !ok {
		t.Fatalf("not an exit error: %v", err)
	}
	return ee.fields
}

func TestReviewOfflineCommands(t *testing.T) {
	t.Setenv("REDROP_URL", "")
	t.Setenv("REDROP_TOKEN", "")
	out, _, err := runOffline(t, "review", "schema")
	if err != nil || out != string(review.Schema) {
		t.Fatalf("schema: %v", err)
	}
	out, _, err = runOffline(t, "review", "schema", "--json")
	if err != nil || out != string(review.Schema) {
		t.Fatalf("schema --json: %v", err)
	}
	out, _, err = runOffline(t, "review", "instructions")
	if err != nil || !strings.Contains(out, "3 to 6 stops") || !strings.Contains(out, "redrop review check") {
		t.Fatalf("instructions: %v %q", err, out)
	}
	out, _, _ = runOffline(t, "review", "instructions", "--json")
	var in map[string]string
	if json.Unmarshal([]byte(out), &in) != nil || in["instructions"] != reviewInstructions {
		t.Fatalf("instructions --json: %q", out)
	}
	out, _, err = runOffline(t, "review", "check", "--guide", reviewGuidePath, "--diff", reviewDiffPath)
	if err != nil || !strings.HasPrefix(out, "ok: 2 stops over 7 files (+10 -8), diff sha256 ") {
		t.Fatalf("check: %v %q", err, out)
	}
	out, _, err = runOffline(t, "review", "check", "--guide", reviewGuidePath, "--diff", reviewDiffPath, "--json")
	var ok struct {
		OK       bool             `json:"ok"`
		Stops    int              `json:"stops"`
		Files    int              `json:"files"`
		Warnings []review.Problem `json:"warnings"`
	}
	if err != nil || json.Unmarshal([]byte(out), &ok) != nil || !ok.OK || ok.Stops != 2 || ok.Files != 7 || len(ok.Warnings) != 0 {
		t.Fatalf("check --json: %v %q", err, out)
	}
	// A refused guide: every problem with its code, exit 2.
	dir := t.TempDir()
	guide, _ := os.ReadFile(reviewGuidePath)
	bad := writeCLIFile(t, dir, "guide.json", strings.Replace(string(guide), `"end": 8`, `"end": 12`, 1))
	_, errOut, err := runOffline(t, "review", "check", "--guide", bad, "--diff", reviewDiffPath)
	requireExitCode(t, err, exitUsage)
	if !strings.Contains(errOut, "guide.json:stops[0].excerpts[0].end [gap] new 3..12 misses 10..12") {
		t.Fatalf("plain problems: %q", errOut)
	}
	_, _, err = runOffline(t, "review", "check", "--guide", bad, "--diff", reviewDiffPath, "--json")
	requireExitCode(t, err, exitUsage)
	if f := exitFields(t, err); f["code"] != "invalid_guide" || f["total"] != 1 || len(f["problems"].([]review.Problem)) != 1 {
		t.Fatalf("error fields %+v", f)
	}
}

func TestReviewPublishRefusals(t *testing.T) {
	t.Setenv("REDROP_URL", "")
	t.Setenv("REDROP_TOKEN", "")
	for name, args := range map[string][]string{
		"--e2e":                     {"--e2e"},
		"--id without --if-version": {"--id", "k2j4m9qx7d4abcdefghijklmno"},
		"--supersede without --id":  {"--supersede"},
		"--once and --max-views":    {"--once", "--max-views", "2"},
		"--id with link settings":   {"--id", "x", "--if-version", "1", "--ttl", "1d"},
	} {
		_, _, err := runOffline(t, append([]string{"review", "publish", "--guide", reviewGuidePath, "--diff", reviewDiffPath}, args...)...)
		if ee, ok := err.(*exitError); !ok || ee.code != exitUsage {
			t.Fatalf("%s: %v", name, err)
		}
	}
	// A change that touches a conventional secret file is refused before
	// anything is sent (no server is configured here).
	dir := t.TempDir()
	diff := "diff --git a/.env b/.env\nnew file mode 100644\nindex 0000000..1111111\n--- /dev/null\n+++ b/.env\n@@ -0,0 +1 @@\n+TOKEN=x\n"
	guide := secretGuide(t, diff)
	_, _, err := runOffline(t, "review", "publish", "--guide", writeCLIFile(t, dir, "g.json", guide), "--diff", writeCLIFile(t, dir, "c.diff", diff))
	requireExitCode(t, err, exitUsage)
	if !strings.Contains(err.Error(), ".env") {
		t.Fatalf("%v", err)
	}
	// An old server (no review capability) gets no code.
	var requests []string
	old := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests = append(requests, r.Method+" "+r.URL.Path)
		json.NewEncoder(w).Encode(api.ServerVersion{Version: "v0.1.0"})
	}))
	defer old.Close()
	_, _, err = runOffline(t, "--url", old.URL, "--token", "rdp_x", "review", "publish", "--guide", reviewGuidePath, "--diff", reviewDiffPath)
	if err == nil || !strings.Contains(err.Error(), "does not support review guides") || strings.Join(requests, ",") != "GET /api/v1/version" {
		t.Fatalf("an old server: %v %v", err, requests)
	}
}

// secretGuide is a valid guide for diff, which adds .env.
func secretGuide(t *testing.T, diff string) string {
	t.Helper()
	sum := sha256.Sum256([]byte(diff))
	g := map[string]any{
		"format": "redrop.review-guide", "version": 1, "title": "Secrets", "tldr": "Adds an env file.", "overview": "Adds an env file.",
		"base": map[string]any{"label": "main"}, "head": map[string]any{"label": "feat"}, "generatedAt": "2026-12-14T09:30:00Z",
		"diffSha256": hex.EncodeToString(sum[:]),
		"stops": []any{map[string]any{"id": "env", "title": "Env", "headline": "An env file.", "summary": "An env file.", "attention": nil,
			"excerpts": []any{}, "files": []any{map[string]any{"path": ".env"}}, "notes": []any{}, "questions": []any{}}},
	}
	b, _ := json.Marshal(g)
	if _, err := review.Check(b, []byte(diff)); err != nil {
		t.Fatal(err)
	}
	return string(b)
}

// reviewer posts to a review's content endpoints like its page does.
type reviewer struct {
	t      *testing.T
	server string
	link   string
}

func (r reviewer) send(seq int, event map[string]any) {
	r.t.Helper()
	u, _ := url.Parse(r.link)
	b, _ := json.Marshal(map[string]any{"version": 1, "expectedSeq": seq, "event": event})
	req, _ := http.NewRequest(http.MethodPost, r.server+"/__redrop/review/events", bytes.NewReader(b))
	req.Host = u.Host
	req.Header.Set("Origin", strings.TrimSuffix(r.link, "/"))
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		r.t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusCreated {
		var out bytes.Buffer
		out.ReadFrom(resp.Body)
		r.t.Fatalf("append %d: %d %s", seq, resp.StatusCode, out.String())
	}
}

func cliEventID(prefix string, n int) string {
	s := fmt.Sprintf("%s%d", prefix, n)
	return s + strings.Repeat("x", 22-len(s))
}

func requireWaitCode(t *testing.T, err error, code int, reason string) {
	t.Helper()
	requireExitCode(t, err, code)
	if f := exitFields(t, err); f["code"] != reason || f["cursor"] == "" {
		t.Fatalf("error %v, fields %v; want code %s", err, f, reason)
	}
}

func TestReviewLoopAgainstAServer(t *testing.T) {
	s := newCLIServer(t)
	cfg := filepath.Join(t.TempDir(), "config.json")
	out, _, err := s.run(t, cfg, "", "review", "publish", "--guide", reviewGuidePath, "--diff", reviewDiffPath, "--json")
	if err != nil {
		t.Fatal(err)
	}
	var pub publishRecord
	if json.Unmarshal([]byte(out), &pub) != nil || pub.Event != "publish" || pub.Version != 1 || pub.Cursor != pub.ID+":1:0" || pub.Kind != "review" || strings.Count(out, "\n") != 1 {
		t.Fatalf("publish: %q", out)
	}
	rv := reviewer{t: t, server: s.url, link: pub.URL}
	line := map[string]any{"kind": "line", "path": "greet.go", "side": "new", "start": 5, "end": 5}
	rv.send(0, map[string]any{"v": 1, "type": "comment.added", "id": cliEventID("e", 1), "commentId": cliEventID("c", 1), "stopId": "default-name", "target": line, "body": "Why?"})
	rv.send(1, map[string]any{"v": 1, "type": "answer.set", "id": cliEventID("e", 2), "stopId": "default-name", "questionId": "spaces", "optionId": nil, "body": "Yes"})
	rv.send(2, map[string]any{"v": 1, "type": "review.finished", "id": cliEventID("e", 3), "verdict": "request-changes", "summary": "Add a test."})

	out, _, err = s.run(t, cfg, "", "review", "wait", pub.ID, "--json")
	lines := strings.Split(strings.TrimSpace(out), "\n")
	if err != nil || len(lines) != 3 || !strings.Contains(lines[2], `"type":"review.finished"`) || !strings.Contains(lines[0], `"cursor":"`+pub.ID+`:1:1"`) {
		t.Fatalf("wait: %v %q", err, out)
	}
	out, _, err = s.run(t, cfg, "", "review", "wait", pub.ID, "--after", pub.ID+":1:2", "--json")
	if err != nil || strings.Count(out, "\n") != 1 || !strings.Contains(out, `"seq":3`) {
		t.Fatalf("resume after 2: %v %q", err, out)
	}
	out, _, err = s.run(t, cfg, "", "review", "wait", pub.ID, "--after", pub.ID+":1:3", "--json")
	if err != nil || out != "" {
		t.Fatalf("resume after the finish: %v %q", err, out)
	}
	_, _, err = s.run(t, cfg, "", "review", "wait", pub.ID, "--after", pub.ID+":1:9", "--json")
	requireExitCode(t, err, exitUsage)
	_, _, err = s.run(t, cfg, "", "review", "wait", pub.ID, "--after", "other:1:0", "--json")
	requireExitCode(t, err, exitUsage)

	out, _, err = s.run(t, cfg, "", "review", "read", pub.ID, "--json")
	var sum summaryRecord
	if err != nil || json.Unmarshal([]byte(out), &sum) != nil || sum.Event != "summary" || !sum.Untrusted || sum.Verdict == nil || sum.UnresolvedCount != 1 {
		t.Fatalf("read: %v %q", err, out)
	}
	out, _, err = s.run(t, cfg, "", "review", "resolve", pub.ID, cliEventID("c", 1), "--version", "1", "--json")
	if err != nil || !strings.Contains(out, `"resolved":true`) || !strings.Contains(out, cliEventID("c", 1)) {
		t.Fatalf("resolve: %v %q", err, out)
	}
	out, _, err = s.run(t, cfg, "", "review", "status", pub.ID, "--json")
	if err != nil || !strings.Contains(out, `"event":"status"`) || !strings.Contains(out, `"state":"finished"`) {
		t.Fatalf("status: %v %q", err, out)
	}

	// Round 2 replaces nothing (round 1 is finished); round 3 supersedes it.
	if _, _, err := s.run(t, cfg, "", "review", "publish", "--id", pub.ID, "--if-version", "1", "--guide", reviewGuidePath, "--diff", reviewDiffPath, "--json"); err != nil {
		t.Fatal(err)
	}
	_, _, err = s.run(t, cfg, "", "review", "publish", "--id", pub.ID, "--if-version", "2", "--guide", reviewGuidePath, "--diff", reviewDiffPath)
	requireExitCode(t, err, exitGone)
	if !strings.Contains(err.Error(), "--supersede") {
		t.Fatalf("%v", err)
	}
	if _, _, err := s.run(t, cfg, "", "review", "publish", "--id", pub.ID, "--if-version", "2", "--supersede", "--guide", reviewGuidePath, "--diff", reviewDiffPath); err != nil {
		t.Fatal(err)
	}
	_, _, err = s.run(t, cfg, "", "review", "wait", pub.ID, "--version", "2", "--json")
	requireWaitCode(t, err, exitGone, "superseded")
	_, _, err = s.run(t, cfg, "", "review", "wait", pub.ID, "--timeout", "1s", "--json")
	requireWaitCode(t, err, exitTimeout, "timeout")
	if _, _, err := s.run(t, cfg, "", "revoke", pub.ID); err != nil {
		t.Fatal(err)
	}
	_, _, err = s.run(t, cfg, "", "review", "wait", pub.ID, "--json")
	requireWaitCode(t, err, exitGone, "revoked")
}
