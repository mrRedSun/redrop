package agentskill

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// Scope selects the user's home or the current project.
type Scope string

const (
	ScopeUser    Scope = "user"
	ScopeProject Scope = "project"
)

// Location is one skill directory. Scope is empty for an explicit --dir.
type Location struct {
	Scope Scope  `json:"scope,omitempty"`
	Dir   string `json:"dir"`
}

// Target is a skill directory and, for a scope, the Claude Code link that
// points at it. The skill's files exist once, in Dir (the cross-agent
// .agents/skills/redrop); Claude Code, which reads only .claude/skills,
// gets a symlink.
type Target struct {
	Location
	ClaudeLink string // path of the Claude Code link; "" for none
}

// Env is where the known locations are: the home directory, Claude Code's
// configuration directory override, and the project (working) directory.
type Env struct {
	Home            string
	ClaudeConfigDir string // CLAUDE_CONFIG_DIR; empty when unset
	WorkDir         string
}

// EnvFromOS reads the environment. CLAUDE_CONFIG_DIR moves Claude Code's
// configuration directory, and its user skills with it, so it must be an
// absolute path when set.
func EnvFromOS() (Env, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return Env{}, &ConfigError{fmt.Sprintf("cannot find the home directory: %v", err)}
	}
	wd, err := os.Getwd()
	if err != nil {
		return Env{}, &ConfigError{fmt.Sprintf("cannot find the current directory: %v", err)}
	}
	e := Env{Home: home, ClaudeConfigDir: os.Getenv("CLAUDE_CONFIG_DIR"), WorkDir: wd}
	return e, e.validate()
}

func (e Env) validate() error {
	if !filepath.IsAbs(e.Home) {
		return &ConfigError{fmt.Sprintf("the home directory %q is not an absolute path", e.Home)}
	}
	if e.ClaudeConfigDir != "" && !filepath.IsAbs(e.ClaudeConfigDir) {
		return &ConfigError{fmt.Sprintf("CLAUDE_CONFIG_DIR=%q must be an absolute path", e.ClaudeConfigDir)}
	}
	return nil
}

func (e Env) base(s Scope) string {
	if s == ScopeUser {
		return e.Home
	}
	return e.WorkDir
}

// ClaudeRoot is Claude Code's directory for a scope: $CLAUDE_CONFIG_DIR or
// ~/.claude for the user, ./.claude for the project.
func (e Env) ClaudeRoot(s Scope) string {
	if s == ScopeUser && e.ClaudeConfigDir != "" {
		return filepath.Clean(e.ClaudeConfigDir)
	}
	return filepath.Join(e.base(s), ".claude")
}

// Target returns the skill directory of a scope and its Claude Code link.
func (e Env) Target(s Scope) Target {
	return Target{
		Location:   Location{Scope: s, Dir: filepath.Join(e.base(s), ".agents", "skills", Name)},
		ClaudeLink: filepath.Join(e.ClaudeRoot(s), "skills", Name),
	}
}

// KnownTargets are the places update, status and the whoami hint look:
// the user scope, then the current project (once, if they are the same).
func (e Env) KnownTargets() []Target {
	return dedupe([]Target{e.Target(ScopeUser), e.Target(ScopeProject)})
}

// Selection is what the --scope, --dir and --no-claude-link flags asked for.
type Selection struct {
	Scope        string // user, project
	Dir          string // explicit directory; excludes Scope and the link
	NoClaudeLink bool
}

func (sel Selection) scope() (Scope, error) {
	switch Scope(sel.Scope) {
	case "", ScopeUser:
		return ScopeUser, nil
	case ScopeProject:
		return ScopeProject, nil
	}
	return "", &UsageError{fmt.Sprintf("--scope must be user or project, not %q", sel.Scope)}
}

func explicitDir(dir string) ([]Target, error) {
	if strings.TrimSpace(dir) == "" {
		return nil, &UsageError{"--dir must not be empty"}
	}
	abs, err := filepath.Abs(dir)
	if err != nil {
		return nil, &UsageError{fmt.Sprintf("--dir %q: %v", dir, err)}
	}
	return []Target{{Location: Location{Dir: abs}}}, nil
}

// InstallTargets resolves a selection for install. The Claude Code link
// is wanted only when Claude Code's directory for the scope exists and
// --no-claude-link is off; --dir installs into exactly that directory,
// with no link.
func (e Env) InstallTargets(fsys FS, sel Selection) ([]Target, error) {
	if sel.Dir != "" {
		return explicitDir(sel.Dir)
	}
	s, err := sel.scope()
	if err != nil {
		return nil, err
	}
	t := e.Target(s)
	if fi, err := fsys.Stat(e.ClaudeRoot(s)); sel.NoClaudeLink || err != nil || !fi.IsDir() {
		t.ClaudeLink = ""
	}
	return []Target{t}, nil
}

// Targets resolves a selection for uninstall: the scope's directory and
// its link path, whether or not they exist.
func (e Env) Targets(sel Selection) ([]Target, error) {
	if sel.Dir != "" {
		return explicitDir(sel.Dir)
	}
	s, err := sel.scope()
	if err != nil {
		return nil, err
	}
	return []Target{e.Target(s)}, nil
}

// dedupe drops a target whose directory an earlier one already names
// (the project is the home directory, for example).
func dedupe(ts []Target) []Target {
	seen := map[string]bool{}
	out := ts[:0:0]
	for _, t := range ts {
		if !seen[t.Dir] {
			seen[t.Dir] = true
			out = append(out, t)
		}
	}
	return out
}

// UsageError is a bad flag or argument (exit code 2).
type UsageError struct{ msg string }

func (e *UsageError) Error() string { return e.msg }

// ConfigError is an unusable environment, such as a relative
// CLAUDE_CONFIG_DIR (exit code 8).
type ConfigError struct{ msg string }

func (e *ConfigError) Error() string { return e.msg }

// RefusedError means a target holds content redrop does not manage or
// that was changed locally. Install writes nothing when it returns this.
type RefusedError struct {
	Refused []Result
	Update  bool // from update, which carries on with the other locations
}

func (e *RefusedError) Error() string {
	var parts []string
	for _, r := range e.Refused {
		parts = append(parts, r.Dir+" ("+r.Reason+")")
	}
	hint := "rerun with --force to move it aside (a symlink is removed, never its target)"
	if e.Update && len(e.Refused) > 0 {
		hint = "keep your changes, or replace them with: redrop skill install --dir " + e.Refused[0].Dir + " --force"
	}
	return fmt.Sprintf("refusing to replace %s; %s", strings.Join(parts, "; "), hint)
}
