package app

import (
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/mrRedSun/redrop/internal/config"
	"github.com/mrRedSun/redrop/internal/content/ui/uitest"
)

func TestShareAssetsStartup(t *testing.T) {
	// Failure must precede storage setup and any serving/background work.
	dir := filepath.Join(t.TempDir(), "not-created")
	_, err := New(&config.Config{DataDir: dir}, slog.New(slog.DiscardHandler), Options{ShareAssets: fstest.MapFS{}})
	if err == nil || !strings.Contains(err.Error(), "manifest.json") || !strings.Contains(err.Error(), "npm run build") {
		t.Fatalf("unclear startup failure: %v", err)
	}
	if _, err := os.Stat(dir); !os.IsNotExist(err) {
		t.Fatal("startup touched data before validating assets")
	}

	h := newHarnessWith(t, slog.New(slog.DiscardHandler), Options{
		ShareAssets: uitest.FS(),
		Dashboard:   fstest.MapFS{"index.html": {Data: []byte("private dashboard marker")}, "assets/private.js": {Data: []byte("private dashboard chunk")}},
	})
	for _, target := range []string{"http://content.test/__redrop/assets/private.js", "http://content.test/assets/private.js", "http://aaaaaaaaaaaaaaaaaaaaaaaaaa.content.test/__redrop/assets/private.js", "http://aaaaaaaaaaaaaaaaaaaaaaaaaa.content.test/assets/private.js"} {
		w := httptest.NewRecorder()
		h.app.Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, target, nil))
		if w.Code == 200 || strings.Contains(w.Body.String(), "private dashboard") || w.Header().Get("Location") != "" {
			t.Fatalf("content host served dashboard or redirected: %s", target)
		}
	}
}
