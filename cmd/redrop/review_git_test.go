package main

import (
	"bytes"
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/mrRedSun/redrop/internal/review"
)

// --verify-git compares with git's output under the pinned recipe, so a
// user's or repository's git config that changes the bytes of `git diff`
// can't make a correct change.diff fail the check.
func TestVerifyGitIgnoresGitConfig(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git is not installed")
	}
	repo, home := t.TempDir(), t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("XDG_CONFIG_HOME", filepath.Join(home, ".config"))
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	git := func(args ...string) []byte {
		t.Helper()
		cmd := exec.Command("git", args...)
		cmd.Dir = repo
		cmd.Env = append(os.Environ(), "GIT_AUTHOR_NAME=t", "GIT_AUTHOR_EMAIL=t@example.invalid", "GIT_COMMITTER_NAME=t", "GIT_COMMITTER_EMAIL=t@example.invalid")
		out, err := cmd.Output()
		if err != nil {
			t.Fatalf("git %v: %v", args, err)
		}
		return out
	}
	write := func(name, text string) {
		t.Helper()
		if err := os.MkdirAll(filepath.Dir(filepath.Join(repo, name)), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(repo, name), []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	var lines []string
	for i := range 40 {
		lines = append(lines, "line "+string(rune('a'+i%26)))
	}
	git("init", "-q")
	write("a.go", "package a\n\nfunc A() {\n"+strings.Join(lines, "\n")+"\n}\n")
	write("sub/b.txt", "one\n\ntwo\n")
	write("z.txt", "zed\n")
	git("add", ".")
	git("commit", "-q", "-m", "base")
	base := strings.TrimSpace(string(git("rev-parse", "HEAD")))
	changed := append([]string(nil), lines...)
	changed[5], changed[14] = "changed five", "changed fourteen"
	write("a.go", "package a\n\nfunc A() {\n"+strings.Join(changed, "\n")+"\n}\n")
	write("sub/b.txt", "one\n\ntwo\nthree\n")
	write("z.txt", "zed\nzed\n")
	git("commit", "-q", "-am", "head")
	head := strings.TrimSpace(string(git("rev-parse", "HEAD")))
	want := git(append(append([]string(nil), gitDiffRecipe...), base, head, "--")...)

	// Config that changes git diff's bytes, from the user and the repository.
	write("../order", "z.txt\nsub/b.txt\na.go\n")
	attrs := filepath.Join(home, "attributes")
	if err := os.WriteFile(attrs, []byte("*.go diff=fn\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	global := "[diff]\n\talgorithm = histogram\n\tinterHunkContext = 20\n\tcontext = 9\n\tnoprefix = true\n\tsuppressBlankEmpty = true\n\trenames = false\n" +
		"[core]\n\tattributesFile = " + attrs + "\n[diff \"fn\"]\n\txfuncname = \"^(line.*)$\"\n"
	if err := os.WriteFile(filepath.Join(home, ".gitconfig"), []byte(global), 0o644); err != nil {
		t.Fatal(err)
	}
	git("config", "diff.orderFile", filepath.Join(repo, "..", "order"))
	git("config", "diff.relative", "true")

	// The old recipe gives other bytes under this config: the test exercises it.
	old := git("-c", "core.quotePath=true", "diff", "--no-color", "--no-ext-diff", "--no-textconv",
		"--src-prefix=a/", "--dst-prefix=b/", "--find-renames", "-U3", base, head, "--")
	if bytes.Equal(old, want) {
		t.Fatal("the hostile config changed nothing")
	}
	t.Chdir(filepath.Join(repo, "sub")) // diff.relative would cut paths here
	g := &review.Guide{Base: review.Ref{SHA: base}, Head: review.Ref{SHA: head}}
	if err := verifyGit(context.Background(), g, want); err != nil {
		t.Fatalf("a correct diff failed under the user's git config: %v", err)
	}
	if err := verifyGit(context.Background(), g, old); err == nil {
		t.Fatal("a diff made with the user's config passed")
	}
}

// redrop guide prints the recipe --verify-git runs, flag for flag.
func TestGuideRecipeIsTheVerifiedOne(t *testing.T) {
	start := strings.Index(guide, "    git -c core.quotePath=true")
	end := strings.Index(guide, "> change.diff")
	if start < 0 || end < start {
		t.Fatal("the guide has no diff recipe")
	}
	printed := strings.Fields(strings.ReplaceAll(guide[start:end], "\\\n", " "))
	want := append(append([]string{"git"}, gitDiffRecipe...), `"$base"`, `"$head"`, "--")
	if strings.Join(printed, " ") != strings.Join(want, " ") {
		t.Fatalf("guide recipe\n%s\nverify-git runs\n%s", strings.Join(printed, " "), strings.Join(want, " "))
	}
}
