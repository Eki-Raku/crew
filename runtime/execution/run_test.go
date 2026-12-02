package execution

import (
	"errors"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
)

func TestSinglePublication(t *testing.T) {
	path := filepath.Join(t.TempDir(), "record")
	var wins atomic.Int32
	var group sync.WaitGroup
	for i := 0; i < 20; i++ {
		group.Add(1)
		go func() {
			defer group.Done()
			err := publish(path, []byte("complete"))
			if err == nil {
				wins.Add(1)
			} else if !errors.Is(err, os.ErrExist) {
				t.Error(err)
			}
		}()
	}
	group.Wait()
	if wins.Load() != 1 {
		t.Fatalf("published %d times", wins.Load())
	}
}
func TestUncertainLaunchNeverReplayed(t *testing.T) {
	root := t.TempDir()
	r := Request{Task: "t", Run: "r", Workspace: t.TempDir(), Prompt: "reply"}
	worker := filepath.Join(root, "absent")
	if Start(root, worker, r) == nil {
		t.Fatal("missing worker")
	}
	if err := Start(root, worker, r); err != nil {
		t.Fatal(err)
	}
	s, err := Observe(root, "r", nil)
	if err != nil || s.State != "launch_unconfirmed" {
		t.Fatal(s, err)
	}
	r.Task = "different"
	if Start(root, worker, r) == nil {
		t.Fatal("identity conflict accepted")
	}
	if _, err = Observe(root, "../outside", nil); err == nil {
		t.Fatal("unsafe run ID")
	}
}

func TestGapSurvivesPollingAndPartialJournalTail(t *testing.T) {
	root, observer := t.TempDir(), t.TempDir()
	r := Request{Task: "t", Run: "r", Workspace: t.TempDir(), Prompt: "reply"}
	_ = Start(root, filepath.Join(root, "missing-worker"), r)
	dir := filepath.Join(root, r.Run)
	log := "{\"type\":\"thread.started\",\"source\":\"codex.exec.json\",\"id\":\"native-1\"}\n{\"type\""
	if err := os.WriteFile(filepath.Join(dir, "events.jsonl"), []byte(log), 0600); err != nil {
		t.Fatal(err)
	}
	before, err := Poll(root, r.Run, observer)
	if err != nil {
		t.Fatal(err)
	}
	restored, err := Reconnect(root, observer)
	if err != nil || len(restored) != 1 {
		t.Fatalf("restore %v %v", restored, err)
	}
	after, err := Poll(root, r.Run, observer)
	if err != nil {
		t.Fatal(err)
	}
	if len(after.Gaps) != 1 || !after.Gaps[0].From.Equal(before.ObservedAt) || !after.Gaps[0].To.Equal(restored[0].ObservedAt) || len(after.Events) != 1 || after.Session != "native-1" {
		t.Fatalf("restored %+v", after)
	}
}
