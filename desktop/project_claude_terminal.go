package main

import (
	"bufio"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"time"

	"crew.local/runtime/control"
	"crew.local/runtime/domain"
	"crew.local/runtime/execution"
)

const claudeWindowCommand = "project-claude-window"

func checkClaudeHistory(id string, snap execution.Snapshot) error {
	var exited bool
	for _, event := range snap.Events {
		if event.Source == "host" && event.Type == "delivered" {
			exited = true
		}
	}
	if !exited || snap.State != "delivered" {
		return errors.New("Crew 尚未确认此 Claude 执行已退出，暂不能重开")
	}
	home := os.Getenv("CLAUDE_CONFIG_DIR")
	if home == "" {
		user, err := os.UserHomeDir()
		if err != nil || !filepath.IsAbs(user) {
			return nativeHistoryUnavailable
		}
		home = filepath.Join(user, ".claude")
	}
	if !nativeThreadID.MatchString(id) || !filepath.IsAbs(home) || !claudeTranscriptMatches(home, id, snap.Request.Workspace) {
		return errors.New("找不到与该执行和工作区匹配的 Claude Code 本机会话")
	}
	return nil
}

func claudeTranscriptMatches(home, id, workspace string) bool {
	paths, err := filepath.Glob(filepath.Join(home, "projects", "*", id+".jsonl"))
	if err != nil || len(paths) != 1 {
		return false
	}
	info, err := os.Lstat(paths[0])
	if err != nil || !info.Mode().IsRegular() {
		return false
	}
	f, err := os.Open(paths[0])
	if err != nil {
		return false
	}
	defer f.Close()
	expected, err := os.Stat(workspace)
	if err != nil || !expected.IsDir() {
		return false
	}
	scanner := bufio.NewScanner(f)
	scanner.Buffer(make([]byte, 8192), 1<<20)
	// A transcript can start with queue or other bookkeeping records lacking cwd.
	for i := 0; i < 32 && scanner.Scan(); i++ {
		var row struct {
			Session string `json:"sessionId"`
			Cwd     string `json:"cwd"`
		}
		if json.Unmarshal(scanner.Bytes(), &row) != nil {
			return false
		}
		if row.Session == "" || row.Cwd == "" {
			continue
		}
		if row.Session != id || !filepath.IsAbs(row.Cwd) {
			return false
		}
		actual, err := os.Stat(row.Cwd)
		return err == nil && os.SameFile(actual, expected)
	}
	return false
}

func claudeWindowDir(root, id string) string {
	return filepath.Join(root, "crew-v1", "native-windows", "claude-"+id)
}

func openClaudeTerminal(ctx context.Context, root string, b domain.SessionBinding) error {
	program, err := os.Executable()
	if err != nil {
		return err
	}
	if runtime.GOOS == "linux" {
		return openLinuxClaudeTerminal(ctx, root, b, program)
	}
	return launchClaudeWindow(ctx, root, b, program, func(ctx context.Context, script string, _ claudeWindowTicket) error {
		out, err := exec.CommandContext(ctx, "/usr/bin/open", "-b", "com.apple.Terminal", script).CombinedOutput()
		if err != nil {
			return fmt.Errorf("macOS Terminal 未接受打开请求 (%w) %s", err, strings.TrimSpace(string(out)))
		}
		return nil
	})
}

const claudeWindowStartTimeout = 20 * time.Second

type claudeWindowTicket struct {
	Nonce   string
	Until   time.Time
	Binding domain.SessionBinding
}

var claudeWindowBusy = errors.New("Crew 已为此 Claude 会话打开终端或正在打开，请查看该窗口")
var claudeWindowExpired = errors.New("此打开请求已失效，请从 Crew 重新打开原会话")

func launchClaudeWindow(ctx context.Context, root string, b domain.SessionBinding, program string, open func(context.Context, string, claudeWindowTicket) error) error {
	now := time.Now()
	ticket := claudeWindowTicket{Nonce: rand.Text(), Until: now.Add(claudeWindowStartTimeout), Binding: b}
	script, err := prepareClaudeWindow(root, ticket, program, now)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	if err := open(ctx, script, ticket); err != nil {
		// The terminal may have received a request despite timing out. The
		// pending ticket remains usable until its deadline in that case.
		if ctx.Err() == nil {
			cancelClaudeWindow(root, ticket)
		}
		return err
	}
	return nil
}

func prepareClaudeWindow(root string, ticket claudeWindowTicket, program string, now time.Time) (string, error) {
	dir := claudeWindowDir(root, ticket.Binding.NativeID)
	lock, err := lockClaudeWindow(dir)
	if err != nil {
		return "", err
	}
	defer lock.Close()
	path := filepath.Join(dir, "pending.json")
	var pending claudeWindowTicket
	switch err := control.Read(path, &pending); {
	case err == nil:
		if now.Before(pending.Until) {
			return "", claudeWindowBusy
		}
		if control.ValidID(pending.Nonce) {
			_ = os.Remove(claudeWindowScript(dir, pending.Nonce))
		}
	case !errors.Is(err, os.ErrNotExist):
		return "", err
	}
	var script string
	if program != "" {
		// macOS Terminal opens a command file. Linux terminals receive argv directly.
		script = claudeWindowScript(dir, ticket.Nonce)
		args := claudeWindowArgs(program, root, ticket)
		for i, arg := range args {
			args[i] = shellArg(arg)
		}
		if err := os.WriteFile(script, []byte("#!/bin/sh\nexec "+strings.Join(args, " ")+"\n"), 0700); err != nil {
			return "", err
		}
	}
	if err := control.Save(path, ticket); err != nil {
		_ = os.Remove(script)
		return "", err
	}
	return script, nil
}

func claudeWindowArgs(program, root string, ticket claudeWindowTicket) []string {
	return []string{program, claudeWindowCommand, root, ticket.Binding.NativeID, ticket.Nonce}
}

func claudeWindowScript(dir, nonce string) string {
	return filepath.Join(dir, "resume-"+nonce+".command")
}

func cancelClaudeWindow(root string, ticket claudeWindowTicket) {
	dir := claudeWindowDir(root, ticket.Binding.NativeID)
	lock, err := lockClaudeWindow(dir)
	if err != nil {
		return
	}
	defer lock.Close()
	path := filepath.Join(dir, "pending.json")
	var pending claudeWindowTicket
	if control.Read(path, &pending) == nil && pending.Nonce == ticket.Nonce {
		_ = os.Remove(path)
		_ = os.Remove(claudeWindowScript(dir, ticket.Nonce))
	}
}

// claimClaudeWindow consumes exactly one ticket and retains the kernel lock for
// the window's lifetime. An expired script cannot adopt a later ticket.
func claimClaudeWindow(root, native, nonce string, now time.Time) (claudeWindowTicket, *os.File, error) {
	dir := claudeWindowDir(root, native)
	lock, err := lockClaudeWindow(dir)
	if err != nil {
		return claudeWindowTicket{}, nil, err
	}
	path := filepath.Join(dir, "pending.json")
	var ticket claudeWindowTicket
	if err := control.Read(path, &ticket); err != nil || ticket.Nonce != nonce ||
		ticket.Binding.NativeID != native || !now.Before(ticket.Until) {
		_ = lock.Close()
		return claudeWindowTicket{}, nil, claudeWindowExpired
	}
	if err := os.Remove(path); err != nil {
		_ = lock.Close()
		return claudeWindowTicket{}, nil, err
	}
	_ = os.Remove(claudeWindowScript(dir, nonce))
	return ticket, lock, nil
}

func runClaudeWindow(args []string) error {
	if (runtime.GOOS != "darwin" && runtime.GOOS != "linux") || len(args) != 3 || !filepath.IsAbs(args[0]) ||
		!nativeThreadID.MatchString(args[1]) || !control.ValidID(args[2]) {
		return nativeUnsupported
	}
	ctx := context.Background()
	root, native, nonce := args[0], args[1], args[2]
	ticket, lock, err := claimClaudeWindow(root, native, nonce, time.Now())
	if err != nil {
		return err
	}
	defer lock.Close()
	// Terminal sends these signals to the foreground group. Let Claude receive
	// them while the wrapper keeps the claim until the child has exited.
	notifications := make(chan os.Signal, 1)
	signal.Notify(notifications, syscall.SIGHUP, os.Interrupt, syscall.SIGTERM)
	defer signal.Stop(notifications)
	s, err := domain.Open(root)
	if err != nil {
		return err
	}
	target := ticket.Binding
	b, snap, err := projectNativeTarget(ctx, s, root, target.ProjectID, target.EmployeeID, target.ExecutionID, target.SessionID)
	_ = s.Close()
	if err != nil || b.Harness != "claude" || b != target {
		return nativeUnbound
	}
	if err := checkClaudeHistory(native, snap); err != nil {
		return err
	}
	r := snap.Request
	// Terminal inherits its own environment. Verify there, immediately before
	// launch, so a different account or gateway is never silently substituted.
	if err := execution.CheckClaudeResumeRoute(ctx, r); err != nil {
		return errors.New("此终端的 Claude Code 安装或配置与原会话不符")
	}
	cmd := claudeResumeCommand(r, native)
	// Inherit the same lock so a surviving Claude process still excludes a
	// second resume if the terminal helper dies before it can reap Claude.
	cmd.ExtraFiles = []*os.File{lock}
	return cmd.Run()
}

func claudeResumeCommand(r execution.Request, id string) *exec.Cmd {
	cmd := exec.Command(r.Executable, "--resume", id)
	cmd.Dir = r.Workspace
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
	return cmd
}
