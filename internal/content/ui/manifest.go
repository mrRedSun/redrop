package ui

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"regexp"
	"strings"

	"github.com/mrRedSun/redrop/internal/webcontract"
)

// manifestVersion is the format written by web/vite.share.config.ts.
// Version 2 added named dedicated workers; version 3, stylesheet fonts.
const manifestVersion = 3

// Bounds on a build. They stop a corrupt or hostile build from becoming an
// unbounded allocation; a real build is far below each of them.
const (
	maxManifestBytes = 1 << 20
	maxEntries       = 32
	maxWorkers       = 8
	maxAssets        = 256
	maxAssetBytes    = 4 << 20
	maxBuildBytes    = 32 << 20
)

// Asset types. Each type has one file extension and one MIME type.
const (
	typeScript = "script"
	typeStyle  = "style"
	typeWorker = "worker"
	typeFont   = "font" // a woff2 file a stylesheet names
)

var (
	// A manifest filename is much narrower than a URL path: one "assets/"
	// directory, a name, a hash and an extension. It cannot carry percent
	// escapes, another separator, a dot segment, a query or fragment, or any
	// punctuation that would end a CSP source.
	filenamePattern = regexp.MustCompile(`^assets/[A-Za-z0-9_-]+-[A-Za-z0-9_-]{8,64}\.(js|css|woff2)$`)
	entryPattern    = regexp.MustCompile(`^[a-z][a-z0-9-]{0,31}$`)
)

// record is one emitted file and its direct dependencies, all manifest keys.
type record struct {
	Type           string   `json:"type"`
	Imports        []string `json:"imports"`        // static module imports
	DynamicImports []string `json:"dynamicImports"` // lazy module imports
	CSS            []string `json:"css"`            // stylesheets the chunk needs
	Workers        []string `json:"workers"`        // dedicated worker scripts
	Fonts          []string `json:"fonts"`          // fonts a stylesheet's url()s name
}

// manifest maps entry names to entry chunks, worker names to dedicated
// worker scripts, and every file to its record. A worker is no entry: a page
// reaches it only through its entry's workers edge.
type manifest struct {
	Version int               `json:"version"`
	Entries map[string]string `json:"entries"`
	Workers map[string]string `json:"workers"`
	Assets  map[string]record `json:"assets"`
}

// decodeManifest parses exactly one JSON object with no unknown fields.
func decodeManifest(b []byte) (manifest, error) {
	var m manifest
	d := json.NewDecoder(bytes.NewReader(b))
	d.DisallowUnknownFields()
	if err := d.Decode(&m); err != nil {
		return m, err
	}
	if d.Decode(new(any)) != io.EOF {
		return m, errors.New("trailing data after the manifest object")
	}
	return m, nil
}

// validate checks the manifest's structure without reading any file:
// version and sizes, names and types, dependency targets, and that every
// listed file belongs to some entry.
func (m manifest) validate() error {
	if m.Version != manifestVersion {
		return fmt.Errorf("unsupported manifest version %d", m.Version)
	}
	if len(m.Entries) == 0 || len(m.Entries) > maxEntries {
		return fmt.Errorf("manifest has %d entries, want 1 to %d", len(m.Entries), maxEntries)
	}
	if len(m.Assets) == 0 || len(m.Assets) > maxAssets {
		return fmt.Errorf("manifest has %d assets, want 1 to %d", len(m.Assets), maxAssets)
	}
	for _, name := range webcontract.Entries {
		if _, ok := m.Entries[name]; !ok {
			return fmt.Errorf("required entry %q is missing", name)
		}
	}
	for name, file := range m.Entries {
		if !entryPattern.MatchString(name) || m.Assets[file].Type != typeScript {
			return fmt.Errorf("entry %q must name a listed script", name)
		}
	}
	if err := m.validateWorkers(); err != nil {
		return err
	}
	for file, r := range m.Assets {
		if err := m.validateRecord(file, r); err != nil {
			return err
		}
	}
	return m.validateReachable()
}

// validateWorkers checks that worker names and worker assets correspond one
// to one, so every worker Go serves has a name a page can select.
func (m manifest) validateWorkers() error {
	if len(m.Workers) > maxWorkers {
		return fmt.Errorf("manifest has %d workers, want at most %d", len(m.Workers), maxWorkers)
	}
	named := map[string]bool{}
	for name, file := range m.Workers {
		if !entryPattern.MatchString(name) || m.Assets[file].Type != typeWorker || named[file] {
			return fmt.Errorf("worker %q must name a distinct listed worker", name)
		}
		named[file] = true
	}
	for file, r := range m.Assets {
		if r.Type == typeWorker && !named[file] {
			return fmt.Errorf("worker asset %q has no worker name", file)
		}
	}
	return nil
}

func (m manifest) validateRecord(file string, r record) error {
	if !filenamePattern.MatchString(file) {
		return fmt.Errorf("invalid asset filename %q", file)
	}
	if extensionType(file) != r.Type && !(r.Type == typeWorker && extensionType(file) == typeScript) {
		return fmt.Errorf("asset %q has type %q, which does not match its extension", file, r.Type)
	}
	if r.Type == typeStyle && len(r.Imports)+len(r.DynamicImports)+len(r.CSS)+len(r.Workers) != 0 {
		return fmt.Errorf("stylesheet %q lists dependencies other than fonts", file)
	}
	// Only a stylesheet names fonts, and a font names nothing.
	if r.Type != typeStyle && len(r.Fonts) != 0 {
		return fmt.Errorf("%s %q lists fonts", r.Type, file)
	}
	if r.Type == typeFont && len(r.Imports)+len(r.DynamicImports)+len(r.CSS)+len(r.Workers) != 0 {
		return fmt.Errorf("font %q lists dependencies", file)
	}
	// A worker has no document to style and starts no workers of its own.
	if r.Type == typeWorker && len(r.CSS)+len(r.Workers) != 0 {
		return fmt.Errorf("worker %q lists stylesheets or workers", file)
	}
	for _, edge := range []struct {
		deps []string
		want string
	}{
		{r.Imports, typeScript},
		{r.DynamicImports, typeScript},
		{r.CSS, typeStyle},
		{r.Workers, typeWorker},
		{r.Fonts, typeFont},
	} {
		for _, dep := range edge.deps {
			if target, ok := m.Assets[dep]; !ok || target.Type != edge.want {
				return fmt.Errorf("asset %q depends on %q, which is not a listed %s", file, dep, edge.want)
			}
		}
	}
	return nil
}

// validateReachable rejects files that no entry can load: they would be
// servable while appearing in no page's policy.
func (m manifest) validateReachable() error {
	seen := map[string]bool{}
	for _, file := range m.Entries {
		m.walk(file, allEdges, func(file string, _ record) bool {
			seen[file] = true
			return true
		})
	}
	if len(seen) != len(m.Assets) {
		return fmt.Errorf("%d listed assets are unreachable from every entry", len(m.Assets)-len(seen))
	}
	return nil
}

// extensionType is the asset type a filename's extension implies.
func extensionType(file string) string {
	switch {
	case strings.HasSuffix(file, ".css"):
		return typeStyle
	case strings.HasSuffix(file, ".woff2"):
		return typeFont
	}
	return typeScript
}

// Response types of the build's files, shared with the stable-URL scripts and
// stylesheets that content serves outside the manifest.
const (
	MIMEJavaScript = "text/javascript; charset=utf-8"
	MIMEStylesheet = "text/css; charset=utf-8"
	MIMEWOFF2      = "font/woff2"
)

// mimeType is the response type of a validated asset.
func mimeType(t string) string {
	switch t {
	case typeStyle:
		return MIMEStylesheet
	case typeFont:
		return MIMEWOFF2
	}
	return MIMEJavaScript
}

// workerEdges are the module imports a worker may load: static and lazy,
// never stylesheets or other workers. Its response policy lists them all,
// whichever policy a browser applies to static imports.
func workerEdges(r record) [][]string { return [][]string{r.Imports, r.DynamicImports} }

// staticEdges are a module's static imports: a module worker's static graph
// is fetched as worker requests under the starting page's worker-src.
func staticEdges(r record) [][]string { return [][]string{r.Imports} }

// edges selects which dependency lists a walk follows.
type edges func(record) [][]string

// eagerEdges are loaded with the entry itself: its stylesheets and static
// imports. They become HTML tags.
func eagerEdges(r record) [][]string { return [][]string{r.CSS, r.Imports} }

// allEdges include lazy imports, workers and fonts. They form a page's
// policy.
func allEdges(r record) [][]string {
	return [][]string{r.CSS, r.Imports, r.DynamicImports, r.Workers, r.Fonts}
}

// walk visits file and its dependencies along follow, each once. visit
// returns false to stop the walk descending below that file. Dependencies
// must be listed; validate checks that before any walk relies on it.
func (m manifest) walk(file string, follow edges, visit func(string, record) bool) {
	seen := map[string]bool{}
	var step func(string)
	step = func(file string) {
		if seen[file] {
			return
		}
		seen[file] = true
		r := m.Assets[file]
		if !visit(file, r) {
			return
		}
		for _, deps := range follow(r) {
			for _, dep := range deps {
				step(dep)
			}
		}
	}
	step(file)
}
