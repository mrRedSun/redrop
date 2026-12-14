package agentskill

import (
	"errors"
	"fmt"
	"io/fs"
	"path/filepath"
	"runtime"
)

// LinkState is what the Claude Code link path holds.
type LinkState string

const (
	LinkLinked         LinkState = "linked"            // a symlink to the skill directory
	LinkAbsent         LinkState = "absent"            // nothing there
	LinkNoClaudeDir    LinkState = "no_claude_dir"     // Claude Code's directory does not exist
	LinkForeignSymlink LinkState = "foreign_symlink"   // a symlink to somewhere else
	LinkManagedDir     LinkState = "managed_directory" // an unmodified redrop copy; replaced without --force
	LinkForeign        LinkState = "foreign"           // a directory or file redrop did not put there
	LinkUnreadable     LinkState = "unreadable"
)

// Foreign reports whether replacing the path needs --force.
func (s LinkState) Foreign() bool {
	return s == LinkForeignSymlink || s == LinkForeign || s == LinkUnreadable
}

// LinkStatus describes the Claude Code link of a scope.
type LinkStatus struct {
	Path   string    `json:"path"`
	State  LinkState `json:"state"`
	Target string    `json:"target,omitempty"` // what the symlink there points to
	Detail string    `json:"detail,omitempty"`
}

// claudeLinkRel is the link target when .claude and .agents are siblings.
var claudeLinkRel = filepath.Join("..", "..", ".agents", "skills", Name)

func (m *Manager) inspectLink(t Target) *LinkStatus {
	ls := &LinkStatus{Path: t.ClaudeLink}
	root := filepath.Dir(filepath.Dir(t.ClaudeLink))
	if fi, err := m.FS.Stat(root); err != nil || !fi.IsDir() {
		ls.State = LinkNoClaudeDir
		return ls
	}
	fi, err := m.FS.Lstat(t.ClaudeLink)
	switch {
	case errors.Is(err, fs.ErrNotExist):
		ls.State = LinkAbsent
	case err != nil:
		ls.State, ls.Detail = LinkUnreadable, err.Error()
	case fi.Mode()&fs.ModeSymlink != 0:
		ls.Target, err = m.FS.Readlink(t.ClaudeLink)
		switch {
		case err != nil:
			ls.State, ls.Detail = LinkUnreadable, err.Error()
		case m.pointsTo(t.ClaudeLink, ls.Target, t.Dir):
			ls.State = LinkLinked
		default:
			ls.State, ls.Detail = LinkForeignSymlink, "a symlink to "+ls.Target
		}
	case fi.IsDir():
		st := m.inspect(Location{Dir: t.ClaudeLink})
		if st.State == StateCurrent || st.State == StateOutdated {
			ls.State, ls.Detail = LinkManagedDir, "a copy of the skill installed by redrop "+st.InstalledVersion
		} else {
			ls.State, ls.Detail = LinkForeign, "a directory: "+st.Detail
		}
	default:
		ls.State, ls.Detail = LinkForeign, "not a directory or symlink"
	}
	return ls
}

// physical resolves the symlinks in p, as far as p exists.
func (m *Manager) physical(p string) string {
	if r, err := m.FS.EvalSymlinks(p); err == nil {
		return r
	}
	parent := filepath.Dir(p)
	if parent == p {
		return p
	}
	return filepath.Join(m.physical(parent), filepath.Base(p))
}

// pointsTo reports whether a link at linkPath with target raw names the
// directory entry dir itself. A relative target resolves against the
// link's physical directory, as the operating system resolves it. Only
// parent directories are resolved on both sides: when dir is itself a
// symlink (into dotfiles, say), a link to that symlink's target is
// someone else's link, not redrop's.
func (m *Manager) pointsTo(linkPath, raw, dir string) bool {
	resolved := raw
	if !filepath.IsAbs(raw) {
		resolved = filepath.Join(m.physical(filepath.Dir(linkPath)), raw)
	}
	resolved = filepath.Clean(resolved)
	if resolved == filepath.Clean(dir) {
		return true
	}
	entry := func(p string) string { return filepath.Join(m.physical(filepath.Dir(p)), filepath.Base(p)) }
	return entry(resolved) == entry(dir)
}

// linkTarget is ../../.agents/skills/redrop when that resolves to dir
// from the link's physical directory (.claude and .agents are siblings and
// neither is a symlink elsewhere), else dir itself.
func (m *Manager) linkTarget(linkPath, dir string) string {
	if m.pointsTo(linkPath, claudeLinkRel, dir) {
		return claudeLinkRel
	}
	return dir
}

// manualLink is the command that creates the link by hand.
func manualLink(linkPath, target, dir string) string {
	if runtime.GOOS == "windows" {
		return fmt.Sprintf(`mklink /J "%s" "%s"`, linkPath, dir)
	}
	return fmt.Sprintf("ln -s %s %s", target, linkPath)
}

// link points t.ClaudeLink at t.Dir. The new link is made under a
// temporary name and renamed into place, so a foreign symlink is replaced
// atomically (its target is never touched) and a failure to create links
// at all changes nothing: it becomes a warning naming the command to run
// by hand. A directory there goes aside first: an unmodified redrop copy
// is discarded, anything else (with --force) kept as PATH.bak-<time>.
func (m *Manager) link(t Target, ls *LinkStatus) (Result, error) {
	r := Result{Kind: KindClaudeLink, Location: Location{Scope: t.Scope, Dir: t.ClaudeLink}, PreviousState: string(ls.State), LinkTarget: ls.Target}
	if ls.State == LinkLinked {
		r.Action = ActionUnchanged
		return r, nil
	}
	target := m.linkTarget(t.ClaudeLink, t.Dir)
	manual := manualLink(t.ClaudeLink, target, t.Dir)
	if m.NoSymlinks {
		r.Action, r.Warning = ActionSkipped, "symlinks are not created on this system; link Claude Code to the skill by hand: "+manual
		return r, nil
	}
	parent := filepath.Dir(t.ClaudeLink)
	if err := m.FS.MkdirAll(parent, dirMode); err != nil {
		return r, fmt.Errorf("create %s: %w", parent, err)
	}
	tmp := filepath.Join(parent, ".redrop-skill-link-"+randomSuffix())
	if err := m.FS.Symlink(target, tmp); err != nil {
		r.Action, r.Warning = ActionSkipped, fmt.Sprintf("could not create a symlink (%v); link Claude Code to the skill by hand: %s", err, manual)
		return r, nil
	}
	placed := false
	defer func() {
		if !placed {
			m.FS.Remove(tmp)
		}
	}()
	place := func() error {
		if err := m.FS.Rename(tmp, t.ClaudeLink); err != nil {
			return fmt.Errorf("move the link into %s: %w", t.ClaudeLink, err)
		}
		placed = true
		return nil
	}
	r.Action, r.LinkTarget = ActionLinked, target

	switch ls.State {
	case LinkAbsent:
		return r, place()
	case LinkForeignSymlink:
		r.Action, r.Reason = ActionReplaced, "replaced the symlink to "+ls.Target+" (its target was not touched)"
		return r, place()
	}
	// A directory (or file) at the link path goes aside first.
	var aside string
	if ls.State == LinkManagedDir {
		aside = filepath.Join(parent, ".redrop-skill-old-"+randomSuffix())
		r.Reason = "replaced an unmodified copy of the skill"
	} else {
		b, err := m.backupName(t.ClaudeLink)
		if err != nil {
			return r, err
		}
		aside, r.Action, r.Backup = b, ActionReplaced, b
	}
	if err := m.FS.Rename(t.ClaudeLink, aside); err != nil {
		r.Backup = ""
		return r, fmt.Errorf("move %s aside: %w", t.ClaudeLink, err)
	}
	if err := place(); err != nil {
		r.Backup = ""
		if backErr := m.FS.Rename(aside, t.ClaudeLink); backErr != nil {
			return r, fmt.Errorf("%w; restoring the previous directory also failed (%v), it is at %s", err, backErr, aside)
		}
		return r, err
	}
	if ls.State == LinkManagedDir {
		m.FS.RemoveAll(aside)
	}
	return r, nil
}

// unlink removes the Claude Code link if it is redrop's; anything else
// stays untouched.
func (m *Manager) unlink(t Target) (Result, error) {
	ls := m.inspectLink(t)
	r := Result{Kind: KindClaudeLink, Location: Location{Scope: t.Scope, Dir: t.ClaudeLink}, PreviousState: string(ls.State), LinkTarget: ls.Target}
	switch ls.State {
	case LinkLinked:
		r.Action = ActionRemoved
		// Remove deletes the link itself, never what it points to.
		if err := m.FS.Remove(t.ClaudeLink); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return r, err
		}
	case LinkAbsent, LinkNoClaudeDir:
		r.Action, r.Reason = ActionSkipped, "no link"
	default:
		r.Action, r.Reason = ActionSkipped, "not redrop's link, left untouched: "+ls.Detail
	}
	return r, nil
}
