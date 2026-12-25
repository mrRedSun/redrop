package store

import (
	"embed"
	"fmt"
	"io/fs"
	"path"
	"strconv"
	"strings"
)

// migrationFS holds one file per schema version, named NNNN_<what>.sql.
// File NNNN takes a database from PRAGMA user_version NNNN-1 to NNNN, so the
// numbering is the production schema version: never renumber, edit or remove
// a released file, only add the next one.
//
//go:embed migrations/*.sql
var migrationFS embed.FS

// migrations is every schema version's SQL, version 1 first.
var migrations = mustLoadMigrations(migrationFS)

func mustLoadMigrations(fsys fs.FS) []string {
	m, err := loadMigrations(fsys)
	if err != nil {
		panic(err)
	}
	return m
}

// loadMigrations reads migrations/*.sql in version order and checks that the
// versions run 1, 2, ... without a gap or a duplicate.
func loadMigrations(fsys fs.FS) ([]string, error) {
	names, err := fs.Glob(fsys, "migrations/*.sql")
	if err != nil {
		return nil, err
	}
	out := make([]string, 0, len(names))
	for i, name := range names { // fs.Glob sorts lexically: 0001 < 0002 < ...
		base := path.Base(name)
		num, _, ok := strings.Cut(base, "_")
		v, err := strconv.Atoi(num)
		if !ok || err != nil || len(num) != 4 {
			return nil, fmt.Errorf("migration %s: name must be NNNN_<what>.sql", base)
		}
		if v != i+1 {
			return nil, fmt.Errorf("migration %s: want version %d (versions must be contiguous and unique)", base, i+1)
		}
		b, err := fs.ReadFile(fsys, name)
		if err != nil {
			return nil, err
		}
		if strings.TrimSpace(string(b)) == "" {
			return nil, fmt.Errorf("migration %s is empty", base)
		}
		out = append(out, string(b))
	}
	if len(out) == 0 {
		return nil, fmt.Errorf("no migrations embedded")
	}
	return out, nil
}
