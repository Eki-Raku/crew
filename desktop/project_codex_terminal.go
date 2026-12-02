package main

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"slices"

	"crew.local/runtime/execution"
)

func checkLinuxCodexResume(ctx context.Context, id string, snap execution.Snapshot) error {
	r := snap.Request
	if r.ProviderRef != "" {
		return errors.New("Linux 终端入口仅支持默认本机订阅的 Codex 会话")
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
	if !filepath.IsAbs(home) || !nativeThreadID.MatchString(id) || !codexHistoryMatches(home, id, r.Workspace) {
		return nativeHistoryUnavailable
	}
	scope, err := execution.NativeProfileScope("codex", r.Executable, r.Fingerprint)
	if err != nil || scope != r.ProviderScope || !matchesCodexProgram(r) {
		return errors.New("此终端的 Codex CLI 安装或配置与原会话不符")
	}
	if err := execution.CheckCodexResumeSubscription(ctx, r.Executable, r.Workspace); err != nil {
		return errors.New("无法确认当前仍使用默认本机 Codex 订阅。请核对原工作区中的 Codex 登录和渠道配置后重试")
	}
	return nil
}

func matchesCodexProgram(r execution.Request) bool {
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
