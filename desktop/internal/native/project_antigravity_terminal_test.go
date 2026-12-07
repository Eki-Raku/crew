package native

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/url"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"testing"
	"time"

	"crew.local/runtime/control"
	"crew.local/runtime/domain"
	"crew.local/runtime/execution"
)

const antigravityFixture = `#!/bin/sh
[ "$PWD" -ef "$CREW_AGY_FIXTURE_CWD" ] || exit 90
[ "$HOME" = "$CREW_AGY_FIXTURE_HOME" ] || exit 93
if [ "$#" = 4 ] && [ "$1" = conversations ] && [ "$2" = list ] && [ "$3" = --limit ] && [ "$4" = 0 ]; then
  [ "$CREW_AGY_FIXTURE_STATUS" = missing ] && exit 0
  printf 'ID                                    SIZE      MODIFIED          STATUS  TITLE\n'
  printf '%s  448.0 KB  2026-12-03 08:20  %s    private-title-fixture\n' "$CREW_AGY_FIXTURE_ID" "$CREW_AGY_FIXTURE_STATUS"
  if [ -n "$CREW_AGY_FIXTURE_PIPE" ]; then
    (
      while [ ! -f "$CREW_AGY_FIXTURE_PIPE.release" ]; do /bin/sleep .02; done
      : > "$CREW_AGY_FIXTURE_PIPE.closed"
    ) &
    : > "$CREW_AGY_FIXTURE_PIPE.ready"
    /bin/sleep .50
  fi
  exit 0
fi
[ "$#" = 2 ] && [ "$1" = --conversation ] && [ "$2" = "$CREW_AGY_FIXTURE_ID" ] || exit 91
printf '%s\n' "$2" >> "$CREW_AGY_FIXTURE_LAUNCHES"
if IFS= read -r line || [ -n "$line" ]; then exit 92; fi
`

func TestRunAntigravityWindowFixture(t *testing.T) {
	if len(os.Args) < 4 || os.Args[len(os.Args)-4] != antigravityWindowCommand {
		return
	}
	args := os.Args[len(os.Args)-3:]
	if os.Getenv("CREW_AGY_FIXTURE_STARTUP") == "1" {
		// POSIX test hosts otherwise exit on a write to the closed receipt pipe.
		signal.Ignore(syscall.SIGPIPE)
		startup := &windowsNativeStartup{nonce: args[2], ack: os.Stdin, receipt: os.Stdout}
		_ = runNativeWindowWithStartup("antigravity", args, startup)
		return
	}
	if err := runNativeWindow("antigravity", args); err != nil {
		t.Fatal(err)
	}
}

func verifyAntigravityNativeWindow(t *testing.T, store *domain.Store, orgRoot, home, runDir string, request execution.Request, project, employee, run, session, id string) {
	t.Helper()
	cwd := request.Workspace
	launches := filepath.Join(home, "launches")
	t.Setenv("CREW_AGY_FIXTURE_ID", id)
	t.Setenv("CREW_AGY_FIXTURE_CWD", cwd)
	t.Setenv("CREW_AGY_FIXTURE_HOME", home)
	t.Setenv("CREW_AGY_FIXTURE_LAUNCHES", launches)
	t.Setenv("CREW_AGY_FIXTURE_STATUS", "idle")
	dbDir := filepath.Join(home, ".gemini", "antigravity-cli")
	dbFile := filepath.Join(dbDir, "conversations", id+".db")
	if err := os.MkdirAll(filepath.Dir(dbFile), 0700); err != nil {
		t.Fatal(err)
	}
	summary := filepath.Join(dbDir, "conversation_summaries.db")
	sqliteFixture(t, summary, "CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, workspace_uris TEXT)")
	setWorkspace := func(path string) {
		u := url.URL{Scheme: "file", Path: path}
		raw, err := json.Marshal([]string{u.String()})
		if err != nil {
			t.Fatal(err)
		}
		sqliteFixture(t, summary, "INSERT OR REPLACE INTO conversation_summaries VALUES (?, ?)", id, string(raw))
	}
	setWorkspace(cwd)
	sqliteFixture(t, dbFile, "CREATE TABLE trajectory_meta (cascade_id TEXT)")
	sqliteFixture(t, dbFile, "INSERT INTO trajectory_meta VALUES (?)", id)
	sqliteFixture(t, dbFile, "CREATE TABLE steps (idx INTEGER PRIMARY KEY)")
	sqliteFixture(t, dbFile, "INSERT INTO steps VALUES (0), (1)")

	f, err := os.Create(filepath.Join(runDir, "events.jsonl"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = f.Close() })
	events := json.NewEncoder(f)
	if err := events.Encode(execution.Event{Source: "antigravity.binding", Type: "session.bound", ID: id}); err != nil {
		t.Fatal(err)
	}
	var ticket nativeWindowTicket
	var requests int
	open := func(ctx context.Context, root string, b domain.SessionBinding, resumeHome string) error {
		return launchNativeWindow(ctx, root, b, "/Crew fixture", resumeHome, func(_ context.Context, script string, pending nativeWindowTicket) error {
			content, err := os.ReadFile(script)
			if err != nil || !strings.Contains(string(content), antigravityWindowCommand) {
				t.Fatalf("terminal script did not select Antigravity: %s %v", content, err)
			}
			if b.ProjectID != project || b.EmployeeID != employee || b.ExecutionID != run || b.SessionID != session || b.NativeID != id {
				t.Fatal("terminal launch has the wrong binding", b)
			}
			if pending.AntigravityHome != resumeHome || strings.Contains(string(content), home) {
				t.Fatal("history home wasn't confined to the ticket")
			}
			requests++
			ticket = pending
			return nil
		})
	}
	reopen := func(platform string, confirmed bool) error {
		return openProjectNativeSession(t.Context(), store, orgRoot, project, employee, run, session, confirmed, platform, nil, open)
	}
	if err := reopen("darwin", true); err == nil {
		t.Fatal("running execution was accepted")
	}
	if err := events.Encode(execution.Event{Source: "host", Type: "delivered"}); err != nil {
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(runDir, "delivery.txt"), []byte("fixture"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := reopen("darwin", false); err == nil {
		t.Fatal("unconfirmed click was accepted")
	}
	if err := openProjectNativeSession(t.Context(), store, orgRoot, project, "employee-coordinator", run, session, true, "darwin", nil, open); !errors.Is(err, nativeUnbound) {
		t.Fatal("wrong employee was accepted", err)
	}
	if err := reopen("windows", true); !errors.Is(err, windowsNativeExecutableUnavailable) {
		t.Fatal(err)
	}
	for _, status := range []string{"active", "missing", "unrecognized"} {
		t.Setenv("CREW_AGY_FIXTURE_STATUS", status)
		if err := reopen("darwin", true); err == nil || strings.Contains(err.Error(), "private-title-fixture") {
			t.Fatalf("invalid native status was accepted or leaked: %s %v", status, err)
		}
	}
	t.Setenv("CREW_AGY_FIXTURE_STATUS", "idle")
	originalProfile := os.Getenv("ANTIGRAVITY_HOME")
	t.Setenv("ANTIGRAVITY_HOME", t.TempDir())
	if err := reopen("darwin", true); err == nil {
		t.Fatal("a different local profile was accepted")
	}
	t.Setenv("ANTIGRAVITY_HOME", originalProfile)
	setWorkspace(t.TempDir())
	if err := reopen("darwin", true); !errors.Is(err, antigravityHistoryUnavailable) {
		t.Fatal("wrong original workspace was accepted", err)
	}
	setWorkspace(cwd)
	sqliteFixture(t, dbFile, "UPDATE trajectory_meta SET cascade_id = 'different-conversation'")
	if err := reopen("linux", true); !errors.Is(err, antigravityHistoryUnavailable) {
		t.Fatal("wrong UUID inside the database was accepted", err)
	}
	sqliteFixture(t, dbFile, "UPDATE trajectory_meta SET cascade_id = ?", id)
	sqliteFixture(t, dbFile, "DELETE FROM steps")
	if err := reopen("linux", true); !errors.Is(err, antigravityHistoryUnavailable) {
		t.Fatal("the correct UUID without any conversation steps was accepted", err)
	}
	sqliteFixture(t, dbFile, "INSERT INTO steps VALUES (0), (1)")
	backup := dbFile + ".fixture"
	if err := os.Rename(dbFile, backup); err != nil {
		t.Fatal(err)
	}
	if err := reopen("linux", true); !errors.Is(err, antigravityHistoryUnavailable) {
		t.Fatal("stale index opened a missing conversation", err)
	}
	if err := os.WriteFile(dbFile, []byte("not a database"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := reopen("linux", true); !errors.Is(err, antigravityHistoryUnavailable) {
		t.Fatal("an unreadable conversation was accepted", err)
	}
	if err := os.Rename(backup, dbFile); err != nil {
		t.Fatal(err)
	}
	if requests != 0 {
		t.Fatal("unverified windows requested", requests)
	}
	platform, terminalHome := runtime.GOOS, t.TempDir()
	for i := range 2 {
		if err := reopen(platform, true); err != nil {
			t.Fatal(err)
		}
		if (platform == "darwin" && ticket.AntigravityHome != home) || (platform == "linux" && ticket.AntigravityHome != "") {
			t.Fatal("unexpected home in the terminal ticket")
		}
		if err := reopen(platform, true); !errors.Is(err, nativeWindowBusy) {
			t.Fatal("pending launch was duplicated", err)
		}
		ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
		t.Cleanup(cancel)
		cmd := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestRunAntigravityWindowFixture$", "--",
			antigravityWindowCommand, orgRoot, id, ticket.Nonce)
		if platform == "darwin" {
			cmd.Env = append(cmd.Environ(), "HOME="+terminalHome)
		}
		cmd.Stdout, cmd.Stderr = os.Stdout, os.Stderr
		input, err := cmd.StdinPipe()
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = input.Close() })
		if err := cmd.Start(); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = cmd.Process.Kill() })
		deadline := time.Now().Add(5 * time.Second)
		for {
			log, err := os.ReadFile(launches)
			if err == nil && string(log) == strings.Repeat(id+"\n", i+1) {
				break
			}
			if time.Now().After(deadline) {
				t.Fatalf("CLI did not start: %s, %v", log, err)
			}
			time.Sleep(20 * time.Millisecond)
		}
		if err := reopen(platform, true); !errors.Is(err, nativeWindowBusy) {
			t.Fatal("active window was duplicated", err)
		}
		if err := input.Close(); err != nil {
			t.Fatal(err)
		}
		if err := cmd.Wait(); err != nil {
			t.Fatal(err)
		}
		cancel()
	}
	got, err := os.ReadFile(launches)
	if err != nil || requests != 2 || string(got) != id+"\n"+id+"\n" {
		t.Fatalf("want two launches with the same UUID after the first lock closes: %q %d %v", got, requests, err)
	}
	verifyAntigravityWindowProbeDeadline(t, orgRoot, &ticket, launches, func() error {
		return reopen(platform, true)
	})
	if platform == "darwin" {
		if err := reopen(platform, true); err != nil {
			t.Fatal(err)
		}
		originalXDG := os.Getenv("XDG_CONFIG_HOME")
		t.Setenv("XDG_CONFIG_HOME", t.TempDir())
		if err := runNativeWindow("antigravity", []string{orgRoot, id, ticket.Nonce}); err == nil {
			t.Fatal("terminal helper accepted a conflicting profile setting")
		}
		t.Setenv("XDG_CONFIG_HOME", originalXDG)
	}
	if err := reopen(platform, true); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(dbFile, backup); err != nil {
		t.Fatal(err)
	}
	if err := runNativeWindow("antigravity", []string{orgRoot, id, ticket.Nonce}); !errors.Is(err, antigravityHistoryUnavailable) {
		t.Fatal("terminal helper did not reject history removed after the click", err)
	}
}

func verifyAntigravityWindowProbeDeadline(t *testing.T, root string, ticket *nativeWindowTicket, launches string, reopen func() error) {
	t.Helper()
	if err := reopen(); err != nil {
		t.Fatal(err)
	}
	old := *ticket
	old.Until = time.Now().Add(600 * time.Millisecond)
	dir := nativeWindowDir(root, old.Binding.Harness, old.Binding.NativeID)
	pending := filepath.Join(dir, "pending.json")
	if err := control.Save(pending, old); err != nil {
		t.Fatal(err)
	}
	pipe := filepath.Join(t.TempDir(), "清单 管道")
	t.Cleanup(func() {
		if err := os.WriteFile(pipe+".release", nil, 0600); err != nil {
			t.Error(err)
		}
		if _, err := os.Stat(pipe + ".ready"); err == nil {
			for stop := time.Now().Add(time.Second); time.Now().Before(stop); {
				if _, err := os.Stat(pipe + ".closed"); err == nil {
					return
				}
				time.Sleep(10 * time.Millisecond)
			}
			t.Error("fixture descendant did not exit")
		}
	})
	cmd := func(nonce string) *exec.Cmd {
		return exec.Command(os.Args[0], "-test.run=^TestRunAntigravityWindowFixture$", "--",
			antigravityWindowCommand, root, old.Binding.NativeID, nonce)
	}
	oldHelper := cmd(old.Nonce)
	oldHelper.Env = append(oldHelper.Environ(), "CREW_AGY_FIXTURE_STARTUP=1", "CREW_AGY_FIXTURE_PIPE="+pipe)
	ctx, cancel := context.WithDeadline(context.Background(), old.Until)
	defer cancel()
	reply := make(chan error, 1)
	go func() { reply <- startWindowsNativeHelper(ctx, old.Nonce, oldHelper) }()

	for {
		if _, err := os.Stat(pipe + ".ready"); err == nil {
			break
		}
		if ctx.Err() != nil {
			t.Fatal("old helper did not reach the list probe")
		}
		time.Sleep(10 * time.Millisecond)
	}
	if lock, err := lockNativeWindow(dir); !errors.Is(err, nativeWindowBusy) {
		if lock != nil {
			_ = lock.Close()
		}
		t.Fatalf("old helper did not own the session lock: %v", err)
	}
	if err := <-reply; !errors.Is(err, windowsWindowTimeout) {
		t.Fatalf("old request should time out: %v", err)
	}
	for stop := old.Until.Add(700 * time.Millisecond); ; {
		err := reopen()
		if err == nil {
			break
		}
		if !errors.Is(err, nativeWindowBusy) || time.Now().After(stop) {
			t.Fatalf("old list pipe prevented reopening: %v", err)
		}
		time.Sleep(15 * time.Millisecond)
	}
	if _, err := os.Stat(pipe + ".closed"); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("retry depended on the old descendant exiting")
	}
	if ticket.Nonce == old.Nonce {
		t.Fatal("retry reused the timed-out ticket")
	}
	if _, _, err := claimNativeWindow(root, old.Binding.Harness, old.Binding.NativeID, old.Nonce, time.Now()); !errors.Is(err, nativeWindowExpired) {
		t.Fatalf("old helper could adopt the fresh ticket: %v", err)
	}
	if err := cmd(ticket.Nonce).Run(); err != nil {
		t.Fatal("fresh ticket did not reopen the same session", err)
	}
	if got, err := os.ReadFile(launches); err != nil || string(got) != strings.Repeat(old.Binding.NativeID+"\n", 3) {
		t.Fatalf("expected just one fresh execution after timeout: %q %v", got, err)
	}
	if _, err := os.Stat(pending); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("pending ticket was left after retry")
	}
}

func sqliteFixture(t *testing.T, filename, query string, args ...any) {
	t.Helper()
	u := url.URL{Scheme: "file", Path: filename}
	db, err := sql.Open("sqlite", u.String())
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec(query, args...); err != nil {
		t.Fatal(err)
	}
}
