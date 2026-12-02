package main

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"sync"

	"crew.local/runtime/domain"
	"crew.local/runtime/execution"
	wruntime "github.com/wailsapp/wails/v2/pkg/runtime"
)

type organization struct {
	mu        sync.Mutex
	store     *domain.Store
	root      string
	candidate *verifiedBinding
}

func machineRoot() (string, error) {
	if path := os.Getenv("CREW_DESKTOP_DATA_DIR"); path != "" {
		if !filepath.IsAbs(path) {
			return "", errors.New("CREW_DESKTOP_DATA_DIR 必须为绝对路径")
		}
		return path, nil
	}
	base, err := os.UserConfigDir()
	return filepath.Join(base, "Crew", "workbench"), err
}

func (d *Desktop) domainStore() (*domain.Store, error) {
	o := &d.org
	if o.store != nil {
		return o.store, nil
	}
	root, err := machineRoot()
	if err != nil {
		return nil, err
	}
	o.root = filepath.Join(root, "organization")
	st, err := domain.OpenWithVerifier(o.root, d.verifyChannel)
	if err == nil {
		o.store = st
	}
	return st, err
}

func (d *Desktop) route(id, app string) (execution.Channel, error) {
	for _, a := range d.ScanApplications() {
		if a.ID == app && a.Kind == "local_cli" && a.Status == "detected" {
			return execution.Channel{ID: id, AppID: app, Enabled: true, ProviderScope: "os-profile:" + app + "-default", Kind: "subscription", CredentialRef: "os-profile:" + app + "-default", Executable: a.Path}, nil
		}
	}
	return execution.Channel{}, errors.New("未发现可核验的本机渠道")
}

func (d *Desktop) verifyChannel(ctx context.Context, req domain.ChannelProbeRequest) (domain.ChannelProbeResult, error) {
	var result domain.ChannelProbeResult
	if req.CredentialRef != "os-profile:"+req.AppID+"-default" || req.Kind != "subscription" {
		return result, errors.New("当前仅支持核验本机订阅登录")
	}
	channel, err := d.route(req.ChannelID, req.AppID)
	if err != nil {
		return result, err
	}
	before, err := identifyNative(req.AppID, channel.Executable)
	if err != nil {
		return result, err
	}
	probe, err := execution.ProbeChannel(ctx, channel)
	if err != nil {
		return result, err
	}
	after, err := identifyNative(req.AppID, channel.Executable)
	if err != nil || before != after {
		return result, verifyAgain
	}
	d.pathsMu.Lock()
	selected := d.paths[req.AppID] == before.Path
	d.pathsMu.Unlock()
	d.org.candidate = &verifiedBinding{App: req.AppID, Channel: req.ChannelID, Identity: before, Models: probe.Models, Selected: selected}
	return domain.ChannelProbeResult{Connection: probe.Connection, AuthMethod: probe.AuthMethod, Models: probe.Models}, nil
}

// CallOrganization forwards only the organization commands offered by this UI.
func (d *Desktop) CallOrganization(request string) (string, error) {
	var header struct {
		Op string `json:"op"`
	}
	if err := json.Unmarshal([]byte(request), &header); err != nil {
		return "", err
	}
	switch header.Op {
	case "workspace.read", "channel.connect", "controller.create", "project.create", "employee.hire":
	default:
		return "", errors.New("未知的组织操作")
	}
	d.org.mu.Lock()
	defer d.org.mu.Unlock()
	s, err := d.domainStore()
	if err != nil {
		return "", err
	}
	d.org.candidate = nil
	response, err := s.Call(d.ctx, json.RawMessage(request))
	if header.Op == "channel.connect" && err == nil && d.org.candidate != nil {
		var ack struct {
			OK bool `json:"ok"`
		}
		if json.Unmarshal(response, &ack) == nil && ack.OK {
			root, e := machineRoot()
			if e != nil {
				return "", e
			}
			if e = writeJSON(bindingFile(root, d.org.candidate.Channel), d.org.candidate); e != nil {
				return "", e
			}
		}
	}
	return string(response), err
}

func (d *Desktop) PickProjectDirectory() (string, error) {
	return wruntime.OpenDirectoryDialog(d.ctx, wruntime.OpenDialogOptions{Title: "选择项目文件夹"})
}

func (d *Desktop) shutdown(_ context.Context) {
	d.org.mu.Lock()
	defer d.org.mu.Unlock()
	if d.org.store != nil {
		d.org.store.Close()
	}
}

func (d *Desktop) ReadSetupDraft() (string, error) {
	root, err := machineRoot()
	if err != nil {
		return "", err
	}
	b, err := os.ReadFile(filepath.Join(root, "setup-draft.json"))
	if errors.Is(err, os.ErrNotExist) {
		return "{}", nil
	}
	return string(b), err
}
func (d *Desktop) SaveSetupDraft(raw string) error {
	root, err := machineRoot()
	if err != nil {
		return err
	}
	if len(raw) > 1<<20 || !json.Valid([]byte(raw)) {
		return errors.New("无法保存配置草稿")
	}
	return writeJSON(filepath.Join(root, "setup-draft.json"), json.RawMessage(raw))
}

// Reverify an existing desktop binding without changing its organization identity.
func (d *Desktop) ReverifyChannel(id string) error {
	ws, err := d.workspace()
	if err != nil {
		return err
	}
	for _, c := range ws.Channels {
		if c.ID != id || !c.Enabled {
			continue
		}
		d.org.mu.Lock()
		defer d.org.mu.Unlock()
		d.org.candidate = nil
		_, err = d.verifyChannel(d.ctx, domain.ChannelProbeRequest{ChannelID: id, AppID: c.App, Kind: "subscription", CredentialRef: "os-profile:" + c.App + "-default"})
		if err != nil {
			return err
		}
		root, err := machineRoot()
		if err != nil {
			return err
		}
		return writeJSON(bindingFile(root, id), d.org.candidate)
	}
	return errors.New("没有可重新核实的已启用渠道")
}
