package execution

import (
	"context"
	"encoding/json"
	"os/exec"
	"path/filepath"
	"runtime"

	"crew.local/runtime/quota"
)

// ReadOnlyQuotaCLI runs the display-only quota commands against an explicit
// home, with filesystem writes denied to the vendor process and descendants.
type ReadOnlyQuotaCLI struct{ Home string }

func (r ReadOnlyQuotaCLI) ReadRateLimits(ctx context.Context, program string) (json.RawMessage, string, error) {
	cmd, err := r.isolate(ctx, codexAccountCommand(ctx, program))
	if err != nil {
		return nil, "", err
	}
	return readCodexDisplayQuota(cmd)
}

func (r ReadOnlyQuotaCLI) Run(ctx context.Context, spec quota.Command) ([]byte, error) {
	cmd, err := r.isolate(ctx, exec.CommandContext(ctx, spec.Program, spec.Args...))
	if err != nil {
		return nil, err
	}
	spec.Program, spec.Args = cmd.Path, cmd.Args[1:]
	spec.Env = append(spec.Env, "HOME="+r.Home)
	return (QuotaCommandRunner{}).Run(ctx, spec)
}

func (r ReadOnlyQuotaCLI) isolate(ctx context.Context, cmd *exec.Cmd) (*exec.Cmd, error) {
	if runtime.GOOS != "darwin" || !filepath.IsAbs(r.Home) || !filepath.IsAbs(cmd.Path) {
		return nil, failure("read_only_quota_unavailable")
	}
	// A vendor command may initialize a log, auth cache or SQLite store during
	// startup, even for a read RPC. Pass the profile inline to avoid a file.
	const profile = `(version 1) (allow default) (deny file-write*) (allow file-write-data (literal "/dev/null"))`
	args := append([]string{"-p", profile, cmd.Path}, cmd.Args[1:]...)
	isolated := exec.CommandContext(ctx, "/usr/bin/sandbox-exec", args...)
	isolated.Env = append(cmd.Env, "HOME="+r.Home)
	isolated.WaitDelay = cmd.WaitDelay
	return isolated, nil
}
