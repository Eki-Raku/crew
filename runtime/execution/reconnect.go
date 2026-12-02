package execution

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"time"
)

type Gap struct {
	From time.Time `json:"from"`
	To   time.Time `json:"to"`
}
type checkpoint struct {
	Last *time.Time `json:"last"`
	Gaps []Gap      `json:"gaps,omitempty"`
}

// Reconnect rebuilds the view of all recorded dispatches. A private observerDir
// belongs to one local desktop instance and survives replacement of its process.
func Reconnect(root, observerDir string) ([]Snapshot, error) {
	if !filepath.IsAbs(root) || !filepath.IsAbs(observerDir) {
		return nil, errors.New("absolute project run root and observer directory required")
	}
	entries, err := os.ReadDir(root)
	if errors.Is(err, os.ErrNotExist) {
		return []Snapshot{}, nil
	}
	if err != nil {
		return nil, err
	}
	snapshots := []Snapshot{}
	for _, entry := range entries {
		if !entry.IsDir() || !validID.MatchString(entry.Name()) {
			continue
		}
		if _, err = os.Stat(filepath.Join(root, entry.Name(), "request.json")); errors.Is(err, os.ErrNotExist) {
			continue
		} else if err != nil {
			snapshots = append(snapshots, degraded(Snapshot{}, entry.Name()))
			continue
		}
		snap, err := observeCheckpoint(root, entry.Name(), observerDir, true)
		if err != nil {
			snap = degraded(snap, entry.Name())
		}
		snapshots = append(snapshots, snap)
	}
	return snapshots, nil
}

// Poll persists when this observer last successfully read the journal.
func Poll(root, run, observerDir string) (Snapshot, error) {
	return observeCheckpoint(root, run, observerDir, false)
}

func observeCheckpoint(root, run, observerDir string, reopening bool) (Snapshot, error) {
	if !filepath.IsAbs(observerDir) || !validID.MatchString(run) {
		return Snapshot{}, errors.New("invalid observer directory or run ID")
	}
	if err := os.MkdirAll(observerDir, 0700); err != nil {
		return Snapshot{}, err
	}
	path := filepath.Join(observerDir, run+".json")
	var cursor checkpoint
	b, err := os.ReadFile(path)
	if err == nil {
		if err = json.Unmarshal(b, &cursor); err != nil {
			return Snapshot{}, err
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return Snapshot{}, err
	}
	var since *time.Time
	if reopening {
		since = cursor.Last
	}
	snap, err := Observe(root, run, since)
	if err != nil {
		return snap, err
	}
	if since != nil {
		cursor.Gaps = append(cursor.Gaps, Gap{*since, snap.ObservedAt})
	}
	snap.Gaps = cursor.Gaps
	cursor.Last = &snap.ObservedAt
	f, err := os.CreateTemp(observerDir, ".cursor-")
	if err != nil {
		return snap, err
	}
	defer os.Remove(f.Name())
	err = json.NewEncoder(f).Encode(cursor)
	closeErr := f.Close()
	if err != nil {
		return snap, err
	}
	if closeErr != nil {
		return snap, closeErr
	}
	return snap, os.Rename(f.Name(), path)
}

func degraded(s Snapshot, run string) Snapshot {
	s.Request.Run = run
	s.State = "unknown"
	s.FailureCode = "recovery_data_unreadable"
	s.Failure = &Failure{s.FailureCode}
	if s.ObservedAt.IsZero() {
		s.ObservedAt = time.Now().UTC()
	}
	return s
}
