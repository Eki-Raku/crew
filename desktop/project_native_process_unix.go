//go:build !windows

package main

import (
	"context"
	"os"
	"os/exec"

	"crew.local/runtime/domain"
)

func openWindowsNativeTerminal(context.Context, string, domain.SessionBinding, string) error {
	return nativeUnsupported
}

func initNativeWindowConsole() error { return nil }

func hideNativeProbe(*exec.Cmd) {}

func runNativeWindowCLI(cmd *exec.Cmd, lock *os.File) error {
	cmd.ExtraFiles = []*os.File{lock}
	return cmd.Run()
}
