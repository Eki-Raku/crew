package native

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"crew.local/runtime/execution"
	"golang.org/x/sys/windows"
)

func TestWindowsNativeCommandLineRoundTrip(t *testing.T) {
	const exe = `C:\工具 目录\codex.exe`
	const id = "019b8175-9011-71b3-b8af-dec3211ce000"
	examples := [][]string{
		{`C:\程序 目录\Crew.exe`, codexWindowCommand, `D:\工作 区\原项目 % &`, id, "test-ticket"},
		{exe, "resume", "-c", codexOpenAIProvider, "--disable", "hooks", "--disable", "goals", id},
	}
	for _, want := range examples {
		args, err := windows.DecomposeCommandLine(windows.ComposeCommandLine(want))
		if err != nil || !slices.Equal(args, want) {
			t.Fatal(args, err)
		}
	}
}

func TestWindowsNativeExecutableFormat(t *testing.T) {
	program, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	workspace := t.TempDir()
	if err := checkWindowsNativeTarget(execution.Request{Executable: program, Workspace: workspace}); err != nil {
		t.Fatal("native PE rejected", err)
	}
	for _, name := range []string{"launch.cmd", "launch.ps1", "伪造.exe"} {
		path := filepath.Join(workspace, name)
		if err := os.WriteFile(path, []byte("not a PE"), 0600); err != nil {
			t.Fatal(err)
		}
		if err := checkWindowsNativeTarget(execution.Request{Executable: path, Workspace: workspace}); !errors.Is(err, windowsNativeExecutableUnavailable) {
			t.Fatal("unsupported launcher accepted", err)
		}
	}
}

func TestWindowsNativeLeaseFixture(t *testing.T) {
	if os.Getenv("CREW_WIN_NATIVE_LEASE_FIXTURE") == "1" {
		_, _ = fmt.Fprintln(os.Stdout, "ready")
		_, _ = io.Copy(io.Discard, os.Stdin)
	}
}

func TestWindowsNativeLeaseSurvivesHelperHandleClose(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "会话 锁")
	lock, err := lockNativeWindow(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer lock.Close()
	assertBusy := func() {
		t.Helper()
		if second, err := lockNativeWindow(dir); !errors.Is(err, nativeWindowBusy) {
			if second != nil {
				second.Close()
			}
			t.Fatalf("expected busy, got %v", err)
		}
	}
	assertBusy()
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestWindowsNativeLeaseFixture$")
	cmd.Env = append(cmd.Environ(), "CREW_WIN_NATIVE_LEASE_FIXTURE=1")
	in, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	defer in.Close()
	out, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	defer out.Close()
	done := make(chan error, 1)
	go func() { done <- runNativeWindowCLI(cmd, lock, nil) }()
	ready := make(chan bool, 1)
	go func() {
		lines := bufio.NewScanner(out)
		ready <- lines.Scan() && lines.Text() == "ready"
	}()
	select {
	case ok := <-ready:
		if !ok {
			t.Fatal("CLI did not become ready")
		}
	case err := <-done:
		t.Fatalf("CLI ended before ready: %v", err)
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	if err := lock.Close(); err != nil {
		t.Fatal(err)
	}
	assertBusy()
	if err := in.Close(); err != nil {
		t.Fatal(err)
	}
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	after, err := lockNativeWindow(dir)
	if err != nil {
		t.Fatal("window could not reopen after CLI exited", err)
	}
	after.Close()
}
