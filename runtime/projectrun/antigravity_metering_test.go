//go:build (darwin || linux) && go1.24

package projectrun

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"crew.local/runtime/execution"
	"crew.local/runtime/usagescan"
)

func TestAntigravityUsesBrainLogWithoutCountingRunResult(t *testing.T) {
	f := newMVPFixture(t)
	cli := strings.Replace(mvpFixtureProgram, `"conversation_id":sid}}), flush=True)`, `"conversation_id":sid},
                       "usage":{"input_tokens":999,"output_tokens":999},
                       "modelUsage":{"fixture-beta":{"inputTokens":999}}}), flush=True)`, 1)
	if cli == mvpFixtureProgram {
		t.Fatal("fixture did not inject unverified result usage")
	}
	if err := os.WriteFile(f.program["antigravity"], []byte(cli), 0700); err != nil {
		t.Fatal(err)
	}
	begin := time.Now().UTC().Add(-time.Second).Format(time.RFC3339Nano)
	task := mvpID(f.op("task.create", "agy-metering-task", mvpObject{"title": "计量夹具", "employee_id": f.beta, "objective": "核对日志来源",
		"acceptance": []string{"保存已归属的用量"}}, ""), "task_id")
	run := mvpID(f.op("task.dispatch", "agy-metering-run", mvpObject{"task_id": task, "employee_id": f.beta}, ""), "execution_id")
	f.completed(task)
	root := rootFor(f.machine, f.project)
	snap, err := execution.Observe(root, run, nil)
	if err != nil || snap.Session == "" {
		t.Fatalf("Antigravity session: %s (%v)", snap.Session, err)
	}
	rows, err := f.s.ReadResourceHistory(f.ctx, f.project, begin, time.Now().UTC().Format(time.RFC3339Nano), 1<<30)
	if err != nil || len(rows) != 0 {
		t.Fatalf("unverified usage written by the host: %s (%v)", rows, err)
	}

	roots := usagescan.HomeRoots(t.TempDir())
	path := filepath.Join(roots.Gemini, "antigravity-fixture", "brain", snap.Session, ".system_generated", "logs", "transcript_full.jsonl")
	log, err := os.ReadFile("../usagescan/testdata/antigravity.jsonl")
	if err != nil {
		t.Fatal(err)
	}
	if err = os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(path, log, 0600); err != nil {
		t.Fatal(err)
	}
	stats, err := usagescan.Scan(f.ctx, f.s, roots)
	if err != nil || stats.Imported != 2 || stats.Sources.Antigravity.Errors != 0 {
		t.Fatalf("brain log: %+v (%v)", stats, err)
	}
	rows, err = f.s.ReadResourceHistory(f.ctx, f.project, "2026-07-01T02:00:00Z", "2026-07-01T03:00:00Z", 1<<30)
	if err != nil || len(rows) != 2 || !bytes.Contains(rows[0], []byte(`"source":"antigravity-transcript"`)) ||
		!bytes.Contains(rows[1], []byte(`"source":"antigravity-transcript"`)) {
		t.Fatalf("Antigravity scanner history: %s (%v)", rows, err)
	}
}
