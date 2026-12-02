"""Drive the installed Linux GTK/WebKit window with AT-SPI and real X11 input."""
from collections import Counter
from gi.repository import Gio, GLib
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import time

import pyatspi as at

from processes import alive, linux_process, require, wait_for, write_json

out = Path("/evidence")
home = Path.home()
data = home / "工作台 数据"
bin_dir = home / "工具 目录"
bin_dir.mkdir()
program = bin_dir / "codex"
os.environ.update(PATH=str(bin_dir) + os.pathsep + os.environ["PATH"],
                  CREW_DESKTOP_DATA_DIR=str(data), GTK_MODULES="gail:atk-bridge",
                  CREW_FIXTURE_AUDIT=str(out / "fixture.jsonl"))
desktop = at.Registry.getDesktop(0)
report = {"display": os.environ["DISPLAY"], "home": str(home), "trials": []}


def tree():
    def visit(node):
        try:
            yield node
            for child in node:
                if child:
                    yield from visit(child)
        except (RuntimeError, LookupError):
            return
    for app in desktop:
        if app:
            yield from visit(app)


def node_text(node):
    try:
        text = node.name or ""
        if "Text" in node.get_interfaces():
            interface = node.queryText()
            text += " " + interface.getText(0, min(interface.characterCount, 4096))
    except GLib.Error as error:
        # WebKit can replace an accessible between querying its length and reading it.
        missing_text = "No such interface" in error.message and "org.a11y.atspi.Text" in error.message
        if error.domain == "atspi_error" and ("no longer exists" in error.message or missing_text):
            return ""
        raise
    return text.strip()


def visible(label, role=None):
    for node in tree():
        if role and node.getRoleName() not in role.split("|"):
            continue
        if label in node_text(node) and node.getState().contains(at.STATE_SHOWING):
            return node


def find(label, role=None):
    return wait_for(lambda: visible(label, role), f"visible {role or 'item'} {label}")


def click(label, role="button|toggle button"):
    node = find(label, role)
    r = node.queryComponent().getExtents(at.DESKTOP_COORDS)
    require(r.width > 0 and r.height > 0, [label, r])
    subprocess.run(["xdotool", "mousemove", str(r.x + r.width // 2),
                    str(r.y + r.height // 2), "click", "1"], check=True)


def evidence(name):
    subprocess.run(["scrot", "-z", str(out / (name + ".png"))], check=True, timeout=5)
    (out / (name + ".txt")).write_text("\n".join(
        n.getRoleName() + " " + node_text(n) for n in tree()), encoding="utf-8")


def launch():
    entry = Gio.DesktopAppInfo.new_from_filename("/usr/share/applications/crew-platform-check.desktop")
    require(entry.launch([], None), "desktop entry launch failed")
    def mapped():
        p = subprocess.run(["xdotool", "search", "--onlyvisible", "--name", "^Crew 工作台$"],
                           capture_output=True, text=True)
        return p.stdout.strip().splitlines() if p.returncode == 0 else []
    window = wait_for(mapped, "mapped GTK window")[0]
    pid = int(subprocess.check_output(["xdotool", "getwindowpid", window]))
    require(Path(f"/proc/{pid}/exe").resolve() == Path("/usr/bin/crew-workbench"), pid)
    subprocess.run(["xdotool", "windowactivate", "--sync", window], check=True, timeout=5)
    return window, pid


def quit_window(window, pid, crash):
    if crash:
        os.kill(pid, signal.SIGKILL)
    else:
        subprocess.run(["xdotool", "windowactivate", "--sync", window, "key", "alt+F4"], check=True)
    wait_for(lambda: not alive(pid), "whole desktop process exit")


def install_fixture(path, version):
    path.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2("/out/fixture", path)
    Path(str(path) + ".version").write_text(version)


def paste(value):
    with subprocess.Popen(["xclip", "-selection", "clipboard", "-i", "-loops", "1"],
                          stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) as clip:
        clip.stdin.write(value.encode())
        clip.stdin.close()
        subprocess.run(["xdotool", "key", "ctrl+v"], check=True)


def scan():
    click("应用清单")
    find("未找到")
    known = home / ".local/bin/codex"
    custom = home / "手选 目录/codex"
    install_fixture(known, "known offline-fixture")
    click("重新扫描")
    find(str(known))
    find("known location: --version")
    install_fixture(program, "codex offline-fixture gui-v1")
    click("重新扫描")
    find(str(program))
    find("offline-fixture gui-v1")
    require(not visible(str(known), "table cell"), "duplicate took priority over PATH")
    version_file = Path(str(program) + ".version")
    version_file.unlink()
    click("重新扫描")
    find("PATH: version probe failed")
    version_file.write_text("codex offline-fixture gui-v2")
    click("重新扫描")
    find("offline-fixture gui-v2")
    install_fixture(custom, "picked offline-fixture")
    click("选择已有路径")  # first row is Codex
    find("选择 Codex CLI 的可执行文件")
    subprocess.run(["xdotool", "key", "ctrl+l"], check=True)
    paste(str(custom))
    find(str(custom), "text")
    wait_for(lambda: find("Open", "button").getState().contains(at.STATE_SENSITIVE), "enabled chooser Open button")
    click("Open", "button")
    find("picked offline-fixture")
    find("selected: --version")
    custom.unlink()
    click("重新扫描")
    find("selected: executable unavailable")
    find(str(custom))
    install_fixture(custom, "picked offline-fixture")
    click("重新扫描")
    find("picked offline-fixture")
    calls = read_events(out / "fixture.jsonl")
    require({row["program"] for row in calls} == {str(p) for p in (known, program, custom)}
            and all(row["args"] == ["--version"] for row in calls), calls)
    report["discovery_calls"] = calls
    evidence("discovery")


def perform(window, pid, mode):
    prompt = "平台验证 中文 空格 " + mode
    # Workbench role '本机任务' also contains '任务'. Match the tab exactly.
    tab = wait_for(lambda: next((n for n in tree() if n.name == "任务" and
                   n.getRoleName() == "toggle button" and n.getState().contains(at.STATE_SHOWING)), None), "task tab")
    tab.queryAction().doAction(0)
    field = find("任务要求", "entry")
    field.queryComponent().grabFocus()
    paste(prompt)
    click("启动任务")
    def ready():
        for reqfile in data.glob("runs/*/request.json"):
            req = json.loads(reqfile.read_text())
            if req["prompt"] == prompt:
                work = Path(req["workspace"])
                events_path = reqfile.parent / "events.jsonl"
                if (work / "child.pid").exists() and events_path.exists():
                    events = read_events(events_path)
                    if any(e["type"] == "thread.started" for e in events):
                        return req, work, events_path, events
    req, work, journal, events = wait_for(ready, "bound task and subprocess")
    session = next(e["id"] for e in events if e["type"] == "thread.started")
    find(session)
    find("upstream_started")
    cursor = data / "observer" / (req["run"] + ".json")
    pids = [next(e["pid"] for e in events if e["type"] == kind) for kind in ("started", "upstream_started")]
    pids.append(int((work / "child.pid").read_text()))
    exit_requested_ns = time.time_ns()
    quit_window(window, pid, mode == "crash")
    exit_seen_ns = time.time_ns()
    survivors = [linux_process(p) for p in pids]
    last = json.loads(cursor.read_text())["last"]
    require(all(p and p["state"] != "Z" for p in survivors), "workers did not survive losing desktop")
    released = time.time_ns()
    (work / "release").touch()
    delivery = journal.parent / "delivery.txt"
    wait_for(lambda: delivery.exists() and any(e["type"] == "delivered" for e in read_events(journal)),
             "offline delivery")
    before = read_events(journal)
    require(delivery.read_text() == prompt, delivery)
    reopen_requested_ns = time.time_ns()
    new_window, new_pid = launch()
    require(new_pid != pid, "reopen reused the old desktop process")
    find("观测空窗")
    find(session)
    find("已交付")
    click("产物")
    find(prompt)
    find(str(delivery))
    counts = Counter(e["type"] for e in read_events(journal))
    gap = json.loads(cursor.read_text())["gaps"][-1]
    require(gap["from"] == last and read_events(journal) == before
            and counts["started"] == counts["upstream_started"] == counts["delivered"] == 1, counts)
    report["trials"].append(dict(mode=mode, gui_pid=pid, reopened_pid=new_pid,
                                 task=req, session=session, pids=pids, release_ns=released,
                                 exit_requested_ns=exit_requested_ns, exit_observed_ns=exit_seen_ns,
                                 processes_after_desktop_exit=survivors, reopen_requested_ns=reopen_requested_ns,
                                 gap=gap, events=before, artifact=str(delivery)))
    evidence("recovered-" + mode)
    return new_window, new_pid


def read_events(path):
    return [json.loads(line) for line in path.read_bytes().splitlines(keepends=True) if line.endswith(b"\n")]


if __name__ == "__main__":
    try:
        window, pid = launch()
        find("首次使用")
        evidence("first-launch")
        scan()
        click("工作台")
        click("本机任务")
        for mode in ("close", "crash"):
            window, pid = perform(window, pid, mode)
        quit_window(window, pid, False)
        print("PASS installed window, GUI discovery/rescan, close/crash and offline recovery", flush=True)
    except Exception:
        evidence("last-window")
        raise
    finally:
        write_json(out / "window.json", report)
