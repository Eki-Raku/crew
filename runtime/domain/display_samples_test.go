package domain

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

const displayAttempt = "2026-01-02T00:00:01Z"

func displayWindow(t *testing.T, channel, source, at, window string, value float64) json.RawMessage {
	t.Helper()
	status := "available"
	if value == 0 {
		status = "exhausted"
	}
	return asJSON(t, object{"channel_id": channel, "quota_group_id": nil, "measure": "quota", "value": value,
		"unit": "fraction", "scope": "remaining", "sampled_at": at, "status": status, "estimated": false,
		"meter": object{"source": source, "window": object{"id": window, "label": window}}})
}

func displayTestBatch(t *testing.T, channel, source string) DisplaySampleBatch {
	t.Helper()
	return DisplaySampleBatch{ID: "sample-batch", Source: source, AttemptedAt: displayAttempt,
		Readings: []json.RawMessage{displayWindow(t, channel, source, displayAttempt, "5h", 1)}}
}

func editDisplayReading(t *testing.T, batch *DisplaySampleBatch, edit func(object, object)) {
	t.Helper()
	var sample object
	if err := json.Unmarshal(batch.Readings[0], &sample); err != nil {
		t.Fatal(err)
	}
	edit(sample, sample["meter"].(map[string]any))
	batch.Readings = []json.RawMessage{asJSON(t, sample)}
}

func displayEvents(t *testing.T, s *Store) int {
	t.Helper()
	return monitorScalar[int](t, s.db, "SELECT count(*) FROM events WHERE json_extract(body,'$.event')='resource.observed'")
}

func TestChannelCollectorSettings(t *testing.T) {
	f := newTaskEventFixture(t)
	s, ctx := f.store, f.ctx
	channel, other := mvpChannel(f.project, "codex"), mvpChannel(f.project, "antigravity")
	assertSettings := func(id string, enabled bool, reason *string) {
		t.Helper()
		got, err := s.ChannelCollectorSettings(ctx, id)
		if err != nil || !reflect.DeepEqual(got, ChannelCollectorSettings{enabled, reason}) {
			t.Fatalf("channel %s settings: %+v (%v)", id, got, err)
		}
	}
	assertSettings(channel, true, nil)
	if minutes, err := s.CollectionIntervalMinutes(ctx); err != nil || minutes != 15 {
		t.Fatalf("default interval: %d (%v)", minutes, err)
	}
	for _, reason := range []string{"user", "tos_blocked"} {
		if err := s.SetChannelCollectorSettings(ctx, channel, ChannelCollectorSettings{false, &reason}); err != nil {
			t.Fatal(err)
		}
		assertSettings(channel, false, &reason)
		assertSettings(other, true, nil)
	}
	invalidReason, tos := "arbitrary", "tos_blocked"
	assertCode(t, s.SetChannelCollectorSettings(ctx, channel, ChannelCollectorSettings{false, &invalidReason}), "invalid_request")
	assertCode(t, s.SetChannelCollectorSettings(ctx, channel, ChannelCollectorSettings{true, &tos}), "invalid_request")
	assertCode(t, s.SetChannelCollectorSettings(ctx, "missing", ChannelCollectorSettings{true, nil}), "not_found")
	assertSettings(channel, false, &tos)
	if err := s.SetChannelCollectorSettings(ctx, channel, ChannelCollectorSettings{true, nil}); err != nil {
		t.Fatal(err)
	}
	assertSettings(channel, true, nil)
	for _, minutes := range []int{5, 1440} {
		if err := s.SetCollectionIntervalMinutes(ctx, minutes); err != nil {
			t.Fatal(err)
		}
		if got, err := s.CollectionIntervalMinutes(ctx); err != nil || got != minutes {
			t.Fatalf("interval %d: %d (%v)", minutes, got, err)
		}
	}
	for _, minutes := range []int{-1, 0, 4, 1441} {
		assertCode(t, s.SetCollectionIntervalMinutes(ctx, minutes), "invalid_request")
	}
	if _, err := s.db.Exec("UPDATE quota_collector_settings SET interval_minutes=5.5"); err == nil {
		t.Fatal("database accepted a fractional interval")
	}
	if got, err := s.CollectionIntervalMinutes(ctx); err != nil || got != 1440 {
		t.Fatalf("invalid intervals changed the selected interval: %d (%v)", got, err)
	}
}

func fixtureDisplayProgram(t *testing.T) MVPExecutable {
	t.Helper()
	path := filepath.Join(t.TempDir(), "fixture-cli")
	if err := os.WriteFile(path, []byte("offline fixture"), 0700); err != nil {
		t.Fatal(err)
	}
	return func(app string) (string, error) {
		if app != "codex" {
			return "", errors.New("unexpected fixture program")
		}
		return path, nil
	}
}

func TestManualDisplayBatchAndAttemptOrder(t *testing.T) {
	f := newTaskEventFixture(t)
	s, ctx := f.store, f.ctx
	resolve := fixtureDisplayProgram(t)
	channel := mvpChannel(f.project, "codex")
	binding, err := mvpLocalBinding(config{Harness: "codex", ChannelID: channel}, resolve)
	if err != nil {
		t.Fatal(err)
	}
	target := ManualDisplayTarget{f.project, channel, "monitor-refresh", binding.DisplayRoute()}
	account := hash([]byte("configured-account@example.invalid"))
	read := func() *ChannelSampleState {
		t.Helper()
		state, err := s.ManualSampleState(ctx, target, "web", account)
		if err != nil {
			t.Fatal(err)
		}
		return state
	}
	if read() != nil {
		t.Fatal("initial state contains a sample")
	}
	attempt := func(id, at, code string) {
		t.Helper()
		if err := s.RecordManualDisplay(ctx, target, DisplaySampleBatch{ID: id, Source: "web", AttemptedAt: at,
			AccountRef: account, ErrorCode: code}, resolve); err != nil {
			t.Fatal(err)
		}
	}
	const latest = "2026-01-02T00:00:02Z"
	attempt("already-failed", latest, "auth_expired")
	if state := read(); state == nil || state.LastErrorCode == nil || *state.LastErrorCode != "auth_expired" || state.LastSuccessAt != nil || displayEvents(t, s) != 0 {
		t.Fatalf("failure created a sample or lost status: %+v", state)
	}
	batch := displayTestBatch(t, channel, "web")
	batch.AccountRef = account
	batch.Readings = append(batch.Readings, displayWindow(t, channel, "web", displayAttempt, "weekly", .5))

	// Inject a failure after the window writes and verify the whole batch rolls back.
	f.exec(`CREATE TRIGGER test_display_rollback BEFORE INSERT ON channel_sample_state
		WHEN NEW.last_success_event_id IS NOT NULL BEGIN SELECT raise(ABORT,'injected state failure'); END`)
	if err := s.RecordManualDisplay(ctx, target, batch, resolve); err == nil || displayEvents(t, s) != 0 || read().LastSuccessAt != nil {
		t.Fatalf("failed batch published a partial sample: %v", err)
	}
	f.exec("DROP TRIGGER test_display_rollback")
	if err := s.RecordManualDisplay(ctx, target, batch, resolve); err != nil {
		t.Fatal(err)
	}
	state := read()
	if state.LatestAttemptAt != latest || state.LastErrorCode == nil || *state.LastErrorCode != "auth_expired" ||
		state.LastSuccessAt == nil || *state.LastSuccessAt != displayAttempt || state.LastSuccessEventID == nil ||
		state.BindingRevision != nil || state.AccountRef == nil || *state.AccountRef != account || state.BindingIdentity == "" {
		t.Fatalf("delayed success did not retain the newer failure and identity: %+v", state)
	}
	if got := monitorScalar[int](t, s.db, `SELECT count(*) FROM events WHERE json_extract(body,'$.event')='resource.observed'
		AND json_type(body,'$.data.execution_id') IS NULL AND json_type(body,'$.data.meter.binding_revision') IS NULL
		AND json_extract(body,'$.data.meter.account_ref')=?`, account); got != 2 {
		t.Fatalf("expected two unbound parsed window facts, got %d", got)
	}

	newSuccess := batch
	newSuccess.ID = "latest-success"
	newSuccess.AttemptedAt = "2026-01-02T00:00:02.0000000001Z"
	if err := s.RecordManualDisplay(ctx, target, newSuccess, resolve); err != nil {
		t.Fatal(err)
	}
	state = read()
	if state.LatestAttemptAt != newSuccess.AttemptedAt || state.LastErrorCode != nil || state.LastErrorAt != nil || *state.LastSuccessAt != newSuccess.AttemptedAt {
		t.Fatalf("new success did not clear failure: %+v", state)
	}
	attempt("arrived-late", "2026-01-02T00:00:02.0000Z", "request_failed")
	attempt("same-instant", "2026-01-02T00:00:02.00000000010Z", "rate_limited")
	if got := read(); !reflect.DeepEqual(got, state) {
		t.Fatalf("old or tied failure replaced success: %+v", got)
	}
	newSuccess.AttemptedAt = "2026-01-02T00:00:03Z"
	if err := s.RecordManualDisplay(ctx, target, newSuccess, resolve); err != nil {
		t.Fatal(err)
	}
	if got := read(); !reflect.DeepEqual(got, state) || displayEvents(t, s) != 4 {
		t.Fatalf("replay extended freshness or duplicated a reading: %+v", got)
	}
	conflictBatch := newSuccess
	editDisplayReading(t, &conflictBatch, func(sample, _ object) { sample["value"] = .75 })
	assertCode(t, s.RecordManualDisplay(ctx, target, conflictBatch, resolve), "idempotency_conflict")
	for _, identity := range []ManualDisplayTarget{
		{f.project, channel, "other-monitor-context", binding.DisplayRoute()},
		{f.project, channel, target.Scope, DisplaySampleRoute{AppID: "codex", ExecutablePath: "/another-installation"}},
	} {
		if got, err := s.ManualSampleState(ctx, identity, "web", account); err != nil || got != nil {
			t.Fatalf("cross-context cached value: %+v (%v)", got, err)
		}
	}
	if got, err := s.ManualSampleState(ctx, target, "web", hash([]byte("different account"))); err != nil || got != nil {
		t.Fatalf("cross-account cached value: %+v (%v)", got, err)
	}

	for _, code := range []string{"parse_failed", "not_signed_in", "cli_missing", "rate_limited", "tos_blocked", "disabled"} {
		attempt("failure-"+code, "2026-01-02T00:00:04Z", code)
	}
	if got := read(); got.LastSuccessEventID == nil || state.LastSuccessEventID == nil || *got.LastSuccessEventID != *state.LastSuccessEventID || displayEvents(t, s) != 4 {
		t.Fatalf("failed attempts did not preserve previous reading: %+v", got)
	}
	if _, err := s.db.Exec("UPDATE channel_sample_state SET last_error_code='arbitrary'"); err == nil {
		t.Fatal("database accepted an unknown collection failure")
	}
}

func TestManualDisplayRejectsUnverifiedReadings(t *testing.T) {
	f := newTaskEventFixture(t)
	s, ctx := f.store, f.ctx
	resolve := fixtureDisplayProgram(t)
	channel := mvpChannel(f.project, "codex")
	binding, err := mvpLocalBinding(config{Harness: "codex", ChannelID: channel}, resolve)
	if err != nil {
		t.Fatal(err)
	}
	target := ManualDisplayTarget{f.project, channel, "monitor-refresh", binding.DisplayRoute()}
	for _, tc := range []struct {
		name, code string
		edit       func(*ManualDisplayTarget, *DisplaySampleBatch)
	}{
		{"wrong project", "not_found", func(target *ManualDisplayTarget, _ *DisplaySampleBatch) { target.ProjectID = "unregistered" }},
		{"wrong channel", "not_found", func(target *ManualDisplayTarget, _ *DisplaySampleBatch) { target.ChannelID = "unregistered" }},
		{"wrong program", "revision_conflict", func(target *ManualDisplayTarget, _ *DisplaySampleBatch) { target.Route.ExecutablePath += "-stale" }},
		{"wrong profile", "revision_conflict", func(target *ManualDisplayTarget, _ *DisplaySampleBatch) { target.Route.ProviderScope += "-stale" }},
		{"unknown source", "invalid_request", func(_ *ManualDisplayTarget, batch *DisplaySampleBatch) { batch.Source = "agy-usage" }},
		{"meter source mismatch", "revision_conflict", func(_ *ManualDisplayTarget, batch *DisplaySampleBatch) { batch.Source = "app-server" }},
		{"unverified account", "invalid_request", func(_ *ManualDisplayTarget, batch *DisplaySampleBatch) { batch.AccountRef = "plain-profile" }},
		{"invented failure code", "invalid_request", func(_ *ManualDisplayTarget, batch *DisplaySampleBatch) {
			batch.ErrorCode, batch.Readings = "unknown", nil
		}},
		{"failure with a number", "invalid_request", func(_ *ManualDisplayTarget, batch *DisplaySampleBatch) { batch.ErrorCode = "auth_expired" }},
		{"borrowed run", "invalid_request", func(_ *ManualDisplayTarget, batch *DisplaySampleBatch) {
			editDisplayReading(t, batch, func(sample, _ object) { sample["execution_id"] = "another-run" })
		}},
		{"unproven shared pool", "invalid_request", func(_ *ManualDisplayTarget, batch *DisplaySampleBatch) {
			editDisplayReading(t, batch, func(sample, _ object) { sample["quota_group_id"] = "shared" })
		}},
		{"invented revision", "revision_conflict", func(_ *ManualDisplayTarget, batch *DisplaySampleBatch) {
			editDisplayReading(t, batch, func(_, meter object) { meter["binding_revision"] = 1 })
		}},
		{"without meter", "invalid_request", func(_ *ManualDisplayTarget, batch *DisplaySampleBatch) {
			editDisplayReading(t, batch, func(sample, _ object) { delete(sample, "meter") })
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			target := target
			batch := displayTestBatch(t, channel, "web")
			tc.edit(&target, &batch)
			assertCode(t, s.RecordManualDisplay(ctx, target, batch, resolve), tc.code)
		})
	}
	reason := "tos_blocked"
	if err := s.SetChannelCollectorSettings(ctx, channel, ChannelCollectorSettings{false, &reason}); err != nil {
		t.Fatal(err)
	}
	assertCode(t, s.RecordManualDisplay(ctx, target, displayTestBatch(t, channel, "web"), resolve), "revision_conflict")
	if got := monitorScalar[int](t, s.db, "SELECT count(*) FROM channel_sample_state"); got != 0 || displayEvents(t, s) != 0 {
		t.Fatal("rejected requests left sample state or events")
	}
	if err := s.RecordManualDisplay(ctx, target, displayTestBatch(t, channel, "app-server"), resolve); err != nil {
		t.Fatalf("official fallback failed after web was disabled: %v", err)
	}
	missing := target
	missing.Route.ExecutablePath = ""
	missingCLI := func(string) (string, error) { return "", os.ErrNotExist }
	failure := DisplaySampleBatch{ID: "missing", Source: "app-server", AttemptedAt: displayAttempt, ErrorCode: "cli_missing"}
	if err := s.RecordManualDisplay(ctx, missing, failure, missingCLI); err != nil {
		t.Fatal(err)
	}
	state, err := s.ManualSampleState(ctx, missing, failure.Source, "")
	if err != nil || state == nil || state.LastErrorCode == nil || *state.LastErrorCode != "cli_missing" ||
		state.LastSuccessEventID != nil || displayEvents(t, s) != 1 {
		t.Fatalf("missing program inherited another route's reading: %+v (%v)", state, err)
	}
}

func TestExecutionDisplayLeavesAdmissionUnchanged(t *testing.T) {
	ctx := context.Background()
	team := newQuotaTeam(t)
	s := team.store
	_, exit := team.start(t, "display-run", worker)
	in, err := s.ExecutionIntent(ctx, proj, "display-run")
	if err != nil {
		t.Fatal(err)
	}
	b := in.Binding
	target := ExecutionDisplayTarget{proj, in.ChannelID, in.ExecutionID, exit.RunnerID, exit.NativeID, b.DisplayRoute()}
	quotaFact(t, s, in.ExecutionID, in.ChannelID, "exhausted", "quota", false)
	if err := quotaState(t, s, in.ExecutionID, "waiting_quota"); err != nil {
		t.Fatal(err)
	}
	before := displayEvents(t, s)
	for _, tc := range []struct {
		name, code string
		edit       func(*ExecutionDisplayTarget, *DisplaySampleBatch)
	}{
		{"project", "not_found", func(target *ExecutionDisplayTarget, _ *DisplaySampleBatch) { target.ProjectID = "other-project" }},
		{"runner", "revision_conflict", func(target *ExecutionDisplayTarget, _ *DisplaySampleBatch) { target.RunnerID = "other-runner" }},
		{"session", "revision_conflict", func(target *ExecutionDisplayTarget, _ *DisplaySampleBatch) { target.NativeSessionID = "other-session" }},
		{"route", "revision_conflict", func(target *ExecutionDisplayTarget, _ *DisplaySampleBatch) {
			target.Route.ExecutablePath += "-different"
		}},
		{"route revision", "revision_conflict", func(target *ExecutionDisplayTarget, _ *DisplaySampleBatch) { target.Route.BindingRevision++ }},
		{"meter revision", "revision_conflict", func(_ *ExecutionDisplayTarget, batch *DisplaySampleBatch) {
			editDisplayReading(t, batch, func(_, meter object) { meter["binding_revision"] = b.Revision + 1 })
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			target := target
			batch := displayTestBatch(t, in.ChannelID, "rollout")
			tc.edit(&target, &batch)
			assertCode(t, s.RecordExecutionDisplay(ctx, target, batch), tc.code)
		})
	}
	if got := displayEvents(t, s); got != before {
		t.Fatalf("rejected execution receipts added %d events", got-before)
	}
	batch := displayTestBatch(t, in.ChannelID, "rollout")
	for range 2 {
		if err := s.RecordExecutionDisplay(ctx, target, batch); err != nil {
			t.Fatal(err)
		}
	}
	if got := monitorScalar[int](t, s.db, "SELECT binding_revision FROM channel_sample_state"); got != b.Revision {
		t.Fatalf("stored revision %d, want %d", got, b.Revision)
	}
	manual := ManualDisplayTarget{proj, in.ChannelID, "manual-monitor", b.DisplayRoute()}
	if err := s.RecordManualDisplay(ctx, manual, displayTestBatch(t, in.ChannelID, "app-server"), nil); err != nil {
		t.Fatal(err)
	}
	if group, status, err := quotaAt(ctx, s.db, b, in.Model); err != nil || group != "shared" || status != "exhausted" {
		t.Fatalf("display writes changed quotaAt: %q %q (%v)", group, status, err)
	}
	if id, err := s.ReserveQuotaContinuation(ctx, exit); err != nil || id != "" {
		t.Fatalf("display writes reserved a successor: %q (%v)", id, err)
	}
	assertCode(t, s.WithDispatchAdmission(ctx, proj, "sibling", "sibling", func() error {
		t.Fatal("display writes admitted an exhausted binding")
		return nil
	}), "ineligible")
	if got := displayEvents(t, s); got != before+2 {
		t.Fatalf("got %d total resource events, want %d", got, before+2)
	}
}

func TestMVPExecutionDisplayRequiresAttemptAndBoundSession(t *testing.T) {
	f := newTaskEventFixture(t)
	ctx, s, resolve := f.ctx, f.store, fixtureDisplayProgram(t)
	task := f.call("task.create", "display-task", object{"project_id": f.project, "title": "读数测试", "employee_id": f.employee,
		"objective": "核对读数归属", "acceptance": []string{"有回执"}}).Data.(object)["task_id"]
	reply, err := s.CallMVP(ctx, MVPRequest{Op: "task.dispatch", ID: "display-run", Data: asJSON(t,
		object{"project_id": f.project, "task_id": task, "employee_id": f.employee})}, resolve)
	if err != nil || !reply.OK {
		t.Fatalf("dispatch: %+v (%v)", reply, err)
	}
	run := reply.Data.(object)["execution_id"].(string)
	in, err := s.ExecutionIntent(ctx, f.project, run)
	if err != nil {
		t.Fatal(err)
	}
	target := ExecutionDisplayTarget{f.project, in.ChannelID, run, "display-runner", "bound-native-session", in.Binding.DisplayRoute()}
	batch := displayTestBatch(t, in.ChannelID, "rollout")
	assertCode(t, s.RecordExecutionDisplay(ctx, target, batch), "revision_conflict")
	if _, err := s.ClaimExecution(ctx, f.project, run, target.RunnerID); err != nil {
		t.Fatal(err)
	}
	if err := s.WithExecutionAdmission(ctx, f.project, run, target.RunnerID, func() error { return nil }); err != nil {
		t.Fatal(err)
	}
	assertCode(t, s.RecordExecutionDisplay(ctx, target, batch), "revision_conflict")
	if err := s.BindSession(ctx, SessionBinding{ProjectID: f.project, ExecutionID: run, EmployeeID: f.employee,
		SessionID: "session-local", RunnerID: target.RunnerID, Harness: in.Harness, ProviderScope: in.Binding.ProviderScope,
		NativeID: target.NativeSessionID, UpstreamRef: "fixture-process"}); err != nil {
		t.Fatal(err)
	}
	wrongRoute := target
	wrongRoute.Route.ProviderScope += "-other"
	assertCode(t, s.RecordExecutionDisplay(ctx, wrongRoute, batch), "revision_conflict")
	f.exec("UPDATE executions SET intent='{}' WHERE id=?", run)
	assertCode(t, s.RecordExecutionDisplay(ctx, target, batch), "revision_conflict")
	f.exec("UPDATE executions SET intent=? WHERE id=?", asJSON(t, in), run)
	if got := displayEvents(t, s); got != 0 {
		t.Fatalf("invalid execution readings produced %d facts", got)
	}
	if err := s.RecordExecutionDisplay(ctx, target, batch); err != nil {
		t.Fatal(err)
	}
	if got := monitorScalar[int](t, s.db, `SELECT count(*) FROM events WHERE json_extract(body,'$.event')='resource.observed'
		AND json_extract(body,'$.data.execution_id')=? AND json_type(body,'$.data.meter.binding_revision') IS NULL`, run); got != 1 {
		t.Fatalf("execution reading lost its ownership or invented a revision: %d", got)
	}
	if got := monitorScalar[int](t, s.db, "SELECT count(*) FROM channel_sample_state WHERE binding_revision IS NULL"); got != 1 {
		t.Fatalf("unverified binding revision was set: %d", got)
	}
}
