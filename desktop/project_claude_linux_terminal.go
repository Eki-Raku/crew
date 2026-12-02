package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"time"

	"crew.local/runtime/domain"
)

func openLinuxClaudeTerminal(ctx context.Context, root string, b domain.SessionBinding, program string) error {
	terminal, err := linuxTerminal(os.Getenv("DISPLAY"), exec.LookPath)
	if err != nil {
		return err
	}
	return launchClaudeWindow(ctx, root, b, "", func(ctx context.Context, _ string, ticket claudeWindowTicket) error {
		return startLinuxTerminal(ctx, terminal, claudeWindowArgs(program, root, ticket))
	})
}

func linuxTerminal(display string, lookPath func(string) (string, error)) (string, error) {
	if display == "" {
		return "", errors.New("当前没有可用的 Linux 图形显示。请在带 X11 或 XWayland 的桌面中打开 Crew")
	}
	// Debian's x-terminal-emulator contract and xterm both take an argv after -e.
	for _, name := range []string{"x-terminal-emulator", "xterm"} {
		if path, err := lookPath(name); err == nil && filepath.IsAbs(path) {
			return path, nil
		}
	}
	return "", errors.New("找不到受支持的 Linux 图形终端。请安装 xterm，或配置系统的 x-terminal-emulator")
}

func startLinuxTerminal(ctx context.Context, program string, helper []string) error {
	// The terminal must be able to outlive this launch request and the Crew window.
	// Use direct argv to preserve paths containing spaces and shell metacharacters.
	cmd := exec.Command(program, append([]string{"-e"}, helper...)...)
	cmd.Stderr = os.Stderr
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("无法启动 Linux 图形终端：%w", err)
	}
	exited := make(chan error, 1)
	go func() { exited <- cmd.Wait() }()
	timer := time.NewTimer(350 * time.Millisecond)
	defer timer.Stop()
	select {
	case err := <-exited:
		if err != nil {
			return fmt.Errorf("Linux 图形终端启动失败。请检查 X11 或 XWayland 显示是否可用：%w", err)
		}
		// Some terminal launchers exit after handing the request to a server.
		return nil
	case <-timer.C:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}
