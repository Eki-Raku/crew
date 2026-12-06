package domain

import (
	"context"
	"database/sql"
	"encoding/json"
	"time"
)

func mvpChannelView(row *sql.Rows) (object, error) {
	var id, provider string
	var enabled bool
	err := row.Scan(&id, &provider, &enabled)
	return object{"id": id, "provider": provider, "name": mvpChannelName(provider), "enabled": enabled, "quota": object{"status": "unknown"}}, err
}

func mvpGlobalChannels(ctx context.Context, tx *sql.Tx) ([]object, error) {
	return records(ctx, tx, "SELECT c.id,c.app_id,c.enabled FROM channels c WHERE "+mvpGlobalChannel+" ORDER BY c.id", mvpChannelView)
}

func mvpOrgEmployees(ctx context.Context, tx *sql.Tx, filter string, args ...any) ([]object, error) {
	return records(ctx, tx, `SELECT e.id,p.id,p.name,e.name,e.config,e.archived
		FROM employees e JOIN positions p ON p.id=e.position_id WHERE p.level='global'`+filter+" ORDER BY e.id", func(row *sql.Rows) (object, error) {
		var id, position, positionName, name string
		var raw []byte
		var archived bool
		if err := row.Scan(&id, &position, &positionName, &name, &raw, &archived); err != nil {
			return nil, err
		}
		var c config
		err := json.Unmarshal(raw, &c)
		return object{"id": id, "position_id": position, "position_name": positionName, "name": name, "channel_id": c.ChannelID,
			"model": c.Model, "effort": c.Effort, "instructions": c.Duty, "enabled": !archived}, err
	}, args...)
}

func mvpOrgTeams(ctx context.Context, tx *sql.Tx, filter string, args ...any) ([]object, error) {
	teams, err := records(ctx, tx, "SELECT t.id,t.name,t.description,t.archived FROM teams t "+filter+" ORDER BY t.id", func(row *sql.Rows) (object, error) {
		var id, name, description string
		var archived bool
		err := row.Scan(&id, &name, &description, &archived)
		return object{"id": id, "name": name, "description": description, "archived": archived}, err
	}, args...)
	if err != nil {
		return nil, err
	}
	for _, team := range teams {
		id := team["id"].(string)
		team["roles"], err = records(ctx, tx, `SELECT p.id,p.grp FROM team_roles r
			JOIN positions p ON p.id=r.position_id WHERE r.team_id=? ORDER BY p.id`, func(row *sql.Rows) (object, error) {
			var position, group string
			err := row.Scan(&position, &group)
			return object{"position_id": position, "group": group}, err
		}, id)
		if err != nil {
			return nil, err
		}
		team["members"], err = records(ctx, tx, `SELECT e.id,p.grp FROM team_members m
			JOIN employees e ON e.id=m.employee_id JOIN positions p ON p.id=e.position_id
			WHERE m.team_id=? ORDER BY e.id`, func(row *sql.Rows) (object, error) {
			var employee, group string
			err := row.Scan(&employee, &group)
			return object{"employee_id": employee, "group": group}, err
		}, id)
		if err != nil {
			return nil, err
		}
	}
	return teams, nil
}

func mvpOrganization(ctx context.Context, tx *sql.Tx, includeArchived bool) (object, error) {
	positions, err := records(ctx, tx, `SELECT id,name,prompt,grp,archived FROM positions
		WHERE level='global' AND (? OR NOT archived) ORDER BY rowid`, func(row *sql.Rows) (object, error) {
		var id, name, prompt, group string
		var archived bool
		err := row.Scan(&id, &name, &prompt, &group, &archived)
		return object{"id": id, "name": name, "prompt": prompt, "group": group, "archived": archived}, err
	}, includeArchived)
	if err != nil {
		return nil, err
	}
	employees, err := mvpOrgEmployees(ctx, tx, "")
	if err != nil {
		return nil, err
	}
	teams, err := mvpOrgTeams(ctx, tx, "WHERE ? OR NOT t.archived", includeArchived)
	if err != nil {
		return nil, err
	}
	channels, err := mvpGlobalChannels(ctx, tx)
	if err != nil {
		return nil, err
	}
	enabledChannels := 0
	for _, channel := range channels {
		if channel["enabled"].(bool) {
			enabledChannels++
		}
	}
	var staffed int
	if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM teams t WHERE NOT t.archived AND
		EXISTS(SELECT 1 FROM team_members m WHERE m.team_id=t.id)`).Scan(&staffed); err != nil {
		return nil, err
	}
	return object{"positions": positions, "employees": employees, "teams": teams, "channels": channels,
		"onboarding": object{"channels_enabled": enabledChannels, "employees": len(employees), "teams_with_members": staffed}}, nil
}

const (
	mvpActive        = "active"
	mvpWaitingReview = "waiting_review"
	mvpDone          = "done"
)

func mvpTaskWorkState(state string) string {
	switch state {
	case "accepted":
		return mvpDone
	case "awaiting_review":
		return mvpWaitingReview
	case "queued", "starting", "running", "waiting_input", "waiting_quota", "stop_requested", "failed", "stopped", "returned", "exited":
		return mvpActive
	}
	return ""
}

func mvpCaseWorkState(ctx context.Context, tx *sql.Tx, project string, c mvpCase) (string, error) {
	switch c.State {
	case "discussing", "manager_running":
		if c.Plan == nil {
			return mvpActive, nil
		}
	case "ready_to_dispatch", "dispatched":
	default:
		return "", nil
	}
	if c.Plan == nil || len(c.Plan.Assignments) == 0 {
		return "", nil
	}
	var active, waiting, done bool
	done = true
	for _, a := range c.Plan.Assignments {
		t, err := mvpTaskByID(ctx, tx, project, a.Task)
		if err != nil {
			return "", err
		}
		if err := mvpIncludeExecution(ctx, tx, project, &t); err != nil {
			return "", err
		}
		state := mvpTaskWorkState(t.State)
		active = active || state == mvpActive
		waiting = waiting || state == mvpWaitingReview
		done = done && state == mvpDone
	}
	switch {
	case active:
		return mvpActive, nil
	case waiting:
		return mvpWaitingReview, nil
	case done:
		return mvpDone, nil
	}
	return "", nil
}

type mvpTaskCounts struct {
	Total         int `json:"total"`
	Active        int `json:"active"`
	WaitingReview int `json:"waiting_review"`
	Done          int `json:"done"`
}

func (c *mvpTaskCounts) add(state string) {
	switch state {
	case mvpActive:
		c.Active++
	case mvpWaitingReview:
		c.WaitingReview++
	case mvpDone:
		c.Done++
	default:
		return
	}
	c.Total++
}

type mvpOverviewProjectRef struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type mvpOverviewProject struct {
	mvpOverviewProjectRef
	Tasks mvpTaskCounts `json:"tasks"`
}

type mvpTeamGroupCounts struct {
	Members int `json:"members"`
	Enabled int `json:"enabled"`
}

type mvpOverviewTeam struct {
	ID         string                  `json:"id"`
	Name       string                  `json:"name"`
	Archived   bool                    `json:"archived,omitempty"`
	Management mvpTeamGroupCounts      `json:"management"`
	Execution  mvpTeamGroupCounts      `json:"execution"`
	Unfilled   []string                `json:"roles_unfilled"`
	Tasks      mvpTaskCounts           `json:"tasks"`
	Projects   []mvpOverviewProjectRef `json:"projects"`
}

func mvpOverviewStaffing(ctx context.Context, tx *sql.Tx, team *mvpOverviewTeam) error {
	if err := tx.QueryRowContext(ctx, `SELECT count(*) FILTER(WHERE p.grp='management'),
		count(*) FILTER(WHERE p.grp='management' AND NOT e.archived),
		count(*) FILTER(WHERE p.grp='execution'),
		count(*) FILTER(WHERE p.grp='execution' AND NOT e.archived)
		FROM team_members m JOIN employees e ON e.id=m.employee_id
		JOIN positions p ON p.id=e.position_id WHERE m.team_id=?`, team.ID).
		Scan(&team.Management.Members, &team.Management.Enabled, &team.Execution.Members, &team.Execution.Enabled); err != nil {
		return err
	}
	unfilled, err := records(ctx, tx, `SELECT p.name FROM team_roles r JOIN positions p ON p.id=r.position_id
		WHERE r.team_id=? AND NOT EXISTS(SELECT 1 FROM team_members m JOIN employees e ON e.id=m.employee_id
			WHERE m.team_id=r.team_id AND e.position_id=r.position_id AND NOT e.archived)
		ORDER BY p.name,p.id`, func(row *sql.Rows) (object, error) {
		var name string
		err := row.Scan(&name)
		return object{"name": name}, err
	}, team.ID)
	if err != nil {
		return err
	}
	for _, role := range unfilled {
		team.Unfilled = append(team.Unfilled, role["name"].(string))
	}
	return nil
}

func mvpMasterOverview(ctx context.Context, tx *sql.Tx) (object, error) {
	teamRows, err := records(ctx, tx, "SELECT id,name,archived FROM teams ORDER BY id", func(row *sql.Rows) (object, error) {
		team := &mvpOverviewTeam{Unfilled: []string{}, Projects: []mvpOverviewProjectRef{}}
		err := row.Scan(&team.ID, &team.Name, &team.Archived)
		return object{"team": team}, err
	})
	if err != nil {
		return nil, err
	}
	teamList := make([]*mvpOverviewTeam, 0, len(teamRows))
	teams := make(map[string]*mvpOverviewTeam, len(teamRows))
	for _, row := range teamRows {
		team := row["team"].(*mvpOverviewTeam)
		if err := mvpOverviewStaffing(ctx, tx, team); err != nil {
			return nil, err
		}
		teams[team.ID] = team
		teamList = append(teamList, team)
	}
	projectRows, err := records(ctx, tx, `SELECT p.id,p.name FROM mvp_projects m
		JOIN projects p ON p.id=m.project_id ORDER BY p.id`, func(row *sql.Rows) (object, error) {
		var ref mvpOverviewProjectRef
		err := row.Scan(&ref.ID, &ref.Name)
		return object{"ref": ref}, err
	})
	if err != nil {
		return nil, err
	}
	projects := make([]mvpOverviewProject, 0, len(projectRows))
	var solo mvpTaskCounts
	for _, row := range projectRows {
		project := mvpOverviewProject{mvpOverviewProjectRef: row["ref"].(mvpOverviewProjectRef)}
		if err := mvpCountProjectWork(ctx, tx, &project, teams, &solo); err != nil {
			return nil, err
		}
		projects = append(projects, project)
	}
	return object{"generated_at": time.Now().UTC().Format(time.RFC3339Nano), "teams": teamList,
		"solo": object{"tasks": solo}, "projects": projects}, nil
}

func mvpCountProjectWork(ctx context.Context, tx *sql.Tx, project *mvpOverviewProject, teams map[string]*mvpOverviewTeam, solo *mvpTaskCounts) error {
	caseIDs, err := records(ctx, tx, "SELECT c.id FROM mvp_cases c WHERE c.project_id=? AND "+mvpGlobalCase+" ORDER BY c.id", func(row *sql.Rows) (object, error) {
		var id string
		err := row.Scan(&id)
		return object{"id": id}, err
	}, project.ID)
	if err != nil {
		return err
	}
	seen := map[string]bool{}
	for _, item := range caseIDs {
		c, err := mvpReadCase(ctx, tx, project.ID, item["id"].(string))
		if err != nil {
			return err
		}
		state, err := mvpCaseWorkState(ctx, tx, project.ID, c)
		if err != nil {
			return err
		}
		project.Tasks.add(state)
		if c.Team == "" {
			solo.add(state)
			continue
		}
		team := teams[c.Team]
		team.Tasks.add(state)
		if !seen[c.Team] {
			team.Projects = append(team.Projects, project.mvpOverviewProjectRef)
			seen[c.Team] = true
		}
	}
	// The older plain-task API remains usable, but child assignments are
	// already represented by their case and must never be counted again.
	tasks, err := mvpReadTasks(ctx, tx, project.ID)
	if err != nil {
		return err
	}
	for _, t := range tasks {
		if t.CaseID == "" && t.Binding.Employee != "" {
			state := mvpTaskWorkState(t.State)
			project.Tasks.add(state)
			solo.add(state)
		}
	}
	return nil
}
