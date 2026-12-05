package main

import (
	"context"
	"crew.local/runtime/discovery"
	"crew.local/runtime/domain"
	"crew.local/runtime/execution"
	"crew.local/runtime/projectrun"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

func main() {
	if err := run(os.Args[1:]); err != nil {
		if !errors.Is(err, errUsageScanFailed) {
			fmt.Fprintln(os.Stderr, err)
		}
		os.Exit(1)
	}
}
func run(a []string) error {
	if len(a) > 0 && a[0] == "quota-probe" {
		return quotaProbeCommand(context.Background(), a[1:], os.Stdout, localQuotaProbe)
	}
	if len(a) > 0 && a[0] == "usage-scan" {
		return usageScanCommand(context.Background(), a[1:], os.Stdout)
	}
	if handled, err := projectrun.WorkerCommand(context.Background(), a); handled {
		return err
	}
	if len(a) > 0 && strings.HasPrefix(a[0], "delivery-") {
		return deliveryCommand(a)
	}
	if len(a) == 6 && a[0] == "reconcile-handback" {
		epoch, err := strconv.ParseInt(a[5], 10, 64)
		if err != nil {
			return err
		}
		return execution.Handback(context.Background(), a[1], a[2], a[3], a[4], epoch)
	}
	if len(a) == 3 && a[0] == "attach-control" {
		return execution.AttachControl(a[1], a[2])
	}
	if len(a) == 2 && a[0] == "mvp" {
		return mvpCommand(a[1])
	}
	if len(a) == 2 && a[0] == "stop" {
		var r execution.StopRequest
		if err := readInput(&r); err != nil {
			return err
		}
		return execution.Stop(a[1], r)
	}
	if len(a) == 1 && a[0] == "probe" {
		var c execution.Channel
		decoder := json.NewDecoder(os.Stdin)
		decoder.DisallowUnknownFields()
		if err := decoder.Decode(&c); err != nil {
			return err
		}
		p, err := execution.ProbeChannel(context.Background(), c)
		if writeErr := json.NewEncoder(os.Stdout).Encode(p); writeErr != nil {
			return writeErr
		}
		return err
	}
	if len(a) == 1 && a[0] == "scan" {
		return json.NewEncoder(os.Stdout).Encode(discovery.Scan(context.Background()))
	}
	if len(a) == 2 && a[0] == "start" {
		var r execution.Request
		decoder := json.NewDecoder(os.Stdin)
		decoder.DisallowUnknownFields()
		if err := decoder.Decode(&r); err != nil {
			return err
		}
		self, err := os.Executable()
		if err != nil {
			return err
		}
		return execution.Start(a[1], self, r)
	}
	if len(a) == 3 && a[0] == "reconnect" {
		s, err := execution.Reconnect(a[1], a[2])
		if err != nil {
			return err
		}
		return json.NewEncoder(os.Stdout).Encode(s)
	}
	if len(a) == 4 && a[0] == "watch" {
		for {
			s, err := execution.Poll(a[1], a[2], a[3])
			if err != nil {
				return err
			}
			if err = json.NewEncoder(os.Stdout).Encode(s); err != nil {
				return err
			}
			if s.State == "delivered" || s.State == "failed" || s.State == "accepted" || s.State == "acceptance_unknown" || s.State == "stopped" || s.State == "stopped_before_launch" {
				return nil
			}
			time.Sleep(100 * time.Millisecond)
		}
	}
	if (len(a) == 3 || len(a) == 4) && a[0] == "observe" {
		var since *time.Time
		if len(a) == 4 {
			t, err := time.Parse(time.RFC3339Nano, a[3])
			if err != nil {
				return err
			}
			since = &t
		}
		s, err := execution.Observe(a[1], a[2], since)
		if err != nil {
			return err
		}
		return json.NewEncoder(os.Stdout).Encode(s)
	}
	return errors.New("usage: crew-runtime scan | usage-scan --machine-dir DIR --home DIR [--dry-run] | quota-probe --home DIR [--channels codex,claude,antigravity] [--no-keychain] | mvp ABSOLUTE_STORE < request.json | start ROOT < request.json | observe ROOT RUN [LAST_OBSERVATION] | watch ROOT RUN OBSERVER_DIR | reconnect ROOT OBSERVER_DIR")
}

func mvpCommand(machine string) error {
	if !filepath.IsAbs(machine) {
		return errors.New("mvp requires an explicit absolute machine store")
	}
	var req domain.MVPRequest
	if err := readInput(&req); err != nil {
		return err
	}
	store, err := domain.Open(machine)
	if err != nil {
		return err
	}
	defer store.Close()
	worker, err := os.Executable()
	if err != nil {
		return err
	}
	reply, err := projectrun.CallMVP(context.Background(), store, machine, worker, req, func(provider string) (string, error) {
		return discovery.LocalExecutable(provider, "")
	})
	if err != nil {
		return err
	}
	return json.NewEncoder(os.Stdout).Encode(reply)
}
