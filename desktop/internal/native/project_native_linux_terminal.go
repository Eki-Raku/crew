package native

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

func openLinuxNativeTerminal(ctx context.Context, root string, b domain.SessionBinding, program string) error {
	terminal, err := linuxTerminal(os.Getenv("DISPLAY"), "/usr/bin")
	if err != nil {
		return err
	}
	return launchNativeWindow(ctx, root, b, "", "", func(ctx context.Context, _ string, ticket nativeWindowTicket) error {
		return startLinuxTerminal(ctx, terminal, nativeWindowArgs(program, root, ticket))
	})
}

func linuxTerminal(display, systemBin string) (string, error) {
	if display == "" {
		return "", errors.New("当前没有可用的 Linux 图形显示。请在带 X11 或 XWayland 的桌面中打开 Crew")
	}
	// Use the system registration, preserving its symlink and invocation name.
	// Debian's x-terminal-emulator and xterm both take an argv after -e.
	for _, name := range []string{"x-terminal-emulator", "xterm"} {
		if path, err := exec.LookPath(filepath.Join(systemBin, name)); err == nil {
			return path, nil
		}
	}
	return "", errors.New("找不到受支持的 Linux 图形终端。请安装 xterm，或配置系统的 x-terminal-emulator")
}

func startLinuxTerminal(ctx context.Context, program string, helper []string) error {
	// The terminal must be able to outlive this launch request and the Crew window.
	// Use direct argv to preserve paths containing spaces and shell metacharacters.
	// Debian alternatives can select a wrapper such as lxterm, which invokes
	// another terminal by name. Give the host a system PATH, then restore the
	// caller's PATH for the Crew helper and the verified Claude program.
	args := []string{"-e", "/usr/bin/env"}
	if path, ok := os.LookupEnv("PATH"); ok {
		args = append(args, "PATH="+path)
	} else {
		args = append(args, "-u", "PATH")
	}
	cmd := exec.Command(program, append(args, helper...)...)
	cmd.Env = append(os.Environ(), "PATH=/usr/bin:/bin")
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
