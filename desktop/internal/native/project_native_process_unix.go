//go:build !windows

package native

import (
	"context"
	"os"
	"os/exec"

	"crew.local/runtime/domain"
)

func openWindowsNativeTerminal(context.Context, string, domain.SessionBinding, string) error {
	return nativeUnsupported
}

func runNativeWindowHelper(harness string, args []string) error {
	return runNativeWindow(harness, args)
}

func initNativeWindowConsole() error { return nil }

func hideNativeProbe(*exec.Cmd) {}

func runNativeWindowCLI(cmd *exec.Cmd, lock *os.File, _ func() error) error {
	cmd.ExtraFiles = []*os.File{lock}
	return cmd.Run()
}
