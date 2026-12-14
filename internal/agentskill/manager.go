package agentskill

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

// State is what a location holds, compared with this CLI's skill.
type State string

const (
	StateAbsent     State = "absent"     // nothing there
	StateCurrent    State = "current"    // managed, unmodified, matches this CLI
	StateOutdated   State = "outdated"   // managed, unmodified, from another CLI version
	StateModified   State = "modified"   // managed, but files changed, added or removed
	StateUnmanaged  State = "unmanaged"  // no valid manifest, or not a directory
	StateSymlink    State = "symlink"    // the skill directory is a symlink
	StateUnreadable State = "unreadable" // could not be inspected
)

// Managed reports whether redrop installed what is there.
func (s State) Managed() bool {
	return s == StateCurrent || s == StateOutdated || s == StateModified
}

// foreign reports whether replacing the location needs --force.
func (s State) foreign() bool {
	return s == StateModified || s == StateUnmanaged || s == StateSymlink || s == StateUnreadable
}

// Status describes one location.
type Status struct {
	Location
	State            State    `json:"state"`
	Managed          bool     `json:"managed"`
	InstalledVersion string   `json:"installed_version,omitempty"`
	UpToDate         bool     `json:"up_to_date"`
	Changes          []string `json:"changes,omitempty"`
	LinkTarget       string   `json:"link_target,omitempty"`
	Detail           string   `json:"detail,omitempty"`
	// ClaudeLink is the scope's Claude Code link; nil for a --dir install.
	ClaudeLink *LinkStatus `json:"claude_link,omitempty"`

	entries map[string]entry // what the inspection found, for uninstall
}

// Action is what a command did at one location.
type Action string

const (
	ActionInstalled Action = "installed"
	ActionUpdated   Action = "updated"
	ActionUnchanged Action = "unchanged"
	ActionReplaced  Action = "replaced" // --force over foreign content
	ActionRefused   Action = "refused"
	ActionRemoved   Action = "removed"
	ActionSkipped   Action = "skipped"
	ActionLinked    Action = "linked" // the Claude Code link was created
)

// Kind tells a skill directory's result from its Claude Code link's.
type Kind string

const (
	KindSkill      Kind = "skill"
	KindClaudeLink Kind = "claude_link"
)

// Result reports one skill directory or Claude Code link. For a link,
// Dir is the link's path and PreviousState a LinkState.
type Result struct {
	Kind Kind `json:"kind"`
	Location
	Action          Action   `json:"action"`
	PreviousState   string   `json:"previous_state"`
	PreviousVersion string   `json:"previous_version,omitempty"`
	Version         string   `json:"version,omitempty"`
	Backup          string   `json:"backup,omitempty"`
	LinkTarget      string   `json:"link_target,omitempty"`
	Kept            []string `json:"kept,omitempty"`
	Reason          string   `json:"reason,omitempty"`
	Warning         string   `json:"warning,omitempty"`
}

// Manager installs one Bundle through an FS.
type Manager struct {
	FS     FS
	Bundle Bundle
	Now    func() time.Time
	// NoSymlinks skips creating the Claude Code link (Windows) and warns
	// with the command to create it by hand instead.
	NoSymlinks bool
}

// Limits on what inspection reads, so a huge or deep directory in a
// skill location can't stall the CLI.
const (
	maxEntries  = 2000
	maxDepth    = 16
	maxFileSize = 16 << 20
)

const (
	dirMode  fs.FileMode = 0o755
	fileMode fs.FileMode = 0o644
)

type entry struct {
	kind string // "file", "symlink", "other"
	hash string // for files that could be read
	err  error
}

// Status inspects each target and its Claude Code link.
func (m *Manager) Status(targets []Target) []Status {
	out := make([]Status, len(targets))
	for i, t := range targets {
		out[i] = m.inspect(t.Location)
		if t.ClaudeLink != "" {
			out[i].ClaudeLink = m.inspectLink(t)
		}
	}
	return out
}

func (m *Manager) inspect(loc Location) Status {
	st := Status{Location: loc}
	fi, err := m.FS.Lstat(loc.Dir)
	switch {
	case errors.Is(err, fs.ErrNotExist):
		st.State = StateAbsent
		return st
	case err != nil:
		st.State, st.Detail = StateUnreadable, err.Error()
		return st
	case fi.Mode()&fs.ModeSymlink != 0:
		st.State = StateSymlink
		st.LinkTarget, _ = m.FS.Readlink(loc.Dir)
		st.Detail = "a symlink"
		return st
	case !fi.IsDir():
		st.State, st.Detail = StateUnmanaged, "not a directory"
		return st
	}
	man, detail := m.readManifest(loc.Dir)
	if detail != "" {
		st.State, st.Detail = StateUnmanaged, detail
		return st
	}
	st.Managed = true
	st.InstalledVersion = man.CLIVersion
	st.entries, err = m.walk(loc.Dir)
	if err != nil {
		st.State, st.Detail = StateModified, err.Error()
		st.Changes = []string{err.Error()}
		return st
	}
	st.Changes = diff(man, st.entries)
	switch {
	case len(st.Changes) > 0:
		st.State, st.Detail = StateModified, "files changed locally"
	case man.ContentSHA256 == m.Bundle.ContentSHA256:
		st.State, st.UpToDate = StateCurrent, true
	default:
		st.State = StateOutdated
	}
	return st
}

// readManifest returns the manifest, or why the directory is not managed.
func (m *Manager) readManifest(dir string) (Manifest, string) {
	b, err := m.FS.ReadFileNoFollow(filepath.Join(dir, ManifestName), maxManifestSize)
	if errors.Is(err, fs.ErrNotExist) {
		return Manifest{}, "not installed by redrop (no " + ManifestName + ")"
	}
	if err != nil {
		return Manifest{}, "unreadable " + ManifestName + ": " + err.Error()
	}
	man, err := parseManifest(b)
	if err != nil {
		return Manifest{}, "invalid " + ManifestName + ": " + err.Error()
	}
	return man, ""
}

// walk lists everything below dir by slash path, without following any
// symlink, and hashes the regular files.
func (m *Manager) walk(dir string) (map[string]entry, error) {
	out := map[string]entry{}
	var visit func(rel string, depth int) error
	visit = func(rel string, depth int) error {
		if depth > maxDepth {
			return fmt.Errorf("%s: nested too deeply", rel)
		}
		ents, err := m.FS.ReadDir(filepath.Join(dir, filepath.FromSlash(rel)))
		if err != nil {
			return err
		}
		for _, e := range ents {
			p := path.Join(rel, e.Name())
			if len(out) >= maxEntries {
				return fmt.Errorf("more than %d entries", maxEntries)
			}
			switch t := e.Type(); {
			case t&fs.ModeSymlink != 0:
				out[p] = entry{kind: "symlink"}
			case t.IsDir():
				if err := visit(p, depth+1); err != nil {
					return err
				}
			case t.IsRegular():
				b, err := m.FS.ReadFileNoFollow(filepath.Join(dir, filepath.FromSlash(p)), maxFileSize)
				if err != nil {
					out[p] = entry{kind: "file", err: err}
					continue
				}
				out[p] = entry{kind: "file", hash: sha256Hex(b)}
			default:
				out[p] = entry{kind: "other"}
			}
		}
		return nil
	}
	return out, visit("", 0)
}

// diff lists how the directory differs from its manifest.
func diff(man Manifest, ents map[string]entry) []string {
	var out []string
	for p, e := range ents {
		if p == ManifestName {
			continue
		}
		want, listed := man.Files[p]
		switch {
		case e.kind == "symlink":
			out = append(out, p+" (symlink)")
		case e.kind != "file":
			out = append(out, p+" (not a regular file)")
		case !listed:
			out = append(out, p+" (added)")
		case e.err != nil:
			out = append(out, p+" (unreadable)")
		case e.hash != want:
			out = append(out, p+" (modified)")
		}
	}
	for p := range man.Files {
		if _, ok := ents[p]; !ok {
			out = append(out, p+" (missing)")
		}
	}
	sort.Strings(out)
	return out
}

// Install writes the skill to every target and links Claude Code to it
// where the target asks for a link. It checks everything first: if a
// skill directory or link path holds foreign content (unmanaged, a
// symlink elsewhere, or changed locally) and force is off, it writes
// nothing and returns a RefusedError.
func (m *Manager) Install(targets []Target, force bool) ([]Result, error) {
	statuses := m.Status(targets)
	var refused []Result
	for _, st := range statuses {
		if st.State.foreign() && !force {
			refused = append(refused, refusal(st))
		}
		if ls := st.ClaudeLink; ls != nil && ls.State.Foreign() && !force {
			refused = append(refused, Result{Kind: KindClaudeLink, Location: Location{Scope: st.Scope, Dir: ls.Path},
				Action: ActionRefused, PreviousState: string(ls.State), LinkTarget: ls.Target, Reason: ls.Detail})
		}
	}
	if len(refused) > 0 {
		return refused, &RefusedError{Refused: refused}
	}
	var results []Result
	for i, st := range statuses {
		r := m.result(st, ActionUnchanged)
		if st.State != StateCurrent {
			var err error
			if r, err = m.write(st); err != nil {
				return append(results, r), err
			}
		}
		results = append(results, r)
		if st.ClaudeLink != nil && st.ClaudeLink.State != LinkNoClaudeDir {
			r, err := m.link(targets[i], st.ClaudeLink)
			results = append(results, r)
			if err != nil {
				return results, err
			}
		}
	}
	return results, nil
}

// Update refreshes every managed skill directory among targets; links
// need no update. Locations without a managed install are left alone and
// not reported. A locally changed install is refused; the others are
// still updated, and the RefusedError comes last.
func (m *Manager) Update(targets []Target) ([]Result, error) {
	var results, refused []Result
	for _, t := range targets {
		st := m.inspect(t.Location)
		switch st.State {
		case StateCurrent:
			results = append(results, m.result(st, ActionUnchanged))
		case StateOutdated:
			r, err := m.write(st)
			results = append(results, r)
			if err != nil {
				return results, err
			}
		case StateModified:
			r := refusal(st)
			results = append(results, r)
			refused = append(refused, r)
		}
	}
	if len(refused) > 0 {
		return results, &RefusedError{Refused: refused, Update: true}
	}
	return results, nil
}

func refusal(st Status) Result {
	r := Result{Kind: KindSkill, Location: st.Location, Action: ActionRefused, PreviousState: string(st.State), PreviousVersion: st.InstalledVersion, LinkTarget: st.LinkTarget, Reason: st.Detail}
	if st.State == StateModified && len(st.Changes) > 0 {
		r.Reason = "changed locally: " + strings.Join(st.Changes, ", ")
	}
	return r
}

func (m *Manager) result(st Status, a Action) Result {
	return Result{Kind: KindSkill, Location: st.Location, Action: a, PreviousState: string(st.State), PreviousVersion: st.InstalledVersion, Version: m.Bundle.CLIVersion}
}

// write puts the bundle at st.Dir: it builds the whole skill in a
// temporary directory beside the target, then renames it into place, so
// the target never holds a partial skill. What was there before goes
// aside first and comes back if the final rename fails.
func (m *Manager) write(st Status) (Result, error) {
	r := m.result(st, ActionInstalled)
	parent := filepath.Dir(st.Dir)
	if err := m.FS.MkdirAll(parent, dirMode); err != nil {
		return r, fmt.Errorf("create %s: %w", parent, err)
	}
	tmp, err := m.stage(parent)
	if err != nil {
		return r, err
	}
	defer func() {
		if tmp != "" {
			m.FS.RemoveAll(tmp)
		}
	}()
	place := func() error {
		if err := m.FS.Rename(tmp, st.Dir); err != nil {
			return fmt.Errorf("move the new skill into %s: %w", st.Dir, err)
		}
		tmp = ""
		return nil
	}

	switch st.State {
	case StateAbsent:
		return r, place()

	case StateCurrent, StateOutdated:
		r.Action = ActionUpdated
		aside := filepath.Join(parent, ".redrop-skill-old-"+randomSuffix())
		if err := m.FS.Rename(st.Dir, aside); err != nil {
			return r, fmt.Errorf("move %s aside: %w", st.Dir, err)
		}
		// Files may have changed since the first look; check the copy that
		// is now out of the way before discarding it.
		if again := m.inspect(Location{Dir: aside}); again.State != StateCurrent && again.State != StateOutdated {
			if err := m.FS.Rename(aside, st.Dir); err != nil {
				return r, fmt.Errorf("%s changed during the update and could not be put back from %s: %w", st.Dir, aside, err)
			}
			again.Location = st.Location
			r = refusal(again)
			return r, &RefusedError{Refused: []Result{r}, Update: true}
		}
		if err := place(); err != nil {
			if backErr := m.FS.Rename(aside, st.Dir); backErr != nil {
				return r, fmt.Errorf("%w; restoring the previous skill also failed (%v), it is at %s", err, backErr, aside)
			}
			return r, err
		}
		if err := m.FS.RemoveAll(aside); err != nil {
			r.Reason = fmt.Sprintf("could not remove the previous copy at %s: %v", aside, err)
		}
		return r, nil

	case StateSymlink:
		r.Action = ActionReplaced
		r.LinkTarget = st.LinkTarget
		// Remove only the link; its target is never touched.
		if err := m.FS.Remove(st.Dir); err != nil {
			return r, fmt.Errorf("remove the symlink %s: %w", st.Dir, err)
		}
		if err := place(); err != nil {
			if st.LinkTarget != "" {
				if backErr := m.FS.Symlink(st.LinkTarget, st.Dir); backErr != nil {
					return r, fmt.Errorf("%w; restoring the symlink to %s also failed: %v", err, st.LinkTarget, backErr)
				}
			}
			return r, err
		}
		return r, nil

	default: // modified, unmanaged or unreadable, with --force
		r.Action = ActionReplaced
		backup, err := m.backupName(st.Dir)
		if err != nil {
			return r, err
		}
		if err := m.FS.Rename(st.Dir, backup); err != nil {
			return r, fmt.Errorf("move %s aside to %s: %w", st.Dir, backup, err)
		}
		r.Backup = backup
		if err := place(); err != nil {
			if backErr := m.FS.Rename(backup, st.Dir); backErr != nil {
				return r, fmt.Errorf("%w; restoring the previous directory also failed (%v), it is at %s", err, backErr, backup)
			}
			r.Backup = ""
			return r, err
		}
		return r, nil
	}
}

// stage writes the bundle and its manifest (last) into a fresh temporary
// directory in parent and returns it. On failure nothing is left behind.
func (m *Manager) stage(parent string) (dir string, err error) {
	tmp, err := m.FS.MkdirTemp(parent, ".redrop-skill-new-*")
	if err != nil {
		return "", fmt.Errorf("create a temporary directory in %s: %w", parent, err)
	}
	defer func() {
		if err != nil {
			m.FS.RemoveAll(tmp)
		}
	}()
	if err := m.FS.Chmod(tmp, dirMode); err != nil {
		return "", err
	}
	made := map[string]bool{}
	for _, f := range m.Bundle.Files {
		var dirs []string
		for d := path.Dir(f.Path); d != "."; d = path.Dir(d) {
			dirs = append([]string{d}, dirs...)
		}
		for _, d := range dirs {
			if made[d] {
				continue
			}
			p := filepath.Join(tmp, filepath.FromSlash(d))
			if err := m.FS.Mkdir(p, dirMode); err != nil {
				return "", fmt.Errorf("create %s: %w", p, err)
			}
			if err := m.FS.Chmod(p, dirMode); err != nil {
				return "", err
			}
			made[d] = true
		}
		p := filepath.Join(tmp, filepath.FromSlash(f.Path))
		if err := m.FS.WriteNewFile(p, f.Data, fileMode); err != nil {
			return "", fmt.Errorf("write %s: %w", p, err)
		}
	}
	p := filepath.Join(tmp, ManifestName)
	if err := m.FS.WriteNewFile(p, m.Bundle.manifest().encode(), fileMode); err != nil {
		return "", fmt.Errorf("write %s: %w", p, err)
	}
	return tmp, nil
}

// backupName is DIR.bak-<UTC time>, with a counter if that exists.
func (m *Manager) backupName(dir string) (string, error) {
	now := time.Now
	if m.Now != nil {
		now = m.Now
	}
	base := dir + ".bak-" + now().UTC().Format("20060102T150405Z")
	for i := 1; i <= 100; i++ {
		name := base
		if i > 1 {
			name = fmt.Sprintf("%s-%d", base, i)
		}
		if _, err := m.FS.Lstat(name); errors.Is(err, fs.ErrNotExist) {
			return name, nil
		}
	}
	return "", fmt.Errorf("no free backup name for %s", dir)
}

func randomSuffix() string {
	b := make([]byte, 8)
	rand.Read(b) // crypto/rand.Read never fails
	return hex.EncodeToString(b)
}

// Uninstall removes managed installs among targets, and their Claude Code
// links. Only files whose content still matches the manifest are removed,
// then the manifest and any directories left empty; changed and added
// files stay and are reported in Kept. Anything not managed, including a
// symlink that is not redrop's link, is skipped untouched.
func (m *Manager) Uninstall(targets []Target) ([]Result, error) {
	var results []Result
	for _, t := range targets {
		if t.ClaudeLink != "" {
			r, err := m.unlink(t)
			results = append(results, r)
			if err != nil {
				return results, err
			}
		}
		st := m.inspect(t.Location)
		r := Result{Kind: KindSkill, Location: st.Location, PreviousState: string(st.State), PreviousVersion: st.InstalledVersion, LinkTarget: st.LinkTarget}
		switch {
		case st.State == StateAbsent:
			r.Action, r.Reason = ActionSkipped, "not installed"
		case !st.State.Managed():
			r.Action, r.Reason = ActionSkipped, "not managed by redrop, left untouched: "+st.Detail
		default:
			r.Action = ActionRemoved
			kept, err := m.remove(st)
			r.Kept = kept
			if err != nil {
				results = append(results, r)
				return results, err
			}
		}
		results = append(results, r)
	}
	return results, nil
}

func (m *Manager) remove(st Status) ([]string, error) {
	man, detail := m.readManifest(st.Dir)
	if detail != "" {
		return nil, fmt.Errorf("%s: %s", st.Dir, detail)
	}
	var kept []string
	dirs := map[string]bool{}
	for p, e := range st.entries {
		if p == ManifestName {
			continue
		}
		for d := path.Dir(p); d != "."; d = path.Dir(d) {
			dirs[d] = true
		}
		// Only files reached through real directories by walk, never
		// through a link, and only when unchanged.
		if want, ok := man.Files[p]; ok && e.kind == "file" && e.err == nil && e.hash == want {
			if err := m.FS.Remove(filepath.Join(st.Dir, filepath.FromSlash(p))); err != nil && !errors.Is(err, fs.ErrNotExist) {
				return kept, err
			}
			continue
		}
		kept = append(kept, p)
	}
	if err := m.FS.Remove(filepath.Join(st.Dir, ManifestName)); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return kept, err
	}
	// Deepest first; a directory that still holds kept files stays.
	ordered := make([]string, 0, len(dirs))
	for d := range dirs {
		ordered = append(ordered, d)
	}
	sort.Slice(ordered, func(i, j int) bool { return strings.Count(ordered[i], "/") > strings.Count(ordered[j], "/") })
	for _, d := range ordered {
		m.FS.Remove(filepath.Join(st.Dir, filepath.FromSlash(d)))
	}
	m.FS.Remove(st.Dir)
	sort.Strings(kept)
	return kept, nil
}

// Stale returns the managed installs among targets whose content differs
// from this CLI's skill. It reads only each manifest (no file hashing),
// so it is cheap enough for every whoami.
func (m *Manager) Stale(targets []Target) []Status {
	var out []Status
	for _, t := range targets {
		l := t.Location
		fi, err := m.FS.Lstat(l.Dir)
		if err != nil || !fi.IsDir() {
			continue
		}
		man, detail := m.readManifest(l.Dir)
		if detail != "" || man.ContentSHA256 == m.Bundle.ContentSHA256 {
			continue
		}
		out = append(out, Status{Location: l, State: StateOutdated, Managed: true, InstalledVersion: man.CLIVersion})
	}
	return out
}
