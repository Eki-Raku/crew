package mvp

import (
	"context"
	"log"
	"os"
	"sync"
	"sync/atomic"
	"time"

	"crew.local/desktop/internal/native"
	"crew.local/desktop/internal/telemetry"
	"crew.local/runtime/discovery"
	"crew.local/runtime/domain"
	"crew.local/runtime/quota"
	"crew.local/runtime/usagescan"
)

// Service owns the state shared by the desktop's business operations.
type Service struct {
	ctx          context.Context
	org          organization
	chats        sync.Mutex
	tasks        taskStore
	applications native.Applications
}

type organization struct {
	opened    time.Time
	mu        sync.Mutex
	store     *domain.Store
	root      string
	usageScan *usagescan.Scheduler
	quota     atomic.Pointer[quota.Collector]
}

func (d *Service) ScanApplications() []discovery.Application {
	return d.applications.Scan(d.ctx)
}

func (d *Service) SelectApplication(id string) (bool, error) {
	return d.applications.Select(d.ctx, id)
}

func (d *Service) ClaudeModelCandidates(channelID, kind, credentialRef string) (native.ClaudeCandidateList, error) {
	channel, err := d.route(channelID, "claude", kind, credentialRef)
	if err != nil {
		return native.ClaudeCandidateList{}, err
	}
	return native.ClaudeModelCandidates(d.ctx, channel)
}

func (d *Service) Startup(ctx context.Context) {
	d.ctx = ctx
	d.org.opened = time.Now().UTC()
	d.startLocalUsageScan(ctx)
	d.startLocalQuota(ctx)
	if err := d.recoverProjects(); err != nil {
		log.Printf("项目执行恢复：%v", err)
	}
}

func (d *Service) startLocalUsageScan(ctx context.Context) {
	home, err := os.UserHomeDir()
	if err != nil {
		log.Print("usage_scan code=home_unavailable")
		return
	}
	d.org.mu.Lock()
	defer d.org.mu.Unlock()
	store, err := d.domainStore()
	if err != nil {
		log.Print("usage_scan code=store_unavailable")
		return
	}
	d.org.usageScan = telemetry.StartUsageScan(ctx, store, usagescan.HomeRoots(home))
}

func (d *Service) startLocalQuota(ctx context.Context) {
	home, err := os.UserHomeDir()
	if err != nil {
		log.Print("quota code=home_unavailable")
		return
	}
	d.org.mu.Lock()
	defer d.org.mu.Unlock()
	store, err := d.domainStore()
	if err != nil {
		log.Print("quota code=store_unavailable")
		return
	}
	d.org.quota.Store(telemetry.StartLocalQuota(ctx, home, store, d.applications.SelectedPath))
}

func (d *Service) Shutdown(_ context.Context) {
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
