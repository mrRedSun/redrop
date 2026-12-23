package webcontract

import (
	"encoding/json"
	"os"
	"slices"
	"strings"
	"testing"
)

// Exercise every source extension in both runtimes, including dotfiles and
// uppercase names; unknown extensions and parent-directory dots stay unknown.
func TestFileTypeSource(t *testing.T) {
	data, err := os.ReadFile("../../web/packages/design/specs/file-types.json")
	if err != nil {
		t.Fatal(err)
	}
	var source struct {
		Folder, Fallback FileType
		Types            []struct {
			FileType
			Extensions []string
		}
	}
	if err := json.Unmarshal(data, &source); err != nil {
		t.Fatal(err)
	}
	if FolderType != source.Folder || FallbackType != source.Fallback {
		t.Fatal("default types drifted")
	}
	count := 0
	for _, typ := range source.Types {
		if !slices.Contains(FileTypeIcons, typ.Icon) || len(Icons[typ.Icon]) == 0 {
			t.Fatalf("unknown icon %q", typ.Icon)
		}
		for _, ext := range typ.Extensions {
			count++
			for _, name := range []string{"file" + ext, "dir/file" + strings.ToUpper(ext), ext} {
				if got := FileTypeForPath(name); got != typ.FileType {
					t.Errorf("%q: %+v, want %+v", name, got, typ.FileType)
				}
			}
		}
	}
	if count != len(typesByExtension) {
		t.Fatal("extension inventory drifted")
	}
	for _, name := range []string{"Makefile", "a.unknown", "a.md/Makefile", "a.md/", "a."} {
		if got := FileTypeForPath(name); got != FallbackType {
			t.Errorf("%q: %+v", name, got)
		}
	}
}
