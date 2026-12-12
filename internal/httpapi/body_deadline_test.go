package httpapi

import (
	"bufio"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// rawRequest sends a JSON POST with a declared length to srv and writes
// body after delay; it returns the connection for reading the answer.
func rawRequest(t *testing.T, srv *httptest.Server, body string, declared int, delay time.Duration) net.Conn {
	t.Helper()
	conn, err := net.Dial("tcp", srv.Listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close() })
	fmt.Fprintf(conn, "POST / HTTP/1.1\r\nHost: app.test\r\nContent-Type: application/json\r\nContent-Length: %d\r\n\r\n", declared)
	go func() {
		time.Sleep(delay)
		conn.Write([]byte(body))
	}()
	return conn
}

// A JSON body that does not arrive within the read timeout fails the read,
// so a client cannot hold an authenticated request open indefinitely.
func TestJSONBodyReadDeadline(t *testing.T) {
	readErr := make(chan error, 1)
	h := jsonBody(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, err := io.ReadAll(r.Body)
		readErr <- err
		if err != nil {
			w.WriteHeader(http.StatusRequestTimeout)
		}
	}), 4096, 150*time.Millisecond)
	srv := httptest.NewServer(h)
	t.Cleanup(srv.Close)

	rawRequest(t, srv, `{}`, 2, 10*time.Second) // never in time
	select {
	case err := <-readErr:
		var ne net.Error
		if !errors.As(err, &ne) || !ne.Timeout() {
			t.Fatalf("held body read: %v, want a timeout", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("a held JSON body was waited for past the read timeout")
	}
}

// Once the body has arrived the deadline no longer applies (net/http lifts
// it when it starts watching for a client that goes away): a handler that
// works longer than the read timeout afterwards is not cancelled, and a body
// that arrives in time is read whole.
func TestJSONBodyDeadlineLiftedAfterBody(t *testing.T) {
	const timeout = 150 * time.Millisecond
	h := jsonBody(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, err := io.ReadAll(r.Body)
		if err != nil {
			t.Errorf("read: %v", err)
		}
		time.Sleep(3 * timeout)
		if err := r.Context().Err(); err != nil {
			t.Errorf("handler cancelled after the body arrived: %v", err)
		}
		w.Write(b)
	}), 4096, timeout)
	srv := httptest.NewServer(h)
	t.Cleanup(srv.Close)

	conn := rawRequest(t, srv, `{"a":1}`, 7, timeout/3)
	conn.SetReadDeadline(time.Now().Add(5 * time.Second))
	resp, err := http.ReadResponse(bufio.NewReader(conn), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	got, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != http.StatusOK || strings.TrimSpace(string(got)) != `{"a":1}` {
		t.Fatalf("answer %d %q", resp.StatusCode, got)
	}
}
