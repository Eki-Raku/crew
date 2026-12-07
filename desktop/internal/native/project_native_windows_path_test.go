package native

import (
	"io"
	"slices"
	"strings"
	"testing"

	"crew.local/runtime/domain"
)

func TestWindowsNativeSessionPaths(t *testing.T) {
	const workspace = `D:\项目 路径\资料 #100% & '正文'`
	if !windowsDrivePath(workspace) {
		t.Fatal("valid Windows work directory was rejected")
	}
	for _, path := range []string{`D:目录`, `\\host\share\目录`, `\\?\D:\目录`, `D:\目录:流`, "/home/work", "1:/dir"} {
		if windowsDrivePath(path) {
			t.Errorf("unsupported Windows path accepted: %q", path)
		}
	}
	for _, raw := range []string{
		"file:///D:/项目%20路径/资料%20%23100%25%20%26%20%27正文%27",
		"file:///D%3A/项目%20路径/资料%20%23100%25%20%26%20%27正文%27",
	} {
		if got := antigravityWorkspacePath(raw, "windows"); got != workspace {
			t.Errorf("got %q for %s", got, raw)
		}
	}
	for _, raw := range []string{"file:///home/work", "file://host/D:/work", "file:////host/share", "file:../work",
		"file:///D:/work:stream", "file:///D:/work%5Cother", "file:///D:/work?param=value", "file:///D:/work#other"} {
		if got := antigravityWorkspacePath(raw, "windows"); got != "" {
			t.Errorf("unsupported Windows URI accepted: %s", raw)
		}
	}
	if got := antigravityWorkspacePath("file:///home/dir%20space", "linux"); got != "/home/dir space" {
		t.Fatalf("POSIX history path changed: %s", got)
	}
	if got := antigravityReadOnlyURI(`D:\测试 数据\会话 #.db`, "windows"); got != "file:///D:/%E6%B5%8B%E8%AF%95%20%E6%95%B0%E6%8D%AE/%E4%BC%9A%E8%AF%9D%20%23.db?mode=ro" {
		t.Fatalf("Windows SQLite URI = %q", got)
	}
}

func TestWindowsNativeHelperArgsPreserveWindowsPaths(t *testing.T) {
	const program = `C:\Crew 程序\Crew.exe`
	const root = `D:\项目 数据\目录 ' & ; %`
	const id = "019b8175-9011-71b3-b8af-dec3211ce000"
	for harness, command := range map[string]string{
		"codex": codexWindowCommand, "claude": claudeWindowCommand, "antigravity": antigravityWindowCommand,
	} {
		ticket := nativeWindowTicket{Binding: domain.SessionBinding{Harness: harness, NativeID: id}, Nonce: "test-ticket"}
		want := []string{program, command, root, id, ticket.Nonce}
		if args := nativeWindowArgs(program, root, ticket); !slices.Equal(args, want) {
			t.Errorf("%s args = %q, want %q", harness, args, want)
		}
	}
}

func TestCodexLoginStatusMatchesWindowsLines(t *testing.T) {
	for s, want := range map[string]bool{
		"Logged in using ChatGPT\r\n": true, "warning\r\nLogged in using ChatGPT\r\n": true,
		"Logged in using ChatGPT\r\r\n": false, "Logged in using ChatGPT\r\nAPI key configured\r\n": false,
	} {
		var status codexStatusMatch
		_, _ = io.Copy(&status, strings.NewReader(s))
		if got := status.chatGPT && status.matched == 0; got != want {
			t.Errorf("classify %q: %v, want %v", s, got, want)
		}
	}
}
