package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"testing"
	"time"
)

func modelCatalogDesktop(t *testing.T) *Desktop {
	t.Helper()
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	t.Setenv("CODEX_HOME", t.TempDir())
	t.Setenv("CREW_DESKTOP_DATA_DIR", t.TempDir())
	t.Setenv("CREW_QUOTA_KEYCHAIN", "off")
	return &Desktop{ctx: t.Context()}
}

func callChannelModels(t *testing.T, d *Desktop, data string) mvpMetadataReply {
	t.Helper()
	raw, err := d.CallMVP(`{"op":"channel.models","data":` + data + `}`)
	if err != nil {
		t.Fatal(err)
	}
	if d.org.store != nil {
		t.Fatal("model query opened the organization database")
	}
	var reply mvpMetadataReply
	if err := json.Unmarshal([]byte(raw), &reply); err != nil {
		t.Fatal(err)
	}
	return reply
}

func readChannelModels(t *testing.T, d *Desktop, data string) mvpChannelModelCatalog {
	t.Helper()
	reply := callChannelModels(t, d, data)
	var catalog mvpChannelModelCatalog
	if !reply.OK || reply.Error != nil || json.Unmarshal(reply.Data, &catalog) != nil || catalog.Models == nil {
		t.Fatal("expected a successful catalog envelope with a models array")
	}
	return catalog
}

func TestMVPChannelModelsReadsCodexCacheWithoutProjects(t *testing.T) {
	d := modelCatalogDesktop(t)
	path := filepath.Join(os.Getenv("CODEX_HOME"), "models_cache.json")
	const cache = `{"fetched_at":"2026-12-06T09:30:45Z","models":[
		{"slug":"fixture-later","visibility":"list","priority":10},
		{"slug":"fixture-hidden","visibility":"hide","priority":0,"description":"Configured hidden model"},
		{"slug":"fixture-primary","display_name":"Primary","description":"Vendor description","visibility":"list","priority":1,
		 "default_reasoning_level":"high","supported_reasoning_levels":[{"effort":"medium","description":"Medium"},{"effort":"high"},{"effort":"low"}]},
		{"slug":"fixture-tied","display_name":"Tied","visibility":"list","priority":1},
		{"slug":"fixture-legacy","description":"No visibility in older entries"}
	]}`
	if err := os.WriteFile(path, []byte(cache), 0600); err != nil {
		t.Fatal(err)
	}
	got := readChannelModels(t, d, `{"channel_id":"codex","project_id":"unregistered","refresh":true}`)
	want := mvpChannelModelCatalog{
		ChannelID: "codex", Status: "known", SourceLabel: codexModelCacheSource, FetchedAt: "2026-12-06T09:30:45Z",
		Models: []mvpModelCandidate{
			{Slug: "fixture-primary", Label: "Primary", Description: "Vendor description", Efforts: []string{"medium", "high", "low"}, DefaultEffort: "high"},
			{Slug: "fixture-tied", Label: "Tied"}, {Slug: "fixture-later", Label: "fixture-later"},
		},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatal("unexpected Codex candidates, metadata or priority order")
	}
	if got := codexCachedModel(path, "fixture-hidden"); got.Status != "known" {
		t.Fatal("existing model inspector lost its configured model description")
	}
}

func TestMVPChannelModelsRejectsUnusableCodexCache(t *testing.T) {
	for _, tc := range []struct {
		name, reason string
		prepare      func(string) error
	}{
		{name: "missing", reason: "no_cache"},
		{name: "invalid JSON", reason: "invalid_cache", prepare: func(path string) error {
			return os.WriteFile(path, []byte(`{"models":[}`), 0600)
		}},
		{name: "trailing data", reason: "invalid_cache", prepare: func(path string) error {
			return os.WriteFile(path, []byte(`{"models":[]} {}`), 0600)
		}},
		{name: "missing models", reason: "invalid_cache", prepare: func(path string) error {
			return os.WriteFile(path, []byte(`{}`), 0600)
		}},
		{name: "oversized", reason: "invalid_cache", prepare: func(path string) error {
			if err := os.WriteFile(path, nil, 0600); err != nil {
				return err
			}
			return os.Truncate(path, (4<<20)+1)
		}},
		{name: "directory", reason: "invalid_cache", prepare: func(path string) error {
			return os.Mkdir(path, 0700)
		}},
		{name: "symlink", reason: "invalid_cache", prepare: func(path string) error {
			target := filepath.Join(filepath.Dir(path), "ordinary.json")
			if err := os.WriteFile(target, []byte(`{"models":[]}`), 0600); err != nil {
				return err
			}
			return os.Symlink(target, path)
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			d := modelCatalogDesktop(t)
			path := filepath.Join(os.Getenv("CODEX_HOME"), "models_cache.json")
			if tc.prepare != nil {
				if err := tc.prepare(path); err != nil {
					if runtime.GOOS == "windows" && tc.name == "symlink" {
						t.Skip("symlink creation requires permission")
					}
					t.Fatal(err)
				}
			}
			got := readChannelModels(t, d, `{"channel_id":"codex"}`)
			if got.ChannelID != "codex" || got.Status != "unavailable" || got.Reason != tc.reason ||
				got.SourceLabel != codexModelCacheSource || len(got.Models) != 0 || got.FetchedAt != "" {
				t.Fatalf("unexpected cache failure: status=%q reason=%q", got.Status, got.Reason)
			}
		})
	}
}

func TestMVPChannelModelsUsesInstalledAntigravityCommandAndProcessCache(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("requires a fake shell executable")
	}
	d := modelCatalogDesktop(t)
	t.Setenv("CREW_AGY_CONFIG_DIR", "")
	t.Setenv("ANTIGRAVITY_HOME", "")
	path := filepath.Join(t.TempDir(), "agy")
	const script = `#!/bin/sh
test "$#" = 1 && test "$1" = models && test "$AGY_CLI_DISABLE_AUTO_UPDATE" = true || exit 2
if IFS= read -r ignored; then exit 3; fi
printf 'Fetching available models...\nfixture-medium\tFixture Medium\n'
`
	if err := os.WriteFile(path, []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	d.paths = map[string]string{"antigravity": path}
	first := readChannelModels(t, d, `{"channel_id":"antigravity"}`)
	if _, err := time.Parse(time.RFC3339, first.FetchedAt); err != nil {
		t.Fatal("model sample lacks an RFC3339 timestamp")
	}
	if first.ChannelID != "antigravity" || first.Status != "known" || first.Reason != "" ||
		first.SourceLabel != antigravityModelsSource || !reflect.DeepEqual(first.Models, []mvpModelCandidate{
		{Slug: "fixture-medium", Label: "Fixture Medium", Efforts: []string{"medium"}},
	}) {
		t.Fatal("desktop did not return the sampled model")
	}
	other := &Desktop{ctx: t.Context()}
	if got := readChannelModels(t, other, `{"channel_id":"antigravity","refresh":true}`); !reflect.DeepEqual(got, first) {
		t.Fatal("another Desktop did not reuse the process cache inside the refresh floor")
	}
}

func TestMVPChannelModelsUnsupportedAndInvalidRequests(t *testing.T) {
	d := modelCatalogDesktop(t)
	for _, channel := range []string{"claude", "unknown"} {
		got := readChannelModels(t, d, `{"channel_id":"`+channel+`"}`)
		if got.ChannelID != channel || got.Status != "unavailable" || got.Reason != "unsupported" ||
			got.SourceLabel == "" || len(got.Models) != 0 || got.FetchedAt != "" {
			t.Fatalf("unexpected response for %s", channel)
		}
	}
	for _, data := range []string{`{}`, `null`, `[]`, `{"channel_id":123}`, `{"channel_id":" "}`,
		`{"channel_id":"codex","refresh":null}`, `{"channel_id":"codex","refresh":"true"}`, `{`} {
		if reply := callChannelModels(t, d, data); reply.OK || reply.Error == nil ||
			reply.Error.Code != "invalid_request" || reply.Data != nil {
			t.Fatalf("malformed request accepted: %s", data)
		}
	}
}
