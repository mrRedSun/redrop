package agentskill

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"runtime"
	"sort"
	"strings"
	"testing"
	"time"
)

const testGuide = "# redrop guide\n\nredrop share PATH\n"

func newTestManager(t *testing.T, version, guide string) *Manager {
	t.Helper()
	b, err := NewBundle(version, guide)
	if err != nil {
		t.Fatal(err)
	}
	return &Manager{FS: OSFS{}, Bundle: b, Now: func() time.Time { return time.Date(2026, 12, 14, 9, 30, 0, 0, time.UTC) }}
}

// testEnv is a fresh home and a separate project directory.
func testEnv(t *testing.T) Env {
	t.Helper()
	root := t.TempDir()
	e := Env{Home: filepath.Join(root, "home"), WorkDir: filepath.Join(root, "project")}
	for _, d := range []string{e.Home, e.WorkDir} {
		if err := os.Mkdir(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	return e
}

// at is a --dir style target: the directory alone, with no link.
func at(dir string) Target { return Target{Location: Location{Dir: dir}} }

func mustInstall(t *testing.T, m *Manager, targets ...Target) []Result {
	t.Helper()
	res, err := m.Install(targets, false)
	if err != nil {
		t.Fatal(err)
	}
	return res
}

// readTree maps every entry below dir to its content ("<dir>" for
// directories, "-> target" for links).
func readTree(t *testing.T, dir string) map[string]string {
	t.Helper()
	out := map[string]string{}
	err := filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, _ := filepath.Rel(dir, p)
		rel = filepath.ToSlash(rel)
		switch {
		case p == dir:
		case d.Type()&fs.ModeSymlink != 0:
			target, _ := os.Readlink(p)
			out[rel] = "-> " + target
		case d.IsDir():
			out[rel] = "<dir>"
		default:
			b, err := os.ReadFile(p)
			if err != nil {
				return err
			}
			out[rel] = string(b)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func requireInstalled(t *testing.T, m *Manager, dir string) {
	t.Helper()
	for _, f := range m.Bundle.Files {
		p := filepath.Join(dir, filepath.FromSlash(f.Path))
		b, err := os.ReadFile(p)
		if err != nil {
			t.Fatal(err)
		}
		if string(b) != string(f.Data) {
			t.Errorf("%s does not match the bundle", f.Path)
		}
		if runtime.GOOS != "windows" {
			fi, _ := os.Lstat(p)
			if fi.Mode().Perm() != 0o644 {
				t.Errorf("%s mode = %04o; want 0644", f.Path, fi.Mode().Perm())
			}
			di, _ := os.Lstat(filepath.Dir(p))
			if di.Mode().Perm() != 0o755 {
				t.Errorf("%s directory mode = %04o; want 0755", f.Path, di.Mode().Perm())
			}
		}
	}
	b, err := os.ReadFile(filepath.Join(dir, ManifestName))
	if err != nil {
		t.Fatal(err)
	}
	man, err := parseManifest(b)
	if err != nil {
		t.Fatal(err)
	}
	if man.CLIVersion != m.Bundle.CLIVersion || man.ContentSHA256 != m.Bundle.ContentSHA256 || !reflect.DeepEqual(man.Files, m.Bundle.Hashes) {
		t.Errorf("manifest = %+v; want the bundle's", man)
	}
	if st := m.Status([]Target{at(dir)})[0]; st.State != StateCurrent || !st.UpToDate || !st.Managed {
		t.Errorf("status after install = %+v; want current", st)
	}
}

// requireNoTemp checks that no staging or aside directory was left.
func requireNoTemp(t *testing.T, parent string) {
	t.Helper()
	ents, err := os.ReadDir(parent)
	if errors.Is(err, fs.ErrNotExist) {
		return
	}
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range ents {
		if strings.HasPrefix(e.Name(), ".redrop-skill-") {
			t.Errorf("leftover temporary entry %s in %s", e.Name(), parent)
		}
	}
}

func TestBundleContents(t *testing.T) {
	m := newTestManager(t, "1.2.3", testGuide)
	want := []string{"SKILL.md", "agents/openai.yaml", GuideReference, "templates/doc-page.html"}
	if got := m.Bundle.Paths(); !reflect.DeepEqual(got, want) {
		t.Fatalf("paths = %q; want %q", got, want)
	}
	ref, _ := m.Bundle.File(GuideReference)
	if !strings.HasSuffix(string(ref), testGuide) || !strings.Contains(string(ref), "redrop 1.2.3") {
		t.Errorf("guide reference = %q; want the guide text after a header naming the version", ref)
	}
	again := newTestManager(t, "1.2.3", testGuide)
	if again.Bundle.ContentSHA256 != m.Bundle.ContentSHA256 {
		t.Error("the content hash is not deterministic")
	}
	for _, other := range []*Manager{newTestManager(t, "1.2.4", testGuide), newTestManager(t, "1.2.3", testGuide+"more\n")} {
		if other.Bundle.ContentSHA256 == m.Bundle.ContentSHA256 {
			t.Error("a different version or guide must change the content hash")
		}
	}
}

// frontMatter is a deliberately strict parser for the SKILL.md header:
// "---", then "key: plain scalar" lines, then "---". Agents parse it as
// YAML, so anything that YAML would read differently from the plain text
// (quotes, indicators, comments, ": " inside a value) is rejected.
func frontMatter(doc string) (map[string]string, error) {
	lines := strings.Split(doc, "\n")
	if len(lines) < 3 || lines[0] != "---" {
		return nil, errors.New("SKILL.md must start with a --- line")
	}
	out := map[string]string{}
	for _, l := range lines[1:] {
		if l == "---" {
			return out, nil
		}
		k, v, ok := strings.Cut(l, ": ")
		if !ok || !regexp.MustCompile(`^[a-z][a-z_-]*$`).MatchString(k) {
			return nil, fmt.Errorf("not a key: value line: %q", l)
		}
		if _, dup := out[k]; dup {
			return nil, fmt.Errorf("duplicate key %q", k)
		}
		switch {
		case v == "" || v != strings.TrimSpace(v):
			return nil, fmt.Errorf("%s: empty or padded value", k)
		case strings.ContainsAny(v[:1], "-?:,[]{}#&*!|>'\"%@`"):
			return nil, fmt.Errorf("%s: value starts with a YAML indicator", k)
		case strings.Contains(v, ": ") || strings.Contains(v, " #"):
			return nil, fmt.Errorf("%s: value would not be a plain YAML scalar", k)
		}
		out[k] = v
	}
	return nil, errors.New("front matter is not closed")
}

func TestSkillFrontMatter(t *testing.T) {
	m := newTestManager(t, "dev", testGuide)
	doc, _ := m.Bundle.File("SKILL.md")
	fm, err := frontMatter(string(doc))
	if err != nil {
		t.Fatal(err)
	}
	if keys := len(fm); keys != 2 {
		t.Errorf("front matter has %d keys; want name and description only: %q", keys, fm)
	}
	if fm["name"] != Name || !regexp.MustCompile(`^[a-z0-9]+(-[a-z0-9]+)*$`).MatchString(fm["name"]) || len(fm["name"]) > 64 {
		t.Errorf("name = %q; want %q, lowercase and hyphens, at most 64 characters", fm["name"], Name)
	}
	if d := fm["description"]; len(d) < 40 || len(d) > 1024 || !strings.Contains(d, "Use when") {
		t.Errorf("description = %q; want a trigger-focused description of 40 to 1024 characters", d)
	}
	for _, bad := range []string{"--\nname: x\n---\n", "---\nname: 'x'\n---\n", "---\nname: a: b\n---\n", "---\nname: x\n", "---\nname: x\nname: y\n---\n"} {
		if _, err := frontMatter(bad); err == nil {
			t.Errorf("frontMatter(%q) accepted invalid front matter", bad)
		}
	}
	// The body links only to files that ship in the skill.
	for _, link := range regexp.MustCompile(`\]\(([^)#]+)\)`).FindAllStringSubmatch(string(doc), -1) {
		if _, ok := m.Bundle.File(link[1]); !ok && !strings.Contains(link[1], "://") {
			t.Errorf("SKILL.md links to %q, which the skill does not contain", link[1])
		}
	}
}

func TestEmbeddedSkillHasNoRealHosts(t *testing.T) {
	m := newTestManager(t, "dev", "")
	hostRE := regexp.MustCompile(`https?://([a-zA-Z0-9.-]+)`)
	for _, f := range m.Bundle.Files {
		for _, h := range hostRE.FindAllStringSubmatch(string(f.Data), -1) {
			host := h[1]
			if host != "example.com" && !strings.HasSuffix(host, ".example") && host != "www.w3.org" {
				t.Errorf("%s names host %q; use example.com or *.example", f.Path, host)
			}
		}
	}
}

func TestInstallEachScope(t *testing.T) {
	for _, scope := range []Scope{ScopeUser, ScopeProject} {
		for _, claude := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s/claude dir %v", scope, claude), func(t *testing.T) {
				e := testEnv(t)
				if claude {
					os.Mkdir(e.ClaudeRoot(scope), 0o755)
				}
				m := newTestManager(t, "1.0.0", testGuide)
				targets, err := e.InstallTargets(m.FS, Selection{Scope: string(scope)})
				if err != nil {
					t.Fatal(err)
				}
				base := map[Scope]string{ScopeUser: e.Home, ScopeProject: e.WorkDir}[scope]
				want := filepath.Join(base, ".agents", "skills", "redrop")
				if len(targets) != 1 || targets[0].Dir != want || targets[0].Scope != scope {
					t.Fatalf("targets = %+v; want %s", targets, want)
				}
				res := mustInstall(t, m, targets...)
				if res[0].Action != ActionInstalled || res[0].Kind != KindSkill || res[0].Version != "1.0.0" {
					t.Errorf("result = %+v; want the skill installed at 1.0.0", res[0])
				}
				requireInstalled(t, m, want)
				requireNoTemp(t, filepath.Dir(want))
				link := filepath.Join(base, ".claude", "skills", "redrop")
				if claude {
					requireLink(t, link, claudeLinkRel, want)
					if len(res) != 2 || res[1].Kind != KindClaudeLink || res[1].Action != ActionLinked {
						t.Errorf("results = %+v; want the link created", res)
					}
				} else if _, err := os.Lstat(filepath.Join(base, ".claude")); !errors.Is(err, fs.ErrNotExist) {
					t.Errorf("install created %s without a Claude Code directory", filepath.Join(base, ".claude"))
				}
				// Installing again changes nothing.
				res = mustInstall(t, m, targets...)
				for _, r := range res {
					if r.Action != ActionUnchanged {
						t.Errorf("second install: %+v; want unchanged", r)
					}
				}
			})
		}
	}
}

// requireLink checks that link is a symlink with exactly target, and that
// it reaches the skill in dir.
func requireLink(t *testing.T, link, target, dir string) {
	t.Helper()
	got, err := os.Readlink(link)
	if err != nil {
		t.Fatalf("%s is not a symlink: %v", link, err)
	}
	if got != target {
		t.Errorf("%s -> %q; want %q", link, got, target)
	}
	a, err1 := os.ReadFile(filepath.Join(link, "SKILL.md"))
	b, err2 := os.ReadFile(filepath.Join(dir, "SKILL.md"))
	if err1 != nil || err2 != nil || string(a) != string(b) {
		t.Errorf("SKILL.md through %s does not match %s: %v %v", link, dir, err1, err2)
	}
}

func TestInstallTargetsLinkChoice(t *testing.T) {
	e := testEnv(t)
	os.Mkdir(filepath.Join(e.Home, ".claude"), 0o755)
	got, _ := e.InstallTargets(OSFS{}, Selection{})
	if got[0].ClaudeLink != filepath.Join(e.Home, ".claude", "skills", "redrop") {
		t.Errorf("link = %q; want under ~/.claude", got[0].ClaudeLink)
	}
	got, _ = e.InstallTargets(OSFS{}, Selection{NoClaudeLink: true})
	if got[0].ClaudeLink != "" {
		t.Errorf("--no-claude-link still links %s", got[0].ClaudeLink)
	}
	got, _ = e.InstallTargets(OSFS{}, Selection{Dir: filepath.Join(e.Home, "x")})
	if got[0].ClaudeLink != "" || got[0].Scope != "" {
		t.Errorf("--dir target = %+v; want no scope and no link", got[0])
	}
	// CLAUDE_CONFIG_DIR replaces ~/.claude as Claude Code's directory.
	e.ClaudeConfigDir = filepath.Join(t.TempDir(), "cfg")
	got, _ = e.InstallTargets(OSFS{}, Selection{})
	if got[0].ClaudeLink != "" {
		t.Errorf("link = %q; want none while CLAUDE_CONFIG_DIR does not exist", got[0].ClaudeLink)
	}
	os.Mkdir(e.ClaudeConfigDir, 0o755)
	got, _ = e.InstallTargets(OSFS{}, Selection{})
	if got[0].ClaudeLink != filepath.Join(e.ClaudeConfigDir, "skills", "redrop") {
		t.Errorf("link = %q; want under CLAUDE_CONFIG_DIR", got[0].ClaudeLink)
	}
	if p := e.Target(ScopeProject).ClaudeLink; p != filepath.Join(e.WorkDir, ".claude", "skills", "redrop") {
		t.Errorf("project link = %q; CLAUDE_CONFIG_DIR must not move it", p)
	}
}

func TestSelectionErrors(t *testing.T) {
	e := testEnv(t)
	for _, sel := range []Selection{{Scope: "system"}, {Dir: "  "}} {
		_, err := e.InstallTargets(OSFS{}, sel)
		var ue *UsageError
		if !errors.As(err, &ue) {
			t.Errorf("InstallTargets(%+v) error = %v; want a UsageError", sel, err)
		}
		if _, err := e.Targets(sel); !errors.As(err, &ue) {
			t.Errorf("Targets(%+v) error = %v; want a UsageError", sel, err)
		}
	}
	got, err := e.Targets(Selection{Dir: "rel/skill"})
	if err != nil || len(got) != 1 || !filepath.IsAbs(got[0].Dir) || got[0].ClaudeLink != "" {
		t.Errorf("Targets(--dir rel) = %+v, %v; want one absolute directory without a link", got, err)
	}
}

func TestEnvFromOS(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	t.Setenv("CLAUDE_CONFIG_DIR", "")
	e, err := EnvFromOS()
	if err != nil || e.Home != home {
		t.Fatalf("EnvFromOS = %+v, %v", e, err)
	}
	t.Setenv("CLAUDE_CONFIG_DIR", "relative/claude")
	_, err = EnvFromOS()
	var ce *ConfigError
	if !errors.As(err, &ce) || !strings.Contains(err.Error(), "CLAUDE_CONFIG_DIR") {
		t.Errorf("relative CLAUDE_CONFIG_DIR: error = %v; want a ConfigError", err)
	}
	cfg := filepath.Join(home, "claude-alt")
	t.Setenv("CLAUDE_CONFIG_DIR", cfg)
	e, err = EnvFromOS()
	if err != nil || e.Target(ScopeUser).ClaudeLink != filepath.Join(cfg, "skills", "redrop") {
		t.Errorf("CLAUDE_CONFIG_DIR link = %+v, %v", e.Target(ScopeUser), err)
	}
	if e.Target(ScopeUser).Dir != filepath.Join(home, ".agents", "skills", "redrop") {
		t.Error("CLAUDE_CONFIG_DIR must not move the skill directory")
	}
}

func TestUpdateAfterVersionBump(t *testing.T) {
	e := testEnv(t)
	os.Mkdir(filepath.Join(e.Home, ".claude"), 0o755)
	old := newTestManager(t, "0.1.0", "# old guide\n")
	user, _ := e.InstallTargets(old.FS, Selection{})
	project := e.Target(ScopeProject)
	project.ClaudeLink = ""
	mustInstall(t, old, user[0], project)
	link := user[0].ClaudeLink
	linkBefore, _ := os.Lstat(link)
	// An unmanaged directory elsewhere is never part of update.
	foreign := filepath.Join(e.WorkDir, ".claude", "skills", "redrop")
	os.MkdirAll(foreign, 0o755)
	os.WriteFile(filepath.Join(foreign, "SKILL.md"), []byte("mine"), 0o644)

	cur := newTestManager(t, "0.2.0", "# new guide\n")
	for _, st := range cur.Status(e.KnownTargets()) {
		if st.State != StateOutdated || st.InstalledVersion != "0.1.0" || st.UpToDate {
			t.Errorf("status before update = %+v; want outdated from 0.1.0", st)
		}
	}
	if stale := cur.Stale(e.KnownTargets()); len(stale) != 2 {
		t.Errorf("Stale = %+v; want both installs", stale)
	}
	res, err := cur.Update(e.KnownTargets())
	if err != nil {
		t.Fatal(err)
	}
	if len(res) != 2 {
		t.Fatalf("results = %+v; want the two skill directories only", res)
	}
	for _, r := range res {
		if r.Kind != KindSkill || r.Action != ActionUpdated || r.PreviousVersion != "0.1.0" || r.Version != "0.2.0" {
			t.Errorf("result = %+v; want updated 0.1.0 -> 0.2.0", r)
		}
		requireInstalled(t, cur, r.Dir)
		requireNoTemp(t, filepath.Dir(r.Dir))
		ref, _ := os.ReadFile(filepath.Join(r.Dir, filepath.FromSlash(GuideReference)))
		if !strings.Contains(string(ref), "# new guide") {
			t.Errorf("%s still has the old guide", r.Dir)
		}
	}
	// The link was not touched, and now shows the new skill.
	if linkAfter, err := os.Lstat(link); err != nil || !os.SameFile(linkBefore, linkAfter) {
		t.Error("update replaced the Claude Code link")
	}
	requireLink(t, link, claudeLinkRel, user[0].Dir)
	if b, _ := os.ReadFile(filepath.Join(foreign, "SKILL.md")); string(b) != "mine" {
		t.Error("update touched an unmanaged directory")
	}
	if stale := cur.Stale(e.KnownTargets()); len(stale) != 0 {
		t.Errorf("Stale after update = %+v; want none", stale)
	}
	res, err = cur.Update(e.KnownTargets())
	if err != nil || len(res) != 2 || res[0].Action != ActionUnchanged || res[1].Action != ActionUnchanged {
		t.Errorf("second update = %+v, %v; want both unchanged", res, err)
	}
}

// foreignSetups each prepare dir with content install must not replace.
var foreignSetups = []struct {
	name  string
	state State
	setup func(t *testing.T, m *Manager, dir string)
}{
	{"unmanaged directory", StateUnmanaged, func(t *testing.T, m *Manager, dir string) {
		os.MkdirAll(dir, 0o755)
		os.WriteFile(filepath.Join(dir, "SKILL.md"), []byte("hand written"), 0o644)
	}},
	{"regular file", StateUnmanaged, func(t *testing.T, m *Manager, dir string) {
		os.MkdirAll(filepath.Dir(dir), 0o755)
		os.WriteFile(dir, []byte("a file"), 0o644)
	}},
	{"invalid manifest", StateUnmanaged, func(t *testing.T, m *Manager, dir string) {
		mustInstall(t, m, at(dir))
		man := m.Bundle.manifest()
		man.Files["../outside"] = strings.Repeat("0", 64)
		man.ContentSHA256 = contentHash(man.Files)
		os.Remove(filepath.Join(dir, ManifestName))
		os.WriteFile(filepath.Join(dir, ManifestName), man.encode(), 0o644)
	}},
	{"modified file", StateModified, func(t *testing.T, m *Manager, dir string) {
		mustInstall(t, m, at(dir))
		os.WriteFile(filepath.Join(dir, "SKILL.md"), []byte("edited"), 0o644)
	}},
	{"added file", StateModified, func(t *testing.T, m *Manager, dir string) {
		mustInstall(t, m, at(dir))
		os.WriteFile(filepath.Join(dir, "notes.md"), []byte("mine"), 0o644)
	}},
	{"removed file", StateModified, func(t *testing.T, m *Manager, dir string) {
		mustInstall(t, m, at(dir))
		os.Remove(filepath.Join(dir, "agents", "openai.yaml"))
	}},
	{"symlink inside", StateModified, func(t *testing.T, m *Manager, dir string) {
		mustInstall(t, m, at(dir))
		// Same content behind a link: still not something redrop wrote.
		outside := t.TempDir()
		data, _ := m.Bundle.File("templates/doc-page.html")
		os.WriteFile(filepath.Join(outside, "doc-page.html"), data, 0o644)
		os.RemoveAll(filepath.Join(dir, "templates"))
		if err := os.Symlink(outside, filepath.Join(dir, "templates")); err != nil {
			t.Skip("symlinks unavailable:", err)
		}
	}},
	{"symlinked skill directory", StateSymlink, func(t *testing.T, m *Manager, dir string) {
		target := filepath.Join(t.TempDir(), "dotfiles-redrop")
		os.MkdirAll(target, 0o755)
		os.WriteFile(filepath.Join(target, "SKILL.md"), []byte("dotfiles"), 0o644)
		os.MkdirAll(filepath.Dir(dir), 0o755)
		if err := os.Symlink(target, dir); err != nil {
			t.Skip("symlinks unavailable:", err)
		}
	}},
}

func TestInstallRefusesForeignContent(t *testing.T) {
	for _, tc := range foreignSetups {
		t.Run(tc.name, func(t *testing.T) {
			e := testEnv(t)
			os.Mkdir(filepath.Join(e.Home, ".claude"), 0o755)
			m := newTestManager(t, "1.0.0", testGuide)
			user, _ := e.InstallTargets(m.FS, Selection{})
			project := e.Target(ScopeProject)
			tc.setup(t, m, user[0].Dir)
			before := readTree(t, e.Home)
			if st := m.Status(user)[0]; st.State != tc.state {
				t.Fatalf("state = %s (%s); want %s", st.State, st.Detail, tc.state)
			}
			res, err := m.Install([]Target{user[0], project}, false)
			var re *RefusedError
			if !errors.As(err, &re) || len(re.Refused) != 1 || re.Refused[0].Dir != user[0].Dir || re.Refused[0].Reason == "" {
				t.Fatalf("Install error = %v; want a RefusedError for %s", err, user[0].Dir)
			}
			if len(res) != 1 || res[0].Action != ActionRefused {
				t.Errorf("results = %+v; want one refusal", res)
			}
			// Nothing was written anywhere: not the refused target, not its
			// link, and not the other, acceptable target either.
			if after := readTree(t, e.Home); !reflect.DeepEqual(before, after) {
				t.Errorf("the home directory changed:\nbefore %q\nafter  %q", before, after)
			}
			if _, err := os.Lstat(project.Dir); !errors.Is(err, fs.ErrNotExist) {
				t.Errorf("a refused install still wrote %s", project.Dir)
			}
		})
	}
}

func TestUpdateRefusesModifiedButUpdatesOthers(t *testing.T) {
	e := testEnv(t)
	old := newTestManager(t, "0.1.0", "old\n")
	user, project := e.Target(ScopeUser), e.Target(ScopeProject)
	mustInstall(t, old, at(user.Dir), at(project.Dir))
	os.WriteFile(filepath.Join(user.Dir, "SKILL.md"), []byte("edited"), 0o644)
	cur := newTestManager(t, "0.2.0", "new\n")
	res, err := cur.Update(e.KnownTargets())
	var re *RefusedError
	if !errors.As(err, &re) || !re.Update || !strings.Contains(err.Error(), "--dir "+user.Dir+" --force") {
		t.Fatalf("Update error = %v; want an update RefusedError naming the directory", err)
	}
	if len(res) != 2 || res[0].Action != ActionRefused || res[1].Action != ActionUpdated {
		t.Errorf("results = %+v; want refused, updated", res)
	}
	if b, _ := os.ReadFile(filepath.Join(user.Dir, "SKILL.md")); string(b) != "edited" {
		t.Error("update overwrote a local change")
	}
}

func TestForceReplacesForeignContent(t *testing.T) {
	for _, tc := range foreignSetups {
		t.Run(tc.name, func(t *testing.T) {
			e := testEnv(t)
			m := newTestManager(t, "1.0.0", testGuide)
			target := e.Target(ScopeUser)
			target.ClaudeLink = ""
			tc.setup(t, m, target.Dir)
			var linkTarget string
			var targetBefore map[string]string
			if tc.state == StateSymlink {
				linkTarget, _ = os.Readlink(target.Dir)
				targetBefore = readTree(t, linkTarget)
			}
			var oldTree map[string]string
			if fi, err := os.Lstat(target.Dir); err == nil && fi.IsDir() {
				oldTree = readTree(t, target.Dir)
			}
			res, err := m.Install([]Target{target}, true)
			if err != nil {
				t.Fatal(err)
			}
			if res[0].Action != ActionReplaced || res[0].PreviousState != string(tc.state) {
				t.Errorf("result = %+v; want replaced from %s", res[0], tc.state)
			}
			requireInstalled(t, m, target.Dir)
			requireNoTemp(t, filepath.Dir(target.Dir))
			if tc.state == StateSymlink {
				if res[0].Backup != "" || res[0].LinkTarget != linkTarget {
					t.Errorf("result = %+v; want the link target reported and no backup", res[0])
				}
				if after := readTree(t, linkTarget); !reflect.DeepEqual(targetBefore, after) {
					t.Errorf("the symlink's target changed: %q -> %q", targetBefore, after)
				}
				return
			}
			wantBackup := target.Dir + ".bak-20261214T093000Z"
			if res[0].Backup != wantBackup {
				t.Fatalf("backup = %q; want %q", res[0].Backup, wantBackup)
			}
			if oldTree != nil {
				if got := readTree(t, wantBackup); !reflect.DeepEqual(got, oldTree) {
					t.Errorf("backup content = %q; want the previous directory %q", got, oldTree)
				}
			} else if b, err := os.ReadFile(wantBackup); err != nil || string(b) != "a file" {
				t.Errorf("backup of a file = %q, %v", b, err)
			}
		})
	}
	t.Run("backup names never collide", func(t *testing.T) {
		e := testEnv(t)
		m := newTestManager(t, "1.0.0", testGuide)
		dir := e.Target(ScopeUser).Dir
		var backups []string
		for range 3 {
			foreignSetups[0].setup(t, m, dir)
			os.WriteFile(filepath.Join(dir, ManifestName), []byte("{}"), 0o644) // invalid: unmanaged
			res, err := m.Install([]Target{at(dir)}, true)
			if err != nil {
				t.Fatal(err)
			}
			backups = append(backups, filepath.Base(res[0].Backup))
		}
		want := []string{"redrop.bak-20261214T093000Z", "redrop.bak-20261214T093000Z-2", "redrop.bak-20261214T093000Z-3"}
		if !reflect.DeepEqual(backups, want) {
			t.Errorf("backups = %q; want %q", backups, want)
		}
	})
}

// linkSetups each prepare the Claude Code link path with something that
// is not redrop's link.
var linkSetups = []struct {
	name  string
	state LinkState
	setup func(t *testing.T, m *Manager, link string) (keep string)
}{
	{"link elsewhere", LinkForeignSymlink, func(t *testing.T, m *Manager, link string) string {
		target := filepath.Join(t.TempDir(), "dotfiles", "redrop")
		os.MkdirAll(target, 0o755)
		os.WriteFile(filepath.Join(target, "SKILL.md"), []byte("dotfiles"), 0o644)
		os.MkdirAll(filepath.Dir(link), 0o755)
		if err := os.Symlink(target, link); err != nil {
			t.Skip("symlinks unavailable:", err)
		}
		return target
	}},
	{"hand-made directory", LinkForeign, func(t *testing.T, m *Manager, link string) string {
		os.MkdirAll(link, 0o755)
		os.WriteFile(filepath.Join(link, "SKILL.md"), []byte("hand written"), 0o644)
		return ""
	}},
	{"modified redrop copy", LinkForeign, func(t *testing.T, m *Manager, link string) string {
		mustInstall(t, m, at(link))
		os.WriteFile(filepath.Join(link, "SKILL.md"), []byte("edited"), 0o644)
		return ""
	}},
}

func TestClaudeLinkRefusedAndForced(t *testing.T) {
	for _, tc := range linkSetups {
		t.Run(tc.name, func(t *testing.T) {
			e := testEnv(t)
			os.Mkdir(filepath.Join(e.Home, ".claude"), 0o755)
			m := newTestManager(t, "1.0.0", testGuide)
			targets, _ := e.InstallTargets(m.FS, Selection{})
			link := targets[0].ClaudeLink
			keep := tc.setup(t, m, link)
			if st := m.Status(targets)[0]; st.ClaudeLink.State != tc.state {
				t.Fatalf("link state = %s; want %s", st.ClaudeLink.State, tc.state)
			}
			before := readTree(t, e.Home)
			_, err := m.Install(targets, false)
			var re *RefusedError
			if !errors.As(err, &re) || len(re.Refused) != 1 || re.Refused[0].Kind != KindClaudeLink || re.Refused[0].Dir != link {
				t.Fatalf("error = %v; want the link refused", err)
			}
			if after := readTree(t, e.Home); !reflect.DeepEqual(before, after) {
				t.Errorf("a refused install changed the home directory")
			}
			var keepBefore map[string]string
			if keep != "" {
				keepBefore = readTree(t, keep)
			}
			res, err := m.Install(targets, true)
			if err != nil {
				t.Fatal(err)
			}
			if len(res) != 2 || res[1].Action != ActionReplaced {
				t.Fatalf("results = %+v; want the link replaced", res)
			}
			requireLink(t, link, claudeLinkRel, targets[0].Dir)
			requireNoTemp(t, filepath.Dir(link))
			if keep != "" {
				if res[1].Backup != "" || !reflect.DeepEqual(readTree(t, keep), keepBefore) {
					t.Error("replacing a foreign symlink made a backup or changed its target")
				}
			} else if want := link + ".bak-20261214T093000Z"; res[1].Backup != want {
				t.Errorf("backup = %q; want %q", res[1].Backup, want)
			} else if b, _ := os.ReadFile(filepath.Join(want, "SKILL.md")); len(b) == 0 {
				t.Error("the backup lost the previous SKILL.md")
			}
		})
	}
}

func TestClaudeLinkReplacesUnmodifiedCopyWithoutForce(t *testing.T) {
	e := testEnv(t)
	os.Mkdir(filepath.Join(e.Home, ".claude"), 0o755)
	m := newTestManager(t, "1.0.0", testGuide)
	targets, _ := e.InstallTargets(m.FS, Selection{})
	mustInstall(t, newTestManager(t, "0.9.0", "old\n"), at(targets[0].ClaudeLink))
	if st := m.Status(targets)[0]; st.ClaudeLink.State != LinkManagedDir {
		t.Fatalf("link state = %s; want managed_directory", st.ClaudeLink.State)
	}
	res := mustInstall(t, m, targets...)
	if res[1].Action != ActionLinked || res[1].Backup != "" {
		t.Errorf("result = %+v; want linked, no backup", res[1])
	}
	requireLink(t, targets[0].ClaudeLink, claudeLinkRel, targets[0].Dir)
	requireNoTemp(t, filepath.Dir(targets[0].ClaudeLink))
}

func TestClaudeLinkAbsoluteWhenRelativeCannotWork(t *testing.T) {
	t.Run("CLAUDE_CONFIG_DIR", func(t *testing.T) {
		e := testEnv(t)
		e.ClaudeConfigDir = filepath.Join(t.TempDir(), "claude-work")
		os.Mkdir(e.ClaudeConfigDir, 0o755)
		m := newTestManager(t, "1.0.0", testGuide)
		targets, _ := e.InstallTargets(m.FS, Selection{})
		mustInstall(t, m, targets...)
		requireLink(t, targets[0].ClaudeLink, targets[0].Dir, targets[0].Dir)
		if st := m.Status(targets)[0]; st.ClaudeLink.State != LinkLinked {
			t.Errorf("link state = %s; want linked", st.ClaudeLink.State)
		}
	})
	t.Run("~/.claude is a symlink into dotfiles", func(t *testing.T) {
		e := testEnv(t)
		real := filepath.Join(t.TempDir(), "dotfiles", "claude")
		os.MkdirAll(real, 0o755)
		if err := os.Symlink(real, filepath.Join(e.Home, ".claude")); err != nil {
			t.Skip("symlinks unavailable:", err)
		}
		m := newTestManager(t, "1.0.0", testGuide)
		targets, _ := e.InstallTargets(m.FS, Selection{})
		mustInstall(t, m, targets...)
		// ../../.agents from the dotfiles directory would miss the skill.
		requireLink(t, targets[0].ClaudeLink, targets[0].Dir, targets[0].Dir)
	})
}

func TestClaudeLinkFallsBackToAWarning(t *testing.T) {
	for _, mode := range []string{"no symlinks on this system", "symlink fails"} {
		t.Run(mode, func(t *testing.T) {
			e := testEnv(t)
			os.Mkdir(filepath.Join(e.Home, ".claude"), 0o755)
			m := newTestManager(t, "1.0.0", testGuide)
			if mode == "symlink fails" {
				m.FS = &faultFS{FS: OSFS{}, op: "symlink", n: 1}
			} else {
				m.NoSymlinks = true
			}
			targets, _ := e.InstallTargets(m.FS, Selection{})
			keep := linkSetups[0].setup(t, newTestManager(t, "1.0.0", testGuide), targets[0].ClaudeLink)
			res, err := m.Install(targets, true)
			if err != nil {
				t.Fatal(err)
			}
			requireInstalled(t, m, targets[0].Dir)
			if len(res) != 2 || res[1].Action != ActionSkipped || !strings.Contains(res[1].Warning, targets[0].ClaudeLink) {
				t.Fatalf("results = %+v; want a skipped link with a warning naming its path", res)
			}
			// The files exist once: the foreign link is still in place, not
			// replaced by a copy.
			if got, _ := os.Readlink(targets[0].ClaudeLink); got != keep {
				t.Errorf("link path -> %q; want the untouched %q", got, keep)
			}
			requireNoTemp(t, filepath.Dir(targets[0].ClaudeLink))
		})
	}
}

func TestUninstallTouchesOnlyManagedContent(t *testing.T) {
	e := testEnv(t)
	os.Mkdir(filepath.Join(e.Home, ".claude"), 0o755)
	m := newTestManager(t, "1.0.0", testGuide)
	user, _ := e.InstallTargets(m.FS, Selection{})
	mustInstall(t, m, user...)
	os.WriteFile(filepath.Join(user[0].Dir, "SKILL.md"), []byte("edited"), 0o644)
	os.WriteFile(filepath.Join(user[0].Dir, "templates", "mine.html"), []byte("mine"), 0o644)
	// The project has an unmanaged skill and someone else's Claude link.
	project := e.Target(ScopeProject)
	foreignSetups[0].setup(t, m, project.Dir)
	keep := linkSetups[0].setup(t, m, project.ClaudeLink)
	projectBefore, keepBefore := readTree(t, e.WorkDir), readTree(t, keep)

	res, err := m.Uninstall([]Target{user[0], project, at(filepath.Join(e.Home, "absent"))})
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, r := range res {
		got = append(got, string(r.Kind)+" "+string(r.Action))
	}
	want := []string{"claude_link removed", "skill removed", "claude_link skipped", "skill skipped", "skill skipped"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("results = %q; want %q", got, want)
	}
	if _, err := os.Lstat(user[0].ClaudeLink); !errors.Is(err, fs.ErrNotExist) {
		t.Error("the Claude Code link is still there")
	}
	if got, want := readTree(t, user[0].Dir), map[string]string{"SKILL.md": "edited", "templates": "<dir>", "templates/mine.html": "mine"}; !reflect.DeepEqual(got, want) {
		t.Errorf("after uninstall the skill directory holds %q; want only the local changes %q", got, want)
	}
	if want := []string{"SKILL.md", "templates/mine.html"}; !reflect.DeepEqual(res[1].Kept, want) {
		t.Errorf("kept = %q; want %q", res[1].Kept, want)
	}
	if !reflect.DeepEqual(readTree(t, e.WorkDir), projectBefore) || !reflect.DeepEqual(readTree(t, keep), keepBefore) {
		t.Error("uninstall changed unmanaged content or a foreign link's target")
	}

	// A clean install disappears completely.
	os.RemoveAll(user[0].Dir) // the kept local changes
	mustInstall(t, m, user...)
	if _, err := m.Uninstall(user); err != nil {
		t.Fatal(err)
	}
	for _, p := range []string{user[0].Dir, user[0].ClaudeLink} {
		if _, err := os.Lstat(p); !errors.Is(err, fs.ErrNotExist) {
			t.Errorf("%s survived uninstall", p)
		}
	}
}

func TestUninstallNeverFollowsSymlinksInside(t *testing.T) {
	e := testEnv(t)
	m := newTestManager(t, "1.0.0", testGuide)
	dir := e.Target(ScopeUser).Dir
	foreignSetups[6].setup(t, m, dir) // templates -> outside dir with identical content
	outside, _ := os.Readlink(filepath.Join(dir, "templates"))
	res, err := m.Uninstall([]Target{at(dir)})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(outside, "doc-page.html")); err != nil {
		t.Errorf("uninstall removed a file through a symlink: %v", err)
	}
	if !reflect.DeepEqual(res[0].Kept, []string{"templates"}) {
		t.Errorf("kept = %q; want the link", res[0].Kept)
	}
}

func TestDotfilesMigration(t *testing.T) {
	// Both locations are symlinks into a dotfiles checkout, as before the
	// CLI shipped the skill.
	e := testEnv(t)
	dotfiles := filepath.Join(t.TempDir(), "dotfiles", "skills", "redrop")
	os.MkdirAll(dotfiles, 0o755)
	os.WriteFile(filepath.Join(dotfiles, "SKILL.md"), []byte("hand maintained"), 0o644)
	user := e.Target(ScopeUser)
	for _, p := range []string{user.Dir, user.ClaudeLink} {
		os.MkdirAll(filepath.Dir(p), 0o755)
		if err := os.Symlink(dotfiles, p); err != nil {
			t.Skip("symlinks unavailable:", err)
		}
	}
	m := newTestManager(t, "1.0.0", testGuide)
	st := m.Status(e.KnownTargets())[0]
	if st.State != StateSymlink || st.ClaudeLink.State != LinkForeignSymlink {
		t.Fatalf("status = %s / %s; want symlink / foreign_symlink", st.State, st.ClaudeLink.State)
	}
	targets, _ := e.InstallTargets(m.FS, Selection{})
	if _, err := m.Install(targets, false); err == nil {
		t.Fatal("install replaced the dotfiles symlinks without --force")
	}
	res, err := m.Install(targets, true)
	if err != nil {
		t.Fatal(err)
	}
	if len(res) != 2 || res[0].Action != ActionReplaced || res[1].Action != ActionReplaced {
		t.Errorf("results = %+v; want both replaced", res)
	}
	requireInstalled(t, m, user.Dir)
	requireLink(t, user.ClaudeLink, claudeLinkRel, user.Dir)
	if got := readTree(t, filepath.Dir(dotfiles)); !reflect.DeepEqual(got, map[string]string{"redrop": "<dir>", "redrop/SKILL.md": "hand maintained"}) {
		t.Errorf("the dotfiles checkout changed: %q", got)
	}
}

// faultFS fails the n-th call of one operation.
type faultFS struct {
	FS
	op    string
	n     int
	calls map[string]int
}

var errInjected = errors.New("injected failure")

func (f *faultFS) hit(op string) error {
	if f.calls == nil {
		f.calls = map[string]int{}
	}
	f.calls[op]++
	if op == f.op && f.calls[op] == f.n {
		return errInjected
	}
	return nil
}

func (f *faultFS) WriteNewFile(name string, data []byte, perm fs.FileMode) error {
	if err := f.hit("write"); err != nil {
		return err
	}
	return f.FS.WriteNewFile(name, data, perm)
}

func (f *faultFS) Rename(o, n string) error {
	if err := f.hit("rename"); err != nil {
		return err
	}
	return f.FS.Rename(o, n)
}

func (f *faultFS) Symlink(o, n string) error {
	if err := f.hit("symlink"); err != nil {
		return err
	}
	return f.FS.Symlink(o, n)
}

func TestWritesAreAtomic(t *testing.T) {
	t.Run("fresh install, every write failing in turn", func(t *testing.T) {
		m := newTestManager(t, "1.0.0", testGuide)
		files := len(m.Bundle.Files) + 1 // and the manifest
		for n := 1; n <= files; n++ {
			e := testEnv(t)
			os.Mkdir(filepath.Join(e.Home, ".claude"), 0o755)
			m.FS = &faultFS{FS: OSFS{}, op: "write", n: n}
			targets, _ := e.InstallTargets(m.FS, Selection{})
			if _, err := m.Install(targets, false); !errors.Is(err, errInjected) {
				t.Fatalf("write %d: error = %v; want the injected failure", n, err)
			}
			for _, p := range []string{targets[0].Dir, targets[0].ClaudeLink} {
				if _, err := os.Lstat(p); !errors.Is(err, fs.ErrNotExist) {
					t.Errorf("write %d: %s exists after a failed install", n, p)
				}
			}
			requireNoTemp(t, filepath.Dir(targets[0].Dir))
		}
	})
	t.Run("update whose final rename fails keeps the old skill", func(t *testing.T) {
		e := testEnv(t)
		dir := e.Target(ScopeUser).Dir
		old := newTestManager(t, "0.1.0", "old\n")
		mustInstall(t, old, at(dir))
		before := readTree(t, dir)
		cur := newTestManager(t, "0.2.0", "new\n")
		cur.FS = &faultFS{FS: OSFS{}, op: "rename", n: 2} // 1: move aside, 2: move new in
		if _, err := cur.Update([]Target{at(dir)}); !errors.Is(err, errInjected) {
			t.Fatalf("error = %v; want the injected failure", err)
		}
		if after := readTree(t, dir); !reflect.DeepEqual(before, after) {
			t.Error("a failed update did not restore the previous skill")
		}
		requireNoTemp(t, filepath.Dir(dir))
	})
	t.Run("forced replace whose final rename fails restores the directory", func(t *testing.T) {
		e := testEnv(t)
		dir := e.Target(ScopeUser).Dir
		m := newTestManager(t, "1.0.0", testGuide)
		foreignSetups[0].setup(t, m, dir)
		before := readTree(t, dir)
		m.FS = &faultFS{FS: OSFS{}, op: "rename", n: 2}
		res, err := m.Install([]Target{at(dir)}, true)
		if !errors.Is(err, errInjected) || res[0].Backup != "" {
			t.Fatalf("result = %+v, %v; want the injected failure and no backup", res, err)
		}
		if after := readTree(t, dir); !reflect.DeepEqual(before, after) {
			t.Error("the previous directory was not restored")
		}
		ents, _ := os.ReadDir(filepath.Dir(dir))
		if len(ents) != 1 {
			t.Errorf("parent holds %d entries; want the restored directory only", len(ents))
		}
	})
}

func TestStatusAndJSON(t *testing.T) {
	e := testEnv(t)
	os.Mkdir(filepath.Join(e.Home, ".claude"), 0o755)
	old := newTestManager(t, "0.1.0", "old\n")
	cur := newTestManager(t, "0.2.0", "new\n")
	user, _ := e.InstallTargets(old.FS, Selection{})
	mustInstall(t, old, user...)
	foreignSetups[3].setup(t, cur, e.Target(ScopeProject).Dir) // modified
	sts := cur.Status(e.KnownTargets())
	var got []string
	for _, s := range sts {
		got = append(got, string(s.State)+"/"+string(s.ClaudeLink.State))
	}
	if want := []string{"outdated/linked", "modified/no_claude_dir"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("states = %v; want %v", got, want)
	}
	if !reflect.DeepEqual(sts[1].Changes, []string{"SKILL.md (modified)"}) {
		t.Errorf("changes = %q", sts[1].Changes)
	}
	b, err := json.Marshal(sts[0])
	if err != nil {
		t.Fatal(err)
	}
	var obj map[string]any
	json.Unmarshal(b, &obj)
	keys := make([]string, 0, len(obj))
	for k := range obj {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	if want := []string{"claude_link", "dir", "installed_version", "managed", "scope", "state", "up_to_date"}; !reflect.DeepEqual(keys, want) {
		t.Errorf("status JSON keys = %q; want %q", keys, want)
	}
	link, _ := obj["claude_link"].(map[string]any)
	if obj["state"] != "outdated" || obj["installed_version"] != "0.1.0" || obj["managed"] != true || obj["up_to_date"] != false ||
		link["state"] != "linked" || link["target"] != claudeLinkRel || link["path"] != user[0].ClaudeLink {
		t.Errorf("status JSON = %s", b)
	}
}

func TestParseManifestRejects(t *testing.T) {
	m := newTestManager(t, "1.0.0", testGuide)
	good := m.Bundle.manifest()
	if _, err := parseManifest(good.encode()); err != nil {
		t.Fatalf("a fresh manifest is invalid: %v", err)
	}
	for name, mutate := range map[string]func(*Manifest){
		"schema":    func(m *Manifest) { m.Schema = 2 },
		"skill":     func(m *Manifest) { m.Skill = "other" },
		"no files":  func(m *Manifest) { m.Files = map[string]string{}; m.ContentSHA256 = contentHash(m.Files) },
		"traversal": func(m *Manifest) { m.Files["../x"] = strings.Repeat("a", 64); m.ContentSHA256 = contentHash(m.Files) },
		"absolute":  func(m *Manifest) { m.Files["/x"] = strings.Repeat("a", 64); m.ContentSHA256 = contentHash(m.Files) },
		"manifest path": func(m *Manifest) {
			m.Files[ManifestName] = strings.Repeat("a", 64)
			m.ContentSHA256 = contentHash(m.Files)
		},
		"bad hash":     func(m *Manifest) { m.Files["SKILL.md"] = "xyz"; m.ContentSHA256 = contentHash(m.Files) },
		"content hash": func(m *Manifest) { m.ContentSHA256 = strings.Repeat("0", 64) },
	} {
		man := m.Bundle.manifest()
		mutate(&man)
		if _, err := parseManifest(man.encode()); err == nil {
			t.Errorf("%s: parseManifest accepted an invalid manifest", name)
		}
	}
}
