//go:build (darwin || linux) && go1.24

package projectrun

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"crew.local/runtime/domain"
)

func TestMVPProjectMaterialVersionsAndOptInMemoryAcrossHandoff(t *testing.T) {
	f := newMVPFixture(t)
	const first = "冻结规范甲版"
	const second = "冻结规范乙版"
	const rule = "已发布的全局验收条款"
	local := filepath.Join(f.space, "规范.md")
	if err := os.WriteFile(local, []byte(first), 0600); err != nil {
		t.Fatal(err)
	}
	doc := mvpID(f.op("material.create", "create-spec", mvpObject{"title": "规范", "relative_path": "规范.md"}, ""), "material_id")
	other := mvpID(f.call("project.create", "other", mvpObject{"name": "规范来源项目", "directory": t.TempDir()}, ""), "project_id")
	otherDoc := mvpID(f.call("material.create", "other-spec", mvpObject{"project_id": other, "title": "规范", "markdown": rule}, ""), "material_id")
	original := f.call("material.read", "", mvpObject{"project_id": other, "material_id": otherDoc, "revision": 1}, "")
	data := mvpObject{"project_id": other, "material_id": otherDoc, "revision": 1, "digest": original["digest"]}
	f.call("memory.publish", "untrusted", data, "confirmation_required")
	raw, err := json.Marshal(data)
	if err != nil {
		t.Fatal(err)
	}
	publish := domain.MVPRequest{Op: "memory.publish", ID: "publish", Data: raw}
	promptCount := 0
	confirm := func(c domain.MemoryConfirmation) (bool, error) {
		promptCount++
		if c.Markdown != rule || c.Digest != original["digest"] || c.Title != "规范" || c.Revision != 1 {
			t.Fatal("owner shown wrong version", c)
		}
		return true, nil
	}
	no, err := f.s.ConfirmMemoryChange(f.ctx, publish, func(domain.MemoryConfirmation) (bool, error) { return false, nil })
	if err != nil || no.OK || no.Error.Code != "cancelled" {
		t.Fatal(no, err)
	}
	if list := f.call("memory.list", "", mvpObject{}, ""); len(list["memories"].([]any)) != 0 {
		t.Fatal("decline published content", list)
	}
	pub, err := f.s.ConfirmMemoryChange(f.ctx, publish, confirm)
	if err != nil || !pub.OK {
		t.Fatal(pub, err)
	}
	replayed, err := f.s.ConfirmMemoryChange(f.ctx, publish, confirm)
	if err != nil || !replayed.OK || promptCount != 1 {
		t.Fatal("receipt did not replay", replayed, err, promptCount)
	}
	list := f.call("memory.list", "", mvpObject{}, "")["memories"].([]any)
	if len(list) != 1 {
		t.Fatal(list)
	}
	mem := mvpID(list[0].(mvpObject), "memory_id")
	if _, exposed := list[0].(mvpObject)["markdown"]; exposed {
		t.Fatal("catalog exposed body")
	}
	task := func(key string) string {
		return mvpID(f.op("task.create", "make-"+key, mvpObject{"title": key, "employee_id": f.alpha, "objective": "按规范完成", "acceptance": []string{"符合引用版本"}}, ""), "task_id")
	}
	set := func(id string, rev int) {
		f.op("task.materials.set", "pin-"+id, mvpObject{"task_id": id, "references": []mvpObject{{"material_id": doc, "revision": rev}}, "expected_revision": 0}, "")
	}
	send := func(key, id, emp, previous string) mvpObject {
		in := mvpObject{"task_id": id, "employee_id": emp}
		if previous != "" {
			in["expected_execution_id"] = previous
		}
		f.op("task.dispatch", key, in, "")
		return f.completed(id)
	}
	lastPrompt := func() string {
		b, err := os.ReadFile(filepath.Join(f.base, "started.jsonl"))
		if err != nil {
			t.Fatal(err)
		}
		lines := bytes.Split(bytes.TrimSpace(b), []byte{'\n'})
		var rec struct {
			Prompt string `json:"prompt"`
		}
		if err = json.Unmarshal(lines[len(lines)-1], &rec); err != nil {
			t.Fatal(err)
		}
		return rec.Prompt
	}
	a, b := task("A"), task("B")
	set(a, 1)
	runA := send("first-A", a, f.alpha, "")
	if s := lastPrompt(); !strings.Contains(s, first) || strings.Contains(s, rule) {
		t.Fatal("unselected memory or missing A version")
	}
	f.review(a, runA, "return-A", "returned", "交由下一位复核", "")
	if err := os.WriteFile(local, []byte(second), 0600); err != nil {
		t.Fatal(err)
	}
	f.op("material.revise", "spec-v2", mvpObject{"material_id": doc, "expected_revision": 1, "title": "规范", "relative_path": "规范.md"}, "")
	set(b, 2)
	f.op("project.memory.set", "opt-in", mvpObject{"memory_id": mem, "expected_revision": 0, "revision": 1}, "")
	f.op("project.memory.set", "stale-opt-in", mvpObject{"memory_id": mem, "expected_revision": 0, "revision": 1}, "conflict")
	runB := send("first-B", b, f.alpha, "")
	if s := lastPrompt(); !strings.Contains(s, second) || !strings.Contains(s, rule) || strings.Contains(s, first) {
		t.Fatal("B did not receive selected versions")
	}
	f.hostsExited()
	if err := f.s.Close(); err != nil {
		t.Fatal(err)
	}
	f.s = f.open()
	if err := os.Remove(local); err != nil {
		t.Fatal(err)
	}
	withdrawData, _ := json.Marshal(mvpObject{"memory_id": mem, "revision": 1, "digest": original["digest"]})
	withdraw, err := f.s.ConfirmMemoryChange(f.ctx, domain.MVPRequest{Op: "memory.withdraw", ID: "withdraw", Data: withdrawData}, func(c domain.MemoryConfirmation) (bool, error) { return c.Withdraw, nil })
	if err != nil || !withdraw.OK {
		t.Fatal(withdraw, err)
	}
	f.call("memory.read", "", mvpObject{"memory_id": mem, "revision": 1}, "not_found")
	if active := f.call("memory.list", "", mvpObject{}, "")["memories"].([]any); len(active) != 0 {
		t.Fatal("withdrawn version remained in public catalog", active)
	}
	pinned := f.op("project.memory.list", "", mvpObject{}, "")["memories"].([]any)
	if len(pinned) != 1 || pinned[0].(mvpObject)["withdrawn_at"] == nil || pinned[0].(mvpObject)["markdown"] != nil {
		t.Fatal("withdrawn selection should retain only metadata", pinned)
	}
	runA2 := send("handoff-A", a, f.beta, mvpID(runA, "id"))
	if s := lastPrompt(); !strings.Contains(s, first) || strings.Contains(s, second) || strings.Contains(s, rule) {
		t.Fatal("handoff changed material scope")
	}
	if runA2["employee_id"] != f.beta {
		t.Fatal("wrong handoff employee")
	}
	for _, check := range []struct {
		id   string
		run  mvpObject
		want string
		n    int
	}{{a, runA, first, 0}, {b, runB, second, 1}, {a, runA2, first, 0}} {
		history := f.op("task.materials.read", "", mvpObject{"task_id": check.id, "execution_id": check.run["id"]}, "")
		items := history["references"].([]any)
		if len(items) != 1 || items[0].(mvpObject)["markdown"] != check.want {
			t.Fatal("wrong frozen inputs", history)
		}
		memories, _ := history["project_memory"].([]any)
		if len(memories) != check.n || check.n == 1 && memories[0].(mvpObject)["markdown"] != rule {
			t.Fatal("wrong frozen memory", history)
		}
	}
	f.call("material.read", "", mvpObject{"project_id": other, "material_id": doc, "revision": 1}, "not_found")
	uses := f.op("material.references", "", mvpObject{"material_id": doc, "revision": 1}, "")["references"].([]any)
	if len(uses) != 3 {
		t.Fatal("expected current A and two A executions", uses)
	}
	for _, item := range uses {
		if item.(mvpObject)["task_id"] != a {
			t.Fatal("incorrect reverse link", item)
		}
	}
	f.hostsExited()
}
