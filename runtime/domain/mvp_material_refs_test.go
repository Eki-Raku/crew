package domain

import (
	"database/sql"
	"fmt"
	"reflect"
	"strings"
	"testing"
)

type taskMaterialFixture struct {
	*mvpOrgTest
	projectID, taskID, employee, substitute string
}

func newTaskMaterialFixture(t *testing.T) *taskMaterialFixture {
	t.Helper()
	f := newMVPOrgTest(t, t.TempDir())
	fixtureGlobalChannels(t, f.store)
	p := f.id("project.create", "refs-project", "project_id", object{"name": "资料项目", "directory": t.TempDir()})
	hire := func(key string) string {
		return f.id("employee.save", key, "employee_id", object{"name": key, "position_id": "mvp-position-agile-backend", "channel_id": "codex"})
	}
	first, second := hire("refs-author"), hire("refs-substitute")
	task := f.id("task.create", "refs-task", "task_id", object{"project_id": p, "employee_id": first, "title": "整理资料", "objective": "归纳要点", "acceptance": []string{"有原文"}})
	f.resolve = fixtureDisplayProgram(t)
	return &taskMaterialFixture{f, p, task, first, second}
}

func (f *taskMaterialFixture) material(key, body string) string {
	f.t.Helper()
	return f.id("material.create", key, "material_id", object{"project_id": f.projectID, "title": key, "markdown": body})
}

func (f *taskMaterialFixture) setArgs(revision int, pins ...mvpMaterialPin) object {
	if pins == nil {
		pins = []mvpMaterialPin{}
	}
	return object{"project_id": f.projectID, "task_id": f.taskID, "expected_revision": revision, "references": pins}
}

func (f *taskMaterialFixture) read(run string) object {
	f.t.Helper()
	request := object{"project_id": f.projectID, "task_id": f.taskID}
	if run != "" {
		request["execution_id"] = run
	}
	return f.call("task.materials.read", "", request, nil).(object)
}

func (f *taskMaterialFixture) reserve(key, employee string) string {
	f.t.Helper()
	return f.id("task.dispatch", key, "execution_id", object{"project_id": f.projectID, "task_id": f.taskID, "employee_id": employee})
}

func (f *taskMaterialFixture) finish(run string) {
	f.t.Helper()
	if err := f.store.FailMVPBeforeStage(f.t.Context(), f.projectID, run); err != nil {
		f.t.Fatal(err)
	}
}

func TestMVPTaskMaterialsFreezeHistoryAndCarryAcrossHandoff(t *testing.T) {
	f := newTaskMaterialFixture(t)
	// An execution without selected materials must keep its historical empty set.
	emptyRun := f.reserve("empty", f.employee)
	f.finish(emptyRun)
	const original = "# 固定原稿\n\n  不改变空白\n"
	const revised = "# 修订稿\n独立修订"
	id := f.material("资料", original)
	v1 := mvpMaterialPin{id, 1}
	firstSet := f.setArgs(0, v1)
	f.call("task.materials.set", "select-original", firstSet, nil)
	f.call("task.materials.set", "select-original", firstSet, nil)
	f.requireProblem("task.materials.set", "stale", f.setArgs(0), "conflict")
	runA := f.reserve("first", f.employee)
	f.call("material.revise", "revise", object{"project_id": f.projectID, "material_id": id, "expected_revision": 1, "title": "资料新版", "markdown": revised}, nil)
	current := f.read("")
	refs := current["references"].([]mvpMaterialReferenceView)
	if current["revision"] != 1 || len(refs) != 1 || refs[0].Revision != 1 || refs[0].CurrentRevision != 2 || refs[0].Markdown != original || refs[0].Digest != hash([]byte(original)) {
		t.Fatal(current)
	}
	f.finish(runA)
	runB := f.reserve("handoff", f.substitute)
	// Changing a selection while its execution is active affects the next reservation.
	f.call("task.materials.set", "select-new", f.setArgs(1, mvpMaterialPin{id, 2}), nil)
	f.finish(runB)
	runC := f.reserve("revised", f.substitute)
	for _, c := range []struct {
		run, body, employee string
		version             int
	}{{runA, original, f.employee, 1}, {runB, original, f.substitute, 1}, {runC, revised, f.substitute, 2}} {
		intent, err := f.store.ExecutionIntent(t.Context(), f.projectID, c.run)
		if err != nil || intent.EmployeeID != c.employee || intent.MVPTaskMaterials == nil || intent.MVPTaskMaterials.Revision != c.version || !strings.Contains(intent.Instructions, c.body) {
			t.Fatalf("reserved %s: %+v, %v", c.run, intent, err)
		}
		got := f.read(c.run)
		items := got["references"].([]mvpMaterialReferenceView)
		if got["execution_id"] != c.run || len(items) != 1 || items[0].Markdown != c.body || items[0].Revision != c.version || items[0].CurrentRevision != 2 {
			t.Fatalf("historical material: %v", got)
		}
	}
	empty := f.read(emptyRun)
	if empty["revision"] != 0 || len(empty["references"].([]mvpMaterialReferenceView)) != 0 {
		t.Fatal(empty)
	}
	reverse := object{"project_id": f.projectID, "material_id": id}
	page := f.call("material.references", "", reverse, nil).(object)
	all := page["references"].([]object)
	if len(all) != 4 || all[0]["kind"] != "current" || all[0]["revision"] != 2 || all[0]["task_title"] != "整理资料" {
		t.Fatal(page)
	}
	order := map[string]int{}
	for _, row := range all[1:] {
		if row["kind"] != "execution" || row["task_id"] != f.taskID {
			t.Fatal(row)
		}
		order[row["execution_id"].(string)] = row["revision"].(int)
	}
	if !reflect.DeepEqual(order, map[string]int{runA: 1, runB: 1, runC: 2}) {
		t.Fatal(order)
	}
	reverse["revision"], reverse["limit"] = 1, 1
	page = f.call("material.references", "", reverse, nil).(object)
	if page["next_offset"] != 1 || len(page["references"].([]object)) != 1 {
		t.Fatal(page)
	}
	reverse["offset"] = page["next_offset"]
	last := f.call("material.references", "", reverse, nil).(object)
	if last["next_offset"] != nil || last["references"].([]object)[0]["execution_id"] == page["references"].([]object)[0]["execution_id"] {
		t.Fatal(last)
	}
	f.requireProblem("task.materials.read", "", object{"project_id": f.projectID, "task_id": f.taskID, "execution_id": "unknown"}, "not_found")
	other := f.id("task.create", "other-task", "task_id", object{"project_id": f.projectID, "employee_id": f.employee, "title": "整理资料", "objective": "另一任务", "acceptance": []string{"有原文"}})
	f.requireProblem("task.materials.read", "", object{"project_id": f.projectID, "task_id": other, "execution_id": runA}, "not_found")
}

func TestMVPTaskMaterialsValidateBoundsArchiveAndProjectIsolation(t *testing.T) {
	f := newTaskMaterialFixture(t)
	id := f.material("正文", "原文")
	pin := mvpMaterialPin{id, 1}
	f.call("task.materials.set", "pin", f.setArgs(0, pin), nil)
	f.call("material.archive", "archive", object{"project_id": f.projectID, "material_id": id, "expected_revision": 1, "archived": true}, nil)
	other := f.material("增补", "补充内容")
	f.call("task.materials.set", "retain", f.setArgs(1, pin, mvpMaterialPin{other, 1}), nil)
	run := f.reserve("archived-use", f.employee)
	items := f.read(run)["references"].([]mvpMaterialReferenceView)
	if len(items) != 2 || items[0].Markdown != "原文" || !items[0].Archived || items[0].CurrentRevision != 2 {
		t.Fatal(items)
	}
	f.call("task.materials.set", "clear", f.setArgs(2), nil)
	for index, bad := range []object{f.setArgs(3, pin, pin), f.setArgs(3, mvpMaterialPin{other, 0}), f.setArgs(3, make([]mvpMaterialPin, 9)...),
		{"project_id": f.projectID, "task_id": f.taskID, "expected_revision": 3, "references": nil},
		{"project_id": f.projectID, "task_id": f.taskID, "references": []any{}},
		{"project_id": f.projectID, "task_id": f.taskID, "expected_revision": 3, "references": []object{{"material_id": other, "revision": 1, "title": "不接收客户端原文"}}},
	} {
		f.requireProblem("task.materials.set", fmt.Sprintf("bad-%d", index), bad, "invalid_request")
	}
	f.requireProblem("task.materials.set", "archived-readd", f.setArgs(3, pin), "conflict")
	f.requireProblem("task.materials.set", "unknown-revision", f.setArgs(3, mvpMaterialPin{other, 2}), "not_found")
	large := []mvpMaterialPin{}
	for i := 0; i < 3; i++ {
		large = append(large, mvpMaterialPin{f.material(fmt.Sprintf("large-%d", i), strings.Repeat("a", 24*1024)), 1})
	}
	f.requireProblem("task.materials.set", "oversized", f.setArgs(3, large...), "invalid_request")
	otherProject := f.id("project.create", "other-project", "project_id", object{"name": "另一个项目", "directory": t.TempDir()})
	otherID := f.id("material.create", "other-material", "material_id", object{"project_id": otherProject, "title": "正文", "markdown": "不同项目"})
	f.requireProblem("task.materials.set", "foreign", f.setArgs(3, mvpMaterialPin{otherID, 1}), "not_found")
	f.requireProblem("material.references", "", object{"project_id": otherProject, "material_id": id}, "not_found")
	if current := f.read(""); current["revision"] != 3 || len(current["references"].([]mvpMaterialReferenceView)) != 0 {
		t.Fatal(current)
	}
	if historical := f.read(run)["references"].([]mvpMaterialReferenceView); len(historical) != 2 || historical[0].MaterialID != id {
		t.Fatal(historical)
	}
}

func TestMVPTaskMaterialsCaseAssignmentUsesSameReservation(t *testing.T) {
	f := newTaskMaterialFixture(t)
	c := f.id("case.create", "solo-case", "case_id", object{"project_id": f.projectID, "title": "项目内分工", "employee_id": f.employee, "brief": object{"name": "brief.md", "markdown": "任务书"}})
	child := "mvp-case-task-" + hash([]byte(c+"/"+f.employee))
	request := object{"project_id": f.projectID, "task_id": child, "expected_revision": 0, "references": []mvpMaterialPin{{f.material("分工资料", "交付资料正文"), 1}}}
	f.requireProblem("task.materials.set", "pre-plan", request, "not_found")
	// Seed the state saved by a prepared manager plan, without running a model.
	if err := f.store.transaction(t.Context(), func(tx *sql.Tx) error {
		plan := mvpCasePlan{Version: 1, Assignments: []mvpCaseAssignment{{Employee: f.employee, Task: child, Title: "分工", ContextDigest: "frozen-assignment"}}}
		if err := mvpCreateTask(t.Context(), tx, child, mvpArgs{Project: f.projectID, Employee: f.employee, Title: "分工", Objective: "已有分工上下文", Acceptance: []string{"有结果"}}); err != nil {
			return err
		}
		if _, err := tx.Exec("INSERT INTO mvp_case_assignments VALUES(?,?,?,?,?)", f.projectID, c, child, 1, "frozen-assignment"); err != nil {
			return err
		}
		_, err := tx.Exec("UPDATE mvp_cases SET plan=? WHERE project_id=? AND id=?", asJSON(t, plan), f.projectID, c)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	f.call("task.materials.set", "post-plan", request, nil)
	out := f.call("case.dispatch", "dispatch-plan", object{"project_id": f.projectID, "case_id": c, "version": 1}, nil).(object)
	r := out["assignments"].([]MVPAssignmentReceipt)[0]
	if r.Error != nil || r.Run == "" {
		t.Fatal(r)
	}
	intent, err := f.store.ExecutionIntent(t.Context(), f.projectID, r.Run)
	if err != nil || intent.MVPAssignment == nil || intent.MVPAssignment.Task != child || !strings.Contains(intent.Instructions, "交付资料正文") || !strings.Contains(intent.Instructions, "已有分工上下文") {
		t.Fatalf("case execution intent: %#v, %v", intent, err)
	}
	read := f.call("task.materials.read", "", object{"project_id": f.projectID, "task_id": child, "execution_id": r.Run}, nil).(object)
	if items := read["references"].([]mvpMaterialReferenceView); len(items) != 1 || items[0].Markdown != "交付资料正文" {
		t.Fatal(read)
	}
}

func TestMVPTaskMaterialsConcurrentFirstSelection(t *testing.T) {
	f := newTaskMaterialFixture(t)
	type attempt struct {
		id    string
		reply MVPReply
		err   error
	}
	start := make(chan struct{})
	results := make(chan attempt, 2)
	for _, key := range []string{"left", "right"} {
		id := f.material(key, key)
		req := MVPRequest{Op: "task.materials.set", ID: "choose-" + key, Data: asJSON(t, f.setArgs(0, mvpMaterialPin{id, 1}))}
		go func() {
			<-start
			reply, err := f.store.CallMVP(t.Context(), req, nil)
			results <- attempt{id, reply, err}
		}()
	}
	close(start)
	var winner string
	var conflicts int
	for range 2 {
		a := <-results
		switch {
		case a.err != nil:
			t.Fatal(a.err)
		case a.reply.OK:
			winner = a.id
		case a.reply.Error != nil && a.reply.Error.Code == "conflict":
			conflicts++
		default:
			t.Fatal(a.reply)
		}
	}
	current := f.read("")
	refs := current["references"].([]mvpMaterialReferenceView)
	if winner == "" || conflicts != 1 || current["revision"] != 1 || len(refs) != 1 || refs[0].MaterialID != winner {
		t.Fatal("concurrent first selection", winner, conflicts, current)
	}
}
