package native

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"crew.local/runtime/execution"
)

// CanResumeTask checks whether the legacy Codex CLI exposes an interactive resume command.
func CanResumeTask(bin string) bool {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	help, err := exec.CommandContext(ctx, bin, "resume", "--help").Output()
	return err == nil && strings.Contains(string(help), "SESSION_ID")
}

func shellArg(s string) string { return "'" + strings.ReplaceAll(s, "'", "'\"'\"'") + "'" }

// OpenTaskTerminal opens the legacy task's bound session in macOS Terminal.
func OpenTaskTerminal(root string, snap execution.Snapshot) error {
	script, err := os.CreateTemp(root, "resume-*.command")
	if err != nil {
		return err
	}
	// Terminal opens the file asynchronously. The script removes itself on launch.
	body := "#!/bin/sh\nrm -f -- \"$0\"\ncd " + shellArg(snap.Request.Workspace) + " || exit 1\nexec " + shellArg(snap.Request.Executable) + " resume " + shellArg(snap.Session) + "\n"
	_, err = script.WriteString(body)
	if err == nil {
		err = script.Chmod(0700)
	}
	if closeErr := script.Close(); err == nil {
		err = closeErr
	}
	if err == nil {
		err = exec.Command("/usr/bin/open", "-a", "Terminal", filepath.Clean(script.Name())).Run()
	}
	if err != nil {
		os.Remove(script.Name())
	}
	return err
}
