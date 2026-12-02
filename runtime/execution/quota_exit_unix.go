//go:build !windows

package execution

func (t *upstreamTree) quotaExitObserved() bool {
	return t.cmd.ProcessState != nil && t.cmd.ProcessState.Exited()
}
