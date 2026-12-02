package domain

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
)

func conflict(detail string) error { return reject("revision_conflict", detail) }
func noRows(err error, label string) error {
	if errors.Is(err, sql.ErrNoRows) {
		return reject("not_found", "Unknown "+label+".")
	}
	return err
}
func hash(data []byte) string         { sum := sha256.Sum256(data); return hex.EncodeToString(sum[:]) }
func eventKey(parts ...string) string { b, _ := json.Marshal(parts); return "work:" + hash(b) }
func materialDir(ctx context.Context, tx *sql.Tx, project, area string) (string, error) {
	var root string
	if err := tx.QueryRowContext(ctx, "SELECT material_root FROM projects WHERE id=?", project).Scan(&root); err != nil {
		return "", noRows(err, "project")
	}
	ns := filepath.Join(root, "crew-v1")
	for _, p := range []string{root, ns, filepath.Join(ns, area)} {
		f, err := os.Lstat(p)
		if err != nil || !f.IsDir() {
			return "", reject("reconcile_required", "Project material directory is missing or redirected.")
		}
	}
	marker := filepath.Join(ns, "identity.json")
	info, err := os.Lstat(marker)
	if err != nil || !info.Mode().IsRegular() {
		return "", reject("reconcile_required", "Missing project identity.")
	}
	b, err := os.ReadFile(marker)
	if err != nil {
		return "", err
	}
	var identity materialMarker
	if json.Unmarshal(b, &identity) != nil || identity != (materialMarker{contractVersion, project}) {
		return "", reject("reconcile_required", "Project marker does not match its registered identity.")
	}
	return filepath.Join(ns, area), nil
}
func materialBytes(path, digest string) ([]byte, error) {
	info, err := os.Lstat(path)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, reject("reconcile_required", "Invalid material file.")
	}
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	if hash(b) != digest {
		return nil, reject("reconcile_required", "Project material checksum changed.")
	}
	return b, nil
}

// Persist the immutable object before committing its SQLite pointer. Unreferenced
// files from a failed transaction are never indexed or treated as business facts.
func saveMaterial(ctx context.Context, tx *sql.Tx, project, area, kind, id string, rev int, data any) error {
	b, err := json.Marshal(data)
	if err != nil {
		return err
	}
	digest := hash(b)
	dir, err := materialDir(ctx, tx, project, area)
	if err != nil {
		return err
	}
	dest := filepath.Join(dir, digest+".json")
	if _, err := materialBytes(dest, digest); errors.Is(err, os.ErrNotExist) {
		f, err := os.CreateTemp(dir, ".pending-")
		if err != nil {
			return err
		}
		defer os.Remove(f.Name())
		_, err = f.Write(b)
		if err == nil {
			err = f.Sync()
		}
		closed := f.Close()
		if err != nil {
			return err
		}
		if closed != nil {
			return closed
		}
		if err = os.Link(f.Name(), dest); err != nil {
			if !errors.Is(err, os.ErrExist) {
				return err
			}
			if _, err = materialBytes(dest, digest); err != nil {
				return err
			}
		}
		if err = syncDirectory(dir); err != nil {
			return err
		}
	} else if err != nil {
		return err
	}
	result, err := tx.ExecContext(ctx, "INSERT INTO project_materials VALUES(?,?,?,?,?,?) ON CONFLICT(project_id,kind,id,revision) DO NOTHING", project, kind, id, rev, digest, area)
	if err != nil {
		return err
	}
	n, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if n == 0 {
		var old string
		if err = tx.QueryRowContext(ctx, "SELECT digest FROM project_materials WHERE project_id=? AND kind=? AND id=? AND revision=?", project, kind, id, rev).Scan(&old); err != nil {
			return err
		}
		if old != digest {
			return conflict("Immutable record already identifies different content.")
		}
	}
	return nil
}
func readMaterial(ctx context.Context, tx *sql.Tx, project, kind, id string, rev int) (json.RawMessage, error) {
	var digest, area string
	if err := tx.QueryRowContext(ctx, "SELECT digest,area FROM project_materials WHERE project_id=? AND kind=? AND id=? AND revision=?", project, kind, id, rev).Scan(&digest, &area); err != nil {
		return nil, noRows(err, kind+" revision")
	}
	dir, err := materialDir(ctx, tx, project, area)
	if err != nil {
		return nil, err
	}
	if len(digest) != 64 {
		return nil, errors.New("invalid material digest")
	}
	if _, err := hex.DecodeString(digest); err != nil {
		return nil, err
	}
	b, err := materialBytes(filepath.Join(dir, digest+".json"), digest)
	if errors.Is(err, os.ErrNotExist) {
		err = reject("reconcile_required", "Referenced project material is missing.")
	}
	return b, err
}
func head(ctx context.Context, tx *sql.Tx, project, kind, id string) (int, error) {
	var rev int
	err := tx.QueryRowContext(ctx, "SELECT revision FROM work_heads WHERE project_id=? AND kind=? AND id=?", project, kind, id).Scan(&rev)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, nil
	}
	return rev, err
}
func advance(ctx context.Context, tx *sql.Tx, project, kind, id string, rev int) error {
	_, err := tx.ExecContext(ctx, "INSERT INTO work_heads VALUES(?,?,?,?) ON CONFLICT(project_id,kind,id) DO UPDATE SET revision=excluded.revision", project, kind, id, rev)
	return err
}
func loadGoal(ctx context.Context, tx *sql.Tx, project string, v versionRef) (objective, error) {
	var g objective
	b, err := readMaterial(ctx, tx, project, "objective", v.ID, v.Revision)
	if err == nil {
		err = json.Unmarshal(b, &g)
	}
	return g, err
}
func currentGoal(ctx context.Context, tx *sql.Tx, project string, v versionRef) (objective, error) {
	n, err := head(ctx, tx, project, "objective", v.ID)
	if err != nil {
		return objective{}, err
	}
	if n == 0 {
		return objective{}, reject("not_found", "Unknown objective.")
	}
	if n != v.Revision {
		return objective{}, conflict("Objective revision is stale.")
	}
	return loadGoal(ctx, tx, project, v)
}
func registerEvidence(ctx context.Context, tx *sql.Tx, project string, items []evidence) error {
	for _, e := range items {
		if !validInstant(e.CheckedAt) || !slices.Contains([]string{"user", "coordinator", "runner", "native", "artifact", "aggregator"}, e.Source.Kind) || !slices.Contains([]string{"observed", "passed", "failed", "not_run", "unknown"}, e.Outcome) {
			return invalid("Invalid evidence source, time or outcome.")
		}
		if err := saveMaterial(ctx, tx, project, "local", "evidence", e.ID, 1, e); err != nil {
			return err
		}
	}
	return nil
}
func workEvent(ctx context.Context, tx *sql.Tx, project string, r request, kind string, v any) error {
	origin := source{"coordinator", r.ID}
	switch item := v.(type) {
	case objective:
		origin = item.Source
	case signoff:
		origin = item.Source
	}
	return appendLocal(ctx, tx, project, eventKey(r.Op, r.ID), kind, origin.Kind, origin.Ref, v)
}
func fetchJSON[T any](ctx context.Context, tx *sql.Tx, query string, args ...any) (T, error) {
	var out T
	var b []byte
	err := tx.QueryRowContext(ctx, query, args...).Scan(&b)
	if err == nil {
		err = json.Unmarshal(b, &out)
	}
	return out, err
}
func taskByID(ctx context.Context, tx *sql.Tx, project, id string) (task, error) {
	t, err := fetchJSON[task](ctx, tx, "SELECT body FROM tasks WHERE project_id=? AND id=?", project, id)
	return t, noRows(err, "task")
}
func saveTask(ctx context.Context, tx *sql.Tx, t task) error {
	b, err := json.Marshal(t)
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, "UPDATE tasks SET body=?,employee_id=? WHERE project_id=? AND id=?", string(b), t.Employee, t.Project, t.ID)
	return err
}
func runByID(ctx context.Context, tx *sql.Tx, project, id string) (execution, error) {
	e, err := fetchJSON[execution](ctx, tx, "SELECT body FROM executions WHERE project_id=? AND id=?", project, id)
	return e, noRows(err, "execution")
}
func saveRun(ctx context.Context, tx *sql.Tx, e execution) error {
	b, err := json.Marshal(e)
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, "UPDATE executions SET state=?,body=? WHERE project_id=? AND id=?", e.State, string(b), e.Project, e.ID)
	return err
}
func rawRows(ctx context.Context, tx *sql.Tx, query string, args ...any) ([]json.RawMessage, error) {
	rows, err := tx.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	res := []json.RawMessage{}
	for rows.Next() {
		var b []byte
		if err := rows.Scan(&b); err != nil {
			return nil, err
		}
		res = append(res, b)
	}
	return res, rows.Err()
}
func materialList(ctx context.Context, tx *sql.Tx, project, kind string, current bool) ([]json.RawMessage, error) {
	q := "SELECT id,revision FROM project_materials WHERE project_id=? AND kind=? ORDER BY id,revision"
	if current {
		q = "SELECT id,revision FROM work_heads WHERE project_id=? AND kind=? ORDER BY id"
	}
	rows, err := tx.QueryContext(ctx, q, project, kind)
	if err != nil {
		return nil, err
	}
	var refs []versionRef
	for rows.Next() {
		var v versionRef
		if err = rows.Scan(&v.ID, &v.Revision); err != nil {
			rows.Close()
			return nil, err
		}
		refs = append(refs, v)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return nil, err
	}
	res := []json.RawMessage{}
	for _, v := range refs {
		b, err := readMaterial(ctx, tx, project, kind, v.ID, v.Revision)
		if err != nil {
			return nil, err
		}
		res = append(res, b)
	}
	return res, nil
}
func sameJSON(a, b any) bool {
	aa, err := json.Marshal(a)
	if err != nil {
		return false
	}
	bb, err := json.Marshal(b)
	return err == nil && bytes.Equal(aa, bb)
}
func checkRevision(h, expected, rev int) error {
	if h != expected || rev != h+1 || rev < 1 || int64(rev) > 9007199254740991 {
		return conflict(fmt.Sprintf("Current revision is %d; expected its immediate successor.", h))
	}
	return nil
}
