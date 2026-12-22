package store

import (
	"errors"
	"slices"
	"strings"

	"modernc.org/sqlite"
	sqlite3 "modernc.org/sqlite/lib"
)

// SQLite extended result codes for the constraint violations the store
// tells apart.
const (
	constraintUnique     = sqlite3.SQLITE_CONSTRAINT_UNIQUE
	constraintPrimaryKey = sqlite3.SQLITE_CONSTRAINT_PRIMARYKEY
	constraintForeignKey = sqlite3.SQLITE_CONSTRAINT_FOREIGNKEY
)

// isConstraint reports whether err is a SQLite constraint violation with the
// extended result code code. A non-empty column ("table.column") must also
// be one of the columns the violation names, for tables whose constraints
// share a code; SQLite reports the columns only in the message
// ("UNIQUE constraint failed: t.a, t.b").
func isConstraint(err error, code int, column string) bool {
	var se *sqlite.Error
	if !errors.As(err, &se) || se.Code() != code {
		return false
	}
	if column == "" {
		return true
	}
	// modernc reports "constraint failed: UNIQUE constraint failed: t.a,
	// t.b (2067)": the columns follow the last "failed: ", then the code.
	msg := se.Error()
	i := strings.LastIndex(msg, "constraint failed: ")
	if i < 0 {
		return false
	}
	cols, _, _ := strings.Cut(msg[i+len("constraint failed: "):], " (")
	return slices.Contains(strings.Split(cols, ", "), column)
}
