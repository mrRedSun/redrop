package store

import (
	"database/sql"
	"errors"
	"fmt"
	"path/filepath"
	"testing"

	_ "modernc.org/sqlite"
)

func TestIsConstraint(t *testing.T) {
	db, err := sql.Open("sqlite", "file:"+filepath.Join(t.TempDir(), "c.db")+"?_pragma=foreign_keys(1)")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	for _, q := range []string{
		`CREATE TABLE parent (id TEXT PRIMARY KEY, slug TEXT NOT NULL UNIQUE, slugx TEXT UNIQUE)`,
		`CREATE TABLE child (a TEXT NOT NULL, b TEXT NOT NULL, ev TEXT NOT NULL, parent TEXT REFERENCES parent(id),
			PRIMARY KEY (a, b), UNIQUE (a, ev))`,
		`INSERT INTO parent (id, slug, slugx) VALUES ('p1', 's1', 'x1')`,
		`INSERT INTO child (a, b, ev) VALUES ('a', 'b', 'e')`,
	} {
		if _, err := db.Exec(q); err != nil {
			t.Fatal(err)
		}
	}
	violation := func(q string) error {
		t.Helper()
		_, err := db.Exec(q)
		if err == nil {
			t.Fatalf("%s: no error", q)
		}
		// The store wraps errors on their way up; the check must see through that.
		return fmt.Errorf("wrapped: %w", err)
	}
	primary := violation(`INSERT INTO parent (id, slug) VALUES ('p1', 's2')`)
	unique := violation(`INSERT INTO parent (id, slug) VALUES ('p2', 's1')`)
	uniqueOther := violation(`INSERT INTO parent (id, slug, slugx) VALUES ('p2', 's2', 'x1')`)
	compositePrimary := violation(`INSERT INTO child (a, b, ev) VALUES ('a', 'b', 'f')`)
	compositeUnique := violation(`INSERT INTO child (a, b, ev) VALUES ('a', 'c', 'e')`)
	foreign := violation(`INSERT INTO child (a, b, ev, parent) VALUES ('z', 'z', 'z', 'missing')`)
	notNull := violation(`INSERT INTO parent (id) VALUES ('p3')`)

	for _, c := range []struct {
		name   string
		err    error
		code   int
		column string
		want   bool
	}{
		{"primary key", primary, constraintPrimaryKey, "", true},
		{"primary key column", primary, constraintPrimaryKey, "parent.id", true},
		{"primary key is not unique", primary, constraintUnique, "", false},
		{"unique", unique, constraintUnique, "parent.slug", true},
		{"unique is not primary key", unique, constraintPrimaryKey, "", false},
		{"other unique column", uniqueOther, constraintUnique, "parent.slug", false},
		{"column prefix does not match", unique, constraintUnique, "parent.slu", false},
		{"other unique column by name", uniqueOther, constraintUnique, "parent.slugx", true},
		{"composite primary key", compositePrimary, constraintPrimaryKey, "child.b", true},
		{"composite primary key first column", compositePrimary, constraintPrimaryKey, "child.a", true},
		{"composite unique", compositeUnique, constraintUnique, "child.ev", true},
		{"composite unique wrong column", compositeUnique, constraintUnique, "child.b", false},
		{"foreign key", foreign, constraintForeignKey, "", true},
		{"not null is none of them", notNull, constraintUnique, "", false},
		{"nil", nil, constraintUnique, "", false},
		{"plain error with the message", errors.New("UNIQUE constraint failed: parent.slug"), constraintUnique, "parent.slug", false},
	} {
		if got := isConstraint(c.err, c.code, c.column); got != c.want {
			t.Errorf("%s: isConstraint(%v, %d, %q) = %v, want %v", c.name, c.err, c.code, c.column, got, c.want)
		}
	}
}
