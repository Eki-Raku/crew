//go:build !windows

package execution

import (
	"context"
	"os/exec"
	"time"
)

func runQuotaCommand(_ context.Context, cmd *exec.Cmd, capture bool) ([]byte, error) {
	detach(cmd)
	cmd.Cancel = func() error { return stopGroup(cmd) }
	cmd.WaitDelay = 250 * time.Millisecond
	var out quotaOutput
	if capture {
		cmd.Stdout = &out
	}
	err := cmd.Run()
	return out.Bytes(), err
}
