//go:build !windows

package execution

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"crew.local/runtime/quota"
)

func TestQuotaCommandRunnerKillsFakeProcessGroupOnTimeout(t *testing.T) {
	t.Setenv("CREW_QUOTA_KEYCHAIN", "off")
	dir := t.TempDir()
	program := filepath.Join(dir, "fixture-runner")
	marker := filepath.Join(dir, "orphan")
	const script = `#!/bin/sh
(sleep 1; printf orphan > "$1") &
wait
`
	if err := os.WriteFile(program, []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 100*time.Millisecond)
	defer cancel()
	out, err := (QuotaCommandRunner{}).Run(ctx, quota.Command{
		Program: program, Dir: dir, Env: []string{"HOME=" + dir, "PATH=/usr/bin:/bin"},
		Args: []string{marker}, Capture: true,
	})
	clear(out)
	if err == nil || !errors.Is(ctx.Err(), context.DeadlineExceeded) {
		t.Fatal("fake command did not time out")
	}
	time.Sleep(time.Second)
	if _, err := os.Stat(marker); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("a descendant of the timed-out command survived")
	}
}
