package usagescan

import (
	"context"
	"runtime"
	"sync/atomic"
	"testing"
	"time"
)

type fakeScanClock struct {
	base time.Time
	ns   atomic.Int64
}

func (c *fakeScanClock) now() time.Time { return c.base.Add(time.Duration(c.ns.Load())) }
func (c *fakeScanClock) advance(d time.Duration) time.Time {
	return c.base.Add(time.Duration(c.ns.Add(int64(d))))
}

func TestSchedulerHomeFloorAndSingleFlight(t *testing.T) {
	clock := fakeScanClock{base: time.Unix(100, 0)}
	started, release := make(chan struct{}), make(chan struct{})
	ticks := make(chan time.Time)
	s := newScheduler(context.Background(), clock.now, ticks, 0, func(ctx context.Context) error {
		select {
		case started <- struct{}{}:
		case <-ctx.Done():
			return ctx.Err()
		}
		select {
		case <-release:
		case <-ctx.Done():
			return ctx.Err()
		}
		return nil
	})
	t.Cleanup(s.Close)

	waitStart := func() {
		t.Helper()
		select {
		case <-started:
		case <-time.After(2 * time.Second):
			t.Fatal("scan failed to start")
		}
	}
	waitIdle := func() {
		t.Helper()
		deadline := time.Now().Add(2 * time.Second)
		for time.Now().Before(deadline) {
			s.mu.Lock()
			idle := !s.busy
			s.mu.Unlock()
			if idle {
				return
			}
			runtime.Gosched()
		}
		t.Fatal("scan failed to finish")
	}

	if !s.HomeOpened() {
		t.Fatal("first Home open was dropped")
	}
	waitStart()
	release <- struct{}{}
	waitIdle()

	clock.advance(TriggerFloor - time.Nanosecond)
	if s.HomeOpened() {
		t.Fatal("accepted an early Home trigger")
	}
	clock.advance(time.Nanosecond)
	if !s.HomeOpened() {
		t.Fatal("did not accept Home at the 30 second boundary")
	}
	waitStart()
	tick := clock.advance(BackgroundInterval)
	ticks <- tick
	if s.HomeOpened() {
		t.Fatal("accepted another Home scan while busy")
	}
	clock.advance(time.Second)
	release <- struct{}{}
	waitIdle()

	// Even if a busy tick reaches the scheduler late, it cannot queue work.
	if s.trigger(tick) {
		t.Fatal("accepted a tick from the completed scan")
	}
	ticks <- clock.advance(BackgroundInterval)
	waitStart()
	release <- struct{}{}
	waitIdle()
	s.Close()
	if s.HomeOpened() {
		t.Fatal("accepted a trigger after close")
	}
}
