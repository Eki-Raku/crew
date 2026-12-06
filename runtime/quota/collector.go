// Package quota collects display quota without participating in admission.
package quota

import (
	"context"
	"errors"
	"sync"
	"time"

	"crew.local/runtime/domain"
)

const refreshFloor = 30 * time.Second

var retryDelays = [...]time.Duration{time.Minute, 5 * time.Minute, 15 * time.Minute, 30 * time.Minute, time.Hour, 2 * time.Hour}

type Store interface {
	QuotaTargets(context.Context, domain.MVPExecutable) ([]domain.QuotaTarget, error)
	QuotaProgramBusy(context.Context, string) (bool, error)
	RecordManualDisplay(context.Context, domain.ManualDisplayTarget, domain.DisplaySampleBatch, domain.MVPExecutable) error
	ReadQuotaStatus(context.Context, domain.QuotaTarget) (domain.QuotaStatus, error)
	CollectionIntervalMinutes(context.Context) (int, error)
	CompactQuotaDisplay(context.Context, time.Time) error
}

type Options struct {
	Store   Store
	Resolve domain.MVPExecutable
	// PassiveResolve may reuse discovered paths without spawning a login shell.
	PassiveResolve domain.MVPExecutable
	Web            *Fetcher
	Fallback       Fallbacks
	Now            func() time.Time
	// Ticks may be injected in offline tests.
	Ticks  <-chan time.Time
	Report func(code string)
}

type Collector struct {
	ctx           context.Context
	cancel        context.CancelFunc
	done          chan struct{}
	opt           Options
	mu            sync.Mutex
	nativeMu      sync.Mutex
	claudeRuns    map[string]time.Time
	keychainRetry time.Time
	wg            sync.WaitGroup
	channels      map[string]*schedule
}

type schedule struct {
	last, retry   time.Time
	failures      int
	flight        *flight
	webWasEnabled bool
}
type flight struct {
	done chan struct{}
	err  error
}

func Start(parent context.Context, opt Options) *Collector {
	if opt.Now == nil {
		opt.Now = time.Now
	}
	ctx, cancel := context.WithCancel(parent)
	c := &Collector{ctx: ctx, cancel: cancel, done: make(chan struct{}), opt: opt, channels: map[string]*schedule{}, claudeRuns: map[string]time.Time{}}
	go c.run()
	return c
}

func (c *Collector) run() {
	ticks := c.opt.Ticks
	if ticks == nil {
		ticker := time.NewTicker(15 * time.Second)
		defer ticker.Stop()
		ticks = ticker.C
	}
	var nextCompaction time.Time
	defer func() {
		c.mu.Lock()
		c.cancel()
		c.mu.Unlock()
		c.wg.Wait()
		close(c.done)
	}()
	for {
		now := c.opt.Now()
		if !now.Before(nextCompaction) {
			if err := c.opt.Store.CompactQuotaDisplay(c.ctx, now); err != nil {
				c.report("compaction_failed")
				nextCompaction = now.Add(time.Minute)
			} else {
				nextCompaction = now.Add(24 * time.Hour)
			}
		}
		c.background()
		select {
		case <-c.ctx.Done():
			return
		case _, ok := <-ticks:
			if !ok {
				return
			}
		}
	}
}

func (c *Collector) background() {
	minutes, err := c.opt.Store.CollectionIntervalMinutes(c.ctx)
	if err != nil {
		c.report("settings_failed")
		return
	}
	targets, err := c.opt.Store.QuotaTargets(c.ctx, c.opt.Resolve)
	if err != nil {
		c.report("targets_failed")
		return
	}
	for len(targets) > 0 && c.ctx.Err() == nil {
		n := 1
		for n < len(targets) && targets[n].ChannelID == targets[0].ChannelID {
			n++
		}
		if work := c.trigger(targets[:n], time.Duration(minutes)*time.Minute, false); work != nil {
			select {
			case <-work.done:
				if work.err != nil {
					c.report("collection_failed")
				}
			case <-c.ctx.Done():
				return
			}
		}
		targets = targets[n:]
	}
}

func (c *Collector) report(code string) {
	if c.opt.Report != nil && c.ctx.Err() == nil {
		c.opt.Report(code)
	}
}

var ErrUnknownChannel = errors.New("unknown local quota channel")

func (c *Collector) Status(ctx context.Context, project, channel string) (domain.QuotaStatus, error) {
	resolve := c.opt.PassiveResolve
	if resolve == nil {
		resolve = c.opt.Resolve
	}
	target, _, err := c.target(ctx, project, channel, resolve)
	if err != nil {
		return domain.QuotaStatus{}, err
	}
	return c.opt.Store.ReadQuotaStatus(ctx, target)
}

func (c *Collector) Refresh(ctx context.Context, project, channel string) (domain.QuotaStatus, error) {
	target, targets, err := c.target(ctx, project, channel, c.opt.Resolve)
	if err != nil {
		return domain.QuotaStatus{}, err
	}
	if work := c.trigger(targets, 0, true); work != nil {
		select {
		case <-ctx.Done():
			return domain.QuotaStatus{}, ctx.Err()
		case <-work.done:
			if work.err != nil {
				return domain.QuotaStatus{}, errCollect
			}
		}
	}
	return c.opt.Store.ReadQuotaStatus(ctx, target)
}

var errCollect = errors.New("quota collection failed")

func (c *Collector) target(ctx context.Context, project, channel string, resolve domain.MVPExecutable) (domain.QuotaTarget, []domain.QuotaTarget, error) {
	targets, err := c.opt.Store.QuotaTargets(ctx, resolve)
	if err != nil {
		return domain.QuotaTarget{}, nil, errCollect
	}
	var target domain.QuotaTarget
	var matched []domain.QuotaTarget
	for _, t := range targets {
		if t.ChannelID == channel {
			matched = append(matched, t)
			if t.ProjectID == project {
				target = t
			}
		}
	}
	if target.ChannelID == "" {
		return target, nil, ErrUnknownChannel
	}
	return target, matched, nil
}

func (c *Collector) trigger(targets []domain.QuotaTarget, interval time.Duration, manual bool) *flight {
	t := targets[0]
	now := c.opt.Now()
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.ctx.Err() != nil {
		return nil
	}
	s := c.channels[t.ChannelID]
	if s == nil {
		s = &schedule{}
		c.channels[t.ChannelID] = s
	}
	if s.flight != nil {
		if manual {
			return s.flight
		}
		return nil
	}
	webEnabled := t.Enabled && t.Settings.WebReadEnabled
	if webEnabled && !s.webWasEnabled {
		s.retry = time.Time{}
		s.failures = 0
	}
	if !s.last.IsZero() && now.Sub(s.last) < refreshFloor {
		return nil
	}
	if !manual && !s.last.IsZero() && now.Before(s.last.Add(interval)) &&
		!(webEnabled && !s.retry.IsZero() && !now.Before(s.retry)) {
		return nil
	}
	if !manual && webEnabled && now.Before(s.retry) {
		return nil
	}
	s.last, s.webWasEnabled = now, webEnabled
	work := &flight{done: make(chan struct{})}
	s.flight = work
	canWeb := webEnabled && !now.Before(s.retry)
	c.wg.Add(1)
	go c.collect(targets, s, work, now, canWeb)
	return work
}

func (c *Collector) collect(targets []domain.QuotaTarget, s *schedule, work *flight, now time.Time, canWeb bool) {
	defer c.wg.Done()
	t := targets[0]
	result, attempted := readResult{}, false
	src := "web"
	if t.Route.AppID == "antigravity" {
		src = agySource
	}
	switch {
	case !t.Enabled || !t.Settings.WebReadEnabled:
		if t.Settings.DisabledReason == nil || *t.Settings.DisabledReason != TOSBlocked {
			result.Code, attempted = Disabled, true
		}
	case canWeb && t.Route.AppID == "antigravity":
		if c.nativeMu.TryLock() {
			busy, err := c.opt.Store.QuotaProgramBusy(c.ctx, t.Route.ExecutablePath)
			work.err = err
			if err == nil && !busy {
				local := c.opt.Fallback.Local
				skip := local.keychainEnabled() && agyUsesKeychain() &&
					(now.Before(c.keychainRetryAt()) || c.keychainCoolingDown(now))
				result = c.opt.Fallback.antigravity(c.ctx, t.Route.ExecutablePath, now, skip)
				attempted = true
			}
			c.nativeMu.Unlock()
		}
	case canWeb && c.opt.Web != nil:
		skip := t.Route.AppID == "claude" && c.opt.Web.usesClaudeKeychain() &&
			(now.Before(c.keychainRetryAt()) || c.keychainCoolingDown(now))
		result = c.opt.Web.readWithKeychainCooldown(c.ctx, t.Route.AppID, now, skip)
		attempted = true
	}
	if result.KeychainDenied {
		c.mu.Lock()
		c.keychainRetry = now.Add(keychainRetryDelay)
		c.mu.Unlock()
	}
	if attempted {
		work.err = c.record(targets, src, result, now)
	}
	if work.err == nil && t.Enabled && c.ctx.Err() == nil &&
		(t.Route.AppID == "codex" && (!attempted || result.Code != "") || canWeb && result.needsClaudeCLI) {
		work.err = c.collectFallback(targets, result, now)
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if canWeb && !attempted && t.Route.AppID == "antigravity" && work.err == nil {
		// A busy CLI gets another chance after the refresh floor.
		s.retry = now.Add(refreshFloor)
	}
	if canWeb && attempted {
		if result.HTTPStatus == 401 || result.HTTPStatus == 403 || result.HTTPStatus == 429 ||
			(t.Route.AppID != "codex" && result.Transient) {
			s.failures = min(s.failures+1, len(retryDelays))
			s.retry = c.opt.Now().Add(retryDelays[s.failures-1])
		} else {
			s.failures = 0
			s.retry = time.Time{}
		}
		if result.Code == TOSBlocked {
			s.webWasEnabled = false
		}
	}
	s.flight = nil
	close(work.done)
}

func (c *Collector) keychainCoolingDown(now time.Time) bool {
	store, ok := c.opt.Store.(interface {
		LastQuotaKeychainDenial(context.Context) (time.Time, error)
	})
	if !ok {
		return false
	}
	deniedAt, err := store.LastQuotaKeychainDenial(c.ctx)
	if err != nil {
		c.report("keychain_state_read_failed")
	}
	return err != nil || now.Before(deniedAt.Add(keychainRetryDelay))
}

func (c *Collector) keychainRetryAt() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.keychainRetry
}

func (c *Collector) collectFallback(targets []domain.QuotaTarget, primary readResult, now time.Time) error {
	if !c.nativeMu.TryLock() {
		return nil
	}
	defer c.nativeMu.Unlock()
	t := targets[0]
	program := t.Route.ExecutablePath
	if t.Route.AppID == "claude" && program == "" && c.opt.Resolve != nil {
		program, _ = c.opt.Resolve("claude")
	}
	var src string
	var result readResult
	var readErr error
	read := func() {
		busy, err := c.opt.Store.QuotaProgramBusy(c.ctx, program)
		readErr = err
		if err != nil || busy {
			return
		}
		if t.Route.AppID == "codex" {
			src, result = c.opt.Fallback.codex(c.ctx, program)
		} else {
			src, result = c.opt.Fallback.claudeUsage(c.ctx, program, primary.AccountRef, c.opt.Now, c.claudeRuns)
		}
	}
	if gate, ok := c.opt.Store.(interface{ WithIdleCodexCLI(func()) error }); ok && t.Route.AppID == "codex" {
		if err := gate.WithIdleCodexCLI(read); err != nil {
			return err
		}
	} else {
		read()
	}
	if src != "" {
		return c.record(targets, src, result, now)
	}
	return readErr
}

func (c *Collector) record(targets []domain.QuotaTarget, src string, r readResult, at time.Time) error {
	var errs []error
	for _, t := range targets {
		windows := r.Windows
		if t.Route.AppID == "claude" && r.Code == "" {
			windows = claudeDisplayWindows(r)
		}
		batch := domain.QuotaDisplayBatch(t.ChannelID, src, r.AccountRef, r.reportedCode(), at, windows)
		if !r.SampledAt.IsZero() {
			batch = domain.CachedClaudeQuotaDisplayBatch(t.ChannelID, r.AccountRef, c.opt.Now(), r.SampledAt, windows)
		}
		batch.KeychainDenied = r.KeychainDenied
		if err := c.opt.Store.RecordManualDisplay(c.ctx, t.ManualDisplayTarget, batch, c.opt.Resolve); err != nil {
			errs = append(errs, err)
		}
	}
	return errors.Join(errs...)
}

func (c *Collector) Stop() <-chan struct{} {
	c.mu.Lock()
	c.cancel()
	c.mu.Unlock()
	return c.done
}
