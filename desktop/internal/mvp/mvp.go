package mvp

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"unicode/utf8"

	"crew.local/desktop/internal/telemetry"
	"crew.local/runtime/discovery"
	"crew.local/runtime/domain"
	"crew.local/runtime/projectrun"
	wruntime "github.com/wailsapp/wails/v2/pkg/runtime"
)

func (d *Service) CallMVP(raw string) (string, error) {
	return d.callMVP(raw, wruntime.MessageDialog)
}

func (d *Service) callMVP(raw string, dialog func(context.Context, wruntime.MessageDialogOptions) (string, error)) (string, error) {
	var req domain.MVPRequest
	if len(raw) > 1<<20 || json.Unmarshal([]byte(raw), &req) != nil {
		reply, err := json.Marshal(domain.MVPFailure("invalid_request", "工作台请求不是有效 JSON。"))
		return string(reply), err
	}
	if req.Op == "memory.publish" || req.Op == "memory.withdraw" {
		d.org.mu.Lock()
		store, err := d.domainStore()
		d.org.mu.Unlock()
		if err != nil {
			return "", err
		}
		reply, err := store.ConfirmMemoryChange(d.ctx, req, func(c domain.MemoryConfirmation) (bool, error) {
			return confirmMemoryText(d.ctx, req, c, dialog)
		})
		if err != nil {
			return "", err
		}
		out, err := json.Marshal(reply)
		return string(out), err
	}
	if req.Op == domain.MVPQuotaHistoryOp {
		d.org.mu.Lock()
		store := d.org.store
		d.org.mu.Unlock()
		if store == nil {
			return "", errors.New("额度历史存储当前不可用")
		}
		reply, err := store.CallMVP(d.ctx, req, nil)
		if err != nil {
			return "", err
		}
		out, err := json.Marshal(reply)
		return string(out), err
	}
	if req.Op == domain.MVPMachineQuotaOp || req.Op == "quota.status.read" || req.Op == "quota.refresh" || req.Op == "quota.settings.update" {
		d.org.mu.Lock()
		collector, store := d.org.quota.Load(), d.org.store
		d.org.mu.Unlock()
		reply, err := telemetry.CallQuota(d.ctx, collector, store, req)
		if err != nil {
			return "", err
		}
		out, err := json.Marshal(reply)
		return string(out), err
	}
	switch req.Op {
	case "channel.inspect", "channel.refresh", "channel.models":
		var reply domain.MVPReply
		var err error
		switch req.Op {
		case "channel.refresh":
			reply, err = d.mvpRefreshChannels(req)
		case "channel.inspect":
			reply, err = d.mvpChannelDetails(req)
		case "channel.models":
			reply = d.mvpChannelModels(req)
		}
		if err != nil {
			return "", err
		}
		out, err := json.Marshal(reply)
		return string(out), err
	}
	d.org.mu.Lock()
	defer d.org.mu.Unlock()
	store, err := d.domainStore()
	if err != nil {
		return "", err
	}
	worker, err := os.Executable()
	if err != nil {
		return "", err
	}
	if d.org.usageScan != nil && (req.Op == "usage.history.read" || req.Op == "workspace.read") {
		defer d.org.usageScan.HomeOpened()
	}
	reply, err := projectrun.CallMVP(d.ctx, store, d.org.root, worker, req, func(provider string) (string, error) {
		return discovery.LocalExecutable(provider, d.applications.SelectedPath(provider))
	})
	if err != nil {
		return "", err
	}
	if (req.Op == "workspace.read" || req.Op == "project.read") && reply.OK {
		mvpChannelDefaultModels(reply.Data, mvpCodexHome())
	}
	if req.Op == "project.read" && reply.OK {
		var data struct {
			Project string `json:"project_id"`
		}
		if json.Unmarshal(req.Data, &data) == nil {
			d.mvpProjectChannelDetails(data.Project, reply.Data)
		}
	}
	out, err := json.Marshal(reply)
	return string(out), err
}

func (d *Service) PickMVPBrief() (string, error) {
	path, err := wruntime.OpenFileDialog(d.ctx, wruntime.OpenDialogOptions{
		Title:   "选择 Markdown 任务书",
		Filters: []wruntime.FileFilter{{DisplayName: "Markdown (*.md)", Pattern: "*.md"}},
	})
	if err != nil || path == "" {
		return "", err
	}
	if !strings.EqualFold(filepath.Ext(path), ".md") {
		return "", errors.New("请选择 .md 任务书")
	}
	info, err := os.Stat(path)
	if err != nil || !info.Mode().IsRegular() || info.Size() > 128<<10 {
		return "", errors.New("任务书必须是 128 KiB 以内的普通文件")
	}
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	body, err := io.ReadAll(io.LimitReader(f, (128<<10)+1))
	if err != nil || len(body) > 128<<10 || !utf8.Valid(body) || strings.TrimSpace(string(body)) == "" {
		return "", errors.New("任务书必须是 128 KiB 以内的非空 UTF-8 文件")
	}
	out, err := json.Marshal(domain.MVPBrief{Name: filepath.Base(path), Markdown: string(body)})
	return string(out), err
}

func (d *Service) OpenMVPProjectDirectory(projectID string) error {
	if runtime.GOOS != "darwin" {
		return errors.New("当前系统不支持在 Finder 中打开")
	}
	d.org.mu.Lock()
	store, err := d.domainStore()
	if err != nil {
		d.org.mu.Unlock()
		return err
	}
	directory, err := store.MVPProjectDirectory(d.ctx, projectID)
	d.org.mu.Unlock()
	if err != nil {
		return err
	}
	return exec.CommandContext(d.ctx, "/usr/bin/open", "-a", "Finder", directory).Run()
}
