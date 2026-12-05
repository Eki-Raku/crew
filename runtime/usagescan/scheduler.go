package usagescan

import (
	"context"
	"errors"
	"sync"
	"time"
)

const (
	StartupDelay       = 5 * time.Second
	BackgroundInterval = 10 * time.Minute
	TriggerFloor       = 30 * time.Second
)

var retryDelays = [...]time.Duration{time.Minute, 5 * time.Minute, 15 * time.Minute, 30 * time.Minute}

var ErrScanPanic = errors.New("usage scan panicked")

// Scheduler drops triggers during a scan, the startup delay, and backoff.
// The floor applies to scan start times.
type Scheduler struct {
	ctx       context.Context
	cancel    context.CancelFunc
	now       func() time.Time
	scan      func(context.Context) error
	mu        sync.Mutex
	last      time.Time
	finished  time.Time
	notBefore time.Time
	wake      *time.Timer
	failures  int
	run       bool
	busy      bool
	wg        sync.WaitGroup
	stopping  sync.Once
	done      chan struct{}
}

// Start schedules the first scan after StartupDelay and then scans
// periodically. The caller stops the scheduler before closing its Store.
func Start(ctx context.Context, store Store, roots Roots, report func(Stats, error)) *Scheduler {
	ticker := time.NewTicker(BackgroundInterval)
	s := newScheduler(ctx, time.Now, ticker.C, StartupDelay, func(ctx context.Context) error {
		stats, err := safeScan(ctx, store, roots)
		if report != nil {
			report(stats, err)
		}
		return err
	})
	context.AfterFunc(s.ctx, ticker.Stop)
	return s
}

func safeScan(ctx context.Context, store Store, roots Roots) (stats Stats, err error) {
	defer func() {
		if recover() != nil {
			err = ErrScanPanic
		}
	}()
	return Scan(ctx, store, roots)
}

func newScheduler(ctx context.Context, now func() time.Time, ticks <-chan time.Time, initial time.Duration, scan func(context.Context) error) *Scheduler {
	ctx, cancel := context.WithCancel(ctx)
	s := &Scheduler{ctx: ctx, cancel: cancel, now: now, scan: scan, done: make(chan struct{})}
	if initial > 0 {
		s.mu.Lock()
		s.schedule(initial)
		s.mu.Unlock()
	}
	s.wg.Add(1)
	go func() {
		defer s.wg.Done()
		for {
			select {
			case <-ctx.Done():
				s.mu.Lock()
				s.stopTimer()
				s.mu.Unlock()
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
	if s.ctx.Err() != nil || s.busy || now.Before(s.notBefore) ||
		s.run && now.Sub(s.last) < TriggerFloor ||
		!tick.IsZero() && tick.Before(s.finished) {
		return false
	}
	s.stopTimer()
	s.last, s.run, s.busy = now, true, true
	s.wg.Add(1)
	go s.runScan()
	return true
}

func (s *Scheduler) runScan() {
	defer s.wg.Done()
	err := s.scan(s.ctx)
	s.mu.Lock()
	defer s.mu.Unlock()
	s.busy = false
	s.finished = s.now()
	if err == nil {
		s.failures = 0
		s.notBefore = time.Time{}
	} else if s.ctx.Err() == nil {
		s.failures = min(s.failures+1, len(retryDelays))
		s.schedule(retryDelays[s.failures-1])
	}
}

// Both timer operations require s.mu.
func (s *Scheduler) schedule(delay time.Duration) {
	s.notBefore = s.now().Add(delay)
	tick := s.notBefore
	s.wake = time.AfterFunc(delay, func() { s.trigger(tick) })
}

func (s *Scheduler) stopTimer() {
	if s.wake != nil {
		s.wake.Stop()
		s.wake = nil
	}
}

// Stop cancels future and in-flight work. The channel closes after the
// scheduler and its current scan have exited.
func (s *Scheduler) Stop() <-chan struct{} {
	s.stopping.Do(func() {
		s.mu.Lock()
		s.cancel()
		s.stopTimer()
		s.mu.Unlock()
		go func() {
			s.wg.Wait()
			close(s.done)
		}()
	})
	return s.done
}

func (s *Scheduler) Close() {
	<-s.Stop()
}
