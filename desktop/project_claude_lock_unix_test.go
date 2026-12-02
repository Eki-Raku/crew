//go:build darwin || linux

package main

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

func testClaudeTicket(nonce string, now time.Time) claudeWindowTicket {
	return claudeWindowTicket{
		Nonce: nonce, Until: now.Add(claudeWindowStartTimeout),
		Binding: domain.SessionBinding{ProjectID: "project", EmployeeID: "staff", ExecutionID: "run", SessionID: "session", NativeID: testClaudeNative},
	}
}

func TestClaudeWindowTicketExpiresAndCanOnlyBeClaimedOnce(t *testing.T) {
	root := t.TempDir()
	program := filepath.Join(root, "Crew's fixture")
	now := time.Now()
	first := testClaudeTicket("first", now)
	script, err := prepareClaudeWindow(root, first, program, now)
	if err != nil {
		t.Fatal(err)
	}
	body, err := os.ReadFile(script)
	want := "#!/bin/sh\nexec " + shellArg(program) + " 'project-claude-window' " + shellArg(root) + " '" + testClaudeNative + "' 'first'\n"
	if err != nil || string(body) != want {
		t.Fatalf("unexpected handoff: %q %v", body, err)
	}
	second := testClaudeTicket("second", first.Until)
	if _, err := prepareClaudeWindow(root, second, program, now); !errors.Is(err, claudeWindowBusy) {
		t.Fatal("unexpired pending ticket replaced:", err)
	}
	if _, _, err := claimClaudeWindow(root, testClaudeNative, first.Nonce, first.Until); !errors.Is(err, claudeWindowExpired) {
		t.Fatal("expired ticket could be adopted:", err)
	}
	replacement, err := prepareClaudeWindow(root, second, program, first.Until)
	if err != nil || replacement == script {
		t.Fatal("pending ticket could not be recovered:", replacement, err)
	}
	if _, err := os.Stat(script); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("expired script still available:", err)
	}
	cancelClaudeWindow(root, first)
	if _, _, err := claimClaudeWindow(root, testClaudeNative, first.Nonce, first.Until); !errors.Is(err, claudeWindowExpired) {
		t.Fatal("late invocation adopted next ticket:", err)
	}
	claimed, lock, err := claimClaudeWindow(root, testClaudeNative, second.Nonce, first.Until)
	if err != nil {
		t.Fatal(err)
	}
	if claimed.Binding != second.Binding {
		t.Fatal("session binding changed", claimed)
	}
	if _, err := prepareClaudeWindow(root, testClaudeTicket("third", now), program, now); !errors.Is(err, claudeWindowBusy) {
		t.Fatal("live window could be duplicated:", err)
	}
	_ = lock.Close()
	if _, _, err := claimClaudeWindow(root, testClaudeNative, second.Nonce, first.Until); !errors.Is(err, claudeWindowExpired) {
		t.Fatal("used ticket could be replayed:", err)
	}
}

func TestClaudeWindowHostFailureRecovery(t *testing.T) {
	root := t.TempDir()
	program := filepath.Join(root, "Crew fixture")
	b := testClaudeTicket("unused", time.Now()).Binding
	declined := errors.New("LaunchServices denied the request")
	if err := launchClaudeWindow(context.Background(), root, b, program, func(context.Context, string, claudeWindowTicket) error { return declined }); !errors.Is(err, declined) {
		t.Fatal("host failure was lost", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	err := launchClaudeWindow(ctx, root, b, program, func(context.Context, string, claudeWindowTicket) error { cancel(); return context.Canceled })
	if !errors.Is(err, context.Canceled) {
		t.Fatal("cancellation was lost", err)
	}
	now := time.Now()
	next := testClaudeTicket("next", now.Add(2*claudeWindowStartTimeout))
	if _, err := prepareClaudeWindow(root, next, program, now); !errors.Is(err, claudeWindowBusy) {
		t.Fatal("uncertain open released its ticket immediately:", err)
	}
	if _, err := prepareClaudeWindow(root, next, program, next.Until.Add(-claudeWindowStartTimeout)); err != nil {
		t.Fatal("uncertain open is not recoverable:", err)
	}
}

func TestClaudeWindowLockSurvivesHelperDeathOnlyWhileCLIIsAlive(t *testing.T) {
	const mode = "CREW_OFFLINE_CLAUDE_LOCK_ROOT"
	if root := os.Getenv(mode); root != "" {
		_, lock, err := claimClaudeWindow(root, testClaudeNative, "initial", time.Now())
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
	if _, err := prepareClaudeWindow(root, testClaudeTicket("initial", now), program, now); err != nil {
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
	if _, err := prepareClaudeWindow(root, next, program, time.Now()); !errors.Is(err, claudeWindowBusy) {
		t.Fatal("surviving CLI lost its lock:", err)
	}
	if err := child.Kill(); err != nil {
		t.Fatal(err)
	}
	for {
		_, err := prepareClaudeWindow(root, next, program, time.Now())
		if err == nil {
			break
		}
		if !errors.Is(err, claudeWindowBusy) || ctx.Err() != nil {
			t.Fatal("dead window retained its lock:", err)
		}
		time.Sleep(10 * time.Millisecond)
	}
}
