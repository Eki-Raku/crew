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

func TestObserveSeparatesNativeAndHostEvidence(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "r")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "request.json"), []byte(`{"run":"r"}`), 0600); err != nil {
		t.Fatal(err)
	}
	events := `{"source":"host","type":"upstream_started","pid":123}
{"source":"codex.exec.json","type":"thread.started","id":"native-id"}
{"source":"other","type":"thread.started","id":"foreign-id"}
{"source":"codex.exec.json","type":"delivered"}
{"source":"codex.exec.json","type":"failed"}
{"source":"codex.exec.json","type":"started"}
{"source":"host","type":"delivered"}
`
	if err := os.WriteFile(filepath.Join(dir, "events.jsonl"), []byte(events), 0600); err != nil {
		t.Fatal(err)
	}
	s, err := Observe(root, "r", nil)
	if err != nil || s.State != "upstream_started" || s.Session != "native-id" || len(s.Events) != 7 {
		t.Fatal(s, err)
	}
	if err := publish(filepath.Join(dir, "delivery.txt"), []byte("ok")); err != nil {
		t.Fatal(err)
	}
	s, err = Observe(root, "r", nil)
	if err != nil || s.State != "delivered" || s.Artifact == "" {
		t.Fatal(s, err)
	}
}

func TestReadHistoricalSuccessfulDeliveryAfterCodexDiagnostic(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "r")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	for name, data := range map[string]string{"request.json": `{"run":"r","task":"t"}`, "events.jsonl": `{"source":"codex.exec.json","type":"thread.started","id":"native"}
{"source":"codex.exec.json","type":"error"}
{"source":"codex.exec.json","type":"turn.completed"}
{"source":"host","type":"delivered"}
`, "delivery.txt": "original"} {
		if err := publish(filepath.Join(dir, name), []byte(data)); err != nil {
			t.Fatal(err)
		}
	}
	s, err := Observe(root, "r", nil)
	if err != nil || s.State != "delivered" || s.Session != "native" || s.FailureCode != "" || len(s.Events) != 4 || s.Events[1].Type != "error" {
		t.Fatal(s, err)
	}
}

func TestReconnectIsolatesDamagedRun(t *testing.T) {
	root := t.TempDir()
	for name, events := range map[string]string{"broken": "BAD\n", "partial": "{", "healthy": "{\"source\":\"host\",\"type\":\"started\"}\n"} {
		dir := filepath.Join(root, name)
		if err := os.Mkdir(dir, 0700); err != nil {
			t.Fatal(err)
		}
		if err := publish(filepath.Join(dir, "request.json"), []byte(`{"run":"`+name+`"}`)); err != nil {
			t.Fatal(err)
		}
		if err := publish(filepath.Join(dir, "events.jsonl"), []byte(events)); err != nil {
			t.Fatal(err)
		}
	}
	views, err := Reconnect(root, t.TempDir())
	if err != nil || len(views) != 3 {
		t.Fatal(views, err)
	}
	for _, s := range views {
		if (s.Request.Run == "healthy") != (s.State == "started") || s.Request.Run != "healthy" && s.State != "unknown" {
			t.Fatal(s)
		}
	}
}
