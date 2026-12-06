package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"testing"

	"crew.local/runtime/domain"
)

func TestCodexDefaultModelReadsTopLevelKeyOnly(t *testing.T) {
	for _, c := range []struct{ name, config, want string }{
		{"double", "# comment\nmodel_provider = \"openai\"\nmodel = \"gpt-6-astra\"\n[profiles.x]\nmodel = \"other\"\n", "gpt-6-astra"},
		{"single", "model='gpt-5.5' # trailing\n", "gpt-5.5"},
		{"indented", "   model   =   \"m-1\"   \n", "m-1"},
		{"section-only", "[profiles.fast]\nmodel = \"fast\"\n", ""},
		{"after-section", "approval_policy = \"never\"\n[mcp_servers.a]\nmodel = \"no\"\n", ""},
		{"provider-only", "model_provider = \"openai\"\nmodel_reasoning_effort = \"high\"\n", ""},
		{"empty-value", "model = \"\"\n", ""},
		{"unquoted", "model = gpt\n", ""},
	} {
		t.Run(c.name, func(t *testing.T) {
			home := t.TempDir()
			if err := os.WriteFile(filepath.Join(home, "config.toml"), []byte(c.config), 0600); err != nil {
				t.Fatal(err)
			}
			if got := codexDefaultModel(home); got != c.want {
				t.Fatalf("got %q, want %q", got, c.want)
			}
		})
	}
	if codexDefaultModel(t.TempDir()) != "" || codexDefaultModel("") != "" || codexDefaultModel("relative/home") != "" {
		t.Fatal("missing or relative Codex home must give no default model")
	}
}

func TestWorkspaceReadCarriesChannelDefaultModel(t *testing.T) {
	codexHome := t.TempDir()
	t.Setenv("HOME", t.TempDir())
	t.Setenv("PATH", t.TempDir())
	t.Setenv("CODEX_HOME", codexHome)
	t.Setenv("CREW_DESKTOP_DATA_DIR", t.TempDir())
	d := &Desktop{ctx: t.Context()}
	defer d.shutdown(t.Context())
	seq := 0
	call := func(op string, data map[string]any) map[string]any {
		t.Helper()
		args, _ := json.Marshal(data)
		seq++
		request, _ := json.Marshal(domain.MVPRequest{Op: op, ID: fmt.Sprintf("req-%d", seq), Data: args})
		raw, err := d.CallMVP(string(request))
		var reply domain.MVPReply
		if err != nil || json.Unmarshal([]byte(raw), &reply) != nil || !reply.OK {
			t.Fatalf("%s: %s %v", op, raw, err)
		}
		return reply.Data.(map[string]any)
	}
	channels := func() map[string]map[string]any {
		out := map[string]map[string]any{}
		for _, c := range call("workspace.read", map[string]any{})["channels"].([]any) {
			ch := c.(map[string]any)
			out[ch["id"].(string)] = ch
		}
		return out
	}
	call("channel.add", map[string]any{"app_id": "codex"})
	call("channel.add", map[string]any{"app_id": "antigravity"})
	got := channels()
	if _, ok := got["codex"]["default_model"]; ok || len(got) != 2 {
		t.Fatalf("no config.toml: codex must have no default model: %v", got)
	}
	if err := os.WriteFile(filepath.Join(codexHome, "config.toml"), []byte("model = \"gpt-6-astra\"\n"), 0600); err != nil {
		t.Fatal(err)
	}
	got = channels()
	if got["codex"]["default_model"] != "gpt-6-astra" {
		t.Fatalf("codex default model: %v", got["codex"])
	}
	if _, ok := got["antigravity"]["default_model"]; ok {
		t.Fatalf("antigravity default model is unknown and must be absent: %v", got["antigravity"])
	}
	project := call("project.create", map[string]any{"name": "默认模型", "directory": t.TempDir()})["project_id"]
	for _, c := range call("project.read", map[string]any{"project_id": project})["channels"].([]any) {
		ch := c.(map[string]any)
		if want := map[string]any{"codex": "gpt-6-astra"}[ch["id"].(string)]; ch["default_model"] != want {
			t.Fatalf("project.read channel %v default model %v, want %v", ch["id"], ch["default_model"], want)
		}
	}
}
