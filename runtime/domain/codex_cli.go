package domain

import (
	"context"
	"os"
	"path/filepath"
	"time"
)

// HoldCodexExecution shares the machine-wide CLI gate among managed Codex
// hosts. Only background quota probes take the exclusive side.
func (s *Store) HoldCodexExecution(ctx context.Context) (func(), error) {
	file, err := s.openCodexGate()
	if err != nil {
		return nil, err
	}
	ticks := time.NewTicker(50 * time.Millisecond)
	defer ticks.Stop()
	for {
		locked, err := tryCodexGate(file, false)
		if locked {
			return func() { _ = file.Close() }, nil
		}
		if err != nil {
			file.Close()
			return nil, err
		}
		select {
		case <-ctx.Done():
			file.Close()
			return nil, ctx.Err()
		case <-ticks.C:
		}
	}
}

// WithIdleCodexCLI defers collection while a managed Codex host holds the gate.
func (s *Store) WithIdleCodexCLI(read func()) error {
	file, err := s.openCodexGate()
	if err != nil {
		return err
	}
	defer file.Close()
	locked, err := tryCodexGate(file, true)
	if locked {
		read()
	}
	return err
}

func (s *Store) openCodexGate() (*os.File, error) {
	return os.OpenFile(filepath.Join(s.dir, "codex-cli.lock"), os.O_CREATE|os.O_RDWR, 0600)
}
