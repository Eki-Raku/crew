package mvp

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"unicode/utf8"

	"crew.local/desktop/internal/native"
	"crew.local/runtime/projectrun"
)

func (d *Service) DispatchProject(request string) (string, error) {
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
	response, err := projectrun.Dispatch(d.ctx, store, d.org.root, worker, json.RawMessage(request))
	return string(response), err
}

func (d *Service) StopProject(request string) (string, error) {
	d.org.mu.Lock()
	defer d.org.mu.Unlock()
	store, err := d.domainStore()
	if err != nil {
		return "", err
	}
	response, err := projectrun.Stop(d.ctx, store, d.org.root, json.RawMessage(request))
	return string(response), err
}

func (d *Service) ProjectArtifact(project, execution, id string) (string, error) {
	d.org.mu.Lock()
	defer d.org.mu.Unlock()
	store, err := d.domainStore()
	if err != nil {
		return "", err
	}
	b, err := projectrun.ReadArtifact(d.ctx, store, project, execution, id)
	if err != nil {
		return "", err
	}
	if !utf8.Valid(b) {
		return "", errors.New("当前预览仅支持文本产物")
	}
	return string(b), nil
}

func (d *Service) OpenProjectNativeSession(project, employee, run, session string, confirmClosed bool) error {
	if err := native.CheckProjectSessionPlatform(); err != nil {
		return err
	}
	d.org.mu.Lock()
	defer d.org.mu.Unlock()
	store, err := d.domainStore()
	if err != nil {
		return err
	}
	return native.OpenProjectSession(d.ctx, store, d.org.root, project, employee, run, session, confirmClosed)
}

func (d *Service) recoverProjects() error {
	d.org.mu.Lock()
	defer d.org.mu.Unlock()
	s, err := d.domainStore()
	if err != nil {
		return err
	}
	worker, err := os.Executable()
	if err != nil {
		return err
	}
	raw, err := s.Call(d.ctx, json.RawMessage(`{"version":"crew.v1","kind":"request","request_id":"startup-projects","op":"workspace.read","data":{}}`))
	if err != nil {
		return err
	}
	var env struct {
		OK   bool
		Data struct{ Projects []struct{ ID string } }
	}
	if err = json.Unmarshal(raw, &env); err != nil {
		return err
	}
	if !env.OK {
		return errors.New("无法读取待恢复项目")
	}
	var failures []error
	for _, p := range env.Data.Projects {
		if err = projectrun.Recover(d.ctx, s, d.org.root, worker, p.ID); err != nil {
			failures = append(failures, fmt.Errorf("项目 %s: %w", p.ID, err))
		}
	}
	return errors.Join(failures...)
}

// RecordProjectAcceptance binds the user's inspection to the displayed artifact version.
func (d *Service) RecordProjectAcceptance(decision projectrun.AcceptanceDecision) error {
	d.org.mu.Lock()
	defer d.org.mu.Unlock()
	store, err := d.domainStore()
	if err != nil {
		return err
	}
	return projectrun.RecordAcceptance(d.ctx, store, d.org.root, decision)
}
