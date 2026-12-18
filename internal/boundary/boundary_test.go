// Package boundary holds tests of the module's import boundaries.
package boundary

import (
	"os/exec"
	"strings"
	"testing"
)

const module = "github.com/mrRedSun/redrop"

// deps lists the transitive imports of pkg, a package path relative to the
// module root, as reported by the go command.
func deps(t *testing.T, pkg string) []string {
	t.Helper()
	cmd := exec.Command("go", "list", "-deps", "./"+pkg)
	cmd.Dir = "../.."
	out, err := cmd.Output()
	if err != nil {
		if ee, ok := err.(*exec.ExitError); ok {
			t.Fatalf("go list -deps ./%s: %v\n%s", pkg, err, ee.Stderr)
		}
		t.Fatalf("go list -deps ./%s: %v", pkg, err)
	}
	return strings.Fields(string(out))
}

// within reports whether path is root or a package below it.
func within(path, root string) bool {
	return path == root || strings.HasPrefix(path, root+"/")
}

// pkg/api is the module's only public package, so it must build for an
// outside module: none of its imports may be internal.
func TestPublicAPIImportsNoInternalPackage(t *testing.T) {
	for _, d := range deps(t, "pkg/api") {
		if within(d, module+"/internal") {
			t.Errorf("pkg/api imports %s", d)
		}
	}
}

// The CLI binary carries no server code: no storage, services, transports or
// server-only libraries.
func TestCLIImportsNoServerPackage(t *testing.T) {
	serverOnly := []string{
		module + "/internal/sharing",
		module + "/internal/store",
		module + "/internal/httpapi",
		module + "/internal/content",
		module + "/internal/app",
		module + "/cmd/redrop-server",
		"modernc.org/sqlite",
		"github.com/go-fuego/fuego",
	}
	for _, d := range deps(t, "cmd/redrop") {
		for _, s := range serverOnly {
			if within(d, s) {
				t.Errorf("cmd/redrop imports %s", d)
			}
		}
	}
}
