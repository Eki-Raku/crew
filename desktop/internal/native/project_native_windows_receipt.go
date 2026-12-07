package native

import (
	"bufio"
	"context"
	"errors"
	"io"
	"os"
	"os/exec"
	"strings"
)

const (
	windowsWindowStarted = "started"
	windowsWindowTicket  = "ticket"
	windowsWindowBusy    = "busy"
	windowsWindowBinding = "binding"
	windowsWindowTarget  = "target"
	windowsWindowConsole = "console"
	windowsWindowHistory = "history"
	windowsWindowProfile = "profile"
	windowsWindowCLI     = "cli"
	windowsWindowExpired = "expired"
)

var windowsWindowTimeout = errors.New("等待 Windows 原生 CLI 启动超时，请确认窗口状态后重试")
var windowsWindowNoReceipt = errors.New("Windows 原生会话助手未返回有效的启动回执")
var windowsWindowHelperFailed = errors.New("无法启动 Windows 原生会话助手")

var windowsWindowFailures = map[string]error{
	windowsWindowTicket:  nativeWindowExpired,
	windowsWindowBusy:    nativeWindowBusy,
	windowsWindowBinding: nativeUnbound,
	windowsWindowTarget:  errors.New("Windows 原执行的 CLI 或工作目录无法核实"),
	windowsWindowConsole: errors.New("无法打开或连接 Windows 控制台"),
	windowsWindowHistory: errors.New("无法核实 Windows 原会话的本地历史"),
	windowsWindowProfile: errors.New("无法核实 Windows 原会话的 CLI 安装、配置或渠道"),
	windowsWindowCLI:     errors.New("Windows 无法启动原生 CLI 或移交会话锁"),
	windowsWindowExpired: windowsWindowTimeout,
}

// The helper has two private pipes for this launch. It keeps the started CLI
// only after the workbench accepts the receipt on the same pair of pipes.
type windowsNativeStartup struct {
	nonce    string
	ack      io.ReadCloser
	receipt  io.WriteCloser
	reported bool
}

func (s *windowsNativeStartup) close() {
	_ = s.ack.Close()
	_ = s.receipt.Close()
}

func (s *windowsNativeStartup) report(status string) error {
	s.reported = true
	_, err := io.WriteString(s.receipt, s.nonce+" "+status+"\n")
	_ = s.receipt.Close()
	return err
}

func (s *windowsNativeStartup) accept() error {
	defer s.ack.Close()
	if err := s.report(windowsWindowStarted); err != nil {
		return windowsWindowNoReceipt
	}
	ack, err := readWindowsStartupLine(s.ack)
	if err != nil || ack != s.nonce {
		return windowsWindowNoReceipt
	}
	return nil
}

func readWindowsStartupLine(r io.Reader) (string, error) {
	line, err := bufio.NewReader(io.LimitReader(r, 128)).ReadString('\n')
	return strings.TrimSuffix(line, "\n"), err
}

func startWindowsNativeHelper(ctx context.Context, nonce string, cmd *exec.Cmd) error {
	if ctx.Err() != nil {
		return windowsWindowTimeout
	}
	childAck, ack, err := os.Pipe()
	if err != nil {
		return windowsWindowNoReceipt
	}
	receipt, childReceipt, err := os.Pipe()
	if err != nil {
		_ = childAck.Close()
		_ = ack.Close()
		return windowsWindowNoReceipt
	}
	cmd.Stdin, cmd.Stdout = childAck, childReceipt
	err = cmd.Start()
	_ = childAck.Close()
	_ = childReceipt.Close()
	if err != nil {
		_ = ack.Close()
		_ = receipt.Close()
		return windowsWindowHelperFailed
	}
	go func() { _ = cmd.Wait() }()
	return waitWindowsNativeStartup(ctx, nonce, receipt, ack)
}

func waitWindowsNativeCLI(cmd *exec.Cmd, accept func() error) error {
	if accept != nil {
		if err := accept(); err != nil {
			_ = cmd.Process.Kill()
			_ = cmd.Wait()
			return err
		}
	}
	return cmd.Wait()
}

func waitWindowsNativeStartup(ctx context.Context, nonce string, receipt io.ReadCloser, ack io.WriteCloser) error {
	defer ack.Close()
	defer receipt.Close()
	result := make(chan string, 1)
	go func() {
		line, err := readWindowsStartupLine(receipt)
		if err != nil {
			line = ""
		}
		result <- line
	}()
	select {
	case line := <-result:
		if ctx.Err() != nil {
			return windowsWindowTimeout
		}
		token, status, _ := strings.Cut(line, " ")
		if token != nonce {
			return windowsWindowNoReceipt
		}
		if status != windowsWindowStarted {
			if err := windowsWindowFailures[status]; err != nil {
				return err
			}
			return windowsWindowNoReceipt
		}
		if _, err := io.WriteString(ack, nonce+"\n"); err != nil {
			return windowsWindowNoReceipt
		}
		return nil
	case <-ctx.Done():
		return windowsWindowTimeout
	}
}
