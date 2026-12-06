package quota

import (
	"context"
	"encoding/base64"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	q "crew.local/runtime/internal/quotareading"
)

func TestAntigravityPortBucketsAndFailureShapes(t *testing.T) {
	windows := q.Antigravity([]byte(fixture(t, "agy-usage-v1.json")))
	var ids []string
	var fractions []float64
	for _, w := range windows {
		ids = append(ids, w.ID)
		fractions = append(fractions, w.Remaining)
	}
	want := []string{"agy_gemini_five_hour", "agy_gemini_weekly", "agy_gemini_argon_weekly", "agy_third_party_five_hour", "agy_third_party_weekly"}
	if !slices.Equal(ids, want) || !slices.Equal(fractions, []float64{1, .75, .8, 0, .1}) ||
		windows[1].Reset.Format(time.RFC3339) != "2026-10-27T15:13:36Z" ||
		windows[2].Reset.Format(time.RFC3339) != "2026-10-27T18:00:00Z" || windows[0].Reset == nil {
		t.Fatalf("unexpected bucket mapping: %+v", windows)
	}
	for _, raw := range []string{
		"not JSON", `{"status":"ERROR","command":null}`, `{"status":"SUCCESS","command":{"data":{"groups":[]}}}`,
		`{"status":"SUCCESS","command":{"data":{"groups":[{"buckets":[{"id":"gemini-5h"},{"id":"unknown","remaining_fraction":1}]}]}}}`,
	} {
		if got := q.Antigravity([]byte(raw)); len(got) != 0 {
			t.Fatal("invalid reply generated a display reading")
		}
	}
	windows = q.Antigravity([]byte(`{"status":"SUCCESS","command":{"data":{"groups":[{"buckets":[
		{"id":"3p-5h","remaining_fraction":-0.2},{"id":"gemini-5h","remaining_fraction":1.5}]}]}}}`))
	if len(windows) != 2 || windows[0].Remaining != 1 || windows[1].Remaining != 0 {
		t.Fatal("clamping or sorting failed")
	}
}

func TestAntigravityPortLoginPrecheck(t *testing.T) {
	t.Setenv("CREW_QUOTA_KEYCHAIN", "")
	for _, name := range []string{"SSH_CONNECTION", "SSH_CLIENT", "SSH_TTY", "AGY_CLI_FORCE_FILE_TOKEN_STORAGE", "AGY_ADC_AUTH"} {
		if _, set := os.LookupEnv(name); set {
			t.Setenv(name, "")
			if err := os.Unsetenv(name); err != nil {
				t.Fatal(err)
			}
		}
	}
	prefixed := "go-keyring-base64:" + base64.StdEncoding.EncodeToString([]byte(`{"token":{"refresh_token":"fixture"},"id_token_email":"fixture@example.invalid"}`))
	for _, tc := range []struct {
		raw, code string
		err       error
		skip      bool
	}{
		{"", AuthExpired, fakeKeychainExit(44), false},
		{"not JSON", AuthExpired, nil, false},
		{`{"writer_id":"fixture","auth_method":"consumer"}`, AuthExpired, nil, false},
		{`{"token":{"refresh_token":""}}`, AuthExpired, nil, false},
		{`{"token":{"access_token":"fixture","expiry":"2000-01-01T00:00:00Z"}}`, AuthExpired, nil, false},
		{`{"token":{"access_token":"fixture","expiry":1}}`, AuthExpired, nil, false},
		{`{"token":{"refresh_token":"fixture","expiry":"2000-01-01T00:00:00Z"}}`, "", nil, false},
		{`{"token":{"access_token":"fixture","expiry":"2099-01-01T00:00:00Z"}}`, "", nil, false},
		{`{"token":{"access_token":"fixture"}}`, "", nil, false},
		{prefixed, "", nil, false},
		{"fixture-denial", KeychainDenied, fakeKeychainExit(1), false},
		{"", RequestFailed, errors.New("fixture-private"), false},
		{"", KeychainDenied, nil, true},
	} {
		calls := 0
		local := CLICredentials{Home: t.TempDir(), GOOS: "darwin", RunKeychain: func(_ context.Context, program string, args ...string) ([]byte, error) {
			if program != "/usr/bin/security" || !slices.Equal(args, []string{"find-generic-password", "-s", "gemini", "-a", "antigravity", "-w"}) {
				t.Fatal("wrong Keychain precheck command")
			}
			return []byte(tc.raw), tc.err
		}}
		runner := commandFunc(func(context.Context, Command) ([]byte, error) {
			calls++
			return []byte(fixture(t, "agy-usage-v1.json")), nil
		})
		got := (Fallbacks{Local: local, Commands: runner}).antigravity(t.Context(), "fixture", testAt, tc.skip)
		if got.Code != tc.code || (calls == 1) != (tc.code == "") || got.KeychainDenied != (tc.code == KeychainDenied && !tc.skip) {
			t.Fatalf("precheck code %q, wants %q; CLI runs %d", got.Code, tc.code, calls)
		}
	}
}

func TestAntigravityKeychainBypasses(t *testing.T) {
	t.Setenv("CREW_QUOTA_KEYCHAIN", "")
	for _, key := range []string{"SSH_CONNECTION", "SSH_CLIENT", "SSH_TTY", "AGY_CLI_FORCE_FILE_TOKEN_STORAGE", "AGY_ADC_AUTH", "CREW_QUOTA_KEYCHAIN", "flag"} {
		t.Run(key, func(t *testing.T) {
			switch key {
			case "AGY_ADC_AUTH":
				t.Setenv(key, "TrUe")
			case "CREW_QUOTA_KEYCHAIN":
				t.Setenv(key, "off")
			case "flag":
			default:
				t.Setenv(key, "")
			}
			local := CLICredentials{Home: t.TempDir(), GOOS: "darwin", NoKeychain: key == "flag",
				RunKeychain: func(context.Context, string, ...string) ([]byte, error) {
					t.Fatal("bypass consulted Keychain")
					return nil, nil
				}}
			runner := commandFunc(func(context.Context, Command) ([]byte, error) {
				return []byte(fixture(t, "agy-usage-v1.json")), nil
			})
			if got := (Fallbacks{Local: local, Commands: runner}).antigravity(t.Context(), "fixture", testAt, false); got.Code != "" {
				t.Fatal(got.Code)
			}
		})
	}
}

func TestAntigravityGatewayMissingTimeoutAndSpawn(t *testing.T) {
	t.Setenv("CREW_QUOTA_KEYCHAIN", "off")
	t.Setenv("GEMINI_API_KEY", "fixture-excluded")
	t.Setenv("GOOGLE_GEMINI_BASE_URL", "https://fixture.invalid")
	t.Setenv("AGY_LLM_GATEWAY_URL", "https://fixture.invalid")
	root := t.TempDir()
	override := filepath.Join(root, "config")
	if err := os.Mkdir(override, 0700); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(override, "config.json")
	if err := os.WriteFile(path, []byte(`{"gateway":{"enabled":true}}`), 0600); err != nil {
		t.Fatal(err)
	}
	local := CLICredentials{Home: t.TempDir(), AgyConfigDir: override}
	runs := 0
	run := commandFunc(func(ctx context.Context, cmd Command) ([]byte, error) {
		runs++
		joinedEnv := strings.Join(cmd.Env, "\n")
		if !slices.Equal(cmd.Args, []string{"--gemini_dir=" + root, "--print", "/usage", "--output-format", "json"}) ||
			!slices.Contains(cmd.Env, "AGY_CLI_DISABLE_AUTO_UPDATE=true") || strings.Contains(joinedEnv, "fixture.invalid") ||
			strings.Contains(joinedEnv, "GEMINI_API_KEY") || !cmd.Capture || !filepath.IsAbs(cmd.Dir) {
			t.Error("unsafe Antigravity usage command")
		}
		<-ctx.Done()
		return []byte("fixture-private"), ctx.Err()
	})
	f := Fallbacks{Local: local, Commands: run}
	if got := f.antigravity(t.Context(), "fixture", testAt, false); got.Code != NotSignedIn || runs != 0 {
		t.Fatal("gateway ran the CLI")
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if got := f.antigravity(t.Context(), "", testAt, false); got.Code != CLIMissing || runs != 0 {
		t.Fatal("missing CLI did not match discovery failure")
	}
	synctest.Test(t, func(t *testing.T) {
		at := time.Now()
		got := f.antigravity(t.Context(), "fixture", at, false)
		if got.Code != RequestFailed || !got.Transient || time.Since(at) != agyTimeout || runs != 1 {
			t.Fatal("timeout was not a transient command failure")
		}
	})
	for _, tc := range []struct {
		err  error
		code string
	}{{os.ErrNotExist, RequestFailed}, {fakeKeychainExit(1), ParseFailed}} {
		f.Commands = commandFunc(func(context.Context, Command) ([]byte, error) { return nil, tc.err })
		if got := f.antigravity(t.Context(), "fixture", testAt, false); got.Code != tc.code {
			t.Fatalf("command code %s, want %s", got.Code, tc.code)
		}
	}
}

func TestAntigravityDiscoverySkipsWrapperThenFindsDesktopInstall(t *testing.T) {
	home, path := t.TempDir(), t.TempDir()
	t.Setenv("PATH", path)
	t.Setenv("SHELL", "")
	t.Setenv("LOCALAPPDATA", t.TempDir())
	name := "agy"
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	wrapper := filepath.Join(path, name)
	if err := os.WriteFile(wrapper, []byte("# cc-switch-agy-wrapper"), 0700); err != nil {
		t.Fatal(err)
	}
	if _, err := FindAntigravity(t.Context(), nil, home, wrapper); err == nil {
		t.Fatal("discovery accepted selected legacy wrapper")
	}
	dir := filepath.Join(home, ".gemini", "bin")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	cli := filepath.Join(dir, name)
	if err := os.WriteFile(cli, []byte("fixture"), 0700); err != nil {
		t.Fatal(err)
	}
	if got, err := FindAntigravity(t.Context(), nil, home, ""); err != nil || got != cli {
		t.Fatal("did not discover the desktop-installed CLI")
	}
}

func TestAntigravityLoginShellProbeUsesInteractiveFallbackAndCache(t *testing.T) {
	home := t.TempDir()
	cli := filepath.Join(home, "agy")
	if runtime.GOOS == "windows" {
		cli += ".exe"
	}
	if err := os.WriteFile(cli, []byte("fixture"), 0700); err != nil {
		t.Fatal(err)
	}
	calls := 0
	run := commandFunc(func(_ context.Context, cmd Command) ([]byte, error) {
		calls++
		if calls == 1 && slices.Equal(cmd.Args, []string{"-l", "-c", "command -v agy"}) {
			return nil, nil
		}
		if !slices.Equal(cmd.Args, []string{"-l", "-i", "-c", "command -v agy"}) {
			t.Fatal("missing interactive login shell fallback")
		}
		return []byte("fixture noise\n" + cli + "\n"), nil
	})
	for i := 0; i < 2; i++ {
		if got := agyFromShell(t.Context(), run, home, "/bin/zsh"); got != cli || calls != 2 {
			t.Fatal("login shell lookup or hit cache failed")
		}
	}
}
