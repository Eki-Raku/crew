package domain

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestMVPProjectLibrarySnapshotsArchiveAndIsolation(t *testing.T) {
	root, directory := t.TempDir(), t.TempDir()
	f := newMVPOrgTest(t, root)
	project := f.id("project.create", "a", "project_id", object{"name": "项目甲", "directory": directory})
	other := f.id("project.create", "b", "project_id", object{"name": "项目乙", "directory": t.TempDir()})
	file := filepath.Join(directory, "设计.md")
	const original = "# 初稿\r\n\r\n    保留缩进与换行。  \r\n"
	if err := os.WriteFile(file, []byte(original), 0600); err != nil {
		t.Fatal(err)
	}
	create := object{"project_id": project, "title": "需求", "relative_path": "设计.md"}
	id := f.id("material.create", "import", "material_id", create)
	second := f.id("material.create", "another", "material_id", object{"project_id": project, "title": "需求", "markdown": "同名另一份"})
	if id == second {
		t.Fatal("titles must not identify documents")
	}
	if err := os.WriteFile(file, []byte("外部已更新"), 0600); err != nil {
		t.Fatal(err)
	}
	if got := f.id("material.create", "import", "material_id", create); got != id {
		t.Fatal("replay imported the changed file again")
	}
	read := func(rev int, wantText, source string, wantRev, head int, archived, currentArchived bool) {
		t.Helper()
		a := object{"project_id": project, "material_id": id}
		if rev != 0 {
			a["revision"] = rev
		}
		var got struct {
			mvpLibraryVersion
			CurrentRevision int  `json:"current_revision"`
			CurrentArchived bool `json:"current_archived"`
		}
		if err := json.Unmarshal(asJSON(t, f.call("material.read", "", a, nil)), &got); err != nil {
			t.Fatal(err)
		}
		if got.MaterialID != id || got.Title != "需求" || got.Markdown != wantText || got.Digest != hash([]byte(wantText)) || got.Source != source || got.Revision != wantRev || got.CurrentRevision != head || got.Archived != archived || got.CurrentArchived != currentArchived {
			t.Fatalf("unexpected material: %+v", got)
		}
	}
	read(0, original, "设计.md", 1, 1, false, false)
	f.call("material.revise", "revise", object{"project_id": project, "material_id": id, "expected_revision": 1, "title": "需求", "relative_path": "设计.md", "source": "评审记录"}, nil)
	if err := os.Remove(file); err != nil {
		t.Fatal(err)
	}
	archive := func(request string, expected int, desired bool, want int) {
		t.Helper()
		data := object{"project_id": project, "material_id": id, "expected_revision": expected, "archived": desired}
		got := f.call("material.archive", request, data, nil).(object)
		if got["revision"] != want || got["archived"] != desired {
			t.Fatal(got)
		}
	}
	archive("archive", 2, true, 3)
	archive("already-archived", 3, true, 3)
	read(1, original, "设计.md", 1, 3, false, true)
	read(0, "外部已更新", "评审记录", 3, 3, true, true)
	f.requireProblem("material.revise", "archived-revise", object{"project_id": project, "material_id": id, "expected_revision": 3, "title": "改动", "markdown": "改动"}, "conflict")
	f.requireProblem("material.archive", "outdated-restore", object{"project_id": project, "material_id": id, "expected_revision": 1, "archived": false}, "conflict")
	list := func(project string, all bool) []object {
		return f.call("material.list", "", object{"project_id": project, "include_archived": all}, nil).(object)["materials"].([]object)
	}
	if visible := list(project, false); len(visible) != 1 || visible[0]["material_id"] != second || visible[0]["markdown"] != nil {
		t.Fatal(visible)
	}
	if len(list(project, true)) != 2 || len(list(other, true)) != 0 {
		t.Fatal("material listing crossed archive or project boundaries")
	}
	f.requireProblem("material.read", "foreign", object{"project_id": other, "material_id": id, "revision": 1}, "not_found")
	f.requireProblem("material.revise", "foreign-edit", object{"project_id": other, "material_id": id, "expected_revision": 3, "title": "越界", "markdown": "越界"}, "not_found")
	archive("restore", 3, false, 4)
	if err := f.store.Close(); err != nil {
		t.Fatal(err)
	}
	f = newMVPOrgTest(t, root)
	read(3, "外部已更新", "评审记录", 3, 4, true, false)
	read(0, "外部已更新", "评审记录", 4, 4, false, false)
	blob := monitorScalar[string](t, f.store.db, `SELECT p.material_root||'/crew-v1/'||m.area||'/'||m.digest||'.json' FROM project_materials m JOIN projects p ON p.id=m.project_id WHERE m.project_id=? AND m.kind='library' AND m.id=? AND m.revision=4`, project, id)
	if err := os.WriteFile(blob, []byte("corrupted test snapshot"), 0600); err != nil {
		t.Fatal(err)
	}
	if len(list(project, false)) != 2 {
		t.Fatal("listing must only read metadata")
	}
	f.requireProblem("material.read", "broken", object{"project_id": project, "material_id": id}, "conflict")
	read(1, original, "设计.md", 1, 4, false, false)
}

func TestMVPProjectLibraryConcurrentRevision(t *testing.T) {
	f := newMVPOrgTest(t, t.TempDir())
	project := f.id("project.create", "project", "project_id", object{"name": "并发", "directory": t.TempDir()})
	id := f.id("material.create", "initial", "material_id", object{"project_id": project, "title": "决定", "markdown": "初稿"})
	type result struct {
		reply MVPReply
		err   error
	}
	start := make(chan struct{})
	results := make(chan result, 2)
	for _, body := range []string{"第一份", "第二份"} {
		req := MVPRequest{Op: "material.revise", ID: body, Data: asJSON(t, object{"project_id": project, "material_id": id, "expected_revision": 1, "title": "决定", "markdown": body})}
		go func() {
			<-start
			reply, err := f.store.CallMVP(t.Context(), req, nil)
			results <- result{reply, err}
		}()
	}
	close(start)
	var writes, conflicts int
	for range 2 {
		got := <-results
		if got.err != nil {
			t.Fatal(got.err)
		}
		if got.reply.OK {
			writes++
		} else if got.reply.Error != nil && got.reply.Error.Code == "conflict" {
			conflicts++
		}
	}
	if writes != 1 || conflicts != 1 {
		t.Fatalf("got %d successful writes and %d conflicts", writes, conflicts)
	}
	if got := monitorScalar[int](t, f.store.db, "SELECT count(*) FROM project_materials WHERE project_id=? AND kind='library' AND id=?", project, id); got != 2 {
		t.Fatalf("expected 2 immutable revisions, got %d", got)
	}
}

func TestMVPProjectLibraryValidation(t *testing.T) {
	dir, elsewhere := t.TempDir(), t.TempDir()
	f := newMVPOrgTest(t, t.TempDir())
	project := f.id("project.create", "project", "project_id", object{"name": "校验", "directory": dir})
	for _, file := range []struct{ directory, name, text string }{{elsewhere, "别处.md", "other"}, {dir, "无效.md", "\xff"}, {dir, "大.md", strings.Repeat("X", mvpMaxSourceBytes+1)}} {
		if err := os.WriteFile(filepath.Join(file.directory, file.name), []byte(file.text), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Symlink(elsewhere, filepath.Join(dir, "别名")); err != nil {
		t.Fatal(err)
	}
	for i, fields := range []object{
		{"relative_path": "../别处.md"}, {"relative_path": filepath.Join(elsewhere, "别处.md")}, {"relative_path": "别名/别处.md"},
		{"relative_path": ".crew/保密.md"}, {"relative_path": "脚本.sh"}, {"relative_path": "无效.md"}, {"relative_path": "大.md"},
		{"relative_path": "文档.md", "markdown": "指定了两份正文"}, {"markdown": strings.Repeat("字", mvpMaxSourceBytes/3+1)},
		{"markdown": " \n\t"}, {"markdown": nil}, {"markdown": "文本", "source": 4}, {"markdown": "文本", "Title": "大小写错误"},
		{"markdown": "文本", "title": strings.Repeat("界", 257)}, {"markdown": "文本", "source": strings.Repeat("界", 1025)}, {},
	} {
		fields["project_id"] = project
		if fields["title"] == nil {
			fields["title"] = "资料"
		}
		f.requireProblem("material.create", fmt.Sprintf("invalid-%d", i), fields, "invalid_request")
	}
	body := strings.Repeat("字", mvpMaxSourceBytes/3)
	args := object{"project_id": project, "title": strings.Repeat("界", 256), "source": strings.Repeat("界", 1024), "markdown": body}
	id := f.id("material.create", "boundary", "material_id", args)
	f.requireProblem("material.read", "", object{"project_id": project, "material_id": id, "revision": 0}, "invalid_request")
	f.requireProblem("material.read", "", object{"project_id": project, "material_id": id, "revision": 2}, "not_found")
	f.requireProblem("material.list", "", object{"project_id": project, "include_archived": nil}, "invalid_request")
	f.requireProblem("material.archive", "no-state", object{"project_id": project, "material_id": id, "expected_revision": 1}, "invalid_request")
	f.call("project.archive", "archive-project", object{"project_id": project, "archived": true}, nil)
	f.requireProblem("material.create", "archived-project", args, "conflict")
	f.call("material.read", "", object{"project_id": project, "material_id": id}, nil)
}

func TestMVPProjectLibrarySourceTaskProvenance(t *testing.T) {
	fixture := newTaskEventFixture(t)
	f := &mvpOrgTest{t: t, store: fixture.store}
	project := fixture.project
	other := f.id("project.create", "foreign-project", "project_id", object{"name": "另一个项目", "directory": t.TempDir()})
	newTask := func(project, key string) string {
		t.Helper()
		return f.id("task.create", key, "task_id", object{"project_id": project, "title": "验收", "objective": "核对交付", "employee_id": fixture.employee, "acceptance": []string{"已复核"}})
	}
	firstTask, nextTask, foreign := newTask(project, "first-task"), newTask(project, "next-task"), newTask(other, "foreign-task")
	fixture.execution("internal-task", "internal-turn", "exited", 1)
	fixture.exec("INSERT INTO mvp_cases(project_id,id,title,manager_id,roster,brief) VALUES(?,?,?,?,?,?)", project, "case", "工作讨论", fixture.employee, "[]", "{}")
	fixture.exec("INSERT INTO mvp_case_turns(project_id,case_id,task_id,execution_id,user_text,action) VALUES(?,?,?,?,?,?)", project, "case", "internal-task", "internal-turn", "澄清", "discuss")
	id := f.id("material.create", "task-lesson", "material_id", object{"project_id": project, "title": "验收经验", "markdown": "初稿", "source_task_id": firstTask})
	for _, task := range []string{foreign, "internal-task"} {
		data := object{"project_id": project, "title": "验收经验", "markdown": "错误来源", "source_task_id": task}
		f.requireProblem("material.create", "foreign-create-"+task, data, "not_found")
		data["material_id"], data["expected_revision"] = id, 1
		f.requireProblem("material.revise", "foreign-revise-"+task, data, "not_found")
	}
	revise := func(expected int, changes object) {
		t.Helper()
		data := object{"project_id": project, "material_id": id, "expected_revision": expected, "title": "验收经验", "markdown": "修订稿"}
		for key, value := range changes {
			data[key] = value
		}
		f.call("material.revise", fmt.Sprintf("edit-%d", expected), data, nil)
	}
	revise(1, nil)
	f.call("material.archive", "archive", object{"project_id": project, "material_id": id, "expected_revision": 2, "archived": true}, nil)
	f.call("material.archive", "restore", object{"project_id": project, "material_id": id, "expected_revision": 3, "archived": false}, nil)
	revise(4, object{"source_task_id": nextTask})
	revise(5, object{"source_task_id": ""})
	revise(6, nil)
	for i, source := range []string{firstTask, firstTask, firstTask, firstTask, nextTask, "", ""} {
		version := i + 1
		data := f.call("material.read", "", object{"project_id": project, "material_id": id, "revision": version}, nil)
		var fields object
		if err := json.Unmarshal(asJSON(t, data), &fields); err != nil {
			t.Fatal(err)
		}
		if fields["current_revision"] != float64(7) || fields["archived"] != (version == 3) {
			t.Fatalf("revision %d lifecycle: %v", version, fields)
		}
		got, present := fields["source_task_id"]
		if present != (source != "") || (present && got != source) {
			t.Fatalf("revision %d source: %v, want %q", version, fields, source)
		}
	}
}
