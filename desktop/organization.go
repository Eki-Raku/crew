package main

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"sync/atomic"
	"time"

	"crew.local/runtime/domain"
	"crew.local/runtime/execution"
	"crew.local/runtime/projectrun"
	"crew.local/runtime/quota"
	"crew.local/runtime/usagescan"
	wruntime "github.com/wailsapp/wails/v2/pkg/runtime"
)

type organization struct {
	opened    time.Time
	mu        sync.Mutex
	store     *domain.Store
	root      string
	usageScan *usagescan.Scheduler
	quota     atomic.Pointer[quota.Collector]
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

func (d *Desktop) route(id, app, kind, ref string) (execution.Channel, error) {
	for _, a := range d.ScanApplications() {
		if a.ID == app && a.Kind == "local_cli" && a.Status == "detected" {
			return execution.Channel{ID: id, AppID: app, Enabled: true, ProviderScope: "os-profile:" + app + "-default", Kind: kind, CredentialRef: ref, Executable: a.Path}, nil
		}
	}
	return execution.Channel{}, errors.New("未发现可核验的本机渠道")
}

func (d *Desktop) verifyChannel(ctx context.Context, req domain.ChannelProbeRequest) (domain.ChannelProbeResult, error) {
	var result domain.ChannelProbeResult
	if req.Kind == "subscription" && req.CredentialRef != "os-profile:"+req.AppID+"-default" {
		return result, errors.New("订阅渠道需要使用对应的原生登录配置")
	}
	channel, err := d.route(req.ChannelID, req.AppID, req.Kind, req.CredentialRef)
	if err != nil {
		return result, err
	}
	var probe execution.ChannelProbe
	if req.AppID == "claude" && req.CandidateScope != "" && req.ModelValue != "" {
		probe, err = execution.VerifyClaudeModel(ctx, channel, req.CandidateScope, req.ModelValue)
	} else {
		probe, err = execution.ProbeChannel(ctx, channel)
	}
	if err != nil {
		return result, err
	}
	i := probe.Installation
	if i == nil {
		return result, verifyAgain
	}
	return domain.ChannelProbeResult{Connection: probe.Connection, AuthMethod: probe.AuthMethod, Models: probe.Models, QuotaGroupID: probe.QuotaGroupID, ModelEvidenceScope: probe.ModelEvidenceScope, Route: &domain.VerifiedRoute{ProviderScope: i.ProviderScope, ExecutablePath: i.Path, ExecutableVersion: i.Version, Fingerprint: i.Fingerprint}}, nil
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
	case "employee.archive":
		var target struct {
			Data struct {
				ID string `json:"employee_id"`
			} `json:"data"`
		}
		if err := json.Unmarshal([]byte(request), &target); err != nil {
			return "", err
		}
		ws, err := d.workspace()
		if err != nil {
			return "", err
		}
		if !slices.ContainsFunc(ws.Employees, func(e orgEmployee) bool { return e.ID == target.Data.ID && e.Project != "" }) {
			return "", errors.New("仅可归档项目员工")
		}
	case "settings.update", "channel.enable", "workspace.read", "channel.connect", "channel.reverify", "controller.create", "project.create", "project.delivery.configure", "employee.hire", "employee.configure", "project.read", "events.read", "goal.record", "task.plan", "loop.record", "goal.accept", "session.takeover", "session.handback":
	default:
		return "", errors.New("未知的组织操作")
	}
	d.org.mu.Lock()
	defer d.org.mu.Unlock()
	s, err := d.domainStore()
	if err != nil {
		return "", err
	}
	if header.Op == "session.handback" {
		response, err := projectrun.Handback(d.ctx, s, d.org.root, json.RawMessage(request))
		return string(response), err
	}
	response, err := s.Call(d.ctx, json.RawMessage(request))
	if err == nil && header.Op == "project.read" {
		published, observerErr := d.observeProjectRead(s, response)
		if observerErr != nil {
			log.Printf("项目观测读回：%v", observerErr)
		}
		if published {
			response, err = s.Call(d.ctx, json.RawMessage(request))
		}
	}
	return string(response), err
}

func (d *Desktop) PickProjectDirectory() (string, error) {
	return wruntime.OpenDirectoryDialog(d.ctx, wruntime.OpenDialogOptions{Title: "选择项目文件夹"})
}

func (d *Desktop) shutdown(_ context.Context) {
	d.org.mu.Lock()
	scan, collector, store := d.org.usageScan, d.org.quota.Swap(nil), d.org.store
	d.org.usageScan = nil
	d.org.mu.Unlock()

	var workers []<-chan struct{}
	if scan != nil {
		workers = append(workers, scan.Stop())
	}
	if collector != nil {
		workers = append(workers, collector.Stop())
	}
	if len(workers) == 0 {
		if store != nil {
			store.Close()
		}
		return
	}
	done := make(chan struct{})
	go func() {
		defer close(done)
		for _, worker := range workers {
			<-worker
		}
		if store != nil {
			store.Close()
		}
	}()
	timer := time.NewTimer(2 * time.Second)
	defer timer.Stop()
	select {
	case <-done:
	case <-timer.C:
		log.Print("background_workers code=shutdown_timeout")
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
