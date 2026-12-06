package domain

import (
	"os/exec"
	"reflect"
	"testing"
)

func TestMVPChannelAdd(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	f := newMVPOrgTest(t, t.TempDir())
	lookup := func(cli string) (string, error) {
		switch cli {
		case "codex":
			return "/fixture/bin/codex", nil
		case "agy":
			return "", exec.ErrNotFound
		default:
			t.Fatalf("unexpected CLI lookup: %s", cli)
			return "", exec.ErrNotFound
		}
	}
	workspaceRequest := MVPRequest{Op: "workspace.read", Data: asJSON(t, object{})}
	workspace := func(count int, codex, agy any) MVPReply {
		t.Helper()
		reply, err := f.store.callMVP(t.Context(), workspaceRequest, f.resolve, lookup)
		if err != nil || !reply.OK {
			t.Fatalf("workspace.read: %+v, %v", reply, err)
		}
		view := reply.Data.(object)
		want := []object{
			{"app_id": "codex", "name": "Codex 订阅", "connected": codex != nil, "enabled": codex, "cli_found": true},
			{"app_id": "antigravity", "name": "Antigravity 订阅", "connected": agy != nil, "enabled": agy, "cli_found": false},
		}
		if !reflect.DeepEqual(view["channel_catalog"], want) || view["onboarding"].(object)["channels_enabled"] != count {
			t.Fatalf("workspace channels: %v, catalog: %v, onboarding: %v", view["channels"], view["channel_catalog"], view["onboarding"])
		}
		return reply
	}
	if got := workspace(0, nil, nil).Data.(object)["channels"].([]object); len(got) != 0 {
		t.Fatalf("fresh workspace has channels: %v", got)
	}
	for _, invalid := range []object{{}, {"app_id": nil}, {"app_id": 1}, {"app_id": ""}, {"app_id": "claude"},
		{"app_id": "anything"}, {"app_id": "Codex"}, {"app_id": " codex"}, {"app_id": "codex", "credential_ref": "example"}} {
		f.requireProblem("channel.add", "add-codex", invalid, "invalid_request")
	}
	f.reject("channel.add", object{"app_id": "claude"}, "invalid_request", "请选择 Codex 或 Antigravity 订阅渠道。")
	f.requireProblem("channel.add", "", object{"app_id": "codex"}, "invalid_request")
	if got := monitorScalar[int](t, f.store.db, "SELECT count(*) FROM channels"); got != 0 {
		t.Fatalf("invalid or read-only requests wrote %d channels", got)
	}
	codex := object{"app_id": "codex"}
	addRequest := MVPRequest{Op: "channel.add", ID: "add-codex", Data: asJSON(t, codex)}
	added, err := f.store.CallMVP(t.Context(), addRequest, f.resolve)
	if err != nil || !added.OK || !reflect.DeepEqual(added.Data, object{"channel_id": "codex"}) {
		t.Fatalf("channel.add: %+v, %v", added, err)
	}
	firstWorkspace := workspace(1, true, nil)
	if got := firstWorkspace.Data.(object)["channels"].([]object); len(got) != 1 || got[0]["id"] != "codex" || got[0]["enabled"] != true {
		t.Fatalf("workspace channels after add: %v", got)
	}
	assertMVPMonitorGolden(t, "channel-add.request.json", addRequest)
	assertMVPMonitorGolden(t, "channel-add.response.json", added)
	assertMVPMonitorGolden(t, "workspace-channels.response.json", firstWorkspace)

	if got := f.id("channel.add", "repeat-codex", "channel_id", codex); got != "codex" {
		t.Fatal(got)
	}
	f.call("channel.enable", "disable-codex", object{"channel_id": "codex", "enabled": false}, nil)
	if replay := f.call("channel.add", addRequest.ID, codex, nil); !reflect.DeepEqual(replay, added.Data) {
		t.Fatalf("replay changed receipt: %v", replay)
	}
	workspace(0, false, nil)
	agy := object{"app_id": "antigravity"}
	f.requireProblem("channel.add", addRequest.ID, agy, "conflict")
	workspace(0, false, nil)
	if got := f.id("channel.add", "reenable-codex", "channel_id", codex); got != "codex" {
		t.Fatal(got)
	}
	workspace(1, true, nil)
	if got := f.id("channel.add", "add-agy", "channel_id", agy); got != "antigravity" {
		t.Fatal(got)
	}
	workspace(2, true, true)
	rows := monitorRows(t, f.store.db, `SELECT id,app_id,kind,credential_ref,enabled,auth_method,models,verified_at FROM channels ORDER BY id`)
	wantRows := [][]any{
		{"antigravity", "antigravity", "subscription", "os-profile:antigravity-default", int64(1), nil, "null", ""},
		{"codex", "codex", "subscription", "os-profile:codex-default", int64(1), nil, "null", ""},
	}
	if !reflect.DeepEqual(rows, wantRows) {
		t.Fatalf("saved channel rows: %v", rows)
	}
	for _, app := range []string{"codex", "antigravity"} {
		f.id("employee.save", "hire-"+app, "employee_id", object{
			"name": "小林", "position_id": "mvp-position-agile-backend", "channel_id": app,
		})
	}
	if got := workspace(2, true, true).Data.(object)["onboarding"].(object)["employees"]; got != 2 {
		t.Fatalf("workspace employee count: %v", got)
	}
}

func TestMVPChannelAddPreservesExistingRecords(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	f := newMVPOrgTest(t, t.TempDir())
	if _, err := f.store.db.Exec(`INSERT INTO channels(id,app_id,kind,credential_ref,enabled,models,verified_at) VALUES
		('codex','codex','subscription','os-profile:codex-default',0,'["fixture"]','2026-12-06T00:00:00Z'),
		('antigravity','codex','subscription','os-profile:codex-default',0,'null','')`); err != nil {
		t.Fatal(err)
	}
	f.id("channel.add", "enable-existing", "channel_id", object{"app_id": "codex"})
	f.requireProblem("channel.add", "occupied-id", object{"app_id": "antigravity"}, "conflict")
	rows := monitorRows(t, f.store.db, `SELECT id,app_id,enabled,models,verified_at FROM channels ORDER BY id`)
	want := [][]any{
		{"antigravity", "codex", int64(0), "null", ""},
		{"codex", "codex", int64(1), `["fixture"]`, "2026-12-06T00:00:00Z"},
	}
	if !reflect.DeepEqual(rows, want) {
		t.Fatalf("existing channel rows: %v", rows)
	}
}
