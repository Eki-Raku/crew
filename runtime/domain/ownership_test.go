package domain

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"strings"
	"testing"
	"time"
)

func recoveryData(t *testing.T, project, request, run string) Fact {
	t.Helper()
	trace, err := os.ReadFile("../../contracts/examples/recovery.jsonl")
	if err != nil {
		t.Fatal(err)
	}
	for _, line := range bytes.Split(trace, []byte("\n")) {
		if len(line) == 0 {
			continue
		}
		var msg struct {
			Event string `json:"event"`
			Data  object `json:"data"`
		}
		if err := json.Unmarshal(line, &msg); err != nil {
			t.Fatal(err)
		}
		if msg.Event == "execution.reconciled" && msg.Data["decision"] == "continue_original" {
			msg.Data["request_id"] = request
			msg.Data["execution_id"] = run
			msg.Data["session_id"] = "session-1"
			msg.Data["owner_epoch"] = 3
			msg.Data["evidence"].([]any)[0].(object)["checked_at"] = time.Now().UTC().Format(time.RFC3339Nano)
			raw, err := json.Marshal(msg.Data)
			if err != nil {
				t.Fatal(err)
			}
			return Fact{ProjectID: project, EventID: "trusted-receipt", SourceKind: "runner", SourceRef: "runner-1", Data: raw}
		}
	}
	t.Fatal("missing recovery fixture")
	return Fact{}
}
func assertCode(t *testing.T, err error, code string) {
	t.Helper()
	var f *failure
	if !errors.As(err, &f) || f.Code != code {
		t.Fatalf("want %s; got %v", code, err)
	}
}
func bind(t *testing.T, s *Store) SessionBinding {
	t.Helper()
	b := SessionBinding{ProjectID: "project-daily", EmployeeID: "employee-coordinator", ExecutionID: "run-1", SessionID: "session-1",
		RunnerID: "runner-1", Harness: "codex", ProviderScope: "local-account", NativeID: "native-1", UpstreamRef: "job-1"}
	if err := s.BindSession(context.Background(), b); err != nil {
		t.Fatal(err)
	}
	return b
}
func TestDurableHandbackAndAdmission(t *testing.T) {
	dir := t.TempDir()
	s := openStore(t, dir, fixtureVerifier)
	initializeTeam(t, s)
	ctx := context.Background()
	b := bind(t, s)
	if err := s.BindSession(ctx, b); err != nil {
		t.Fatal(err)
	}
	ownerCmd := func(key, op string, epoch int) json.RawMessage {
		return payload(t, key, op, object{"project_id": b.ProjectID, "session_id": b.SessionID, "expected_epoch": epoch})
	}
	take := ownerCmd("take", "session.takeover", 1)
	initial, err := s.Call(ctx, take)
	if err != nil || !bytes.Contains(initial, []byte(`"ok":true`)) {
		t.Fatalf("%s %v", initial, err)
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	s = openStore(t, dir, nil)
	o, err := s.SessionOwner(ctx, b.ProjectID, b.SessionID)
	if err != nil || o.Owner != "human" || o.Epoch != 2 {
		t.Fatal(o, err)
	}
	sendCount := 0
	send := func() error { sendCount++; return nil }
	assertCode(t, s.WithAutomaticInput(ctx, b.ProjectID, b.ExecutionID, b.SessionID, 2, send), "human_owned")
	call(t, s, ownerCmd("return", "session.handback", 2), "")
	wrong := recoveryData(t, b.ProjectID, "return", "run-foreign")
	assertCode(t, s.RecordHandback(ctx, wrong), "revision_conflict")
	correct := recoveryData(t, b.ProjectID, "return", b.ExecutionID)
	var data object
	if err := json.Unmarshal(correct.Data, &data); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"request_id", "session_id", "owner_epoch"} {
		foreign := correct
		altered := map[string]any{}
		for k, v := range data {
			altered[k] = v
		}
		altered[key] = "other"
		want := "revision_conflict"
		if key == "session_id" {
			want = "not_found"
		}
		if key == "owner_epoch" {
			altered[key] = 6
		}
		foreign.Data, _ = json.Marshal(altered)
		assertCode(t, s.RecordHandback(ctx, foreign), want)
	}
	still, err := s.SessionOwner(ctx, b.ProjectID, b.SessionID)
	if err != nil || still.Owner != "reconciling" || still.Epoch != 3 || still.PendingRequestID != "return" {
		t.Fatal(still, err)
	}
	poll := call(t, s, payload(t, "checkpoint", "project.read", object{"project_id": b.ProjectID}), "").Data
	if poll["through_seq"] != float64(3) {
		t.Fatal("a rejected report advanced the cursor", poll)
	}
	if err := s.RecordHandback(ctx, correct); err != nil {
		t.Fatal(err)
	}
	if err := s.RecordHandback(ctx, correct); err != nil {
		t.Fatal("receipt replay", err)
	}
	second, err := s.Call(ctx, take)
	if err != nil || !bytes.Equal(initial, second) {
		t.Fatal("committed takeover replay changed", string(second), err)
	}
	assertCode(t, s.WithAutomaticInput(ctx, b.ProjectID, b.ExecutionID, b.SessionID, 2, send), "revision_conflict")
	assertCode(t, s.WithAutomaticInput(ctx, b.ProjectID, "other", b.SessionID, 4, send), "revision_conflict")
	if err := s.WithAutomaticInput(ctx, b.ProjectID, b.ExecutionID, b.SessionID, 4, send); err != nil {
		t.Fatal(err)
	}
	enabled := payload(t, "disable", "channel.enable", object{"channel_id": "channel-local", "enabled": false})
	call(t, s, enabled, "")
	assertCode(t, s.WithDispatchAdmission(ctx, b.ProjectID, b.EmployeeID, "channel-local", send), "ineligible")
	if err := s.WithAutomaticInput(ctx, b.ProjectID, b.ExecutionID, b.SessionID, 4, send); err != nil {
		t.Fatal(err)
	}
	call(t, s, payload(t, "enable", "channel.enable", object{"channel_id": "channel-local", "enabled": true}), "")
	call(t, s, payload(t, "archive", "employee.archive", object{"employee_id": b.EmployeeID, "archived": true}), "")
	assertCode(t, s.WithDispatchAdmission(ctx, b.ProjectID, b.EmployeeID, "channel-local", send), "ineligible")
	call(t, s, payload(t, "unarchive", "employee.archive", object{"employee_id": b.EmployeeID, "archived": false}), "")
	if err := s.WithDispatchAdmission(ctx, b.ProjectID, b.EmployeeID, "channel-local", send); err != nil {
		t.Fatal(err)
	}
	if sendCount != 3 {
		t.Fatal("blocked side effect invoked", sendCount)
	}
}
func TestObservationTimeBoundsAndReplay(t *testing.T) {
	dir := t.TempDir()
	s := openStore(t, dir, fixtureVerifier)
	initializeTeam(t, s)
	b := bind(t, s)
	ctx := context.Background()
	from := "2026-01-02T10:00:00.0000000002Z"
	fact := func(id string, to any) Fact {
		payload := object{"execution_id": b.ExecutionID, "connection": "reconciling", "last_sync_at": nil,
			"gaps": []object{{"from": from, "to": to, "coverage": "unknown", "reason": "Disconnected."}}}
		raw, _ := json.Marshal(payload)
		return Fact{ProjectID: b.ProjectID, EventID: id, SourceKind: "aggregator", SourceRef: "desktop-1", Data: raw}
	}
	assertCode(t, s.RecordObservation(ctx, fact("bad", "2026-01-02T10:00:00.0000000001Z")), "invalid_request")
	for _, tc := range []struct {
		id string
		to any
	}{{"open", nil}, {"equal", from}, {"later", "2026-01-02T10:00:01Z"}} {
		f := fact(tc.id, tc.to)
		if err := s.RecordObservation(ctx, f); err != nil {
			t.Fatal(err)
		}
		if err := s.RecordObservation(ctx, f); err != nil {
			t.Fatal(err)
		}
	}
	assertCode(t, s.RecordObservation(ctx, fact("open", from)), "idempotency_conflict")
	v := call(t, openStore(t, dir, nil), payload(t, "view", "project.read", object{"project_id": b.ProjectID}), "").Data
	if v["through_seq"] != float64(4) || len(v["observations"].([]any)) != 1 {
		t.Fatal(v)
	}
}
func TestTakeoverWaitsForInFlightWrite(t *testing.T) {
	dir := t.TempDir()
	s := openStore(t, dir, fixtureVerifier)
	initializeTeam(t, s)
	b := bind(t, s)
	other := openStore(t, dir, nil)
	entered, release := make(chan struct{}), make(chan struct{})
	sent, taken := make(chan error, 1), make(chan error, 1)
	ctx := context.Background()
	go func() {
		sent <- s.WithAutomaticInput(ctx, b.ProjectID, b.ExecutionID, b.SessionID, 1, func() error { close(entered); <-release; return nil })
	}()
	<-entered
	take := payload(t, "user-take", "session.takeover", object{"project_id": b.ProjectID, "session_id": b.SessionID, "expected_epoch": 1})
	go func() {
		out, err := other.Call(ctx, take)
		if err == nil && !strings.Contains(string(out), `"ok":true`) {
			err = errors.New(string(out))
		}
		taken <- err
	}()
	select {
	case <-taken:
		close(release)
		t.Fatal("takeover passed an active write")
	case <-time.After(30 * time.Millisecond):
	}
	close(release)
	if err := <-sent; err != nil {
		t.Fatal(err)
	}
	if err := <-taken; err != nil {
		t.Fatal(err)
	}
	assertCode(t, s.WithAutomaticInput(ctx, b.ProjectID, b.ExecutionID, b.SessionID, 1, func() error { t.Fatal("stale input executed"); return nil }), "revision_conflict")
}

func TestUpgradeKeepsFirstStoreDataAndReceipts(t *testing.T) {
	dir := t.TempDir()
	s := openStore(t, dir, fixtureVerifier)
	initializeTeam(t, s)
	original, err := s.Call(context.Background(), byID(t, "connect-main"))
	if err != nil {
		t.Fatal(err)
	}
	// Reproduce the first shipped M0 database schema with real committed records.
	if _, err = s.db.Exec("DROP TABLE channel_bindings; DROP TABLE update_attempts; DROP TABLE work_conflicts; DROP TABLE config_history; DROP TABLE run_updates; DROP TABLE artifacts; DROP TABLE executions; DROP TABLE tasks; DROP TABLE work_heads; DROP TABLE project_materials; DROP TABLE observations; DROP TABLE owner_commands; DROP TABLE session_owners; PRAGMA user_version=1"); err != nil {
		t.Fatal(err)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	upgraded := openStore(t, dir, nil)
	again, err := upgraded.Call(context.Background(), byID(t, "connect-main"))
	if err != nil || !bytes.Equal(original, again) {
		t.Fatal("v1 receipt changed", err)
	}
	view := call(t, upgraded, byID(t, "show-team"), "")
	if len(view.Data["employees"].([]any)) != 2 {
		t.Fatal("lost organization on upgrade")
	}
	b := bind(t, upgraded)
	mismatch := b
	mismatch.UpstreamRef = "different-job"
	assertCode(t, upgraded.BindSession(context.Background(), mismatch), "revision_conflict")
}

func TestHandbackRejectsAdverseEvidenceAfterReopen(t *testing.T) {
	dir := t.TempDir()
	s := openStore(t, dir, fixtureVerifier)
	initializeTeam(t, s)
	b := bind(t, s)
	ctx := context.Background()
	for i, op := range []string{"session.takeover", "session.handback"} {
		key := "take"
		if i == 1 {
			key = "return"
		}
		call(t, s, payload(t, key, op, object{"project_id": b.ProjectID, "session_id": b.SessionID, "expected_epoch": i + 1}), "")
	}
	for _, bad := range []string{"failed", "unknown", "not_run", "stale", "wrong_source", "mixed"} {
		if err := s.Close(); err != nil {
			t.Fatal(err)
		}
		s = openStore(t, dir, nil)
		f := recoveryData(t, b.ProjectID, "return", b.ExecutionID)
		f.EventID = "check-" + bad
		var r recovery
		if err := json.Unmarshal(f.Data, &r); err != nil {
			t.Fatal(err)
		}
		code := "reconcile_required"
		switch bad {
		case "stale":
			r.Evidence[0].CheckedAt = "2020-01-01T00:00:00Z"
		case "wrong_source":
			f.SourceRef = "another-runner"
			code = "revision_conflict"
		case "mixed":
			extra := r.Evidence[0]
			extra.Outcome = "failed"
			r.Evidence = append(r.Evidence, extra)
		default:
			r.Evidence[0].Outcome = bad
		}
		f.Data, _ = json.Marshal(r)
		assertCode(t, s.RecordHandback(ctx, f), code)
		assertCode(t, s.RecordHandback(ctx, f), code)
		o, err := s.SessionOwner(ctx, b.ProjectID, b.SessionID)
		if err != nil || o.Epoch != 3 || o.Owner != "reconciling" {
			t.Fatal(o, err)
		}
		assertCode(t, s.WithAutomaticInput(ctx, b.ProjectID, b.ExecutionID, b.SessionID, 3, func() error { t.Fatal("sent input"); return nil }), "human_owned")
	}
	f := recoveryData(t, b.ProjectID, "return", b.ExecutionID)
	if err := s.RecordHandback(ctx, f); err != nil {
		t.Fatal(err)
	}
	o, err := s.SessionOwner(ctx, b.ProjectID, b.SessionID)
	if err != nil || o.Epoch != 4 || o.Owner != "automation" {
		t.Fatal(o, err)
	}
}
