package main

import (
	"context"
	"fmt"
	"log"
	"os"
	"os/exec"
	"syscall"
	"time"

	"crew.local/runtime/domain"
	"golang.org/x/sys/windows"
)

func openWindowsNativeTerminal(ctx context.Context, root string, b domain.SessionBinding, program string) error {
	if !windowsDrivePath(root) || !windowsDrivePath(program) {
		return nativeUnsupported
	}
	return launchNativeWindow(ctx, root, b, "", "", func(ctx context.Context, _ string, ticket nativeWindowTicket) error {
		args := nativeWindowArgs(program, root, ticket)
		cmd := exec.Command(args[0], args[1:]...)
		// The helper creates its own console after claiming the ticket. It
		// can outlive the workbench and never runs through a command shell.
		cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: windows.CREATE_NO_WINDOW, NoInheritHandles: true}
		if err := cmd.Start(); err != nil {
			return fmt.Errorf("无法启动 Windows 原生会话助手：%w", err)
		}
		exited := make(chan error, 1)
		go func() { exited <- cmd.Wait() }()
		start := time.NewTimer(350 * time.Millisecond)
		defer start.Stop()
		select {
		case err := <-exited:
			if err != nil {
				return fmt.Errorf("Windows 原生会话助手未能打开会话：%w", err)
			}
			return nil
		case <-start.C:
			return nil
		case <-ctx.Done():
			return ctx.Err()
		}
	})
}

var allocNativeConsole = windows.NewLazySystemDLL("kernel32.dll").NewProc("AllocConsole")

func initNativeWindowConsole() error {
	if result, _, err := allocNativeConsole.Call(); result == 0 {
		return fmt.Errorf("无法打开 Windows 控制台：%w", err)
	}
	// Open the new console's devices directly. The GUI helper was started
	// with redirected standard handles, which can survive console attachment.
	in, err := os.OpenFile("CONIN$", os.O_RDWR, 0)
	if err != nil {
		return fmt.Errorf("无法连接 Windows 控制台输入：%w", err)
	}
	out, err := os.OpenFile("CONOUT$", os.O_RDWR, 0)
	if err != nil {
		_ = in.Close()
		return fmt.Errorf("无法连接 Windows 控制台输出：%w", err)
	}
	os.Stdin, os.Stdout, os.Stderr = in, out, out
	log.SetOutput(os.Stderr)
	return nil
}

func hideNativeProbe(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: windows.CREATE_NO_WINDOW}
}

func runNativeWindowCLI(cmd *exec.Cmd, lock *os.File) error {
	var inherited windows.Handle
	self := windows.CurrentProcess()
	if err := windows.DuplicateHandle(self, windows.Handle(lock.Fd()), self, &inherited, 0, true, windows.DUPLICATE_SAME_ACCESS); err != nil {
		return err
	}
	cmd.SysProcAttr = &syscall.SysProcAttr{AdditionalInheritedHandles: []syscall.Handle{syscall.Handle(inherited)}}
	err := cmd.Start()
	_ = windows.CloseHandle(inherited)
	if err != nil {
		return err
	}
	return cmd.Wait()
}
