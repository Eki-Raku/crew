package main

import (
	"context"
	"crew.local/runtime/projectrun"
	"crypto/sha256"
	"embed"
	"fmt"
	"log"
	"os"
	"sync"

	"crew.local/runtime/discovery"
	"github.com/wailsapp/wails/v2"
	"github.com/wailsapp/wails/v2/pkg/options"
	"github.com/wailsapp/wails/v2/pkg/options/assetserver"
)

//go:embed all:frontend/dist
var assets embed.FS

type Desktop struct {
	ctx          context.Context
	org          organization
	chats        sync.Mutex
	tasks        taskStore
	pathsMu      sync.Mutex
	paths        map[string]string
	quotaMu      sync.Mutex
	quotaSamples map[string]mvpQuotaInfo
}

func (d *Desktop) ScanApplications() []discovery.Application {
	d.pathsMu.Lock()
	defer d.pathsMu.Unlock()
	if len(d.paths) == 0 {
		return discovery.Scan(d.ctx)
	}
	return discovery.ScanWithPaths(d.ctx, d.paths)
}

func main() {
	windowCommands := map[string]string{
		claudeWindowCommand:      "claude",
		codexWindowCommand:       "codex",
		antigravityWindowCommand: "antigravity",
	}
	if len(os.Args) > 1 && windowCommands[os.Args[1]] != "" {
		harness := windowCommands[os.Args[1]]
		if err := runNativeWindowHelper(harness, os.Args[2:]); err != nil {
			log.Fatal(err)
		}
		return
	}
	if handled, err := projectrun.WorkerCommand(context.Background(), os.Args[1:]); handled {
		if err != nil {
			log.Fatal(err)
		}
		return
	}
	desktop := &Desktop{}
	root, err := machineRoot()
	if err != nil {
		log.Fatal(err)
	}
	lockID := fmt.Sprintf("org.crew.workbench.desktop.%x", sha256.Sum256([]byte(root)))
	err = wails.Run(&options.App{
		Title: "Crew 工作台", Width: 1240, Height: 810, MinWidth: 820, MinHeight: 540,
		SingleInstanceLock: &options.SingleInstanceLock{UniqueId: lockID},
		AssetServer:        &assetserver.Options{Assets: assets},
		OnStartup:          desktop.startup, OnShutdown: desktop.shutdown, Bind: []interface{}{desktop},
	})
	if err != nil {
		log.Fatal(err)
	}
}
