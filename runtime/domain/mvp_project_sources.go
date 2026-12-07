package domain

import (
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"strings"
	"unicode/utf8"
)

type mvpProjectSource struct {
	ID        string `json:"source_id"`
	Kind      string `json:"kind"`
	Title     string `json:"title"`
	Version   string `json:"version"`
	Case      string `json:"case_id,omitempty"`
	Task      string `json:"task_id,omitempty"`
	Execution string `json:"execution_id,omitempty"`
	Artifact  string `json:"artifact_id,omitempty"`
	Material  string `json:"material_id,omitempty"`
	Revision  int    `json:"revision,omitempty"`
	Source    string `json:"source,omitempty"`
	Path      string `json:"path,omitempty"`
}

type mvpProjectSourcePage struct {
	Project string             `json:"project_id"`
	Sources []mvpProjectSource `json:"sources"`
	Next    *int               `json:"next_offset"`
}

// The key uses the owning entity ID and, within an assignment, the registered
// relative path. A library revision stays addressable after edits or archival.
type mvpSourceKey struct {
	Project string
	Kind    string
	Owner   string
	Path    string `json:",omitempty"`
	Rev     int    `json:",omitempty"`
}

func (k mvpSourceKey) encode() string {
	raw, _ := json.Marshal(k)
	return base64.RawURLEncoding.EncodeToString(raw)
}

func mvpSourceOperation(ctx context.Context, tx *sql.Tx, p mvpProject, op string, raw json.RawMessage) (any, error) {
	var fields map[string]json.RawMessage
	a := struct {
		Project string `json:"project_id"`
		ID      string `json:"source_id"`
		Version string `json:"version"`
		Limit   int    `json:"limit"`
		Offset  int    `json:"offset"`
	}{Limit: 50}
	if !utf8.Valid(raw) || json.Unmarshal(raw, &fields) != nil || fields == nil || json.Unmarshal(raw, &a) != nil ||
		a.Project != p.ID || strings.TrimSpace(a.Project) == "" {
		return nil, invalid("项目资料查询参数无效。")
	}
	switch op {
	case "project.sources.list":
		if err := mvpCheckFields(fields, "project_id", "limit", "offset"); err != nil {
			return nil, err
		}
		if a.Limit < 1 || a.Limit > 100 || a.Offset < 0 || string(fields["limit"]) == "null" || string(fields["offset"]) == "null" {
			return nil, invalid("项目资料分页参数无效。")
		}
		return mvpListProjectSources(ctx, tx, p.ID, a.Limit, a.Offset)
	case "project.source.read":
		if err := mvpCheckFields(fields, "project_id", "source_id", "version"); err != nil {
			return nil, err
		}
		if a.ID == "" || strings.TrimSpace(a.Version) == "" {
			return nil, invalid("请提供资料标识与版本。")
		}
		return mvpReadProjectSource(ctx, tx, p.ID, a.ID, a.Version)
	default:
		return nil, invalid("不支持的项目资料操作。")
	}
}

// ?2 requests an individual Markdown preview. List queries project only
// metadata, and neither path walks the project directory or reconciles runs.
const mvpProjectSourcesSQL = `WITH sources(kind,owner,case_id,task_id,execution_id,artifact_id,material_id,
	title,version,revision,source,path,markdown) AS (
	SELECT 'case_brief',c.id,c.id,'','','','',json_extract(c.brief,'$.name'),'1',0,'','',
		CASE WHEN ?2 THEN json_extract(c.brief,'$.markdown') END
	FROM mvp_cases c WHERE c.project_id=?1 AND ` + mvpGlobalCase + `
	UNION ALL
	SELECT 'assignment_source',ca.task_id,c.id,ca.task_id,'','','',json_extract(s.value,'$.path'),
		json_extract(s.value,'$.version'),ca.plan_version,'',json_extract(s.value,'$.path'),
		CASE WHEN ?2 THEN json_extract(s.value,'$.text') END
	FROM mvp_cases c JOIN json_each(c.plan,'$.assignments') a
	JOIN mvp_case_assignments ca ON ca.project_id=c.project_id AND ca.case_id=c.id
		AND ca.task_id=json_extract(a.value,'$.task_id') AND ca.plan_version=json_extract(c.plan,'$.version')
		AND ca.context_digest=json_extract(a.value,'$.context_digest')
	JOIN json_each(a.value,'$.sources') s
	WHERE c.project_id=?1 AND ` + mvpGlobalCase + `
	UNION ALL
	SELECT 'work_artifact',e.id,coalesce(ca.case_id,''),t.id,e.id,a.artifact_id,'',t.title,a.version,0,'','',NULL
	FROM mvp_tasks t JOIN executions e ON e.project_id=t.project_id AND e.task_id=t.id
	JOIN artifacts a ON a.project_id=e.project_id AND a.execution_id=e.id AND a.artifact_id='reply'
	LEFT JOIN mvp_case_assignments ca ON ca.project_id=t.project_id AND ca.task_id=t.id
	WHERE t.project_id=?1 AND t.bound_employee_id IS NOT NULL AND e.step_id='work' AND e.state='exited'
		AND (coalesce(json_extract(e.body,'$.session_id'),'')<>'' OR EXISTS (
			SELECT 1 FROM session_owners o WHERE o.project_id=e.project_id AND o.execution_id=e.id
				AND o.employee_id=e.employee_id AND o.native_id<>''))
		AND ` + mvpPublicTask + `
	UNION ALL
	SELECT 'project_material',material_id,'','','','',material_id,title,digest,revision,source,'',NULL
	FROM mvp_library_materials WHERE project_id=?1 AND archived=0
) SELECT * FROM sources `

func mvpScanProjectSource(row scanner, project string) (mvpProjectSource, sql.NullString, error) {
	var s mvpProjectSource
	var owner string
	var body sql.NullString
	err := row.Scan(&s.Kind, &owner, &s.Case, &s.Task, &s.Execution, &s.Artifact, &s.Material,
		&s.Title, &s.Version, &s.Revision, &s.Source, &s.Path, &body)
	if err == nil {
		k := mvpSourceKey{Project: project, Kind: s.Kind, Owner: owner, Path: s.Path}
		if s.Kind == "project_material" {
			k.Rev = s.Revision
		}
		s.ID = k.encode()
	}
	return s, body, err
}

func mvpListProjectSources(ctx context.Context, tx *sql.Tx, project string, limit, offset int) (mvpProjectSourcePage, error) {
	out := mvpProjectSourcePage{Project: project, Sources: []mvpProjectSource{}}
	rows, err := tx.QueryContext(ctx, mvpProjectSourcesSQL+"ORDER BY kind,owner,path LIMIT ?3 OFFSET ?4", project, false, limit+1, offset)
	if err != nil {
		return out, err
	}
	defer rows.Close()
	for rows.Next() {
		if len(out.Sources) == limit {
			next := offset + limit
			out.Next = &next
			break
		}
		s, _, err := mvpScanProjectSource(rows, project)
		if err != nil {
			return out, err
		}
		out.Sources = append(out.Sources, s)
	}
	return out, rows.Err()
}

func mvpReadProjectSource(ctx context.Context, tx *sql.Tx, project, id, version string) (object, error) {
	var k mvpSourceKey
	buf, err := base64.RawURLEncoding.DecodeString(id)
	if err != nil || json.Unmarshal(buf, &k) != nil || k.encode() != id || k.Project != project || k.Owner == "" {
		return nil, noRows(sql.ErrNoRows, "project source")
	}
	if k.Kind == "project_material" {
		if k.Rev < 1 || k.Path != "" {
			return nil, noRows(sql.ErrNoRows, "project source")
		}
		v, err := mvpMaterialVersion(ctx, tx, project, k.Owner, k.Rev)
		if err != nil {
			return nil, err
		}
		if v.Digest != version {
			return nil, conflict("项目资料版本不匹配。")
		}
		s := mvpProjectSource{ID: id, Kind: k.Kind, Title: v.Title, Version: v.Digest, Material: k.Owner,
			Revision: v.Revision, Source: v.Source}
		return object{"source": s, "markdown": v.Markdown}, nil
	}
	row := tx.QueryRowContext(ctx, mvpProjectSourcesSQL+"WHERE kind=?3 AND owner=?4 AND path=?5", project, true, k.Kind, k.Owner, k.Path)
	s, body, err := mvpScanProjectSource(row, project)
	if err != nil {
		return nil, noRows(err, "project source")
	}
	if s.ID != id {
		return nil, noRows(sql.ErrNoRows, "project source")
	}
	if s.Version != version {
		return nil, conflict("项目资料版本不匹配。")
	}
	if s.Kind == "work_artifact" {
		return object{"source": s, "artifact_read": object{"project_id": project, "task_id": s.Task,
			"execution_id": s.Execution, "artifact_id": s.Artifact}}, nil
	}
	if !body.Valid || s.Kind == "assignment_source" && hash([]byte(body.String)) != s.Version {
		return nil, reject("unavailable", "项目资料原文缺失或与登记版本不符。")
	}
	return object{"source": s, "markdown": body.String}, nil
}
