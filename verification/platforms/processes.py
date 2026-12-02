"""Run two offline fixture tasks through the native CLI on Windows or Linux."""
import argparse
from collections import Counter
import ctypes
import json
import os
from pathlib import Path
import platform
import shutil
import subprocess
import time


def wait_for(check, description, timeout=20):
    until = time.monotonic() + timeout
    while time.monotonic() < until:
        value = check()
        if value:
            return value
        time.sleep(0.12)
    raise RuntimeError(f"Timed out waiting for {description}")


def alive(pid):
    if os.name == "nt":
        import ctypes.wintypes as wt
        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel.OpenProcess.argtypes = [wt.DWORD, wt.BOOL, wt.DWORD]
        kernel.OpenProcess.restype = wt.HANDLE
        kernel.WaitForSingleObject.argtypes = [wt.HANDLE, wt.DWORD]
        kernel.WaitForSingleObject.restype = wt.DWORD
        kernel.CloseHandle.argtypes = [wt.HANDLE]
        handle = kernel.OpenProcess(0x00100000, False, pid)  # SYNCHRONIZE
        if not handle:
            if ctypes.get_last_error() == 87:  # PID no longer exists
                return False
            raise ctypes.WinError(ctypes.get_last_error())
        try:
            result = kernel.WaitForSingleObject(handle, 0)
            if result not in (0, 258):
                raise ctypes.WinError(ctypes.get_last_error())
            return result == 258
        finally:
            kernel.CloseHandle(handle)
    stat = Path(f"/proc/{pid}/stat")
    try:
        return stat.read_text().rsplit(")", 1)[1].split()[0] != "Z"
    except FileNotFoundError:
        return False


def require(value, message):
    if not value:
        raise RuntimeError(message)


def write_json(path, obj):
    path.write_text(json.dumps(obj, indent=2, ensure_ascii=False), encoding="utf-8")


def verify(binary, fixture, out, require_cancel):
    out.mkdir(parents=True, exist_ok=False)
    folder = out / "中文 路径"
    folder.mkdir()
    cli = folder / ("codex.exe" if os.name == "nt" else "codex")
    shutil.copy2(fixture, cli)
    Path(str(cli) + ".version").write_text("codex offline-fixture 1")
    # A scan can probe other PATH entries and known locations. Use a fresh test profile.
    profile = folder / "profile"
    profile.mkdir()
    env = dict(os.environ, HOME=str(profile), USERPROFILE=str(profile),
               PATH=str(folder), CODEX_HOME=str(profile / ".codex"))
    runs, observer = folder / "runs", folder / "observer"

    def command(*args, data=None, check=True):
        return subprocess.run([binary, *args], env=env, input=data, encoding="utf-8",
                              capture_output=True, check=check, timeout=10)

    def observe(run):
        return json.loads(command("observe", runs, run).stdout)

    rows = json.loads(command("scan").stdout)
    row = next(r for r in rows if r["id"] == "codex")
    require(Path(row["path"]) == cli and row["version"] == "codex offline-fixture 1"
            and row["status"] == "detected", row)
    report = dict(system=platform.platform(), machine=platform.machine(), discovery=rows,
                  upstream="offline fixture", cancellation="not tested")
    requests, pids, sessions = {}, {}, {}
    try:
        for key in ("a", "b"):
            workspace = folder / ("工作区 " + key)
            workspace.mkdir()
            req = dict(run=key, task="task-" + key, workspace=str(workspace),
                       executable=str(cli), prompt="验收 文本 " + key)
            requests[key] = req
            command("start", runs, data=json.dumps(req, ensure_ascii=False))
        for key, req in requests.items():
            workspace = Path(req["workspace"])
            wait_for(lambda: (workspace / "child.pid").is_file() and (workspace / "child.pid").stat().st_size,
                     "fixture child")
            snap = wait_for(lambda: (s if (s := observe(key)).get("session") else None), "streamed session")
            sessions[key] = snap["session"]
            pids[key] = [next(e["pid"] for e in snap["events"] if e["type"] == kind)
                         for kind in ("started", "upstream_started")]
            pids[key].append(int((workspace / "child.pid").read_text()))
            require(snap["request"] == req and all(alive(pid) for pid in pids[key]), snap)
        require(sessions["a"] != sessions["b"] and len(set(pids["a"] + pids["b"])) == 6, pids)
        report.update(pids=pids, sessions=sessions)
        # Drive the product operation, then inspect host, upstream and child.
        stop_request = json.dumps(dict(request_id="stop-a", execution_id="a"))
        result = command("stop", runs, data=stop_request, check=False)
        report["cancel_exit"] = result.returncode
        report["cancel_diagnostic"] = result.stderr.strip()
        missing_command = "usage:" in result.stderr and "stop" not in result.stderr
        if result.returncode and (missing_command or "stop_unsupported" in result.stderr):
            report["cancellation"] = "unavailable in this build"
            Path(requests["a"]["workspace"], "release").touch()
        else:
            require(result.returncode == 0, result.stderr)
            command("stop", runs, data=stop_request)  # retry the same request
            wait_for(lambda: all(not alive(pid) for pid in pids["a"]), "all cancelled task processes to exit")
            require(not (runs / "a" / "delivery.txt").exists(), "cancelled task delivered")
            require(observe("a")["last_confirmed_state"] == "stopped", "missing stopped receipt")
            report["cancellation"] = "tree exited"
        require(all(alive(pid) for pid in pids["b"]), "task b interrupted")
        require(not (runs / "b" / "delivery.txt").exists(), "task b delivered before release")
        Path(requests["b"]["workspace"], "release").touch()
        keys = ("a", "b") if report["cancellation"].startswith("unavailable") else ("b",)
        for key in keys:
            wait_for(lambda: any(e["type"] == "delivered" for e in observe(key)["events"]), "one delivery")
            command("start", runs, data=json.dumps(requests[key], ensure_ascii=False))
        snaps = json.loads(command("reconnect", runs, observer).stdout)
        require({s["request"]["run"] for s in snaps} == set(requests), snaps)
        for s in snaps:
            key = s["request"]["run"]
            require(s["request"] == requests[key] and s["session"] == sessions[key], s)
            if key in keys:
                counts = Counter(e["type"] for e in s["events"])
                require(counts["started"] == counts["upstream_started"] == counts["delivered"] == 1, counts)
                artifact = Path(s["artifact"])
                require(artifact == runs / key / "delivery.txt" and
                        artifact.read_text(encoding="utf-8") == requests[key]["prompt"], artifact)
        report["reconnected"] = snaps
        report["isolation_and_reconnect"] = "passed"
        print("PASS two independent process trees, streamed IDs, UTF-8 delivery and reconnect")
        print("Cancellation:", report["cancellation"])
        require(not require_cancel or report["cancellation"] == "tree exited", "product cancellation is required")
    except Exception as error:
        report["error"] = str(error)
        raise
    finally:
        for req in requests.values():
            Path(req["workspace"], "release").touch()
        write_json(out / "result.json", report)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("binary", "fixture", "out"):
        parser.add_argument(name, type=Path)
    parser.add_argument("--require-cancel", action="store_true")
    args = parser.parse_args()
    verify(args.binary.resolve(), args.fixture.resolve(), args.out.resolve(), args.require_cancel)
