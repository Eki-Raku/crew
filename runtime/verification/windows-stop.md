# Windows 本机任务停止验收

使用分配给 Crew 的 Windows 10/11 x64、普通测试用户、Go 和本地 NTFS 工作区。从仓库根目录运行 PowerShell 脚本。它会打印 Windows 版本和架构，并调用仅在 Windows 编译的原生测试。预期看到 TestWindowsJobOwnedStop 通过并返回退出码 0。

~~~powershell
.\runtime\verification\windows-stop.ps1
~~~

已有预编译测试程序的机器也可直接运行以下命令，测试程序自行充当离线上游及其子进程。

~~~powershell
.\crew-windows-stop.test.exe -test.v -test.count=1 -test.timeout=90s -test.run '^TestWindowsJobOwnedStop$'
~~~

测试中的两个派发进程启动独立宿主并退出。A 和 B 在带中文及空格的不同工作区并行运行。A 发出会话后主动关闭 stdout 并继续等待其子进程。对 A 重复提交同一停止票据，测试等待已持有的宿主、上游和子进程句柄都变为有信号状态，再核对一个停止事件及空产物。B 的三个进程应继续，随后 B 独立交付原文。对已经交付的 B 提交停止请求，其终态和产物应保持。完整 Wails 桌面退出、真实上游登录和 Windows 实机结果分别记录。

生产代码用每个执行宿主专有的匿名 Job 管理上游。创建进程时即指定 Job，只允许子进程继承标准输入、输出、错误三个句柄。启动遭遇操作系统限制时返回错误。停止票据被接受后，宿主调用 TerminateJobObject。只有宿主取得预定的上游退出码，且查询到 Job 活跃成员数为零，才写入 stopped。执行宿主持有 Job 句柄，关闭聚合界面不关闭这个句柄。[Microsoft Job Objects](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects) · [进程创建属性](https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-updateprocthreadattribute) · [终止 Job](https://learn.microsoft.com/en-us/windows/win32/api/jobapi2/nf-jobapi2-terminatejobobject)

候选基于 3b16ac3。交叉构建和静态检查已覆盖 Windows x64；原生 Windows 仍待在已授权机器上运行上述用例，并补充完整桌面退出后恢复同一任务的实测。
