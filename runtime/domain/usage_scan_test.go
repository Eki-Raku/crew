package domain

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"crew.local/runtime/usagescan"
	"github.com/klauspost/compress/zstd"
)

const usageScanFrom = "2026-07-01T10:00:00+08:00"
const usageScanTo = "2026-07-01T11:00:00+08:00"

func putUsageLog(t *testing.T, path string, body []byte) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, body, 0600); err != nil {
		t.Fatal(err)
	}
}

func usageLogFixture(t *testing.T, source string) []byte {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("..", "usagescan", "testdata", source+".jsonl"))
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func appendUsageLog(t *testing.T, path, data string) {
	t.Helper()
	f, err := os.OpenFile(path, os.O_APPEND|os.O_WRONLY, 0600)
	if err != nil {
		t.Fatal(err)
	}
	_, writeErr := f.WriteString(data)
	closeErr := f.Close()
	if writeErr != nil || closeErr != nil {
		t.Fatalf("append: %v, close: %v", writeErr, closeErr)
	}
}

func runUsageScan(t *testing.T, store usagescan.Store, roots usagescan.Roots) usagescan.Stats {
	t.Helper()
	stats, err := usagescan.Scan(context.Background(), store, roots)
	if err != nil {
		t.Fatal(err)
	}
	return stats
}

func (f *taskEventFixture) bindScanSession(provider, native string) NativeRequestUsage {
	f.t.Helper()
	if provider == "codex" {
		return f.usageSession(f.project, f.employee, provider, native)
	}
	channel := mvpChannel(f.project, provider)
	employee := "scanner-employee-" + provider
	f.exec(`INSERT OR IGNORE INTO channels(id,app_id,kind,credential_ref,enabled,models,verified_at)
		VALUES(?,?,'subscription',?,1,'null','')`, channel, provider, "os-profile:"+provider+"-default")
	f.exec(`INSERT OR IGNORE INTO employees(id,name,position_id,channel_id,config,hiring_source)
		SELECT ?,?,position_id,?,config,hiring_source FROM employees WHERE id=?`, employee, employee, channel, f.employee)
	return f.usageSession(f.project, employee, provider, native)
}

func TestUsageScanHistory(t *testing.T) {
	f := newTaskEventFixture(t)
	for provider, ids := range map[string][]string{
		"claude": {"claude-fixture"}, "codex": {"codex-fixture", "codex-fork", "codex-spawn"}, "antigravity": {"agy-fixture"},
	} {
		for _, id := range ids {
			f.bindScanSession(provider, id)
		}
	}
	roots := usagescan.HomeRoots(t.TempDir())
	putUsageLog(t, filepath.Join(roots.ClaudeProjects, "fixture-project", "claude-fixture.jsonl"), usageLogFixture(t, "claude"))
	putUsageLog(t, filepath.Join(roots.ClaudeProjects, "fixture-project", "unowned-fixture.jsonl"), usageLogFixture(t, "unattributed"))
	putUsageLog(t, filepath.Join(roots.Gemini, "antigravity-fixture", "brain", "agy-fixture", ".system_generated", "logs", "transcript_full.jsonl"),
		usageLogFixture(t, "antigravity"))

	parent := usageLogFixture(t, "codex")
	putUsageLog(t, filepath.Join(roots.CodexSessions, "2026", "07", "01", "rollout-2026-07-01T02-00-00-codex-fixture.jsonl"), parent)
	putUsageLog(t, filepath.Join(roots.CodexSessions, "rollout-2026-07-01T02-05-00-codex-fork.jsonl"), usageLogFixture(t, "codex-fork"))
	putUsageLog(t, filepath.Join(roots.CodexSessions, "rollout-2026-07-01T02-05-00-codex-spawn.jsonl"), usageLogFixture(t, "codex-spawn"))
	// A continuation in a separate file repeats the counter history and adds a new per-request delta.
	const continuation = `{"timestamp":"2026-07-01T02:30:00Z","type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":32,"cached_input_tokens":8,"output_tokens":9,"reasoning_output_tokens":3,"total_tokens":41}}}}` + "\n"
	putUsageLog(t, filepath.Join(roots.CodexArchived, "rollout-2026-07-01T02-00-00-codex-fixture.jsonl"), append(parent, continuation...))
	putUsageLog(t, filepath.Join(roots.CodexArchived, "rollout-2026-07-01T02-00-00-codex-fixture.jsonl.zst"), zstdUsageFixture(t, parent))

	stats := runUsageScan(t, f.store, roots)
	wantStats := usagescan.Stats{Imported: 9, Unattributed: 1, CompressedDecoded: 1,
		Sources: usagescan.Sources{
			Claude:      usagescan.SourceStats{Seen: 2, Skipped: 1, Imported: 1},
			Codex:       usagescan.SourceStats{Seen: 5, Skipped: 1, Imported: 4},
			Antigravity: usagescan.SourceStats{Seen: 1, Imported: 1},
		}}
	if stats != wantStats {
		t.Fatalf("scan: %+v", stats)
	}
	if stats := runUsageScan(t, f.store, roots); stats.Imported != 0 {
		t.Fatalf("repeat scan: %+v", stats)
	}
	history := f.usageHistory(usageScanFrom, usageScanTo, "Asia/Taipei", nil)
	if len(history.Buckets) != 4 || history.Coverage.UndatedSessions != 1 || history.Coverage.Status != "partial" {
		t.Fatalf("wrong buckets or coverage: %+v", history)
	}
	want := map[string]string{
		"claude/claude-fixture-model": "1,5,2,3,7",
		"codex/gpt-fixture":           "5,32,11,<nil>,15",
		"antigravity/":                "1,12,4,<nil>,6",
		"antigravity/gemini-fixture":  "1,6,1,0,9",
	}
	for _, b := range history.Buckets {
		model := ""
		if b.Model != nil {
			model = *b.Model
		}
		key := b.ChannelID + "/" + model
		got := fmt.Sprintf("%d,%v,%v,%v,%v", b.Requests, b.FreshInput, b.CacheRead, b.CacheWrite, b.Output)
		if got != want[key] || b.Start != "2026-07-01T02:00:00Z" {
			t.Errorf("bucket %s: %s at %s, want %s", key, got, b.Start, want[key])
		}
		if b.ChannelID == "codex" && (b.OutputIncludesReasoning == nil || !*b.OutputIncludesReasoning || b.InputSemantics != "includes_cache") {
			t.Errorf("Codex semantics: %+v", b)
		}
		delete(want, key)
	}
	if len(want) != 0 {
		t.Errorf("missing buckets: %v", want)
	}
}

func claudeScanFrame(id string) string {
	return fmt.Sprintf(`{"type":"assistant","sessionId":"claude-fixture","timestamp":"2026-07-01T10:05:00+08:00","message":{"id":%q,"usage":{"input_tokens":5,"output_tokens":7}}}`+"\n", id)
}

func TestUsageScanResumeAndLongLine(t *testing.T) {
	f := newTaskEventFixture(t)
	f.bindScanSession("claude", "claude-fixture")
	roots := usagescan.HomeRoots(t.TempDir())
	log := filepath.Join(roots.ClaudeProjects, "claude-fixture.jsonl")
	first, second := claudeScanFrame("one"), claudeScanFrame("two")
	putUsageLog(t, log, []byte(first+strings.TrimSuffix(second, "\n")))
	if got := runUsageScan(t, f.store, roots); got.Imported != 1 {
		t.Fatal(got)
	}
	if offset := monitorScalar[int](t, f.store.db, "SELECT byte_offset FROM usage_scan_checkpoints"); offset != len(first) {
		t.Fatalf("partial frame advanced cursor: %d", offset)
	}

	reopened := monitorOpen(t, filepath.Dir(f.store.dir))
	appendUsageLog(t, log, "\n"+strings.Repeat("x", (1<<20)+64))
	if got := runUsageScan(t, reopened, roots); got.Imported != 1 || got.LongLines != 1 {
		t.Fatal(got)
	}
	// This valid JSON fragment belongs to the end of the oversized line.
	appendUsageLog(t, log, claudeScanFrame("discarded-tail")+claudeScanFrame("three"))
	if got := runUsageScan(t, reopened, roots); got.Imported != 1 || got.LongLines != 0 {
		t.Fatal(got)
	}
	if events := displayEvents(t, reopened); events != 3 {
		t.Fatalf("events after resume: %d", events)
	}
}

func TestUsageScanTruncationRotationAndTombstones(t *testing.T) {
	f := newTaskEventFixture(t)
	f.bindScanSession("claude", "claude-fixture")
	roots := usagescan.HomeRoots(t.TempDir())
	log := filepath.Join(roots.ClaudeProjects, "claude-fixture.jsonl")
	retired := filepath.Join(t.TempDir(), "retired")
	putUsageLog(t, log, []byte(claudeScanFrame("one")+claudeScanFrame("two")))
	if got := runUsageScan(t, f.store, roots); got.Imported != 2 {
		t.Fatal(got)
	}
	// Same inode truncated and rewritten: reset parser/offset and dedupe old IDs.
	putUsageLog(t, log, []byte(claudeScanFrame("three")))
	if got := runUsageScan(t, f.store, roots); got.Imported != 1 {
		t.Fatal(got)
	}
	// Same size and inode rewritten with the old mtime: the digest must reset the cursor.
	info, err := os.Stat(log)
	if err != nil {
		t.Fatal(err)
	}
	putUsageLog(t, log, []byte(claudeScanFrame("other")))
	if err := os.Chtimes(log, info.ModTime(), info.ModTime()); err != nil {
		t.Fatal(err)
	}
	if got := runUsageScan(t, f.store, roots); got.Imported != 1 {
		t.Fatal(got)
	}
	if err := os.Rename(log, retired); err != nil {
		t.Fatal(err)
	}
	putUsageLog(t, log, []byte(claudeScanFrame("four")))
	if got := runUsageScan(t, f.store, roots); got.Imported != 1 || got.Tombstoned != 1 {
		t.Fatal(got)
	}
	if err := os.Remove(log); err != nil {
		t.Fatal(err)
	}
	if got := runUsageScan(t, f.store, roots); got.Tombstoned != 1 {
		t.Fatal(got)
	}
	if err := os.Rename(retired, log); err != nil {
		t.Fatal(err)
	}
	appendUsageLog(t, log, claudeScanFrame("never-resurrected"))
	if got := runUsageScan(t, f.store, roots); got.Imported != 0 {
		t.Fatal(got)
	}
	if n := displayEvents(t, f.store); n != 5 {
		t.Fatalf("historical events changed: %d", n)
	}
	if n := monitorScalar[int](t, f.store.db, "SELECT count(*) FROM usage_scan_checkpoints WHERE tombstone=1"); n != 2 {
		t.Fatalf("tombstones: %d", n)
	}
}

type modifyBeforeUsageCommit struct {
	*Store
	modify func()
}

func (s modifyBeforeUsageCommit) ApplyUsageScan(ctx context.Context, change usagescan.Change) (int, error) {
	verify := change.Verify
	change.Verify = func() error {
		s.modify()
		return verify()
	}
	return s.Store.ApplyUsageScan(ctx, change)
}

func TestUsageScanAbandonsChangedFileTransaction(t *testing.T) {
	f := newTaskEventFixture(t)
	f.bindScanSession("claude", "claude-fixture")
	roots := usagescan.HomeRoots(t.TempDir())
	log := filepath.Join(roots.ClaudeProjects, "claude-fixture.jsonl")
	putUsageLog(t, log, []byte(claudeScanFrame("first")))
	store := modifyBeforeUsageCommit{f.store, func() { appendUsageLog(t, log, claudeScanFrame("second")) }}
	if got := runUsageScan(t, store, roots); got.Changed != 1 || got.Imported != 0 {
		t.Fatal(got)
	}
	if num := displayEvents(t, f.store); num != 0 {
		t.Fatal("partial usage commit")
	}
	if n := monitorScalar[int](t, f.store.db, "SELECT count(*) FROM usage_scan_checkpoints"); n != 0 {
		t.Fatal("partial checkpoint commit")
	}
	if got := runUsageScan(t, f.store, roots); got.Imported != 2 || got.Changed != 0 {
		t.Fatal(got)
	}
}

func TestUsageScanDoesNotDuplicateExecutionReceipt(t *testing.T) {
	f := newTaskEventFixture(t)
	receipt := f.bindScanSession("claude", "claude-fixture")
	f.writeUsage(receipt, "msg-one", "2026-07-01T10:05:00+08:00")
	roots := usagescan.HomeRoots(t.TempDir())
	putUsageLog(t, filepath.Join(roots.ClaudeProjects, "claude-fixture.jsonl"), usageLogFixture(t, "claude"))
	if got := runUsageScan(t, f.store, roots); got.Imported != 1 {
		t.Fatal(got)
	}
	history := f.usageHistory(usageScanFrom, usageScanTo, "Asia/Taipei", nil)
	if len(history.Buckets) != 1 || history.Buckets[0].Requests != 1 || history.Buckets[0].FreshInput.Int64() != 10 {
		t.Fatalf("existing execution receipt changed: %+v", history)
	}
}

func TestUsageScanResumesCodexArchiveMove(t *testing.T) {
	f := newTaskEventFixture(t)
	f.bindScanSession("codex", "codex-fixture")
	roots := usagescan.HomeRoots(t.TempDir())
	const name = "rollout-2026-07-01T02-00-00-codex-fixture.jsonl"
	live, archived := filepath.Join(roots.CodexSessions, name), filepath.Join(roots.CodexArchived, name)
	parts := strings.SplitAfter(string(usageLogFixture(t, "codex")), "\n")
	putUsageLog(t, live, []byte(strings.Join(parts[:len(parts)-2], "")))
	if got := runUsageScan(t, f.store, roots); got.Imported != 1 {
		t.Fatal(got)
	}
	appendUsageLog(t, live, parts[len(parts)-2])
	if err := os.MkdirAll(roots.CodexArchived, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(live, archived); err != nil {
		t.Fatal(err)
	}
	if got := runUsageScan(t, f.store, roots); got.Imported != 1 || got.Tombstoned != 0 {
		t.Fatal(got)
	}
	if checkpoints := monitorScalar[int](t, f.store.db, "SELECT count(*) FROM usage_scan_checkpoints"); checkpoints != 1 {
		t.Fatalf("archive move produced %d checkpoints", checkpoints)
	}
	history := f.usageHistory(usageScanFrom, usageScanTo, "Asia/Taipei", nil)
	if len(history.Buckets) != 1 || history.Buckets[0].Requests != 2 || history.Buckets[0].FreshInput.Int64() != 22 {
		t.Fatalf("archive lost the prior cumulative baseline: %+v", history)
	}
}

func zstdUsageFixture(t *testing.T, data []byte) []byte {
	t.Helper()
	encoder, err := zstd.NewWriter(nil, zstd.WithEncoderCRC(true))
	if err != nil {
		t.Fatal(err)
	}
	defer encoder.Close()
	return encoder.EncodeAll(data, nil)
}

func TestUsageScanResumesCodexAppend(t *testing.T) {
	for _, ext := range []string{".jsonl", ".jsonl.zst"} {
		t.Run(ext, func(t *testing.T) {
			f := newTaskEventFixture(t)
			f.bindScanSession("codex", "codex-fixture")
			roots := usagescan.HomeRoots(t.TempDir())
			name := "rollout-2026-07-01T02-00-00-codex-fixture" + ext
			log := filepath.Join(roots.CodexSessions, name)
			parts := strings.SplitAfter(string(usageLogFixture(t, "codex")), "\n")
			initial := []byte(strings.Join(parts[:len(parts)-2], ""))
			appended := []byte(parts[len(parts)-2])
			decoded := 0
			if ext == ".jsonl.zst" {
				initial, appended = zstdUsageFixture(t, initial), zstdUsageFixture(t, appended)
				decoded = 1
			}
			putUsageLog(t, log, initial)
			if got := runUsageScan(t, f.store, roots); got.Imported != 1 || got.CompressedDecoded != decoded {
				t.Fatal(got)
			}
			appendUsageLog(t, log, string(appended))
			reopened := monitorOpen(t, filepath.Dir(f.store.dir))
			if got := runUsageScan(t, reopened, roots); got.Imported != 1 || got.CompressedDecoded != decoded {
				t.Fatal(got)
			}
			if got := runUsageScan(t, reopened, roots); got.Imported != 0 || got.CompressedDecoded != 0 {
				t.Fatal(got)
			}
			history := f.usageHistory(usageScanFrom, usageScanTo, "Asia/Taipei", nil)
			if len(history.Buckets) != 1 || history.Buckets[0].Requests != 2 || history.Buckets[0].FreshInput.Int64() != 22 {
				t.Fatalf("append lost the previous baseline: %+v", history)
			}
		})
	}
}

func TestUsageScanCountsCorruptZstdAndContinues(t *testing.T) {
	f := newTaskEventFixture(t)
	f.bindScanSession("codex", "bad-fixture")
	f.bindScanSession("codex", "codex-fixture")
	roots := usagescan.HomeRoots(t.TempDir())
	log := usageLogFixture(t, "codex")
	bad := zstdUsageFixture(t, []byte(strings.ReplaceAll(string(log), "codex-fixture", "bad-fixture")))
	bad[len(bad)-1] ^= 1 // Keep all decoded records intact and break the frame checksum.
	putUsageLog(t, filepath.Join(roots.CodexSessions, "bad-fixture.jsonl.zst"), bad)
	putUsageLog(t, filepath.Join(roots.CodexArchived, "codex-fixture.jsonl.zst"), zstdUsageFixture(t, log))
	got, err := usagescan.Scan(context.Background(), f.store, roots)
	want := usagescan.SourceStats{Seen: 2, Imported: 1, Errors: 1}
	if !errors.Is(err, usagescan.ErrCompressed) || got.Imported != 2 || got.CompressedDecoded != 1 || got.Sources.Codex != want {
		t.Fatalf("corrupt scan: %+v, %v", got, err)
	}
	if n := monitorScalar[int](t, f.store.db, "SELECT count(*) FROM usage_scan_checkpoints"); n != 1 {
		t.Fatalf("corrupt file left a checkpoint: %d total", n)
	}
	if events := displayEvents(t, f.store); events != 2 {
		t.Fatalf("corrupt file left usage records: %d total", events)
	}
}

func TestUsageScanCompressedDigestDetectsSameSizeRewrite(t *testing.T) {
	f := newTaskEventFixture(t)
	f.bindScanSession("codex", "codex-fixture")
	roots := usagescan.HomeRoots(t.TempDir())
	path := filepath.Join(roots.CodexArchived, "codex-fixture.jsonl.zst")
	body := string(usageLogFixture(t, "codex"))
	frame := zstdUsageFixture(t, []byte(body))
	putUsageLog(t, path, frame)
	if got := runUsageScan(t, f.store, roots); got.Imported != 2 {
		t.Fatal(got)
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	// Change only the fixed-width checksum. The new scan must notice the
	// digest differs despite unchanged inode, mtime, and size.
	frame[len(frame)-1] ^= 1
	putUsageLog(t, path, frame)
	if err := os.Chtimes(path, info.ModTime(), info.ModTime()); err != nil {
		t.Fatal(err)
	}
	got, err := usagescan.Scan(context.Background(), f.store, roots)
	if !errors.Is(err, usagescan.ErrCompressed) || got.Sources.Codex.Errors != 1 {
		t.Fatalf("same-size rewrite: %+v, %v", got, err)
	}
}
