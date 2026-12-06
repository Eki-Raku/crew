package domain

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"
)

type message struct {
	Op    string   `json:"op"`
	ID    string   `json:"request_id"`
	OK    bool     `json:"ok"`
	Data  object   `json:"data"`
	Error *failure `json:"error"`
}

func fixtureRoute() (*VerifiedRoute, error) {
	// The system program provides a small genuine executable for the fixture hash.
	path, err := exec.LookPath("git")
	if err != nil {
		return nil, err
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	return &VerifiedRoute{ProviderScope: "fixture-profile", ExecutablePath: path, ExecutableVersion: "fixture-1", Fingerprint: hash(data)}, nil
}
func fixtureVerifier(_ context.Context, q ChannelProbeRequest) (ChannelProbeResult, error) {
	route, err := fixtureRoute()
	if err != nil {
		return ChannelProbeResult{}, err
	}
	switch q {
	case ChannelProbeRequest{ChannelID: "channel-local", AppID: "codex", Kind: "subscription", CredentialRef: "os-profile:fixture-local"}:
		return ChannelProbeResult{Connection: "verified", AuthMethod: "fixture-login", Models: []string{"fixture-model", "fixture-model-alt"}, Route: route}, nil
	case ChannelProbeRequest{ChannelID: "channel-extra", AppID: "claude", Kind: "relay", CredentialRef: "claude-profile:relay", CandidateScope: "fixture-snapshot", ModelValue: "editor"}:
		return ChannelProbeResult{Connection: "verified", AuthMethod: "native_gateway", Models: []string{"fixture-editor"}, Route: route}, nil
	default:
		return ChannelProbeResult{}, errors.New("no verified fixture identity")
	}
}

func openStore(t *testing.T, dir string, verifier ChannelVerifier) *Store {
	t.Helper()
	s, err := OpenWithVerifier(dir, verifier)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.Close() })
	return s
}
func payload(t *testing.T, id, op string, data any) json.RawMessage {
	t.Helper()
	raw, err := json.Marshal(object{"version": contractVersion, "kind": "request", "request_id": id, "op": op, "data": data})
	if err != nil {
		t.Fatal(err)
	}
	return raw
}
func call(t *testing.T, s *Store, raw json.RawMessage, code string) message {
	t.Helper()
	out, err := s.Call(context.Background(), raw)
	if err != nil {
		t.Fatal(err)
	}
	var m message
	if err := json.Unmarshal(out, &m); err != nil {
		t.Fatal(err)
	}
	if code == "" && (!m.OK || m.Error != nil) || code != "" && (m.OK || m.Error == nil || m.Error.Code != code) {
		t.Fatalf("unexpected response %s", out)
	}
	return m
}
func setupTrace(t *testing.T) []json.RawMessage {
	t.Helper()
	f, err := os.Open("../../contracts/examples/onboarding.jsonl")
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	var out []json.RawMessage
	lines := bufio.NewScanner(f)
	for lines.Scan() {
		out = append(out, bytes.Clone(lines.Bytes()))
	}
	if err := lines.Err(); err != nil {
		t.Fatal(err)
	}
	return out
}
func byID(t *testing.T, id string) json.RawMessage {
	t.Helper()
	for i, line := range setupTrace(t) {
		if i%2 == 0 {
			var m message
			if err := json.Unmarshal(line, &m); err != nil {
				t.Fatal(err)
			}
			if m.ID == id {
				return line
			}
		}
	}
	t.Fatal("missing fixture", id)
	return nil
}
func initializeTeam(t *testing.T, s *Store) {
	t.Helper()
	for _, id := range []string{"connect-main", "make-controller", "create-daily", "hire-coordinator"} {
		call(t, s, byID(t, id), "")
	}
}
func canonical(t *testing.T, p string) string {
	t.Helper()
	v, err := filepath.EvalSymlinks(p)
	if err != nil {
		t.Fatal(err)
	}
	return v
}

func TestOnboardingFixtureAndReopen(t *testing.T) {
	dir := t.TempDir()
	s := openStore(t, dir, fixtureVerifier)
	trace := setupTrace(t)
	var receipt object
	for i := 0; i < len(trace); i += 2 {
		var want message
		if err := json.Unmarshal(trace[i+1], &want); err != nil {
			t.Fatal(err)
		}
		code := ""
		if !want.OK {
			code = want.Error.Code
		}
		got := call(t, s, trace[i], code)
		if got.Op != want.Op || got.ID != want.ID {
			t.Fatalf("response correlation: %v", got)
		}
		if !want.OK {
			continue
		}
		if timestamp, ok := got.Data["recorded_at"].(string); ok {
			if _, err := time.Parse(time.RFC3339Nano, timestamp); err != nil {
				t.Fatal(err)
			}
			want.Data["recorded_at"] = timestamp
		}
		if got.Op == "workspace.read" {
			for _, ch := range want.Data["channels"].([]any) {
				// The injected adapter attests authentication and models only.
				ch.(object)["binding_revision"] = float64(1)
				ch.(object)["binding_status"] = "verified"
				ch.(object)["billing_source"] = nil
				ch.(object)["quota_group_id"] = nil
			}
			for j, p := range want.Data["projects"].([]any) {
				replaceManagedPaths(t, p.(object), got.Data["projects"].([]any)[j].(object), dir)
			}
		}
		if got.Op == "project.read" {
			replaceManagedPaths(t, want.Data["project"].(object), got.Data["project"].(object), dir)
		}
		if !reflect.DeepEqual(got.Data, want.Data) {
			t.Fatalf("%s\ngot %v\nwant %v", got.ID, got.Data, want.Data)
		}
		if got.ID == "connect-main" {
			receipt = got.Data
		}
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	reopened := openStore(t, dir, nil)
	if got := call(t, reopened, byID(t, "connect-main"), ""); !reflect.DeepEqual(receipt, got.Data) {
		t.Fatal("changed receipt on offline replay")
	}
	view := call(t, reopened, byID(t, "show-team"), "").Data
	if len(view["employees"].([]any)) != 3 || view["settings"].(object)["allow_project_git_upload"] != false {
		t.Fatal(view)
	}
	var collision message
	if err := json.Unmarshal(byID(t, "hire-coordinator"), &collision); err != nil {
		t.Fatal(err)
	}
	collision.Data["name"] = "changed"
	call(t, reopened, payload(t, collision.ID, collision.Op, collision.Data), "idempotency_conflict")
	collision.Data["project_id"] = "wrong-project"
	collision.Data["employee_id"] = "other"
	call(t, reopened, payload(t, "scope", collision.Op, collision.Data), "ineligible")
}
func replaceManagedPaths(t *testing.T, want, got object, machine string) {
	t.Helper()
	root := got["roots"].([]any)[0].(string)
	if !strings.HasPrefix(root, canonical(t, machine)+string(filepath.Separator)) || got["material_root"] != materialRoot(root) {
		t.Fatalf("managed path: %v", got)
	}
	if _, err := os.Stat(filepath.Join(materialRoot(root), "crew-v1", "identity.json")); err != nil {
		t.Fatal(err)
	}
	want["roots"] = got["roots"]
	want["material_root"] = got["material_root"]
}

func git(t *testing.T, dir string, args ...string) string {
	t.Helper()
	args = append([]string{"-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "-C", dir}, args...)
	cmd := exec.Command("git", args...)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("git %v: %s %v", args, out, err)
	}
	return strings.TrimSpace(string(out))
}

func projectInput(id, kind string, roots []string) object {
	return object{"project_id": id, "name": id, "kind": kind, "work_mode": "development", "roots": roots, "confirmation": source{"user", "example:project"},
		"positions": []positionArgs{{id + "-lead", id, "pos-system", "coordinator", "Coordinator", "", nil}}}
}

func TestSharedGitRootAndForeignFiles(t *testing.T) {
	temp := t.TempDir()
	main := filepath.Join(temp, "主 项目")
	if err := os.Mkdir(main, 0700); err != nil {
		t.Fatal(err)
	}
	git(t, main, "init", "--quiet")
	legacy := filepath.Join(main, ".crew", "legacy.txt")
	if err := os.Mkdir(filepath.Dir(legacy), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(legacy, []byte("owned by the old project\n"), 0600); err != nil {
		t.Fatal(err)
	}
	git(t, main, "add", ".crew/legacy.txt")
	git(t, main, "commit", "-qm", "fixture")
	w1 := filepath.Join(temp, "甲 工作树")
	w2 := filepath.Join(temp, "乙 工作树")
	git(t, main, "worktree", "add", "-q", "--detach", w1)
	git(t, main, "worktree", "add", "-q", "--detach", w2)
	store := openStore(t, filepath.Join(temp, "机器 数据"), fixtureVerifier)
	initializeTeam(t, store)
	call(t, store, payload(t, "add-linked", "project.create", projectInput("linked", "project", []string{w1, w2})), "")
	project := call(t, store, payload(t, "get", "project.read", object{"project_id": "linked"}), "").Data["project"].(object)
	if project["material_root"] != materialRoot(canonical(t, main)) || len(project["roots"].([]any)) != 1 {
		t.Fatal(project)
	}
	for _, tree := range []string{w1, w2} {
		if _, err := os.Stat(filepath.Join(tree, ".crew", "crew-v1")); !os.IsNotExist(err) {
			t.Fatalf("secondary material root at %s", tree)
		}
	}
	before, err := os.ReadFile(legacy)
	if err != nil || string(before) != "owned by the old project\n" {
		t.Fatal("legacy changed", err)
	}
	git(t, main, "add", "--all")
	if staged := git(t, main, "diff", "--cached", "--name-only"); staged != "" {
		t.Fatalf("unexpected staged files %q", staged)
	}
	call(t, store, payload(t, "same-root", "project.create", projectInput("other", "project", []string{w2})), "revision_conflict")
	call(t, store, payload(t, "topic", "project.create", projectInput("../专题", "topic", []string{})), "")
	tproj := call(t, store, payload(t, "get-topic", "project.read", object{"project_id": "../专题"}), "").Data["project"].(object)
	daily := call(t, store, byID(t, "before-first-goal"), "").Data["project"].(object)
	if tproj["material_root"] == daily["material_root"] || filepath.Dir(tproj["roots"].([]any)[0].(string)) != filepath.Dir(daily["roots"].([]any)[0].(string)) {
		t.Fatal("managed root alias/escape")
	}
	plain := filepath.Join(temp, "普通目录")
	if err := os.Mkdir(plain, 0700); err != nil {
		t.Fatal(err)
	}
	req(t, store, "plain", "project.create", projectInput("plain", "project", []string{plain}), "")
	got := req(t, store, "read-plain", "project.read", object{"project_id": "plain"}, "").Data["project"].(object)
	if got["material_root"] != materialRoot(canonical(t, plain)) {
		t.Fatal(got)
	}
	other := filepath.Join(temp, "existing")
	foreign := filepath.Join(other, ".crew", "crew-v1")
	if err := os.MkdirAll(foreign, 0700); err != nil {
		t.Fatal(err)
	}
	call(t, store, payload(t, "collision", "project.create", projectInput("occupied", "project", []string{other})), "revision_conflict")
	entries, err := os.ReadDir(foreign)
	if err != nil || len(entries) != 0 {
		t.Fatal("foreign namespace modified")
	}
	call(t, store, payload(t, "no-project", "project.read", object{"project_id": "occupied"}), "not_found")
}

func TestVerifierAndSettings(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	s := openStore(t, dir, nil)
	call(t, s, byID(t, "connect-main"), "unavailable")
	verify := func(_ context.Context, q ChannelProbeRequest) (ChannelProbeResult, error) {
		route, err := fixtureRoute()
		return ChannelProbeResult{Connection: "verified", AuthMethod: "native account", Models: nil, Route: route}, err
	}
	s = openStore(t, dir, verify)
	call(t, s, byID(t, "connect-main"), "")
	view := call(t, s, byID(t, "choose-model"), "").Data["channels"].([]any)[0].(object)
	if view["models"] != nil || view["connection"] != "verified" {
		t.Fatal(view)
	}
	call(t, s, byID(t, "make-controller"), "unavailable")
	failureStore := openStore(t, dir, func(context.Context, ChannelProbeRequest) (ChannelProbeResult, error) {
		return ChannelProbeResult{Connection: "verified"}, errors.New("private diagnostic")
	})
	output, err := failureStore.Call(ctx, byID(t, "connect-extra"))
	if err != nil || bytes.Contains(output, []byte("private diagnostic")) {
		t.Fatal(err)
	}
	call(t, failureStore, byID(t, "connect-extra"), "unavailable")
	initial := settings{"wait", false}
	changed := settings{"find_employee", true}
	update := object{"expected_settings": initial, "settings": changed}
	call(t, s, payload(t, "settings-a", "settings.update", update), "")
	call(t, s, payload(t, "settings-a", "settings.update", update), "")
	call(t, s, payload(t, "settings-b", "settings.update", update), "revision_conflict")
	want := object{"quota_policy": changed.Quota, "allow_project_git_upload": changed.Upload}
	if got := call(t, openStore(t, dir, nil), byID(t, "first-open"), "").Data["settings"]; !reflect.DeepEqual(got, want) {
		t.Fatal(got)
	}
	call(t, s, payload(t, "missing", "settings.update", object{"expected_settings": want, "settings": object{"quota_policy": "wait"}}), "invalid_request")
}

func TestConcurrentIndependentStoresAndCursor(t *testing.T) {
	dir := t.TempDir()
	s1 := openStore(t, dir, fixtureVerifier)
	s2 := openStore(t, dir, fixtureVerifier)
	initializeTeam(t, s1)
	// Two distinct Store instances share only SQLite. Replay the same accepted hire concurrently.
	req := byID(t, "hire-developer")
	call(t, s2, byID(t, "connect-extra"), "")
	const n = 12
	results := make(chan string, n)
	var wg sync.WaitGroup
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func(s *Store) {
			defer wg.Done()
			out, err := s.Call(context.Background(), req)
			if err != nil {
				results <- err.Error()
				return
			}
			results <- string(out)
		}([]*Store{s1, s2}[i%2])
	}
	wg.Wait()
	close(results)
	var first string
	for r := range results {
		if !strings.Contains(r, `"ok":true`) {
			t.Fatalf("failed concurrent hire: %s", r)
		}
		if first == "" {
			first = r
		} else if first != r {
			t.Fatal("replay changed durable response")
		}
	}
	if v := call(t, s2, byID(t, "show-team"), "").Data; len(v["employees"].([]any)) != 3 {
		t.Fatal(v)
	}
	// A second request ID cannot allocate another daily project.
	call(t, s1, payload(t, "second-daily", "project.create", projectInput("duplicate", "daily", []string{})), "revision_conflict")
	for seq := 1; seq <= 2; seq++ {
		id := fmt.Sprintf("event-%d", seq)
		event := object{"version": contractVersion, "kind": "event", "project_id": "project-daily", "event": "native.unknown", "event_id": id, "seq": seq, "occurred_at": nil,
			"recorded_at": "2026-01-02T10:00:00Z", "source": source{"native", "log:" + id}, "data": object{"execution_id": "run", "raw_ref": "log:" + id}}
		b, _ := json.Marshal(event)
		if _, err := s1.db.Exec("INSERT INTO events VALUES(?,?,?,?)", "project-daily", seq, id, string(b)); err != nil {
			t.Fatal(err)
		}
	}
	for after := 0; after <= 2; after++ {
		v := call(t, s2, payload(t, "page", "events.read", object{"project_id": "project-daily", "limit": 1, "after_seq": after}), "").Data
		if v["next_seq"] != float64(min(after+1, 2)) || v["has_more"] != (after == 0) || len(v["events"].([]any)) != min(1, 2-after) {
			t.Fatal(v)
		}
	}
	call(t, s2, payload(t, "bad-page", "events.read", object{"project_id": "project-daily", "limit": 1, "after_seq": 3}), "cursor_invalid")
	if v := call(t, s2, byID(t, "before-first-goal"), "").Data["through_seq"]; v != float64(2) {
		t.Fatal(v)
	}
}

func TestTrackedSharedMaterialSurvivesPolicyChangesAndReopen(t *testing.T) {
	ctx := context.Background()
	t.Setenv("GIT_ALLOW_PROTOCOL", "file")
	t.Setenv("GIT_CONFIG_GLOBAL", os.DevNull)
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	temp := t.TempDir()
	main := filepath.Join(temp, "原项目")
	if err := os.Mkdir(main, 0700); err != nil {
		t.Fatal(err)
	}
	git(t, main, "init", "-q")
	git(t, main, "commit", "--allow-empty", "-qm", "base")
	base := git(t, main, "rev-parse", "HEAD")
	bare := filepath.Join(temp, "隔离接收端.git")
	git(t, temp, "init", "--bare", "--quiet", bare)
	git(t, main, "push", "-q", bare, "HEAD:refs/heads/published")
	worktree := filepath.Join(temp, "工作树")
	git(t, main, "worktree", "add", "-q", "--detach", worktree)
	dir := filepath.Join(temp, "machine")
	s := openStore(t, dir, fixtureVerifier)
	initializeTeam(t, s)
	call(t, s, payload(t, "register-worktree", "project.create", projectInput("shared-proj", "project", []string{worktree})), "")
	g := makeGoal("objective", "fixed", "Preserve this original.")
	req(t, s, "put-original", "goal.record", object{"project_id": "shared-proj", "expected_revision": 0, "objective": g}, "")
	var digest string
	if err := s.db.QueryRow("SELECT digest FROM project_materials WHERE project_id='shared-proj' AND kind='objective' AND id=? AND revision=1", g.ID).Scan(&digest); err != nil {
		t.Fatal(err)
	}
	name := ".crew/crew-v1/shared/" + digest + ".json"
	for _, file := range []string{"local/run.json", "shared/.pending-draft", "shared/" + strings.Repeat("a", 64) + ".json"} {
		if err := os.WriteFile(filepath.Join(main, ".crew", "crew-v1", file), []byte("local fixture"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	policy := func(store *Store, want bool) {
		t.Helper()
		if err := store.WithProjectGitPolicy(ctx, "shared-proj", func(actual bool, docs map[string]string) error {
			if actual != want || (want && docs[name] != digest) || (!want && len(docs) != 0) {
				t.Fatalf("Git effect saw upload=%v documents=%v; want %v", actual, docs, want)
			}
			return nil
		}); err != nil {
			t.Fatal(err)
		}
	}
	policy(s, false)
	git(t, main, "add", "--all")
	if staged := git(t, main, "diff", "--cached", "--name-only"); staged != "" {
		t.Fatal("default staged project material", staged)
	}
	set := func(store *Store, key string, before, after bool) {
		req(t, store, key, "settings.update", object{"expected_settings": settings{"wait", before}, "settings": settings{"wait", after}}, "")
	}
	set(s, "allow", false, true)
	policy(s, true)
	if git(t, main, "rev-parse", "HEAD") != base || git(t, bare, "rev-parse", "refs/heads/published") != base || git(t, main, "diff", "--cached", "--name-only") != "" {
		t.Fatal("enabling upload staged, committed, or pushed changes")
	}
	git(t, main, "add", "--all")
	if staged := git(t, main, "diff", "--cached", "--name-only"); staged != name {
		t.Fatal("ordinary Git staging did not select exactly the registered document", staged)
	}
	git(t, main, "commit", "-qm", "publish approved project material")
	git(t, main, "push", "-q", bare, "HEAD:refs/heads/published")
	published := git(t, bare, "rev-parse", "refs/heads/published")
	if files := git(t, bare, "ls-tree", "-r", "--name-only", published); files != name {
		t.Fatal("unexpected material reached local bare repository", files)
	}
	tracked := git(t, main, "rev-parse", "HEAD:"+name)
	set(s, "disable", true, false)
	git(t, worktree, "switch", "--detach", published)
	if err := os.WriteFile(filepath.Join(worktree, name), []byte("edited tracked copy"), 0600); err != nil {
		t.Fatal(err)
	}
	if git(t, worktree, "diff", "--name-only") != name {
		t.Fatal("lost tracked modification")
	}
	nextGoal := g
	nextGoal.Revision++
	nextGoal.Original = "New local revision after closing upload"
	req(t, s, "local-revision", "goal.record", object{"project_id": "shared-proj", "expected_revision": 1, "objective": nextGoal}, "")
	git(t, main, "add", "--all")
	if git(t, main, "diff", "--cached", "--name-only") != "" || git(t, main, "rev-parse", "HEAD") != published || git(t, bare, "rev-parse", "refs/heads/published") != published {
		t.Fatal("closing upload staged a new revision or changed history")
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	reopened := openStore(t, dir, nil)
	policy(reopened, false)
	if git(t, main, "ls-files", "--", name) != name || git(t, main, "rev-parse", "HEAD:"+name) != tracked {
		t.Fatal("tracked project history changed")
	}
	view := req(t, reopened, "read-original", "project.read", object{"project_id": "shared-proj"}, "").Data
	goals := view["objectives"].([]any)
	if view["project"].(object)["material_root"] != materialRoot(canonical(t, main)) || len(goals) != 2 || goals[0].(object)["original"] != g.Original || goals[1].(object)["original"] != nextGoal.Original {
		t.Fatal(view)
	}
	set(reopened, "allow-again", false, true)
	policy(reopened, true)
}
