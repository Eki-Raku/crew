//go:build darwin || linux

package execution

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestDetachedHostJournalsNativeFailureClock(t *testing.T) {
	for _, tt := range []struct{ name, nativeFields, wantBasis, wantOffset string }{
		{"east", `,"timestamp":"2026-12-05T08:00:00+08:00"`, "source", "+08:00"},
		{"utc", `,"timestamp":"2026-12-05T00:00:00Z"`, "source", "Z"},
		{"west", `,"created_at":"2026-12-04T19:00:00-05:00"`, "source", "-05:00"},
		{"unknown offset", `,"timestamp":"2026-12-05T00:00:00-00:00"`, "source", ""},
		{"no source clock", ``, "host_confirmed", ""},
		{"timezone missing", `,"timestamp":"2026-12-05T00:00:00"`, "host_confirmed", ""},
	} {
		t.Run(tt.name, func(t *testing.T) {
			root, run := t.TempDir(), "failure"
			dir := filepath.Join(root, run)
			if err := os.Mkdir(dir, 0700); err != nil {
				t.Fatal(err)
			}
			program := filepath.Join(root, "fixture-runner")
			fixture := fmt.Sprintf("#!/bin/sh\nprintf '%%s\\n' '{\"type\":\"thread.started\",\"thread_id\":\"fixture-thread\"}' '{\"type\":\"turn.failed\"%s}'\n", tt.nativeFields)
			if err := os.WriteFile(program, []byte(fixture), 0700); err != nil {
				t.Fatal(err)
			}
			request, err := json.Marshal(Request{Run: run, Workspace: root, Harness: "codex", Executable: program, LocalSubscription: true})
			if err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(filepath.Join(dir, "request.json"), request, 0600); err != nil {
				t.Fatal(err)
			}
			before := time.Now()
			var problem *Failure
			if err := Host(root, run); !errors.As(err, &problem) || problem.Code != "upstream_failed" {
				t.Fatalf("native terminal failure: %v", err)
			}
			after := time.Now()
			snapshot, err := Observe(root, run, nil)
			if err != nil || snapshot.State != "failed" || snapshot.FailureEvent == nil {
				t.Fatalf("failure journal: %+v, %v", snapshot, err)
			}
			event := snapshot.FailureEvent
			if event.TimeBasis != tt.wantBasis || event.SourceOffset != tt.wantOffset {
				t.Fatalf("failure provenance: %+v", event)
			}
			if tt.wantBasis == "source" && event.Time.Format(time.RFC3339) != "2026-12-05T00:00:00Z" ||
				tt.wantBasis == "host_confirmed" && (event.Time.Before(before) || event.Time.After(after)) {
				t.Fatalf("wrong occurrence time: %+v", event)
			}
		})
	}
}
