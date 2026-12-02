//go:build !windows

package execution

import (
	"io"
	"os/exec"
)

type upstreamTree struct{ cmd *exec.Cmd }

func newUpstreamTree(cmd *exec.Cmd) *upstreamTree          { return &upstreamTree{cmd: cmd} }
func (t *upstreamTree) stdoutPipe() (io.ReadCloser, error) { return t.cmd.StdoutPipe() }
func (t *upstreamTree) start() error {
	detach(t.cmd)
	return t.cmd.Start()
}
func (t *upstreamTree) pid() int {
	if t.cmd.Process == nil {
		return 0
	}
	return t.cmd.Process.Pid
}
func (t *upstreamTree) stop() error { return stopGroup(t.cmd) }
func (t *upstreamTree) wait(finishStop func() string) (string, error) {
	// The Unix signal target is a numeric process group. Join before reaping.
	request := finishStop()
	return request, t.cmd.Wait()
}
func (t *upstreamTree) confirmed() bool {
	return t.cmd.ProcessState != nil && confirmedStop(t.cmd)
}
func (t *upstreamTree) close() {
	if t.cmd.Process != nil && t.cmd.ProcessState == nil {
		_ = t.cmd.Process.Kill()
		_ = t.cmd.Wait()
	}
}
