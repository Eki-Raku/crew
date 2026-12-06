package domain

import (
	"context"
	"slices"
	"strings"
	"testing"
	"time"
)

type employeeDirectoryFixture struct {
	t                                               *testing.T
	store                                           *Store
	firstTeam, secondTeam                           string
	firstPosition, secondPosition                   string
	firstEmployee, secondEmployee, disabledEmployee string
}

func newEmployeeDirectoryFixture(t *testing.T) *employeeDirectoryFixture {
	t.Helper()
	f := &employeeDirectoryFixture{t: t, store: openStore(t, t.TempDir(), func(context.Context, ChannelProbeRequest) (ChannelProbeResult, error) {
		t.Fatal("employee directory attempted a channel probe")
		return ChannelProbeResult{}, nil
	})}
	fixtureGlobalChannels(t, f.store)
	f.firstTeam = f.save("team.create", "directory-first", "team_id", object{"name": "审计团队"})
	f.secondTeam = f.save("team.create", "directory-second", "team_id", object{"name": "复核团队"})
	f.firstPosition = f.save("position.create", "directory-first", "position_id", object{"name": "审查", "group": "management"})
	f.secondPosition = f.save("position.create", "directory-second", "position_id", object{"name": "复查", "group": "execution"})
	f.firstEmployee = f.save("employee.save", "directory-first", "employee_id", object{
		"position_id": f.firstPosition, "name": "Alice 林", "channel_id": "codex", "model": "atlas"})
	f.secondEmployee = f.save("employee.save", "directory-second", "employee_id", object{
		"position_id": f.secondPosition, "name": "Alice 林", "channel_id": "antigravity"})
	f.disabledEmployee = f.save("employee.save", "directory-disabled", "employee_id", object{
		"position_id": f.firstPosition, "name": "Disabled 员工", "channel_id": "antigravity", "model": "nova", "enabled": false})
	f.save("channel.enable", "directory-disable-channel", "channel_id", object{"channel_id": "codex", "enabled": false})
	for _, member := range []struct{ team, employee string }{
		{f.firstTeam, f.firstEmployee}, {f.secondTeam, f.secondEmployee}, {f.firstTeam, f.disabledEmployee}, {f.secondTeam, f.firstEmployee},
	} {
		f.save("team.member.set", hash([]byte(member.team+member.employee)), "employee_id", object{"team_id": member.team, "employee_id": member.employee})
	}

	// Workspace control positions have no project. Their employees may still
	// use a registered channel, so the position join must determine membership.
	if _, err := f.store.db.Exec(`INSERT INTO positions(id,project_id,parent_id,level,name)
		VALUES('directory-control',NULL,NULL,'controller','控制岗')`); err != nil {
		t.Fatal(err)
	}
	if _, err := f.store.db.Exec(`INSERT INTO employees(id,name,position_id,channel_id,config,hiring_source)
		SELECT 'directory-controller','Alice 林','directory-control',channel_id,config,hiring_source FROM employees WHERE id=?`, f.firstEmployee); err != nil {
		t.Fatal(err)
	}
	return f
}

func (f *employeeDirectoryFixture) call(op, id string, data any) MVPReply {
	f.t.Helper()
	reply, err := f.store.CallMVP(context.Background(), MVPRequest{Op: op, ID: id, Data: asJSON(f.t, data)}, func(string) (string, error) {
		f.t.Fatal("employee directory attempted to resolve an executable")
		return "", nil
	})
	if err != nil {
		f.t.Fatalf("%s: %v", op, err)
	}
	return reply
}

func (f *employeeDirectoryFixture) save(op, id, key string, data object) string {
	f.t.Helper()
	reply := f.call(op, op+":"+id, data)
	if !reply.OK {
		f.t.Fatalf("%s: %+v", op, reply.Error)
	}
	return reply.Data.(object)[key].(string)
}

func (f *employeeDirectoryFixture) page(data object) mvpEmployeePage {
	f.t.Helper()
	reply := f.call(mvpEmployeesOp, "", data)
	if !reply.OK {
		f.t.Fatalf("directory: %+v", reply.Error)
	}
	return reply.Data.(mvpEmployeePage)
}

func (f *employeeDirectoryFixture) reject(data any, code string) {
	f.t.Helper()
	reply := f.call(mvpEmployeesOp, "", data)
	if reply.OK || reply.Error == nil || reply.Error.Code != code {
		f.t.Fatalf("directory %v: got %+v, want %s", data, reply, code)
	}
}

func TestMVPEmployeesTeamAndChannelIdentity(t *testing.T) {
	f := newEmployeeDirectoryFixture(t)
	var receiptCount int
	if err := f.store.db.QueryRow("SELECT count(*) FROM receipts").Scan(&receiptCount); err != nil {
		t.Fatal(err)
	}
	page := f.page(object{})
	if page.Total != 2 || len(page.Employees) != 2 || page.NextPageCursor != nil || page.Employees[0].ID >= page.Employees[1].ID {
		t.Fatalf("directory: %+v", page)
	}
	model := "atlas"
	quota := mvpEmployeeQuota{Status: "unknown"}
	want := map[string]mvpEmployeeRow{
		f.firstEmployee: {ID: f.firstEmployee, Name: "Alice 林", Enabled: true,
			Channel: "codex", ChannelKey: "codex", ChannelName: "Codex 订阅", Position: f.firstPosition,
			PositionName: "审查", Teams: []mvpEmployeeTeam{{f.firstTeam, "审计团队", "management"}, {f.secondTeam, "复核团队", "management"}}, Model: &model, Quota: quota},
		f.secondEmployee: {ID: f.secondEmployee, Name: "Alice 林", Enabled: true,
			Channel: "antigravity", ChannelKey: "antigravity", ChannelName: "Antigravity 订阅",
			Position: f.secondPosition, PositionName: "复查", Teams: []mvpEmployeeTeam{{f.secondTeam, "复核团队", "execution"}}, Quota: quota},
	}
	first := want[f.firstEmployee]
	slices.SortFunc(first.Teams, func(a, b mvpEmployeeTeam) int { return strings.Compare(a.Team, b.Team) })
	for _, row := range page.Employees {
		if string(asJSON(t, row)) != string(asJSON(t, want[row.ID])) {
			t.Fatalf("employee mismatch\ngot: %s\nwant: %s", asJSON(t, row), asJSON(t, want[row.ID]))
		}
	}
	var after int
	if err := f.store.db.QueryRow("SELECT count(*) FROM receipts").Scan(&after); err != nil || after != receiptCount {
		t.Fatalf("directory read changed receipts: before=%d after=%d err=%v", receiptCount, after, err)
	}
}

func TestMVPEmployeesFilters(t *testing.T) {
	f := newEmployeeDirectoryFixture(t)
	for _, tt := range []struct {
		name string
		data object
		ids  []string
	}{
		{"default enabled", object{}, []string{f.firstEmployee, f.secondEmployee}},
		{"explicit enabled", object{"enabled": true}, []string{f.firstEmployee, f.secondEmployee}},
		{"all", object{"enabled": nil}, []string{f.firstEmployee, f.secondEmployee, f.disabledEmployee}},
		{"disabled", object{"enabled": false}, []string{f.disabledEmployee}},
		{"trimmed case-insensitive substring", object{"query": " \t LiCe 林 \n "}, []string{f.firstEmployee, f.secondEmployee}},
		{"known model", object{"models": []string{"atlas"}}, []string{f.firstEmployee}},
		{"unknown model", object{"models": []any{nil}}, []string{f.secondEmployee}},
		{"model union", object{"models": []any{"atlas", nil}, "enabled": nil}, []string{f.firstEmployee, f.secondEmployee}},
		{"empty model selection", object{"models": []string{}}, []string{}},
		{"channel and enabled", object{"channel_id": "antigravity"}, []string{f.secondEmployee}},
		{"intersect team channel and position", object{"enabled": nil, "team_id": f.firstTeam,
			"channel_id": "antigravity", "position_id": f.firstPosition}, []string{f.disabledEmployee}},
		{"team and group", object{"team_id": f.firstTeam, "group": "management"}, []string{f.firstEmployee}},
		{"group and position", object{"enabled": nil, "team_id": f.firstTeam, "group": "management", "position_id": f.firstPosition, "channel_id": "antigravity"}, []string{f.disabledEmployee}},
		{"group and different position", object{"team_id": f.secondTeam, "group": "management", "position_id": f.secondPosition}, []string{}},
		{"conflicting position", object{"enabled": nil, "team_id": f.firstTeam,
			"channel_id": "antigravity", "position_id": f.secondPosition}, []string{}},
		{"unknown channel", object{"channel_id": "unmatched"}, []string{}},
		{"no name match", object{"query": "unmatched"}, []string{}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			f := *f
			f.t = t
			page := f.page(tt.data)
			ids := make([]string, 0, len(page.Employees))
			for _, row := range page.Employees {
				ids = append(ids, row.ID)
			}
			slices.Sort(ids)
			slices.Sort(tt.ids)
			if !slices.Equal(ids, tt.ids) || page.Employees == nil || page.Total != len(tt.ids) || page.NextPageCursor != nil {
				t.Fatalf("got %+v, want ids %v", page, tt.ids)
			}
		})
	}
}

func TestMVPEmployeesPaging(t *testing.T) {
	f := newEmployeeDirectoryFixture(t)
	full := f.page(object{"enabled": nil})
	if full.Total != 3 || len(full.Employees) != 3 {
		t.Fatalf("full directory: %+v", full)
	}
	for i := 1; i < len(full.Employees); i++ {
		prev, row := full.Employees[i-1], full.Employees[i]
		if prev.ID >= row.ID {
			t.Fatalf("out of order: %+v before %+v", prev, row)
		}
	}
	params := object{"enabled": nil, "limit": 1}
	for i, want := range full.Employees {
		got := f.page(params)
		if got.Revision != full.Revision || got.Total != full.Total || len(got.Employees) != 1 || got.Employees[0].ID != want.ID {
			t.Fatalf("page %d: got %+v, want %s and revision %s", i+1, got, want.ID, full.Revision)
		}
		if (got.NextPageCursor != nil) != (i+1 < len(full.Employees)) {
			t.Fatalf("unexpected continuation on page %d: %+v", i+1, got)
		}
		params["page_cursor"] = got.NextPageCursor
	}
	first := f.page(object{"query": " Alice ", "models": []any{"atlas", nil}, "limit": 1})
	if first.NextPageCursor == nil {
		t.Fatal("missing first-page cursor")
	}
	continued := f.page(object{"enabled": true, "query": "ALICE", "models": []any{nil, "atlas", "atlas"}, "limit": 2, "page_cursor": first.NextPageCursor})
	if continued.Total != 2 || continued.Revision != first.Revision || len(continued.Employees) != 1 || continued.NextPageCursor != nil {
		t.Fatalf("equivalent filters: %+v", continued)
	}
	f.reject(object{"query": "different", "models": []any{"atlas", nil}, "page_cursor": first.NextPageCursor}, "cursor_invalid")
	f.reject(object{"query": "alice", "models": []any{"atlas", nil}, "page_cursor": *first.NextPageCursor + "A"}, "cursor_invalid")

	// The renamed employee is outside the query, and employee.save writes no event.
	f.save("employee.save", "directory-rename", "employee_id", object{"employee_id": f.disabledEmployee,
		"position_id": f.firstPosition, "name": "Renamed 员工", "channel_id": "antigravity", "model": "nova", "enabled": false})
	f.reject(object{"query": "alice", "models": []any{"atlas", nil}, "page_cursor": first.NextPageCursor}, "cursor_invalid")
	refreshed := f.page(object{"query": "alice", "models": []any{"atlas", nil}})
	if refreshed.Revision == first.Revision || refreshed.Total != first.Total {
		t.Fatalf("refresh after rename: %+v", refreshed)
	}
}

func TestMVPEmployeesInvalidRequests(t *testing.T) {
	f := newEmployeeDirectoryFixture(t)
	for _, tt := range []struct {
		name string
		data any
		code string
	}{
		{"unknown team", object{"team_id": "missing"}, "not_found"},
		{"zero limit", object{"limit": 0}, "invalid_request"},
		{"excessive limit", object{"limit": 201}, "invalid_request"},
		{"fractional limit", object{"limit": 1.5}, "invalid_request"},
		{"null limit", object{"limit": nil}, "invalid_request"},
		{"empty team", object{"team_id": " "}, "invalid_request"},
		{"null channel", object{"channel_id": nil}, "invalid_request"},
		{"invalid position type", object{"position_id": 42}, "invalid_request"},
		{"invalid enabled type", object{"enabled": "true"}, "invalid_request"},
		{"removed filter", object{"dimension": "coordination"}, "invalid_request"},
		{"group requires team", object{"group": "management"}, "invalid_request"},
		{"invalid group", object{"group": "coordination"}, "invalid_request"},
		{"untrimmed group", object{"group": " management"}, "invalid_request"},
		{"null group", object{"group": nil}, "invalid_request"},
		{"null query", object{"query": nil}, "invalid_request"},
		{"null models array", object{"models": nil}, "invalid_request"},
		{"invalid model type", object{"models": []int{1}}, "invalid_request"},
		{"invalid cursor", object{"page_cursor": "invalid"}, "cursor_invalid"},
		{"null cursor", object{"page_cursor": nil}, "cursor_invalid"},
		{"null data", nil, "invalid_request"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			f := *f
			f.t = t
			f.reject(tt.data, tt.code)
		})
	}
}

func TestMVPEmployeesPageSizes(t *testing.T) {
	f := newEmployeeDirectoryFixture(t)
	if _, err := f.store.db.Exec(`WITH RECURSIVE fixture(i) AS (
		VALUES(1) UNION ALL SELECT i+1 FROM fixture WHERE i<101
	) INSERT INTO employees(id,name,position_id,channel_id,config,hiring_source)
		SELECT 'directory-extra-'||i,name,position_id,channel_id,config,hiring_source
		FROM employees,fixture WHERE id=?`, f.firstEmployee); err != nil {
		t.Fatal(err)
	}
	defaultSize := f.page(object{})
	if defaultSize.Total != 103 || len(defaultSize.Employees) != 100 || defaultSize.NextPageCursor == nil {
		t.Fatalf("default page size: rows=%d total=%d cursor=%v", len(defaultSize.Employees), defaultSize.Total, defaultSize.NextPageCursor)
	}
	maxSize := f.page(object{"limit": 200})
	if maxSize.Total != 103 || len(maxSize.Employees) != 103 || maxSize.NextPageCursor != nil {
		t.Fatalf("maximum page size: rows=%d total=%d cursor=%v", len(maxSize.Employees), maxSize.Total, maxSize.NextPageCursor)
	}
}

func TestMVPEmployeesGolden(t *testing.T) {
	f := newEmployeeDirectoryFixture(t)
	data := object{"enabled": true, "team_id": f.secondTeam, "group": "execution", "query": "Alice", "models": []any{"atlas", nil}, "limit": 200}
	request := MVPRequest{Op: mvpEmployeesOp, Data: asJSON(t, data)}
	reply := f.call(mvpEmployeesOp, "", data)
	if !reply.OK {
		t.Fatalf("directory: %+v", reply.Error)
	}
	page := reply.Data.(mvpEmployeePage)
	if _, err := time.Parse(time.RFC3339Nano, page.GeneratedAt); err != nil || !strings.HasSuffix(page.GeneratedAt, "Z") {
		t.Fatalf("generated_at: %q", page.GeneratedAt)
	}
	// Normalize the wall-clock stamp only. All rows and the revision come from CallMVP.
	page.GeneratedAt = "2026-12-05T02:01:00Z"
	reply.Data = page
	assertMVPMonitorGolden(t, "employees.request.json", request)
	assertMVPMonitorGolden(t, "employees.response.json", reply)
	bad := object{"page_cursor": "invalid"}
	assertMVPMonitorGolden(t, "employees.error.json", struct {
		Request  MVPRequest `json:"request"`
		Response MVPReply   `json:"response"`
	}{MVPRequest{Op: mvpEmployeesOp, Data: asJSON(t, bad)}, f.call(mvpEmployeesOp, "", bad)})
}
