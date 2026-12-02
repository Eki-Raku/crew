//go:build windows

package execution

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	"golang.org/x/sys/windows"
)

// Only re-executed copies of this test executable enter fixture mode.
func TestMain(m *testing.M) {
	if os.Getenv("CREW_WINDOWS_JOB_TEST") == "1" && len(os.Args) > 1 {
		var err error
		switch os.Args[1] {
		case "dispatch":
			var req Request
			err = json.NewDecoder(os.Stdin).Decode(&req)
			if err == nil {
				var exe string
				exe, err = os.Executable()
				if err == nil {
					err = Start(os.Args[2], exe, req)
				}
			}
		case "host":
			err = Host(os.Args[2], os.Args[3])
		case "exec":
			err = jobFixture()
		case "wait-for-release":
			err = waitForRelease()
		default:
			os.Exit(m.Run())
		}
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		os.Exit(0)
	}
	os.Exit(m.Run())
}

func waitForRelease() error {
	for deadline := time.Now().Add(30 * time.Second); time.Now().Before(deadline); {
		if _, err := os.Stat("release"); err == nil {
			return nil
		}
		time.Sleep(20 * time.Millisecond)
	}
	return fmt.Errorf("fixture timed out")
}

func jobFixture() error {
	prompt, err := io.ReadAll(os.Stdin)
	if err != nil {
		return err
	}
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	child := exec.Command(exe, "wait-for-release")
	if err := child.Start(); err != nil {
		return err
	}
	dir, err := os.Getwd()
	if err != nil {
		return err
	}
	event := map[string]string{"type": "thread.started", "thread_id": "fixture-" + filepath.Base(dir)}
	if err := json.NewEncoder(os.Stdout).Encode(event); err != nil {
		return err
	}
	if filepath.Base(dir) == "工作 A" {
		// Root is still waiting for its child when the host observes EOF.
		os.Stdout.Close()
	}
	if err := os.WriteFile("child.pid", []byte(strconv.Itoa(child.Process.Pid)), 0600); err != nil {
		return err
	}
	if err := child.Wait(); err != nil {
		return err
	}
	for i, arg := range os.Args {
		if arg == "-o" && i+1 < len(os.Args) {
			if err := os.WriteFile(os.Args[i+1], prompt, 0600); err != nil {
				return err
			}
			return json.NewEncoder(os.Stdout).Encode(map[string]string{"type": "turn.completed"})
		}
	}
	return fmt.Errorf("missing output option")
}

func untilWindows(t *testing.T, check func() bool) {
	t.Helper()
	deadline := time.Now().Add(12 * time.Second)
	for !check() {
		if time.Now().After(deadline) {
			t.Fatal("timed out waiting for job test condition")
		}
		time.Sleep(15 * time.Millisecond)
	}
}

func TestWindowsJobOwnedStop(t *testing.T) {
	t.Setenv("CREW_WINDOWS_JOB_TEST", "1")
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	base := t.TempDir()
	root := filepath.Join(base, "独立 任务")
	requests := map[string]Request{}
	processes := map[string][]windows.Handle{}
	for _, run := range []string{"A", "B"} {
		ws := filepath.Join(base, "工作 "+run)
		if err := os.Mkdir(ws, 0700); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = os.WriteFile(filepath.Join(ws, "release"), nil, 0600) })
		r := Request{Task: "task-" + run, Run: run, Workspace: ws, Executable: exe, Prompt: "中文 " + run}
		requests[run] = r
		// The dispatching process actually exits before we observe the detached host.
		raw, err := json.Marshal(r)
		if err != nil {
			t.Fatal(err)
		}
		dispatch := exec.Command(exe, "dispatch", root)
		dispatch.Stdin = bytes.NewReader(raw)
		if output, err := dispatch.CombinedOutput(); err != nil {
			t.Fatalf("dispatch: %v: %s", err, output)
		}
		var ids []int
		untilWindows(t, func() bool {
			s, err := Observe(root, run, nil)
			if err != nil || s.Session != "fixture-工作 "+run {
				return false
			}
			child, _ := os.ReadFile(filepath.Join(ws, "child.pid"))
			pid, err := strconv.Atoi(string(child))
			if err != nil {
				return false
			}
			for _, e := range s.Events {
				if e.Type == "started" || e.Type == "upstream_started" {
					ids = append(ids, e.PID)
				}
			}
			ids = append(ids, pid)
			return true
		})
		if len(ids) != 3 {
			t.Fatalf("%s host/upstream/descendant: %v", run, ids)
		}
		for _, pid := range ids {
			h, err := windows.OpenProcess(windows.SYNCHRONIZE, false, uint32(pid))
			if err != nil {
				t.Fatal(err)
			}
			processes[run] = append(processes[run], h)
			t.Cleanup(func() { _ = windows.CloseHandle(h) })
		}
	}
	stop := StopRequest{Command: "stop-A", Run: "A"}
	for i := 0; i < 2; i++ {
		if err := Stop(root, stop); err != nil {
			t.Fatal(err)
		}
	}
	for _, h := range processes["A"] {
		status, err := windows.WaitForSingleObject(h, 10000)
		if err != nil || status != windows.WAIT_OBJECT_0 {
			t.Fatalf("A still live: %d %v", status, err)
		}
	}
	if err := Stop(root, stop); err != nil {
		t.Fatal(err)
	}
	if err := Stop(root, StopRequest{Command: "different", Run: "A"}); err == nil || err.Error() != "stop_already_requested" {
		t.Fatal("conflicting ticket replaced the original", err)
	}
	a, err := Observe(root, "A", nil)
	if err != nil || a.State != "stopped" || a.Artifact != "" || a.Stop == nil || *a.Stop != stop {
		t.Fatal(a, err)
	}
	count, upstreamPID := 0, 0
	for _, e := range a.Events {
		if e.Type == "upstream_started" && e.Source == "host" {
			upstreamPID = e.PID
		}
		if e.Type == "stopped" {
			if e.Source != "host" || e.ID != stop.Command || upstreamPID == 0 || e.PID != upstreamPID {
				t.Fatal("stop not bound to the original ticket and upstream", e)
			}
			count++
		}
	}
	if count != 1 {
		t.Fatal("expected a single OS-confirmed stop", a)
	}
	for _, h := range processes["B"] {
		status, err := windows.WaitForSingleObject(h, 0)
		if err != nil || status != uint32(windows.WAIT_TIMEOUT) {
			t.Fatalf("B interrupted: %d %v", status, err)
		}
	}
	if err := os.WriteFile(filepath.Join(requests["B"].Workspace, "release"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	untilWindows(t, func() bool {
		s, err := Observe(root, "B", nil)
		return err == nil && s.State == "delivered"
	})
	if status, err := windows.WaitForSingleObject(processes["B"][0], 10000); err != nil || status != windows.WAIT_OBJECT_0 {
		t.Fatalf("B host did not exit normally: %d %v", status, err)
	}
	// A late ticket on the naturally completed execution cannot synthesize a stopped receipt.
	late := StopRequest{Command: "late-B", Run: "B"}
	if err := Stop(root, late); err != nil {
		t.Fatal(err)
	}
	b, err := Observe(root, "B", nil)
	if err != nil || b.State != "delivered" || b.Stop == nil || *b.Stop != late {
		t.Fatal(b, err)
	}
	data, err := os.ReadFile(b.Artifact)
	if err != nil || string(data) != "中文 B" {
		t.Fatal(string(data), err)
	}
	for _, e := range b.Events {
		if e.Type == "stopped" {
			t.Fatal("late ticket falsely confirmed", b)
		}
	}
}
