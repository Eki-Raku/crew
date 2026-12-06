package domain

import (
	"encoding/json"
	"path/filepath"
	"reflect"
	"testing"
	"time"

	q "crew.local/runtime/internal/quotareading"
	"crew.local/runtime/usagescan"
)

func TestQuotaDisplayRetention(t *testing.T) {
	f := newTaskEventFixture(t)
	resolve := fixtureDisplayProgram(t)
	targets, err := f.store.QuotaTargets(f.ctx, resolve)
	if err != nil || len(targets) != 2 {
		t.Fatalf("collector targets %+v: %v", targets, err)
	}
	var target QuotaTarget
	for _, t := range targets {
		if t.Route.AppID == "codex" {
			target = t
		}
	}
	at := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	account := hash([]byte("fixture-identity"))
	record := func(src, ref string, stamp time.Time, readings ...q.Window) {
		t.Helper()
		b := QuotaDisplayBatch(target.ChannelID, src, ref, "", stamp, readings)
		if err := f.store.RecordManualDisplay(f.ctx, target.ManualDisplayTarget, b, resolve); err != nil {
			t.Fatal(err)
		}
	}
	w := func(name string, remaining float64) q.Window { return q.Remaining(name, "", remaining, nil) }
	record("web", account, at.Add(time.Minute), w("five_hour", .8), w("seven_day", .9))
	record("web", account, at.Add(2*time.Minute), w("five_hour", .2))
	record("web", account, at.Add(3*time.Minute), w("five_hour", .6))
	record("web", account, at.Add(4*time.Minute), w("five_hour", .5))
	record("web", account, at.Add(time.Hour), w("five_hour", .4))
	// A same-hour second account retains its own series.
	other := hash([]byte("second-fixture-identity"))
	record("web", other, at.Add(5*time.Minute), w("five_hour", .7))
	record("web", other, at.Add(90*24*time.Hour), w("five_hour", .3))
	before := displayEvents(t, f.store)
	permits := monitorScalar[int](t, f.store.db, "SELECT count(*) FROM quota_samples")
	fakeNow := at.Add(90*24*time.Hour + time.Hour + 30*time.Minute)
	history := func() []QuotaReading {
		t.Helper()
		got, err := f.store.QuotaDisplayHistory(f.ctx, f.project, target.ChannelID, at, at.Add(91*24*time.Hour))
		if err != nil {
			t.Fatal(err)
		}
		return got
	}
	if got := history(); len(got) != 8 {
		t.Fatalf("raw samples %v", got)
	}
	if err := f.store.CompactQuotaDisplay(f.ctx, fakeNow); err != nil {
		t.Fatal(err)
	}
	got := history()
	values := []float64{}
	for _, r := range got {
		values = append(values, r.Remaining)
	}
	if !reflect.DeepEqual(values, []float64{.9, .2, .5, .7, .4, .3}) || !got[3].BreakBefore {
		t.Fatalf("hourly minima, final values or account boundary lost: %+v", got)
	}
	if err := f.store.CompactQuotaDisplay(f.ctx, fakeNow); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(got, history()) || displayEvents(t, f.store) != before ||
		monitorScalar[int](t, f.store.db, "SELECT count(*) FROM quota_samples") != permits {
		t.Fatal("compaction changed raw events, admission, or previous projection")
	}
	if err := f.store.CompactQuotaDisplay(f.ctx, fakeNow.Add(-48*time.Hour)); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(got, history()) {
		t.Fatal("clock moved retention backwards")
	}
	raw, err := f.store.ReadResourceHistory(f.ctx, f.project, at.Format(time.RFC3339Nano), at.Add(91*24*time.Hour).Format(time.RFC3339Nano), 1<<30)
	if err != nil || len(raw) != before {
		t.Fatalf("original journal no longer replays: %d %v", len(raw), err)
	}
}

func TestQuotaPassiveUpdatesOnlyNewerNamedWindows(t *testing.T) {
	f := newTaskEventFixture(t)
	resolve := fixtureDisplayProgram(t)
	targets, err := f.store.QuotaTargets(f.ctx, resolve)
	if err != nil {
		t.Fatal(err)
	}
	var target QuotaTarget
	for _, c := range targets {
		if c.Route.AppID == "codex" {
			target = c
		}
	}
	at := time.Date(2026, 7, 1, 0, 0, 0, 0, time.UTC)
	record := func(source string, at time.Time, windows ...q.Window) {
		t.Helper()
		if err := f.store.RecordManualDisplay(f.ctx, target.ManualDisplayTarget, QuotaDisplayBatch(target.ChannelID, source, "", "", at, windows), resolve); err != nil {
			t.Fatal(err)
		}
	}
	read := func(w string, value float64) q.Window { return q.Remaining(w, "", value, nil) }
	record("web", at.Add(time.Minute), read("five_hour", .3), read("seven_day", .6))
	record("rollout", at, read("five_hour", .9))
	record("rollout", at.Add(time.Minute), read("five_hour", .95))
	record("rollout", at.Add(2*time.Minute), read("five_hour", .2))
	status, err := f.store.ReadQuotaStatus(f.ctx, target)
	if err != nil || len(status.Readings) != 2 || len(status.State) != 2 || status.Readings[0].Remaining != .2 ||
		status.Readings[1].Remaining != .6 || status.Readings[1].Source != "web" || displayEvents(t, f.store) != 3 {
		t.Fatalf("passive reading changed stale/other windows: %+v %v", status, err)
	}
}

func TestQuotaTOSStateAndSwitchAreAtomic(t *testing.T) {
	f := newTaskEventFixture(t)
	resolve := fixtureDisplayProgram(t)
	targets, err := f.store.QuotaTargets(f.ctx, resolve)
	if err != nil {
		t.Fatal(err)
	}
	var target QuotaTarget
	for _, candidate := range targets {
		if candidate.Route.AppID == "codex" {
			target = candidate
			break
		}
	}
	if target.ChannelID == "" {
		t.Fatal("Codex web quota target missing")
	}
	at := time.Date(2026, 7, 1, 0, 0, 0, 0, time.UTC)
	f.exec(`CREATE TRIGGER reject_quota_state BEFORE INSERT ON channel_sample_state BEGIN SELECT RAISE(ABORT,'fixture error'); END`)
	record := func() error {
		return f.store.RecordManualDisplay(f.ctx, target.ManualDisplayTarget, QuotaDisplayBatch(target.ChannelID, "web", "", "tos_blocked", at, nil), resolve)
	}
	if err := record(); err == nil {
		t.Fatal("fixture failure missing")
	}
	status, err := f.store.ReadQuotaStatus(f.ctx, target)
	if err != nil || !status.Settings.WebReadEnabled || len(status.State) != 0 {
		t.Fatalf("failed transaction changed settings: %+v (%v)", status, err)
	}
	f.exec("DROP TRIGGER reject_quota_state")
	if err := record(); err != nil {
		t.Fatal(err)
	}
	status, err = f.store.ReadQuotaStatus(f.ctx, target)
	if err != nil || status.Settings.WebReadEnabled || *status.Settings.DisabledReason != "tos_blocked" || len(status.State) != 1 ||
		*status.State[0].LastErrorCode != "tos_blocked" || len(status.Readings) != 0 || displayEvents(t, f.store) != 0 {
		t.Fatalf("unexpected TOS result: %+v (%v)", status, err)
	}
}

func TestQuotaRolloutImportsCrewBoundWindowWithoutUsage(t *testing.T) {
	f := newTaskEventFixture(t)
	f.execution("rollout-task", "rollout-run", "exited", 1)
	channel := mvpChannel(f.project, "codex")
	route := ChannelBinding{ChannelID: channel, AppID: "codex", Kind: "subscription", LocalSubscription: true,
		ProviderScope: "os-profile:codex-default"}
	in := DispatchIntent{ProjectID: f.project, ChannelID: channel, ExecutionID: "rollout-run", Harness: "codex", Binding: route}
	f.exec(`UPDATE executions SET intent=?,body=json_set(body,'$.initial_config.channel_id',?,'$.initial_config.harness','codex') WHERE id='rollout-run'`,
		asJSON(t, in), channel)
	f.event("bind:rollout-run", "execution.started", taskEventAt, taskEventRecorded, source{"runner", "local-project-runner"},
		object{"execution_id": "rollout-run", "session": object{"id": "session-rollout-run", "native_id": "fixture-native"}})
	roots := usagescan.HomeRoots(t.TempDir())
	putUsageLog(t, roots.CodexSessions+"/rollout-2026-07-01T00-00-00-fixture-native.jsonl", []byte(
		`{"timestamp":"2026-07-01T00:00:00Z","type":"session_meta","payload":{"id":"fixture-native"}}`+"\n"+
			`{"timestamp":"2026-07-01T00:01:00Z","type":"event_msg","payload":{"type":"token_count","rate_limits":{"primary":{"used_percent":20,"window_minutes":10080,"resets_at":1783555200}}}}`+"\n"))
	stats := runUsageScan(t, f.store, roots)
	at := time.Date(2026, 7, 1, 0, 0, 0, 0, time.UTC)
	rows, err := f.store.QuotaDisplayHistory(f.ctx, f.project, mvpChannel(f.project, "codex"), at, at.Add(time.Hour))
	if err != nil || len(rows) != 1 || rows[0].Source != "rollout" || rows[0].Window != "seven_day" ||
		rows[0].Remaining != .8 || stats.Imported != 0 {
		t.Fatalf("rollout window %+v, counts %+v (%v)", rows, stats, err)
	}
	runUsageScan(t, f.store, roots)
	if displayEvents(t, f.store) != 1 {
		t.Fatal("repeat scan duplicated a window")
	}
}

func TestQuotaClaudeVerifiedRouteKeepsPassiveReadingOnWebFailure(t *testing.T) {
	f := newTaskEventFixture(t)
	resolver := fixtureDisplayProgram(t)
	exe, err := resolver("codex")
	if err != nil {
		t.Fatal(err)
	}
	resolved, err := filepath.EvalSymlinks(exe)
	if err != nil {
		t.Fatal(err)
	}
	const channel, run, native = "fixture-claude-channel", "fixture-claude-run", "fixture-claude-native"
	const profile = "os-profile:claude-default"
	b := ChannelBinding{ChannelID: channel, AppID: "claude", Kind: "subscription", CredentialRef: profile, ProviderScope: "claude:fixture-verified-route",
		ExecutablePath: exe, ResolvedPath: resolved, ExecutableVersion: "fixture-1", Fingerprint: hash([]byte("offline fixture")), VerifiedModel: "fixture-model", Revision: 1}
	f.exec(`INSERT INTO channels(id,app_id,kind,credential_ref,enabled,models,verified_at) VALUES(?,'claude','subscription',?,1,'null','')`, channel, profile)
	f.exec("INSERT INTO channel_bindings VALUES(?,?,?)", channel, b.Revision, asJSON(t, b))
	f.exec("INSERT INTO positions(id,project_id,level,name) VALUES('legacy-quota-position',?,'executor','额度夹具')", f.project)
	f.exec("UPDATE employees SET channel_id=?,position_id='legacy-quota-position' WHERE id=?", channel, f.employee)
	targets, err := f.store.QuotaTargets(f.ctx, resolver)
	if err != nil {
		t.Fatal(err)
	}
	var target QuotaTarget
	for _, entry := range targets {
		if entry.ChannelID == channel {
			target = entry
		}
	}
	if target.Route != b.DisplayRoute() {
		t.Fatalf("verified route not discoverable: %+v", target)
	}

	f.execution("fixture-claude-task", run, "running", 1)
	in := DispatchIntent{ProjectID: f.project, ExecutionID: run, EmployeeID: f.employee, Harness: "claude", ChannelID: channel, ChannelRevision: 1, Binding: b}
	var r execution
	body := monitorScalar[[]byte](t, f.store.db, "SELECT body FROM executions WHERE id=?", run)
	if err := json.Unmarshal(body, &r); err != nil {
		t.Fatal(err)
	}
	r.Config.ChannelID, r.Config.Harness, r.LocalSubscription, r.ChannelRevision = channel, "claude", false, 1
	f.exec("UPDATE executions SET body=?,intent=? WHERE id=?", asJSON(t, r), asJSON(t, in), run)
	f.event("bind:"+run, "execution.started", taskEventAt, taskEventRecorded, source{"runner", *r.Runner},
		object{"execution_id": run, "session": object{"id": *r.Session, "native_id": native}})
	busy, err := f.store.QuotaProgramBusy(f.ctx, exe)
	if err != nil || !busy {
		t.Fatalf("active executable not recognized: %v %v", busy, err)
	}
	at := time.Date(2026, 7, 1, 0, 0, 0, 0, time.UTC)
	executionTarget := ExecutionDisplayTarget{f.project, channel, run, *r.Runner, native, b.DisplayRoute()}
	account := hash([]byte("verified-fixture"))
	web := QuotaDisplayBatch(channel, "web", account, "", at, []q.Window{q.Remaining("five_hour", "", .75, nil)})
	if err := f.store.RecordManualDisplay(f.ctx, target.ManualDisplayTarget, web, resolver); err != nil {
		t.Fatal(err)
	}
	for _, sampled := range []time.Time{at.Add(-time.Second), at} {
		stale := QuotaDisplayBatch(channel, "stream-json", account, "", sampled,
			[]q.Window{q.Remaining("five_hour", "", .1, nil)})
		if err := f.store.RecordExecutionDisplay(f.ctx, executionTarget, stale); err != nil {
			t.Fatal(err)
		}
	}
	later := QuotaDisplayBatch(channel, "stream-json", account, "", at.Add(time.Second),
		[]q.Window{q.Remaining("five_hour", "", .5, nil)})
	if err := f.store.RecordExecutionDisplay(f.ctx, executionTarget, later); err != nil {
		t.Fatal(err)
	}
	history, err := f.store.QuotaDisplayHistory(f.ctx, f.project, channel, at.Add(-time.Minute), at.Add(time.Minute))
	if err != nil || len(history) != 2 || history[0].Source != "web" || history[1].Source != "stream-json" {
		t.Fatalf("expected web and only the newer passive sample: %+v (%v)", history, err)
	}
	failed := QuotaDisplayBatch(channel, "web", "", "auth_expired", at.Add(time.Minute), nil)
	if err := f.store.RecordManualDisplay(f.ctx, target.ManualDisplayTarget, failed, resolver); err != nil {
		t.Fatal(err)
	}
	got, err := f.store.ReadQuotaStatus(f.ctx, target)
	if err != nil || len(got.Readings) != 1 || got.Readings[0].Source != "stream-json" || len(got.State) != 2 || *got.State[1].LastErrorCode != "auth_expired" {
		t.Fatalf("Claude failed web or lost passive reading: %+v %v", got, err)
	}
}
