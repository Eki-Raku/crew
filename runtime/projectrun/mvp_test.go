//go:build (darwin || linux) && go1.24

package projectrun

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"testing"
	"time"

	"crew.local/runtime/domain"
	"crew.local/runtime/execution"
)

const mvpFixtureProgram = `#!/usr/bin/env python3
import json, os, pathlib, sys, time, uuid

args = sys.argv[1:]
is_agy = pathlib.Path(sys.argv[0]).name == "agy"
if is_agy:
    prompt = next(a.removeprefix("--print=Task input:\n") for a in args if a.startswith("--print="))
else:
    prompt = sys.stdin.read()
fixture = pathlib.Path(os.environ["CREW_MVP_FIXTURE"])
claim_phase = "这是派单领取阶段" in prompt
work_phase = "现在完成这项已领取的分工" in prompt
with (fixture / "started.jsonl").open("a") as f:
    f.write(json.dumps({"provider": "antigravity" if is_agy else "codex", "argv": args,
                        "workspace": os.getcwd(), "prompt": prompt, "claim": claim_phase, "work": work_phase}) + "\n")
sid = (args[args.index("--conversation") + 1] if "--conversation" in args else args[-2]) if work_phase else str(uuid.uuid4())
if is_agy:
    print(json.dumps({"event":"init", "conversation_id":sid, "init":{"cwd":os.getcwd()}}), flush=True)
else:
    print(json.dumps({"type":"thread.started", "thread_id":sid}), flush=True)

if "任务材料 JSON：\n" in prompt:
    inputs, _ = json.JSONDecoder().raw_decode(prompt.split("任务材料 JSON：\n", 1)[1])
    ready = "三列表格" in inputs["user_message"]
    reply = {"reply": "已核对分工。" if ready else "请确认交付格式。",
             "ready": ready, "questions": [] if ready else ["交付使用哪种格式？"]}
    if ready:
        reply.update({"objective": "审阅离线设计", "constraints": ["只读"], "acceptance": ["三列表格"],
          "assignments":[{"employee_id":member["employee_id"], "title":"审查 "+member["name"],
                          "scope":"查看 "+member["name"], "objective":"审查对应材料",
                          "brief_excerpt":"本员工材料 "+member["name"], "constraints":["三列表格", "只读"],
                          "acceptance":["列出风险和修正验收条件"],
                          "input_files":[path for path in inputs["workspace_markdown_files"]
                                         if member["name"][:2] in path]} for member in inputs["team"]]})
    output = json.dumps(reply)
elif claim_phase:
    format_hint = json.loads(prompt.rsplit("\n", 1)[1])
    if "查看 权限甲" in prompt and (fixture / "hold-alpha").exists():
        until = time.monotonic() + 12
        while (fixture / "hold-alpha").exists() and time.monotonic() < until:
            time.sleep(.05)
    if (fixture / "deny-claim").exists() and "查看 隐私乙" in prompt:
        format_hint["claim"]["employee_id"] = "someone-else"
    output = json.dumps(format_hint)
elif work_phase:
    if "查看 权限甲" in prompt and (fixture / "hold-work-alpha").exists():
        until = time.monotonic() + 12
        while (fixture / "hold-work-alpha").exists() and time.monotonic() < until:
            time.sleep(.05)
    expected = "权限入册" if "查看 权限甲" in prompt else "私密字段"
    if expected not in prompt:
        raise RuntimeError("assigned Markdown content not supplied")
    output = "# 审查结果 " + expected + (" · 修订" if "复核说明需修订" in prompt else "")
else:
    output = "修订结果" if is_agy else "初稿结果"
    if (fixture / "fixed-handoff").exists():
        if "整理本地说明" not in prompt or "说明使用项目约定的题名" not in prompt or "另一个项目内部决定" in prompt:
            raise RuntimeError("project decisions missing or crossed project boundary")
        if is_agy and ('"content":"初稿结果"' not in prompt or "补上修订结论" not in prompt):
            raise RuntimeError("missing prior deliverable or findings")
    if (fixture / "fixed-third").exists():
        if '"content":"修订结果"' not in prompt or "再补一条交付说明" not in prompt:
            raise RuntimeError("missing second deliverable or findings")
        output = "第三稿结果"

if is_agy:
    print(json.dumps({"event":"result", "result":{"status":"SUCCESS", "response":output,
                       "conversation_id":sid}}), flush=True)
else:
    pathlib.Path(args[args.index("-o") + 1]).write_text(output)
    print(json.dumps({"type":"turn.completed"}), flush=True)
`

type mvpFixture struct {
	t                                                   *testing.T
	ctx                                                 context.Context
	s                                                   *domain.Store
	base, machine, worker, space                        string
	program                                             map[string]string
	project, alpha, beta, lead, team, executionPosition string
}

type mvpObject = map[string]any

func newMVPFixture(t *testing.T) *mvpFixture {
	t.Helper()
	f := &mvpFixture{t: t, ctx: context.Background(), base: t.TempDir(), program: map[string]string{}}
	f.machine, f.worker, f.space = filepath.Join(f.base, "machine"), filepath.Join(f.base, "crew-runtime"), filepath.Join(f.base, "中文 工作区")
	if err := os.Mkdir(f.space, 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("CREW_MVP_FIXTURE", f.base)
	if out, err := exec.Command("go", "build", "-o", f.worker, "../cmd/crew-runtime").CombinedOutput(); err != nil {
		t.Fatalf("worker build: %s: %v", out, err)
	}
	for provider, name := range map[string]string{"codex": "codex", "antigravity": "agy"} {
		path := filepath.Join(f.base, name)
		if err := os.WriteFile(path, []byte(mvpFixtureProgram), 0700); err != nil {
			t.Fatal(err)
		}
		f.program[provider] = path
	}
	f.s = f.open()
	t.Cleanup(func() { _ = f.s.Close() })
	f.declare()
	return f
}

func (f *mvpFixture) open() *domain.Store {
	f.t.Helper()
	s, err := domain.Open(f.machine)
	if err != nil {
		f.t.Fatal(err)
	}
	return s
}

func (f *mvpFixture) call(op, id string, fields mvpObject, code string) mvpObject {
	f.t.Helper()
	raw, err := json.Marshal(fields)
	if err != nil {
		f.t.Fatal(err)
	}
	reply, err := CallMVP(f.ctx, f.s, f.machine, f.worker, domain.MVPRequest{Op: op, ID: id, Data: raw}, func(provider string) (string, error) {
		path := f.program[provider]
		if path == "" {
			return "", os.ErrNotExist
		}
		return path, nil
	})
	if err != nil || reply.OK != (code == "") || code != "" && (reply.Error == nil || reply.Error.Code != code) {
		f.t.Fatalf("%s/%s: reply=%+v, problem=%+v want=%q, err=%v", op, id, reply, reply.Error, code, err)
	}
	if !reply.OK {
		return nil
	}
	normalized, err := json.Marshal(reply.Data)
	if err != nil {
		f.t.Fatal(err)
	}
	var data mvpObject
	if err := json.Unmarshal(normalized, &data); err != nil {
		f.t.Fatal(err)
	}
	return data
}

func mvpID(data mvpObject, key string) string { return data[key].(string) }

func (f *mvpFixture) op(op, id string, fields mvpObject, code string) mvpObject {
	fields["project_id"] = f.project
	return f.call(op, id, fields, code)
}

func (f *mvpFixture) declare() {
	f.t.Helper()
	if p := f.call("workspace.read", "", mvpObject{}, ""); len(p["projects"].([]any)) != 0 {
		f.t.Fatal(p)
	}
	f.project = mvpID(f.call("project.create", "project", mvpObject{"name": "白鹭", "directory": f.space}, ""), "project_id")
	fixtureMVPChannels(f.t, f.machine)
	f.executionPosition = mvpID(f.call("position.create", "position", mvpObject{"name": "自建审查岗", "group": "execution"}, ""), "position_id")
	managerPosition := mvpID(f.call("position.create", "manager-position", mvpObject{"name": "管理岗", "group": "management"}, ""), "position_id")
	f.team = mvpID(f.call("team.create", "team", mvpObject{"name": "白鹭团队"}, ""), "team_id")
	for i, employee := range []struct {
		id, name, provider, model, effort, position string
		dest                                        *string
	}{
		{"lead", "项目经理", "codex", "fixture-manager", "low", managerPosition, &f.lead},
		{"alpha", "权限甲", "codex", "fixture-alpha", "medium", f.executionPosition, &f.alpha},
		{"beta", "隐私乙", "antigravity", "fixture-beta", "low", f.executionPosition, &f.beta},
	} {
		*employee.dest = mvpID(f.call("employee.save", employee.id, mvpObject{"position_id": employee.position, "name": employee.name,
			"channel_id": employee.provider, "model": employee.model, "effort": employee.effort, "instructions": fmt.Sprintf("duties-%d", i)}, ""), "employee_id")
		f.call("team.member.set", employee.id+"-on-team", mvpObject{"team_id": f.team, "employee_id": *employee.dest}, "")
	}
}

func (f *mvpFixture) wait(label string, fetch func() mvpObject, ready func(mvpObject) bool) mvpObject {
	f.t.Helper()
	var value mvpObject
	for stop := time.Now().Add(20 * time.Second); time.Now().Before(stop); time.Sleep(50 * time.Millisecond) {
		value = fetch()
		if ready(value) {
			return value
		}
	}
	if logs, err := filepath.Glob(filepath.Join(f.machine, "crew-v1", "project-runs", "*", "*", "stderr")); err == nil {
		for _, path := range logs {
			if body, err := os.ReadFile(path); err == nil && len(body) != 0 {
				f.t.Logf("%s: %s", path, body)
			}
		}
	}
	f.t.Fatalf("%s did not settle: %v", label, value)
	return nil
}

// openTestControlDB opens a second handle on the control database with the
// same lock semantics as production handles (busy_timeout), instead of failing
// immediately with SQLITE_BUSY while another connection holds the write lock.
func openTestControlDB(t *testing.T, machine string) *sql.DB {
	t.Helper()
	u := url.URL{Scheme: "file", Path: filepath.ToSlash(filepath.Join(machine, "crew-v1", "control.sqlite3"))}
	q := u.Query()
	q.Add("_pragma", "busy_timeout(8000)")
	q.Add("_pragma", "foreign_keys(1)")
	u.RawQuery = q.Encode()
	db, err := sql.Open("sqlite", u.String())
	if err != nil {
		t.Fatal(err)
	}
	return db
}

// hostsExited waits until every detached execution host of the fixture project
// has exited. A task can already read as failed or delivered from the desktop
// side while its host is still in Finish, writing metering, receipts and quota
// rows to the control database; snapshots of the database must wait for it.
func (f *mvpFixture) hostsExited() {
	f.t.Helper()
	root := rootFor(f.machine, f.project)
	entries, err := os.ReadDir(root)
	if err != nil {
		f.t.Fatal(err)
	}
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		if _, err := os.Stat(filepath.Join(root, entry.Name(), "events.jsonl")); err != nil {
			continue
		}
		snap, err := execution.Observe(root, entry.Name(), nil)
		if err != nil {
			f.t.Fatalf("observe %s: %v", entry.Name(), err)
		}
		pid := 0
		for _, e := range snap.Events {
			if e.Source == "host" && e.Type == "started" {
				pid = e.PID
			}
		}
		if pid <= 0 {
			continue
		}
		f.wait("host "+entry.Name()+" exit", func() mvpObject { return mvpObject{} }, func(mvpObject) bool {
			return syscall.Kill(pid, 0) == syscall.ESRCH
		})
	}
}

func (f *mvpFixture) task(id string) mvpObject {
	f.t.Helper()
	view := f.op("project.read", "", mvpObject{}, "")
	for _, row := range view["tasks"].([]any) {
		t := row.(mvpObject)
		if t["id"] == id {
			return t
		}
	}
	f.t.Fatalf("task %q unavailable in project view", id)
	return nil
}

func mvpLatest(task mvpObject) mvpObject {
	runs := task["executions"].([]any)
	if len(runs) == 0 {
		return nil
	}
	return runs[len(runs)-1].(mvpObject)
}

func (f *mvpFixture) completed(id string) mvpObject {
	f.t.Helper()
	task := f.wait("task "+id, func() mvpObject { return f.task(id) }, func(t mvpObject) bool {
		return t["state"] == "awaiting_review" || t["state"] == "failed"
	})
	if task["state"] == "failed" {
		f.t.Fatalf("task failed: %+v", task)
	}
	return mvpLatest(task)
}

func (f *mvpFixture) review(task string, run mvpObject, id, outcome, note, code string) {
	f.t.Helper()
	a := run["artifact"].(mvpObject)
	f.op("task.review", id, mvpObject{"task_id": task, "execution_id": run["id"], "artifact_id": a["id"], "version": a["version"],
		"outcome": outcome, "note": note}, code)
}

func TestMVPOfflineFixedGoal(t *testing.T) {
	f := newMVPFixture(t)
	if err := os.WriteFile(filepath.Join(f.base, "fixed-handoff"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	other := mvpID(f.call("project.create", "other-project", mvpObject{"name": "另一项目", "directory": t.TempDir()}, ""), "project_id")
	for project, decision := range map[string]string{f.project: "说明使用项目约定的题名", other: "另一个项目内部决定"} {
		if err := f.s.RecordDecision(f.ctx, project, domain.Decision{ID: "title", Revision: 1, Text: decision, SourceRef: "用户指示"}); err != nil {
			t.Fatal(err)
		}
	}
	task := mvpID(f.op("task.create", "fixed", mvpObject{"title": "固定任务", "employee_id": f.alpha, "objective": "整理本地说明", "acceptance": []string{"给出说明"}}, ""), "task_id")
	dispatch := mvpObject{"task_id": task, "employee_id": f.alpha}

	codex := f.program["codex"]
	delete(f.program, "codex")
	f.op("task.dispatch", "missing-cli", dispatch, "cli_unavailable")
	f.program["codex"] = codex
	f.call("channel.enable", "disable", mvpObject{"channel_id": "codex", "enabled": false}, "")
	f.op("task.dispatch", "disabled", dispatch, "channel_disabled")
	f.call("channel.enable", "enable", mvpObject{"channel_id": "codex", "enabled": true}, "")
	if err := os.Rename(f.space, f.space+"移动"); err != nil {
		t.Fatal(err)
	}
	f.op("task.dispatch", "missing-directory", dispatch, "directory_unavailable")
	if err := os.Rename(f.space+"移动", f.space); err != nil {
		t.Fatal(err)
	}
	f.op("task.dispatch", "unknown-employee", mvpObject{"task_id": task, "employee_id": "unknown"}, "invalid_request")
	if got := f.task(task); got["state"] != "queued" || len(got["executions"].([]any)) != 0 {
		t.Fatalf("failed preflight changed task: %+v", got)
	}
	first := mvpID(f.op("task.dispatch", "send", dispatch, ""), "execution_id")
	if same := mvpID(f.op("task.dispatch", "send", dispatch, ""), "execution_id"); same != first {
		t.Fatal("dispatch replay changed execution")
	}
	f.op("task.dispatch", "send", mvpObject{"task_id": task, "employee_id": f.beta}, "conflict")
	run := f.completed(task)
	if run["id"] != first || run["employee_id"] != f.alpha || run["session_id"] == "" {
		t.Fatalf("wrong original execution %+v", run)
	}
	if _, exists := run["review"]; exists {
		t.Fatalf("unreviewed execution has a review: %+v", run)
	}
	artifact := run["artifact"].(mvpObject)
	binding := mvpObject{"task_id": task, "execution_id": first, "artifact_id": artifact["id"]}
	if got := f.op("artifact.read", "", binding, ""); got["text"] != "初稿结果" {
		t.Fatal(got)
	}
	f.op("task.review", "wrong-ver", mvpObject{"task_id": task, "execution_id": first, "artifact_id": artifact["id"],
		"version": "wrong", "outcome": "accepted"}, "conflict")
	f.review(task, run, "returned", "returned", "补上修订结论", "")
	firstReturned := mvpLatest(f.task(task))
	returned := requireMVPStampedReview(t, firstReturned, "returned", "补上修订结论")
	f.review(task, run, "returned", "returned", "补上修订结论", "")
	f.review(task, run, "duplicate-return", "returned", "另一条原因", "conflict")
	_ = f.s.Close()
	f.s = f.open()
	if got := f.task(task); got["state"] != "returned" || mvpLatest(got)["session_id"] != run["session_id"] ||
		!sameJSONForMVPTest(firstReturned, mvpLatest(got)) || !sameJSONForMVPTest(returned, got["review"]) {
		t.Fatal(got)
	}
	setOriginalEnabled := func(id string, enabled bool) {
		f.call("employee.save", id, mvpObject{"employee_id": f.alpha, "position_id": f.executionPosition, "name": "权限甲",
			"channel_id": "codex", "model": "fixture-alpha", "effort": "medium", "enabled": enabled}, "")
	}
	setOriginalEnabled("retire-original", false)
	handoff := mvpObject{"task_id": task, "employee_id": f.beta, "expected_execution_id": first}
	f.op("task.dispatch", "handoff", handoff, "")
	f.op("task.dispatch", "handoff", mvpObject{"task_id": task, "employee_id": f.alpha, "expected_execution_id": first}, "conflict")
	revised := f.completed(task)
	if revised["employee_id"] != f.beta || revised["channel_id"] != "antigravity" || revised["model"] != "fixture-beta" ||
		revised["session_id"] == run["session_id"] || revised["id"] == first {
		t.Fatalf("handoff changed original identity or used wrong assignee: %+v", revised)
	}
	if same := f.op("task.dispatch", "handoff", handoff, ""); same["execution_id"] != revised["id"] {
		t.Fatalf("replaying handoff launched another run: %v", same)
	}
	project := f.op("project.read", "", mvpObject{}, "")
	employees := project["employees"].([]any)
	if f.task(task)["binding"].(mvpObject)["employee_id"] != f.beta || len(employees) != 2 {
		t.Fatalf("current assignee or project employees lost: %+v", project)
	}
	f.op("artifact.read", "", mvpObject{"task_id": "another-task", "execution_id": first, "artifact_id": artifact["id"]}, "not_found")
	f.call("artifact.read", "", mvpObject{"project_id": other, "task_id": task, "execution_id": first, "artifact_id": artifact["id"]}, "not_found")
	if _, exists := revised["review"]; exists {
		t.Fatalf("successor inherited the earlier review: %+v", revised)
	}
	f.review(task, revised, "returned-second", "returned", "再补一条交付说明", "")
	secondReturned := mvpLatest(f.task(task))
	secondReview := requireMVPStampedReview(t, secondReturned, "returned", "再补一条交付说明")
	if err := os.WriteFile(filepath.Join(f.base, "fixed-third"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	f.op("task.dispatch", "stale-handoff", handoff, "conflict")
	setOriginalEnabled("restore-original", true)
	dispatch["expected_execution_id"] = revised["id"]
	f.op("task.dispatch", "third-handoff", dispatch, "")
	third := f.completed(task)
	f.review(task, third, "accepted", "accepted", "", "")
	got := f.task(task)
	history := got["executions"].([]any)
	if got["state"] != "accepted" || len(history) != 3 {
		t.Fatal(got)
	}
	accepted := requireMVPStampedReview(t, history[2].(mvpObject), "accepted", "")
	if !sameJSONForMVPTest(firstReturned, history[0]) || !sameJSONForMVPTest(secondReturned, history[1]) ||
		!sameJSONForMVPTest(accepted, got["review"]) || !(returned["event_seq"].(float64) < secondReview["event_seq"].(float64) &&
		secondReview["event_seq"].(float64) < accepted["event_seq"].(float64)) {
		t.Fatalf("review history changed after signoff: %+v", history)
	}
	if got := f.op("artifact.read", "", binding, ""); got["text"] != "初稿结果" {
		t.Fatal(got)
	}

	// Simulate a historical snapshot with a retained review row and artifact
	// binding, but without the matching timing events for the first execution.
	f.hostsExited()
	if err := f.s.Close(); err != nil {
		t.Fatal(err)
	}
	db := openTestControlDB(t, f.machine)
	_, err := db.Exec(`DELETE FROM events WHERE project_id=? AND
		((json_extract(body,'$.event')='task.reviewed' AND json_extract(body,'$.data.step.execution_id')=?) OR
		(json_extract(body,'$.event')='execution.state' AND json_extract(body,'$.data.state')='exited' AND json_extract(body,'$.data.execution_id')=?))`, f.project, first, first)
	if closeErr := db.Close(); err != nil || closeErr != nil {
		t.Fatalf("prepare unclocked snapshot: %v / %v", err, closeErr)
	}
	f.s = f.open()
	legacy := f.task(task)["executions"].([]any)
	old := legacy[0].(mvpObject)
	oldReview := mvpObject{"outcome": "returned", "note": "补上修订结论", "execution_id": first}
	if old["delivery"] != nil || !sameJSONForMVPTest(oldReview, old["review"]) || !sameJSONForMVPTest(artifact, old["artifact"]) ||
		!sameJSONForMVPTest(history[1], legacy[1]) || !sameJSONForMVPTest(history[2], legacy[2]) {
		t.Fatalf("legacy run inherited newer timestamps or lost its review: %+v", legacy)
	}
}

func requireMVPStampedReview(t *testing.T, run mvpObject, outcome, note string) mvpObject {
	t.Helper()
	review, ok := run["review"].(mvpObject)
	if !ok || review["outcome"] != outcome || review["note"] != note || review["execution_id"] != run["id"] {
		t.Fatalf("incorrect review: %+v", run)
	}
	delivery, ok := run["delivery"].(mvpObject)
	if !ok || delivery["recorded_at"] == nil || delivery["occurred_at"] == nil || review["recorded_at"] == nil ||
		delivery["event_seq"].(float64) >= review["event_seq"].(float64) {
		t.Fatalf("delivery and review timing should be independent: %+v", run)
	}
	return review
}

func TestMVPRecoveryPreservesReturnedAndFailedRunsAndContinues(t *testing.T) {
	f := newMVPFixture(t)
	create := func(key, employee string) string {
		return mvpID(f.op("task.create", key, mvpObject{"title": key, "employee_id": employee, "objective": "核对本地说明", "acceptance": []string{"给出说明"}}, ""), "task_id")
	}
	oldTask := create("old-task", f.alpha)
	request := mvpObject{"task_id": oldTask, "employee_id": f.alpha}
	f.op("task.dispatch", "original", request, "")
	original := f.completed(oldTask)
	f.review(oldTask, original, "returned-history", "returned", "请修订原稿", "")

	// The fixture deliberately returns the same bytes on a new execution.
	duplicate := mvpID(f.op("task.dispatch", "duplicate-output", request, ""), "execution_id")
	history := f.wait("rejected repeat", func() mvpObject { return f.task(oldTask) }, func(t mvpObject) bool {
		return t["state"] == "failed"
	})
	failed := mvpLatest(history)
	if failed["id"] != duplicate || failed["artifact"] != nil || !strings.Contains(failed["error"].(string), "与已退回版本相同") {
		t.Fatalf("fresh execution must still reject the repeated output: %+v", failed)
	}
	f.hostsExited()
	db := openTestControlDB(t, f.machine)
	t.Cleanup(func() { _ = db.Close() })
	counts := func() [3]int {
		t.Helper()
		var n [3]int
		if err := db.QueryRow(`SELECT (SELECT count(*) FROM events), (SELECT count(*) FROM artifacts), (SELECT count(*) FROM mvp_reviews)`).Scan(&n[0], &n[1], &n[2]); err != nil {
			t.Fatal(err)
		}
		return n
	}
	before := counts()
	if err := f.s.Close(); err != nil {
		t.Fatal(err)
	}
	f.s = f.open()
	for i := 0; i < 2; i++ {
		if err := Recover(f.ctx, f.s, f.machine, f.worker, f.project); err != nil {
			t.Fatalf("historical terminal replay must be idempotent: %v", err)
		}
	}
	if after := counts(); after != before || !sameJSONForMVPTest(history, f.task(oldTask)) {
		t.Fatalf("recovery changed historical state or duplicated records: %v -> %v", before, after)
	}

	// Leave one new execution reserved as if the desktop closed before staging.
	other := create("other-task", f.beta)
	data, err := json.Marshal(mvpObject{"project_id": f.project, "task_id": other, "employee_id": f.beta})
	if err != nil {
		t.Fatal(err)
	}
	reply, err := f.s.CallMVP(f.ctx, domain.MVPRequest{Op: "task.dispatch", ID: "other-reservation", Data: data},
		func(provider string) (string, error) { return f.program[provider], nil })
	if err != nil || !reply.OK {
		t.Fatalf("could not reserve unrelated fixture execution: %+v, %v", reply, err)
	}
	otherRun := mvpID(reply.Data.(mvpObject), "execution_id")
	root := rootFor(f.machine, f.project)
	if err := os.WriteFile(filepath.Join(root, duplicate, "events.jsonl"), []byte("{invalid}\n"), 0600); err != nil {
		t.Fatal(err)
	}
	err = Recover(f.ctx, f.s, f.machine, f.worker, f.project)
	if err == nil || !strings.Contains(err.Error(), duplicate) || !strings.Contains(err.Error(), "invalid character") {
		t.Fatalf("expected actionable error for the broken old execution: %v", err)
	}
	if _, err = os.Stat(filepath.Join(root, otherRun, "request.json")); err != nil {
		t.Fatalf("unrelated execution was not staged by recovery: %v", err)
	}
	if delivered := f.completed(other); delivered["id"] != otherRun || delivered["employee_id"] != f.beta || delivered["artifact"] == nil {
		t.Fatalf("unrelated reservation did not deliver: %+v", delivered)
	}
	if current := f.task(oldTask); !sameJSONForMVPTest(history, current) {
		t.Fatalf("failed old execution changed while the other task recovered: %+v", current)
	}
}

func TestMVPOfflineManagerDispatch(t *testing.T) {
	f := newMVPFixture(t)
	for name, body := range map[string]string{"权限说明.md": "权限入册", "隐私约定.md": "私密字段"} {
		if err := os.WriteFile(filepath.Join(f.space, name), []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
	}
	brief := mvpObject{"name": "安全审计任务书.md", "markdown": "# 白鹭\n交付格式待确认\n仅防御性代码审查"}
	create := func(id string, employees []string) string {
		return mvpID(f.op("case.create", id, mvpObject{"title": "安全审计", "team_id": f.team, "manager_id": f.lead,
			"employee_ids": append([]string{}, employees...), "brief": brief}, ""), "case_id")
	}
	read := func(c string) mvpObject { return f.op("case.read", "", mvpObject{"case_id": c}, "") }
	message := func(c, id, action, text, code string) {
		f.op("case.message", id, mvpObject{"case_id": c, "text": text, "action": action}, code)
	}
	waitCase := func(c, state string, minTurns int) mvpObject {
		return f.wait(c, func() mvpObject { return read(c) }, func(v mvpObject) bool {
			return v["state"] == state && len(v["turns"].([]any)) >= minTurns
		})
	}
	caseID := create("first-case", nil)
	message(caseID, "no-worker", "dispatch", "", "employee_unavailable")
	f.op("case.roster", "roster", mvpObject{"case_id": caseID, "employee_ids": []string{f.alpha, f.beta}}, "")
	message(caseID, "clarify", "discuss", "", "")
	first := waitCase(caseID, "discussing", 1)
	turn := first["turns"].([]any)[0].(mvpObject)
	managerRun := turn["execution"].(mvpObject)
	if !strings.Contains(turn["reply"].(string), "确认交付格式") || managerRun["employee_id"] != f.lead ||
		managerRun["delivery"].(mvpObject)["occurred_at"] == nil {
		t.Fatal(first)
	}
	message(caseID, "needs-info", "dispatch", "结束讨论", "")
	waitCase(caseID, "discussing", 2)
	message(caseID, "ready", "discuss", "使用三列表格", "")
	plan := waitCase(caseID, "ready_to_dispatch", 3)["plan"].(mvpObject)
	if plan["trigger"] != "requirements_clear" || plan["version"] != float64(3) {
		t.Fatal(plan)
	}
	as := plan["assignments"].([]any)
	alphaTask := mvpID(as[0].(mvpObject), "task_id")
	betaTask := mvpID(as[1].(mvpObject), "task_id")

	f.op("task.dispatch", "skip-manager", mvpObject{"task_id": alphaTask, "employee_id": f.beta}, "conflict")
	f.op("case.dispatch", "stale", mvpObject{"case_id": caseID, "version": 2}, "conflict")
	hold := filepath.Join(f.base, "hold-alpha")
	if err := os.WriteFile(hold, nil, 0600); err != nil {
		t.Fatal(err)
	}
	holdWork := filepath.Join(f.base, "hold-work-alpha")
	if err := os.WriteFile(holdWork, nil, 0600); err != nil {
		t.Fatal(err)
	}
	f.call("channel.enable", "disable-agy", mvpObject{"channel_id": "antigravity", "enabled": false}, "")
	args := mvpObject{"case_id": caseID, "version": plan["version"]}
	sent := f.op("case.dispatch", "send-partial", args, "")["assignments"].([]any)
	if sent[1].(mvpObject)["error"].(mvpObject)["code"] != "channel_disabled" {
		t.Fatal(sent)
	}
	alphaID := mvpID(sent[0].(mvpObject), "execution_id")
	started := f.wait("native started, no claim", func() mvpObject { return f.task(alphaTask) }, func(v mvpObject) bool {
		return v["state"] == "running"
	})
	before := mvpLatest(started)
	if before["id"] != alphaID || before["session_id"] == nil || before["claim"].(mvpObject)["state"] != "pending" {
		t.Fatalf("native receipt wrongly implies employee acknowledgement: %+v", before)
	}
	f.op("task.dispatch", "switch-during-active-run", mvpObject{"task_id": alphaTask, "employee_id": f.alpha, "expected_execution_id": alphaID}, "conflict")
	_ = f.s.Close()
	f.s = f.open()
	if err := Recover(f.ctx, f.s, f.machine, f.worker, f.project); err != nil {
		t.Fatal(err)
	}
	if after := mvpLatest(f.task(alphaTask)); after["id"] != before["id"] || after["session_id"] != before["session_id"] {
		t.Fatalf("reopen changed native session: before=%v after=%v", before, after)
	}
	if err := os.Remove(hold); err != nil {
		t.Fatal(err)
	}
	claimed := f.wait("claim before product", func() mvpObject { return f.task(alphaTask) }, func(t mvpObject) bool {
		run := mvpLatest(t)
		return run != nil && run["claim"].(mvpObject)["state"] == "claimed"
	})
	if run := mvpLatest(claimed); run["artifact"] != nil || claimed["state"] != "running" || run["session_id"] != before["session_id"] {
		t.Fatalf("claim and product were not independently timed: %+v", claimed)
	}
	if err := os.Remove(holdWork); err != nil {
		t.Fatal(err)
	}
	f.call("channel.enable", "enable-agy", mvpObject{"channel_id": "antigravity", "enabled": true}, "")
	sent = f.op("case.dispatch", "send-rest", args, "")["assignments"].([]any)
	f.op("case.dispatch", "send-again", args, "")
	waitCase(caseID, "dispatched", 3)
	for i, task := range []string{alphaTask, betaTask} {
		run := f.completed(task)
		claim := run["claim"].(mvpObject)
		evidence := claim["evidence"].(mvpObject)
		assignment := as[i].(mvpObject)
		if claim["state"] != "claimed" || claim["employee_id"] != assignment["employee_id"] ||
			claim["context_digest"] != assignment["context_digest"] || claim["plan_version"] != plan["version"] ||
			evidence["session_id"] != run["session_id"] || evidence["at"] == nil || run["id"] != sent[i].(mvpObject)["execution_id"] {
			t.Fatalf("claim is not tied to employee, plan and native identity: run=%v plan=%v", run, plan)
		}
		if claim["event_seq"].(float64) >= run["delivery"].(mvpObject)["event_seq"].(float64) {
			t.Fatalf("claim sequence should precede its own delivery: %+v", run)
		}
		verified := f.op("artifact.read", "", mvpObject{"task_id": task, "execution_id": run["id"], "artifact_id": evidence["artifact_id"]}, "")
		product := f.op("artifact.read", "", mvpObject{"task_id": task, "execution_id": run["id"], "artifact_id": run["artifact"].(mvpObject)["id"]}, "")
		if verified["artifact"].(mvpObject)["version"] != evidence["version"] ||
			!strings.HasPrefix(verified["text"].(string), "{") || !strings.HasPrefix(product["text"].(string), "# 审查结果 ") {
			t.Fatalf("expected equally real and independent receipt and product: %v / %v", verified, product)
		}
	}

	previous := mvpLatest(f.task(alphaTask))
	f.review(alphaTask, previous, "return-case-worker", "returned", "复核说明需修订", "")
	previous = mvpLatest(f.task(alphaTask))
	f.op("task.dispatch", "replace-case-worker", mvpObject{"task_id": alphaTask, "employee_id": f.beta}, "")
	revised := f.completed(alphaTask)
	now := f.task(alphaTask)
	history := now["executions"].([]any)
	if now["case_id"] != caseID || now["case_title"] != first["title"] || now["case_version"] != plan["version"] ||
		len(history) != 2 || previous["employee_id"] != f.alpha || revised["employee_id"] != f.beta ||
		!sameJSONForMVPTest(previous, history[0].(mvpObject)) {
		t.Fatalf("case attribution or original execution changed after worker replacement: %+v", now)
	}
	if previous["claim"].(mvpObject)["employee_id"] != f.alpha ||
		revised["claim"].(mvpObject)["employee_id"] != f.beta ||
		previous["artifact"].(mvpObject)["version"] == revised["artifact"].(mvpObject)["version"] {
		t.Fatalf("worker evidence was mixed after case handoff: %v / %v", previous, revised)
	}
	f.review(alphaTask, revised, "accept-case-worker", "accepted", "", "")

	explicitCase := create("second-case", []string{f.beta})
	message(explicitCase, "explicit", "dispatch", "现在结束沟通并派发，使用三列表格", "")
	second := waitCase(explicitCase, "ready_to_dispatch", 1)
	secondPlan := second["plan"].(mvpObject)
	if secondPlan["trigger"] != "user_instruction" {
		t.Fatal(second)
	}
	if err := os.WriteFile(filepath.Join(f.base, "deny-claim"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	f.op("case.dispatch", "bad-ack", mvpObject{"case_id": explicitCase, "version": secondPlan["version"]}, "")
	badTask := mvpID(secondPlan["assignments"].([]any)[0].(mvpObject), "task_id")
	bad := f.wait("wrong employee acknowledgement", func() mvpObject { return f.task(badTask) }, func(v mvpObject) bool { return v["state"] == "failed" })
	badRun := mvpLatest(bad)
	if badRun["session_id"] == nil || badRun["artifact"] != nil || badRun["claim"].(mvpObject)["state"] != "failed" {
		t.Fatal(bad)
	}

	trace, err := os.ReadFile(filepath.Join(f.base, "started.jsonl"))
	if err != nil {
		t.Fatal(err)
	}
	var assigned []string
	var produced []string
	for _, line := range strings.Split(strings.TrimSpace(string(trace)), "\n") {
		var rec struct {
			Provider, Prompt, Workspace string
			Claim, Work                 bool
		}
		if err := json.Unmarshal([]byte(line), &rec); err != nil {
			t.Fatal(err)
		}
		if !strings.HasSuffix(rec.Workspace, "中文 工作区") {
			t.Fatal("wrong workspace")
		}
		if rec.Claim || rec.Work {
			if strings.Contains(rec.Prompt, "# 白鹭") || strings.Contains(rec.Prompt, "查看 权限甲") && strings.Contains(rec.Prompt, "查看 隐私乙") ||
				strings.Contains(rec.Prompt, "权限入册") && strings.Contains(rec.Prompt, "私密字段") || !strings.Contains(rec.Prompt, "三列表格") {
				t.Fatalf("assignment lost clarification or included unrelated information: %s", rec.Prompt)
			}
			if rec.Claim {
				assigned = append(assigned, rec.Provider)
			} else {
				produced = append(produced, rec.Provider)
			}
		}
	}
	if !slices.Equal(assigned, []string{"codex", "antigravity", "antigravity", "antigravity"}) || !slices.Equal(produced, []string{"codex", "antigravity", "antigravity"}) {
		t.Fatalf("unexpected acknowledgement or work launches: %v / %v", assigned, produced)
	}
	if read(caseID)["brief"].(mvpObject)["markdown"] != brief["markdown"] {
		t.Fatal("original Markdown did not survive")
	}
}

func sameJSONForMVPTest(a, b any) bool {
	x, _ := json.Marshal(a)
	y, _ := json.Marshal(b)
	return string(x) == string(y)
}

func TestMVPSoloCaseUsesTheBoundExecutionEmployee(t *testing.T) {
	f := newMVPFixture(t)
	// The fixture's worker expects the material chosen during planning.
	if err := os.WriteFile(filepath.Join(f.space, "权限甲.md"), []byte("# 权限入册"), 0600); err != nil {
		t.Fatal(err)
	}
	caseID := mvpID(f.op("case.create", "solo-case", mvpObject{"title": "单人任务", "employee_id": f.alpha,
		"brief": mvpObject{"name": "solo.md", "markdown": "# 单人工作任务"}}, ""), "case_id")
	f.op("case.message", "solo-plan-turn", mvpObject{"case_id": caseID, "action": "dispatch", "text": "请给出三列表格。"}, "")
	read := func() mvpObject { return f.op("case.read", "", mvpObject{"case_id": caseID}, "") }
	c := f.wait("solo plan", read, func(view mvpObject) bool { return view["state"] == "ready_to_dispatch" })
	binding := c["binding"].(mvpObject)
	plan := c["plan"].(mvpObject)
	assignments := plan["assignments"].([]any)
	if binding["kind"] != "employee" || binding["employee_id"] != f.alpha ||
		c["manager_id"] != f.alpha || len(c["employee_ids"].([]any)) != 0 || len(assignments) != 1 {
		t.Fatalf("solo binding or plan: %+v", c)
	}
	assignment := assignments[0].(mvpObject)
	if assignment["employee_id"] != f.alpha {
		t.Fatalf("plan assigned another employee: %+v", assignment)
	}
	f.op("case.dispatch", "solo-self-dispatch", mvpObject{"case_id": caseID, "version": plan["version"]}, "")
	taskID := mvpID(assignment, "task_id")
	run := f.completed(taskID)
	if run["employee_id"] != f.alpha || f.task(taskID)["binding"].(mvpObject)["employee_id"] != f.alpha {
		t.Fatalf("solo execution changed binding: %+v", run)
	}
	f.review(taskID, run, "solo-accepted", "accepted", "", "")
	overview := f.call("master.overview.read", "", mvpObject{}, "")
	solo := overview["solo"].(mvpObject)["tasks"].(mvpObject)
	if solo["total"] != float64(1) || solo["done"] != float64(1) {
		t.Fatalf("solo overview: %+v", overview)
	}
	f.hostsExited()
}
