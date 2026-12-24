"""Start the development services together, then stop our children on Ctrl+C."""
from pathlib import Path
from subprocess import Popen, TimeoutExpired, run
from shutil import which
import os
import signal
import socket
import sys
import time

ROOT = Path(__file__).resolve().parents[1]
BIN = ROOT / "node_modules/.bin"
LOCAL = "127.0.0.1"
use_pglite = not (os.getenv("BIZPILOT_DATABASE_URL") or os.getenv("DATABASE_URL"))


def assert_free(port):
    with socket.socket() as probe:
        probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            probe.bind((LOCAL, port))
        except OSError as error:
            raise SystemExit(f"Cannot start on {LOCAL}:{port}. {error}") from error


def already_running(port):
    """Reuse a development listener only if its working directory is this checkout."""
    if not which("lsof"):
        return False
    result = run(["lsof", "-nP", "-iTCP:" + str(port), "-sTCP:LISTEN", "-t"],
                 capture_output=True, text=True)
    pids = result.stdout.split()
    if not pids or not all(pid.isdigit() for pid in pids):
        return False
    paths = run(["lsof", "-a", "-p", ",".join(pids), "-d", "cwd", "-Fn"],
                capture_output=True, text=True)
    dirs = [line[1:] for line in paths.stdout.splitlines() if line.startswith("n")]
    return len(dirs) == len(pids) and all(Path(d) == ROOT for d in dirs)


def wait_for(port, process):
    for _ in range(150):
        if process.poll() is not None:
            raise RuntimeError(f"Service on port {port} stopped during startup.")
        try:
            with socket.create_connection((LOCAL, port), timeout=0.2):
                return
        except OSError:
            time.sleep(0.1)
    raise RuntimeError(f"Timed out waiting for port {port}.")


def main():
    if not (BIN / "vite").exists():
        raise SystemExit("Run npm ci to install the frontend first.")
    ports = ([55432] if use_pglite else []) + [8000, 5173]
    existing = {p for p in ports if already_running(p)}
    if existing:
        print("Reusing services in this project on", sorted(existing), flush=True)
    if len(existing) == len(ports):
        print("BizPilot is already running at http://127.0.0.1:5173")
        return
    for port in set(ports) - existing:
        assert_free(port)
    children = []

    def start(*args):
        child = Popen(args, cwd=ROOT, start_new_session=True)
        children.append(child)
        return child

    try:
        if use_pglite and 55432 not in existing:
            (ROOT / ".local").mkdir(mode=0o700, exist_ok=True)
            db = start(BIN / "pglite-server", "--host", LOCAL, "--port", "55432",
                       "--db", ".local/pglite", "--max-connections", "4")
            wait_for(55432, db)
        if 8000 not in existing:
            api = start(sys.executable, "-m", "uvicorn", "server.main:app", "--host", LOCAL,
                        "--port", "8000", "--reload", "--reload-dir", "server")
            wait_for(8000, api)
        if 5173 not in existing:
            ui = start(BIN / "vite")
            wait_for(5173, ui)
        print("\nBizPilot is running at http://127.0.0.1:5173  •  Ctrl+C to stop\n", flush=True)
        while all(child.poll() is None for child in children):
            time.sleep(0.5)
        raise SystemExit("One of the services exited. Stopping the rest.")
    except KeyboardInterrupt:
        pass
    finally:
        # A terminal and npm can both forward the same interruption.
        signal.signal(signal.SIGINT, signal.SIG_IGN)
        signal.signal(signal.SIGTERM, signal.SIG_IGN)
        for child in reversed(children):
            if child.poll() is None:
                child.terminate()
                try:
                    child.wait(timeout=7)
                except TimeoutExpired:
                    os.killpg(child.pid, signal.SIGKILL)
                    child.wait()


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, signal.default_int_handler)
    main()
