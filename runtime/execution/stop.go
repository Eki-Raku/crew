package execution

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"time"
)

type StopRequest struct {
	Command string `json:"request_id"`
	Run     string `json:"execution_id"`
}

func ProjectStopRequest(run string) StopRequest {
	return StopRequest{Command: fmt.Sprintf("domain-stop-%x", sha256.Sum256([]byte(run))), Run: run}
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
	if req.upstream() == "grokbot" {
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

// The platform wait joins the watcher before releasing its owned signal target.
func watchStop(dir string, stop func() error) func() string {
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
				if stop() == nil {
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
