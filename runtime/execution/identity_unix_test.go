//go:build !windows

package execution

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestHostAndObserverAgreeOnNativeIdentity(t *testing.T) {
	start := `{"type":"thread.started","thread_id":"a"}`
	end := `{"type":"turn.completed"}`
	for _, tc := range []struct {
		name          string
		events        []string
		session, code string
	}{
		{"conflict", []string{start, `{"type":"thread.started","thread_id":"b"}`, end}, "a", "session_mismatch"},
		{"empty", []string{`{"type":"thread.started","thread_id":""}`, end}, "", "missing_native_session"},
		{"late-empty", []string{start, `{"type":"thread.started","thread_id":""}`, end}, "a", "missing_native_session"},
		{"late-success", []string{start, `{"type":"turn.failed"}`, end}, "a", "upstream_failed"},
		{"unbound-completion", []string{end, start}, "", "missing_native_session"},
		{"recoverable-diagnostic", []string{start, `{"type":"error","message":"retrying"}`, end}, "a", ""},
		{"repeat", []string{start, start, end}, "a", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			root := t.TempDir()
			dir := filepath.Join(root, "r")
			if err := os.Mkdir(dir, 0700); err != nil {
				t.Fatal(err)
			}
			prog := filepath.Join(root, "cli")
			script := "#!/bin/sh\nwhile [ \"$1\" != '-o' ]; do shift; done\nprintf 'reply' > \"$2\"\ncat <<'JSON'\n" + strings.Join(tc.events, "\n") + "\nJSON\n"
			if err := os.WriteFile(prog, []byte(script), 0700); err != nil {
				t.Fatal(err)
			}
			req := Request{Task: "t", Run: "r", Workspace: root, Executable: prog, Prompt: "fixture"}
			b, _ := json.Marshal(req)
			if err := publish(filepath.Join(dir, "request.json"), b); err != nil {
				t.Fatal(err)
			}
			hostErr := Host(root, "r")
			s, err := Observe(root, "r", nil)
			if err != nil || s.Session != tc.session || s.FailureCode != tc.code {
				t.Fatal(s, err)
			}
			if tc.code != "" {
				if hostErr == nil || s.State != "failed" || s.Artifact != "" {
					t.Fatal(s, hostErr)
				}
				if _, err = os.Stat(filepath.Join(dir, "delivery.txt")); !os.IsNotExist(err) {
					t.Fatal("published on failure")
				}
			} else if hostErr != nil || s.State != "delivered" {
				t.Fatal(s, hostErr)
			}
		})
	}
}
