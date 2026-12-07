package main

import (
	"context"
	"crypto/sha256"
	"embed"
	"fmt"
	"log"
	"os"

	"crew.local/desktop/internal/localstate"
	"crew.local/desktop/internal/native"
	"crew.local/runtime/projectrun"
	"github.com/wailsapp/wails/v2"
	"github.com/wailsapp/wails/v2/pkg/options"
	"github.com/wailsapp/wails/v2/pkg/options/assetserver"
	"github.com/wailsapp/wails/v2/pkg/options/mac"
)

//go:embed all:frontend/dist
var assets embed.FS

func main() {
	if handled, err := native.HandleWindowCommand(os.Args[1:]); handled {
		if err != nil {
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
	root, err := localstate.Root()
	if err != nil {
		log.Fatal(err)
	}
	size := loadWindowSize(root)
	lockID := fmt.Sprintf("org.crew.workbench.desktop.%x", sha256.Sum256([]byte(root)))
	err = wails.Run(&options.App{
		Title: "Crew 工作台", Width: size.Width, Height: size.Height, MinWidth: minWindowWidth, MinHeight: minWindowHeight,
		// A non-nil Mac block enables the native zoom (green) button; without it Wails disables it.
		Mac:                &mac.Options{},
		OnBeforeClose:      func(ctx context.Context) bool { desktop.rememberWindowSize(ctx, root); return false },
		SingleInstanceLock: &options.SingleInstanceLock{UniqueId: lockID},
		AssetServer:        &assetserver.Options{Assets: assets},
		OnStartup:          desktop.service.Startup, OnShutdown: desktop.service.Shutdown, Bind: []interface{}{desktop},
	})
	if err != nil {
		log.Fatal(err)
	}
}
