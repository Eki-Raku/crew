package execution

import (
	"context"
	"errors"
	"io"
	"os"
	"os/exec"
)

type quotaExitCode struct{}

func (quotaExitCode) ExitCode() int { return 1 }
func (quotaExitCode) Error() string { return "quota command exited unsuccessfully" }

func runQuotaCommand(ctx context.Context, cmd *exec.Cmd, capture bool) ([]byte, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	null, err := os.OpenFile(os.DevNull, os.O_WRONLY, 0)
	if err != nil {
		return nil, err
	}
	defer null.Close()
	cmd.Stderr = null
	tree := newUpstreamTree(cmd)
	defer tree.close()
	reader, err := tree.stdoutPipe()
	if err != nil {
		return nil, err
	}
	defer reader.Close()
	if err := tree.start(); err != nil {
		return nil, err
	}
	finished := make(chan error, 1)
	go func() {
		_, err := tree.wait(func() string { return "" })
		if err != nil && tree.exitCode != 0 {
			err = quotaExitCode{}
		}
		finished <- err
	}()
	type readResult struct {
		raw []byte
		err error
	}
	output := make(chan readResult, 1)
	go func() {
		var out quotaOutput
		var writer io.Writer = io.Discard
		if capture {
			writer = &out
		}
		_, err := io.Copy(writer, reader)
		output <- readResult{out.Bytes(), err}
	}()
	var out readResult
	for finished != nil || output != nil {
		select {
		case err = <-finished:
			finished = nil
		case out = <-output:
			output = nil
			if out.err != nil {
				_ = tree.stop()
			}
		case <-ctx.Done():
			_ = tree.stop()
			_ = reader.Close()
			if output != nil {
				out = <-output
			}
			if finished != nil {
				<-finished
			}
			return out.raw, ctx.Err()
		}
	}
	return out.raw, errors.Join(err, out.err)
}
