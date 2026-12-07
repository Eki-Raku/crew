package native

import (
	"context"
	"fmt"
	"log"
	"os"
	"os/exec"
	"syscall"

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
		// The helper creates its own console after claiming the ticket.
		// Its initial stdin and stdout are private to this launch.
		cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: windows.CREATE_NO_WINDOW}
		return startWindowsNativeHelper(ctx, ticket.Nonce, cmd)
	})
}

func runNativeWindowHelper(harness string, args []string) error {
	if len(args) != 3 {
		return nativeUnsupported
	}
	// Keep the inherited handshake pipes before AllocConsole replaces
	// the helper's Go standard files with the real console devices.
	return runNativeWindowWithStartup(harness, args, &windowsNativeStartup{
		nonce: args[2], ack: os.Stdin, receipt: os.Stdout,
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

func runNativeWindowCLI(cmd *exec.Cmd, lock *os.File, accept func() error) error {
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
	return waitWindowsNativeCLI(cmd, accept)
}
