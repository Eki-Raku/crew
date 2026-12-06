package quota

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"testing"
	"time"
)

const (
	fakeKeychainToken = "fixture-keychain-access"
	fakeStderrToken   = "fixture-keychain-stderr-secret"
	claudeQuotaReply  = `{"five_hour":{"utilization":25}}`
)

type fakeKeychainExit int

func (e fakeKeychainExit) ExitCode() int { return int(e) }
func (e fakeKeychainExit) Error() string { return fakeStderrToken }

func fakeClaudeJSON(token string, expiry time.Time) []byte {
	return fmt.Appendf(nil, `{"claudeAiOauth":{"accessToken":%q,"expiresAt":%d}}`, token, expiry.UnixMilli())
}

func TestClaudeKeychainCredentialSelection(t *testing.T) {
	for _, tc := range []struct {
		name, goos, env string
		exit            int
		file, flag      bool
		token, code     string
		keyReads        int
	}{
		{name: "Keychain first", goos: "darwin", file: true, token: fakeKeychainToken, keyReads: 1},
		{name: "missing with file", goos: "darwin", exit: 44, file: true, token: "fake-file", keyReads: 1},
		{name: "denied with file", goos: "darwin", exit: 51, file: true, token: "fake-file", code: KeychainDenied, keyReads: 1},
		{name: "cancelled with file", goos: "darwin", exit: 128, file: true, token: "fake-file", code: KeychainDenied, keyReads: 1},
		{name: "other nonzero with file", goos: "darwin", exit: 1, file: true, token: "fake-file", code: KeychainDenied, keyReads: 1},
		{name: "missing without file", goos: "darwin", exit: 44, code: NotSignedIn, keyReads: 1},
		{name: "denied without file", goos: "darwin", exit: 51, code: KeychainDenied, keyReads: 1},
		{name: "environment switch", goos: "darwin", env: "off", file: true, token: "fake-file"},
		{name: "explicit switch", goos: "darwin", flag: true, file: true, token: "fake-file"},
		{name: "non macOS", goos: "linux", file: true, token: "fake-file"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("CREW_QUOTA_KEYCHAIN", tc.env)
			t.Setenv("USER", "")
			dir := t.TempDir()
			t.Setenv("CLAUDE_CONFIG_DIR", dir)
			creds := CLIHomeCredentials(t.TempDir())
			creds.GOOS, creds.NoKeychain = tc.goos, tc.flag
			path := filepath.Join(dir, ".credentials.json")
			if tc.file {
				if err := os.WriteFile(path, fakeClaudeJSON("fake-file", testAt.Add(time.Hour)), 0600); err != nil {
					t.Fatal(err)
				}
			}
			var fileReads, keyReads, requests int
			creds.readFile = func(app, got string) (Credentials, error) {
				fileReads++
				if app != "claude" || got != path {
					t.Fatal("wrong credential file")
				}
				return readCredentialFile(app, got)
			}
			stdout := fakeClaudeJSON(fakeKeychainToken, testAt.Add(time.Hour))
			creds.RunKeychain = func(ctx context.Context, program string, args ...string) ([]byte, error) {
				keyReads++
				if program != "/usr/bin/security" || !slices.Equal(args, []string{"find-generic-password", "-s", "Claude Code-credentials", "-w"}) {
					t.Fatal("incorrect Keychain command")
				}
				if deadline, ok := ctx.Deadline(); !ok || time.Until(deadline) > 10*time.Second || time.Until(deadline) <= 0 {
					t.Fatal("incorrect Keychain timeout")
				}
				if tc.exit != 0 {
					return stdout, fakeKeychainExit(tc.exit)
				}
				return stdout, nil
			}
			f := fakeFetcher(creds, func(req *http.Request) (*http.Response, error) {
				requests++
				if tc.token == "" || req.Method != "GET" || req.URL.Path != "/api/oauth/usage" ||
					req.UserAgent() != "Crew/fixture-1" || req.Header.Get("Authorization") != "Bearer "+tc.token {
					t.Fatal("incorrect Claude quota request")
				}
				return reply(200, claudeQuotaReply), nil
			})
			r := f.read(t.Context(), "claude", testAt)
			wantFile, wantRequests := 1, 0
			if tc.token == fakeKeychainToken {
				wantFile = 0
			}
			if tc.token != "" {
				wantRequests = 1
			}
			if r.reportedCode() != tc.code || fileReads != wantFile || keyReads != tc.keyReads ||
				requests != wantRequests || len(r.Windows) != wantRequests {
				t.Fatalf("code %q, reads Keychain=%d file=%d, requests=%d, windows=%d",
					r.reportedCode(), keyReads, fileReads, requests, len(r.Windows))
			}
			if keyReads > 0 && !bytes.Equal(stdout, make([]byte, len(stdout))) {
				t.Fatal("Keychain output buffer was retained")
			}
		})
	}
}

func TestClaudeKeychainExpiredCredentialStillTriesDirectWithoutFile(t *testing.T) {
	t.Setenv("CREW_QUOTA_KEYCHAIN", "")
	f := fakeFetcher(CLICredentials{
		GOOS: "darwin",
		RunKeychain: func(context.Context, string, ...string) ([]byte, error) {
			return fakeClaudeJSON(fakeKeychainToken, testAt), nil
		},
		readFile: func(string, string) (Credentials, error) {
			t.Fatal("expiry triggered file fallback")
			return Credentials{}, nil
		},
	}, func(*http.Request) (*http.Response, error) {
		return reply(401, "{}"), nil
	})
	if got := f.read(t.Context(), "claude", testAt.Add(time.Second)); got.Code != AuthExpired || !got.needsClaudeCLI {
		t.Fatal(got.Code)
	}
}

func TestKeychainRunnerDiscardsStderr(t *testing.T) {
	const helper = "CREW_TEST_KEYCHAIN_RUNNER_CHILD"
	if os.Getenv(helper) == "1" {
		fmt.Fprint(os.Stdout, fakeKeychainToken)
		fmt.Fprint(os.Stderr, fakeStderrToken)
		os.Exit(51)
	}
	t.Setenv(helper, "1")
	out, err := runKeychain(t.Context(), os.Args[0], "-test.run=^TestKeychainRunnerDiscardsStderr$")
	defer clear(out)
	var exit *exec.ExitError
	if string(out) != fakeKeychainToken || !errors.As(err, &exit) || exit.ExitCode() != 51 || len(exit.Stderr) != 0 {
		t.Fatal("runner did not isolate stdout from stderr")
	}
}
