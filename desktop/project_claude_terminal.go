package main

import (
	"bufio"
	"context"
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
	return launchClaudeWindow(ctx, root, b, program, func(ctx context.Context, script string) error {
		out, err := exec.CommandContext(ctx, "/usr/bin/open", "-b", "com.apple.Terminal", script).CombinedOutput()
		if err != nil {
			return fmt.Errorf("macOS Terminal 未接受打开请求 (%w) %s", err, strings.TrimSpace(string(out)))
		}
		return nil
	})
}

func launchClaudeWindow(ctx context.Context, root string, b domain.SessionBinding, program string, open func(context.Context, string) error) error {
	dir := claudeWindowDir(root, b.NativeID)
	if err := os.MkdirAll(filepath.Dir(dir), 0700); err != nil {
		return err
	}
	if err := os.Mkdir(dir, 0700); err != nil {
		if errors.Is(err, os.ErrExist) {
			return errors.New("Crew 已为此 Claude 会话打开终端或正在打开，请查看该窗口")
		}
		return err
	}
	script := filepath.Join(dir, "resume.command")
	args := []string{program, claudeWindowCommand, root, b.ProjectID, b.EmployeeID, b.ExecutionID, b.SessionID, b.NativeID}
	for i, arg := range args {
		args[i] = shellArg(arg)
	}
	if err := os.WriteFile(script, []byte("#!/bin/sh\nexec "+strings.Join(args, " ")+"\n"), 0700); err != nil {
		_ = os.Remove(dir)
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	if err := open(ctx, script); err != nil {
		// A timeout can mean LaunchServices has delivered the request but hasn't
		// acknowledged it. Leave the claim for the terminal helper in that case.
		if ctx.Err() == nil {
			_ = os.Remove(script)
			_ = os.Remove(dir)
		}
		return err
	}
	return nil
}

func runClaudeWindow(args []string) error {
	if runtime.GOOS != "darwin" || len(args) != 6 || !filepath.IsAbs(args[0]) || !nativeThreadID.MatchString(args[5]) {
		return nativeUnsupported
	}
	ctx := context.Background()
	root, project, employee, run, session, native := args[0], args[1], args[2], args[3], args[4], args[5]
	dir := claudeWindowDir(root, native)
	active := filepath.Join(dir, "active")
	lock, err := os.OpenFile(active, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	_ = lock.Close()
	defer func() {
		_ = os.Remove(filepath.Join(dir, "resume.command"))
		_ = os.Remove(active)
		_ = os.Remove(dir)
	}()
	// Terminal sends these signals to the foreground group. Let Claude receive
	// them while the wrapper keeps the claim until the child has exited.
	notifications := make(chan os.Signal, 1)
	signal.Notify(notifications, syscall.SIGHUP, os.Interrupt, syscall.SIGTERM)
	defer signal.Stop(notifications)
	s, err := domain.Open(root)
	if err != nil {
		return err
	}
	b, snap, err := projectNativeTarget(ctx, s, root, project, employee, run, session)
	_ = s.Close()
	if err != nil || b.Harness != "claude" || b.NativeID != native {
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
	return claudeResumeCommand(r, native).Run()
}

func claudeResumeCommand(r execution.Request, id string) *exec.Cmd {
	cmd := exec.Command(r.Executable, "--resume", id)
	cmd.Dir = r.Workspace
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
	return cmd
}
