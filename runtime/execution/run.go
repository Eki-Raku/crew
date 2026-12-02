// Package execution binds one immutable dispatch to one detached worker.
// Root is a caller-owned private directory shared by all observers of a project.
package execution

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

type Request struct {
	Task       string `json:"task"`
	Run        string `json:"run"`
	Workspace  string `json:"workspace"`
	Prompt     string `json:"prompt"`
	Executable string `json:"executable,omitempty"`
}
type Event struct {
	Time   time.Time `json:"time"`
	Source string    `json:"source"`
	Type   string    `json:"type"`
	ID     string    `json:"id,omitempty"`
	PID    int       `json:"pid,omitempty"`
}
type Snapshot struct {
	Request     Request    `json:"request"`
	Events      []Event    `json:"events"`
	ObservedAt  time.Time  `json:"observed_at"`
	Gaps        []Gap      `json:"gaps,omitempty"`
	GapFrom     *time.Time `json:"gap_from,omitempty"`
	Session     string     `json:"session,omitempty"`
	State       string     `json:"last_confirmed_state"`
	FailureCode string     `json:"failure_code,omitempty"`
	Artifact    string     `json:"artifact,omitempty"`
}

var validID = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$`)

func directory(root, run string) (string, error) {
	if !filepath.IsAbs(root) || !validID.MatchString(run) {
		return "", errors.New("absolute storage root and valid run ID required")
	}
	return filepath.Join(root, run), nil
}

// publish creates an immutable record atomically without replacing a previous record.
func publish(path string, data []byte) error {
	f, err := os.CreateTemp(filepath.Dir(path), ".pending-")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.Write(data)
	closeErr := f.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	return os.Link(f.Name(), path)
}

// Start is idempotent. A dispatch with uncertain launch status is never reissued.
func Start(root, worker string, r Request) error {
	dir, err := directory(root, r.Run)
	if err != nil {
		return err
	}
	if !filepath.IsAbs(worker) || !filepath.IsAbs(r.Workspace) || r.Task == "" || strings.TrimSpace(r.Prompt) == "" {
		return errors.New("absolute worker/workspace, task and prompt required")
	}
	if r.Executable != "" && !filepath.IsAbs(r.Executable) {
		return errors.New("selected Codex executable must be absolute")
	}
	if fi, err := os.Stat(r.Workspace); err != nil || !fi.IsDir() {
		return errors.New("workspace unavailable")
	}
	if err = os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	data, err := json.Marshal(r)
	if err != nil {
		return err
	}
	path := filepath.Join(dir, "request.json")
	if err = publish(path, data); errors.Is(err, os.ErrExist) {
		previous, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		if !bytes.Equal(previous, data) {
			return errors.New("run ID already bound to a different request")
		}
		return nil
	} else if err != nil {
		return err
	}
	cmd := exec.Command(worker, "host", root, r.Run)
	detach(cmd)
	if err = cmd.Start(); err != nil {
		return fmt.Errorf("dispatch reserved, host launch unconfirmed: %w", err)
	}
	return cmd.Process.Release()
}
func readRequest(dir string) (Request, error) {
	var r Request
	b, err := os.ReadFile(filepath.Join(dir, "request.json"))
	if err == nil {
		err = json.Unmarshal(b, &r)
	}
	return r, err
}

func Host(root, run string) (result error) {
	dir, err := directory(root, run)
	if err != nil {
		return err
	}
	r, err := readRequest(dir)
	if err != nil {
		return err
	}
	f, err := os.OpenFile(filepath.Join(dir, "events.jsonl"), os.O_CREATE|os.O_WRONLY|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	defer f.Close()
	emit := func(source, kind, id string, pid int) error {
		return json.NewEncoder(f).Encode(Event{time.Now().UTC(), source, kind, id, pid})
	}
	failureCode := ""
	defer func() {
		if result != nil {
			_ = emit("host", "failed", failureCode, 0)
		}
	}()
	if err = emit("host", "started", "", os.Getpid()); err != nil {
		return err
	}
	program := r.Executable
	if program == "" {
		program, err = exec.LookPath("codex")
		if err != nil {
			return err
		}
	}
	output := filepath.Join(dir, "final.txt")
	cmd := exec.Command(program, "exec", "--skip-git-repo-check", "--json", "-s", "read-only", "-o", output, "-")
	cmd.Dir = r.Workspace
	cmd.Stdin = strings.NewReader(r.Prompt)
	diagnostics, err := os.OpenFile(filepath.Join(dir, "stderr"), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	defer diagnostics.Close()
	cmd.Stderr = diagnostics
	pipe, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	defer pipe.Close()
	if err = cmd.Start(); err != nil {
		return err
	}
	defer func() {
		if cmd.ProcessState == nil {
			_ = cmd.Process.Kill()
			_ = cmd.Wait()
		}
	}()
	if err = emit("host", "upstream_started", "", cmd.Process.Pid); err != nil {
		return err
	}
	scanner := bufio.NewScanner(pipe)
	scanner.Buffer(make([]byte, 8192), 16<<20)
	session := ""
	completed := false
	for scanner.Scan() {
		var e struct {
			Type   string `json:"type"`
			Thread string `json:"thread_id"`
		}
		if err = json.Unmarshal(scanner.Bytes(), &e); err != nil {
			return err
		}
		switch e.Type {
		case "thread.started":
			if e.Thread == "" {
				failureCode = "missing_native_session"
			} else if session != "" && e.Thread != session {
				failureCode = "session_mismatch"
			} else {
				session = e.Thread
			}
		case "turn.failed", "error":
			failureCode = "upstream_failed"
		case "turn.completed":
			if session == "" {
				failureCode = "missing_native_session"
			} else {
				completed = true
			}
		}
		if failureCode != "" {
			if err = emit("codex.exec.json", e.Type, e.Thread, 0); err != nil {
				return err
			}
			return errors.New(failureCode)
		}
		if err = emit("codex.exec.json", e.Type, e.Thread, 0); err != nil {
			return err
		}
	}
	if err = scanner.Err(); err != nil {
		return err
	}
	if err = cmd.Wait(); err != nil {
		return err
	}
	if session == "" || !completed {
		return errors.New("missing Codex completion or session")
	}
	// Commit a single local inbox item. Reconciliation only reads it.
	if err = os.Link(output, filepath.Join(dir, "delivery.txt")); err != nil {
		return err
	}
	return emit("host", "delivered", "", 0)
}

// Observe reads only complete journal records and never starts or delivers work.
// Pass the last successful observation time when reconnecting after an absence.
func Observe(root, run string, last *time.Time) (Snapshot, error) {
	s := Snapshot{ObservedAt: time.Now().UTC(), GapFrom: last, State: "launch_unconfirmed", Events: []Event{}}
	dir, err := directory(root, run)
	if err != nil {
		return s, err
	}
	s.Request, err = readRequest(dir)
	if err != nil {
		return s, err
	}
	f, err := os.Open(filepath.Join(dir, "events.jsonl"))
	if errors.Is(err, os.ErrNotExist) {
		return s, nil
	}
	if err != nil {
		return s, err
	}
	defer f.Close()
	reader := bufio.NewReader(f)
	for {
		line, err := reader.ReadBytes('\n')
		if err == io.EOF {
			break
		}
		if err != nil {
			return s, err
		}
		var e Event
		if err = json.Unmarshal(line, &e); err != nil {
			return s, err
		}
		s.Events = append(s.Events, e)
		switch {
		case e.Source == "codex.exec.json" && e.Type == "thread.started":
			if e.ID == "" {
				s.FailureCode = "missing_native_session"
			} else if s.Session != "" && s.Session != e.ID {
				s.FailureCode = "session_mismatch"
			} else {
				s.Session = e.ID
			}
		case e.Source == "codex.exec.json" && (e.Type == "turn.failed" || e.Type == "error"):
			s.FailureCode = "upstream_failed"
		case e.Source == "codex.exec.json" && e.Type == "turn.completed" && s.Session == "":
			s.FailureCode = "missing_native_session"
		case e.Source == "host" && e.Type == "failed":
			if s.FailureCode == "" {
				s.FailureCode = e.ID
				if s.FailureCode == "" {
					s.FailureCode = "host_failed"
				}
			}
		case e.Source == "host" && (e.Type == "started" || e.Type == "upstream_started"):
			s.State = e.Type
		}
	}
	if s.FailureCode != "" {
		s.State = "failed"
		return s, nil
	}
	path := filepath.Join(dir, "delivery.txt")
	if info, statErr := os.Lstat(path); statErr == nil {
		if !info.Mode().IsRegular() {
			return s, errors.New("invalid delivery file")
		}
		s.Artifact = path
		s.State = "delivered"
	} else if !errors.Is(statErr, os.ErrNotExist) {
		return s, statErr
	}
	return s, nil
}
