package domain

import (
	"encoding/json"
	"testing"
	"time"
)

func TestFailureTimeProvenanceAndOfflineReplay(t *testing.T) {
	f := newTaskEventFixture(t)
	read := func(id string) (event mvpTimingEvent) {
		t.Helper()
		var body string
		if err := f.store.db.QueryRowContext(f.ctx, "SELECT body FROM events WHERE project_id=? AND event_id=?", f.project, id).Scan(&body); err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal([]byte(body), &event); err != nil {
			t.Fatal(err)
		}
		return event
	}
	makeFailure := func(run string, at *time.Time, basis, offset string) Fact {
		return Fact{ProjectID: f.project, EventID: "terminal-" + run, SourceKind: "runner", SourceRef: "local-project-runner",
			OccurredAt: at, TimeBasis: basis, SourceOffset: offset,
			Data: asJSON(t, object{"execution_id": run, "state": "failed", "detail": "failed upstream_failed", "evidence": []evidence{}})}
	}
	for _, tc := range []struct{ name, stamp, offset string }{
		{"east", "2026-12-05T08:00:00+08:00", "+08:00"},
		{"utc", "2026-12-05T00:00:00Z", "Z"},
		{"west", "2026-12-04T19:00:00-05:00", "-05:00"},
		{"unknown", "2026-12-05T00:00:00-00:00", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f.execution("task-"+tc.name, tc.name, "running", 1)
			at, err := time.Parse(time.RFC3339, tc.stamp)
			if err != nil {
				t.Fatal(err)
			}
			fact := makeFailure(tc.name, &at, "source", tc.offset)
			for range 2 {
				if err := f.store.RecordExecutionState(f.ctx, fact); err != nil {
					t.Fatal(err)
				}
			}
			if got := read(fact.EventID); got.OccurredAt != "2026-12-05T00:00:00Z" || got.TimeBasis != "source" || got.SourceOffset != tc.offset || !validInstant(got.RecordedAt) {
				t.Fatalf("failure provenance: %+v", got)
			}
			fact.TimeBasis = "host_confirmed"
			assertCode(t, f.store.RecordExecutionState(f.ctx, fact), "idempotency_conflict")
			fact.TimeBasis, fact.SourceOffset = "source", "+00:00"
			assertCode(t, f.store.RecordExecutionState(f.ctx, fact), "idempotency_conflict")
			fact.SourceOffset = "-00:00"
			assertCode(t, f.store.RecordExecutionState(f.ctx, fact), "invalid_request")
		})
	}
	f.execution("task-offline", "offline", "running", 1)
	for _, bad := range []Fact{makeFailure("offline", nil, "source", ""), makeFailure("offline", nil, "", "Z")} {
		assertCode(t, f.store.RecordExecutionState(f.ctx, bad), "invalid_request")
	}
	offline := makeFailure("offline", nil, "", "")
	if err := f.store.RecordExecutionState(f.ctx, offline); err != nil {
		t.Fatal(err)
	}
	if got := read(offline.EventID); got.OccurredAt != "" || got.TimeBasis != "" || got.SourceOffset != "" || !validInstant(got.RecordedAt) {
		t.Fatalf("offline failure acquired a clock: %+v", got)
	}

	f.execution("task-prelaunch", "prelaunch", "reserved", 1)
	start := time.Now().UTC()
	for range 2 {
		if err := f.store.FailMVPBeforeStage(f.ctx, f.project, "prelaunch"); err != nil {
			t.Fatal(err)
		}
	}
	if got := read(eventKey("mvp-stage-failed", "prelaunch")); got.TimeBasis != "host_confirmed" ||
		!validInstant(got.OccurredAt) || instantKey(got.OccurredAt) < instantKey(start.Format(time.RFC3339Nano)) ||
		instantKey(got.OccurredAt) > instantKey(got.RecordedAt) {
		t.Fatalf("host confirmation clock: %+v", got)
	}

	f.execution("task-legacy", "legacy", "running", 1)
	legacy := makeFailure("legacy", &start, "", "")
	if err := f.store.RecordExecutionState(f.ctx, legacy); err != nil {
		t.Fatal(err)
	}
	prior := read(legacy.EventID)
	legacy.TimeBasis = "host_confirmed"
	if err := f.store.RecordLegacyJournalFailure(f.ctx, legacy); err != nil {
		t.Fatal(err)
	}
	if got := read(legacy.EventID); got.TimeBasis != "" || got.OccurredAt != prior.OccurredAt || got.RecordedAt != prior.RecordedAt {
		t.Fatalf("legacy replay changed its receipt: %+v", got)
	}

	for _, firstWasLive := range []bool{true, false} {
		run := "delivery-offline"
		if firstWasLive {
			run = "delivery-live"
		}
		f.execution("task-"+run, run, "running", 1)
		confirmed := makeFailure(run, &start, "host_confirmed", "")
		unclocked := makeFailure(run, nil, "", "")
		first, second := confirmed, unclocked
		if !firstWasLive {
			first, second = unclocked, confirmed
		}
		if err := f.store.RecordDeliveryFailure(f.ctx, first); err != nil {
			t.Fatal(err)
		}
		prior = read(first.EventID)
		if err := f.store.RecordDeliveryFailure(f.ctx, second); err != nil {
			t.Fatal(err)
		}
		if got := read(first.EventID); got.OccurredAt != prior.OccurredAt || got.TimeBasis != first.TimeBasis || got.RecordedAt != prior.RecordedAt {
			t.Fatalf("rejected delivery changed its first receipt: %+v", got)
		}
	}
}
