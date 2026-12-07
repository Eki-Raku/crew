package native

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"time"

	"crew.local/runtime/domain"
	"crew.local/runtime/execution"
	"crew.local/runtime/projectrun"
)

var nativeThreadID = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

var (
	nativeUnbound            = errors.New("无法确认该员工执行绑定的原生会话")
	nativeUnsupported        = errors.New("当前平台或上游没有可核实的原生会话入口")
	nativeHistoryUnavailable = errors.New("找不到与该执行和工作区匹配的本机 Codex 会话")
)

// CheckProjectSessionPlatform rejects unsupported systems before the caller opens its store.
func CheckProjectSessionPlatform() error {
	return checkProjectSessionPlatform(runtime.GOOS)
}

func checkProjectSessionPlatform(platform string) error {
	if platform != "darwin" && platform != "linux" && platform != "windows" {
		return nativeUnsupported
	}
	return nil
}

// OpenProjectSession opens only the native identity bound to the requested run.
func OpenProjectSession(ctx context.Context, store *domain.Store, root, project, employee, run, session string, confirmClosed bool) error {
	return openProjectNativeSession(ctx, store, root, project, employee, run, session, confirmClosed, runtime.GOOS, openCodexThread, openNativeTerminal)
}

func openProjectNativeSession(ctx context.Context, store *domain.Store, root, project, employee, run, session string, confirmClosed bool, platform string, openCodex func(context.Context, string) error, openTerminal func(context.Context, string, domain.SessionBinding, string) error) error {
	if err := checkProjectSessionPlatform(platform); err != nil {
		return err
	}
	b, snap, err := projectNativeTarget(ctx, store, root, project, employee, run, session)
	if err != nil {
		return err
	}
	r := snap.Request
	if platform == "windows" {
		if !confirmClosed {
			return errors.New("请确认原会话的终端窗口已关闭")
		}
		if err := checkWindowsNativeTarget(r); err != nil {
			return err
		}
	}
	switch b.Harness {
	case "antigravity":
		if !confirmClosed {
			return errors.New("请确认 Antigravity 原窗口已关闭")
		}
		var home string
		if platform == "darwin" {
			// LaunchServices opens Terminal with its own environment.
			home, err = os.UserHomeDir()
			if err != nil || !filepath.IsAbs(home) {
				return antigravityHistoryUnavailable
			}
		}
		if err := checkAntigravityResume(ctx, b.NativeID, snap, home); err != nil {
			return err
		}
		return openTerminal(ctx, root, b, home)
	case "claude":
		if !confirmClosed {
			return errors.New("请确认 Claude Code 原窗口已关闭")
		}
		if err := checkClaudeHistory(b.NativeID, snap); err != nil {
			return err
		}
		return openTerminal(ctx, root, b, "")
	case "codex":
		if platform != "darwin" {
			if !confirmClosed {
				return errors.New("请确认 Codex 原窗口已关闭")
			}
			if err := checkCodexTerminalResume(ctx, b.NativeID, snap); err != nil {
				return err
			}
			return openTerminal(ctx, root, b, "")
		}
		if r.ProviderRef != "" {
			return errors.New("ChatGPT 桌面应用入口仅支持默认本机订阅的 Codex 会话")
		}
		home, err := os.UserHomeDir()
		if err != nil || !filepath.IsAbs(home) {
			return nativeHistoryUnavailable
		}
		codexHome := filepath.Join(home, ".codex")
		if configured := os.Getenv("CODEX_HOME"); configured != "" && filepath.Clean(configured) != codexHome {
			return errors.New("ChatGPT 桌面应用入口无法核实自定义 CODEX_HOME 的会话")
		}
		scope, err := execution.NativeProfileScope("codex", r.Executable, r.Fingerprint)
		if err != nil || scope != b.ProviderScope || !codexHistoryMatches(codexHome, b.NativeID, r.Workspace) {
			return nativeHistoryUnavailable
		}
		return openCodex(ctx, b.NativeID)
	default:
		return nativeUnsupported
	}
}

func projectNativeTarget(ctx context.Context, store *domain.Store, root, project, employee, run, session string) (domain.SessionBinding, execution.Snapshot, error) {
	b, err := store.BoundSession(ctx, project, employee, run, session)
	if err != nil {
		return b, execution.Snapshot{}, nativeUnbound
	}
	if !slices.Contains([]string{"codex", "claude", "antigravity"}, b.Harness) || b.RunnerID != "local-project-runner" {
		return b, execution.Snapshot{}, nativeUnsupported
	}
	intent, err := store.ExecutionIntent(ctx, project, run)
	if err != nil {
		return b, execution.Snapshot{}, nativeUnbound
	}
	snap, err := projectrun.ObserveJournal(root, project, run)
	if err != nil {
		return b, snap, nativeUnbound
	}
	return b, snap, verifyNativeTarget(b, intent, snap)
}

func verifyNativeTarget(b domain.SessionBinding, in domain.DispatchIntent, snap execution.Snapshot) error {
	r := snap.Request
	if !nativeThreadID.MatchString(b.NativeID) || snap.Session != b.NativeID ||
		slices.Contains([]string{"partial_journal", "session_mismatch", "resume_identity_mismatch"}, snap.FailureCode) ||
		in.ProjectID != b.ProjectID || in.EmployeeID != b.EmployeeID || in.ExecutionID != b.ExecutionID ||
		r.Managed == nil || !r.Managed.Intent || r.Managed.Session != b.SessionID ||
		r.Managed.Employee != b.EmployeeID || r.Managed.Project != b.ProjectID || r.Run != b.ExecutionID ||
		r.RunnerID != b.RunnerID || r.Harness != b.Harness || in.Harness != b.Harness ||
		r.ProviderScope != b.ProviderScope || in.Binding.ProviderScope != b.ProviderScope ||
		r.ChannelID != in.ChannelID || r.ChannelRevision != in.Binding.Revision || r.Model != in.Model ||
		r.Executable != in.Binding.ExecutablePath || r.Fingerprint != in.Binding.Fingerprint ||
		r.ExecutableVersion != in.Binding.ExecutableVersion ||
		!filepath.IsAbs(r.Workspace) || r.Workspace != in.WorkspaceRoot {
		return nativeUnbound
	}
	bound, err := execution.ApplyBinding(r, in.Binding)
	if err != nil || bound.ProviderRef != r.ProviderRef {
		return nativeUnbound
	}
	return nil
}

// Only the first record identifies the local thread. Read no conversation turns.
func codexHistoryMatches(home, id, workspace string) bool {
	paths, err := filepath.Glob(filepath.Join(home, "sessions", "*", "*", "*", "rollout-*-"+id+".jsonl"))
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
	var meta struct {
		Type    string
		Payload struct {
			ID, Cwd  string
			Provider string `json:"model_provider"`
		}
	}
	scanner := bufio.NewScanner(f)
	scanner.Buffer(make([]byte, 8192), 1<<20)
	if !scanner.Scan() || json.Unmarshal(scanner.Bytes(), &meta) != nil ||
		meta.Type != "session_meta" || meta.Payload.ID != id || meta.Payload.Provider != "openai" || !filepath.IsAbs(meta.Payload.Cwd) {
		return false
	}
	actual, err := os.Stat(meta.Payload.Cwd)
	if err != nil {
		return false
	}
	expected, err := os.Stat(workspace)
	return err == nil && expected.IsDir() && os.SameFile(actual, expected)
}

func openCodexThread(ctx context.Context, id string) error {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	err := exec.CommandContext(ctx, "/usr/bin/open", "-b", "com.openai.codex", "codex://threads/"+id).Run()
	if err != nil {
		return errors.New("macOS 未能打开 Codex 会话。请确认已安装支持会话链接的 ChatGPT 桌面端")
	}
	return nil
}
