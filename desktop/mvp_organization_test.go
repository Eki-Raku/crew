package main

import (
	"encoding/json"
	"reflect"
	"testing"

	"crew.local/runtime/domain"
)

func TestDesktopMVPOrganizationRouting(t *testing.T) {
	t.Setenv("CREW_DESKTOP_DATA_DIR", t.TempDir())
	d := &Desktop{ctx: t.Context()}
	defer d.shutdown(t.Context())
	type fields = map[string]any
	call := func(op, id string, data fields) fields {
		t.Helper()
		args, err := json.Marshal(data)
		if err != nil {
			t.Fatal(err)
		}
		request, err := json.Marshal(domain.MVPRequest{Op: op, ID: id, Data: args})
		if err != nil {
			t.Fatal(err)
		}
		raw, err := d.CallMVP(string(request))
		if err != nil {
			t.Fatalf("%s: %v", op, err)
		}
		var reply domain.MVPReply
		if err := json.Unmarshal([]byte(raw), &reply); err != nil || !reply.OK {
			t.Fatalf("%s: %s, %v", op, raw, err)
		}
		return reply.Data.(fields)
	}
	project := call("project.create", "create-project", fields{"name": "桥接项目", "directory": t.TempDir()})["project_id"]
	position := call("position.create", "create-position", fields{"project_id": project, "name": "开发"})["position_id"]
	for _, item := range []struct {
		op         string
		data, want fields
	}{
		{"project.update", fields{"project_id": project, "name": "桥接新名称"}, fields{"project_id": project}},
		{"position.update", fields{"project_id": project, "position_id": position, "name": "工程"}, fields{"position_id": position}},
		{"position.archive", fields{"project_id": project, "position_id": position, "archived": true}, fields{"position_id": position, "archived": true}},
		{"project.archive", fields{"project_id": project, "archived": true}, fields{"project_id": project, "archived": true}},
	} {
		if got := call(item.op, item.op, item.data); !reflect.DeepEqual(got, item.want) {
			t.Fatalf("%s: got %v, want %v", item.op, got, item.want)
		}
	}
	if got := call("workspace.read", "", fields{})["projects"].([]any); len(got) != 0 {
		t.Fatal(got)
	}
	if got := call("workspace.read", "", fields{"include_archived": true})["projects"].([]any); len(got) != 1 ||
		got[0].(fields)["name"] != "桥接新名称" || got[0].(fields)["archived"] != true {
		t.Fatal(got)
	}
}
