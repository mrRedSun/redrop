// Package ui embeds and validates the share build that web/vite.share.config.ts
// writes to dist/. It depends on neither the dashboard nor artifacts, and only
// files listed in the build manifest can leave it.
package ui

import (
	"crypto/sha256"
	"embed"
	"encoding/hex"
	"fmt"
	"io"
	"io/fs"
	"slices"
	"sort"

	"github.com/mrRedSun/redrop/internal/webcontract"
)

//go:embed all:dist
var dist embed.FS

// Entry names. Go selects one per page kind, and every build must contain
// all of webcontract.Entries, so a page never lacks its entry at run time.
const (
	PageEntry      = "page"      // the content apex; its stylesheet styles every card page
	GateEntry      = "gate"      // the gate, which keeps the link's fragment through Open
	FrameEntry     = "frame"     // the plaintext viewer page
	FileEntry      = "file"      // the file page, with the lazily loaded media player
	EncryptedEntry = "encrypted" // the end-to-end encrypted viewer page
	BrowseEntry    = "browse"    // the code browser, which starts the preview workers
	// EncryptedBrowseEntry is the end-to-end encrypted code browser: the
	// browse modules over a snapshot decrypted in the page, behind the
	// navigation guard. It starts the same preview workers.
	EncryptedBrowseEntry = "encrypted-browse"
	// ReviewEntry is a review guide's page: the React tour over the review
	// endpoints. It starts the same preview workers.
	ReviewEntry = "review"
	// MarketingEntry is the product landing page on the content apex,
	// served only when REDROP_MARKETING_PAGE is on: a theme switch and the
	// showcase tabs, with its own stylesheet and the review page's fonts.
	MarketingEntry = "marketing"
)

// Worker names (webcontract.Workers). Both code browser entries and the
// review entry start both.
const (
	HighlightWorker = "highlight" // syntax highlighting, with lazy grammar chunks
	MarkdownWorker  = "markdown"  // Markdown parsing for the rendered preview
)

// asset is one validated file, ready to serve. imports is set on workers
// only: the URL paths of every chunk the worker may import, for its policy.
type asset struct {
	body    []byte
	mime    string
	etag    string
	worker  bool
	imports []string
}

// Assets is a validated build. It is immutable after Load.
type Assets struct {
	manifest manifest
	files    map[string]asset  // keyed by exact URL path, never a filesystem path
	security map[string]Script // keyed by security script name (security.go)
	entries  map[string]Entry  // keyed by entry name, computed once at Load
}

// Embedded loads the build compiled into the binary. A checkout that has not
// run npm run build in web/ holds only the placeholder and fails here.
func Embedded() (*Assets, error) {
	root, err := fs.Sub(dist, "dist")
	if err != nil {
		return nil, err
	}
	return Load(root)
}

// Load validates a build: its manifest, then every listed file. Tests pass an
// explicit fixture; a missing build is an error, never a development fallback.
func Load(root fs.FS) (*Assets, error) {
	b, err := readBounded(root, "manifest.json", maxManifestBytes)
	if err != nil {
		return nil, fmt.Errorf("share assets: missing or unreadable manifest.json; run npm run build in web/: %w", err)
	}
	m, err := decodeManifest(b)
	if err != nil {
		return nil, fmt.Errorf("share assets: invalid manifest.json: %w", err)
	}
	if err := m.validate(); err != nil {
		return nil, fmt.Errorf("share assets: %w", err)
	}
	files, err := readAssets(root, m)
	if err != nil {
		return nil, fmt.Errorf("share assets: %w", err)
	}
	security, err := readSecurity(root)
	if err != nil {
		return nil, fmt.Errorf("share assets: %w", err)
	}
	return &Assets{manifest: m, files: files, security: security, entries: m.entries()}, nil
}

// readAssets reads every listed file, and only those, under size limits.
func readAssets(root fs.FS, m manifest) (map[string]asset, error) {
	files := make(map[string]asset, len(m.Assets))
	total := 0
	for file, r := range m.Assets {
		body, err := readBounded(root, file, maxAssetBytes)
		if err != nil {
			return nil, err
		}
		if len(body) == 0 {
			return nil, fmt.Errorf("asset %q is empty", file)
		}
		total += len(body)
		if total > maxBuildBytes {
			return nil, fmt.Errorf("build exceeds %d bytes", maxBuildBytes)
		}
		files[assetURL(file)] = asset{
			body:    body,
			mime:    mimeType(r.Type),
			etag:    etagOf(body),
			worker:  r.Type == typeWorker,
			imports: workerImports(m, file, r),
		}
	}
	return files, nil
}

// workerImports is the sorted closure of a worker's module imports, without
// the worker itself; nil for other assets.
func workerImports(m manifest, file string, r record) []string {
	if r.Type != typeWorker {
		return nil
	}
	var out []string
	m.walk(file, workerEdges, func(dep string, _ record) bool {
		if dep != file {
			out = append(out, assetURL(dep))
		}
		return true
	})
	sort.Strings(out)
	return out
}

// readBounded reads name, failing rather than truncating above limit.
func readBounded(root fs.FS, name string, limit int64) ([]byte, error) {
	f, err := root.Open(name)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	b, err := io.ReadAll(io.LimitReader(f, limit+1))
	if err != nil {
		return nil, err
	}
	if int64(len(b)) > limit {
		return nil, fmt.Errorf("%s exceeds %d bytes", name, limit)
	}
	return b, nil
}

// etagOf is the strong validator of a file's bytes: its quoted SHA-256.
func etagOf(body []byte) string {
	sum := sha256.Sum256(body)
	return `"` + hex.EncodeToString(sum[:]) + `"`
}

// assetURL maps a validated manifest filename ("assets/x-hash.js") to its
// URL path. The filename pattern guarantees the result needs no escaping.
func assetURL(file string) string { return webcontract.AssetsPath + file[len("assets/"):] }

// Entry is what one page needs from the build, as URL paths on its origin.
// Script and CSS are the HTML tags; Scripts, Styles, Workers and Fonts are
// the page's complete policy, lazy chunks included. All lists are sorted.
type Entry struct {
	Script  string   // the entry module
	CSS     []string // stylesheets loaded with the entry
	Scripts []string // script-src: the entry, its imports and lazy chunks
	Styles  []string // style-src: every stylesheet any of those can load
	// Workers is worker-src: the dedicated workers the entry starts and their
	// static imports. A module worker's static imports are fetched with the
	// page's policy as worker requests; its dynamic imports, with its own.
	Workers []string
	Fonts   []string // font-src: the fonts its stylesheets name
}

// StylesOnly is e without its scripts: the stylesheet of a page that runs
// no script, such as a message, a listing or the key intake helper.
func (e Entry) StylesOnly() Entry {
	return Entry{CSS: e.CSS, Styles: e.Styles, Fonts: e.Fonts}
}

// Stylesheet returns the body and ETag of the asset at URL path, which must
// be a stylesheet. The app-origin key intake page serves the card
// stylesheet from here under its own exact path.
func (a *Assets) Stylesheet(path string) (body []byte, etag string, ok bool) {
	f, ok := a.files[path]
	if !ok || f.mime != mimeType(typeStyle) {
		return nil, "", false
	}
	return f.body, f.etag, true
}

// Entry returns the named entry's tags and policy sources, as copies the
// caller may keep or modify. Entry names are compile-time constants, so an
// unknown name is a programming error.
func (a *Assets) Entry(name string) Entry {
	e, ok := a.entries[name]
	if !ok {
		panic("share assets: unknown entry " + name)
	}
	e.CSS, e.Scripts, e.Styles, e.Workers, e.Fonts = slices.Clone(e.CSS), slices.Clone(e.Scripts), slices.Clone(e.Styles), slices.Clone(e.Workers), slices.Clone(e.Fonts)
	return e
}

// entries computes every entry once, so a page render walks nothing.
func (m manifest) entries() map[string]Entry {
	out := make(map[string]Entry, len(m.Entries))
	for name, file := range m.Entries {
		out[name] = m.entry(file)
	}
	return out
}

// entry walks one entry chunk's dependencies into its tags and policy sources.
func (m manifest) entry(file string) Entry {
	e := Entry{Script: assetURL(file)}
	m.walk(file, eagerEdges, func(file string, r record) bool {
		if r.Type == typeStyle {
			e.CSS = append(e.CSS, assetURL(file))
		}
		return true
	})
	m.walk(file, allEdges, func(file string, r record) bool {
		switch r.Type {
		case typeWorker:
			// A worker's imports are never the document's scripts: its
			// static module graph is worker-src, and its lazy chunks are
			// limited by its own response policy.
			m.walk(file, staticEdges, func(dep string, _ record) bool {
				e.Workers = append(e.Workers, assetURL(dep))
				return true
			})
			return false
		case typeStyle:
			e.Styles = append(e.Styles, assetURL(file))
		case typeFont:
			e.Fonts = append(e.Fonts, assetURL(file))
		default:
			e.Scripts = append(e.Scripts, assetURL(file))
		}
		return true
	})
	e.Workers = slices.Compact(slices.Sorted(slices.Values(e.Workers)))
	for _, list := range [][]string{e.CSS, e.Scripts, e.Styles, e.Fonts} {
		sort.Strings(list)
	}
	return e
}

// Worker returns the URL path of the named dedicated worker. Worker names are
// compile-time constants, so an unknown name is a programming error.
func (a *Assets) Worker(name string) string {
	file, ok := a.manifest.Workers[name]
	if !ok {
		panic("share assets: unknown worker " + name)
	}
	return assetURL(file)
}
