package usagescan

import (
	"context"
	"sync"
	"time"
)

const (
	BackgroundInterval = 10 * time.Minute
	TriggerFloor       = 30 * time.Second
)

// Scheduler accepts only one scan at a time. A trigger while a scan is
// running is dropped. The floor applies to scan start times.
type Scheduler struct {
	ctx      context.Context
	cancel   context.CancelFunc
	now      func() time.Time
	scan     func(context.Context)
	mu       sync.Mutex
	last     time.Time
	finished time.Time
	run      bool
	busy     bool
	wg       sync.WaitGroup
}

// Start uses a production ticker. The caller owns the returned scheduler,
// calls HomeOpened on navigation to Home, and closes it before its Store.
func Start(ctx context.Context, store Store, roots Roots, report func(Stats, error)) *Scheduler {
	ticker := time.NewTicker(BackgroundInterval)
	s := newScheduler(ctx, time.Now, ticker.C, func(ctx context.Context) {
		stats, err := Scan(ctx, store, roots)
		if report != nil {
			report(stats, err)
		}
	})
	context.AfterFunc(s.ctx, ticker.Stop)
	return s
}

func newScheduler(ctx context.Context, now func() time.Time, ticks <-chan time.Time, scan func(context.Context)) *Scheduler {
	ctx, cancel := context.WithCancel(ctx)
	s := &Scheduler{ctx: ctx, cancel: cancel, now: now, scan: scan}
	s.wg.Add(1)
	go func() {
		defer s.wg.Done()
		for {
			select {
			case <-ctx.Done():
				return
			case tick, ok := <-ticks:
				if !ok {
					return
				}
				s.trigger(tick)
			}
		}
	}()
	return s
}

func (s *Scheduler) HomeOpened() bool {
	return s.trigger(time.Time{})
}

func (s *Scheduler) trigger(tick time.Time) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.now()
	if s.ctx.Err() != nil || s.busy || s.run && now.Sub(s.last) < TriggerFloor ||
		!tick.IsZero() && tick.Before(s.finished) {
		return false
	}
	s.last, s.run, s.busy = now, true, true
	s.wg.Add(1)
	go func() {
		defer s.wg.Done()
		defer func() {
			s.mu.Lock()
			s.busy = false
			s.finished = s.now()
			s.mu.Unlock()
		}()
		s.scan(s.ctx)
	}()
	return true
}

func (s *Scheduler) Close() {
	s.mu.Lock()
	s.cancel()
	s.mu.Unlock()
	s.wg.Wait()
}
