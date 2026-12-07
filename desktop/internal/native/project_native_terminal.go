package native

import (
	"bufio"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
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

const (
	claudeWindowCommand      = "project-claude-window"
	codexWindowCommand       = "project-codex-window"
	antigravityWindowCommand = "project-antigravity-window"
)

// HandleWindowCommand runs the platform helper for a native session window.
func HandleWindowCommand(args []string) (bool, error) {
	if len(args) == 0 {
		return false, nil
	}
	windowCommands := map[string]string{
		claudeWindowCommand:      "claude",
		codexWindowCommand:       "codex",
		antigravityWindowCommand: "antigravity",
	}
	harness := windowCommands[args[0]]
	if harness == "" {
		return false, nil
	}
	return true, runNativeWindowHelper(harness, args[1:])
}

var claudeHistoryUnavailable = errors.New("找不到与该执行和工作区匹配的 Claude Code 本机会话")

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
	if !nativeThreadID.MatchString(id) || !filepath.IsAbs(home) || (runtime.GOOS == "windows" && !windowsDrivePath(home)) || !claudeTranscriptMatches(home, id, snap.Request.Workspace) {
		return claudeHistoryUnavailable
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

func nativeWindowDir(root, harness, id string) string {
	return filepath.Join(root, "crew-v1", "native-windows", harness+"-"+id)
}

func openNativeTerminal(ctx context.Context, root string, b domain.SessionBinding, antigravityHome string) error {
	program, err := os.Executable()
	if err != nil {
		return err
	}
	if runtime.GOOS == "linux" {
		return openLinuxNativeTerminal(ctx, root, b, program)
	}
	if runtime.GOOS == "windows" {
		return openWindowsNativeTerminal(ctx, root, b, program)
	}
	return launchNativeWindow(ctx, root, b, program, antigravityHome, func(ctx context.Context, script string, _ nativeWindowTicket) error {
		out, err := exec.CommandContext(ctx, "/usr/bin/open", "-b", "com.apple.Terminal", script).CombinedOutput()
		if err != nil {
			return fmt.Errorf("macOS Terminal 未接受打开请求 (%w) %s", err, strings.TrimSpace(string(out)))
		}
		return nil
	})
}

const nativeWindowStartTimeout = 20 * time.Second

type nativeWindowTicket struct {
	Nonce           string
	Until           time.Time
	Binding         domain.SessionBinding
	AntigravityHome string `json:",omitempty"`
}

var nativeWindowBusy = errors.New("Crew 已为此会话打开终端或正在打开，请查看该窗口")
var nativeWindowExpired = errors.New("此打开请求已失效，请从 Crew 重新打开原会话")

func launchNativeWindow(ctx context.Context, root string, b domain.SessionBinding, program, antigravityHome string, open func(context.Context, string, nativeWindowTicket) error) error {
	now := time.Now()
	ticket := nativeWindowTicket{Nonce: rand.Text(), Until: now.Add(nativeWindowStartTimeout), Binding: b, AntigravityHome: antigravityHome}
	if runtime.GOOS == "windows" {
		if callerDeadline, ok := ctx.Deadline(); ok && callerDeadline.Before(ticket.Until) {
			ticket.Until = callerDeadline
		}
	}
	script, err := prepareNativeWindow(root, ticket, program, now)
	if err != nil {
		if runtime.GOOS == "windows" && !errors.Is(err, nativeWindowBusy) {
			return windowsWindowFailures[windowsWindowTicket]
		}
		return err
	}
	deadline := time.Now().Add(5 * time.Second)
	if runtime.GOOS == "windows" {
		deadline = ticket.Until
	}
	ctx, cancel := context.WithDeadline(ctx, deadline)
	defer cancel()
	if err := open(ctx, script, ticket); err != nil {
		// POSIX terminal launchers can receive a request despite a timeout.
		// A Windows helper needs acceptance on its private pipe to keep the CLI.
		if runtime.GOOS == "windows" || ctx.Err() == nil {
			cancelNativeWindow(root, ticket)
		}
		return err
	}
	return nil
}

func prepareNativeWindow(root string, ticket nativeWindowTicket, program string, now time.Time) (string, error) {
	dir := nativeWindowDir(root, ticket.Binding.Harness, ticket.Binding.NativeID)
	lock, err := lockNativeWindow(dir)
	if err != nil {
		return "", err
	}
	defer lock.Close()
	path := filepath.Join(dir, "pending.json")
	var pending nativeWindowTicket
	switch err := control.Read(path, &pending); {
	case err == nil:
		if now.Before(pending.Until) {
			return "", nativeWindowBusy
		}
		if control.ValidID(pending.Nonce) {
			_ = os.Remove(nativeWindowScript(dir, pending.Nonce))
		}
	case !errors.Is(err, os.ErrNotExist):
		return "", err
	}
	var script string
	if program != "" {
		// macOS Terminal opens a command file. Linux terminals receive argv directly.
		script = nativeWindowScript(dir, ticket.Nonce)
		args := nativeWindowArgs(program, root, ticket)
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

func nativeWindowArgs(program, root string, ticket nativeWindowTicket) []string {
	command := claudeWindowCommand
	switch ticket.Binding.Harness {
	case "codex":
		command = codexWindowCommand
	case "antigravity":
		command = antigravityWindowCommand
	}
	return []string{program, command, root, ticket.Binding.NativeID, ticket.Nonce}
}

func nativeWindowScript(dir, nonce string) string {
	return filepath.Join(dir, "resume-"+nonce+".command")
}

func cancelNativeWindow(root string, ticket nativeWindowTicket) {
	dir := nativeWindowDir(root, ticket.Binding.Harness, ticket.Binding.NativeID)
	lock, err := lockNativeWindow(dir)
	if err != nil {
		return
	}
	defer lock.Close()
	path := filepath.Join(dir, "pending.json")
	var pending nativeWindowTicket
	if control.Read(path, &pending) == nil && pending.Nonce == ticket.Nonce {
		_ = os.Remove(path)
		_ = os.Remove(nativeWindowScript(dir, ticket.Nonce))
	}
}

// claimNativeWindow consumes exactly one ticket and retains the kernel lock for
// the window's lifetime. An expired script cannot adopt a later ticket.
func claimNativeWindow(root, harness, native, nonce string, now time.Time) (nativeWindowTicket, *os.File, error) {
	dir := nativeWindowDir(root, harness, native)
	lock, err := lockNativeWindow(dir)
	if err != nil {
		return nativeWindowTicket{}, nil, err
	}
	path := filepath.Join(dir, "pending.json")
	var ticket nativeWindowTicket
	if err := control.Read(path, &ticket); err != nil || ticket.Nonce != nonce ||
		ticket.Binding.Harness != harness || ticket.Binding.NativeID != native || !now.Before(ticket.Until) {
		_ = lock.Close()
		return nativeWindowTicket{}, nil, nativeWindowExpired
	}
	if err := os.Remove(path); err != nil {
		_ = lock.Close()
		return nativeWindowTicket{}, nil, err
	}
	_ = os.Remove(nativeWindowScript(dir, nonce))
	return ticket, lock, nil
}

func runNativeWindow(harness string, args []string) error {
	return runNativeWindowWithStartup(harness, args, nil)
}

func runNativeWindowWithStartup(harness string, args []string, startup *windowsNativeStartup) (result error) {
	stage := windowsWindowTicket
	if startup != nil {
		defer startup.close()
		defer func() {
			if result != nil && !startup.reported {
				_ = startup.report(stage)
			}
		}()
	}
	if (runtime.GOOS != "darwin" && runtime.GOOS != "linux" && runtime.GOOS != "windows") || (harness == "codex" && runtime.GOOS == "darwin") || len(args) != 3 || !filepath.IsAbs(args[0]) ||
		!nativeThreadID.MatchString(args[1]) || !control.ValidID(args[2]) {
		return nativeUnsupported
	}
	ctx := context.Background()
	root, native, nonce := args[0], args[1], args[2]
	ticket, lock, err := claimNativeWindow(root, harness, native, nonce, time.Now())
	if err != nil {
		if errors.Is(err, nativeWindowBusy) {
			stage = windowsWindowBusy
		}
		return err
	}
	defer lock.Close()
	if startup != nil {
		var cancel context.CancelFunc
		ctx, cancel = context.WithDeadline(ctx, ticket.Until)
		defer cancel()
	}
	// Terminal sends these signals to the foreground group. Let the CLI receive
	// them while the wrapper keeps the claim until the child has exited.
	notifications := make(chan os.Signal, 1)
	signal.Notify(notifications, syscall.SIGHUP, os.Interrupt, syscall.SIGTERM)
	defer signal.Stop(notifications)
	stage = windowsWindowBinding
	s, err := domain.Open(root)
	if err != nil {
		return err
	}
	target := ticket.Binding
	b, snap, err := projectNativeTarget(ctx, s, root, target.ProjectID, target.EmployeeID, target.ExecutionID, target.SessionID)
	_ = s.Close()
	if err != nil || b != target {
		return nativeUnbound
	}
	if (ticket.AntigravityHome != "") != (runtime.GOOS == "darwin" && harness == "antigravity") {
		return nativeUnbound
	}
	if runtime.GOOS == "windows" {
		stage = windowsWindowTarget
		if err := checkWindowsNativeTarget(snap.Request); err != nil {
			return err
		}
	}
	stage = windowsWindowConsole
	if err := initNativeWindowConsole(); err != nil {
		return err
	}
	cmd, err := nativeResumeCommand(ctx, b, snap, ticket.AntigravityHome)
	if ctx.Err() != nil {
		stage = windowsWindowExpired
		return windowsWindowTimeout
	}
	if err != nil {
		switch {
		case errors.Is(err, nativeHistoryUnavailable), errors.Is(err, antigravityHistoryUnavailable), errors.Is(err, claudeHistoryUnavailable):
			stage = windowsWindowHistory
		case errors.Is(err, antigravitySessionActive):
			stage = windowsWindowBusy
		default:
			stage = windowsWindowProfile
		}
		return err
	}
	stage = windowsWindowCLI
	var accept func() error
	if startup != nil {
		accept = startup.accept
	}
	return runNativeWindowCLI(cmd, lock, accept)
}

func nativeResumeCommand(ctx context.Context, b domain.SessionBinding, snap execution.Snapshot, antigravityHome string) (*exec.Cmd, error) {
	r := snap.Request
	switch b.Harness {
	case "antigravity":
		if err := checkAntigravityResume(ctx, b.NativeID, snap, antigravityHome); err != nil {
			return nil, err
		}
		cmd := interactiveResume(r, "--conversation", b.NativeID)
		setAntigravityHome(cmd, antigravityHome)
		return cmd, nil
	case "codex":
		if err := checkCodexTerminalResume(ctx, b.NativeID, snap); err != nil {
			return nil, err
		}
		// Keep the original subscription provider and prevent resume hooks or
		// ongoing goals from initiating work before the user enters a message.
		return interactiveResume(r, "resume", "-c", codexOpenAIProvider, "--disable", "hooks", "--disable", "goals", b.NativeID), nil
	}
	if err := checkClaudeHistory(b.NativeID, snap); err != nil {
		return nil, err
	}
	// Terminal inherits its own environment. Verify the historical route there.
	if err := execution.CheckClaudeResumeRoute(ctx, r); err != nil {
		return nil, errors.New("此终端的 Claude Code 安装或配置与原会话不符")
	}
	return interactiveResume(r, "--resume", b.NativeID), nil
}

func interactiveResume(r execution.Request, args ...string) *exec.Cmd {
	cmd := exec.Command(r.Executable, args...)
	cmd.Dir = r.Workspace
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
	return cmd
}

func matchesNativeProgram(r execution.Request) bool {
	st, err := os.Stat(r.Executable)
	if err != nil || !st.Mode().IsRegular() || (runtime.GOOS != "windows" && st.Mode().Perm()&0111 == 0) {
		return false
	}
	f, err := os.Open(r.Executable)
	if err != nil {
		return false
	}
	defer f.Close()
	actual, err := f.Stat()
	if err != nil || !os.SameFile(st, actual) {
		return false
	}
	h := sha256.New()
	_, err = io.Copy(h, f)
	return err == nil && fmt.Sprintf("%x", h.Sum(nil)) == r.Fingerprint
}
