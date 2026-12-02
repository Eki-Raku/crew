package projectrun

import (
	"errors"

	"crew.local/runtime/execution"
)

// ObserveJournal reads the independent host for this specific project execution.
func ObserveJournal(machine, project, run string) (execution.Snapshot, error) {
	s, err := execution.Observe(rootFor(machine, project), run, nil)
	if err == nil && (s.Request.Run != run || s.Request.Managed == nil || !s.Request.Managed.Intent || s.Request.Managed.Project != project) {
		err = errors.New("execution journal does not belong to this project run")
	}
	return s, err
}
