package mvp

import (
	"context"
	"errors"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"crew.local/desktop/internal/telemetry"
	"crew.local/runtime/domain"
	"crew.local/runtime/usagescan"
)

type usageScanProbe struct {
	calls    atomic.Int32
	fail     atomic.Bool
	block    atomic.Bool
	canceled atomic.Bool
	release  chan struct{}
}

func (p *usageScanProbe) UsageScanSessions(ctx context.Context) (map[usagescan.Session]usagescan.Target, error) {
	p.calls.Add(1)
	if p.block.Load() {
		<-ctx.Done()
		p.canceled.Store(true)
		if p.release != nil {
			<-p.release
		}
		return nil, ctx.Err()
	}
	if p.fail.Load() {
		return nil, errors.New("private fixture error must not be logged")
	}
	return nil, nil
}

func (p *usageScanProbe) UsageScanCheckpoints(context.Context) ([]usagescan.Checkpoint, error) {
	return nil, nil
}

func (p *usageScanProbe) ApplyUsageScan(context.Context, usagescan.Change) (usagescan.Imports, error) {
	return usagescan.Imports{}, errors.New("unexpected fixture write")
}

func TestDesktopUsageScanLifecycle(t *testing.T) {
	store, err := domain.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	roots := usagescan.HomeRoots(t.TempDir())
	synctest.Test(t, func(t *testing.T) {
		d := &Service{ctx: context.Background(), org: organization{store: store}}
		probe := &usageScanProbe{}
		d.org.usageScan = telemetry.StartUsageScan(d.ctx, probe, roots)
		defer d.Shutdown(d.ctx)

		expectCalls := func(want int) {
			t.Helper()
			synctest.Wait()
			if int(probe.calls.Load()) != want {
				t.Fatalf("scan calls: got %d, want %d", probe.calls.Load(), want)
			}
		}
		read := func(request string) {
			t.Helper()
			if _, err := d.CallMVP(request); err != nil {
				t.Fatal(err)
			}
		}
		const snapshot = `{"op":"workspace.read","data":{}}`
		const history = `{"op":"usage.history.read","data":{"from":"2026-07-01T00:00:00Z","to":"2026-07-02T00:00:00Z","tz":"UTC"}}`
		read(snapshot)
		time.Sleep(5*time.Second - time.Nanosecond)
		expectCalls(0)
		time.Sleep(time.Nanosecond)
		expectCalls(1)
		read(history)
		expectCalls(1)
		time.Sleep(10*time.Minute - 5*time.Second)
		expectCalls(2)

		time.Sleep(30 * time.Second)
		probe.block.Store(true)
		read(snapshot)
		expectCalls(3)
		time.Sleep(30 * time.Second)
		read(history) // A running scan cannot hold up the history reply.
		read(snapshot)
		expectCalls(3)
		d.Shutdown(d.ctx)
		if !probe.canceled.Load() {
			t.Fatal("shutdown returned before canceling the active scan")
		}
		time.Sleep(20 * time.Minute)
		expectCalls(3)
	})
}

func TestDesktopUsageScanBackoff(t *testing.T) {
	roots := usagescan.HomeRoots(t.TempDir())
	synctest.Test(t, func(t *testing.T) {
		d := &Service{ctx: context.Background()}
		probe := &usageScanProbe{}
		probe.fail.Store(true)
		d.org.usageScan = telemetry.StartUsageScan(d.ctx, probe, roots)
		defer d.Shutdown(d.ctx)
		time.Sleep(5 * time.Second)
		synctest.Wait()
		if probe.calls.Load() != 1 {
			t.Fatalf("startup scan calls: %d", probe.calls.Load())
		}
		delays := []time.Duration{time.Minute, 5 * time.Minute, 15 * time.Minute, 30 * time.Minute, 30 * time.Minute}
		for i, delay := range delays {
			time.Sleep(delay - time.Nanosecond)
			synctest.Wait()
			if int(probe.calls.Load()) != i+1 || d.org.usageScan.HomeOpened() {
				t.Fatalf("early retry %d: %d calls", i+1, probe.calls.Load())
			}
			if i == len(delays)-1 {
				probe.fail.Store(false)
			}
			time.Sleep(time.Nanosecond)
			synctest.Wait()
			if int(probe.calls.Load()) != i+2 {
				t.Fatalf("missing retry %d: %d calls", i+1, probe.calls.Load())
			}
		}
		probe.fail.Store(true)
		time.Sleep(30 * time.Second)
		if !d.org.usageScan.HomeOpened() {
			t.Fatal("successful scan did not clear backoff")
		}
		synctest.Wait()
		time.Sleep(time.Minute)
		synctest.Wait()
		if probe.calls.Load() != 8 {
			t.Fatalf("post-recovery failure did not restart at one minute: %d calls", probe.calls.Load())
		}
	})
}

func TestDesktopUsageScanShutdownDeadline(t *testing.T) {
	roots := usagescan.HomeRoots(t.TempDir())
	synctest.Test(t, func(t *testing.T) {
		d := &Service{ctx: context.Background()}
		probe := &usageScanProbe{release: make(chan struct{})}
		probe.block.Store(true)
		defer close(probe.release)
		d.org.usageScan = telemetry.StartUsageScan(d.ctx, probe, roots)
		time.Sleep(5 * time.Second)
		synctest.Wait()
		scan := d.org.usageScan
		defer scan.Stop()
		started := time.Now()
		d.Shutdown(d.ctx)
		synctest.Wait()
		if elapsed := time.Since(started); elapsed != 2*time.Second || !probe.canceled.Load() {
			t.Fatalf("shutdown elapsed %v, cancel observed %t", elapsed, probe.canceled.Load())
		}
	})
}
