package domain

import (
	"bytes"
	"context"
	"encoding/json"
	"flag"
	"os"
	"path/filepath"
	"reflect"
	"testing"
	"time"
)

var updateMVPMonitorGolden = flag.Bool("update", false, "regenerate the MVP monitor contract fixtures")

type taskEventFixture struct {
	t        *testing.T
	ctx      context.Context
	store    *Store
	project  string
	employee string
}

func newTaskEventFixture(t *testing.T) *taskEventFixture {
	t.Helper()
	f := &taskEventFixture{t: t, ctx: context.Background(), store: openStore(t, t.TempDir(), func(context.Context, ChannelProbeRequest) (ChannelProbeResult, error) {
		t.Fatal("task event fixture attempted a channel probe")
		return ChannelProbeResult{}, nil
	})}
	fixtureGlobalChannels(t, f.store)
	f.project = f.call("project.create", "history-project", object{"name": "历史项目", "directory": t.TempDir()}).Data.(object)["project_id"].(string)
	position := f.call("position.create", "history-position", object{"group": "execution", "name": "执行岗"}).Data.(object)["position_id"]
	f.employee = f.call("employee.save", "history-employee", object{"position_id": position, "name": "员工", "channel_id": "codex"}).Data.(object)["employee_id"].(string)
	return f
}

func (f *taskEventFixture) call(op, id string, fields object) MVPReply {
	f.t.Helper()
	reply, err := f.store.CallMVP(f.ctx, MVPRequest{Op: op, ID: id, Data: asJSON(f.t, fields)}, func(string) (string, error) {
		f.t.Fatal("task event fixture attempted to resolve an executable")
		return "", nil
	})
	if err != nil || op != mvpTaskEventsOp && !reply.OK {
		f.t.Fatalf("%s: %+v, %v", op, reply, err)
	}
	return reply
}

func (f *taskEventFixture) exec(query string, args ...any) {
	f.t.Helper()
	if _, err := f.store.db.ExecContext(f.ctx, query, args...); err != nil {
		f.t.Fatal(err)
	}
}

func (f *taskEventFixture) execution(taskID, id, state string, version int) {
	f.t.Helper()
	f.exec("INSERT OR IGNORE INTO mvp_tasks VALUES(?,?,?,?,?,?)", f.project, taskID, "核对 "+taskID, "固定目标", `["提供回执"]`, f.employee)
	work := step{ID: "work", Revision: 1, Kind: "work", State: "claimed", Execution: &id}
	t := task{ID: taskID, Project: f.project, Employee: f.employee, State: "running", Steps: []step{work}}
	f.exec("INSERT OR IGNORE INTO tasks VALUES(?,?,?,?,?)", f.project, taskID, "goal", f.employee, asJSON(f.t, t))
	runner, session := "local-project-runner", "session-"+id
	run := execution{ID: id, Project: f.project, Task: taskID, Employee: f.employee, Step: versionRef{"work", 1},
		Attempt: version, State: state, Runner: &runner, Session: &session, LocalSubscription: true}
	if state == "reserved" {
		run.Runner, run.Session = nil, nil
	}
	f.exec(`INSERT INTO executions(id,project_id,task_id,step_id,step_revision,employee_id,attempt,state,claimed_by,
		launch_attempted,effective_revision,intent,body) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`, id, f.project, taskID, "work", 1,
		f.employee, version, state, run.Runner, run.Runner != nil, 1, "{}", asJSON(f.t, run))
}

func (f *taskEventFixture) event(id, kind, occurred, recorded string, src source, data object, offset ...string) {
	f.t.Helper()
	var seq int64
	if err := f.store.db.QueryRowContext(f.ctx, "SELECT coalesce(max(seq),0)+1 FROM events WHERE project_id=?", f.project).Scan(&seq); err != nil {
		f.t.Fatal(err)
	}
	body := object{"version": contractVersion, "kind": "event", "event_id": id, "project_id": f.project, "seq": seq,
		"event": kind, "occurred_at": occurred, "recorded_at": recorded, "source": src, "data": data}
	if occurred == "" {
		body["occurred_at"] = nil
	}
	if len(offset) != 0 {
		body["source_offset"] = offset[0]
	}
	f.exec("INSERT INTO events VALUES(?,?,?,?)", f.project, seq, id, asJSON(f.t, body))
}

const taskEventFrom = "2026-12-05T00:00:00+08:00"
const taskEventTo = "2026-12-06T00:00:00+08:00"
const taskEventAt = "2026-12-04T16:00:00Z"
const taskEventRecorded = "2026-12-04T16:00:01Z"

func (f *taskEventFixture) query() object {
	return object{"project_id": f.project, "from": taskEventFrom, "to": taskEventTo}
}

func (f *taskEventFixture) page(in object) mvpTaskEventPage {
	f.t.Helper()
	got := f.call(mvpTaskEventsOp, "", in)
	if !got.OK {
		f.t.Fatalf("unexpected error: %+v", got.Error)
	}
	return got.Data.(mvpTaskEventPage)
}

func (f *taskEventFixture) terminal(id, run, state, at string, offset ...string) {
	f.event(id, "execution.state", at, taskEventRecorded, source{"runner", "local-project-runner"},
		object{"execution_id": run, "state": state, "detail": state, "evidence": []evidence{}}, offset...)
}

func (f *taskEventFixture) review(taskID, run, outcome, at string) {
	f.t.Helper()
	instant, err := time.Parse(time.RFC3339Nano, at)
	if err != nil {
		f.t.Fatal(err)
	}
	registeredDelivery := instant.Add(time.Second).UTC().Format(time.RFC3339Nano)
	registeredReview := instant.Add(2 * time.Second).UTC().Format(time.RFC3339Nano)
	binding := artifact{"local:reply/" + run, "digest-" + run}
	f.exec("INSERT INTO artifacts VALUES(?,?,?,?,?)", f.project, run, "reply", binding.Locator, binding.Version)
	f.exec("INSERT INTO mvp_reviews VALUES(?,?,?,?,?)", f.project, taskID, run, outcome, "核对完毕")
	for _, version := range []string{"wrong-version", binding.Version} {
		proof := evidence{Source: source{"artifact", binding.Locator}, Artifact: artifact{binding.Locator, version}, Outcome: "observed"}
		f.event("delivery-"+run+"-"+version, "execution.state", at, registeredDelivery, source{"runner", "local-project-runner"},
			object{"execution_id": run, "state": "exited", "detail": "delivered ", "evidence": []evidence{proof}})
	}
	review := step{ID: "acceptance", Revision: 1, Kind: "acceptance", State: "succeeded", Input: &binding, Execution: &run}
	if outcome == "returned" {
		review.State = "failed"
	}
	data := object{"task_id": taskID, "outcome": outcome, "step": review}
	f.event("untrusted-review-"+run, "task.reviewed", registeredReview, registeredReview, source{"user", "other"}, data)
	f.event("review-"+run, "task.reviewed", registeredReview, registeredReview, source{"user", "desktop"}, data)
}

func (f *taskEventFixture) sample() {
	f.t.Helper()
	f.execution("report", "report-first", "exited", 1)
	native := "native-report"
	f.event("bind:report-first", "execution.started", taskEventAt, taskEventRecorded, source{"runner", "local-project-runner"},
		object{"execution_id": "report-first", "session": object{"native_id": native}})
	claim := MVPClaim{MVPClaimIdentity: MVPClaimIdentity{Case: "case-1", Task: "report", Employee: f.employee, PlanVersion: 2, ContextDigest: "plan-digest"},
		State: "claimed", Evidence: &MVPClaimEvidence{Kind: "structured_ack", Session: native, Ref: "native-reply", Version: "ack-digest",
			At: time.Date(2026, 12, 5, 0, 0, 0, 0, time.FixedZone("fixture", 8*60*60))}}
	f.exec("INSERT INTO artifacts VALUES(?,?,?,?,?)", f.project, "report-first", "native-reply", "local:ack", claim.Evidence.Version)
	f.exec("INSERT INTO mvp_claims VALUES(?,?)", "report-first", asJSON(f.t, claim))
	wrong := claim
	wrong.ContextDigest = "another-plan"
	f.event("fake-claim", "case.employee_claimed", taskEventAt, taskEventRecorded, source{"native", native},
		object{"execution_id": "report-first", "claim": wrong})
	f.event("claim-first", "case.employee_claimed", taskEventAt, taskEventRecorded, source{"native", native},
		object{"execution_id": "report-first", "claim": claim})
	f.review("report", "report-first", "returned", taskEventAt)

	f.execution("report", "report-second", "exited", 2)
	f.review("report", "report-second", "accepted", "2026-12-05T08:30:00+08:00")
	f.execution("build", "broken", "running", 1)
	when, err := time.Parse(time.RFC3339Nano, "2026-12-05T01:02:03.004Z")
	if err != nil {
		f.t.Fatal(err)
	}
	failure := Fact{ProjectID: f.project, EventID: "confirmed-failure", SourceKind: "runner", SourceRef: "local-project-runner",
		OccurredAt: &when, Data: asJSON(f.t, object{"execution_id": "broken", "state": "failed", "detail": "failed process_exit", "evidence": []evidence{}})}
	for i := 0; i < 2; i++ {
		if err := f.store.RecordExecutionState(f.ctx, failure); err != nil {
			f.t.Fatal(err)
		}
	}
	// Freeze the insertion time for deterministic contract output. The actual
	// fact, including occurred_at and duplicate detection, used the writer.
	f.exec("UPDATE events SET body=json_set(body,'$.recorded_at',?) WHERE project_id=? AND event_id=?", "2026-12-05T01:02:04Z", f.project, failure.EventID)
	f.execution("legacy", "legacy-broken", "failed", 1)
	// An undated failed fact is still undated when recording time is known.
	f.terminal("undated-failure", "legacy-broken", "failed", "")
}

func TestMVPTaskEventsProjection(t *testing.T) {
	f := newTaskEventFixture(t)
	f.sample()
	p := f.page(f.query())
	types := []string{"claimed", "delivered", "returned", "delivered", "review_passed", "failed"}
	if p.Project != f.project || p.TZ != "Asia/Taipei" || p.NextPageCursor != nil || len(p.Events) != len(types) {
		t.Fatalf("unexpected page: %+v", p)
	}
	for i, item := range p.Events {
		if item.Type != types[i] || item.Project != f.project || i > 0 && item.Seq <= p.Events[i-1].Seq {
			t.Fatalf("event %d: %+v", i, item)
		}
	}
	if one, two := p.Events[2], p.Events[4]; one.ExecutionVersion != 1 || two.ExecutionVersion != 2 ||
		one.Task != two.Task || one.Execution != "report-first" || two.Execution != "report-second" ||
		one.At != "2026-12-04T16:00:02Z" || one.TimeBasis != "review_recorded_at" {
		t.Fatalf("review history: %+v, %+v", one, two)
	}
	if claim := p.Events[0]; claim.ID != "claim-first" || claim.At != taskEventAt || claim.TimeBasis != "claim_evidence_at" ||
		claim.SourceOffset == nil || *claim.SourceOffset != "+08:00" {
		t.Fatalf("claim: %+v", claim)
	}
	if failure := p.Events[5]; failure.ID != "confirmed-failure" || failure.At != "2026-12-05T01:02:03.004Z" ||
		failure.TimeBasis != "occurred_at" || failure.SourceOffset != nil || failure.RecordedAt == nil || *failure.RecordedAt != "2026-12-05T01:02:04Z" {
		t.Fatalf("failure: %+v", failure)
	}
	if got := p.Results; got.Passed != 1 || got.Returned != 1 || got.Failed != 1 || got.SuccessRate == nil || *got.SuccessRate != 1.0/3 {
		t.Fatalf("results: %+v", got)
	}
	if got := p.Coverage; got.Status != "partial" || got.UndatedResults != 1 || got.VerifiedFrom != nil || got.VerifiedTo != nil {
		t.Fatalf("coverage: %+v", got)
	}
	if reply := f.call(mvpTaskEventsOp, "history-project", f.query()); !reply.OK {
		t.Fatalf("a read must not look up a conflicting write receipt: %+v", reply)
	}
	var receipts int
	if err := f.store.db.QueryRow("SELECT count(*) FROM receipts").Scan(&receipts); err != nil || receipts != 3 {
		t.Fatalf("history modified receipts: %d, %v", receipts, err)
	}
}

func TestMVPTaskEventsFiltersAndBoundaries(t *testing.T) {
	f := newTaskEventFixture(t)
	for _, item := range []struct{ id, state, at string }{
		{"before", "failed", "2026-12-04T15:59:59Z"},
		{"inside", "failed", taskEventAt},
		{"end", "failed", "2026-12-05T16:00:00Z"},
		{"stopped", "stopped", taskEventAt},
		{"unknown", "unknown", taskEventAt},
		{"waiting", "waiting_quota", taskEventAt},
		{"manager", "failed", taskEventAt},
	} {
		if item.state == "waiting_quota" || item.state == "unknown" {
			f.exec("INSERT INTO employees(id,name,position_id,channel_id,config,hiring_source,archived) SELECT id||?,name,position_id,channel_id,config,hiring_source,archived FROM employees WHERE id=?", item.id, f.employee)
			original := f.employee
			f.employee += item.id
			f.execution(item.id, item.id, item.state, 1)
			f.employee = original
		} else {
			f.execution(item.id, item.id, item.state, 1)
		}
		f.terminal(item.id+"-event", item.id, item.state, item.at, "+08:00")
	}
	f.exec("INSERT INTO mvp_cases VALUES(?,?,?,?,?,?,?,?,?,?)", f.project, "case", "任务书", f.employee, "[]", "{}", nil, nil, taskEventAt, taskEventAt)
	f.exec("INSERT INTO mvp_case_turns VALUES(?,?,?,?,?,?,?)", f.project, "case", "manager", "manager", "", "discuss", nil)
	f.event("failed-proof", "step.recorded", taskEventAt, taskEventRecorded, source{"user", "desktop"},
		object{"execution_id": "stopped", "state": "failed"})

	q := f.query()
	today := f.page(q)
	q["from"], q["to"] = "2026-12-04T00:00:00+08:00", taskEventAt
	yesterday := f.page(q)
	if len(today.Events) != 1 || today.Events[0].ID != "inside-event" || today.Events[0].SourceOffset == nil || *today.Events[0].SourceOffset != "+08:00" ||
		len(yesterday.Events) != 1 || yesterday.Events[0].ID != "before-event" {
		t.Fatalf("Taipei day boundary or filtering: today=%+v yesterday=%+v", today, yesterday)
	}
	if today.Coverage.From != taskEventAt || today.Coverage.To != "2026-12-05T16:00:00Z" ||
		today.Coverage.UndatedResults != 0 || today.Coverage.Status != "unknown" || today.Results.Failed != 1 {
		t.Fatalf("range summary: %+v", today)
	}
}

func TestMVPTaskEventsPrelaunchAndLegacy(t *testing.T) {
	f := newTaskEventFixture(t)
	f.execution("stage", "stage-run", "reserved", 1)
	f.execution("row-only", "row-only", "failed", 1)
	f.execution("old-review", "old-review", "exited", 1)
	f.exec("INSERT INTO mvp_reviews VALUES(?,?,?,?,?)", f.project, "old-review", "old-review", "accepted", "")
	start := time.Now().UTC().Add(-time.Second)
	for i := 0; i < 2; i++ {
		if err := f.store.FailMVPBeforeStage(f.ctx, f.project, "stage-run"); err != nil {
			t.Fatal(err)
		}
	}
	end := time.Now().UTC().Add(time.Second)
	p := f.page(object{"project_id": f.project, "from": start.Format(time.RFC3339Nano), "to": end.Format(time.RFC3339Nano)})
	if len(p.Events) != 1 || p.Events[0].Execution != "stage-run" || p.Events[0].Type != "failed" ||
		p.Events[0].TimeBasis != "host_confirmed_at" || p.Coverage.UndatedResults != 2 || p.Results.Failed != 1 {
		t.Fatalf("prelaunch and legacy: %+v", p)
	}
}

func TestMVPTaskEventsPaging(t *testing.T) {
	f := newTaskEventFixture(t)
	for _, id := range []string{"one", "two", "three"} {
		f.execution(id, id, "failed", 1)
		f.terminal(id+"-event", id, "failed", taskEventAt)
	}
	q := f.query()
	q["limit"] = 1
	full := f.page(f.query())
	first := f.page(q)
	if len(first.Events) != 1 || len(full.Events) != 3 || !reflect.DeepEqual(first.Events[0], full.Events[0]) || first.NextPageCursor == nil {
		t.Fatalf("first page: %+v", first)
	}
	f.execution("late", "late", "failed", 1)
	f.terminal("late-event", "late", "failed", "2026-12-04T16:00:00.0000000001Z")
	f.execution("late-legacy", "late-legacy", "failed", 1)

	cursor := *first.NextPageCursor
	q["page_cursor"], q["from"] = cursor, taskEventAt // Equivalent normalized instant.
	for index := 1; index < 3; index++ {
		p := f.page(q)
		if len(p.Events) != 1 || !reflect.DeepEqual(p.Events[0], full.Events[index]) ||
			p.HighSeq != first.HighSeq || p.GeneratedAt != first.GeneratedAt ||
			!reflect.DeepEqual(p.Results, full.Results) || p.Coverage != full.Coverage ||
			(p.NextPageCursor != nil) != (index == 1) {
			t.Fatalf("page %d: %+v", index+1, p)
		}
		if p.NextPageCursor != nil {
			q["page_cursor"] = *p.NextPageCursor
		}
	}
	restarted := f.page(f.query())
	if restarted.HighSeq <= first.HighSeq || len(restarted.Events) != 4 || restarted.Results.Failed != 4 ||
		restarted.Events[3].At != "2026-12-04T16:00:00.0000000001Z" || restarted.Coverage.UndatedResults != 1 {
		t.Fatalf("fresh page: %+v", restarted)
	}
	other := f.call("project.create", "other-history", object{"name": "另一项目", "directory": t.TempDir()}).Data.(object)["project_id"]
	mutated := "A" + cursor[1:]
	if mutated == cursor {
		mutated = "B" + cursor[1:]
	}
	for _, item := range []struct {
		name, key string
		value     any
	}{
		{"tampered", "page_cursor", mutated}, {"non-string", "page_cursor", 1}, {"null", "page_cursor", nil},
		{"other-project", "project_id", other}, {"other-zone", "tz", "UTC"},
		{"different-from", "from", "2026-12-04T16:00:01Z"}, {"different-to", "to", "2026-12-05T15:59:59Z"},
	} {
		t.Run(item.name, func(t *testing.T) {
			q := f.query()
			q["page_cursor"], q[item.key] = cursor, item.value
			got := f.call(mvpTaskEventsOp, "", q)
			if got.OK || got.Error.Code != "cursor_invalid" {
				t.Fatalf("invalid cursor accepted: %+v", got)
			}
		})
	}
}

func TestMVPTaskEventsValidation(t *testing.T) {
	f := newTaskEventFixture(t)
	for _, item := range []struct {
		name, key string
		value     any
		code      string
	}{
		{"equal", "from", taskEventTo, "invalid_request"},
		{"reversed", "from", "2026-12-07T00:00:00+08:00", "invalid_request"},
		{"too-long", "to", "2027-01-06T00:00:00+08:00", "invalid_request"},
		{"missing-offset", "from", "2026-12-05T00:00:00", "invalid_request"},
		{"invalid-offset", "from", "2026-12-05T00:00:00+08:60", "invalid_request"},
		{"bad-zone", "tz", "Mars/Olympus", "invalid_request"},
		{"ambiguous-local-zone", "tz", "Local", "invalid_request"},
		{"null-zone", "tz", nil, "invalid_request"},
		{"zero-limit", "limit", 0, "invalid_request"},
		{"excess-limit", "limit", 501, "invalid_request"},
		{"fractional-limit", "limit", 1.5, "invalid_request"},
		{"null-limit", "limit", nil, "invalid_request"},
		{"unknown-project", "project_id", "unknown", "not_found"},
	} {
		t.Run(item.name, func(t *testing.T) {
			q := f.query()
			q[item.key] = item.value
			got := f.call(mvpTaskEventsOp, "", q)
			if got.OK || got.Error.Code != item.code {
				t.Fatalf("reply: %+v", got)
			}
		})
	}
	for _, dst := range []struct{ name, from, to string }{
		{"spring-23-hour-day", "2026-03-01T00:00:00-05:00", "2026-04-01T00:00:00-04:00"},
		{"fall-25-hour-day", "2026-10-15T00:00:00-04:00", "2026-11-15T00:00:00-05:00"},
	} {
		t.Run(dst.name, func(t *testing.T) {
			q := object{"project_id": f.project, "from": dst.from, "to": dst.to, "tz": "America/New_York", "limit": 500}
			p := f.page(q)
			if p.TZ != "America/New_York" || p.Coverage.Status != "unknown" || p.Events == nil || len(p.Events) != 0 ||
				p.HighSeq != 0 || p.Results.SuccessRate != nil {
				t.Fatalf("empty result: %+v", p)
			}
			q["to"] = dst.to[:11] + "00:00:00.0000000001" + dst.to[19:]
			got := f.call(mvpTaskEventsOp, "", q)
			if got.OK || got.Error.Code != "invalid_request" {
				t.Fatalf("31 days plus fraction: %+v", got)
			}
		})
	}
}

func TestMVPTaskEventsGolden(t *testing.T) {
	f := newTaskEventFixture(t)
	f.sample()
	fields := f.query()
	request := MVPRequest{Op: mvpTaskEventsOp, Data: asJSON(t, fields)}
	reply := f.call(mvpTaskEventsOp, "", fields)
	page := reply.Data.(mvpTaskEventPage)
	if _, err := time.Parse(time.RFC3339Nano, page.GeneratedAt); err != nil || !validInstant(page.GeneratedAt) {
		t.Fatalf("generated_at: %q", page.GeneratedAt)
	}
	// Normalize the wall-clock stamp only. Every other value comes from CallMVP.
	page.GeneratedAt = "2026-12-05T02:01:00Z"
	reply.Data = page
	invalidFields := f.query()
	invalidFields["page_cursor"] = "invalid"
	errorCase := struct {
		Request  MVPRequest `json:"request"`
		Response MVPReply   `json:"response"`
	}{MVPRequest{Op: mvpTaskEventsOp, Data: asJSON(t, invalidFields)}, f.call(mvpTaskEventsOp, "", invalidFields)}

	for _, fixture := range []struct {
		name  string
		value any
	}{
		{"task-events.request.json", request},
		{"task-events.response.json", reply},
		{"task-events.error.json", errorCase},
	} {
		assertMVPMonitorGolden(t, fixture.name, fixture.value)
	}
}

func assertMVPMonitorGolden(t *testing.T, name string, value any) {
	t.Helper()
	t.Run(name, func(t *testing.T) {
		path := filepath.Join("..", "..", "contracts", "testdata", "mvp-monitor", name)
		got, err := json.MarshalIndent(value, "", "  ")
		if err != nil {
			t.Fatal(err)
		}
		got = append(got, '\n')
		if *updateMVPMonitorGolden {
			if err := os.MkdirAll(filepath.Dir(path), 0755); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(path, got, 0644); err != nil {
				t.Fatal(err)
			}
		}
		want, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		if !bytes.Equal(got, want) {
			t.Fatalf("golden drift in %s\nwant:\n%s\ngot:\n%s", path, want, got)
		}
	})
}
