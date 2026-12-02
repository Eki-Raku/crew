package execution

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sync"
	"time"
)

type StopRequest struct {
	Command string `json:"request_id"`
	Run     string `json:"execution_id"`
}

// Stop records a trusted explicit request. The owning live host alone signals
// its unreaped child group; no observer ever kills a process by a historical PID.
func Stop(root string, r StopRequest) error {
	dir, err := directory(root, r.Run)
	if err != nil {
		return err
	}
	if !validID.MatchString(r.Command) {
		return failure("invalid_stop_request")
	}
	req, err := readRequest(dir)
	if err != nil {
		return err
	}
	if req.upstream() == "grokbot" || runtime.GOOS == "windows" {
		return failure("stop_unsupported")
	}
	b, err := json.Marshal(r)
	if err != nil {
		return err
	}
	path := filepath.Join(dir, "stop.json")
	if err = publish(path, b); errors.Is(err, os.ErrExist) {
		old, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		if !bytes.Equal(old, b) {
			return failure("stop_already_requested")
		}
		return nil
	}
	return err
}
func stopAt(dir string) (*StopRequest, error) {
	b, err := os.ReadFile(filepath.Join(dir, "stop.json"))
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var r StopRequest
	if err = json.Unmarshal(b, &r); err != nil {
		return nil, err
	}
	return &r, nil
}

// finish is joined before Wait reaps the PID, so it cannot signal a reused group.
func watchStop(dir string, cmd *exec.Cmd) func() string {
	quit := make(chan struct{})
	done := make(chan struct{})
	var command string
	go func() {
		defer close(done)
		timer := time.NewTicker(100 * time.Millisecond)
		defer timer.Stop()
		for {
			r, err := stopAt(dir)
			if err == nil && r != nil {
				if stopGroup(cmd) == nil {
					command = r.Command
				}
				return
			}
			select {
			case <-quit:
				return
			case <-timer.C:
			}
		}
	}()
	var once sync.Once
	return func() string { once.Do(func() { close(quit); <-done }); return command }
}
