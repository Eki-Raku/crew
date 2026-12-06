package execution

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"crew.local/runtime/quota"
)

const (
	antigravityModelsTTL          = 10 * time.Minute
	antigravityModelsRefreshFloor = 30 * time.Second
	// Leave time for the runner to stop and reap the command's process tree.
	antigravityModelsTimeout = 19 * time.Second
)

type AntigravityModel struct {
	Slug, Label, Effort string
}

type AntigravityModelSample struct {
	Models    []AntigravityModel
	FetchedAt time.Time
	Reason    string
}

// AntigravityModelCatalog keeps the last sample for the lifetime of the host.
type AntigravityModelCatalog struct {
	mu       sync.Mutex
	cached   AntigravityModelSample
	cachedAt time.Time
	lastRun  time.Time
}

func (c *AntigravityModelCatalog) Read(ctx context.Context, home string, refresh bool, resolve func(context.Context) (string, error), runner quota.CommandRunner) AntigravityModelSample {
	// Concurrent callers wait for the same sample before reevaluating the cache.
	c.mu.Lock()
	defer c.mu.Unlock()
	fresh := !refresh && time.Since(c.cachedAt) < antigravityModelsTTL
	if !fresh && time.Since(c.lastRun) >= antigravityModelsRefreshFloor {
		c.cached = c.sample(ctx, home, resolve, runner)
		c.cachedAt = time.Now()
	}
	sample := c.cached
	sample.Models = slices.Clone(sample.Models)
	return sample
}

func (c *AntigravityModelCatalog) sample(ctx context.Context, home string, resolve func(context.Context) (string, error), runner quota.CommandRunner) AntigravityModelSample {
	ctx, cancel := context.WithTimeout(ctx, antigravityModelsTimeout)
	defer cancel()
	program, err := resolve(ctx)
	if errors.Is(ctx.Err(), context.DeadlineExceeded) || errors.Is(err, context.DeadlineExceeded) {
		return AntigravityModelSample{Reason: "timeout"}
	}
	if err != nil || program == "" {
		return AntigravityModelSample{Reason: "cli_missing"}
	}
	if ctx.Err() != nil {
		return AntigravityModelSample{Reason: "command_failed"}
	}

	command := quota.AntigravityModelsCommand(home, program)
	c.lastRun = time.Now()
	raw, err := runner.Run(ctx, command)
	defer clear(raw)
	switch {
	case errors.Is(ctx.Err(), context.DeadlineExceeded) || errors.Is(err, context.DeadlineExceeded):
		return AntigravityModelSample{Reason: "timeout"}
	case errors.Is(err, os.ErrNotExist) || errors.Is(err, exec.ErrNotFound):
		return AntigravityModelSample{Reason: "cli_missing"}
	case ctx.Err() != nil || err != nil || len(raw) > quotaOutputLimit:
		return AntigravityModelSample{Reason: "command_failed"}
	}
	models := parseAntigravityModels(raw)
	if len(models) == 0 {
		return AntigravityModelSample{Reason: "parse_failed"}
	}
	return AntigravityModelSample{Models: models, FetchedAt: time.Now().UTC()}
}

var antigravityModelSlug = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{0,79}$`)

func parseAntigravityModels(raw []byte) []AntigravityModel {
	var models []AntigravityModel
	seen := map[string]bool{}
	for line := range strings.SplitSeq(string(raw), "\n") {
		slug, label, ok := strings.Cut(line, "\t")
		label = strings.TrimSpace(label)
		if !ok || !antigravityModelSlug.MatchString(slug) || label == "" || !utf8.ValidString(label) || seen[slug] {
			continue
		}
		model := AntigravityModel{Slug: strings.Clone(slug), Label: strings.Clone(label)}
		if dash := strings.LastIndexByte(model.Slug, '-'); dash >= 0 {
			effort := model.Slug[dash+1:]
			switch effort {
			case "low", "medium", "high", "xhigh":
				model.Effort = effort
			}
		}
		models = append(models, model)
		seen[model.Slug] = true
	}
	return models
}
