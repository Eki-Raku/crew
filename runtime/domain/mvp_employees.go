package domain

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"strings"
	"time"
)

const mvpEmployeesOp = "workspace.employees.read"

type mvpEmployeeFilters struct {
	Enabled      *bool
	Query        string
	Team         string
	Channel      string
	Position     string
	Group        string
	Models       map[string]struct{}
	UnknownModel bool
}

type mvpEmployeeCursor struct {
	Op           string `json:"op"`
	Filters      string `json:"filters"`
	Revision     string `json:"revision"`
	LastEmployee string `json:"last_employee_id"`
}

type mvpEmployeeQuota struct {
	Status string `json:"status"`
}

type mvpEmployeeRow struct {
	ID             string            `json:"id"`
	Name           string            `json:"name"`
	Enabled        bool              `json:"enabled"`
	Channel        string            `json:"channel_id"`
	ChannelKey     string            `json:"channel_key"`
	ChannelName    string            `json:"channel_name"`
	Position       string            `json:"position_id"`
	PositionName   string            `json:"position_name"`
	Teams          []mvpEmployeeTeam `json:"teams"`
	Model          *string           `json:"model"`
	Quota          mvpEmployeeQuota  `json:"quota"`
	ActivityState  *string           `json:"activity_state"`
	LastActivityAt *string           `json:"last_activity_at"`
}

type mvpEmployeeTeam struct {
	Team  string `json:"team_id"`
	Name  string `json:"team_name"`
	Group string `json:"group"`
}

type mvpEmployeePage struct {
	GeneratedAt    string           `json:"generated_at"`
	Revision       string           `json:"revision"`
	Total          int              `json:"total"`
	Employees      []mvpEmployeeRow `json:"employees"`
	NextPageCursor *string          `json:"next_page_cursor"`
}

func mvpEmployeeParams(raw json.RawMessage, fields map[string]json.RawMessage) (mvpEmployeeFilters, int, error) {
	if err := mvpCheckFields(fields, "enabled", "query", "team_id", "channel_id", "position_id", "group", "models", "limit", "page_cursor"); err != nil {
		return mvpEmployeeFilters{}, 0, err
	}
	group, err := requestedGroup(fields["group"], employeeGroupError)
	if err != nil {
		return mvpEmployeeFilters{}, 0, err
	}
	enabled := true
	in := struct {
		Enabled  *bool     `json:"enabled"`
		Query    string    `json:"query"`
		Team     string    `json:"team_id"`
		Channel  string    `json:"channel_id"`
		Position string    `json:"position_id"`
		Models   []*string `json:"models"`
		Limit    int       `json:"limit"`
	}{Enabled: &enabled, Limit: 100}
	bad := invalid("员工目录筛选参数格式无效。")
	if err := json.Unmarshal(raw, &in); err != nil {
		return mvpEmployeeFilters{}, 0, bad
	}
	for _, name := range []string{"query", "models", "limit"} {
		if string(fields[name]) == "null" {
			return mvpEmployeeFilters{}, 0, bad
		}
	}
	for name, id := range map[string]string{"team_id": in.Team, "channel_id": in.Channel, "position_id": in.Position} {
		if _, present := fields[name]; present && strings.TrimSpace(id) == "" {
			return mvpEmployeeFilters{}, 0, bad
		}
	}
	if in.Limit < 1 || in.Limit > 200 {
		return mvpEmployeeFilters{}, 0, invalid("每页条数须为 1 至 200 的整数。")
	}
	if group != "" && in.Team == "" {
		return mvpEmployeeFilters{}, 0, invalid("按分组筛选时必须选择团队。")
	}
	q := mvpEmployeeFilters{Enabled: in.Enabled, Query: strings.ToLower(strings.TrimSpace(in.Query)),
		Team: in.Team, Channel: in.Channel, Position: in.Position, Group: group}
	if in.Models != nil {
		q.Models = make(map[string]struct{}, len(in.Models))
		for _, model := range in.Models {
			if model == nil {
				q.UnknownModel = true
			} else {
				q.Models[*model] = struct{}{}
			}
		}
	}
	return q, in.Limit, nil
}

func (q mvpEmployeeFilters) matches(row mvpEmployeeRow) bool {
	if q.Enabled != nil && *q.Enabled != row.Enabled ||
		q.Channel != "" && q.Channel != row.Channel ||
		q.Position != "" && q.Position != row.Position ||
		q.Query != "" && !strings.Contains(strings.ToLower(row.Name), q.Query) {
		return false
	}
	if q.Team != "" {
		match := false
		for _, team := range row.Teams {
			if team.Team == q.Team && (q.Group == "" || team.Group == q.Group) {
				match = true
				break
			}
		}
		if !match {
			return false
		}
	}
	if q.Models == nil {
		return true
	}
	if row.Model == nil {
		return q.UnknownModel
	}
	_, match := q.Models[*row.Model]
	return match
}

func (s *Store) mvpReadEmployees(ctx context.Context, tx *sql.Tx, raw json.RawMessage, fields map[string]json.RawMessage) (mvpEmployeePage, error) {
	var page mvpEmployeePage
	q, limit, err := mvpEmployeeParams(raw, fields)
	if err != nil {
		return page, err
	}
	if q.Team != "" {
		if _, err := mvpTeamArchived(ctx, tx, q.Team); err != nil {
			return page, err
		}
	}
	filterData, err := json.Marshal(q)
	if err != nil {
		return page, err
	}
	filterDigest := hash(filterData)
	cursor := mvpEmployeeCursor{Op: mvpEmployeesOp, Filters: filterDigest}
	if token, present := fields["page_cursor"]; present {
		if err := s.mvpDecodeCursor(token, &cursor); err != nil {
			return page, err
		}
		if cursor.Op != mvpEmployeesOp || cursor.Filters != filterDigest {
			return page, reject("cursor_invalid", "分页游标无效或与当前查询不符。")
		}
	}

	rows, err := tx.QueryContext(ctx, `SELECT e.id,e.name,NOT e.archived,c.id,c.app_id,
		pos.id,pos.name,NULLIF(json_extract(e.config,'$.model'),''),
		(SELECT json_group_array(json_object('team_id',t.id,'team_name',t.name,'group',pos.grp) ORDER BY t.id)
		FROM team_members m JOIN teams t ON t.id=m.team_id WHERE m.employee_id=e.id)
		FROM employees e JOIN positions pos ON pos.id=e.position_id JOIN channels c ON c.id=e.channel_id
		WHERE pos.level='global' ORDER BY e.id`)
	if err != nil {
		return page, err
	}
	defer rows.Close()
	sum := sha256.New()
	revision := json.NewEncoder(sum)
	page.Employees = make([]mvpEmployeeRow, 0, limit)
	more := false
	for rows.Next() {
		row := mvpEmployeeRow{Quota: mvpEmployeeQuota{Status: "unknown"}}
		var provider string
		var teams []byte
		if err := rows.Scan(&row.ID, &row.Name, &row.Enabled, &row.Channel, &provider,
			&row.Position, &row.PositionName, &row.Model, &teams); err != nil {
			return mvpEmployeePage{}, err
		}
		if err := json.Unmarshal(teams, &row.Teams); err != nil {
			return mvpEmployeePage{}, err
		}
		row.ChannelKey, row.ChannelName = row.Channel, mvpChannelName(provider)
		// Use the full ordered directory so even changes outside the filter invalidate a continuation.
		if err := revision.Encode(row); err != nil {
			return mvpEmployeePage{}, err
		}
		if !q.matches(row) {
			continue
		}
		page.Total++
		if row.ID <= cursor.LastEmployee {
			continue
		}
		if len(page.Employees) == limit {
			more = true
			continue
		}
		page.Employees = append(page.Employees, row)
	}
	if err := rows.Err(); err != nil {
		return mvpEmployeePage{}, err
	}
	page.Revision = hex.EncodeToString(sum.Sum(nil))
	if cursor.Revision != "" && cursor.Revision != page.Revision {
		return mvpEmployeePage{}, reject("cursor_invalid", "员工目录已变化，请从首页重新读取。")
	}
	page.GeneratedAt = time.Now().UTC().Format(time.RFC3339Nano)
	if more {
		last := page.Employees[len(page.Employees)-1]
		cursor.Revision, cursor.LastEmployee = page.Revision, last.ID
		page.NextPageCursor, err = s.mvpEncodeCursor(cursor)
		if err != nil {
			return mvpEmployeePage{}, err
		}
	}
	return page, nil
}
