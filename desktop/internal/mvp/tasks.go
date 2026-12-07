package mvp

import (
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	"crew.local/desktop/internal/localstate"
	"crew.local/desktop/internal/native"
	"crew.local/runtime/execution"
)

type TaskView struct {
	NativeAvailable bool               `json:"nativeAvailable"`
	Snapshot        execution.Snapshot `json:"snapshot"`
	Preview         string             `json:"preview"`
}

type taskStore struct {
	checkedPath string
	canResume   bool
	mu          sync.Mutex
	root        string
	current     string
	initialized bool
}

func (s *taskStore) paths() (runs, observer string) {
	return filepath.Join(s.root, "runs"), filepath.Join(s.root, "observer")
}

// Reconnect enumerates the durable dispatches and records the observation gap.
func (s *taskStore) reconnect() (*execution.Snapshot, error) {
	if s.root == "" {
		root, err := localstate.Root()
		if err != nil {
			return nil, err
		}
		s.root = root
	}
	runs, observer := s.paths()
	snapshots, err := execution.Reconnect(runs, observer)
	if err != nil {
		return nil, err
	}
	s.initialized = true
	if len(snapshots) == 0 {
		return nil, nil
	}
	// The run ID starts with its UTC creation timestamp. Startup restores the
	// newest dispatch; a new dispatch is allowed only after the previous one ends.
	latest := snapshots[0]
	for _, candidate := range snapshots[1:] {
		if candidate.Request.Run > latest.Request.Run {
			latest = candidate
		}
	}
	s.current = latest.Request.Run
	return &latest, nil
}

func (s *taskStore) currentSnapshot() (*execution.Snapshot, error) {
	if !s.initialized {
		return s.reconnect()
	}
	if s.current == "" {
		return nil, nil
	}
	runs, observer := s.paths()
	snap, err := execution.Poll(runs, s.current, observer)
	return &snap, err
}

func (d *Service) StartTask(prompt string) (*TaskView, error) {
	s := &d.tasks
	s.mu.Lock()
	defer s.mu.Unlock()
	if strings.TrimSpace(prompt) == "" || len(prompt) > 16000 {
		return nil, errors.New("请输入 1 至 16000 字节的任务要求")
	}
	previous, err := s.currentSnapshot()
	if err != nil {
		return nil, err
	}
	if previous != nil && previous.State != "delivered" && previous.State != "failed" {
		return nil, errors.New("当前任务尚未结束")
	}
	var program string
	for _, app := range d.ScanApplications() {
		if app.ID == "codex" && app.Status == "detected" {
			program = app.Path
			break
		}
	}
	if program == "" {
		return nil, errors.New("未发现可用的 Codex CLI，请检查应用清单后重试")
	}
	var id [8]byte
	if _, err := rand.Read(id[:]); err != nil {
		return nil, err
	}
	key := fmt.Sprintf("%019d-%x", time.Now().UnixNano(), id)
	run := "run-" + key
	workspace := filepath.Join(s.root, "workspaces", run)
	if err := os.MkdirAll(workspace, 0700); err != nil {
		return nil, err
	}
	worker, err := os.Executable()
	if err != nil {
		return nil, err
	}
	req := execution.Request{Task: "task-" + key, Run: run, Workspace: workspace, Prompt: prompt, Executable: program}
	runs, observer := s.paths()
	if err := execution.Start(runs, worker, req); err != nil {
		// Reconcile any reserved dispatch before the user can start another task.
		s.initialized = false
		return nil, err
	}
	s.current = run
	snap, err := execution.Poll(runs, run, observer)
	if err != nil {
		return nil, err
	}
	return s.taskView(&snap)
}

func (d *Service) CurrentTask() (*TaskView, error) {
	s := &d.tasks
	s.mu.Lock()
	defer s.mu.Unlock()
	snap, err := s.currentSnapshot()
	if err != nil {
		return nil, err
	}
	return s.taskView(snap)
}

func (s *taskStore) taskView(snap *execution.Snapshot) (*TaskView, error) {
	if snap == nil {
		return nil, nil
	}
	v := &TaskView{Snapshot: *snap}
	v.NativeAvailable = s.supportsTerminal(snap)
	if snap.Artifact != "" {
		f, err := os.Open(snap.Artifact)
		if err != nil {
			return nil, err
		}
		defer f.Close()
		b, err := io.ReadAll(io.LimitReader(f, 8192))
		if err != nil {
			return nil, err
		}
		v.Preview = string(b)
	}
	return v, nil
}

func (s *taskStore) supportsTerminal(snap *execution.Snapshot) bool {
	if runtime.GOOS != "darwin" || snap.Session == "" || snap.State != "delivered" {
		return false
	}
	bin := snap.Request.Executable
	if bin == "" {
		return false
	}
	if bin == s.checkedPath {
		return s.canResume
	}
	canResume := native.CanResumeTask(bin)
	s.checkedPath = bin
	s.canResume = canResume
	return s.canResume
}

func (d *Service) OpenTerminal() error {
	s := &d.tasks
	s.mu.Lock()
	defer s.mu.Unlock()
	snap, err := s.currentSnapshot()
	if err != nil {
		return err
	}
	if snap == nil || !s.supportsTerminal(snap) {
		return errors.New("当前执行尚无可用的原生入口")
	}
	return native.OpenTaskTerminal(s.root, *snap)
}
