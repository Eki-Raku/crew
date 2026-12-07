package domain

import (
	"context"
	"database/sql"
	"encoding/json"
	"testing"
)

// The approval callback stands in for a user taking time to inspect a version.
// The selection must be validated again after that wait, without holding a lock.
func TestMVPGlobalMemoryOwnerConfirmationAndProjectVersion(t *testing.T) {
	f := newMVPOrgTest(t, t.TempDir())
	project := f.id("project.create", "proj", "project_id", object{"name": "来源", "directory": t.TempDir()})
	consumer := f.id("project.create", "cons", "project_id", object{"name": "使用方", "directory": t.TempDir()})
	id := f.id("material.create", "doc", "material_id", object{"project_id": project, "title": "经验", "markdown": "第一版"})
	makeRequest := func(rev int, body, key string) MVPRequest {
		return MVPRequest{Op: "memory.publish", ID: key, Data: asJSON(t, object{"project_id": project, "material_id": id, "revision": rev, "digest": hash([]byte(body))})}
	}
	candidate := makeRequest(1, "第一版", "publish")
	res, err := f.store.ConfirmMemoryChange(t.Context(), candidate, func(c MemoryConfirmation) (bool, error) {
		f.call("project.archive", "pause", object{"project_id": project, "archived": true}, nil)
		return true, nil
	})
	if err != nil || res.OK || res.Error.Code != "conflict" {
		t.Fatal("archive during approval was ignored", res, err)
	}
	f.call("project.archive", "resume", object{"project_id": project, "archived": false}, nil)
	confirm := func(c MemoryConfirmation) (bool, error) { return true, nil }
	res, err = f.store.ConfirmMemoryChange(t.Context(), candidate, confirm)
	if err != nil || !res.OK {
		t.Fatal(res, err)
	}
	mem := res.Data.(memoryRecord).ID
	f.call("project.memory.set", "pin", object{"project_id": consumer, "memory_id": mem, "revision": 1, "expected_revision": 0}, nil)
	f.call("material.revise", "v2", object{"project_id": project, "material_id": id, "expected_revision": 1, "title": "经验", "markdown": "第二版"}, nil)
	reused := makeRequest(2, "第二版", "publish")
	res, err = f.store.ConfirmMemoryChange(t.Context(), reused, func(MemoryConfirmation) (bool, error) { t.Fatal("receipt conflict reached user"); return false, nil })
	if err != nil || res.OK || res.Error.Code != "conflict" {
		t.Fatal("reused request ID was accepted", res, err)
	}
	res, err = f.store.ConfirmMemoryChange(t.Context(), makeRequest(2, "第二版", "publish-v2"), confirm)
	if err != nil || !res.OK || res.Data.(memoryRecord).ID != mem {
		t.Fatal("second version changed identity", res, err)
	}
	selected := func() []memoryRecord {
		return f.call("project.memory.list", "", object{"project_id": consumer}, nil).(object)["memories"].([]memoryRecord)
	}
	if have := selected(); len(have) != 1 || have[0].Revision != 1 || have[0].Markdown != "第一版" {
		t.Fatal("publishing upgraded project implicitly", have)
	}
	f.call("project.memory.set", "upgrade", object{"project_id": consumer, "memory_id": mem, "revision": 2, "expected_revision": 1}, nil)
	if have := selected(); len(have) != 1 || have[0].Revision != 2 {
		t.Fatal(have)
	}
	f.call("project.memory.set", "unpin", object{"project_id": consumer, "memory_id": mem, "revision": 0, "expected_revision": 2}, nil)
	if have := selected(); len(have) != 0 {
		t.Fatal(have)
	}
}

func TestMVPV19UpgradesExistingProjectWithoutInventingMaterials(t *testing.T) {
	root := t.TempDir()
	f := newMVPOrgTest(t, root)
	project := f.id("project.create", "proj", "project_id", object{"name": "既有项目", "directory": t.TempDir()})
	if err := f.store.transaction(context.Background(), func(tx *sql.Tx) error {
		_, err := tx.Exec(`DROP TABLE mvp_execution_material_refs; DROP TABLE mvp_task_material_refs;
			DROP TABLE mvp_task_material_sets; DROP TABLE mvp_project_memory;
			DROP TABLE mvp_published_memory; DROP TABLE mvp_library_materials; PRAGMA user_version=18`)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if err := f.store.Close(); err != nil {
		t.Fatal(err)
	}
	f = newMVPOrgTest(t, root)
	monitorIntegrity(t, f.store.db, schemaVersion)
	for _, op := range []struct{ name, field string }{{"material.list", "materials"}, {"project.sources.list", "sources"}, {"project.memory.list", "memories"}} {
		r, err := f.store.CallMVP(t.Context(), MVPRequest{Op: op.name, Data: asJSON(t, object{"project_id": project})}, nil)
		if err != nil || !r.OK {
			t.Fatal(op.name, r, err)
		}
		var got map[string]json.RawMessage
		if err := json.Unmarshal(asJSON(t, r.Data), &got); err != nil || string(got[op.field]) != "[]" {
			t.Fatal("expected empty list", op.name, got, err)
		}
	}
	var count int
	for _, table := range []string{"mvp_library_materials", "mvp_project_memory", "mvp_published_memory", "mvp_task_material_refs", "mvp_execution_material_refs", "mvp_task_material_sets"} {
		if err := f.store.db.QueryRow("SELECT count(*) FROM " + table).Scan(&count); err != nil || count != 0 {
			t.Fatalf("unexpected rows in %s: %d (%v)", table, count, err)
		}
	}
}
