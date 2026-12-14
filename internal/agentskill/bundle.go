// Package agentskill installs, updates and removes the redrop agent skill:
// an Agent Skills directory (SKILL.md plus supporting files) embedded in
// the CLI, so the installed skill always matches the installed CLI.
//
// An install is "managed" when it carries a manifest (.redrop-skill.json)
// with the SHA-256 of every file. The package replaces only managed,
// unmodified installs unless the caller forces it, writes through a
// temporary directory beside the target, and never follows symlinks inside
// the target.
package agentskill

import (
	"crypto/sha256"
	"embed"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io/fs"
	"path"
	"sort"
	"strings"
)

// Name is the skill's name: its directory name and its front matter name.
const Name = "redrop"

// GuideReference is the generated reference file, written from the
// installing CLI's `redrop guide` text.
const GuideReference = "references/cli-guide.md"

// ManifestName is the manifest file inside a managed install.
const ManifestName = ".redrop-skill.json"

// skillFiles is the skill as committed in skill/.
//
//go:embed skill
var skillFiles embed.FS

// File is one file of the skill, at a slash-separated relative path.
type File struct {
	Path string
	Data []byte
}

// Bundle is the complete skill a CLI installs: the embedded files plus the
// generated guide reference, with their hashes.
type Bundle struct {
	CLIVersion    string
	Files         []File            // sorted by Path
	Hashes        map[string]string // Path -> lower-case hex SHA-256
	ContentSHA256 string            // see contentHash
}

// NewBundle builds the skill for a CLI of cliVersion whose `redrop guide`
// text is guide.
func NewBundle(cliVersion, guide string) (Bundle, error) {
	var files []File
	err := fs.WalkDir(skillFiles, "skill", func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		b, err := skillFiles.ReadFile(p)
		if err != nil {
			return err
		}
		files = append(files, File{Path: strings.TrimPrefix(p, "skill/"), Data: b})
		return nil
	})
	if err != nil {
		return Bundle{}, fmt.Errorf("read the embedded skill: %w", err)
	}
	files = append(files, File{Path: GuideReference, Data: []byte(guideReference(cliVersion, guide))})
	sort.Slice(files, func(i, j int) bool { return files[i].Path < files[j].Path })
	b := Bundle{CLIVersion: cliVersion, Files: files, Hashes: map[string]string{}}
	for _, f := range files {
		b.Hashes[f.Path] = sha256Hex(f.Data)
	}
	b.ContentSHA256 = contentHash(b.Hashes)
	return b, nil
}

func guideReference(cliVersion, guide string) string {
	return "<!-- Generated from `redrop guide` of redrop " + cliVersion +
		" by `redrop skill install`. `redrop skill update` replaces this file. -->\n\n" + guide
}

// File returns the content of the skill file at p.
func (b Bundle) File(p string) ([]byte, bool) {
	for _, f := range b.Files {
		if f.Path == p {
			return f.Data, true
		}
	}
	return nil, false
}

// Paths lists the skill's files.
func (b Bundle) Paths() []string {
	out := make([]string, len(b.Files))
	for i, f := range b.Files {
		out[i] = f.Path
	}
	return out
}

func (b Bundle) manifest() Manifest {
	files := make(map[string]string, len(b.Hashes))
	for p, h := range b.Hashes {
		files[p] = h
	}
	return Manifest{Schema: manifestSchema, Skill: Name, CLIVersion: b.CLIVersion, ContentSHA256: b.ContentSHA256, Files: files}
}

func sha256Hex(b []byte) string {
	h := sha256.Sum256(b)
	return hex.EncodeToString(h[:])
}

// contentHash identifies a whole skill: the SHA-256 of its sha256sum-style
// listing ("<hex>  <path>\n" per file, sorted by path).
func contentHash(files map[string]string) string {
	paths := make([]string, 0, len(files))
	for p := range files {
		paths = append(paths, p)
	}
	sort.Strings(paths)
	var sb strings.Builder
	for _, p := range paths {
		sb.WriteString(files[p] + "  " + p + "\n")
	}
	return sha256Hex([]byte(sb.String()))
}

// manifestSchema is the manifest format version.
const manifestSchema = 1

// maxManifestSize bounds the manifest read.
const maxManifestSize = 64 << 10

// Manifest marks a managed install. It is written last, so a directory
// without one was never completely installed by redrop.
type Manifest struct {
	Schema        int               `json:"schema"`
	Skill         string            `json:"skill"`
	CLIVersion    string            `json:"cli_version"`
	ContentSHA256 string            `json:"content_sha256"`
	Files         map[string]string `json:"files"`
}

func (m Manifest) encode() []byte {
	b, _ := json.MarshalIndent(m, "", "  ") // a struct of strings and maps cannot fail
	return append(b, '\n')
}

// parseManifest decodes and validates a manifest. Anything unexpected makes
// the install unmanaged: redrop only replaces what it can account for.
func parseManifest(b []byte) (Manifest, error) {
	var m Manifest
	if err := json.Unmarshal(b, &m); err != nil {
		return m, err
	}
	switch {
	case m.Schema != manifestSchema:
		return m, fmt.Errorf("unknown schema %d", m.Schema)
	case m.Skill != Name:
		return m, fmt.Errorf("skill %q is not %q", m.Skill, Name)
	case len(m.Files) == 0:
		return m, fmt.Errorf("no files")
	}
	for p, h := range m.Files {
		if !validRelPath(p) || p == ManifestName {
			return m, fmt.Errorf("invalid file path %q", p)
		}
		if len(h) != 64 || strings.Trim(h, "0123456789abcdef") != "" {
			return m, fmt.Errorf("invalid hash for %q", p)
		}
	}
	if contentHash(m.Files) != m.ContentSHA256 {
		return m, fmt.Errorf("content_sha256 does not match the file list")
	}
	return m, nil
}

// validRelPath accepts a clean, relative, slash-separated path below the
// skill directory.
func validRelPath(p string) bool {
	return p != "" && p != "." && path.Clean(p) == p && !path.IsAbs(p) &&
		p != ".." && !strings.HasPrefix(p, "../") && !strings.Contains(p, "\\")
}
