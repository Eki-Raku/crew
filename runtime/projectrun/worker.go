package projectrun

import (
	"context"
	"errors"
	"os"
	"path/filepath"

	"crew.local/runtime/control"
	"crew.local/runtime/delivery"
	"crew.local/runtime/execution"
)

// WorkerCommand handles the subprocess modes used by both desktop and CLI.
// Call it before initializing a window, single-instance lock or machine store.
func WorkerCommand(ctx context.Context, args []string) (bool, error) {
	if len(args) == 0 {
		return false, nil
	}
	switch args[0] {
	case "host", "delivery-host":
		if len(args) != 3 || !filepath.IsAbs(args[1]) || !control.ValidID(args[2]) {
			return true, errors.New("worker requires an absolute run root and run ID")
		}
		root, run := args[1], args[2]
		if args[0] == "host" {
			err := execution.Host(root, run)
			return true, errors.Join(err, Finish(ctx, root, run))
		}
		lock := filepath.Join(root, run, "host")
		return true, control.WithTryLock(lock, func() error {
			if err := control.Save(filepath.Join(lock, "pid.json"), os.Getpid()); err != nil {
				return err
			}
			return RunDelivery(ctx, root, run)
		})
	case "pinned-git":
		return true, delivery.PinnedGit(args[1:])
	default:
		return false, nil
	}
}
