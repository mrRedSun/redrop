package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	_ "modernc.org/sqlite"
)

// Open refuses a database written by a newer schema and leaves it as it was:
// an older binary must not run against migrations it does not know.
func TestOpenRefusesNewerSchema(t *testing.T) {
	path := filepath.Join(t.TempDir(), "t.db")
	db, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	newer := len(migrations) + 1
	if _, err := db.DB.Exec(fmt.Sprintf("PRAGMA user_version = %d", newer)); err != nil {
		t.Fatal(err)
	}
	if _, err := db.DB.Exec(`CREATE TABLE from_the_future (x INTEGER)`); err != nil {
		t.Fatal(err)
	}
	db.Close()
	before, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}

	_, err = Open(path)
	var tooNew *SchemaTooNewError
	if !errors.Is(err, ErrSchemaTooNew) || !errors.As(err, &tooNew) {
		t.Fatalf("Open = %v, want ErrSchemaTooNew", err)
	}
	if tooNew.Version != newer || tooNew.Supported != len(migrations) {
		t.Errorf("error = %+v", tooNew)
	}
	for _, want := range []string{fmt.Sprint(newer), fmt.Sprint(len(migrations)), "backup"} {
		if !strings.Contains(err.Error(), want) {
			t.Errorf("message %q lacks %q", err, want)
		}
	}

	after, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if string(before) != string(after) {
		t.Error("the refused database was modified")
	}
	raw, err := sql.Open("sqlite", "file:"+path+"?mode=ro")
	if err != nil {
		t.Fatal(err)
	}
	defer raw.Close()
	var v int
	if err := raw.QueryRow("PRAGMA user_version").Scan(&v); err != nil || v != newer {
		t.Fatalf("user_version = %d, %v; want %d", v, err, newer)
	}
}

// The current schema version opens as before.
func TestOpenCurrentSchema(t *testing.T) {
	path := filepath.Join(t.TempDir(), "t.db")
	for i := 0; i < 2; i++ {
		db, err := Open(path)
		if err != nil {
			t.Fatalf("open %d: %v", i, err)
		}
		var v int
		db.DB.QueryRow("PRAGMA user_version").Scan(&v)
		db.Close()
		if v != len(migrations) {
			t.Fatalf("user_version = %d, want %d", v, len(migrations))
		}
	}
}

// RecordView writes the log row and the counter together, and reports a
// failure instead of dropping it.
func TestRecordView(t *testing.T) {
	ctx := context.Background()
	db, err := Open(filepath.Join(t.TempDir(), "t.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	u, err := createUser(ctx, db.DB, "alice", "Alice", "", "admin", 0)
	if err != nil {
		t.Fatal(err)
	}
	id, err := db.Artifacts().CreateArtifact(ctx, &NewArtifact{UserID: u.ID}, &NewVersion{Kind: "html", Entry: "index.html", Files: []File{{Path: "index.html", Blob: "b", Size: 1, ContentType: "text/html"}}}, 0)
	if err != nil {
		t.Fatal(err)
	}
	for _, o := range []string{OutcomeView, OutcomeView, OutcomePreview, OutcomeBadPassword} {
		if err := db.Views().RecordView(ctx, id, o, "DE", "Firefox"); err != nil {
			t.Fatalf("RecordView(%s): %v", o, err)
		}
	}
	counts := func() (views, previews, logged int) {
		t.Helper()
		if err := db.DB.QueryRow(`SELECT views, previews, (SELECT count(*) FROM views WHERE artifact_id = artifacts.id) FROM artifacts WHERE id = ?`, id).Scan(&views, &previews, &logged); err != nil {
			t.Fatal(err)
		}
		return
	}
	if v, p, l := counts(); v != 2 || p != 1 || l != 4 {
		t.Fatalf("views=%d previews=%d logged=%d, want 2 1 4", v, p, l)
	}

	// A failing counter update rolls back its log row and is reported.
	if _, err := db.DB.Exec(`CREATE TRIGGER no_counts BEFORE UPDATE OF views ON artifacts BEGIN SELECT RAISE(ABORT, 'counter unavailable'); END`); err != nil {
		t.Fatal(err)
	}
	if err := db.Views().RecordView(ctx, id, OutcomeView, "DE", "Firefox"); err == nil || !strings.Contains(err.Error(), "counter unavailable") {
		t.Fatalf("RecordView with a failing update = %v", err)
	}
	if v, _, l := counts(); v != 2 || l != 4 {
		t.Fatalf("after the failed view: views=%d logged=%d, want 2 4 (not half written)", v, l)
	}
	if _, err := db.DB.Exec(`DROP TABLE views`); err != nil {
		t.Fatal(err)
	}
	if err := db.Views().RecordView(ctx, id, OutcomePreview, "", ""); err == nil {
		t.Fatal("RecordView without a views table reported no error")
	}
}

// Cleanup deletes what has expired, keeps the rest, and reports failures
// while still running its other statements.
func TestCleanup(t *testing.T) {
	ctx := context.Background()
	db, err := Open(filepath.Join(t.TempDir(), "t.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	u, err := createUser(ctx, db.DB, "alice", "Alice", "", "admin", 0)
	if err != nil {
		t.Fatal(err)
	}
	id, err := db.Artifacts().CreateArtifact(ctx, &NewArtifact{UserID: u.ID}, &NewVersion{Kind: "html", Entry: "index.html", Files: []File{{Path: "index.html", Blob: "b", Size: 1, ContentType: "text/html"}}}, 0)
	if err != nil {
		t.Fatal(err)
	}
	n := time.Now().Unix()
	day := int64(24 * 3600)
	mustExec := func(q string, args ...any) {
		t.Helper()
		if _, err := db.DB.Exec(q, args...); err != nil {
			t.Fatal(err)
		}
	}
	mustExec(`INSERT INTO views (artifact_id, at, outcome, country, client) VALUES (?,?,?,?,?), (?,?,?,?,?)`,
		id, n-10*day, OutcomeView, "", "", id, n, OutcomeView, "", "")
	count := func(q string) int {
		t.Helper()
		var c int
		if err := db.DB.QueryRow(q).Scan(&c); err != nil {
			t.Fatal(err)
		}
		return c
	}
	if err := db.Cleanup(ctx, 5*24*time.Hour); err != nil {
		t.Fatal(err)
	}
	if c := count(`SELECT count(*) FROM views`); c != 1 {
		t.Fatalf("views after cleanup = %d, want 1", c)
	}

	// With the sessions table gone, the other statements still run and the
	// failure is reported.
	mustExec(`INSERT INTO views (artifact_id, at, outcome, country, client) VALUES (?,?,?,?,?)`, id, n-10*day, OutcomeView, "", "")
	mustExec(`PRAGMA foreign_keys = OFF`)
	mustExec(`ALTER TABLE sessions RENAME TO sessions_unavailable`)
	err = db.Cleanup(ctx, 5*24*time.Hour)
	if err == nil || !strings.Contains(err.Error(), "clean up sessions") {
		t.Fatalf("Cleanup = %v, want the sessions failure", err)
	}
	if c := count(`SELECT count(*) FROM views`); c != 1 {
		t.Fatalf("views after a partly failed cleanup = %d, want 1", c)
	}
}
