package native

import (
	"debug/pe"
	"errors"
	"path/filepath"
	"strings"

	"crew.local/runtime/execution"
)

var windowsNativeExecutableUnavailable = errors.New("Windows 原生会话需要原执行绑定的本机 .exe 程序")

func checkWindowsNativeTarget(r execution.Request) error {
	if !windowsDrivePath(r.Executable) || !strings.EqualFold(filepath.Ext(r.Executable), ".exe") {
		return windowsNativeExecutableUnavailable
	}
	if !windowsDrivePath(r.Workspace) {
		return errors.New("Windows 原生会话需要原工作区位于本机盘符路径")
	}
	p, err := pe.Open(r.Executable)
	if err != nil {
		return windowsNativeExecutableUnavailable
	}
	defer p.Close()
	if p.OptionalHeader == nil || p.FileHeader.Characteristics&pe.IMAGE_FILE_DLL != 0 {
		return windowsNativeExecutableUnavailable
	}
	return nil
}

// Only accept absolute drive paths. Volume-relative paths, UNC paths, device
// namespaces and alternate streams are outside the Windows terminal route.
func windowsDrivePath(path string) bool {
	if len(path) < 3 || path[1] != ':' || (path[2] != '\\' && path[2] != '/') {
		return false
	}
	letter := path[0] | 0x20
	return letter >= 'a' && letter <= 'z' && !strings.ContainsAny(path[2:], ":\x00\r\n")
}
