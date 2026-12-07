package native

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"slices"

	"crew.local/runtime/execution"
)

func checkCodexTerminalResume(ctx context.Context, id string, snap execution.Snapshot) error {
	r := snap.Request
	if r.ProviderRef != "" {
		return errors.New("终端入口仅支持默认本机订阅的 Codex 会话")
	}
	exited := slices.ContainsFunc(snap.Events, func(e execution.Event) bool {
		return e.Source == "host" && e.Type == "delivered"
	})
	if snap.State != "delivered" || !exited {
		return errors.New("Crew 尚未确认此 Codex 执行已成功退出，暂不能重开")
	}
	home := os.Getenv("CODEX_HOME")
	if home == "" {
		user, err := os.UserHomeDir()
		if err != nil || !filepath.IsAbs(user) {
			return nativeHistoryUnavailable
		}
		home = filepath.Join(user, ".codex")
	}
	if !filepath.IsAbs(home) || (runtime.GOOS == "windows" && !windowsDrivePath(home)) || !nativeThreadID.MatchString(id) || !codexHistoryMatches(home, id, r.Workspace) {
		return nativeHistoryUnavailable
	}
	scope, err := execution.NativeProfileScope("codex", r.Executable, r.Fingerprint)
	if err != nil || scope != r.ProviderScope || !matchesNativeProgram(r) {
		return errors.New("此终端的 Codex CLI 安装或配置与原会话不符")
	}
	return checkCodexLogin(ctx, r.Executable, r.Workspace)
}
