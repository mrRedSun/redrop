// Package boundary holds tests of the module's import boundaries.
package boundary

import (
	"os/exec"
	"strings"
	"testing"
)

const module = "github.com/mrRedSun/redrop"

const fuego = "github.com/go-fuego/fuego"

// deps lists the transitive imports of pkg, a package path relative to the
// module root, as reported by the go command.
func deps(t *testing.T, pkg string) []string {
	t.Helper()
	return goList(t, "-deps", "./"+pkg)
}

// directImports maps every package of the module to the packages its
// non-test files import directly.
func directImports(t *testing.T) map[string][]string {
	t.Helper()
	m := map[string][]string{}
	for _, line := range goListLines(t, "-f", "{{.ImportPath}} {{join .Imports \" \"}}", "./...") {
		f := strings.Fields(line)
		if len(f) > 0 {
			m[f[0]] = f[1:]
		}
	}
	return m
}

func goList(t *testing.T, args ...string) []string {
	t.Helper()
	var out []string
	for _, line := range goListLines(t, args...) {
		out = append(out, strings.Fields(line)...)
	}
	return out
}

func goListLines(t *testing.T, args ...string) []string {
	t.Helper()
	cmd := exec.Command("go", append([]string{"list"}, args...)...)
	cmd.Dir = "../.."
	out, err := cmd.Output()
	if err != nil {
		if ee, ok := err.(*exec.ExitError); ok {
			t.Fatalf("go list %s: %v\n%s", strings.Join(args, " "), err, ee.Stderr)
		}
		t.Fatalf("go list %s: %v", strings.Join(args, " "), err)
	}
	return strings.Split(strings.TrimSpace(string(out)), "\n")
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
		fuego,
	}
	for _, d := range deps(t, "cmd/redrop") {
		for _, s := range serverOnly {
			if within(d, s) {
				t.Errorf("cmd/redrop imports %s", d)
			}
		}
	}
}

// layerRules are the server's layering rules. Each package (and the packages
// below it) must not import any forbidden package (or one below it).
// Transitive rules check the whole dependency graph of non-test files;
// direct rules check only the package's own imports, for packages that may
// reach a forbidden package through an allowed dependency.
var layerRules = []struct {
	pkg        string
	transitive bool
	forbidden  []string
	why        string
}{
	{
		pkg:        "internal/store",
		transitive: true,
		forbidden: []string{
			module + "/internal/sharing",
			module + "/internal/httpapi",
			module + "/internal/content",
			module + "/internal/janitor",
			module + "/internal/app",
			module + "/pkg/api",
			"net/http",
			fuego,
		},
		why: "storage sits below services and transports and speaks no HTTP or wire types",
	},
	{
		pkg:        "internal/sharing",
		transitive: true,
		forbidden: []string{
			module + "/internal/httpapi",
			module + "/internal/content",
			fuego,
		},
		why: "the sharing service sits below both transports",
	},
	{
		// sharing reaches net/http through allowed dependencies (config,
		// contenttype, headers, notify for outbound webhooks, tunnel for its
		// reverse proxy), so this rule checks only its own imports: the
		// service itself neither serves nor sends HTTP.
		pkg:       "internal/sharing",
		forbidden: []string{"net/http"},
		why:       "HTTP belongs to the transports and to the dependencies that make outbound calls",
	},
	{
		// httpapi reaches the store through the services it calls.
		pkg:       "internal/httpapi",
		forbidden: []string{module + "/internal/store"},
		why:       "the HTTP API maps service results (dto.go), never storage records",
	},
}

func TestLayerRules(t *testing.T) {
	direct := directImports(t)
	for _, r := range layerRules {
		kind := "directly"
		if r.transitive {
			kind = "transitively"
		}
		t.Run(r.pkg+"/"+kind, func(t *testing.T) {
			var imported []string
			if r.transitive {
				imported = deps(t, r.pkg+"/...")
			} else {
				for p, imps := range direct {
					if within(p, module+"/"+r.pkg) {
						imported = append(imported, imps...)
					}
				}
			}
			for _, d := range imported {
				for _, f := range r.forbidden {
					if within(d, f) {
						t.Errorf("%s imports %s %s: %s", r.pkg, kind, d, r.why)
					}
				}
			}
		})
	}
}

// Fuego is the HTTP API's framework: only internal/httpapi imports it, so
// the services and the content transport stay framework-free.
func TestOnlyHTTPAPIImportsFuego(t *testing.T) {
	for p, imps := range directImports(t) {
		if within(p, module+"/internal/httpapi") {
			continue
		}
		for _, d := range imps {
			if within(d, fuego) {
				t.Errorf("%s imports %s; only internal/httpapi may", p, d)
			}
		}
	}
}
