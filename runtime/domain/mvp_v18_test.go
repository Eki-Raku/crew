package domain

import "testing"

func TestMVPV18UpgradeRetainsIdentityAndAllowsSameNames(t *testing.T) {
	root := t.TempDir()
	f := newMVPOrgTest(t, root)
	fixtureGlobalChannels(t, f.store)
	positionData := object{"name": "值班", "group": "execution"}
	firstRole := f.id("position.create", "role-first", "position_id", positionData)
	firstEmployee := f.id("employee.save", "employee-first", "employee_id", object{"name": "小林", "position_id": firstRole, "channel_id": "codex", "model": "model-a"})
	team := f.id("team.create", "team", "team_id", object{"name": "值班组", "roles": []object{{"position_id": firstRole}}})
	f.call("team.member.set", "member", object{"team_id": team, "employee_id": firstEmployee}, nil)
	if _, err := f.store.db.Exec(`CREATE UNIQUE INDEX mvp_position_active_name ON positions(name) WHERE level='global' AND NOT archived;
		PRAGMA user_version=17`); err != nil {
		t.Fatal(err)
	}
	if err := f.store.db.Close(); err != nil {
		t.Fatal(err)
	}

	f = newMVPOrgTest(t, root)
	monitorIntegrity(t, f.store.db, schemaVersion)
	secondRole := f.id("position.create", "role-second", "position_id", positionData)
	secondEmployee := f.id("employee.save", "employee-second", "employee_id", object{"name": "小林", "position_id": firstRole, "channel_id": "codex", "model": "model-b"})
	if secondRole == firstRole || secondEmployee == firstEmployee {
		t.Fatal("same-name records need distinct primary keys")
	}
	if err := f.store.db.Close(); err != nil {
		t.Fatal(err)
	}
	f = newMVPOrgTest(t, root)
	if got := f.id("position.create", "role-first", "position_id", positionData); got != firstRole {
		t.Fatalf("upgraded receipt returned %q, want %q", got, firstRole)
	}
	var roleID, employeeID string
	if err := f.store.db.QueryRow(`SELECT r.position_id,e.id FROM team_roles r JOIN team_members m ON m.team_id=r.team_id
		JOIN employees e ON e.id=m.employee_id AND e.position_id=r.position_id WHERE r.team_id=?`, team).Scan(&roleID, &employeeID); err != nil {
		t.Fatal(err)
	}
	if roleID != firstRole || employeeID != firstEmployee {
		t.Fatalf("existing team bindings changed to %s/%s", roleID, employeeID)
	}
}
