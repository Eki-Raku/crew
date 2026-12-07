package domain

import (
	"bytes"
	"context"
	"database/sql"
	_ "embed"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

//go:embed testdata/control-v9.sql
var monitorV9Fixture string

var newControlTables = []string{
	"machine_quota_samples", "machine_quota_hourly", "machine_channel_sample_state", "machine_collector_settings",
	"mvp_archived_projects", "teams", "team_roles", "team_members",
	"mvp_library_materials", "mvp_task_material_sets", "mvp_task_material_refs", "mvp_execution_material_refs",
	"mvp_published_memory", "mvp_project_memory",
}

func monitorDBPath(machine string) string {
	return filepath.Join(machine, "crew-v1", "control.sqlite3")
}

func monitorFixture(t *testing.T, script string) string {
	t.Helper()
	dir := t.TempDir()
	path := monitorDBPath(dir)
	if err := privateDir(filepath.Dir(path)); err != nil {
		t.Fatal(err)
	}
	db := monitorDB(t, path)
	if _, err := db.Exec(script); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	return dir
}

func monitorDB(t *testing.T, path string) *sql.DB {
	t.Helper()
	db, err := openControlDB(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	return db
}

func monitorOpen(t *testing.T, dir string) *Store {
	t.Helper()
	s, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.Close() })
	return s
}

func monitorIntegrity(t *testing.T, db *sql.DB, version int) {
	t.Helper()
	if got := monitorScalar[string](t, db, "PRAGMA integrity_check"); got != "ok" {
		t.Fatalf("integrity_check = %q", got)
	}
	if rows := monitorRows(t, db, "PRAGMA foreign_key_check"); len(rows) != 0 {
		t.Fatalf("foreign_key_check: %v", rows)
	}
	if got := monitorScalar[int](t, db, "PRAGMA user_version"); got != version {
		t.Fatalf("user_version=%d, want %d", got, version)
	}
	if got := monitorScalar[int](t, db, "PRAGMA application_id"); got != applicationID {
		t.Fatalf("application_id=%#x, want %#x", got, applicationID)
	}
}

func monitorScalar[T any](t *testing.T, db *sql.DB, query string, args ...any) T {
	t.Helper()
	var result T
	if err := db.QueryRow(query, args...).Scan(&result); err != nil {
		t.Fatal(err)
	}
	return result
}

func monitorRows(t *testing.T, db *sql.DB, query string, args ...any) [][]any {
	t.Helper()
	rows, err := db.Query(query, args...)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	columns, err := rows.Columns()
	if err != nil {
		t.Fatal(err)
	}
	var table [][]any
	for rows.Next() {
		values := make([]any, len(columns))
		dest := make([]any, len(values))
		for i := range values {
			dest[i] = &values[i]
		}
		if err := rows.Scan(dest...); err != nil {
			t.Fatal(err)
		}
		table = append(table, values)
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	return table
}

const monitorTables = "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
const monitorSchema = "SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name"

func monitorTableState(t *testing.T, db *sql.DB) map[string][][]any {
	t.Helper()
	out := make(map[string][][]any)
	for _, row := range monitorRows(t, db, monitorTables) {
		name := row[0].(string)
		columns := "*"
		// Compare the original columns across additive migrations.
		switch name {
		case "events":
			columns = "project_id,seq,event_id,body"
		case "positions":
			columns = "rowid,id,project_id,parent_id,level,name"
		case "mvp_tasks":
			columns = "project_id,id,title,objective,acceptance"
		case "mvp_cases":
			columns = "project_id,id,title,manager_id,roster,brief,plan"
		case "employees":
			columns = "id,name,position_id,channel_id,config,hiring_source,archived"
		}
		out[name] = monitorRows(t, db, "SELECT "+columns+" FROM "+sqliteIdentifier(name)+monitorLegacyRows(name)+" ORDER BY rowid")
	}
	return out
}

func monitorSeedRows(table string) int {
	switch table {
	case "teams":
		return 1
	case "team_roles":
		return 7
	}
	return 0
}

func monitorLegacyRows(table string) string {
	if table == "positions" {
		return " WHERE level<>'global'"
	}
	return ""
}

func sqliteIdentifier(name string) string {
	return `"` + strings.ReplaceAll(name, `"`, `""`) + `"`
}

func monitorBytes(t *testing.T, path string) []byte {
	t.Helper()
	body, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return body
}

func TestMonitorMigration(t *testing.T) {
	original := monitorFixture(t, monitorV9Fixture)
	old := monitorDB(t, monitorDBPath(original))
	monitorIntegrity(t, old, 9)
	prior := monitorTableState(t, old)
	for name, count := range map[string]int{"executions": 2, "events": 5, "quota_samples": 1, "artifacts": 1, "employees": 1, "receipts": 1} {
		if got := len(prior[name]); got != count {
			t.Fatalf("fixture %s has %d rows, want %d", name, got, count)
		}
	}
	if err := old.Close(); err != nil {
		t.Fatal(err)
	}

	copyDir := t.TempDir()
	copyPath := monitorDBPath(copyDir)
	if err := privateDir(filepath.Dir(copyPath)); err != nil {
		t.Fatal(err)
	}
	before := monitorBytes(t, monitorDBPath(original))
	if err := os.WriteFile(copyPath, before, 0600); err != nil {
		t.Fatal(err)
	}
	upgraded := monitorOpen(t, copyDir)
	monitorIntegrity(t, upgraded.db, schemaVersion)
	after := monitorTableState(t, upgraded.db)
	for table, oldRows := range prior {
		if !reflect.DeepEqual(oldRows, after[table]) {
			t.Errorf("changed rows in %s: got %v, want %v", table, after[table], oldRows)
		}
	}
	for _, newTable := range []string{"channel_sample_state", "channel_collector_settings", "quota_collector_settings", "usage_scan_checkpoints", "local_request_usage"} {
		if rows, found := after[newTable]; !found || len(rows) != 0 {
			t.Errorf("new table %s missing or populated: %v", newTable, rows)
		}
	}
	if got := monitorBytes(t, monitorDBPath(original)); !bytes.Equal(before, got) {
		t.Fatal("original v9 file changed")
	}
	migrated := monitorBytes(t, copyPath)
	if err := upgraded.Close(); err != nil {
		t.Fatal(err)
	}
	again := monitorOpen(t, copyDir)
	monitorIntegrity(t, again.db, schemaVersion)
	if got := monitorBytes(t, copyPath); !bytes.Equal(migrated, got) {
		t.Fatal("repeated Open changed the upgraded file")
	}
	t.Logf("retained %d original tables; added %d empty tables", len(prior), len(after)-len(prior))
}

func TestMonitorMigrationChainsAndRace(t *testing.T) {
	freshDir := t.TempDir()
	fresh := monitorOpen(t, freshDir)
	monitorIntegrity(t, fresh.db, schemaVersion)
	schema := monitorRows(t, fresh.db, monitorSchema)
	freshBytes := monitorBytes(t, monitorDBPath(freshDir))

	v1, _, _ := strings.Cut(monitorV9Fixture, "-- End of version 1 schema.")
	v1Dir := monitorFixture(t, v1+"PRAGMA user_version=1;")
	early := monitorOpen(t, v1Dir)
	monitorIntegrity(t, early.db, schemaVersion)
	if got := monitorRows(t, early.db, monitorSchema); !reflect.DeepEqual(got, schema) {
		t.Fatal("v1 and new databases have different schemas")
	}

	for _, name := range []string{"empty", "v9"} {
		t.Run(name, func(t *testing.T) {
			racingDir := t.TempDir()
			want := freshBytes
			if name == "v9" {
				racingDir = monitorFixture(t, monitorV9Fixture)
				serialDir := monitorFixture(t, monitorV9Fixture)
				serial := monitorOpen(t, serialDir)
				monitorIntegrity(t, serial.db, schemaVersion)
				want = monitorBytes(t, monitorDBPath(serialDir))
			}
			start, done := make(chan struct{}), make(chan error, 2)
			for range 2 {
				go func() {
					<-start
					store, err := Open(racingDir)
					if err == nil {
						err = store.Close()
					}
					done <- err
				}()
			}
			close(start)
			for range 2 {
				if err := <-done; err != nil {
					t.Error(err)
				}
			}
			if t.Failed() {
				return
			}
			monitorIntegrity(t, monitorDB(t, monitorDBPath(racingDir)), schemaVersion)
			if got := monitorBytes(t, monitorDBPath(racingDir)); !bytes.Equal(got, want) {
				t.Fatal("concurrent migration produced a different SQLite file")
			}
		})
	}
}

func TestMonitorMigrationRollbackAndRetry(t *testing.T) {
	// Force the final index creation to fail, after creating the new tables
	// and the task event index. No migration statements should survive.
	const inject = "CREATE TABLE resource_history_instant(dummy INTEGER);"
	for _, version := range []int{1, 9} {
		t.Run(fmt.Sprint(version), func(t *testing.T) {
			script := monitorV9Fixture
			if version == 1 {
				script, _, _ = strings.Cut(script, "-- End of version 1 schema.")
				script += "PRAGMA user_version=1;"
			}
			dir := monitorFixture(t, script+inject)
			before := monitorBytes(t, monitorDBPath(dir))
			store, err := Open(dir)
			if err == nil {
				store.Close()
				t.Fatal("migration unexpectedly succeeded with the injected failure")
			}
			db := monitorDB(t, monitorDBPath(dir))
			monitorIntegrity(t, db, version)
			if got := monitorBytes(t, monitorDBPath(dir)); !bytes.Equal(got, before) {
				t.Fatal("failed migration changed the original SQLite bytes")
			}
			if _, err := db.Exec("DROP TABLE resource_history_instant"); err != nil {
				t.Fatal(err)
			}
			retry := monitorOpen(t, dir)
			monitorIntegrity(t, retry.db, schemaVersion)
			clean := monitorOpen(t, monitorFixture(t, script))
			if !reflect.DeepEqual(monitorRows(t, retry.db, monitorSchema), monitorRows(t, clean.db, monitorSchema)) ||
				!reflect.DeepEqual(monitorTableState(t, retry.db), monitorTableState(t, clean.db)) {
				t.Fatal("retry drifted from a clean upgrade")
			}
		})
	}
}

func TestMonitorMigrationRejectsUnrecognizedDBWithoutWrites(t *testing.T) {
	for _, tc := range []struct {
		name string
		sql  string
	}{
		{"future", fmt.Sprintf("PRAGMA user_version=%d;", schemaVersion+1)},
		{"unknown", "PRAGMA user_version=0;"},
		{"foreign", "PRAGMA application_id=1234;"},
		{"unclaimed", "PRAGMA application_id=0; PRAGMA user_version=0;"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir := monitorFixture(t, monitorV9Fixture+tc.sql)
			before := monitorBytes(t, monitorDBPath(dir))
			if store, err := Open(dir); err == nil {
				store.Close()
				t.Fatal("unrecognized SQLite file opened")
			}
			if after := monitorBytes(t, monitorDBPath(dir)); !bytes.Equal(before, after) {
				t.Fatal("rejected database file changed")
			}
		})
	}
}

func TestMonitorMigrationCopy(t *testing.T) {
	path := os.Getenv("CREW_MIGRATION_COPY")
	if path == "" {
		t.Skip("set CREW_MIGRATION_COPY to a consistent SQLite backup copy")
	}
	absolute, err := filepath.Abs(path)
	if err != nil {
		t.Fatal(err)
	}
	if info, err := os.Lstat(absolute); err != nil || !info.Mode().IsRegular() {
		t.Fatalf("backup copy is not a regular file: %v", err)
	}
	db := monitorDB(t, absolute)
	counts := func(phase string) map[string]int64 {
		result := make(map[string]int64)
		for _, row := range monitorRows(t, db, monitorTables) {
			name := row[0].(string)
			result[name] = monitorScalar[int64](t, db, "SELECT count(*) FROM "+sqliteIdentifier(name))
			fmt.Printf("%s %s %d\n", phase, name, result[name])
		}
		return result
	}
	before := counts("before")
	s := &Store{db: db}
	if err := s.initialize(); err != nil {
		t.Fatal(err)
	}
	monitorIntegrity(t, db, schemaVersion)
	after := counts("after")
	for name, count := range before {
		if got, exists := after[name]; !exists || got != count {
			t.Errorf("table %s count changed: %d -> %d (exists: %v)", name, count, got, exists)
		}
	}
}

func TestMonitorHistoryQueryPlans(t *testing.T) {
	s := monitorOpen(t, monitorFixture(t, monitorV9Fixture))
	project := "historical"
	start, end := "2026-01-02T00:00:01Z", "2026-01-02T00:00:02Z"
	for _, tc := range []struct {
		index, query string
		args         []any
	}{
		{"task_event_execution", taskEventJournalSQL, []any{project, 5}},
		{"resource_history_instant", resourceHistorySQL, []any{project, instantKey(start), instantKey(end), 5}},
	} {
		t.Run(tc.index, func(t *testing.T) {
			rows := monitorRows(t, s.db, "EXPLAIN QUERY PLAN "+tc.query, tc.args...)
			t.Log(rows)
			for _, row := range rows {
				plan := row[3].(string)
				if strings.Contains(plan, "USING INDEX "+tc.index) && strings.Contains(plan, "project_id=?") {
					return
				}
			}
			t.Fatalf("query did not use %s: %v", tc.index, rows)
		})
	}
	rows, err := s.ReadResourceHistory(context.Background(), project, start, end, 5)
	if err != nil {
		t.Fatal(err)
	}
	var ids []string
	for _, raw := range rows {
		var event struct {
			ID string `json:"event_id"`
		}
		if err := json.Unmarshal(raw, &event); err != nil {
			t.Fatal(err)
		}
		ids = append(ids, event.ID)
	}
	if want := []string{"legacy-permit", "same-second", "fractional"}; !reflect.DeepEqual(ids, want) {
		t.Fatalf("resource instant order %v, want %v", ids, want)
	}
	rows, err = s.ReadResourceHistory(context.Background(), project, start, "2026-01-02T00:00:01.0000000001Z", 4)
	if err != nil || len(rows) != 1 || !bytes.Contains(rows[0], []byte("legacy-permit")) {
		t.Fatalf("resource exclusive bound or watermark lost: %s (%v)", rows, err)
	}
}

func TestMonitorMigrationCompletesPriorBranchV10(t *testing.T) {
	v10 := strings.NewReplacer(",'keychain_denied','credential_incomplete'", "", "    keychain_denied_at TEXT,\n", "").Replace(monitorSQL)
	const priorSample = `INSERT INTO channel_sample_state VALUES('historical','historical:codex','web','scope',
		'2026-01-02T00:01:01Z','2026-01-02T00:00:01Z','auth_expired','2026-01-02T00:01:01Z','legacy-permit',NULL,'binding',NULL);`
	dir := monitorFixture(t, monitorV9Fixture+v10+taskEventIndexSQL+";"+resourceHistoryIndexSQL+";"+quotaProjectionSQL+
		"; DROP TABLE usage_scan_checkpoints; PRAGMA user_version=10;"+priorSample)
	original := monitorDB(t, monitorDBPath(dir))
	monitorIntegrity(t, original, 10)
	if _, err := original.Exec("UPDATE channel_sample_state SET last_error_code='keychain_denied'"); err == nil {
		t.Fatal("the fixture must have the old error constraint")
	}
	prior := monitorTableState(t, original)
	prior["channel_sample_state"][0] = append(prior["channel_sample_state"][0], nil)
	if err := original.Close(); err != nil {
		t.Fatal(err)
	}
	reopened := monitorOpen(t, dir)
	monitorIntegrity(t, reopened.db, schemaVersion)
	state := monitorTableState(t, reopened.db)
	if checkpoints, found := state["usage_scan_checkpoints"]; !found || len(checkpoints) != 0 {
		t.Fatalf("checkpoint table missing or populated: %v", checkpoints)
	}
	delete(state, "usage_scan_checkpoints")
	if local, found := state["local_request_usage"]; !found || len(local) != 0 {
		t.Fatalf("local usage table missing or populated: %v", local)
	}
	delete(state, "local_request_usage")
	for _, table := range newControlTables {
		if rows, found := state[table]; !found || len(rows) != monitorSeedRows(table) {
			t.Fatalf("new table %s has unexpected rows: %v", table, rows)
		}
		delete(state, table)
	}
	if !reflect.DeepEqual(state, prior) {
		t.Fatal("completing the branch v10 schema changed prior rows")
	}
	for _, code := range []string{"keychain_denied", "credential_incomplete"} {
		if _, err := reopened.db.Exec("UPDATE channel_sample_state SET last_error_code=?", code); err != nil {
			t.Fatalf("new code %s was rejected: %v", code, err)
		}
	}
}

func TestMachineQuotaMigrationFromV12Copy(t *testing.T) {
	src := monitorFixture(t, monitorV9Fixture+monitorSQL+taskEventIndexSQL+";"+resourceHistoryIndexSQL+";"+quotaProjectionSQL)
	db := monitorDB(t, monitorDBPath(src))
	legacy := &Store{db: db}
	if err := legacy.transaction(t.Context(), func(tx *sql.Tx) error {
		if err := initializeLocalUsage(tx); err != nil {
			return err
		}
		_, err := tx.Exec(`INSERT INTO channel_sample_state VALUES('historical','historical:codex','web','scope',
			'2026-01-02T00:01:01Z','2026-01-02T00:00:01Z','tos_blocked','2026-01-02T00:01:01Z','legacy-permit',NULL,'binding',NULL,NULL);
			INSERT INTO channel_collector_settings VALUES('historical:codex',0,'tos_blocked');
			PRAGMA user_version=12;`)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	monitorIntegrity(t, db, 12)
	prior := monitorTableState(t, db)
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	sourceBytes := monitorBytes(t, monitorDBPath(src))
	dir := t.TempDir()
	path := monitorDBPath(dir)
	if err := privateDir(filepath.Dir(path)); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, sourceBytes, 0600); err != nil {
		t.Fatal(err)
	}
	upgraded := monitorOpen(t, dir)
	monitorIntegrity(t, upgraded.db, schemaVersion)
	after := monitorTableState(t, upgraded.db)
	for _, table := range newControlTables {
		if rows, found := after[table]; !found || len(rows) != monitorSeedRows(table) {
			t.Fatalf("new table %s has unexpected rows: %v", table, rows)
		}
		delete(after, table)
	}
	if !reflect.DeepEqual(prior, after) {
		t.Fatal("v13 migration changed existing v12 rows")
	}
	if !bytes.Equal(sourceBytes, monitorBytes(t, monitorDBPath(src))) {
		t.Fatal("original v12 fixture changed")
	}
}
