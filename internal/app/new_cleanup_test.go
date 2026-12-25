package app

import (
	"log/slog"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	"github.com/mrRedSun/redrop/internal/config"
	"github.com/mrRedSun/redrop/internal/content/ui/uitest"
	"github.com/mrRedSun/redrop/internal/store"
)

// A failure late in New releases everything built before it: the
// database, the tunnel registry's sweeper, and the webhook and mail
// workers. Their goroutines are the observable trace of a leak.
func TestNewReleasesResourcesOnLateFailure(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("REDROP_DATA_DIR", dir)
	t.Setenv("REDROP_PUBLIC_URL", "http://app.test")
	t.Setenv("REDROP_CONTENT_URL", "http://content.test")
	t.Setenv("REDROP_NOTIFY_URL", "http://127.0.0.1:1/hook")
	t.Setenv("REDROP_SMTP_ADDR", "127.0.0.1:1")
	t.Setenv("REDROP_SMTP_TLS", "plain")
	t.Setenv("REDROP_SMTP_INSECURE_ALLOW_PLAIN", "true")
	t.Setenv("REDROP_MAIL_FROM", "share@example.com")
	t.Setenv("REDROP_NOTIFY_EMAIL", "ops@example.com")
	cfg, err := config.Load()
	if err != nil {
		t.Fatal(err)
	}
	// The sharing service, built after the database and every worker,
	// can't create its staging directory where a file is in the way.
	if err := os.WriteFile(filepath.Join(dir, "uploads"), nil, 0o600); err != nil {
		t.Fatal(err)
	}

	before := runtime.NumGoroutine()
	if a, err := New(cfg, slog.New(slog.DiscardHandler), Options{ShareAssets: uitest.FS()}); err == nil {
		a.Close()
		t.Fatal("New succeeded although the staging directory can't be created")
	}
	deadline := time.Now().Add(5 * time.Second)
	for runtime.NumGoroutine() > before {
		if time.Now().After(deadline) {
			buf := make([]byte, 1<<16)
			t.Fatalf("goroutines leaked: %d before New, %d after it failed\n%s", before, runtime.NumGoroutine(), buf[:runtime.Stack(buf, true)])
		}
		time.Sleep(10 * time.Millisecond)
	}

	// The database was closed, not abandoned: it opens and closes again.
	db, err := store.Open(filepath.Join(dir, "redrop.db"))
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
}
