package domain

import (
	"context"
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

type mvpOrgTest struct {
	t       *testing.T
	store   *Store
	resolve MVPExecutable
}

func newMVPOrgTest(t *testing.T, root string) *mvpOrgTest {
	t.Helper()
	return &mvpOrgTest{t: t,
		store: openStore(t, root, func(context.Context, ChannelProbeRequest) (ChannelProbeResult, error) {
			t.Fatal("organization change attempted a channel probe")
			return ChannelProbeResult{}, nil
		}),
		resolve: func(string) (string, error) {
			t.Fatal("organization change attempted to resolve an executable")
			return "", nil
		},
	}
}

func (f *mvpOrgTest) call(op, id string, data object, problem *MVPProblem) any {
	f.t.Helper()
	reply, err := f.store.CallMVP(f.t.Context(), MVPRequest{Op: op, ID: id, Data: asJSON(f.t, data)}, f.resolve)
	if err != nil || reply.OK != (problem == nil) || !reflect.DeepEqual(reply.Error, problem) {
		f.t.Fatalf("%s %s: got reply %s, err %v, want problem %+v", op, id, asJSON(f.t, reply), err, problem)
	}
	return reply.Data
}

func (f *mvpOrgTest) id(op, request, key string, data object) string {
	f.t.Helper()
	return f.call(op, request, data, nil).(object)[key].(string)
}

func (f *mvpOrgTest) reject(op string, data object, code, message string) {
	f.t.Helper()
	f.call(op, "rejected-"+op, data, &MVPProblem{Code: code, Message: message})
}

func (f *mvpOrgTest) project(id string, includeArchived bool) object {
	f.t.Helper()
	return f.call("project.read", "", object{"project_id": id, "include_archived": includeArchived}, nil).(object)
}

func TestMVPProjectUpdateAndArchive(t *testing.T) {
	root := t.TempDir()
	f := newMVPOrgTest(t, root)
	firstDir, secondDir, newDir := t.TempDir(), t.TempDir(), t.TempDir()
	first := f.id("project.create", "first", "project_id", object{"name": "  甲项目 ", "directory": firstDir})
	second := f.id("project.create", "second", "project_id", object{"name": "乙项目", "directory": secondDir})
	f.reject("project.create", object{"name": " 甲项目 ", "directory": newDir}, "conflict", "已有同名项目。")
	f.reject("project.update", object{"project_id": first}, "invalid_request", "请提供项目名称或工作目录。")
	f.reject("project.update", object{"project_id": first, "name": "　 "}, "invalid_request", "请输入项目名称。")
	f.reject("project.update", object{"project_id": first, "name": nil}, "invalid_request", "项目名称和工作目录必须是字符串。")
	f.reject("project.update", object{"project_id": first, "name": " 乙项目 "}, "conflict", "已有同名项目。")
	f.reject("project.update", object{"project_id": first, "name": "不会写入", "directory": secondDir}, "conflict", "此目录或记录已经存在。")
	f.reject("project.update", object{"project_id": first, "directory": "./relative"}, "directory_unavailable", "工作目录不可访问，请检查目录是否仍在原位置以及访问权限。")
	f.reject("project.update", object{"project_id": "missing", "name": "项目"}, "not_found", "找不到所选项目或记录。")
	f.reject("project.archive", object{"project_id": first, "archived": nil}, "invalid_request", "请选择归档或恢复项目。")
	if got := f.project(first, false)["project"].(mvpProject); got.Name != "甲项目" {
		t.Fatalf("partial project update: %+v", got)
	}
	update := object{"project_id": first, "name": "  新项目　", "directory": newDir}
	for range 2 {
		if got := f.id("project.update", "rename", "project_id", update); got != first {
			t.Fatal(got)
		}
	}
	f.call("project.update", "rename", object{"project_id": first, "name": "不同内容"}, &MVPProblem{
		Code: "conflict", Message: "记录已变化或仍在执行，请刷新后查看当前状态。",
	})
	savedDir, err := f.store.MVPProjectDirectory(t.Context(), first)
	canonical, dirErr := filepath.EvalSymlinks(newDir)
	if err != nil || dirErr != nil || savedDir != canonical {
		t.Fatalf("saved directory %q, %v, canonical %q %v", savedDir, err, canonical, dirErr)
	}
	var roots string
	if err := f.store.db.QueryRow("SELECT roots FROM projects WHERE id=?", first).Scan(&roots); err != nil ||
		roots != string(asJSON(t, []string{canonical})) {
		t.Fatalf("legacy roots %s: %v", roots, err)
	}
	archive := object{"project_id": first, "archived": true}
	wantArchive := object{"project_id": first, "archived": true}
	if got := f.call("project.archive", "archive", archive, nil); string(asJSON(t, got)) != string(asJSON(t, wantArchive)) {
		t.Fatal(got)
	}
	// Reopening an archived project keeps its history and the option to restore.
	reopened := newMVPOrgTest(t, root)
	if got := reopened.project(first, false)["project"].(mvpProject); !got.Archived || got.Name != "新项目" {
		t.Fatalf("archived project: %+v", got)
	}
	list := func(params object) []object {
		return reopened.call("workspace.read", "", params, nil).(object)["projects"].([]object)
	}
	if got := list(object{}); len(got) != 1 || got[0]["id"] != second || got[0]["archived"] != nil {
		t.Fatalf("default project list: %v", got)
	}
	if got := list(object{"include_archived": true}); len(got) != 2 || got[0]["id"] != first || got[0]["archived"] != true {
		t.Fatalf("all projects: %v", got)
	}
	reopened.reject("task.dispatch", object{"project_id": first}, "conflict", "项目已归档，请恢复项目后再启动执行。")
	reopened.call("project.archive", "restore", object{"project_id": first, "archived": false}, nil)
	reopened.call("project.archive", "archive", archive, nil)
	if got := list(object{}); len(got) != 2 || got[0]["id"] != first || got[0]["archived"] != nil {
		t.Fatalf("replay re-archived a restored project: %v", got)
	}
}

func TestMVPPositionAndEmployeeChanges(t *testing.T) {
	f := newMVPOrgTest(t, t.TempDir())
	project := f.id("project.create", "project", "project_id", object{"name": "项目", "directory": t.TempDir()})
	other := f.id("project.create", "other-project", "project_id", object{"name": "外部项目", "directory": t.TempDir()})
	oldPos := f.id("position.create", "source", "position_id", object{"project_id": project, "name": " 开发 "})
	newPos := f.id("position.create", "dest", "position_id", object{"project_id": project, "name": "审查"})
	foreignPos := f.id("position.create", "foreign", "position_id", object{"project_id": other, "name": "审查"})
	f.reject("position.create", object{"project_id": project, "name": " 开发 "}, "conflict", "此项目已有同名岗位。")
	f.reject("position.update", object{"project_id": project, "position_id": oldPos, "name": " "}, "invalid_request", "请输入岗位名称。")
	f.reject("position.update", object{"project_id": project, "position_id": oldPos, "name": " 审查 "}, "conflict", "此项目已有同名岗位。")
	f.reject("position.update", object{"project_id": project, "position_id": foreignPos, "name": "越界"}, "not_found", "找不到所选项目或记录。")
	f.reject("position.archive", object{"project_id": project, "position_id": oldPos}, "invalid_request", "请选择归档或恢复岗位。")
	f.reject("position.archive", object{"project_id": project, "position_id": foreignPos, "archived": true}, "not_found", "找不到所选项目或记录。")
	rename := object{"project_id": project, "position_id": oldPos, "name": " 工程 "}
	for range 2 {
		if got := f.id("position.update", "rename", "position_id", rename); got != oldPos {
			t.Fatal(got)
		}
	}

	employee := object{"project_id": project, "position_id": oldPos, "group": "execution", "name": " 小林 ", "channel_id": "codex"}
	employeeID := f.id("employee.save", "hire", "employee_id", employee)
	blocker := object{"project_id": project, "position_id": oldPos, "group": "execution", "name": "小陈", "channel_id": "codex"}
	blockerID := f.id("employee.save", "hire-blocker", "employee_id", blocker)
	archive := object{"project_id": project, "position_id": oldPos, "archived": true}
	f.reject("position.archive", archive, "conflict", "此岗位仍有 2 名启用员工，请先移岗或停用。")
	duplicate := object{"project_id": project, "position_id": newPos, "group": "execution", "name": "小林", "channel_id": "codex"}
	f.reject("employee.save", duplicate, "conflict", "此项目已有同名的启用员工。")
	duplicate["enabled"] = false
	duplicateID := f.id("employee.save", "disabled-name", "employee_id", duplicate)
	duplicate["employee_id"], duplicate["enabled"] = duplicateID, true
	f.reject("employee.save", duplicate, "conflict", "此项目已有同名的启用员工。")
	employee["employee_id"], employee["position_id"] = employeeID, foreignPos
	f.reject("employee.save", employee, "not_found", "找不到所选项目或记录。")
	employee["employee_id"], employee["position_id"] = "missing", newPos
	f.reject("employee.save", employee, "not_found", "找不到所选项目或记录。")
	employee["employee_id"], employee["name"] = employeeID, " "
	f.reject("employee.save", employee, "invalid_request", "请输入员工名称并选择岗位。")
	employee["name"], employee["channel_id"] = " 小林 ", other+":codex"
	f.reject("employee.save", employee, "invalid_request", "请选择 Codex 或 Antigravity 订阅渠道。")
	employee["channel_id"], employee["effort"] = "antigravity", " -unsafe "
	f.reject("employee.save", employee, "invalid_request", "模型或推理强度格式无效。")
	channel := object{"project_id": project, "channel_id": "antigravity", "enabled": false}
	f.call("channel.enable", "channel-off", channel, nil)
	employee["model"], employee["effort"] = " 未知模型 ", " custom "
	f.reject("employee.save", employee, "channel_disabled", "所选订阅渠道已停用，请先启用或选择其他渠道。")
	channel["enabled"] = true
	f.call("channel.enable", "channel-on", channel, nil)
	for range 2 {
		if got := f.id("employee.save", "move", "employee_id", employee); got != employeeID {
			t.Fatal(got)
		}
	}
	view := f.project(project, false)
	if got := view["employees"].([]object)[0]; got["id"] != employeeID || got["name"] != "小林" || got["position_id"] != newPos ||
		got["channel_id"] != "antigravity" || got["model"] != " 未知模型 " || got["effort"] != " custom " || got["enabled"] != true {
		t.Fatalf("moved employee: %v", got)
	}
	var revisionCount int
	if err := f.store.db.QueryRow("SELECT count(*) FROM config_history WHERE employee_id=?", employeeID).Scan(&revisionCount); err != nil || revisionCount != 2 {
		t.Fatalf("duplicate replay wrote config history: %d %v", revisionCount, err)
	}
	f.call("channel.enable", "old-channel-off", object{"project_id": project, "channel_id": "codex", "enabled": false}, nil)
	blocker["employee_id"], blocker["enabled"] = blockerID, false
	f.call("employee.save", "disable", blocker, nil)
	f.call("position.archive", "position-archive", archive, nil)
	view = f.project(project, false)
	if got := view["positions"].([]object); len(got) != 1 || got[0]["id"] != newPos {
		t.Fatalf("default positions: %v", got)
	}
	if got := view["employees"].([]object)[1]; got["id"] != blockerID || got["position_id"] != oldPos || got["enabled"] != false {
		t.Fatalf("disabled employee disappeared or changed: %v", got)
	}
	if got := f.project(project, true)["positions"].([]object); len(got) != 2 || got[0]["name"] != "工程" || got[0]["archived"] != true {
		t.Fatalf("all positions: %v", got)
	}
	blocker["enabled"] = true
	f.reject("employee.save", blocker, "conflict", "所选岗位已归档，请恢复岗位或选择其他岗位。")
	f.call("position.archive", "position-restore", object{"project_id": project, "position_id": oldPos, "archived": false}, nil)
	f.call("position.archive", "position-archive", archive, nil)
	if got := f.project(project, false)["positions"].([]object); len(got) != 2 || got[0]["id"] != oldPos || got[0]["archived"] != nil {
		t.Fatalf("replay re-archived a restored position: %v", got)
	}
}

func TestMVPOrganizationExecutionConflictsAndRelocatedRetry(t *testing.T) {
	f := newMVPOrgTest(t, t.TempDir())
	oldDir, newDir := t.TempDir(), t.TempDir()
	project := f.id("project.create", "project", "project_id", object{"name": "项目", "directory": oldDir})
	position := f.id("position.create", "position", "position_id", object{"project_id": project, "name": "开发"})
	employee := object{"project_id": project, "position_id": position, "group": "execution", "name": "小林", "channel_id": "codex"}
	employeeID := f.id("employee.save", "hire", "employee_id", employee)
	task := f.id("task.create", "task", "task_id", object{"project_id": project, "title": "草稿", "objective": "完成草稿", "acceptance": []string{"有结果"}})
	request := object{"project_id": project, "task_id": task, "employee_id": employeeID}
	program := filepath.Join(t.TempDir(), "fixture")
	if err := os.WriteFile(program, []byte("test executable identity only"), 0700); err != nil {
		t.Fatal(err)
	}
	noExecute := f.resolve
	f.resolve = func(string) (string, error) { return program, nil }
	run := f.id("task.dispatch", "run", "execution_id", request)
	f.resolve = noExecute
	original, err := f.store.ExecutionIntent(t.Context(), project, run)
	if err != nil {
		t.Fatal(err)
	}
	employee["employee_id"], employee["enabled"] = employeeID, false
	relocate := object{"project_id": project, "directory": newDir}
	archive := object{"project_id": project, "archived": true}
	for _, state := range []string{"reserved", "starting", "running", "stop_requested", "unknown"} {
		// The conflict checks read the persisted state. No worker or CLI is launched.
		if _, err := f.store.db.Exec("UPDATE executions SET state=? WHERE id=?", state, run); err != nil {
			t.Fatal(err)
		}
		f.reject("project.update", relocate, "conflict", "项目仍有执行进行中或等待对账，暂不能更改工作目录。")
		f.reject("project.archive", archive, "conflict", "项目仍有执行进行中或等待对账，暂不能归档或恢复。")
		f.reject("employee.save", employee, "conflict", "员工仍有执行进行中或等待对账，暂不能停用。")
	}
	f.call("project.update", "rename-while-active", object{"project_id": project, "name": "新名称"}, nil)
	f.call("position.update", "position-while-active", object{"project_id": project, "position_id": position, "default_group": "management", "prompt": "审查任务"}, nil)
	if got := f.project(project, false); got["project"].(mvpProject).Directory != original.WorkspaceRoot ||
		got["employees"].([]object)[0]["enabled"] != true || got["positions"].([]object)[0]["default_group"] != "management" ||
		got["employees"].([]object)[0]["group"] != "execution" {
		t.Fatalf("active project, employee or position changed unexpectedly: %v", got)
	}
	if _, err := f.store.db.Exec("UPDATE executions SET state='reserved' WHERE id=?", run); err != nil {
		t.Fatal(err)
	}
	if err := f.store.FailMVPBeforeStage(t.Context(), project, run); err != nil {
		t.Fatal(err)
	}
	f.call("project.update", "relocate", relocate, nil)
	f.resolve = func(string) (string, error) { return program, nil }
	retry := f.id("task.dispatch", "retry", "execution_id", request)
	newIntent, err := f.store.ExecutionIntent(t.Context(), project, retry)
	want, dirErr := filepath.EvalSymlinks(newDir)
	if err != nil || dirErr != nil || newIntent.WorkspaceRoot != want || newIntent.WorkspaceID != original.WorkspaceID ||
		newIntent.DutyPrompt != "审查任务" || newIntent.ConfigRevision != original.ConfigRevision {
		t.Fatalf("new execution root %q, want %q, errors %v %v", newIntent.WorkspaceRoot, want, err, dirErr)
	}
	if oldIntent, err := f.store.ExecutionIntent(t.Context(), project, run); err != nil || !reflect.DeepEqual(oldIntent, original) {
		t.Fatalf("historical intent changed: %v %v", oldIntent, err)
	}
	if err := f.store.FailMVPBeforeStage(t.Context(), project, retry); err != nil {
		t.Fatal(err)
	}
	f.resolve = noExecute
	f.call("employee.save", "disable-after-run", employee, nil)
	f.call("project.archive", "archive-after-run", archive, nil)
	if got := f.project(project, true)["tasks"].([]mvpTask); len(got) != 1 || len(got[0].Executions) != 2 {
		t.Fatalf("archive lost execution history: %v", got)
	}
}

func TestMVPArchiveTablesInitializeExistingCurrentVersion(t *testing.T) {
	root := t.TempDir()
	f := newMVPOrgTest(t, root)
	project := f.id("project.create", "project", "project_id", object{"name": "已登记项目", "directory": t.TempDir()})
	pos := f.id("position.create", "position", "position_id", object{"project_id": project, "name": "开发"})
	f.id("employee.save", "employee", "employee_id", object{"project_id": project, "position_id": pos, "group": "execution", "name": "小林", "channel_id": "codex"})
	before := asJSON(t, f.project(project, false))
	if _, err := f.store.db.Exec("DROP TABLE mvp_archived_positions; DROP TABLE mvp_archived_projects"); err != nil {
		t.Fatal(err)
	}
	reopened := newMVPOrgTest(t, root)
	monitorIntegrity(t, reopened.store.db, schemaVersion)
	if got := asJSON(t, reopened.project(project, false)); string(got) != string(before) {
		t.Fatalf("opening the old database changed the project: %s != %s", got, before)
	}
}
