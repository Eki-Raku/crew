package domain

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"os/exec"
	"strings"
	"time"
)

const mvpGlobalMemorySchema = `
CREATE TABLE IF NOT EXISTS mvp_published_memory (
 memory_id TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision>0),
 project_id TEXT NOT NULL REFERENCES mvp_projects(project_id), material_id TEXT NOT NULL,
 title TEXT NOT NULL, markdown TEXT NOT NULL, digest TEXT NOT NULL,
 published_at TEXT NOT NULL, withdrawn_at TEXT,
 PRIMARY KEY(memory_id,revision), UNIQUE(project_id,material_id,revision)
);
CREATE TABLE IF NOT EXISTS mvp_project_memory (
 project_id TEXT NOT NULL REFERENCES mvp_projects(project_id),
 memory_id TEXT NOT NULL, revision INTEGER NOT NULL,
 PRIMARY KEY(project_id,memory_id),
 FOREIGN KEY(memory_id,revision) REFERENCES mvp_published_memory(memory_id,revision)
);`

type mvpPublishedMemory struct {
	ID       string `json:"memory_id"`
	Revision int    `json:"revision"`
	Title    string `json:"title"`
	Digest   string `json:"digest"`
	Markdown string `json:"markdown,omitempty"`
}

type memoryRecord struct {
	mvpPublishedMemory
	PublishedAt string  `json:"published_at"`
	WithdrawnAt *string `json:"withdrawn_at,omitempty"`
}

func decodeMemoryArgs(raw json.RawMessage, dst any) error {
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	var fields map[string]json.RawMessage
	if !json.Valid(raw) || json.Unmarshal(raw, &fields) != nil || fields == nil || dec.Decode(dst) != nil {
		return invalid("全局记忆请求的字段或类型无效。")
	}
	for _, v := range fields {
		if string(v) == "null" {
			return invalid("全局记忆请求包含空字段。")
		}
	}
	return nil
}

func scanMemory(row scanner) (memoryRecord, error) {
	var m memoryRecord
	err := row.Scan(&m.ID, &m.Revision, &m.Title, &m.Digest, &m.Markdown, &m.PublishedAt, &m.WithdrawnAt)
	return m, err
}

const memoryColumns = "m.memory_id,m.revision,m.title,m.digest,m.markdown,m.published_at,m.withdrawn_at"

func readPublishedMemory(ctx context.Context, tx *sql.Tx, id string, revision int) (memoryRecord, error) {
	m, err := scanMemory(tx.QueryRowContext(ctx, "SELECT "+memoryColumns+" FROM mvp_published_memory m WHERE m.memory_id=? AND m.revision=?", id, revision))
	return m, noRows(err, "published memory")
}

func mvpReadGlobalMemory(ctx context.Context, tx *sql.Tx, op string, raw json.RawMessage) (any, error) {
	if op == "memory.read" {
		var a struct {
			ID       string `json:"memory_id"`
			Revision int    `json:"revision"`
		}
		if err := decodeMemoryArgs(raw, &a); err != nil {
			return nil, err
		}
		if a.ID == "" || a.Revision < 1 {
			return nil, invalid("请选择已发布的记忆版本。")
		}
		record, err := readPublishedMemory(ctx, tx, a.ID, a.Revision)
		if err == nil && record.WithdrawnAt != nil {
			return nil, reject("not_found", "记忆版本已撤回。")
		}
		return record, err
	}
	var a struct {
		Limit  *int `json:"limit"`
		Offset int  `json:"offset"`
	}
	if err := decodeMemoryArgs(raw, &a); err != nil {
		return nil, err
	}
	limit := 50
	if a.Limit != nil {
		limit = *a.Limit
	}
	if limit < 1 || limit > 100 || a.Offset < 0 {
		return nil, invalid("分页范围无效。")
	}
	rows, err := tx.QueryContext(ctx, `SELECT m.memory_id,m.revision,m.title,m.digest,'',m.published_at,m.withdrawn_at
	 FROM mvp_published_memory m WHERE m.withdrawn_at IS NULL ORDER BY m.memory_id,m.revision DESC LIMIT ? OFFSET ?`, limit+1, a.Offset)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []memoryRecord{}
	for rows.Next() {
		m, err := scanMemory(rows)
		if err != nil {
			return nil, err
		}
		items = append(items, m)
	}
	var next *int
	if len(items) > limit {
		n := a.Offset + limit
		next = &n
		items = items[:limit]
	}
	return object{"memories": items, "next_offset": next}, rows.Err()
}

// The owner sees only a single, explicit publication candidate. Operational
// provenance (including the source project) is not copied into other projects.
type memoryChange struct {
	Memory                             mvpPublishedMemory
	ProjectID, MaterialID, ProjectName string
}

type MemoryConfirmation struct {
	Withdraw                             bool
	ProjectName, Title, Digest, Markdown string
	Revision                             int
}

func prepareMemoryChange(ctx context.Context, tx *sql.Tx, req MVPRequest) (memoryChange, error) {
	var c memoryChange
	if req.Op == "memory.withdraw" {
		var a struct {
			ID       string `json:"memory_id"`
			Revision int    `json:"revision"`
			Digest   string `json:"digest"`
		}
		if err := decodeMemoryArgs(req.Data, &a); err != nil {
			return c, err
		}
		m, err := readPublishedMemory(ctx, tx, a.ID, a.Revision)
		if err != nil {
			return c, err
		}
		if a.Digest != m.Digest {
			return c, conflict("Published memory differs from the reviewed version.")
		}
		c.Memory = m.mvpPublishedMemory
		return c, nil
	}
	var a struct {
		Project  string `json:"project_id"`
		Material string `json:"material_id"`
		Revision int    `json:"revision"`
		Digest   string `json:"digest"`
	}
	if err := decodeMemoryArgs(req.Data, &a); err != nil {
		return c, err
	}
	if a.Project == "" || a.Material == "" || a.Revision < 1 || a.Digest == "" {
		return c, invalid("发布需要来源项目、资料、修订号和已审阅的内容摘要。")
	}
	p, err := mvpProjectByID(ctx, tx, a.Project)
	if err != nil {
		return c, err
	}
	if p.Archived {
		return c, conflict("Source project is archived.")
	}
	_, archived, err := mvpMaterialHead(ctx, tx, p.ID, a.Material)
	if err != nil {
		return c, err
	}
	if archived {
		return c, conflict("Source material is archived.")
	}
	v, err := mvpMaterialVersion(ctx, tx, p.ID, a.Material, a.Revision)
	if err != nil {
		return c, err
	}
	if a.Digest != v.Digest {
		return c, conflict("Material differs from the reviewed version.")
	}
	c.ProjectID, c.ProjectName, c.MaterialID = p.ID, p.Name, a.Material
	c.Memory = mvpPublishedMemory{ID: orgMVPID("memory", p.ID+"\x00"+a.Material), Revision: v.Revision, Title: v.Title, Digest: v.Digest, Markdown: v.Markdown}
	return c, nil
}

func applyMemoryChange(ctx context.Context, tx *sql.Tx, req MVPRequest, approved memoryChange) (any, error) {
	c, err := prepareMemoryChange(ctx, tx, req)
	if err != nil {
		return nil, err
	}
	if c != approved {
		return nil, conflict("Publication changed during review.")
	}
	m := c.Memory
	now := time.Now().UTC().Format(time.RFC3339Nano)
	if req.Op == "memory.withdraw" {
		_, err = tx.ExecContext(ctx, `UPDATE mvp_published_memory SET withdrawn_at=coalesce(withdrawn_at,?) WHERE memory_id=? AND revision=?`, now, m.ID, m.Revision)
	} else {
		_, err = tx.ExecContext(ctx, `INSERT INTO mvp_published_memory(memory_id,revision,project_id,material_id,title,markdown,digest,published_at)
		VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(memory_id,revision) DO NOTHING`, m.ID, m.Revision, c.ProjectID, c.MaterialID, m.Title, m.Markdown, m.Digest, now)
	}
	if err != nil {
		return nil, err
	}
	record, err := readPublishedMemory(ctx, tx, m.ID, m.Revision)
	if err != nil {
		return nil, err
	}
	if req.Op == "memory.publish" && record.WithdrawnAt != nil {
		return nil, conflict("Publish a new revision after withdrawal.")
	}
	record.Markdown = ""
	return record, nil
}

// ConfirmMemoryChange is called only by the local owner host. Confirmation runs
// outside the database transaction; the write rechecks the version afterwards.
func (s *Store) ConfirmMemoryChange(ctx context.Context, req MVPRequest, confirm func(MemoryConfirmation) (bool, error)) (MVPReply, error) {
	if (req.Op != "memory.publish" && req.Op != "memory.withdraw") || strings.TrimSpace(req.ID) == "" || len(req.ID) > 128 || confirm == nil {
		return MVPFailure("invalid_request", "请求缺少用户确认或有效编号。"), nil
	}
	if !json.Valid(req.Data) {
		return MVPFailure("invalid_request", "请求数据无效。"), nil
	}
	digest, err := mvpRequestDigest(req)
	if err != nil {
		return MVPFailure("invalid_request", "请求数据无效。"), nil
	}
	var c memoryChange
	var saved json.RawMessage
	err = s.transaction(ctx, func(tx *sql.Tx) error {
		var err error
		saved, err = lookupReceipt(ctx, tx, "mvp:"+req.ID, digest[:])
		if err != nil || saved != nil {
			return err
		}
		c, err = prepareMemoryChange(ctx, tx, req)
		return err
	})
	if err != nil {
		return mvpReply(err)
	}
	if saved != nil {
		var r MVPReply
		err = json.Unmarshal(saved, &r)
		return r, err
	}
	ok, err := confirm(MemoryConfirmation{Withdraw: req.Op == "memory.withdraw", ProjectName: c.ProjectName, Title: c.Memory.Title, Digest: c.Memory.Digest, Markdown: c.Memory.Markdown, Revision: c.Memory.Revision})
	if err != nil {
		return MVPReply{}, err
	}
	if !ok {
		return MVPFailure("cancelled", "用户已取消，本次未更改全局记忆。"), nil
	}
	return s.callApprovedMVP(ctx, req, nil, exec.LookPath, &c)
}

func projectMemory(ctx context.Context, tx *sql.Tx, project string) ([]memoryRecord, error) {
	rows, err := tx.QueryContext(ctx, `SELECT m.memory_id,m.revision,m.title,m.digest,
		CASE WHEN m.withdrawn_at IS NULL THEN m.markdown ELSE '' END,m.published_at,m.withdrawn_at
		FROM mvp_project_memory p JOIN mvp_published_memory m
		ON m.memory_id=p.memory_id AND m.revision=p.revision WHERE p.project_id=? ORDER BY p.memory_id`, project)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []memoryRecord{}
	for rows.Next() {
		m, err := scanMemory(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

func mvpProjectMemory(ctx context.Context, tx *sql.Tx, p mvpProject, op string, raw json.RawMessage) (any, error) {
	if op == "project.memory.list" {
		var a struct {
			Project string `json:"project_id"`
		}
		if err := decodeMemoryArgs(raw, &a); err != nil {
			return nil, err
		}
		items, err := projectMemory(ctx, tx, p.ID)
		return object{"project_id": p.ID, "memories": items}, err
	}
	var a struct {
		Project  string `json:"project_id"`
		ID       string `json:"memory_id"`
		Expected *int   `json:"expected_revision"`
		Revision *int   `json:"revision"`
	}
	if err := decodeMemoryArgs(raw, &a); err != nil {
		return nil, err
	}
	if a.ID == "" || a.Expected == nil || a.Revision == nil || *a.Expected < 0 || *a.Revision < 0 {
		return nil, invalid("请指定记忆主键、新旧引用版本。")
	}
	var old int
	err := tx.QueryRowContext(ctx, "SELECT revision FROM mvp_project_memory WHERE project_id=? AND memory_id=?", p.ID, a.ID).Scan(&old)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	if old != *a.Expected {
		return nil, conflict("The project selection has changed.")
	}
	if *a.Revision == 0 {
		if _, err := tx.ExecContext(ctx, "DELETE FROM mvp_project_memory WHERE project_id=? AND memory_id=?", p.ID, a.ID); err != nil {
			return nil, err
		}
	} else {
		m, err := readPublishedMemory(ctx, tx, a.ID, *a.Revision)
		if err != nil {
			return nil, err
		}
		if m.WithdrawnAt != nil {
			return nil, conflict("The chosen version has been withdrawn.")
		}
		var n, size int
		err = tx.QueryRowContext(ctx, `SELECT count(*),coalesce(sum(length(CAST(m.markdown AS BLOB))),0) FROM mvp_project_memory p
		  JOIN mvp_published_memory m ON m.memory_id=p.memory_id AND m.revision=p.revision
		  WHERE p.project_id=? AND p.memory_id<>?`, p.ID, a.ID).Scan(&n, &size)
		if err != nil {
			return nil, err
		}
		if n >= 8 || size+len(m.Markdown) > 64<<10 {
			return nil, invalid("项目选用的全局记忆最多 8 份，正文合计最多 64 KiB。")
		}
		if _, err = tx.ExecContext(ctx, `INSERT INTO mvp_project_memory VALUES(?,?,?) ON CONFLICT(project_id,memory_id) DO UPDATE SET revision=excluded.revision`, p.ID, a.ID, *a.Revision); err != nil {
			return nil, err
		}
	}
	return object{"project_id": p.ID, "memory_id": a.ID, "revision": *a.Revision}, nil
}

func mvpFreezeProjectMemory(ctx context.Context, tx *sql.Tx, project string, d *DispatchIntent) error {
	refs, err := projectMemory(ctx, tx, project)
	if err != nil {
		return err
	}
	for _, m := range refs {
		if m.WithdrawnAt == nil {
			d.ProjectMemory = append(d.ProjectMemory, m.mvpPublishedMemory)
		}
	}
	if len(d.ProjectMemory) == 0 {
		return nil
	}
	b, err := json.Marshal(d.ProjectMemory)
	if err != nil {
		return err
	}
	d.Instructions += "\n\n本项目已选用的全局记忆（本次执行的版本快照）：\n" + string(b)
	return nil
}
