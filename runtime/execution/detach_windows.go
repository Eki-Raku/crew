package execution

import (
	"os/exec"
	"syscall"
)

func detach(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: 0x00000008 | syscall.CREATE_NEW_PROCESS_GROUP}
}

func stopGroup(cmd *exec.Cmd) error    { return syscall.EWINDOWS }
func confirmedStop(cmd *exec.Cmd) bool { return false }
