package domain

import (
	"encoding/json"
	"errors"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"crew.local/runtime/usagescan"
)

func usageCount(n int64) *int64 { return &n }

func usageTime(t *testing.T, stamp string) *time.Time {
	t.Helper()
	at, err := time.Parse(time.RFC3339Nano, stamp)
	if err != nil {
		t.Fatal(err)
	}
	return &at
}

func (f *taskEventFixture) usageSession(project, employee, channel, native string) NativeRequestUsage {
	f.t.Helper()
	if err := f.store.BindSession(f.ctx, SessionBinding{ProjectID: project, EmployeeID: employee, Harness: channel,
		NativeID: native, SessionID: "crew-" + native, ExecutionID: "run-" + native, RunnerID: "fixture-runner",
		ProviderScope: "fixture-profile", UpstreamRef: "fixture-run"}); err != nil {
		f.t.Fatal(err)
	}
	var channelID string
	if err := f.store.db.QueryRow("SELECT channel_id FROM employees WHERE id=?", employee).Scan(&channelID); err != nil {
		f.t.Fatal(err)
	}
	return NativeRequestUsage{ProjectID: project, ChannelID: channelID, NativeSessionID: native,
		ReceiptID: "first-receipt", Source: "native-usage-fixture", InputTokens: usageCount(10), CacheRead: usageCount(3),
		CacheWrite: usageCount(0), Output: usageCount(5), Model: "observed-model"}
}

func (f *taskEventFixture) writeUsage(u NativeRequestUsage, id, stamp string) {
	f.t.Helper()
	u.ReceiptID = id
	if stamp != "" {
		u.OccurredAt = usageTime(f.t, stamp)
	}
	if err := f.store.RecordRequestUsage(f.ctx, u); err != nil {
		f.t.Fatal(err)
	}
}

func (f *taskEventFixture) usageCall(fields object) MVPReply {
	f.t.Helper()
	reply, err := f.store.CallMVP(f.ctx, MVPRequest{Op: mvpUsageHistoryOp, Data: asJSON(f.t, fields)}, nil)
	if err != nil {
		f.t.Fatal(err)
	}
	return reply
}

func (f *taskEventFixture) usageHistory(from, to, tz string, filters object) tokenUsageHistory {
	f.t.Helper()
	q := object{"from": from, "to": to, "tz": tz}
	for k, v := range filters {
		q[k] = v
	}
	reply := f.usageCall(q)
	if !reply.OK {
		f.t.Fatalf("usage query failed: %+v", reply.Error)
	}
	return reply.Data.(tokenUsageHistory)
}

func TestRecordRequestUsage(t *testing.T) {
	f := newTaskEventFixture(t)
	u := f.usageSession(f.project, f.employee, "codex", "native-thread")
	u.OccurredAt = usageTime(t, "2026-04-05T09:02:03.1+08:00")
	u.InputTokens, u.CacheRead, u.CacheWrite, u.Output = usageCount(20), usageCount(7), nil, usageCount(0)
	includesReasoning := true
	u.OutputIncludesReasoning = &includesReasoning
	store := f.store
	for range 2 {
		if err := store.RecordRequestUsage(f.ctx, u); err != nil {
			t.Fatal(err)
		}
	}
	conflict := u
	conflict.Output = usageCount(1)
	assertCode(t, store.RecordRequestUsage(f.ctx, conflict), "idempotency_conflict")
	for _, edit := range []func(*NativeRequestUsage){
		func(v *NativeRequestUsage) { v.NativeSessionID = "unbound-thread" },
		func(v *NativeRequestUsage) { v.ChannelID = mvpChannel(f.project, "antigravity") },
		func(v *NativeRequestUsage) { v.ProjectID = "another-project" },
	} {
		bad := u
		edit(&bad)
		var unattributed *UsageSessionUnattributedError
		if err := store.RecordRequestUsage(f.ctx, bad); !errors.As(err, &unattributed) {
			t.Fatalf("unattributed receipt: %v", err)
		}
	}
	if n := displayEvents(t, store); n != 1 {
		t.Fatalf("want one resource event, got %d", n)
	}
	body := monitorScalar[string](t, store.db, "SELECT body FROM events WHERE json_extract(body,'$.event')='resource.observed'")
	var got struct {
		Project      string `json:"project_id"`
		Occurrence   string `json:"occurred_at"`
		SourceOffset string `json:"source_offset"`
		Data         struct {
			Measure, Scope string
			ChannelID      string           `json:"channel_id"`
			SampledAt      string           `json:"sampled_at"`
			Value          json.RawMessage  `json:"value"`
			Attribution    usageAttribution `json:"request_usage"`
			Meter          struct {
				Source    string                `json:"source"`
				Breakdown requestTokenBreakdown `json:"token_breakdown"`
			} `json:"meter"`
		} `json:"data"`
	}
	if err := json.Unmarshal([]byte(body), &got); err != nil {
		t.Fatal(err)
	}
	if got.Project != f.project || got.Occurrence != "2026-04-05T01:02:03.1Z" || got.SourceOffset != "+08:00" ||
		got.Data.SampledAt != got.Occurrence || got.Data.ChannelID != u.ChannelID || got.Data.Measure != "tokens" || got.Data.Scope != "delta" ||
		string(got.Data.Value) != "null" || got.Data.Attribution != (usageAttribution{f.employee, u.NativeSessionID}) || got.Data.Meter.Source != u.Source {
		t.Fatalf("wrong stored receipt: %s", body)
	}
	want := requestTokenBreakdown{usageCount(13), usageCount(7), nil, usageCount(0), "includes_cache", &includesReasoning}
	if !reflect.DeepEqual(got.Data.Meter.Breakdown, want) {
		t.Fatalf("wrong normalized breakdown: %s", body)
	}
	for _, table := range []string{"quota_samples", "provider_quota_samples", "channel_sample_state"} {
		if got := monitorScalar[int](t, store.db, "SELECT count(*) FROM "+table); got != 0 {
			t.Fatalf("usage changed %s: %d", table, got)
		}
	}
	u.ReceiptID, u.SourceOffset = "unknown-offset-receipt", "-00:00"
	u.OccurredAt = usageTime(t, "2026-04-05T01:02:09Z")
	if err := store.RecordRequestUsage(f.ctx, u); err != nil {
		t.Fatal(err)
	}
	if got := monitorScalar[int](t, store.db, `SELECT count(*) FROM events WHERE json_extract(body,'$.occurred_at')=?
		AND json_type(body,'$.source_offset') IS NULL AND json_type(body,'$.data.meter.sample_offset') IS NULL`,
		"2026-04-05T01:02:09Z"); got != 1 {
		t.Fatal("known UTC instant lost or source offset invented")
	}
}

func TestRecordRequestUsageFromManagedExecution(t *testing.T) {
	f := newTaskEventFixture(t)
	fields := object{"project_id": f.project, "employee_id": f.employee}
	fields["task_id"] = f.call("task.create", "usage-task", object{"project_id": f.project, "title": "用量归属", "employee_id": f.employee,
		"objective": "核对绑定", "acceptance": []string{"保留原生身份"}}).Data.(object)["task_id"]
	reply, err := f.store.CallMVP(f.ctx, MVPRequest{Op: "task.dispatch", ID: "usage-run", Data: asJSON(t, fields)}, fixtureDisplayProgram(t))
	if err != nil || !reply.OK {
		t.Fatalf("dispatch: %+v (%v)", reply, err)
	}
	run := reply.Data.(object)["execution_id"].(string)
	const runner, native = "fixture-runner", "managed-native-thread"
	if _, err := f.store.ClaimExecution(f.ctx, f.project, run, runner); err != nil {
		t.Fatal(err)
	}
	if err := f.store.WithExecutionAdmission(f.ctx, f.project, run, runner, func() error { return nil }); err != nil {
		t.Fatal(err)
	}
	u := NativeRequestUsage{ProjectID: f.project, ChannelID: mvpChannel(f.project, "codex"), NativeSessionID: native,
		ReceiptID: "receipt", Source: "rollout", Output: usageCount(5), OccurredAt: usageTime(t, "2026-07-01T00:00:00Z")}
	var unattributed *UsageSessionUnattributedError
	if err := f.store.RecordRequestUsage(f.ctx, u); !errors.As(err, &unattributed) {
		t.Fatalf("unbound execution: %v", err)
	}
	intent, err := f.store.ExecutionIntent(f.ctx, f.project, run)
	if err != nil {
		t.Fatal(err)
	}
	if err := f.store.BindSession(f.ctx, SessionBinding{ProjectID: f.project, EmployeeID: f.employee, ExecutionID: run,
		SessionID: "managed-session", RunnerID: runner, Harness: "codex", NativeID: native,
		ProviderScope: intent.Binding.ProviderScope, UpstreamRef: "fixture-process"}); err != nil {
		t.Fatal(err)
	}
	// Keep the launch fact while removing the current owner projection in this fixture.
	f.exec("DELETE FROM session_owners WHERE session_id=?", "managed-session")
	const replays = 4
	results := make(chan error, replays)
	for range replays {
		go func() { results <- f.store.RecordRequestUsage(f.ctx, u) }()
	}
	for range replays {
		if err := <-results; err != nil {
			t.Fatal(err)
		}
	}
	if n := displayEvents(t, f.store); n != 1 {
		t.Fatalf("concurrent retries created %d facts", n)
	}
}

func TestMVPUsageHistoryLocalHours(t *testing.T) {
	f := newTaskEventFixture(t)
	u := f.usageSession(f.project, f.employee, "codex", "dst-thread")
	for _, tc := range []struct {
		name, tz, from, to string
		receipts, starts   []string
	}{
		{"fall back", "America/New_York", "2026-11-01T00:00:00-04:00", "2026-11-01T03:00:00-05:00",
			[]string{"2026-11-01T01:48:00-05:00", "2026-11-01T01:19:00-04:00"},
			[]string{"2026-11-01T05:00:00Z", "2026-11-01T06:00:00Z"}},
		{"spring forward", "America/New_York", "2026-03-08T01:00:00-05:00", "2026-03-08T04:00:00-04:00",
			[]string{"2026-03-08T01:59:59-05:00", "2026-03-08T03:00:00-04:00"},
			[]string{"2026-03-08T06:00:00Z", "2026-03-08T07:00:00Z"}},
		{"Taipei boundary", "Asia/Taipei", "2026-04-04T23:59:00+08:00", "2026-04-05T01:00:00+08:00",
			[]string{"2026-04-04T23:58:59.999999999+08:00", "2026-04-04T23:59:00+08:00", "2026-04-05T00:25:00+08:00", "2026-04-05T01:00:00+08:00"},
			[]string{"2026-04-04T15:00:00Z", "2026-04-04T16:00:00Z"}},
		{"half-hour offset", "Asia/Kolkata", "2026-04-05T00:00:00+05:30", "2026-04-05T01:00:00+05:30",
			[]string{"2026-04-05T00:58:00+05:30"}, []string{"2026-04-04T18:30:00Z"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			for _, receipt := range tc.receipts {
				f.writeUsage(u, receipt, receipt)
			}
			h := f.usageHistory(tc.from, tc.to, tc.tz, nil)
			if h.TZ != tc.tz || h.Granularity != "hour" || h.Coverage.Status != "complete" || len(h.Buckets) != len(tc.starts) {
				t.Fatalf("unexpected history: %+v", h)
			}
			for i, start := range tc.starts {
				if h.Buckets[i].Start != start || h.Buckets[i].Requests != 1 {
					t.Fatalf("bucket %d: %+v", i, h.Buckets[i])
				}
			}
		})
	}
}

func TestMVPUsageHistoryRangeValidation(t *testing.T) {
	f := newTaskEventFixture(t)
	for _, tc := range []struct {
		name, field string
		value       any
		code        string
	}{
		{"31 local days despite fall-back", "to", "2026-11-14T00:00:00-05:00", ""},
		{"31 days plus a fraction", "to", "2026-11-14T00:00:00.0000000001-05:00", "invalid_request"},
		{"reverse interval", "to", "2026-10-13T00:00:00-04:00", "invalid_request"},
		{"same instant", "to", "2026-10-14T04:00:00Z", "invalid_request"},
		{"missing offset", "to", "2026-11-14T00:00:00", "invalid_request"},
		{"missing time zone", "tz", nil, "invalid_request"},
		{"bad time zone", "tz", "Local", "invalid_request"},
		{"missing project", "project_id", "unknown", "not_found"},
		{"null project filter", "project_id", nil, "invalid_request"},
		{"empty channel", "channel_ids", []string{""}, "invalid_request"},
		{"null channel", "channel_ids", []any{nil}, "invalid_request"},
		{"null filter array", "channel_ids", nil, "invalid_request"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			q := object{"from": "2026-10-14T00:00:00-04:00", "to": "2026-11-13T00:00:00-05:00", "tz": "America/New_York"}
			q[tc.field] = tc.value
			reply := f.usageCall(q)
			if tc.code == "" && !reply.OK || tc.code != "" && (reply.Error == nil || reply.Error.Code != tc.code) {
				t.Fatalf("unexpected reply: %+v", reply)
			}
		})
	}
}

func TestMVPUsageHistoryAggregation(t *testing.T) {
	f := newTaskEventFixture(t)
	u := f.usageSession(f.project, f.employee, "codex", "aggregate-thread")
	const at, from, to = "2026-07-01T00:30:00Z", "2026-07-01T00:00:00Z", "2026-07-01T01:00:00Z"
	yes, no := true, false
	u.OutputIncludesReasoning = &yes
	f.writeUsage(u, "measured-complete", at)
	unknown := u
	unknown.Model = "orchestrator"
	unknown.ModelIsAlias = true
	f.writeUsage(unknown, "unknown-model", at)
	estimate := u
	estimate.Estimated, estimate.EstimateMethod = true, "native estimate"
	f.writeUsage(estimate, "estimated-complete", at)
	for _, test := range []struct {
		model string
		edit  func(*NativeRequestUsage)
	}{
		{"a-input", func(v *NativeRequestUsage) { v.InputTokens = nil }},
		{"b-read", func(v *NativeRequestUsage) { v.CacheRead = nil }},
		{"c-write", func(v *NativeRequestUsage) { v.CacheWrite = nil }},
		{"d-output", func(v *NativeRequestUsage) { v.Output = nil }},
	} {
		u.Model = test.model
		f.writeUsage(u, test.model+"-known", at)
		partial := u
		partial.OutputIncludesReasoning = &no
		test.edit(&partial)
		f.writeUsage(partial, test.model+"-missing", at)
	}
	h := f.usageHistory(from, to, "UTC", nil)
	if h.Coverage.Status != "partial" || len(h.Buckets) != 7 || h.Buckets[6].Model != nil ||
		!reflect.DeepEqual(h.Coverage.MissingFields, []string{"cache_read", "cache_write", "fresh_input", "output"}) ||
		len(h.Coverage.CacheWriteUnreportedChannels) != 0 {
		t.Fatalf("unexpected aggregate: %+v", h)
	}
	for i, b := range h.Buckets[:4] {
		if b.Model == nil || *b.Model != []string{"a-input", "b-read", "c-write", "d-output"}[i] || b.Requests != 2 ||
			b.OutputIncludesReasoning != nil || b.InputSemantics != "includes_cache" ||
			(b.FreshInput == nil) != (i < 2) || (b.CacheRead == nil) != (i == 1) || (b.CacheWrite == nil) != (i == 2) || (b.Output == nil) != (i == 3) {
			t.Fatalf("wrong null propagation in bucket %d: %+v", i, b)
		}
		if b.Output != nil && b.Output.Int64() != 10 || b.CacheRead != nil && b.CacheRead.Int64() != 6 ||
			b.FreshInput != nil && b.FreshInput.Int64() != 14 || b.CacheWrite != nil && b.CacheWrite.Int64() != 0 {
			t.Fatalf("wrong sums in bucket %d: %+v", i, b)
		}
	}
	for i, b := range h.Buckets[4:6] {
		if b.Model == nil || *b.Model != "observed-model" || b.Estimated != (i == 1) || b.Requests != 1 || b.FreshInput.Int64() != 7 ||
			b.OutputIncludesReasoning == nil || !*b.OutputIncludesReasoning {
			t.Fatalf("estimated and measured coalesced: %+v", b)
		}
	}
}

func TestMVPUsageHistoryCoverageAndFilters(t *testing.T) {
	f := newTaskEventFixture(t)
	const from, to = "2026-07-01T00:00:00Z", "2026-07-01T01:00:00Z"
	read := func(filters object) tokenUsageHistory { return f.usageHistory(from, to, "UTC", filters) }
	check := func(h tokenUsageHistory, status string, buckets, undated int) {
		t.Helper()
		if h.Coverage.Status != status || len(h.Buckets) != buckets || h.Coverage.UndatedSessions != undated {
			t.Fatalf("want %s with %d buckets and %d undated: %+v", status, buckets, undated, h)
		}
	}
	check(read(nil), "unknown", 0, 0)
	u := f.usageSession(f.project, f.employee, "codex", "undated-thread")
	f.writeUsage(u, "first-undated", "")
	f.writeUsage(u, "second-undated", "")
	check(read(nil), "partial", 0, 1)
	check(read(object{"channel_ids": []string{"antigravity"}}), "unknown", 0, 0)

	other := f.call("project.create", "usage-other", object{"name": "用量二", "directory": t.TempDir()}).Data.(object)["project_id"].(string)
	position := f.call("position.create", "usage-position", object{"group": "execution", "name": "用量岗位"}).Data.(object)["position_id"]
	employee := f.call("employee.save", "usage-employee", object{"position_id": position,
		"name": "用量员工", "channel_id": "antigravity"}).Data.(object)["employee_id"].(string)
	v := f.usageSession(other, employee, "antigravity", "second-thread")
	f.writeUsage(v, "first-dated", from)
	check(read(object{"project_id": other}), "complete", 1, 0)
	check(read(object{"project_id": f.project}), "partial", 0, 1)
	check(read(object{"channel_ids": []string{}}), "unknown", 0, 0)
	check(read(object{"channel_ids": []string{"claude"}}), "unknown", 0, 0)
	check(read(nil), "partial", 1, 1)

	f.writeUsage(u, "third-dated", from)
	v.CacheWrite = nil
	v.Model = "other-model"
	f.writeUsage(v, "second-model", from)
	v.Model = "third-model"
	v.OccurredAt = usageTime(t, to)
	f.writeUsage(v, "outside-range", "")
	h := read(nil)
	check(h, "partial", 3, 1)
	if h.Buckets[0].ChannelID != "antigravity" || h.Buckets[2].ChannelID != "codex" ||
		h.Buckets[0].InputSemantics != "excludes_cache" || h.Buckets[0].FreshInput.Int64() != 10 ||
		len(h.Coverage.CacheWriteUnreportedChannels) != 0 {
		t.Fatalf("wrong channel order, native semantics or coverage: %+v", h)
	}
	check(read(object{"project_id": other, "channel_ids": []string{"codex"}}), "unknown", 0, 0)
	check(read(object{"project_id": other, "channel_ids": []string{"antigravity"}}), "partial", 2, 0)
}

func TestMVPUsageHistoryIndex(t *testing.T) {
	f := newTaskEventFixture(t)
	plan := monitorRows(t, f.store.db, "EXPLAIN QUERY PLAN "+usageHistoryDatedSQL, f.project,
		instantKey("2026-07-01T00:00:00Z"), instantKey("2026-07-01T01:00:00Z"))
	for _, row := range plan {
		detail := row[3].(string)
		if strings.Contains(detail, "SEARCH events USING INDEX resource_history_instant") && strings.Contains(detail, "project_id=?") &&
			strings.Contains(detail, "<expr>>? AND <expr><?") {
			return
		}
	}
	t.Fatalf("usage history did not use an indexed project and time range: %v", plan)
}

func TestMVPUsageHistoryGolden(t *testing.T) {
	f := newTaskEventFixture(t)
	u := f.usageSession(f.project, f.employee, "codex", "golden-native-thread")
	yes := true
	u.OutputIncludesReasoning = &yes
	u.CacheWrite = nil
	f.writeUsage(u, "known-model", "2026-07-01T10:20:09+08:00")
	u.Model = ""
	u.OutputIncludesReasoning = nil
	f.writeUsage(u, "unknown-model", "2026-07-01T10:44:12+08:00")
	f.writeUsage(u, "undated", "")
	roots := usagescan.HomeRoots(t.TempDir())
	putUsageLog(t, filepath.Join(roots.CodexSessions, "golden-local-thread.jsonl"), []byte(
		`{"type":"session_meta","payload":{"id":"golden-local-thread"}}`+"\n"+
			`{"type":"turn_context","payload":{"model":"observed-model"}}`+"\n"+
			`{"timestamp":"2026-07-01T02:21:00Z","type":"event_msg","payload":{"type":"token_count","info":{"last_token_usage":{"input_tokens":14,"cached_input_tokens":2,"output_tokens":6,"reasoning_output_tokens":1,"total_tokens":20}}}}`+"\n"))
	if stats := runUsageScan(t, f.store, roots); stats.NonCrewImported != 1 {
		t.Fatalf("golden local import: %+v", stats)
	}
	fields := object{"from": "2026-07-01T10:00:00+08:00", "to": "2026-07-01T11:00:00+08:00", "tz": "Asia/Taipei", "channel_ids": []string{"codex"}}
	req := MVPRequest{Op: mvpUsageHistoryOp, Data: asJSON(t, fields)}
	assertMVPMonitorGolden(t, "usage-history.request.json", req)
	reply := f.usageCall(fields)
	if !reply.OK {
		t.Fatalf("golden request: %+v", reply.Error)
	}
	assertMVPMonitorGolden(t, "usage-history.response.json", reply)
	fields["to"] = fields["from"]
	reply = f.usageCall(fields)
	assertMVPMonitorGolden(t, "usage-history.error.json", struct {
		Request  MVPRequest `json:"request"`
		Response MVPReply   `json:"response"`
	}{MVPRequest{Op: mvpUsageHistoryOp, Data: asJSON(t, fields)}, reply})
}
