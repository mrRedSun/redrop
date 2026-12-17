package app

import (
	"bufio"
	"github.com/mrRedSun/redrop/internal/hostclass"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// The content failure log classes hosts without naming them, skips
// responses below 500, and keeps Flush and Hijack working through the
// recorder (live reload streams and tunnel upgrades depend on them).
func TestLogContentFailures(t *testing.T) {
	var out syncBuffer
	log := slog.New(slog.NewTextHandler(&out, nil))
	h := logContentFailures(hostclass.New("content.test"), log, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/flush":
			w.WriteHeader(http.StatusServiceUnavailable)
			if err := http.NewResponseController(w).Flush(); err != nil {
				t.Errorf("flush through the recorder: %v", err)
			}
		case "/ok":
			w.Write([]byte("fine"))
		case "/hijack":
			conn, buf, err := http.NewResponseController(w).Hijack()
			if err != nil {
				t.Errorf("hijack through the recorder: %v", err)
				return
			}
			buf.WriteString("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: test\r\n\r\n")
			buf.Flush()
			conn.Close()
		}
	}))
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest("GET", "http://CONTENT.test:8080/flush?q=secret", nil))
	if !rec.Flushed || rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("flushed=%v code=%d", rec.Flushed, rec.Code)
	}
	h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("BREW", "http://some-slug.content.test/flush", nil))
	h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", "http://some-slug.content.test/ok", nil))

	srv := httptest.NewServer(h)
	defer srv.Close()
	conn, err := net.Dial("tcp", srv.Listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	io.WriteString(conn, "GET /hijack HTTP/1.1\r\nHost: some-slug.content.test\r\nConnection: Upgrade\r\nUpgrade: test\r\n\r\n")
	resp, err := http.ReadResponse(bufio.NewReader(conn), nil)
	if err != nil || resp.StatusCode != http.StatusSwitchingProtocols {
		t.Fatalf("hijacked response: %v %v", resp, err)
	}

	lines := strings.Split(strings.TrimSpace(out.String()), "\n")
	if len(lines) != 2 {
		t.Fatalf("want 2 log lines (the two 503s), got:\n%s", out.String())
	}
	if !strings.Contains(lines[0], "status=503 method=GET") || !strings.Contains(lines[0], "host_class=apex") {
		t.Errorf("apex line: %s", lines[0])
	}
	if !strings.Contains(lines[1], "method=other") || !strings.Contains(lines[1], "host_class=artifact") {
		t.Errorf("artifact line: %s", lines[1])
	}
	for _, s := range []string{"content.test", "some-slug", "/flush", "secret", "BREW"} {
		if strings.Contains(out.String(), s) {
			t.Errorf("%q reached the log:\n%s", s, out.String())
		}
	}
}
