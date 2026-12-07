package domain

import (
	"bytes"
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

func TestMVPProjectSourcesListAndRead(t *testing.T) {
	f := newTaskEventFixture(t)
	other := f.call("project.create", "sources-other", object{"name": "乙项目", "directory": t.TempDir()}).Data.(object)["project_id"].(string)
	const briefID, filename = "case-with-shared-id", "说明.md"
	// A case ID is project-scoped. Both records may also have the same file name.
	for _, project := range []string{f.project, other} {
		brief := MVPBrief{Name: filename, Markdown: "# 已登记任务书 " + project}
		f.exec("INSERT INTO mvp_cases(project_id,id,title,manager_id,roster,brief) VALUES(?,?,?,?,?,?)",
			project, briefID, "同名任务书", f.employee, "[]", asJSON(t, brief))
	}

	f.execution("分工甲", "旧交付", "exited", 1)
	f.execution("分工甲", "新交付", "exited", 2)
	f.execution("分工甲", "失败但有归档", "failed", 3)
	f.execution("分工乙", "仅领取", "exited", 1)
	f.execution("经理沟通", "经理回复", "exited", 1)
	f.exec("INSERT INTO mvp_case_turns(project_id,case_id,task_id,execution_id,user_text,action) VALUES(?,?,?,?,?,?)",
		f.project, briefID, "经理沟通", "经理回复", "澄清", "discuss")
	for _, run := range []string{"旧交付", "新交付", "失败但有归档", "经理回复"} {
		f.exec("INSERT INTO artifacts VALUES(?,?,?,?,?)", f.project, run, "reply", "crew:reply:"+run, "version-"+run)
	}
	f.exec("INSERT INTO artifacts VALUES(?,?,?,?,?)", f.project, "仅领取", "native-reply", "crew:ack", "领取回执")
	f.exec("INSERT INTO mvp_reviews VALUES(?,?,?,?,?)", f.project, "分工甲", "旧交付", "returned", "退回")
	plan := mvpCasePlan{Version: 3}
	for _, task := range []string{"分工甲", "分工乙"} {
		// This path need not exist on disk once the manager has frozen the plan.
		body := "# 冻结材料\n" + task
		a := mvpCaseAssignment{Task: task, ContextDigest: "登记摘要" + task, Sources: []mvpSource{{filename, hash([]byte(body)), body}}}
		plan.Assignments = append(plan.Assignments, a)
		f.exec("INSERT INTO mvp_case_assignments VALUES(?,?,?,?,?)", f.project, briefID, task, plan.Version, a.ContextDigest)
	}
	f.exec("UPDATE mvp_cases SET plan=? WHERE project_id=? AND id=?", asJSON(t, plan), f.project, briefID)

	material := f.call("material.create", "source-material", object{"project_id": f.project, "title": filename, "markdown": "独立登记第一版", "source": "会议纪要"}).Data.(object)["material_id"].(string)
	for _, project := range []string{f.project, other} {
		page := f.call("project.sources.list", "", object{"project_id": project}).Data.(mvpProjectSourcePage)
		wantCount := 6
		if project == other {
			wantCount = 1
		}
		if page.Project != project || len(page.Sources) != wantCount || page.Next != nil {
			t.Fatalf("project %s sources %s", project, asJSON(t, page))
		}
		ids := make(map[string]bool, len(page.Sources))
		raw := asJSON(t, page)
		for _, secret := range []string{"已登记任务书", "冻结材料", "独立登记第一版", "领取回执", "经理回复", "失败但有归档"} {
			if bytes.Contains(raw, []byte(secret)) {
				t.Fatalf("list included body or non-delivery %q", secret)
			}
		}
		for _, s := range page.Sources {
			if ids[s.ID] || s.ID == "" {
				t.Fatalf("duplicate source key: %+v", s)
			}
			ids[s.ID] = true
			params := object{"project_id": project, "source_id": s.ID, "version": s.Version}
			detail := f.call("project.source.read", "", params).Data.(object)
			if detail["source"] != s {
				t.Fatalf("read changed metadata: %v, want %v", detail, s)
			}
			switch s.Kind {
			case "case_brief":
				if s.Title != filename || s.Case != briefID || detail["markdown"] != "# 已登记任务书 "+project {
					t.Fatalf("wrong case brief: %v", detail)
				}
			case "assignment_source":
				if s.Path != filename || s.Revision != plan.Version || s.Case != briefID || detail["markdown"] != "# 冻结材料\n"+s.Task {
					t.Fatalf("wrong frozen source: %v", detail)
				}
			case "work_artifact":
				if s.Case != briefID || s.Task != "分工甲" || s.Version != "version-"+s.Execution || s.Artifact != "reply" ||
					(s.Execution != "旧交付" && s.Execution != "新交付") || detail["markdown"] != nil {
					t.Fatalf("wrong historical delivery: %v", detail)
				}
				ref := object{"project_id": project, "task_id": s.Task, "execution_id": s.Execution, "artifact_id": "reply"}
				if !reflect.DeepEqual(detail["artifact_read"], ref) {
					t.Fatalf("wrong artifact.read locator: %v", detail)
				}
				bound, found, err := f.store.MVPArtifact(f.ctx, project, s.Task, s.Execution, s.Artifact)
				if err != nil || !found || bound.Version != s.Version {
					t.Fatalf("unreadable native binding: %+v %t %v", bound, found, err)
				}
			case "project_material":
				if s.Material != material || s.Revision != 1 || s.Source != "会议纪要" || detail["markdown"] != "独立登记第一版" {
					t.Fatalf("wrong library source: %v", detail)
				}
			default:
				t.Fatalf("unexpected kind %q", s.Kind)
			}
			alien := other
			if project == other {
				alien = f.project
			}
			params["project_id"] = alien
			sourceProblem(t, f, "project.source.read", params, "not_found")
			params["project_id"], params["version"] = project, "wrong"
			sourceProblem(t, f, "project.source.read", params, "conflict")
		}
	}

	all := f.call("project.sources.list", "", object{"project_id": f.project}).Data.(mvpProjectSourcePage)
	var seen []mvpProjectSource
	for offset := 0; ; {
		part := f.call("project.sources.list", "", object{"project_id": f.project, "limit": 2, "offset": offset}).Data.(mvpProjectSourcePage)
		seen = append(seen, part.Sources...)
		if part.Next == nil {
			break
		}
		if *part.Next != offset+2 {
			t.Fatalf("unexpected next offset %+v", part.Next)
		}
		offset = *part.Next
	}
	if !reflect.DeepEqual(seen, all.Sources) {
		t.Fatal("pages skipped or repeated records")
	}
}

func TestMVPProjectSourceListPagesWithoutOpeningMaterialFiles(t *testing.T) {
	f := newTaskEventFixture(t)
	p := object{"project_id": f.project}
	f.call("material.create", "unmounted-source", object{"project_id": f.project, "title": "资料", "markdown": "带正文的资料"})
	var root string
	if err := f.store.db.QueryRow("SELECT material_root FROM projects WHERE id=?", f.project).Scan(&root); err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(root, "crew-v1", "local")
	if err := os.Rename(dir, dir+"-offline"); err != nil {
		t.Fatal(err)
	}
	// With no local object directory, the head can still be indexed from SQLite.
	f.exec(`WITH RECURSIVE counts(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM counts WHERE n<50)
		INSERT INTO mvp_cases(project_id,id,title,manager_id,roster,brief)
		SELECT ?,printf('case-%02d',n),'同名',?,'[]','{"name":"同名.md","markdown":"已登记"}' FROM counts`, f.project, f.employee)
	first := f.call("project.sources.list", "", p).Data.(mvpProjectSourcePage)
	if len(first.Sources) != 50 || first.Next == nil || *first.Next != 50 {
		t.Fatalf("default page size returned %d entries, next %+v", len(first.Sources), first.Next)
	}
	p["offset"] = *first.Next
	second := f.call("project.sources.list", "", p).Data.(mvpProjectSourcePage)
	if len(second.Sources) != 1 || second.Next != nil || second.Sources[0].Kind != "project_material" {
		t.Fatalf("missing offline material head: %+v", second)
	}
}

func TestMVPProjectSourcePinnedMaterialAndReadOnlyListing(t *testing.T) {
	f := newTaskEventFixture(t)
	params := object{"project_id": f.project}
	empty := f.call("project.sources.list", "", params).Data.(mvpProjectSourcePage)
	if empty.Sources == nil || len(empty.Sources) != 0 || empty.Next != nil {
		t.Fatalf("empty project: %+v", empty)
	}
	material := f.call("material.create", "pin-material", object{"project_id": f.project, "title": "规范", "markdown": "历史原文"}).Data.(object)["material_id"]
	page := f.call("project.sources.list", "", params).Data.(mvpProjectSourcePage)
	s := page.Sources[0]
	f.call("material.revise", "change-source", object{"project_id": f.project, "material_id": material, "expected_revision": 1, "title": "修改规范", "markdown": "修订原文"})
	s2 := f.call("project.sources.list", "", params).Data.(mvpProjectSourcePage).Sources[0]
	if s2.ID == s.ID || s2.Revision != 2 || s2.Version != hash([]byte("修订原文")) {
		t.Fatalf("list did not follow current library version: %+v", s2)
	}
	f.call("material.archive", "archive-source", object{"project_id": f.project, "material_id": material, "expected_revision": 2, "archived": true})
	archived := f.call("project.sources.list", "", params).Data.(mvpProjectSourcePage)
	if len(archived.Sources) != 0 {
		t.Fatalf("archived head remained on list: %+v", archived)
	}
	for _, pin := range []mvpProjectSource{s, s2} {
		data := f.call("project.source.read", "", object{"project_id": f.project, "source_id": pin.ID, "version": pin.Version}).Data.(object)
		if hash([]byte(data["markdown"].(string))) != pin.Version || data["source"] != pin {
			t.Fatalf("historical source changed: %v", data)
		}
	}

	var before, after int
	count := "SELECT (SELECT count(*) FROM receipts)+(SELECT count(*) FROM events)+(SELECT count(*) FROM executions)"
	if err := f.store.db.QueryRow(count).Scan(&before); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []object{{"limit": 0}, {"limit": 101}, {"limit": nil}, {"limit": 1.5}, {"offset": -1}, {"offset": nil}, {"scope": "all"}, {"source_id": s.ID}} {
		bad["project_id"] = f.project
		sourceProblem(t, f, "project.sources.list", bad, "invalid_request")
	}
	for _, bad := range []object{{"version": s.Version}, {"source_id": s.ID}, {"source_id": s.ID, "version": nil}, {"source_id": s.ID, "version": s.Version, "file": "x"}} {
		bad["project_id"] = f.project
		sourceProblem(t, f, "project.source.read", bad, "invalid_request")
	}
	f.call("project.sources.list", "", params)
	f.call("project.source.read", "", object{"project_id": f.project, "source_id": s.ID, "version": s.Version})
	if err := f.store.db.QueryRow(count).Scan(&after); err != nil || before != after {
		t.Fatalf("read generated writes: %d -> %d: %v", before, after, err)
	}
}

func sourceProblem(t *testing.T, f *taskEventFixture, op string, fields object, want string) {
	t.Helper()
	reply, err := f.store.CallMVP(f.ctx, MVPRequest{Op: op, Data: asJSON(t, fields)}, nil)
	if err != nil || reply.OK || reply.Error == nil || reply.Error.Code != want {
		t.Fatalf("%s expected %s: %+v, %v", op, want, reply, err)
	}
}
