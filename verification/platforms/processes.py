"""Run two offline fixture tasks through the native CLI on Windows or Linux."""
import argparse
from collections import Counter
import ctypes
from datetime import datetime, timezone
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


def linux_process(pid):
    try:
        fields = Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()
        return dict(pid=pid, state=fields[0], parent=int(fields[1]), group=int(fields[2]))
    except FileNotFoundError:
        return None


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
    proc = linux_process(pid)
    return proc is not None and proc["state"] != "Z"


def exited(pid):
    # Linux must also reap zombies. On Windows the process handle becomes signalled.
    return not alive(pid) if os.name == "nt" else linux_process(pid) is None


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
               PATH=str(folder), CODEX_HOME=str(profile / ".codex"),
               CREW_FIXTURE_AUDIT=str(out / "fixture.jsonl"))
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
                  upstream="offline Codex CLI fixture", authenticated=False,
                  model_execution=False, cancellation="not tested")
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
        if os.name != "nt":
            trees = {k: [linux_process(pid) for pid in ids] for k, ids in pids.items()}
            for host, upstream, child in trees.values():
                require(upstream["parent"] == host["pid"] and child["parent"] == upstream["pid"], trees)
                require(child["group"] == upstream["group"], trees)
            require(trees["a"][1]["group"] != trees["b"][1]["group"], trees)
            report["linux_trees_before"] = trees
        # Drive the product operation, then inspect host, upstream and child.
        stop_request = dict(request_id="stop-a", execution_id="a")

        def stop(request):
            called = datetime.now(timezone.utc).isoformat()
            result = command("stop", runs, data=json.dumps(request), check=False)
            report.setdefault("stop_calls", []).append(dict(called_at=called, request=request,
                                                          exit=result.returncode, diagnostic=result.stderr.strip()))
            return result

        result = stop(stop_request)
        report["cancel_exit"] = result.returncode
        report["cancel_diagnostic"] = result.stderr.strip()
        missing_command = "usage:" in result.stderr and "stop" not in result.stderr
        if result.returncode and (missing_command or "stop_unsupported" in result.stderr):
            report["cancellation"] = "unavailable in this build"
            Path(requests["a"]["workspace"], "release").touch()
        else:
            require(result.returncode == 0, result.stderr)
            require(stop(stop_request).returncode == 0, "repeat stop failed")
            wait_for(lambda: all(exited(pid) for pid in pids["a"]), "stopped task processes to exit and be reaped")
            stopped = observe("a")
            require(stopped["last_confirmed_state"] == "stopped" and stopped["stop_request"] == stop_request, stopped)
            receipts = [e for e in stopped["events"] if e["type"] == "stopped"]
            require(len(receipts) == 1 and receipts[0]["source"] == "host" and
                    receipts[0]["id"] == "stop-a" and receipts[0]["pid"] == pids["a"][1], receipts)
            require(not stopped.get("artifact") and not (runs / "a" / "delivery.txt").exists(), stopped)
            require(stop(stop_request).returncode == 0, "repeat stop after exit failed")
            conflict = stop(dict(request_id="another-stop", execution_id="a"))
            require(conflict.returncode != 0 and conflict.stderr.strip() == "stop_already_requested", conflict)
            report["cancellation"] = "tree exited"
        report["b_alive_before_release"] = [alive(pid) for pid in pids["b"]]
        require(all(report["b_alive_before_release"]), "task b interrupted")
        require(not (runs / "b" / "delivery.txt").exists(), "task b delivered before release")
        require("stop_request" not in observe("b"), "another run received the stop")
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
                require(s["last_confirmed_state"] == "delivered" and not s.get("failure_code"), s)
                require(counts["started"] == counts["upstream_started"] == counts["delivered"] == 1, counts)
                artifact = Path(s["artifact"])
                require(artifact == runs / key / "delivery.txt" and
                        artifact.read_text(encoding="utf-8") == requests[key]["prompt"], artifact)
            else:
                require(s["events"] == stopped["events"] and s["stop_request"] == stop_request and
                        s["last_confirmed_state"] == "stopped" and not s.get("artifact"), s)
        wait_for(lambda: all(exited(pid) for group in pids.values() for pid in group),
                 "both finished process trees to disappear")
        report["pids_confirmed_exited"] = pids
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
