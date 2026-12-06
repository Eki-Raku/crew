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

func TestMVPOrganizationExecutionConflictsAndRelocatedRetry(t *testing.T) {
	f := newMVPOrgTest(t, t.TempDir())
	oldDir, newDir := t.TempDir(), t.TempDir()
	project := f.id("project.create", "project", "project_id", object{"name": "项目", "directory": oldDir})
	position := f.id("position.create", "position", "position_id", object{"group": "execution", "name": "开发"})
	fixtureGlobalChannels(t, f.store)
	employee := object{"position_id": position, "name": "小林", "channel_id": "codex"}
	employeeID := f.id("employee.save", "hire", "employee_id", employee)
	task := f.id("task.create", "task", "task_id", object{"project_id": project, "title": "草稿", "employee_id": employeeID, "objective": "完成草稿", "acceptance": []string{"有结果"}})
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
	f.call("position.update", "position-while-active", object{"position_id": position, "group": "management", "prompt": "审查任务"}, nil)
	if got := f.project(project, false); got["project"].(mvpProject).Directory != original.WorkspaceRoot ||
		got["employees"].([]object)[0]["enabled"] != true || got["employees"].([]object)[0]["group"] != nil {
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

func fixtureGlobalChannels(t *testing.T, store *Store) {
	t.Helper()
	if _, err := store.db.Exec(`INSERT OR IGNORE INTO channels(id,app_id,kind,credential_ref,enabled,models,verified_at)
		VALUES ('codex','codex','subscription','os-profile:codex-default',1,'null',''),
		       ('antigravity','antigravity','subscription','os-profile:antigravity-default',1,'null','')`); err != nil {
		t.Fatal(err)
	}
}
