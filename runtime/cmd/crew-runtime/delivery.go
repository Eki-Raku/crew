package main

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"

	"crew.local/runtime/control"
	"crew.local/runtime/delivery"
	"crew.local/runtime/execution"
	"crew.local/runtime/projectrun"
)

func readInput(v any) error {
	d := json.NewDecoder(os.Stdin)
	d.DisallowUnknownFields()
	return d.Decode(v)
}
func deliveryCommand(a []string) error {
	if len(a) < 2 {
		return errors.New("delivery command requires a private plan root")
	}
	root := a[1]
	switch a[0] {
	case "delivery-schedule":
		var p delivery.Plan
		if err := readInput(&p); err != nil {
			return err
		}
		if err := delivery.Schedule(root, p); err != nil {
			return err
		}
		return launchDelivery(root, p.ID)
	case "delivery-receive":
		var receipt delivery.Receipt
		if err := readInput(&receipt); err != nil {
			return err
		}
		return delivery.Receive(root, receipt)
	}
	if len(a) != 3 || !control.ValidID(a[2]) {
		return errors.New("delivery command requires plan ID")
	}
	id := a[2]
	switch a[0] {
	case "delivery-resume":
		if _, err := delivery.Inspect(root, id); err != nil {
			return err
		}
		return launchDelivery(root, id)
	case "delivery-host":
		return control.WithTryLock(filepath.Join(root, id, "host"), func() error {
			if err := control.Save(filepath.Join(root, id, "host", "pid.json"), os.Getpid()); err != nil {
				return err
			}
			return projectrun.RunDelivery(context.Background(), root, id)
		})
	case "delivery-status":
		s, err := delivery.Inspect(root, id)
		if err != nil {
			return err
		}
		return json.NewEncoder(os.Stdout).Encode(s)
	}
	return errors.New("unknown delivery command")
}
func launchDelivery(root, id string) error {
	self, err := os.Executable()
	if err != nil {
		return err
	}
	cmd := exec.Command(self, "delivery-host", root, id)
	return execution.StartDetached(cmd)
}

func pinnedGit(a []string) error { return delivery.PinnedGit(a) }
