"""macOS integration test. Build the debug Vitals binary first, then run this script."""
import json
from pathlib import Path
import os
import socket
import subprocess
import tempfile
import time
from urllib.request import urlopen


def reserve():
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    sock.listen()
    return sock


def sample(port):
    with urlopen(f"http://127.0.0.1:{port}/api/v1/snapshot?history=0", timeout=2) as reply:
        return json.load(reply)["ts_ms"]


def wait_for(predicate, seconds=7):
    until = time.monotonic() + seconds
    while time.monotonic() < until:
        try:
            if predicate():
                return
        except OSError:
            pass
        time.sleep(0.15)
    raise AssertionError("listener did not reach the expected state")


with tempfile.TemporaryDirectory(prefix="vitals-rebind-") as home, reserve() as first, reserve() as busy:
    old, new = first.getsockname()[1], busy.getsockname()[1]
    config = Path(home, "config.json")
    config.write_text(json.dumps(dict(port=old, autostart=False, powermetrics_enabled=False, lan_enabled=False, tray_popover=True, sample_interval_s=1)))
    actions = f"gauge,port={new},wake-surfaces,origins,wait,port={old},wake-surfaces,origins,exit"
    env = dict(os.environ, VITALS_HOME=home, VITALS_TEST_ACTIONS=actions)
    app = Path(__file__).resolve().parents[1] / "target/debug/Vitals"
    first.close()
    proc = subprocess.Popen([app], env=env, stderr=subprocess.PIPE, text=True)
    try:
        wait_for(lambda: sample(old) > 0)
        wait_for(lambda: json.loads(config.read_text())["port"] == new)
        time.sleep(1.5)
        before = sample(old)  # the pending port is still occupied
        busy.close()
        wait_for(lambda: sample(new) > before)
        with socket.socket() as check:
            assert check.connect_ex(("127.0.0.1", old)) != 0
        wait_for(lambda: sample(old) > before, seconds=15)
        _, log = proc.communicate(timeout=16)
        assert proc.returncode == 0
        origins = [line for line in log.splitlines() if "Vitals: test origin" in line]
        for port in (new, old):
            for label in ("main", "panel", "gauge"):
                expected = f"{label} Some({port}) surface={str(label != 'main').lower()}"
                assert any(expected in line for line in origins), (expected, origins)
        print("Occupied port, live rebind, all three windows and return to original port passed")
    finally:
        if proc.poll() is None:
            proc.terminate()
            proc.wait(timeout=5)
        if not proc.stderr.closed:
            print(proc.stderr.read()[-1000:])
