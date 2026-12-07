package mvp

import (
	"context"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"crew.local/desktop/internal/telemetry"
	"crew.local/runtime/domain"
	"crew.local/runtime/execution"
)

const (
	codexModelCacheSource   = "Codex 供应商模型缓存（models_cache.json）"
	antigravityModelsSource = "Antigravity CLI（agy models）"
)

type mvpModelCandidate struct {
	Slug          string   `json:"slug"`
	Label         string   `json:"label"`
	Description   string   `json:"description,omitempty"`
	Efforts       []string `json:"efforts,omitempty"`
	DefaultEffort string   `json:"default_effort,omitempty"`
}

type mvpChannelModelCatalog struct {
	ChannelID   string              `json:"channel_id"`
	Status      string              `json:"status"`
	Reason      string              `json:"reason,omitempty"`
	SourceLabel string              `json:"source_label"`
	FetchedAt   string              `json:"fetched_at,omitempty"`
	Models      []mvpModelCandidate `json:"models"`
}

var antigravityModelCatalog execution.AntigravityModelCatalog

func (d *Service) mvpChannelModels(req domain.MVPRequest) domain.MVPReply {
	var data map[string]json.RawMessage
	var channel string
	if json.Unmarshal(req.Data, &data) != nil ||
		json.Unmarshal(data["channel_id"], &channel) != nil || strings.TrimSpace(channel) == "" {
		return domain.MVPFailure("invalid_request", "请选择有效的本机渠道。")
	}
	refresh := false
	switch string(data["refresh"]) {
	case "", "false":
	case "true":
		refresh = true
	default:
		return domain.MVPFailure("invalid_request", "刷新参数必须为布尔值。")
	}

	catalog := mvpChannelModelCatalog{ChannelID: channel, Status: "unavailable", Models: []mvpModelCandidate{}}
	switch channel {
	case "codex":
		catalog.SourceLabel = codexModelCacheSource
		snapshot, reason := readCodexModelCache(mvpCodexModelCachePath())
		catalog.Reason = reason
		if reason == "" {
			catalog.Status = "known"
			catalog.FetchedAt = snapshot.FetchedAt
			catalog.Models = snapshot.candidates()
		}
	case "antigravity":
		catalog.SourceLabel = antigravityModelsSource
		home, err := os.UserHomeDir()
		if err != nil || !filepath.IsAbs(home) {
			catalog.Reason = "cli_missing"
			break
		}
		sample := antigravityModelCatalog.Read(d.ctx, home, refresh, func(ctx context.Context) (string, error) {
			return telemetry.QuotaExecutable(ctx, home, "antigravity", d.applications.SelectedPath("antigravity"))
		}, execution.QuotaCommandRunner{})
		catalog.Reason = sample.Reason
		if sample.Reason == "" {
			catalog.Status = "known"
			catalog.FetchedAt = sample.FetchedAt.Format(time.RFC3339)
			for _, item := range sample.Models {
				model := mvpModelCandidate{Slug: item.Slug, Label: item.Label}
				if item.Effort != "" {
					model.Efforts = []string{item.Effort}
				}
				catalog.Models = append(catalog.Models, model)
			}
		}
	default:
		catalog.SourceLabel, catalog.Reason = "无模型候选来源", "unsupported"
	}
	return domain.MVPReply{OK: true, Data: catalog}
}

type codexModelCache struct {
	FetchedAt string `json:"fetched_at"`
	Models    []struct {
		Slug            string `json:"slug"`
		DisplayName     string `json:"display_name"`
		Description     string `json:"description"`
		Visibility      string `json:"visibility"`
		Priority        int    `json:"priority"`
		DefaultEffort   string `json:"default_reasoning_level"`
		SupportedLevels []struct {
			Effort string `json:"effort"`
		} `json:"supported_reasoning_levels"`
	} `json:"models"`
}

func readCodexModelCache(path string) (codexModelCache, string) {
	const limit = 4 << 20
	var snapshot codexModelCache
	stat, err := os.Lstat(path)
	if err != nil {
		return snapshot, "no_cache"
	}
	if !stat.Mode().IsRegular() || stat.Size() > limit {
		return snapshot, "invalid_cache"
	}
	f, err := os.Open(path)
	if err != nil {
		return snapshot, "no_cache"
	}
	defer f.Close()
	current, err := f.Stat()
	if err != nil || !os.SameFile(stat, current) {
		return snapshot, "invalid_cache"
	}
	body, err := io.ReadAll(io.LimitReader(f, limit+1))
	if err != nil {
		return snapshot, "no_cache"
	}
	if len(body) > limit || json.Unmarshal(body, &snapshot) != nil || snapshot.Models == nil {
		return codexModelCache{}, "invalid_cache"
	}
	return snapshot, ""
}

func (snapshot codexModelCache) candidates() []mvpModelCandidate {
	sort.SliceStable(snapshot.Models, func(i, j int) bool {
		return snapshot.Models[i].Priority < snapshot.Models[j].Priority
	})
	models := []mvpModelCandidate{}
	for _, item := range snapshot.Models {
		if item.Visibility != "list" || strings.TrimSpace(item.Slug) == "" {
			continue
		}
		label := item.DisplayName
		if strings.TrimSpace(label) == "" {
			label = item.Slug
		}
		model := mvpModelCandidate{Slug: item.Slug, Label: label, Description: item.Description, DefaultEffort: item.DefaultEffort}
		for _, level := range item.SupportedLevels {
			if level.Effort != "" {
				model.Efforts = append(model.Efforts, level.Effort)
			}
		}
		models = append(models, model)
	}
	return models
}
