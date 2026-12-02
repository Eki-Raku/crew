//go:build windows

package execution

import (
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

// PROC_THREAD_ATTRIBUTE_JOB_LIST is defined by the Windows SDK (Windows 10+).
// Unlike assigning a running process to a job, creation-time membership covers
// descendants spawned by the very first instructions of the upstream.
const procThreadAttributeJobList = 0x0002000d
const crewStopExitCode uint32 = 0xe0435257

type upstreamTree struct {
	cmd      *exec.Cmd
	job      windows.Handle
	process  windows.Handle
	id       int
	stdout   *os.File
	waited   bool
	exitCode uint32
}

func newUpstreamTree(cmd *exec.Cmd) *upstreamTree { return &upstreamTree{cmd: cmd} }

func (t *upstreamTree) stdoutPipe() (io.ReadCloser, error) {
	reader, writer, err := os.Pipe()
	if err == nil {
		t.stdout = writer
	}
	return reader, err
}

func (t *upstreamTree) pid() int { return t.id }

func environmentBlock(env []string) ([]uint16, error) {
	env = append([]string(nil), env...)
	sort.SliceStable(env, func(i, j int) bool { return strings.ToUpper(env[i]) < strings.ToUpper(env[j]) })
	var block []uint16
	for _, value := range env {
		entry, err := windows.UTF16FromString(value)
		if err != nil {
			return nil, err
		}
		block = append(block, entry...)
	}
	if len(block) == 0 {
		block = append(block, 0)
	}
	return append(block, 0), nil
}

func (t *upstreamTree) start() error {
	if t.cmd.Err != nil {
		return t.cmd.Err
	}
	if !filepath.IsAbs(t.cmd.Path) {
		return errors.New("upstream requires an absolute executable path")
	}
	path, err := windows.UTF16PtrFromString(t.cmd.Path)
	if err != nil {
		return err
	}
	argv, err := windows.UTF16PtrFromString(windows.ComposeCommandLine(t.cmd.Args))
	if err != nil {
		return err
	}
	dir, err := windows.UTF16PtrFromString(t.cmd.Dir)
	if err != nil {
		return err
	}
	env, err := environmentBlock(t.cmd.Environ())
	if err != nil {
		return err
	}
	stderr, ok := t.cmd.Stderr.(*os.File)
	if !ok || t.stdout == nil {
		return errors.New("upstream requires an output pipe and diagnostic file")
	}
	t.job, err = windows.CreateJobObject(nil, nil)
	if err != nil {
		return err
	}
	var limits windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION
	limits.BasicLimitInformation.LimitFlags = windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
	if _, err = windows.SetInformationJobObject(t.job, windows.JobObjectExtendedLimitInformation,
		uintptr(unsafe.Pointer(&limits)), uint32(unsafe.Sizeof(limits))); err != nil {
		return err
	}
	attrs, err := windows.NewProcThreadAttributeList(2)
	if err != nil {
		return err
	}
	defer attrs.Delete()
	job := t.job
	if err = attrs.Update(procThreadAttributeJobList, unsafe.Pointer(&job), unsafe.Sizeof(job)); err != nil {
		return err
	}
	input, feed, err := os.Pipe()
	if err != nil {
		return err
	}
	defer input.Close()
	defer func() {
		if t.id == 0 {
			feed.Close()
		}
	}()
	// Only these three duplicates can be inherited. The job handle stays
	// non-inheritable, owned solely by the independent execution host.
	var handles [3]windows.Handle
	for i, f := range []*os.File{input, t.stdout, stderr} {
		err = windows.DuplicateHandle(windows.CurrentProcess(), windows.Handle(f.Fd()),
			windows.CurrentProcess(), &handles[i], 0, true, windows.DUPLICATE_SAME_ACCESS)
		runtime.KeepAlive(f)
		if err != nil {
			return err
		}
		defer windows.CloseHandle(handles[i])
	}
	if err = attrs.Update(windows.PROC_THREAD_ATTRIBUTE_HANDLE_LIST, unsafe.Pointer(&handles[0]), unsafe.Sizeof(handles)); err != nil {
		return err
	}
	si := windows.StartupInfoEx{ProcThreadAttributeList: attrs.List()}
	si.Cb = uint32(unsafe.Sizeof(si))
	si.Flags = windows.STARTF_USESTDHANDLES
	si.StdInput, si.StdOutput, si.StdErr = handles[0], handles[1], handles[2]
	var pi windows.ProcessInformation
	flags := uint32(windows.DETACHED_PROCESS | windows.CREATE_NEW_PROCESS_GROUP | windows.EXTENDED_STARTUPINFO_PRESENT | windows.CREATE_UNICODE_ENVIRONMENT)
	if err = windows.CreateProcess(path, argv, nil, nil, true, flags, &env[0], dir, &si.StartupInfo, &pi); err != nil {
		return err
	}
	windows.CloseHandle(pi.Thread)
	t.process, t.id = pi.Process, int(pi.ProcessId)
	t.stdout.Close()
	t.stdout = nil
	// The native adapters supply a finite strings.Reader, or nil for arguments-only CLIs.
	go func() {
		defer feed.Close()
		if t.cmd.Stdin != nil {
			_, _ = io.Copy(feed, t.cmd.Stdin)
		}
	}()
	return nil
}

// JOBOBJECT_BASIC_ACCOUNTING_INFORMATION in winnt.h.
type jobAccounting struct {
	UserTime, KernelTime, PeriodUserTime, PeriodKernelTime                int64
	PageFaults, TotalProcesses, ActiveProcesses, TotalTerminatedProcesses uint32
}

func (t *upstreamTree) activeProcesses() (uint32, error) {
	var info jobAccounting
	err := windows.QueryInformationJobObject(t.job, windows.JobObjectBasicAccountingInformation,
		uintptr(unsafe.Pointer(&info)), uint32(unsafe.Sizeof(info)), nil)
	return info.ActiveProcesses, err
}

func (t *upstreamTree) stop() error {
	// A late request for an already-empty job must not count as an OS stop.
	n, err := t.activeProcesses()
	if err != nil {
		return err
	}
	if n == 0 {
		return os.ErrProcessDone
	}
	return windows.TerminateJobObject(t.job, crewStopExitCode)
}

func (t *upstreamTree) wait(finishStop func() string) (string, error) {
	// The watcher owns a job handle independent of PID lifetime. Keep watching
	// even if the upstream closes stdout before it finishes.
	state, err := windows.WaitForSingleObject(t.process, windows.INFINITE)
	stoppedBy := finishStop()
	if err != nil {
		return stoppedBy, err
	}
	if state != windows.WAIT_OBJECT_0 {
		return stoppedBy, fmt.Errorf("unexpected process wait status %d", state)
	}
	t.waited = true
	if err = windows.GetExitCodeProcess(t.process, &t.exitCode); err != nil {
		return stoppedBy, err
	}
	if t.exitCode != 0 {
		return stoppedBy, fmt.Errorf("upstream exit code %d", t.exitCode)
	}
	return stoppedBy, nil
}

func (t *upstreamTree) confirmed() bool {
	if !t.waited || t.exitCode != crewStopExitCode {
		return false
	}
	// TerminateJobObject can return while descendants are still exiting.
	for deadline := time.Now().Add(5 * time.Second); ; {
		n, err := t.activeProcesses()
		if err != nil {
			return false
		}
		if n == 0 {
			return true
		}
		if time.Now().After(deadline) {
			return false
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func (t *upstreamTree) close() {
	if t.stdout != nil {
		t.stdout.Close()
	}
	if t.job != 0 {
		windows.CloseHandle(t.job) // last handle cleans up remaining owned descendants
	}
	if t.process != 0 {
		windows.CloseHandle(t.process)
	}
}
