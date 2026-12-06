package main

import (
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"

	"crew.local/runtime/domain"
	"crew.local/runtime/quota"
)

type mvpModelInfo struct {
	Status    string `json:"status"`
	Slug      string `json:"slug,omitempty"`
	Text      string `json:"description,omitempty"`
	Source    string `json:"source,omitempty"`
	SourceURL string `json:"source_url,omitempty"`
	SampledAt string `json:"fetched_at,omitempty"`
}

type mvpQuotaWindow struct {
	Group     string  `json:"group"`
	Label     string  `json:"label"`
	Name      string  `json:"window"`
	Remaining float64 `json:"remaining_fraction"`
	Reset     string  `json:"reset_time,omitempty"`
}

type mvpQuotaInfo struct {
	Status    string           `json:"status"`
	Group     string           `json:"group,omitempty"`
	Source    string           `json:"source,omitempty"`
	SampledAt *time.Time       `json:"sampled_at,omitempty"`
	Windows   []mvpQuotaWindow `json:"windows,omitempty"`
}

func (d *Desktop) mvpChannelDetails(req domain.MVPRequest) (domain.MVPReply, error) {
	var a struct {
		Project string `json:"project_id"`
		Channel string `json:"channel_id"`
		Model   string `json:"model"`
		Refresh bool   `json:"refresh"`
	}
	if json.Unmarshal(req.Data, &a) != nil || (a.Channel != "codex" && a.Channel != "antigravity") {
		return domain.MVPFailure("invalid_request", "请选择有效项目和本机订阅渠道。"), nil
	}
	d.org.mu.Lock()
	store, err := d.domainStore()
	if err != nil {
		d.org.mu.Unlock()
		return domain.MVPReply{}, err
	}
	_, err = store.MVPProjectDirectory(d.ctx, a.Project)
	d.org.mu.Unlock()
	if err != nil {
		return domain.MVPFailure("directory_unavailable", "找不到已登记的项目目录。"), nil
	}
	model := mvpModelInfo{Status: "unknown", Slug: a.Model}
	quota := mvpQuotaInfo{Status: "unknown"}
	switch a.Channel {
	case "codex":
		if path := mvpCodexModelCachePath(); path != "" && a.Model != "" {
			model = codexCachedModel(path, a.Model)
		}
	case "antigravity":
		model = antigravityDocumentedModel(a.Model)
		var problem *domain.MVPProblem
		quota, problem = d.mvpAntigravityQuota(a.Project, a.Model, a.Refresh)
		if problem != nil {
			return domain.MVPReply{Error: problem}, nil
		}
	}
	return domain.MVPReply{OK: true, Data: map[string]any{"model": model, "quota": quota}}, nil
}

func mvpCodexModelCachePath() string {
	home := os.Getenv("CODEX_HOME")
	if home == "" {
		if userHome, err := os.UserHomeDir(); err == nil {
			home = filepath.Join(userHome, ".codex")
		}
	}
	if !filepath.IsAbs(home) {
		return ""
	}
	return filepath.Join(home, "models_cache.json")
}

func (d *Desktop) mvpRefreshChannels(req domain.MVPRequest) (domain.MVPReply, error) {
	var a struct {
		Project string `json:"project_id"`
		Channel string `json:"channel_id"`
	}
	if json.Unmarshal(req.Data, &a) != nil || (a.Channel != "" && a.Channel != "codex" && a.Channel != "antigravity") {
		return domain.MVPFailure("invalid_request", "请选择有效项目和本机订阅渠道。"), nil
	}
	d.org.mu.Lock()
	store, err := d.domainStore()
	if err != nil {
		d.org.mu.Unlock()
		return domain.MVPReply{}, err
	}
	_, err = store.MVPProjectDirectory(d.ctx, a.Project)
	d.org.mu.Unlock()
	if err != nil {
		return domain.MVPFailure("directory_unavailable", "找不到已登记的项目目录。"), nil
	}
	if a.Channel != "codex" {
		if _, problem := d.mvpAntigravityQuota(a.Project, "", true); problem != nil {
			return domain.MVPReply{Error: problem}, nil
		}
	}
	reply, err := store.CallMVP(d.ctx, domain.MVPRequest{Op: "project.read", Data: req.Data}, nil)
	if err == nil && reply.OK {
		d.mvpProjectChannelDetails(a.Project, reply.Data)
		if view, ok := reply.Data.(map[string]any); ok {
			reply.Data = map[string]any{"channels": view["channels"]}
		}
	}
	return reply, err
}

func (d *Desktop) mvpProjectChannelDetails(project string, data any) {
	view, ok := data.(map[string]any)
	if !ok {
		return
	}
	channels, _ := view["channels"].([]map[string]any)
	employees, _ := view["employees"].([]map[string]any)
	models := readCodexModelCache(mvpCodexModelCachePath())
	for _, channel := range channels {
		provider, _ := channel["id"].(string)
		if channel["id"] == "antigravity" {
			quota, _ := d.mvpAntigravityQuota(project, "", false)
			channel["quota"] = quota
		}
		seen := map[string]bool{}
		catalog := []mvpModelInfo{}
		for _, employee := range employees {
			model, _ := employee["model"].(string)
			if employee["channel_id"] != provider || seen[model] || model == "" {
				continue
			}
			seen[model] = true
			info := models[model]
			if provider == "antigravity" {
				info = antigravityDocumentedModel(model)
			}
			if info.Status == "known" {
				catalog = append(catalog, info)
				channel["source_label"] = info.Source
				channel["fetched_at"] = info.SampledAt
			}
		}
		if len(catalog) != 0 {
			channel["model_catalog"] = catalog
		}
	}
}

func antigravityDocumentedModel(slug string) mvpModelInfo {
	info := mvpModelInfo{Status: "unknown", Slug: slug}
	model := slug
	for _, effort := range []string{"-low", "-medium", "-high", "-xhigh"} {
		if base, found := strings.CutSuffix(slug, effort); found {
			model = base
			break
		}
	}
	switch model {
	case "gemini-4-hydrogen":
		info.Text = "适合快速的日常编码与维护，例如搭建脚手架、为明确的函数编写单元测试，或更新文档。"
	case "gemini-4-neon":
		info.Text = "适合每一步都需要深入推理的工作，例如复杂系统设计或排查细微的并发问题。"
	default:
		return info
	}
	info.Status, info.Source, info.SourceURL, info.SampledAt = "known", "Google Antigravity 官方模型说明",
		"https://antigravity.google/docs/models#when-to-use-orchestrator", "2026-12-04"
	return info
}

func codexCachedModel(path, slug string) mvpModelInfo {
	if info, ok := readCodexModelCache(path)[slug]; ok {
		return info
	}
	return mvpModelInfo{Status: "unknown", Slug: slug}
}

func readCodexModelCache(path string) map[string]mvpModelInfo {
	stat, err := os.Lstat(path)
	if err != nil || !stat.Mode().IsRegular() || stat.Size() > 4<<20 {
		return nil
	}
	f, err := os.Open(path)
	if err != nil {
		return nil
	}
	defer f.Close()
	current, err := f.Stat()
	if err != nil || !os.SameFile(stat, current) {
		return nil
	}
	var snapshot struct {
		Fetched string `json:"fetched_at"`
		Models  []struct {
			Slug string `json:"slug"`
			Text string `json:"description"`
		} `json:"models"`
	}
	if json.NewDecoder(io.LimitReader(f, 4<<20)).Decode(&snapshot) != nil {
		return nil
	}
	models := make(map[string]mvpModelInfo, len(snapshot.Models))
	for _, item := range snapshot.Models {
		text := strings.TrimSpace(item.Text)
		if item.Slug != "" && text != "" {
			models[item.Slug] = mvpModelInfo{Status: "known", Slug: item.Slug, Text: text,
				Source: "Codex 供应商模型缓存（models_cache.json）", SampledAt: snapshot.Fetched}
		}
	}
	return models
}

func (d *Desktop) mvpAntigravityQuota(project, model string, refresh bool) (mvpQuotaInfo, *domain.MVPProblem) {
	unknown := mvpQuotaInfo{Status: "unknown"}
	collector := d.org.quota.Load()
	if collector == nil {
		if refresh {
			return unknown, &domain.MVPProblem{Code: "quota_unavailable", Message: "额度采集器当前不可用。"}
		}
		return unknown, nil
	}
	var status domain.QuotaStatus
	var err error
	channel := project + ":antigravity"
	if refresh {
		status, err = collector.Refresh(d.ctx, project, channel)
	} else {
		status, err = collector.Status(d.ctx, project, channel)
	}
	if err != nil {
		if refresh {
			return unknown, &domain.MVPProblem{Code: "quota_unavailable", Message: "暂时无法读取 Antigravity 额度。"}
		}
		return unknown, nil
	}
	got := mvpCollectedQuota(status, model, time.Now())
	if refresh && got.Status == "unknown" {
		for _, state := range status.State {
			if state.Source != "agy-usage" || state.LastErrorCode == nil {
				continue
			}
			switch *state.LastErrorCode {
			case quota.CLIMissing:
				return got, &domain.MVPProblem{Code: "quota_cli_unavailable", Message: "找不到可执行的 Antigravity CLI，当前额度未知。"}
			case quota.ParseFailed:
				return got, &domain.MVPProblem{Code: "quota_invalid_reply", Message: "Antigravity CLI 未返回可用额度。"}
			case quota.RequestFailed:
				return got, &domain.MVPProblem{Code: "quota_command_failed", Message: "Antigravity CLI 额度命令未成功完成。"}
			}
		}
	}
	return got, nil
}

// Adapt collected display data to the existing channel inspector response.
func mvpCollectedQuota(status domain.QuotaStatus, model string, now time.Time) mvpQuotaInfo {
	out := mvpQuotaInfo{Status: "unknown"}
	switch {
	case strings.HasPrefix(model, "gemini-"):
		out.Group = "Gemini Models"
	case strings.HasPrefix(model, "claude-"), strings.HasPrefix(model, "gpt-"):
		out.Group = "Claude and GPT models"
	}
	for _, w := range status.Readings {
		if out.Group != "" && w.Group != out.Group {
			continue
		}
		reset := ""
		if w.ResetTime != nil {
			reset = *w.ResetTime
			if until, err := time.Parse(time.RFC3339Nano, reset); err == nil && !until.After(now) {
				continue
			}
		}
		label := w.Label
		if out.Group == "" && w.Group != "" {
			label = w.Group + " · " + label
		}
		out.Windows = append(out.Windows, mvpQuotaWindow{Group: w.Group, Label: label, Name: w.Window, Remaining: w.Remaining, Reset: reset})
		if at, err := time.Parse(time.RFC3339Nano, w.SampledAt); err == nil && (out.SampledAt == nil || at.After(*out.SampledAt)) {
			out.SampledAt = &at
			out.Source = w.Source
		}
	}
	if len(out.Windows) > 0 {
		out.Status = "sampled"
	}
	return out
}
