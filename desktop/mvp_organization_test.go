package main

import (
	"encoding/json"
	"reflect"
	"testing"

	"crew.local/runtime/domain"
)

func TestDesktopMVPOrganizationRouting(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	t.Setenv("PATH", t.TempDir())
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
	workspace := call("workspace.read", "", fields{})
	if len(workspace["channels"].([]any)) != 0 || workspace["onboarding"].(fields)["channels_enabled"] != float64(0) {
		t.Fatalf("fresh workspace: %v", workspace)
	}
	if got := call("channel.add", "add-codex", fields{"app_id": "codex"}); !reflect.DeepEqual(got, fields{"channel_id": "codex"}) {
		t.Fatal(got)
	}
	workspace = call("workspace.read", "", fields{})
	if got := workspace["channel_catalog"].([]any); len(got) != 2 || !reflect.DeepEqual(got[0], fields{
		"app_id": "codex", "name": "Codex 订阅", "connected": true, "enabled": true, "cli_found": false,
	}) || workspace["onboarding"].(fields)["channels_enabled"] != float64(1) {
		t.Fatalf("workspace after channel.add: %v", workspace)
	}
	position := call("position.create", "create-position", fields{"group": "execution", "name": "开发"})["position_id"]
	employee := call("employee.save", "create-disabled-employee", fields{"position_id": position,
		"name": "小林", "channel_id": "codex", "enabled": false})["employee_id"]
	team := call("team.create", "create-team", fields{"name": "桥接团队"})["team_id"]
	call("team.member.set", "staff-team", fields{"team_id": team, "employee_id": employee})
	if got := call("position.update", "update-position-group", fields{"position_id": position,
		"group": "management", "prompt": "代码审查"}); !reflect.DeepEqual(got, fields{"position_id": position}) {
		t.Fatal(got)
	}
	for _, item := range []struct {
		op         string
		data, want fields
	}{
		{"project.update", fields{"project_id": project, "name": "桥接新名称"}, fields{"project_id": project}},
		{"position.update", fields{"position_id": position, "name": "工程"}, fields{"position_id": position}},
		{"position.archive", fields{"position_id": position, "archived": true}, fields{"position_id": position, "archived": true}},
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
	workspace = call("workspace.read", "", fields{"include_archived": true})
	for _, row := range workspace["positions"].([]any) {
		p := row.(fields)
		if p["id"] == position && (p["name"] != "工程" || p["group"] != "management" ||
			p["prompt"] != "代码审查" || p["archived"] != true) {
			t.Fatal(p)
		}
	}
	if got := call("workspace.employees.read", "", fields{"team_id": team, "group": "management", "position_id": position, "enabled": false})["employees"].([]any); len(got) != 1 ||
		got[0].(fields)["position_id"] != position {
		t.Fatal(got)
	}
	if got := call("master.overview.read", "", fields{}); len(got["teams"].([]any)) != 2 || len(got["projects"].([]any)) != 1 {
		t.Fatal(got)
	}
}
