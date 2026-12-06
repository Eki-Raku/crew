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

func TestCodexRunMeteringFromHostThroughSyncAndScan(t *testing.T) {
	f := newMVPFixture(t)
	roots := usagescan.HomeRoots(t.TempDir())
	t.Setenv("CREW_METER_LOGS", roots.CodexSessions)
	// The fixture emits one native receipt and repeats its completion frame.
	// It also writes the same usage to the attributed native rollout.
	cli := strings.Replace(mvpFixtureProgram, `    print(json.dumps({"type":"turn.completed"}), flush=True)`, `    import datetime
    stamp = datetime.datetime.now(datetime.timezone.utc).isoformat()
    usage = {"input_tokens":20,"cached_input_tokens":5,"output_tokens":3,"reasoning_output_tokens":1}
    logs = pathlib.Path(os.environ["CREW_METER_LOGS"])
    logs.mkdir(parents=True, exist_ok=True)
    with (logs / ("rollout-2026-07-01T02-00-00-" + sid + ".jsonl")).open("a") as log:
        if log.tell() == 0:
            log.write(json.dumps({"type":"session_meta","timestamp":stamp,"payload":{"id":sid}}) + "\n")
        log.write(json.dumps({"type":"event_msg","timestamp":stamp,
                              "payload":{"type":"token_count","info":{"last_token_usage":usage}}}) + "\n")
    print(json.dumps({"type":"turn.started"}), flush=True)
    usage.update({"email":"fixture-meter@example.invalid","access_token":"fake-stream-secret"})
    frame = json.dumps({"type":"turn.completed","usage":usage})
    print(frame, flush=True)
    print(frame, flush=True)`, 1)
	if err := os.WriteFile(f.program["codex"], []byte(cli), 0700); err != nil {
		t.Fatal(err)
	}
	begin := time.Now().UTC().Add(-time.Second)
	task := mvpID(f.op("task.create", "metered-task", mvpObject{"title": "计量任务", "employee_id": f.alpha, "objective": "读取使用量",
		"acceptance": []string{"应有运行回执"}}, ""), "task_id")
	run := mvpID(f.op("task.dispatch", "metered-dispatch", mvpObject{"task_id": task, "employee_id": f.alpha}, ""), "execution_id")
	f.completed(task)
	root := rootFor(f.machine, f.project)
	snap, err := execution.Observe(root, run, nil)
	if err != nil || snap.Session == "" {
		t.Fatalf("native execution binding: %v", err)
	}

	for range 2 {
		if err := Sync(f.ctx, f.s, root, run); err != nil {
			t.Fatal(err)
		}
		stats, err := usagescan.Scan(f.ctx, f.s, roots)
		if err != nil || stats.Imported != 0 || stats.Sources.Codex.Errors != 0 {
			t.Fatalf("scanner duplicated run usage: %+v (%v)", stats, err)
		}
	}
	rows, err := f.s.ReadResourceHistory(f.ctx, f.project, begin.Format(time.RFC3339Nano), time.Now().UTC().Format(time.RFC3339Nano), 1<<30)
	if err != nil || len(rows) != 1 || !bytes.Contains(rows[0], []byte(`"source":"codex-stream-json"`)) ||
		!bytes.Contains(rows[0], []byte(`"fresh_input":15,"cache_read":5,"cache_write":null,"output":3`)) {
		t.Fatalf("host usage %s (%v)", rows, err)
	}
	for _, name := range []string{"codex-usage-initial-1.json", "events.jsonl"} {
		raw, err := os.ReadFile(filepath.Join(root, run, name))
		if err != nil || bytes.Contains(raw, []byte("fake-stream-secret")) || bytes.Contains(raw, []byte("fixture-meter@example.invalid")) {
			t.Fatalf("redacted host receipt %s: %v", name, err)
		}
	}
}
