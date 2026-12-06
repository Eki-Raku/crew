package domain

import (
	"bytes"
	"context"
	"crypto/sha256"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	q "crew.local/runtime/internal/quotareading"
	"crew.local/runtime/usagescan"
)

func (f *taskEventFixture) managedCodexMetering(native string) (ExecutionDisplayTarget, MVPExecutable) {
	f.t.Helper()
	resolve := fixtureDisplayProgram(f.t)
	task := f.call("task.create", "metering-task", object{"project_id": f.project, "title": "计量夹具", "employee_id": f.employee,
		"objective": "核对来源", "acceptance": []string{"仅使用夹具"}}).Data.(object)["task_id"]
	reply, err := f.store.CallMVP(f.ctx, MVPRequest{Op: "task.dispatch", ID: "metering-run",
		Data: asJSON(f.t, object{"project_id": f.project, "employee_id": f.employee, "task_id": task})}, resolve)
	if err != nil || !reply.OK {
		f.t.Fatalf("dispatch: %+v (%v)", reply, err)
	}
	run := reply.Data.(object)["execution_id"].(string)
	const runner = "fixture-runner"
	if _, err := f.store.ClaimExecution(f.ctx, f.project, run, runner); err != nil {
		f.t.Fatal(err)
	}
	if err := f.store.WithExecutionAdmission(f.ctx, f.project, run, runner, func() error { return nil }); err != nil {
		f.t.Fatal(err)
	}
	intent, err := f.store.ExecutionIntent(f.ctx, f.project, run)
	if err != nil {
		f.t.Fatal(err)
	}
	if err := f.store.BindSession(f.ctx, SessionBinding{ProjectID: f.project, EmployeeID: f.employee, ExecutionID: run,
		SessionID: "metering-session", RunnerID: runner, Harness: "codex", NativeID: native,
		ProviderScope: intent.Binding.ProviderScope, UpstreamRef: "fixture-process"}); err != nil {
		f.t.Fatal(err)
	}
	return ExecutionDisplayTarget{
		ProjectID: f.project, ChannelID: intent.ChannelID, ExecutionID: run,
		RunnerID: runner, NativeSessionID: native, Route: intent.Binding.DisplayRoute(),
	}, resolve
}

const codexMeterHeader = `{"timestamp":"2026-07-01T02:00:00Z","type":"session_meta","payload":{"id":"meter-native","model_provider":"fixture-provider","email":"fixture-email@example.invalid","access_token":"fake-meter-secret"}}` + "\n"
const codexMeterToken = `{"timestamp":"2026-07-01T02:02:00Z","type":"event_msg","payload":{"type":"token_count","access_token":"fake-meter-secret","info":{"last_token_usage":{"input_tokens":20,"cached_input_tokens":5,"output_tokens":3,"reasoning_output_tokens":1,"total_tokens":23}},"rate_limits":"malformed"}}` + "\n"

func TestCodexStreamAndRolloutUseOneMeteringSource(t *testing.T) {
	for _, first := range []string{"codex-stream-json", "codex-rollout"} {
		t.Run(first, func(t *testing.T) {
			f := newTaskEventFixture(t)
			target, _ := f.managedCodexMetering("meter-native")
			roots := usagescan.HomeRoots(t.TempDir())
			log := filepath.Join(roots.CodexSessions, "rollout-2026-07-01T02-00-00-meter-native.jsonl")
			putUsageLog(t, log, []byte(codexMeterHeader+codexMeterToken))
			turn := CodexTurnUsage{ReceiptID: "initial-1", StartedAt: *usageTime(t, "2026-07-01T02:01:00Z"),
				CompletedAt: *usageTime(t, "2026-07-01T02:03:00Z"), InputTokens: usageCount(20),
				CachedInput: usageCount(5), OutputTokens: usageCount(3), ReasoningTokens: usageCount(1)}
			record := func() {
				t.Helper()
				if err := f.store.RecordCodexTurnUsage(f.ctx, target, turn); err != nil {
					t.Fatal(err)
				}
			}
			if first == "codex-stream-json" {
				record()
			}
			stats := runUsageScan(t, f.store, roots)
			if stats.Sources.Codex.Errors != 0 || (stats.Imported == 1) != (first == "codex-rollout") {
				t.Fatalf("scanner %+v", stats)
			}
			record()
			record()
			runUsageScan(t, f.store, roots)
			rows, err := f.store.ReadResourceHistory(f.ctx, f.project, "2026-07-01T02:00:00Z", "2026-07-01T03:00:00Z", 1<<30)
			if err != nil || len(rows) != 1 || !bytes.Contains(rows[0], []byte(`"source":"`+first+`"`)) ||
				!bytes.Contains(rows[0], []byte(`"fresh_input":15,"cache_read":5,"cache_write":null,"output":3`)) ||
				!bytes.Contains(rows[0], []byte(`"output_includes_reasoning":true`)) {
				t.Fatalf("metering %s (%v)", rows, err)
			}
			if first == "codex-rollout" && !bytes.Contains(rows[0], []byte(`"execution_id":"`+target.ExecutionID+`"`)) {
				t.Fatalf("rollout lost its verified execution attribution: %s", rows)
			}
			assertMeterRedaction(t, f.store)
		})
	}
}

func TestCodexLocalRolloutPrecedesLaterCrewReceipt(t *testing.T) {
	f := newTaskEventFixture(t)
	roots := usagescan.HomeRoots(t.TempDir())
	log := filepath.Join(roots.CodexSessions, "meter-native.jsonl")
	putUsageLog(t, log, []byte(codexMeterHeader+codexMeterToken))
	if got := runUsageScan(t, f.store, roots); got.NonCrewImported != 1 {
		t.Fatalf("local import: %+v", got)
	}
	target, _ := f.managedCodexMetering("meter-native")
	turn := CodexTurnUsage{ReceiptID: "late-run-receipt",
		StartedAt: *usageTime(t, "2026-07-01T02:01:00Z"), CompletedAt: *usageTime(t, "2026-07-01T02:03:00Z"),
		InputTokens: usageCount(99), CachedInput: usageCount(5), OutputTokens: usageCount(9)}
	if err := f.store.RecordCodexTurnUsage(f.ctx, target, turn); err != nil {
		t.Fatal(err)
	}
	if got := runUsageScan(t, f.store, roots); got.Imported != 0 {
		t.Fatalf("replayed binding duplicated the local request: %+v", got)
	}
	history := f.usageHistory(usageScanFrom, usageScanTo, "Asia/Taipei", nil)
	if len(history.Buckets) != 1 || history.Buckets[0].Requests != 1 || history.Buckets[0].CrewRequests != 0 ||
		history.Buckets[0].FreshInput.Int64() != 15 {
		t.Fatalf("first source lost after binding: %+v", history)
	}
}

func TestCodexRolloutAcceptsNewerWindowsPerAccount(t *testing.T) {
	f := newTaskEventFixture(t)
	target, resolve := f.managedCodexMetering("meter-native")
	at := *usageTime(t, "2026-07-01T02:00:00Z")
	alpha := fmt.Sprintf("%x", sha256.Sum256([]byte("fixture-account-alpha")))
	beta := fmt.Sprintf("%x", sha256.Sum256([]byte("fixture-account-beta")))
	manual := ManualDisplayTarget{ProjectID: f.project, ChannelID: target.ChannelID, Scope: CollectorScope, Route: target.Route}
	if err := f.store.RecordManualDisplay(f.ctx, manual, QuotaDisplayBatch(target.ChannelID, "web", alpha, "",
		at.Add(4*time.Minute), []q.Window{q.Remaining("seven_day", "", .4, nil)}), resolve); err != nil {
		t.Fatal(err)
	}

	quota := func(min int, account string, used int) string {
		return fmt.Sprintf(`{"timestamp":"2026-07-01T02:%02d:00Z","type":"event_msg","payload":{"type":"token_count","email":"fixture-email@example.invalid","rate_limits":{"account_id":%q,"access_token":"fake-meter-secret","primary":{"used_percent":%d,"window_minutes":10080,"resets_at":1783555200}}}}`+"\n", min, account, used)
	}
	roots := usagescan.HomeRoots(t.TempDir())
	log := filepath.Join(roots.CodexSessions, "rollout-2026-07-01T02-00-00-meter-native.jsonl")
	putUsageLog(t, log, []byte(codexMeterHeader+codexMeterToken+quota(3, "fixture-account-alpha", 20)+
		quota(2, "fixture-account-beta", 10)+quota(3, "fixture-email@example.invalid", 0)))
	runUsageScan(t, f.store, roots)
	appendUsageLog(t, log, quota(4, "fixture-account-alpha", 35)+quota(5, "fixture-account-alpha", 30)+
		quota(2, "fixture-account-beta", 90))
	runUsageScan(t, f.store, roots)
	runUsageScan(t, f.store, roots)
	// A second physical copy exercises replay independently of the cursor.
	putUsageLog(t, filepath.Join(roots.CodexArchived, filepath.Base(log)), []byte(codexMeterHeader+quota(5, "fixture-account-alpha", 30)))
	runUsageScan(t, f.store, roots)
	rows, err := f.store.QuotaDisplayHistory(f.ctx, f.project, target.ChannelID, at, at.Add(time.Hour))
	if err != nil || len(rows) != 4 {
		t.Fatalf("quota %+v (%v)", rows, err)
	}
	if rows[0].AccountRef != beta || rows[0].Remaining != .9 || rows[1].AccountRef != "" ||
		rows[1].ResetTime != nil || rows[2].Source != "web" || rows[3].AccountRef != alpha ||
		rows[3].Source != "rollout" || rows[3].Window != "seven_day" || rows[3].Remaining != .7 {
		t.Fatalf("quota %+v", rows)
	}
	assertMeterRedaction(t, f.store)
}

func TestCustomCodexProviderRolloutMeteringSources(t *testing.T) {
	f := newTaskEventFixture(t)
	target, _ := f.managedCodexMetering("meter-native")
	// Freeze a named provider route on the managed fixture. No provider
	// command, credentials, or model catalog is needed to import its log.
	f.exec(`UPDATE executions SET intent=json_set(intent,'$.Binding.CredentialRef','codex-provider:fixture-provider',
		'$.Binding.Kind','relay') WHERE id=?`, target.ExecutionID)
	roots := usagescan.HomeRoots(t.TempDir())
	log := filepath.Join(roots.CodexSessions, "rollout-2026-07-01T02-00-00-meter-native.jsonl")
	putUsageLog(t, log, []byte(codexMeterHeader+codexMeterToken+
		`{"timestamp":"2026-07-01T02:03:00Z","type":"event_msg","payload":{"type":"token_count","rate_limits":{"limit_id":"fixture-model","secondary":{"used_percent":20,"window_minutes":300}}}}`+"\n"))
	stats := runUsageScan(t, f.store, roots)
	at := *usageTime(t, "2026-07-01T02:00:00Z")
	quota, err := f.store.QuotaDisplayHistory(f.ctx, f.project, target.ChannelID, at, at.Add(time.Hour))
	if err != nil || stats.Imported != 1 || len(quota) != 1 || quota[0].Source != "rollout" ||
		quota[0].Group != "fixture-model" || quota[0].Window != "five_hour" {
		t.Fatalf("custom quota %+v, scan %+v (%v)", quota, stats, err)
	}
	raw, err := f.store.ReadResourceHistory(f.ctx, f.project, "2026-07-01T02:00:00Z", "2026-07-01T03:00:00Z", 1<<30)
	if err != nil || len(raw) != 2 || !bytes.Contains(raw[0], []byte(`"source":"codex-rollout"`)) {
		t.Fatalf("custom usage %s (%v)", raw, err)
	}
}

func TestCodexRolloutWithMismatchedProviderStillCountsLocally(t *testing.T) {
	f := newTaskEventFixture(t)
	target, _ := f.managedCodexMetering("meter-native")
	f.exec(`UPDATE executions SET intent=json_set(intent,'$.Binding.CredentialRef','codex-provider:other-provider',
		'$.Binding.Kind','relay') WHERE id=?`, target.ExecutionID)
	roots := usagescan.HomeRoots(t.TempDir())
	putUsageLog(t, filepath.Join(roots.CodexSessions, "meter-native.jsonl"), []byte(codexMeterHeader+codexMeterToken+
		`{"timestamp":"2026-07-01T02:03:00Z","type":"event_msg","payload":{"type":"token_count","rate_limits":{"limit_id":"fixture-model","secondary":{"used_percent":20,"window_minutes":300}}}}`+"\n"))
	if got := runUsageScan(t, f.store, roots); got.NonCrewImported != 1 || got.CrewImported != 0 {
		t.Fatalf("unverified route usage: %+v", got)
	}
	if n := displayEvents(t, f.store); n != 0 {
		t.Fatalf("unverified route wrote %d project usage or quota events", n)
	}
	history := f.usageHistory(usageScanFrom, usageScanTo, "Asia/Taipei", nil)
	if len(history.Buckets) != 1 || history.Buckets[0].FreshInput.Int64() != 15 {
		t.Fatalf("unverified route missing from machine history: %+v", history)
	}
}

func TestCodexCLIGateBetweenStoreInstances(t *testing.T) {
	f := newTaskEventFixture(t)
	other, err := Open(filepath.Dir(f.store.dir))
	if err != nil {
		t.Fatal(err)
	}
	defer other.Close()
	ctx := f.ctx
	release, err := f.store.HoldCodexExecution(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if err := other.WithIdleCodexCLI(func() { t.Error("probe entered active host gate") }); err != nil {
		t.Fatal(err)
	}
	release()
	read := false
	if err := other.WithIdleCodexCLI(func() {
		read = true
		cancelled, cancel := context.WithCancel(ctx)
		cancel()
		if free, err := f.store.HoldCodexExecution(cancelled); err == nil {
			free()
			t.Error("host entered active probe gate")
		}
	}); err != nil || !read {
		t.Fatalf("idle gate not entered: %v", err)
	}
}
func assertMeterRedaction(t *testing.T, s *Store) {
	t.Helper()
	paths, err := filepath.Glob(filepath.Join(s.dir, "control.sqlite3*"))
	if err != nil || len(paths) == 0 {
		t.Fatal("missing fixture database")
	}
	for _, path := range paths {
		raw, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		for _, secret := range []string{"fake-meter-secret", "fixture-email@example.invalid", "fixture-account-alpha", "fixture-account-beta"} {
			if bytes.Contains(raw, []byte(secret)) {
				t.Fatal("native credential or identity leaked into SQLite")
			}
		}
	}
}

func TestCodexRolloutUsesRegisteredNativeOwner(t *testing.T) {
	f := newTaskEventFixture(t)
	const scope = "os-profile:codex-default"
	channel := mvpChannel(f.project, "codex")
	f.exec("UPDATE employees SET channel_id=? WHERE id=?", channel, f.employee)
	if err := f.store.BindSession(f.ctx, SessionBinding{ProjectID: f.project, EmployeeID: f.employee,
		ExecutionID: "registered-run", SessionID: "registered-session", RunnerID: "fixture-runner",
		Harness: "codex", NativeID: "meter-native", ProviderScope: scope, UpstreamRef: "fixture-process"}); err != nil {
		t.Fatal(err)
	}
	roots := usagescan.HomeRoots(t.TempDir())
	log := filepath.Join(roots.CodexSessions, "rollout-2026-07-01T02-00-00-meter-native.jsonl")
	putUsageLog(t, log, []byte(codexMeterHeader+`{"timestamp":"2026-07-01T02:03:00Z","type":"event_msg","payload":{"type":"token_count","rate_limits":{"primary":{"used_percent":20,"window_minutes":10080}}}}`+"\n"))
	runUsageScan(t, f.store, roots)
	at := *usageTime(t, "2026-07-01T02:00:00Z")
	quota, err := f.store.QuotaDisplayHistory(f.ctx, f.project, channel, at, at.Add(time.Hour))
	if err != nil || len(quota) != 1 || quota[0].Window != "seven_day" || quota[0].Source != "rollout" {
		t.Fatalf("quota %+v (%v)", quota, err)
	}
}
