//go:build darwin || linux

package native

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"crew.local/runtime/domain"
)

const testClaudeNative = "019b8175-9011-71b3-b8af-dec3211ce000"

func testClaudeTicket(nonce string, now time.Time) nativeWindowTicket {
	return nativeWindowTicket{
		Nonce: nonce, Until: now.Add(nativeWindowStartTimeout),
		Binding: domain.SessionBinding{ProjectID: "project", EmployeeID: "staff", ExecutionID: "run", SessionID: "session", Harness: "claude", NativeID: testClaudeNative},
	}
}

func TestClaudeWindowTicketExpiresAndCanOnlyBeClaimedOnce(t *testing.T) {
	root := t.TempDir()
	program := filepath.Join(root, "Crew's fixture")
	now := time.Now()
	first := testClaudeTicket("first", now)
	script, err := prepareNativeWindow(root, first, program, now)
	if err != nil {
		t.Fatal(err)
	}
	body, err := os.ReadFile(script)
	want := "#!/bin/sh\nexec " + shellArg(program) + " 'project-claude-window' " + shellArg(root) + " '" + testClaudeNative + "' 'first'\n"
	if err != nil || string(body) != want {
		t.Fatalf("unexpected handoff: %q %v", body, err)
	}
	second := testClaudeTicket("second", first.Until)
	if _, err := prepareNativeWindow(root, second, program, now); !errors.Is(err, nativeWindowBusy) {
		t.Fatal("unexpired pending ticket replaced:", err)
	}
	if _, _, err := claimNativeWindow(root, "claude", testClaudeNative, first.Nonce, first.Until); !errors.Is(err, nativeWindowExpired) {
		t.Fatal("expired ticket could be adopted:", err)
	}
	replacement, err := prepareNativeWindow(root, second, program, first.Until)
	if err != nil || replacement == script {
		t.Fatal("pending ticket could not be recovered:", replacement, err)
	}
	if _, err := os.Stat(script); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("expired script still available:", err)
	}
	cancelNativeWindow(root, first)
	if _, _, err := claimNativeWindow(root, "claude", testClaudeNative, first.Nonce, first.Until); !errors.Is(err, nativeWindowExpired) {
		t.Fatal("late invocation adopted next ticket:", err)
	}
	claimed, lock, err := claimNativeWindow(root, "claude", testClaudeNative, second.Nonce, first.Until)
	if err != nil {
		t.Fatal(err)
	}
	if claimed.Binding != second.Binding {
		t.Fatal("session binding changed", claimed)
	}
	if _, err := prepareNativeWindow(root, testClaudeTicket("third", now), program, now); !errors.Is(err, nativeWindowBusy) {
		t.Fatal("live window could be duplicated:", err)
	}
	_ = lock.Close()
	if _, _, err := claimNativeWindow(root, "claude", testClaudeNative, second.Nonce, first.Until); !errors.Is(err, nativeWindowExpired) {
		t.Fatal("used ticket could be replayed:", err)
	}
}

func TestClaudeWindowHostFailureRecovery(t *testing.T) {
	root := t.TempDir()
	program := filepath.Join(root, "Crew fixture")
	b := testClaudeTicket("unused", time.Now()).Binding
	declined := errors.New("LaunchServices denied the request")
	if err := launchNativeWindow(context.Background(), root, b, program, "", func(context.Context, string, nativeWindowTicket) error { return declined }); !errors.Is(err, declined) {
		t.Fatal("host failure was lost", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	err := launchNativeWindow(ctx, root, b, program, "", func(context.Context, string, nativeWindowTicket) error { cancel(); return context.Canceled })
	if !errors.Is(err, context.Canceled) {
		t.Fatal("cancellation was lost", err)
	}
	now := time.Now()
	next := testClaudeTicket("next", now.Add(2*nativeWindowStartTimeout))
	if _, err := prepareNativeWindow(root, next, program, now); !errors.Is(err, nativeWindowBusy) {
		t.Fatal("uncertain open released its ticket immediately:", err)
	}
	if _, err := prepareNativeWindow(root, next, program, next.Until.Add(-nativeWindowStartTimeout)); err != nil {
		t.Fatal("uncertain open is not recoverable:", err)
	}
}

func TestClaudeWindowLockSurvivesHelperDeathOnlyWhileCLIIsAlive(t *testing.T) {
	const mode = "CREW_OFFLINE_CLAUDE_LOCK_ROOT"
	if root := os.Getenv(mode); root != "" {
		_, lock, err := claimNativeWindow(root, "claude", testClaudeNative, "initial", time.Now())
		if err != nil {
			t.Fatal(err)
		}
		defer lock.Close()
		child := exec.Command("/bin/sleep", "30")
		child.ExtraFiles = []*os.File{lock}
		if err := child.Start(); err != nil {
			t.Fatal(err)
		}
		fmt.Println(child.Process.Pid)
		_ = child.Wait()
		return
	}
	root := t.TempDir()
	program := filepath.Join(root, "Crew fixture")
	now := time.Now()
	if _, err := prepareNativeWindow(root, testClaudeTicket("initial", now), program, now); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	helper := exec.CommandContext(ctx, os.Args[0], "-test.run", "^TestClaudeWindowLockSurvivesHelperDeathOnlyWhileCLIIsAlive$")
	helper.Env = append(os.Environ(), mode+"="+root)
	stdout, err := helper.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := helper.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = helper.Process.Kill(); _ = helper.Wait() }()
	line, err := bufio.NewReader(stdout).ReadString('\n')
	pid, parseErr := strconv.Atoi(strings.TrimSpace(line))
	if err != nil || parseErr != nil || pid <= 1 {
		t.Fatalf("fixture CLI didn't start: %q %v %v", line, err, parseErr)
	}
	child, err := os.FindProcess(pid)
	if err != nil {
		t.Fatal(err)
	}
	defer child.Kill()
	if err := helper.Process.Kill(); err != nil {
		t.Fatal(err)
	}
	_ = helper.Wait()
	next := testClaudeTicket("next", time.Now())
	if _, err := prepareNativeWindow(root, next, program, time.Now()); !errors.Is(err, nativeWindowBusy) {
		t.Fatal("surviving CLI lost its lock:", err)
	}
	if err := child.Kill(); err != nil {
		t.Fatal(err)
	}
	for {
		_, err := prepareNativeWindow(root, next, program, time.Now())
		if err == nil {
			break
		}
		if !errors.Is(err, nativeWindowBusy) || ctx.Err() != nil {
			t.Fatal("dead window retained its lock:", err)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func TestCodexWindowReopensOnlyAfterPreviousLockCloses(t *testing.T) {
	root := t.TempDir()
	ticket := testClaudeTicket("unused", time.Now())
	ticket.Binding.Harness = "codex"
	ctx := context.Background()
	var live *os.File
	var starts int
	open := func(_ context.Context, script string, ticket nativeWindowTicket) error {
		if script != "" {
			t.Fatal("Linux built a shell command", script)
		}
		args := nativeWindowArgs("/verified/Crew", root, ticket)
		if args[1] != codexWindowCommand || args[2] != root || args[3] != testClaudeNative {
			t.Fatal("wrong terminal helper", args)
		}
		if _, _, err := claimNativeWindow(root, "claude", args[3], args[4], time.Now()); !errors.Is(err, nativeWindowExpired) {
			t.Fatal("another harness could use the ticket", err)
		}
		claimed, lock, err := claimNativeWindow(root, "codex", args[3], args[4], time.Now())
		if err != nil {
			return err
		}
		if claimed.Binding != ticket.Binding {
			t.Fatal("binding changed", claimed.Binding)
		}
		live = lock
		starts++
		return nil
	}
	for i := 1; i <= 2; i++ {
		if err := launchNativeWindow(ctx, root, ticket.Binding, "", "", open); err != nil || starts != i {
			t.Fatal("could not open after prior close", starts, err)
		}
		if err := launchNativeWindow(ctx, root, ticket.Binding, "", "", open); !errors.Is(err, nativeWindowBusy) || starts != i {
			t.Fatal("live session duplicated", starts, err)
		}
		_ = live.Close()
	}
}
