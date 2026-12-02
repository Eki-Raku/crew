//go:build windows

package execution

func (t *upstreamTree) quotaExitObserved() bool {
	return t.waited
}
