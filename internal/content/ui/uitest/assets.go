package uitest

import (
	"strings"
	"testing"

	"github.com/mrRedSun/redrop/internal/content/ui"
)

// Assets is the validated fixture build, the share build every Go test
// serves instead of the embedded one.
func Assets(t testing.TB) *ui.Assets {
	t.Helper()
	a, err := ui.Load(FS())
	if err != nil {
		t.Fatal(err)
	}
	return a
}

// Entry is one entry of the fixture build: the single source for the asset
// tags and policy sources a test expects.
func Entry(t testing.TB, name string) ui.Entry {
	t.Helper()
	return Assets(t).Entry(name)
}

// Sources is the space-separated list of each path on origin, as a policy
// directive lists them.
func Sources(origin string, paths []string) string {
	sources := make([]string, len(paths))
	for i, p := range paths {
		sources[i] = origin + p
	}
	return strings.Join(sources, " ")
}
