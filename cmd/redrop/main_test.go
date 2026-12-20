package main

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"

	"github.com/spf13/cobra"
)

func requireDirectoryNames(t *testing.T, dir string, want []string) {
	t.Helper()
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	got := make([]string, 0, len(entries))
	for _, entry := range entries {
		got = append(got, entry.Name())
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("directory entries = %q, want %q; temporary config leaked", got, want)
	}
}

// m-C: a symlinked config is refused rather than replaced. Replacing it
// would leave the old token in the link's target while reporting success.
func TestConfigSymlinkRefused(t *testing.T) {
	const original = `{"url":"https://redrop.example.com","token":"synthetic-old-token"}`
	for _, tc := range []struct {
		name     string
		args     []string
		dangling bool
	}{
		{"logout", []string{"logout"}, false},
		{"logout dangling", []string{"logout"}, true},
		{"login", []string{"login", "--url", "http://127.0.0.1:1", "--token", "rdp_synthetic"}, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			p, target := filepath.Join(dir, "config.json"), filepath.Join(t.TempDir(), "target.json")
			if !tc.dangling {
				if err := os.WriteFile(target, []byte(original), 0o644); err != nil {
					t.Fatal(err)
				}
			}
			if err := os.Symlink(target, p); err != nil {
				if runtime.GOOS == "windows" {
					t.Skipf("symlink unavailable: %v", err)
				}
				t.Fatal(err)
			}
			var err error
			out, _ := captureCLIOutput(t, func() {
				cmd := newRootCmd()
				cmd.SetArgs(append([]string{"--config", p}, tc.args...))
				err = cmd.Execute()
			})
			requireExitCode(t, err, exitUsage)
			if !strings.Contains(err.Error(), "is a symlink; pass --config with the real file") {
				t.Fatalf("error = %q; want the symlink refusal", err)
			}
			if out != "" {
				t.Errorf("refused command reported success: %q", out)
			}
			if info, err := os.Lstat(p); err != nil || info.Mode()&os.ModeSymlink == 0 {
				t.Errorf("config symlink was replaced: %v", err)
			}
			b, err := os.ReadFile(target)
			switch {
			case tc.dangling && !os.IsNotExist(err):
				t.Errorf("dangling symlink target was created: %v", err)
			case !tc.dangling && (err != nil || string(b) != original):
				t.Errorf("symlink target changed: %q, %v", b, err)
			}
			requireDirectoryNames(t, dir, []string{"config.json"})
		})
	}
}

// Mistakes in the command line itself exit with exitUsage, before any
// request: cobra's own errors carry the code, not just their wording.
func TestCommandLineMistakesExitWithUsage(t *testing.T) {
	for _, tc := range []struct {
		name string
		args []string
		want string
	}{
		{"unknown flag", []string{"info", "--no-such-flag", "x"}, "unknown flag: --no-such-flag"},
		{"unknown root flag", []string{"--no-such-flag"}, "unknown flag: --no-such-flag"},
		{"missing argument", []string{"info"}, "accepts 1 arg(s), received 0"},
		{"too many arguments", []string{"info", "a", "b"}, "accepts 1 arg(s), received 2"},
		{"argument to a command without arguments", []string{"whoami", "extra"}, `unknown command "extra" for "redrop whoami"`},
		{"unknown command", []string{"no-such-command"}, `unknown command "no-such-command" for "redrop"`},
		{"unknown subcommand", []string{"review", "no-such-command"}, `unknown command "no-such-command" for "redrop review"`},
		{"missing required flag", []string{"review", "publish"}, `required flag(s) "diff", "guide" not set`},
		{"completion argument count", []string{"completion", "bash", "extra"}, `unknown command "extra"`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var err error
			captureCLIOutput(t, func() {
				cmd := newRootCmd()
				cmd.SetArgs(tc.args)
				err = cmd.Execute()
			})
			if err == nil {
				t.Fatalf("redrop %s succeeded", strings.Join(tc.args, " "))
			}
			if code, _ := exitCodeOf(err); code != exitUsage {
				t.Errorf("redrop %s: exit code %d (%v), want %d", strings.Join(tc.args, " "), code, err, exitUsage)
			}
			if !strings.Contains(err.Error(), tc.want) || !strings.Contains(err.Error(), "--help' for usage.") {
				t.Errorf("redrop %s: error %q, want it to contain %q and the --help hint", strings.Join(tc.args, " "), err, tc.want)
			}
		})
	}
}

// A command that only groups subcommands prints its help, run bare.
func TestGroupCommandsPrintHelp(t *testing.T) {
	for _, args := range [][]string{nil, {"review"}} {
		var err error
		out, _ := captureCLIOutput(t, func() {
			cmd := newRootCmd()
			cmd.SetArgs(args)
			err = cmd.Execute()
		})
		if err != nil || !strings.Contains(out, "[command] --help\" for more information") {
			t.Errorf("redrop %s: err %v, output %q; want its help", strings.Join(args, " "), err, out)
		}
	}
}

// Errors without a code exit with exitGeneral; coded ones keep their code
// and --json fields.
func TestExitCodeOf(t *testing.T) {
	if code, _ := exitCodeOf(errors.New("accepts 1 arg(s): unknown command flag")); code != exitGeneral {
		t.Errorf("uncoded error: exit code %d, want %d", code, exitGeneral)
	}
	code, fields := exitCodeOf(fmt.Errorf("wrapped: %w", &exitError{code: exitGone, err: errors.New("gone"), fields: map[string]any{"code": "x"}}))
	if code != exitGone || fields["code"] != "x" {
		t.Errorf("coded error: exit code %d, fields %v", code, fields)
	}
}

// Commands with their own pre-run hook get the typed flag checks too, and
// their hook still runs after them. No redrop command has one yet.
func TestTypeUsageErrorsKeepsPreRunHooks(t *testing.T) {
	var ran []string
	hookErr := errors.New("hook failed")
	newTree := func() *cobra.Command {
		root := &cobra.Command{Use: "tool", SilenceUsage: true, SilenceErrors: true}
		withE := &cobra.Command{Use: "with-e", Args: cobra.NoArgs, RunE: func(*cobra.Command, []string) error { ran = append(ran, "with-e"); return nil },
			PreRunE: func(c *cobra.Command, _ []string) error {
				ran = append(ran, "pre-e")
				if v, _ := c.Flags().GetString("need"); v == "fail" {
					return hookErr
				}
				return nil
			}}
		plain := &cobra.Command{Use: "plain", Args: cobra.NoArgs, RunE: func(*cobra.Command, []string) error { ran = append(ran, "plain"); return nil },
			PreRun: func(*cobra.Command, []string) { ran = append(ran, "pre") }}
		for _, c := range []*cobra.Command{withE, plain} {
			c.Flags().String("need", "", "")
			c.MarkFlagRequired("need")
			root.AddCommand(c)
		}
		typeUsageErrors(root)
		return root
	}
	for _, tc := range []struct {
		args    []string
		code    int // 0: success
		wantErr error
		ran     string
	}{
		{[]string{"with-e"}, exitUsage, nil, ""},
		{[]string{"plain"}, exitUsage, nil, ""},
		{[]string{"with-e", "--need", "x"}, 0, nil, "pre-e with-e"},
		{[]string{"with-e", "--need", "fail"}, exitGeneral, hookErr, "pre-e"},
		{[]string{"plain", "--need", "x"}, 0, nil, "pre plain"},
	} {
		ran = nil
		root := newTree()
		root.SetArgs(tc.args)
		err := root.Execute()
		name := strings.Join(tc.args, " ")
		switch {
		case tc.code == 0 && err != nil:
			t.Errorf("%s: %v", name, err)
		case tc.code != 0 && err == nil:
			t.Errorf("%s succeeded", name)
		case tc.code != 0:
			if code, _ := exitCodeOf(err); code != tc.code {
				t.Errorf("%s: exit code %d (%v), want %d", name, code, err, tc.code)
			}
			if tc.wantErr != nil && !errors.Is(err, tc.wantErr) {
				t.Errorf("%s: error %v, want the hook's", name, err)
			}
		}
		if got := strings.Join(ran, " "); got != tc.ran {
			t.Errorf("%s: ran %q, want %q", name, got, tc.ran)
		}
	}
}
