package execution

import (
	"context"
	"errors"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"crew.local/runtime/quota"
)

type modelFixtureRunner func(context.Context, quota.Command) ([]byte, error)

func (f modelFixtureRunner) Run(ctx context.Context, cmd quota.Command) ([]byte, error) {
	return f(ctx, cmd)
}

func modelFixtureHome(t *testing.T) string {
	t.Helper()
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("CODEX_HOME", home)
	t.Setenv("CREW_QUOTA_KEYCHAIN", "off")
	t.Setenv("CREW_AGY_CONFIG_DIR", "")
	t.Setenv("ANTIGRAVITY_HOME", "")
	return home
}

func TestAntigravityModelCatalogParsesCLIListing(t *testing.T) {
	home := modelFixtureHome(t)
	t.Setenv("OPENAI_API_KEY", "fixture-env-value")
	program := filepath.Join(home, "fixture-agy")
	resolve := func(context.Context) (string, error) { return program, nil }
	runner := modelFixtureRunner(func(ctx context.Context, cmd quota.Command) ([]byte, error) {
		deadline, ok := ctx.Deadline()
		if !ok || time.Until(deadline) > 20*time.Second {
			t.Error("CLI query lacks a bounded deadline")
		}
		if cmd.Program != program || !filepath.IsAbs(cmd.Dir) || !cmd.Capture || !slices.Equal(cmd.Args, []string{"models"}) {
			t.Error("unexpected model command")
		}
		if !slices.Contains(cmd.Env, "HOME="+home) || !slices.Contains(cmd.Env, "AGY_CLI_DISABLE_AUTO_UPDATE=true") ||
			slices.ContainsFunc(cmd.Env, func(env string) bool { return strings.HasPrefix(env, "OPENAI_API_KEY=") }) {
			t.Error("model command environment is not sanitized")
		}
		return []byte("Fetching available models...\r\n\n" +
			"gemini-4-hydrogen-medium\tGemini 4 Hydrogen (Medium)\r\n" +
			"noise without a tab\nINVALID\tBad slug\n../path\tBad slug\n" +
			strings.Repeat("a", 81) + "\tToo long\n" +
			"gemini-4-hydrogen-medium\tDuplicate label\n" +
			"gemini-4-neon-high\tGemini 4 Neon (High)\n" +
			"gemini-pro-orchestrator-neon\tOrchestrator (Neon)\n" +
			"claude-opus-5-5-low\tClaude Opus 5.5 (Low)\n" +
			"fixture-xhigh\tFixture XHigh\nmissing-label\t \n"), nil
	})
	var catalog AntigravityModelCatalog
	got := catalog.Read(t.Context(), home, false, resolve, runner)
	want := []AntigravityModel{
		{Slug: "gemini-4-hydrogen-medium", Label: "Gemini 4 Hydrogen (Medium)", Effort: "medium"},
		{Slug: "gemini-4-neon-high", Label: "Gemini 4 Neon (High)", Effort: "high"},
		{Slug: "gemini-pro-orchestrator-neon", Label: "Orchestrator (Neon)"},
		{Slug: "claude-opus-5-5-low", Label: "Claude Opus 5.5 (Low)", Effort: "low"},
		{Slug: "fixture-xhigh", Label: "Fixture XHigh", Effort: "xhigh"},
	}
	if got.Reason != "" || got.FetchedAt.IsZero() || !slices.Equal(got.Models, want) {
		t.Fatal("catalog did not preserve the expected CLI models, order, and effort suffixes")
	}
}

func TestAntigravityModelCatalogFailures(t *testing.T) {
	home := modelFixtureHome(t)
	for _, tc := range []struct {
		name, reason string
		resolveErr   error
		run          modelFixtureRunner
	}{
		{name: "not installed", reason: "cli_missing", resolveErr: exec.ErrNotFound},
		{name: "removed before start", reason: "cli_missing", run: func(context.Context, quota.Command) ([]byte, error) {
			return nil, exec.ErrNotFound
		}},
		{name: "timeout", reason: "timeout", run: func(ctx context.Context, _ quota.Command) ([]byte, error) {
			<-ctx.Done()
			return nil, ctx.Err()
		}},
		{name: "failed", reason: "command_failed", run: func(context.Context, quota.Command) ([]byte, error) {
			return []byte("fixture\tPartial output"), errors.New("failed")
		}},
		{name: "oversized", reason: "command_failed", run: func(context.Context, quota.Command) ([]byte, error) {
			return make([]byte, quotaOutputLimit+1), nil
		}},
		{name: "empty listing", reason: "parse_failed", run: func(context.Context, quota.Command) ([]byte, error) {
			return []byte("Fetching available models...\n"), nil
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				resolve := func(context.Context) (string, error) {
					return filepath.Join(home, "fixture-agy"), tc.resolveErr
				}
				var catalog AntigravityModelCatalog
				start := time.Now()
				got := catalog.Read(t.Context(), home, false, resolve, tc.run)
				if got.Reason != tc.reason || !got.FetchedAt.IsZero() || len(got.Models) != 0 || time.Since(start) > 20*time.Second {
					t.Fatalf("unexpected failure result: reason=%q fetched=%v models=%d", got.Reason, got.FetchedAt, len(got.Models))
				}
			})
		})
	}
}

func TestAntigravityModelCatalogCacheAndRefreshFloor(t *testing.T) {
	home := modelFixtureHome(t)
	synctest.Test(t, func(t *testing.T) {
		var catalog AntigravityModelCatalog
		resolve := func(context.Context) (string, error) { return filepath.Join(home, "fixture-agy"), nil }
		runs := 0
		runner := modelFixtureRunner(func(context.Context, quota.Command) ([]byte, error) {
			runs++
			return []byte("fixture-model\tFixture Model\n"), nil
		})
		read := func(refresh bool) AntigravityModelSample {
			return catalog.Read(t.Context(), home, refresh, resolve, runner)
		}

		first := read(false)
		time.Sleep(29 * time.Second)
		if got := read(true); runs != 1 || !got.FetchedAt.Equal(first.FetchedAt) {
			t.Fatal("refresh inside floor did not reuse the sample")
		}
		time.Sleep(time.Second)
		second := read(true)
		if runs != 2 || !second.FetchedAt.After(first.FetchedAt) {
			t.Fatal("refresh at floor did not take a new sample")
		}
		time.Sleep(10*time.Minute - time.Second)
		if got := read(false); runs != 2 || !got.FetchedAt.Equal(second.FetchedAt) {
			t.Fatal("read inside TTL did not reuse the sample")
		}
		time.Sleep(time.Second)
		if got := read(false); runs != 3 || !got.FetchedAt.After(second.FetchedAt) {
			t.Fatal("read at TTL did not take a new sample")
		}
	})
}

func TestAntigravityModelCatalogCoalescesConcurrentEditors(t *testing.T) {
	home := modelFixtureHome(t)
	var catalog AntigravityModelCatalog
	resolve := func(context.Context) (string, error) { return filepath.Join(home, "fixture-agy"), nil }
	started := make(chan struct{})
	release := make(chan struct{})
	var runs atomic.Int32
	runner := modelFixtureRunner(func(context.Context, quota.Command) ([]byte, error) {
		if runs.Add(1) == 1 {
			close(started)
		}
		<-release
		return []byte("fixture-model\tFixture Model\n"), nil
	})
	var wg sync.WaitGroup
	ready := make(chan struct{})
	read := func(refresh bool) {
		ready <- struct{}{}
		got := catalog.Read(t.Context(), home, refresh, resolve, runner)
		if got.Reason != "" || len(got.Models) != 1 || got.Models[0].Slug != "fixture-model" {
			t.Error("concurrent editor did not receive the catalog")
		}
	}
	wg.Go(func() { read(false) })
	<-ready
	<-started
	for i := 0; i < 12; i++ {
		wg.Go(func() { read(i%2 == 0) })
		<-ready
	}
	close(release)
	wg.Wait()
	if runs.Load() != 1 {
		t.Fatalf("concurrent editors ran the CLI %d times", runs.Load())
	}
}
