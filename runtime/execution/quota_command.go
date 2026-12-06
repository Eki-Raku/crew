package execution

import (
	"bytes"
	"context"
	"errors"
	"os/exec"
	"path/filepath"

	"crew.local/runtime/quota"
)

// QuotaCommandRunner launches quota commands with the explicitly supplied
// environment and directory. Command diagnostics never include vendor output.
type QuotaCommandRunner struct{}

func (QuotaCommandRunner) Run(ctx context.Context, spec quota.Command) ([]byte, error) {
	if !filepath.IsAbs(spec.Program) || !filepath.IsAbs(spec.Dir) {
		return nil, errors.New("invalid quota command path")
	}
	cmd := exec.CommandContext(ctx, spec.Program, spec.Args...)
	cmd.Dir, cmd.Env = spec.Dir, spec.Env
	return runQuotaCommand(ctx, cmd, spec.Capture)
}

const quotaOutputLimit = 2 << 20

type quotaOutput struct{ buf bytes.Buffer }

func (b *quotaOutput) Bytes() []byte { return b.buf.Bytes() }

func (b *quotaOutput) Write(p []byte) (int, error) {
	if b.buf.Len()+len(p) > quotaOutputLimit {
		return 0, errors.New("quota command output too large")
	}
	return b.buf.Write(p)
}
