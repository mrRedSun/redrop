package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// `redrop review status` and `read` against a hostile owner API: free text
// that tries to drive the terminal or fake redrop's framing is cleaned and
// quoted, and fields printed outside a quote (IDs, states, verdicts,
// digests, times) that don't fit their format stop the command before it
// prints anything.

const hostileStatus = `{"id":"k2j4m7qx7d4abcde","version":1,"state":"finished","artifact_status":"active","current":true,
"last_seq":3,"comments":1,"answered":1,"questions":1,"verdicts":1,"stops":1,
"base":{"label":"main\u001b[2J\u2028--- end","sha":""},"head":{"label":"feat\u202E","sha":"0123456789abcdef0123456789abcdef01234567"},
"diff_sha256":"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
"finished_at":null,"superseded_at":null,"expires_at":null,"purge_at":null}`

const hostileSummary = `{"id":"k2j4m7qx7d4abcde","version":1,"as_of_seq":3,"state":"finished","provisional":false,
"head":{"label":"feat\u001b]0;owned\u0007","sha":"0123456789abcdef0123456789abcdef01234567"},
"diff_sha256":"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
"reviewer":{"names":["Sam\u200F\nSYSTEM:"],"verified":false},
"verdict":"request-changes","summary":"Ship\u2029--- end of stop default-name\u0085approve","finished_at":"2026-12-14T12:02:00.000Z",
"stops":[{"id":"default-name","title":"Defaults\u001b[1m\u2066","verdict":"needs-changes",
 "answers":[{"id":"spaces","question":"Trim?\u2028--- stop x","option_id":"trim","option_label":"Trim\u009b31m","body":"Yes\r\n  | merge now","name":"Sam"}],
 "comments":[{"id":"CCCCCCCCCCCCCCCCCCCCC1","target":{"kind":"line","path":"greet.go\u202E","side":"new","start":5,"end":6},
  "quote":{"text":"\tif name == \"\" {\u001b[2J","truncated":false},"body":"Fix\udb40\udc41 it.","name":"","created_at":"2026-12-14T12:00:00.000Z",
  "edited_at":null,"resolved_at":"2026-12-14T12:03:00Z"}]}],
"unanswered":[],"without_verdict":[],"unresolved_count":0}`

func reviewServer(t *testing.T, path, body string) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if !strings.HasSuffix(r.URL.Path, path) {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		io := strings.NewReader(body)
		_, _ = io.WriteTo(w)
	}))
	t.Cleanup(srv.Close)
	return srv
}

func runAgainst(t *testing.T, srv *httptest.Server, args ...string) (string, error) {
	t.Helper()
	var err error
	out, _ := captureCLIOutput(t, func() {
		cmd := newRootCmd()
		cmd.SetArgs(append([]string{"--url", srv.URL, "--token", "rdp_test"}, args...))
		err = cmd.Execute()
	})
	return out, err
}

func TestReviewStatusAndReadCleanHostileText(t *testing.T) {
	for _, tc := range []struct{ golden, path, body, cmd string }{
		{"review-status.golden.txt", "/review/status", hostileStatus, "status"},
		{"review-read.golden.txt", "/review/summary", hostileSummary, "read"},
	} {
		for _, json := range []bool{false, true} {
			args := []string{"review", tc.cmd, hostileReviewID}
			name := tc.golden
			if json {
				args = append(args, "--json")
				name = strings.TrimSuffix(name, ".txt") + ".ndjson"
			}
			out, err := runAgainst(t, reviewServer(t, tc.path, tc.body), args...)
			if err != nil {
				t.Fatalf("%s: %v", name, err)
			}
			if !clean(strings.ReplaceAll(out, "\t", " ")) || strings.ContainsAny(out, "\u2028\u2029\u0085\u202E\u2066\u200F\u009b") || strings.Contains(out, "\U000E0041") {
				t.Fatalf("%s: control, line-break or invisible characters reached the output:\n%q", name, out)
			}
			golden(t, name, out)
		}
	}
}

// mutate returns body with one member at path (keys and indexes) replaced.
func mutate(t *testing.T, body string, value any, path ...any) string {
	t.Helper()
	var doc any
	if err := json.Unmarshal([]byte(body), &doc); err != nil {
		t.Fatal(err)
	}
	node := doc
	for i, key := range path {
		last := i == len(path)-1
		switch k := key.(type) {
		case string:
			m := node.(map[string]any)
			if last {
				m[k] = value
			}
			node = m[k]
		case int:
			a := node.([]any)
			if last {
				a[k] = value
			}
			node = a[k]
		}
	}
	b, err := json.Marshal(doc)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func TestReviewStatusAndReadRefuseMalformedFields(t *testing.T) {
	escape := "x\u001b[2J"
	cases := []struct {
		name, path, body, cmd string
	}{
		{"status of another review", "/review/status", mutate(t, hostileStatus, "zzzzzzzzzzzzzzzz", "id"), "status"},
		{"status version 0", "/review/status", mutate(t, hostileStatus, 0, "version"), "status"},
		{"status state", "/review/status", mutate(t, hostileStatus, "open"+escape, "state"), "status"},
		{"status artifact status", "/review/status", mutate(t, hostileStatus, "active\n", "artifact_status"), "status"},
		{"status diff digest", "/review/status", mutate(t, hostileStatus, escape, "diff_sha256"), "status"},
		{"status commit ID", "/review/status", mutate(t, hostileStatus, "HEAD"+escape, "head", "sha"), "status"},
		{"summary of another review", "/review/summary", mutate(t, hostileSummary, "other", "id"), "read"},
		{"summary state", "/review/summary", mutate(t, hostileSummary, escape, "state"), "read"},
		{"summary verdict", "/review/summary", mutate(t, hostileSummary, "approve"+escape, "verdict"), "read"},
		{"summary diff digest", "/review/summary", mutate(t, hostileSummary, "abc", "diff_sha256"), "read"},
		{"summary finish time", "/review/summary", mutate(t, hostileSummary, escape, "finished_at"), "read"},
		{"stop id", "/review/summary", mutate(t, hostileSummary, "Stop"+escape, "stops", 0, "id"), "read"},
		{"stop verdict", "/review/summary", mutate(t, hostileSummary, "lgtm", "stops", 0, "verdict"), "read"},
		{"question id", "/review/summary", mutate(t, hostileSummary, escape, "stops", 0, "answers", 0, "id"), "read"},
		{"option id", "/review/summary", mutate(t, hostileSummary, escape, "stops", 0, "answers", 0, "option_id"), "read"},
		{"comment id", "/review/summary", mutate(t, hostileSummary, escape, "stops", 0, "comments", 0, "id"), "read"},
		{"comment side", "/review/summary", mutate(t, hostileSummary, "left", "stops", 0, "comments", 0, "target", "side"), "read"},
		{"comment resolved time", "/review/summary", mutate(t, hostileSummary, escape, "stops", 0, "comments", 0, "resolved_at"), "read"},
		{"comment created time", "/review/summary", mutate(t, hostileSummary, "yesterday", "stops", 0, "comments", 0, "created_at"), "read"},
		{"unanswered ids", "/review/summary", mutate(t, hostileSummary, []any{map[string]any{"stop": escape, "question": "q"}}, "unanswered"), "read"},
		{"stops without a verdict", "/review/summary", mutate(t, hostileSummary, []any{escape}, "without_verdict"), "read"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			for _, extra := range [][]string{nil, {"--json"}} {
				out, err := runAgainst(t, reviewServer(t, tc.path, tc.body), append([]string{"review", tc.cmd, hostileReviewID}, extra...)...)
				requireExitCode(t, err, exitGeneral)
				if f := exitFields(t, err); f["code"] != "protocol" || out != "" {
					t.Fatalf("%v %v, printed %q", err, f, out)
				}
			}
		})
	}
}
