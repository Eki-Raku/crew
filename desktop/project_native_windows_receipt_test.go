package main

import (
	"context"
	"errors"
	"io"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"syscall"
	"testing"
	"time"

	"crew.local/runtime/domain"
)

const windowsFixtureDelay = 425 * time.Millisecond

func TestWindowsNativeStartupFixture(t *testing.T) {
	n := len(os.Args)
	if n < 5 || os.Args[n-4] != "--" {
		return
	}
	mode, nonce, root := os.Args[n-3], os.Args[n-2], os.Args[n-1]
	if mode == "cli" {
		for stop := time.Now().Add(5 * time.Second); time.Now().Before(stop); {
			if _, err := os.Stat(filepath.Join(root, nonce+".close")); err == nil {
				return
			}
			time.Sleep(10 * time.Millisecond)
		}
		return
	}
	here, err := os.Getwd()
	if err != nil || here != root {
		t.Fatal("helper lost its working directory")
	}
	// On the POSIX test host, let the pipe write report its error as on Windows.
	signal.Ignore(syscall.SIGPIPE)
	startup := &windowsNativeStartup{nonce: nonce, ack: os.Stdin, receipt: os.Stdout}
	defer startup.close()
	switch mode {
	case "late-console":
		time.Sleep(windowsFixtureDelay)
		_ = startup.report(windowsWindowConsole)
	case "late-executable":
		time.Sleep(windowsFixtureDelay)
		if err := exec.Command(filepath.Join(root, "丢失的 原生程序.exe")).Start(); err == nil {
			t.Fatal("missing executable opened")
		}
		_ = startup.report(windowsWindowCLI)
	case "stale":
		_, _ = io.WriteString(os.Stdout, "expired-ticket started\n")
	case "late-start", "start":
		if mode == "late-start" {
			time.Sleep(windowsFixtureDelay)
		}
		cmd := exec.Command(os.Args[0], "-test.run=^TestWindowsNativeStartupFixture$", "--", "cli", nonce, root)
		cmd.Dir = root
		if err := cmd.Start(); err != nil {
			t.Fatal(err)
		}
		outcome := "exited"
		if err := waitWindowsNativeCLI(cmd, startup.accept); errors.Is(err, windowsWindowNoReceipt) {
			outcome = "discarded"
		} else if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(root, nonce+".result"), []byte(outcome), 0600); err != nil {
			t.Fatal(err)
		}
	default:
		t.Fatal("unknown fixture mode")
	}
}

func TestWindowsNativeStartupWaitsForCLI(t *testing.T) {
	for _, test := range []struct {
		mode string
		want error
	}{
		{"late-start", nil},
		{"late-console", windowsWindowFailures[windowsWindowConsole]},
		{"late-executable", windowsWindowFailures[windowsWindowCLI]},
	} {
		t.Run(test.mode, func(t *testing.T) {
			t.Parallel()
			root := windowsStartupFixtureRoot(t)
			ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
			defer cancel()
			start := time.Now()
			err := startWindowsNativeHelper(ctx, test.mode, windowsStartupFixtureCommand(root, test.mode, test.mode))
			if !errors.Is(err, test.want) || time.Since(start) <= 350*time.Millisecond {
				t.Fatalf("premature or wrong reply: %v", err)
			}
			if test.want == nil {
				cancel()
				if _, err := os.Stat(filepath.Join(root, test.mode+".result")); !errors.Is(err, os.ErrNotExist) {
					t.Fatal("accepted CLI ended with the caller", err)
				}
				finishWindowsStartupFixture(t, root, test.mode, "exited")
			}
		})
	}
}

func TestWindowsNativeStartupTimeoutIsolatedFromRetry(t *testing.T) {
	root := windowsStartupFixtureRoot(t)
	ctx, cancel := context.WithTimeout(context.Background(), 180*time.Millisecond)
	defer cancel()
	err := startWindowsNativeHelper(ctx, "old-ticket", windowsStartupFixtureCommand(root, "late-start", "old-ticket"))
	if !errors.Is(err, windowsWindowTimeout) {
		t.Fatalf("late reply returned %v", err)
	}
	ctx, cancelRetry := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancelRetry()
	if err := startWindowsNativeHelper(ctx, "new-ticket", windowsStartupFixtureCommand(root, "start", "new-ticket")); err != nil {
		t.Fatal("retry did not get its own receipt", err)
	}
	finishWindowsStartupFixture(t, root, "old-ticket", "discarded")
	finishWindowsStartupFixture(t, root, "new-ticket", "exited")
	if err := startWindowsNativeHelper(ctx, "another-ticket", windowsStartupFixtureCommand(root, "stale", "another-ticket")); !errors.Is(err, windowsWindowNoReceipt) {
		t.Fatal("accepted a stale nonce", err)
	}
	if err := startWindowsNativeHelper(ctx, "no-helper", exec.Command(filepath.Join(root, "丢失的 Crew.exe"))); !errors.Is(err, windowsWindowHelperFailed) {
		t.Fatal("did not classify helper start failure", err)
	}
}

func TestWindowsNativeStartupCancellationKeepsNewTicket(t *testing.T) {
	root := windowsStartupFixtureRoot(t)
	now := time.Now()
	old := nativeWindowTicket{Nonce: "expired-ticket", Until: now.Add(time.Second), Binding: domain.SessionBinding{
		Harness: "claude", NativeID: "019b8175-9011-71b3-b8af-dec3211ce000",
	}}
	if _, err := prepareNativeWindow(root, old, "", now); err != nil {
		t.Fatal(err)
	}
	cancelNativeWindow(root, old)
	dir := nativeWindowDir(root, old.Binding.Harness, old.Binding.NativeID)
	pending := filepath.Join(dir, "pending.json")
	if _, err := os.Stat(pending); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("pending ticket was left after cancellation", err)
	}
	next := old
	next.Nonce = "new-ticket"
	if _, err := prepareNativeWindow(root, next, "", now); err != nil {
		t.Fatal(err)
	}
	cancelNativeWindow(root, old)
	if _, _, err := claimNativeWindow(root, old.Binding.Harness, old.Binding.NativeID, old.Nonce, now); !errors.Is(err, nativeWindowExpired) {
		t.Fatal("old helper adopted fresh ticket", err)
	}
	got, lock, err := claimNativeWindow(root, next.Binding.Harness, next.Binding.NativeID, next.Nonce, now)
	if err != nil || got.Nonce != next.Nonce {
		t.Fatal("new ticket became unavailable", err)
	}
	defer lock.Close()
	if _, err := os.Stat(pending); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("claimed ticket was left on disk", err)
	}
}

func windowsStartupFixtureRoot(t *testing.T) string {
	t.Helper()
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	root = filepath.Join(root, "员工 会话")
	if err := os.Mkdir(root, 0700); err != nil {
		t.Fatal(err)
	}
	return root
}

func windowsStartupFixtureCommand(root, mode, nonce string) *exec.Cmd {
	cmd := exec.Command(os.Args[0], "-test.run=^TestWindowsNativeStartupFixture$", "--", mode, nonce, root)
	cmd.Dir = root
	cmd.Env = append(cmd.Environ(), "GORACE=atexit_sleep_ms=0")
	return cmd
}

func finishWindowsStartupFixture(t *testing.T, root, nonce, want string) {
	t.Helper()
	if want == "exited" {
		if err := os.WriteFile(filepath.Join(root, nonce+".close"), nil, 0600); err != nil {
			t.Fatal(err)
		}
	}
	for stop := time.Now().Add(3 * time.Second); time.Now().Before(stop); {
		if result, err := os.ReadFile(filepath.Join(root, nonce+".result")); err == nil {
			if string(result) != want {
				t.Fatalf("CLI final state %q, want %q", result, want)
			}
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("helper did not reap the CLI")
}
