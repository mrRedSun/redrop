package main

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/mrRedSun/redrop/internal/agentskill"
)

// skillHome gives the test a fresh home, project directory and
// non-interactive stdin, so the skill commands never see the real ones.
func skillHome(t *testing.T) (home, project string) {
	t.Helper()
	root := t.TempDir()
	home, project = filepath.Join(root, "home"), filepath.Join(root, "project")
	for _, d := range []string{home, project} {
		if err := os.Mkdir(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	t.Setenv("CLAUDE_CONFIG_DIR", "")
	t.Chdir(project)
	devNull, err := os.Open(os.DevNull)
	if err != nil {
		t.Fatal(err)
	}
	oldIn := os.Stdin
	os.Stdin = devNull
	t.Cleanup(func() { os.Stdin = oldIn; devNull.Close() })
	return home, project
}

func runSkill(t *testing.T, args ...string) (string, string, error) {
	t.Helper()
	var err error
	out, errOut := captureCLIOutput(t, func() {
		cmd := newRootCmd()
		cmd.SetArgs(append([]string{"skill"}, args...))
		err = cmd.Execute()
	})
	return out, errOut, err
}

type skillResultsJSON struct {
	CLIVersion    string              `json:"cli_version"`
	ContentSHA256 string              `json:"content_sha256"`
	Results       []agentskill.Result `json:"results"`
}

func TestSkillInstallStatusUninstallCommands(t *testing.T) {
	home, _ := skillHome(t)
	if err := os.Mkdir(filepath.Join(home, ".claude"), 0o755); err != nil {
		t.Fatal(err)
	}
	out, errOut, err := runSkill(t, "install", "--json")
	if err != nil {
		t.Fatalf("install: %v (stderr %q)", err, errOut)
	}
	var res skillResultsJSON
	if err := json.Unmarshal([]byte(out), &res); err != nil {
		t.Fatalf("install --json output is not JSON: %v\n%s", err, out)
	}
	skillDir := filepath.Join(home, ".agents", "skills", "redrop")
	link := filepath.Join(home, ".claude", "skills", "redrop")
	if res.CLIVersion != version || len(res.ContentSHA256) != 64 || len(res.Results) != 2 ||
		res.Results[0].Dir != skillDir || res.Results[0].Action != agentskill.ActionInstalled ||
		res.Results[1].Dir != link || res.Results[1].Action != agentskill.ActionLinked {
		t.Errorf("install results = %+v", res)
	}
	ref, err := os.ReadFile(filepath.Join(link, "references", "cli-guide.md"))
	if err != nil || !strings.Contains(string(ref), guide) {
		t.Errorf("the installed guide reference is not this binary's guide: %v", err)
	}

	out, _, err = runSkill(t, "status")
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"SCOPE", "current", "linked", skillDir, link + " -> ../../.agents/skills/redrop", "no_claude_dir"} {
		if !strings.Contains(out, want) {
			t.Errorf("status output lacks %q:\n%s", want, out)
		}
	}
	out, _, err = runSkill(t, "status", "--json")
	var st struct {
		Locations []agentskill.Status `json:"locations"`
	}
	if err != nil || json.Unmarshal([]byte(out), &st) != nil || len(st.Locations) != 2 ||
		st.Locations[0].State != agentskill.StateCurrent || st.Locations[0].ClaudeLink.State != agentskill.LinkLinked ||
		st.Locations[1].State != agentskill.StateAbsent {
		t.Errorf("status --json = %s, %v", out, err)
	}

	_, _, err = runSkill(t, "uninstall")
	requireExitCode(t, err, exitUsage) // no terminal, no --yes
	if _, err := os.Lstat(skillDir); err != nil {
		t.Fatal("uninstall without --yes removed the skill")
	}
	out, _, err = runSkill(t, "uninstall", "--yes")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(out, "removed") {
		t.Errorf("uninstall output = %q", out)
	}
	for _, p := range []string{skillDir, link} {
		if _, err := os.Lstat(p); err == nil {
			t.Errorf("%s survived uninstall", p)
		}
	}
}

func TestSkillInstallRefusalAndErrors(t *testing.T) {
	home, _ := skillHome(t)
	skillDir := filepath.Join(home, ".agents", "skills", "redrop")
	os.MkdirAll(skillDir, 0o755)
	os.WriteFile(filepath.Join(skillDir, "SKILL.md"), []byte("hand written"), 0o644)

	out, _, err := runSkill(t, "install", "--json")
	requireExitCode(t, err, exitUsage)
	var res skillResultsJSON
	if json.Unmarshal([]byte(out), &res) != nil || len(res.Results) != 1 || res.Results[0].Action != agentskill.ActionRefused {
		t.Errorf("refused install --json = %s", out)
	}
	if b, _ := os.ReadFile(filepath.Join(skillDir, "SKILL.md")); string(b) != "hand written" {
		t.Error("a refused install changed the directory")
	}
	_, errOut, err := runSkill(t, "install", "--force")
	if err != nil || !strings.Contains(errOut, ".bak-") {
		t.Errorf("install --force: %v; stderr %q should name the backup", err, errOut)
	}

	_, _, err = runSkill(t, "install", "--dir", "x", "--scope", "project")
	requireExitCode(t, err, exitUsage)
	_, _, err = runSkill(t, "install", "--scope", "system")
	requireExitCode(t, err, exitUsage)
	_, _, err = runSkill(t, "install", "--agent", "claude")
	requireExitCode(t, err, exitUsage) // the flag is gone
	t.Setenv("CLAUDE_CONFIG_DIR", "relative")
	_, _, err = runSkill(t, "status")
	requireExitCode(t, err, exitConfig)
}

func TestSkillUpdateWithoutInstalls(t *testing.T) {
	skillHome(t)
	out, _, err := runSkill(t, "update")
	if err != nil || !strings.Contains(out, "redrop skill install") {
		t.Errorf("update with nothing installed = %q, %v", out, err)
	}
	out, _, err = runSkill(t, "update", "--quiet")
	if err != nil || out != "" {
		t.Errorf("update --quiet with nothing installed = %q, %v; want silence", out, err)
	}
}

func TestSkillShow(t *testing.T) {
	skillHome(t)
	out, _, err := runSkill(t, "show")
	if err != nil || !strings.HasPrefix(out, "---\nname: redrop\n") {
		t.Errorf("show = %.40q, %v", out, err)
	}
	out, _, err = runSkill(t, "show", "references/cli-guide.md")
	if err != nil || !strings.Contains(out, guide) {
		t.Errorf("show references/cli-guide.md: %v", err)
	}
	_, _, err = runSkill(t, "show", "../etc/passwd")
	requireExitCode(t, err, exitUsage)
}

// TestEveryCommandIsDocumentedForAgents keeps new commands from going
// undocumented: each top-level command must appear as "redrop NAME" in
// the skill or in the guide its reference is generated from.
func TestEveryCommandIsDocumentedForAgents(t *testing.T) {
	b, err := agentskill.NewBundle(version, guide)
	if err != nil {
		t.Fatal(err)
	}
	skill, _ := b.File("SKILL.md")
	docs := string(skill) + guide
	for _, c := range newRootCmd().Commands() {
		name := c.Name()
		if c.Hidden || name == "help" || name == "completion" {
			continue
		}
		if !strings.Contains(docs, "redrop "+name+" ") && !strings.Contains(docs, "redrop "+name+"\n") && !strings.Contains(docs, "redrop "+name+"`") && !strings.Contains(docs, "redrop "+name+"\"") {
			t.Errorf("command %q is mentioned in neither SKILL.md nor redrop guide", name)
		}
	}
}

func TestWhoamiSkillHint(t *testing.T) {
	home, _ := skillHome(t)
	dir := filepath.Join(home, ".agents", "skills", "redrop")
	install := func(v string) {
		t.Helper()
		os.RemoveAll(dir)
		b, err := agentskill.NewBundle(v, guide)
		if err != nil {
			t.Fatal(err)
		}
		m := &agentskill.Manager{FS: agentskill.OSFS{}, Bundle: b}
		if _, err := m.Install([]agentskill.Target{{Location: agentskill.Location{Dir: dir}}}, false); err != nil {
			t.Fatal(err)
		}
	}
	hint := func() string {
		var buf bytes.Buffer
		skillHint(&buf)
		return buf.String()
	}
	old := version
	t.Cleanup(func() { version = old })
	version = "0.2.0"

	if h := hint(); h != "" {
		t.Errorf("hint without an install = %q", h)
	}
	install("0.1.0")
	if h := hint(); !strings.Contains(h, dir) || !strings.Contains(h, "redrop 0.1.0") || !strings.Contains(h, "redrop skill update") || strings.Count(h, "\n") != 1 {
		t.Errorf("hint for an older install = %q; want one line naming it", h)
	}
	install("0.2.0")
	if h := hint(); h != "" {
		t.Errorf("hint for a current install = %q", h)
	}
	install("0.3.0")
	if h := hint(); h != "" {
		t.Errorf("hint for an install from a newer release = %q; it is not older", h)
	}
}

func TestRefreshSkillAfterSelfUpdate(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("uses a shell script as the new binary")
	}
	dir := t.TempDir()
	script := func(body string) string {
		p := filepath.Join(dir, "redrop-"+strings.Fields(body)[0])
		if err := os.WriteFile(p, []byte("#!/bin/sh\n"+body+"\n"), 0o755); err != nil {
			t.Fatal(err)
		}
		return p
	}
	var buf bytes.Buffer
	ok := script(`echo "updated  /h/.agents/skills/redrop  redrop 0.1.0 -> 0.2.0"; [ "$*" = "skill update --quiet" ]`)
	refreshSkillAfterSelfUpdate(context.Background(), ok, &buf)
	if got := buf.String(); got != "agent skill: updated  /h/.agents/skills/redrop  redrop 0.1.0 -> 0.2.0\n" {
		t.Errorf("refresh output = %q", got)
	}

	buf.Reset()
	refreshSkillAfterSelfUpdate(context.Background(), script(`echo "Error: unknown command" >&2; exit 2`), &buf)
	if got := buf.String(); !strings.Contains(got, "agent skill: Error: unknown command") || !strings.Contains(got, "warning: the agent skill was not refreshed") {
		t.Errorf("refresh with an old binary = %q; want its message and a warning", got)
	}

	buf.Reset()
	old := skillRefreshTimeout
	skillRefreshTimeout = 100 * 1e6 // 100ms
	t.Cleanup(func() { skillRefreshTimeout = old })
	refreshSkillAfterSelfUpdate(context.Background(), script(`sleep 5`), &buf)
	if !strings.Contains(buf.String(), "warning") {
		t.Errorf("a hung refresh = %q; want a warning after the timeout", buf.String())
	}
}
