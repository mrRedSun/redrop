package store

import (
	"database/sql"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"testing/fstest"
)

// dumpSchema renders sqlite_master in a stable order: what the migrations
// built, statement text included.
func dumpSchema(t *testing.T, s *Store) string {
	t.Helper()
	rows, err := s.DB.Query(`SELECT type, name, tbl_name, coalesce(sql,'') FROM sqlite_master ORDER BY type, name`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var b strings.Builder
	for rows.Next() {
		var typ, name, table, stmt string
		if err := rows.Scan(&typ, &name, &table, &stmt); err != nil {
			t.Fatal(err)
		}
		b.WriteString("-- " + typ + " " + name + " on " + table + "\n" + stmt + "\n\n")
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	return b.String()
}

// A fresh database migrated through every embedded file has exactly the
// schema the releases before the embedded files built (testdata/schema.golden
// was captured from the inline Go migrations), at the same user_version.
// Regenerate the golden file only together with a new migration.
func TestSchemaMatchesGolden(t *testing.T) {
	s, err := Open(filepath.Join(t.TempDir(), "t.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	want, err := os.ReadFile("testdata/schema.golden")
	if err != nil {
		t.Fatal(err)
	}
	if got := dumpSchema(t, s); got != string(want) {
		t.Errorf("schema drifted from testdata/schema.golden:\n%s", got)
	}
	var v int
	if err := s.DB.QueryRow(`PRAGMA user_version`).Scan(&v); err != nil || v != 12 || v != len(migrations) {
		t.Fatalf("user_version = %d (%v), want 12 = len(migrations) %d", v, err, len(migrations))
	}
}

// Upgrading step by step from every earlier version ends at the same schema
// as a fresh database.
func TestEveryUpgradePathReachesSameSchema(t *testing.T) {
	fresh, err := Open(filepath.Join(t.TempDir(), "fresh.db"))
	if err != nil {
		t.Fatal(err)
	}
	want := dumpSchema(t, fresh)
	fresh.Close()
	for from := 1; from < len(migrations); from++ {
		path := filepath.Join(t.TempDir(), "old.db")
		old, err := sql.Open("sqlite", "file:"+path)
		if err != nil {
			t.Fatal(err)
		}
		for i, m := range migrations[:from] {
			if _, err := old.Exec(m); err != nil {
				t.Fatalf("v%d: %v", i+1, err)
			}
		}
		if _, err := old.Exec(`PRAGMA user_version = ` + strconv.Itoa(from)); err != nil {
			t.Fatal(err)
		}
		old.Close()
		s, err := Open(path)
		if err != nil {
			t.Fatalf("upgrade from v%d: %v", from, err)
		}
		if got := dumpSchema(t, s); got != want {
			t.Errorf("upgrade from v%d: schema differs from a fresh database", from)
		}
		s.Close()
	}
}

func TestLoadMigrationsOrderAndUniqueness(t *testing.T) {
	file := func(s string) *fstest.MapFile { return &fstest.MapFile{Data: []byte(s)} }
	for name, fsys := range map[string]fstest.MapFS{
		"gap":       {"migrations/0001_a.sql": file("SELECT 1;"), "migrations/0003_c.sql": file("SELECT 1;")},
		"duplicate": {"migrations/0001_a.sql": file("SELECT 1;"), "migrations/0001_b.sql": file("SELECT 1;")},
		"not first": {"migrations/0002_a.sql": file("SELECT 1;")},
		"bad name":  {"migrations/1_a.sql": file("SELECT 1;")},
		"no name":   {"migrations/0001.sql": file("SELECT 1;")},
		"empty":     {"migrations/0001_a.sql": file(" \n")},
		"none":      {},
	} {
		if _, err := loadMigrations(fsys); err == nil {
			t.Errorf("%s: loadMigrations accepted it", name)
		}
	}
	got, err := loadMigrations(fstest.MapFS{"migrations/0002_b.sql": file("B"), "migrations/0001_a.sql": file("A")})
	if err != nil || len(got) != 2 || got[0] != "A" || got[1] != "B" {
		t.Fatalf("loadMigrations = %q, %v", got, err)
	}
	names, err := migrationFS.ReadDir("migrations")
	if err != nil || len(names) != len(migrations) {
		t.Fatalf("embedded %d files, loaded %d (%v)", len(names), len(migrations), err)
	}
}
