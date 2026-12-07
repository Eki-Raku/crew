package domain

import (
	"context"
	"database/sql"
	"encoding/json"
	"strings"
	"unicode/utf8"
)

const mvpLibraryKind = "library"

// Immutable versions live in project_materials. This index serves the project
// list without opening Markdown files and always points at a saved version.
const mvpMaterialLibrarySchema = `CREATE TABLE IF NOT EXISTS mvp_library_materials (
	project_id TEXT NOT NULL, material_id TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision>0),
	kind TEXT NOT NULL DEFAULT 'library' CHECK(kind='library'),
	title TEXT NOT NULL, source TEXT NOT NULL, digest TEXT NOT NULL, archived INTEGER NOT NULL CHECK(archived IN (0,1)),
	PRIMARY KEY(project_id,material_id),
	FOREIGN KEY(project_id,kind,material_id,revision) REFERENCES project_materials(project_id,kind,id,revision)
);`

type mvpLibraryVersion struct {
	MaterialID   string `json:"material_id"`
	Revision     int    `json:"revision"`
	Title        string `json:"title"`
	Markdown     string `json:"markdown"`
	Digest       string `json:"digest"`
	Source       string `json:"source"`
	SourceTaskID string `json:"source_task_id,omitempty"`
	Archived     bool   `json:"archived"`
}

type mvpLibraryArgs struct {
	ProjectID        string `json:"project_id"`
	MaterialID       string `json:"material_id"`
	Revision         int    `json:"revision"`
	ExpectedRevision int    `json:"expected_revision"`
	Title            string `json:"title"`
	Markdown         string `json:"markdown"`
	RelativePath     string `json:"relative_path"`
	Source           string `json:"source"`
	SourceTaskID     string `json:"source_task_id"`
	Archived         bool   `json:"archived"`
	IncludeArchived  bool   `json:"include_archived"`
}

func mvpMaterialVersion(ctx context.Context, tx *sql.Tx, project, id string, revision int) (mvpLibraryVersion, error) {
	var v mvpLibraryVersion
	raw, err := readMaterial(ctx, tx, project, mvpLibraryKind, id, revision)
	if err != nil {
		return v, err
	}
	if json.Unmarshal(raw, &v) != nil || v.MaterialID != id || v.Revision != revision || v.Digest != hash([]byte(v.Markdown)) {
		return v, reject("reconcile_required", "资料版本与登记记录不符。")
	}
	return v, nil
}

func mvpMaterialHead(ctx context.Context, tx *sql.Tx, project, id string) (int, bool, error) {
	var revision int
	var archived bool
	err := tx.QueryRowContext(ctx, `SELECT revision,archived FROM mvp_library_materials WHERE project_id=? AND material_id=?`, project, id).Scan(&revision, &archived)
	return revision, archived, noRows(err, "project material")
}

func mvpLibraryOperation(ctx context.Context, tx *sql.Tx, p mvpProject, op, id string, raw json.RawMessage) (any, error) {
	allowed := []string{"project_id"}
	switch op {
	case "material.list":
		allowed = append(allowed, "include_archived")
	case "material.read":
		allowed = append(allowed, "material_id", "revision")
	case "material.archive":
		allowed = append(allowed, "material_id", "expected_revision", "archived")
	case "material.revise":
		allowed = append(allowed, "material_id", "expected_revision")
		fallthrough
	case "material.create":
		allowed = append(allowed, "title", "markdown", "relative_path", "source", "source_task_id")
	default:
		return nil, invalid("未知的项目资料操作。")
	}
	var fields map[string]json.RawMessage
	var a mvpLibraryArgs
	if !utf8.Valid(raw) || json.Unmarshal(raw, &fields) != nil || json.Unmarshal(raw, &a) != nil || a.ProjectID == "" || a.ProjectID != p.ID {
		return nil, invalid("项目资料请求参数无效。")
	}
	if err := mvpCheckFields(fields, allowed...); err != nil {
		return nil, err
	}
	for _, value := range fields {
		if string(value) == "null" {
			return nil, invalid("项目资料参数不能为 null。")
		}
	}
	if op == "material.list" {
		return mvpLibraryList(ctx, tx, p.ID, a.IncludeArchived)
	}
	var current int
	var archived bool
	var err error
	if op != "material.create" {
		id = a.MaterialID
		if strings.TrimSpace(id) == "" {
			return nil, invalid("请选择项目资料。")
		}
		current, archived, err = mvpMaterialHead(ctx, tx, p.ID, id)
		if err != nil {
			return nil, err
		}
	}
	if op == "material.read" {
		if fields["revision"] == nil {
			a.Revision = current
		}
		if a.Revision < 1 {
			return nil, invalid("资料版本必须是正整数。")
		}
		v, err := mvpMaterialVersion(ctx, tx, p.ID, id, a.Revision)
		return struct {
			mvpLibraryVersion
			CurrentRevision int  `json:"current_revision"`
			CurrentArchived bool `json:"current_archived"`
		}{v, current, archived}, err
	}
	if p.Archived {
		return nil, reject("conflict", "项目已归档，请先恢复项目再更改资料。")
	}
	if op == "material.create" {
		current, err = head(ctx, tx, p.ID, mvpLibraryKind, id)
		if err != nil {
			return nil, err
		}
	} else if a.ExpectedRevision < 1 {
		return nil, invalid("请提供要更改的资料版本。")
	}
	if err := checkRevision(current, a.ExpectedRevision, current+1); err != nil {
		return nil, err
	}
	var v mvpLibraryVersion
	if op == "material.archive" {
		if fields["archived"] == nil {
			return nil, invalid("请选择归档或恢复资料。")
		}
		if a.Archived == archived {
			return object{"material_id": id, "revision": current, "archived": archived}, nil
		}
		v, err = mvpMaterialVersion(ctx, tx, p.ID, id, current)
		if err != nil {
			return nil, err
		}
		v.Archived = a.Archived
	} else {
		if archived {
			return nil, reject("conflict", "资料已归档，请先恢复后再修订。")
		}
		if a.SourceTaskID != "" {
			if err := mvpRequireMaterialTask(ctx, tx, p.ID, a.SourceTaskID); err != nil {
				return nil, err
			}
		} else if op == "material.revise" && fields["source_task_id"] == nil {
			previous, err := mvpMaterialVersion(ctx, tx, p.ID, id, current)
			if err != nil {
				return nil, err
			}
			a.SourceTaskID = previous.SourceTaskID
		}
		v, err = mvpLibraryContent(p.Directory, a, fields)
		if err != nil {
			return nil, err
		}
		v.SourceTaskID = a.SourceTaskID
	}
	v.MaterialID, v.Revision = id, current+1
	if err := saveMaterial(ctx, tx, p.ID, "local", mvpLibraryKind, id, v.Revision, v); err != nil {
		return nil, err
	}
	if err := advance(ctx, tx, p.ID, mvpLibraryKind, id, v.Revision); err != nil {
		return nil, err
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO mvp_library_materials(project_id,material_id,revision,title,source,digest,archived) VALUES(?,?,?,?,?,?,?)
		ON CONFLICT(project_id,material_id) DO UPDATE SET revision=excluded.revision,title=excluded.title,source=excluded.source,digest=excluded.digest,archived=excluded.archived`,
		p.ID, id, v.Revision, v.Title, v.Source, v.Digest, v.Archived)
	return object{"material_id": id, "revision": v.Revision, "archived": v.Archived}, err
}

func mvpLibraryContent(directory string, a mvpLibraryArgs, fields map[string]json.RawMessage) (mvpLibraryVersion, error) {
	var v mvpLibraryVersion
	v.Title = strings.TrimSpace(a.Title)
	if v.Title == "" || utf8.RuneCountInString(v.Title) > 256 {
		return v, invalid("资料标题需包含 1 至 256 个字符。")
	}
	if (fields["markdown"] == nil) == (fields["relative_path"] == nil) {
		return v, invalid("请输入 Markdown 正文，或选择项目中的一个 Markdown 文件。")
	}
	v.Markdown, v.Source = a.Markdown, strings.TrimSpace(a.Source)
	if fields["relative_path"] != nil {
		if err := checkMVPDirectory(directory); err != nil {
			return v, err
		}
		sources, err := mvpAssignmentSources(directory, []string{a.RelativePath})
		if err != nil {
			return v, invalid("请选择项目工作目录内可读的 UTF-8 Markdown 文件，大小不超过 24 KiB。")
		}
		v.Markdown = sources[0].Text
		if v.Source == "" {
			v.Source = a.RelativePath
		}
	}
	if strings.TrimSpace(v.Markdown) == "" || len(v.Markdown) > mvpMaxSourceBytes {
		return v, invalid("资料正文不能为空，UTF-8 编码大小不得超过 24 KiB。")
	}
	if utf8.RuneCountInString(v.Source) > 1024 {
		return v, invalid("资料出处最多 1024 个字符。")
	}
	v.Digest = hash([]byte(v.Markdown))
	return v, nil
}

func mvpLibraryList(ctx context.Context, tx *sql.Tx, project string, includeArchived bool) (object, error) {
	rows, err := tx.QueryContext(ctx, `SELECT material_id,revision,title,source,digest,archived FROM mvp_library_materials
		WHERE project_id=? AND (? OR NOT archived) ORDER BY title,material_id`, project, includeArchived)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	materials := []object{}
	for rows.Next() {
		var v mvpLibraryVersion
		if err := rows.Scan(&v.MaterialID, &v.Revision, &v.Title, &v.Source, &v.Digest, &v.Archived); err != nil {
			return nil, err
		}
		materials = append(materials, object{"material_id": v.MaterialID, "revision": v.Revision, "title": v.Title, "source": v.Source, "digest": v.Digest, "archived": v.Archived})
	}
	return object{"materials": materials}, rows.Err()
}
