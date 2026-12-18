#!/usr/bin/env python3
"""Exercise the real Unix updater on loopback with throwaway signed test builds.

Run from a development checkout with Go and hc available. All build overlays,
test releases, the temporary installation and its HC session are local to this
run. The production executable has no option to select a different feed.
"""
import functools
import hashlib
import http.server
import json
import os
from pathlib import Path
import platform
import secrets
import shutil
import socket
import subprocess as sp
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request

ROOT = Path(__file__).resolve().parent.parent
GO = ROOT / "tunnel"
MAC = sys.platform == "darwin"
ARCH = {"arm64": "arm64", "aarch64": "arm64", "x86_64": "amd64"}[platform.machine()]
PLATFORM = "darwin" if MAC else "linux"
NAME = f"amber-web-{PLATFORM}-{ARCH}" + (".zip" if MAC else ".tar.gz")
HC = shutil.which("hc") or str(Path.home() / ".local/bin/hc")


def sha(data):
    return hashlib.sha256(data).hexdigest()


class Fixture(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def overlay(build, base, broken):
    changes = {}

    def rewrite(file, pairs):
        source = GO / file
        text = source.read_text()
        for original, replacement in pairs:
            assert text.count(original) == 1, original
            text = text.replace(original, replacement)
        target = build / source.name
        target.write_text(text)
        changes[str(source)] = str(target)

    rewrite("internal/update/feed.go", [
        ("https://api.github.com/repos/Weakcat/amber-web/releases/latest", base + "/latest"),
        ("https://github.com/Weakcat/amber-web/releases/download/", base + "/packages/"),
    ])
    rewrite("internal/update/manager.go", [("10 * time.Minute", "2 * time.Second")])
    if broken:
        line = "func serve(parent context.Context, o options) error {"
        rewrite("cmd/amber-web/main.go", [(line, line + '\n if o.local {return errors.New("test boot failure")}')])
    (build / "overlay.json").write_text(json.dumps({"Replace": changes}))


def package(scratch, base, version, broken=False):
    path = scratch / version
    path.mkdir()
    overlay(path, base, broken)
    env = dict(os.environ, AMBER_VERSION=version, AMBER_BUILD="100",
               AMBER_COMMIT="", GOFLAGS="-overlay=" + str(path / "overlay.json"))
    env.setdefault("GOPATH", str(ROOT / ".tools/go"))
    with (path / "build.log").open("wb") as log:
        try:
            sp.run([ROOT / "deploy" / ("build-macos.sh" if MAC else "build-linux.sh"), path],
                   check=True, cwd=ROOT, env=env, stdout=log, stderr=sp.STDOUT)
        except sp.CalledProcessError:
            print((path / "build.log").read_text()[-2500:])
            raise
    return path / NAME


def publish(channel, package, tag, corrupt=False):
    folder = channel / "packages" / ("v"+tag)
    folder.mkdir(parents=True, exist_ok=True)
    body = package.read_bytes()
    manifest = f"{sha(body)}  {NAME}\n".encode()
    assets = []
    for name, data in [(NAME, body), ("SHA256SUMS", manifest)]:
        (folder / name).write_bytes(data)
        assets.append(dict(name=name, state="uploaded", size=len(data), digest="sha256:" + sha(data)))
    if corrupt:
        (folder / NAME).write_bytes(body[:-1] + bytes([body[-1] ^ 1]))
    (channel / "latest").write_text(json.dumps(dict(tag_name="v"+tag, assets=assets)))


def run(scratch, channel, base):
    starter = package(scratch, base, "1.0.0")
    good = package(scratch, base, "1.1.0")
    broken = package(scratch, base, "1.2.0", True)
    final = package(scratch, base, "1.3.0")
    print("Built four local releases", flush=True)
    home = scratch / "u"
    home.mkdir()
    if MAC:
        exe = home / "Applications/Amber Web.app/Contents/MacOS/AmberWeb"
        sp.run(["/usr/bin/ditto", "-x", "-k", starter, home / "Applications"], check=True)
    else:
        exe = home / ".local/bin/amber-web"
        exe.parent.mkdir(parents=True)
        sp.run(["tar", "xzf", starter, "-C", exe.parent, "--strip-components=1",
                f"amber-web-linux-{ARCH}/amber-web"], check=True)
    session = "t" + secrets.token_hex(2)
    env = {k: v for k,v in os.environ.items() if not k.startswith(("HC_", "AMBER_", "XDG_"))}
    env.update(HOME=str(home), SHELL="/bin/sh", HC_SESSION=session, NO_PROXY="127.0.0.1")
    with socket.socket() as sock:
        sock.bind(("127.0.0.1",0))
        port = sock.getsockname()[1]
    origin = f"http://127.0.0.1:{port}"
    config = home / "amber-web.toml"
    config.write_text(f'[listen]\naddresses=["localhost"]\nport={port}\n[hc]\n'
                      f'executable={json.dumps(HC)}\nsession="{session}"\n')
    original = config.read_bytes()
    client = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    def post(op, route="/updates", **kw):
        req = urllib.request.Request(origin + route, json.dumps(dict(op=op, **kw)).encode(),
                                     {"Origin":origin, "Content-Type":"application/json"})
        with client.open(req, timeout=8) as f:
            return json.load(f)

    def wait(phase, seconds=35):
        limit = time.monotonic() + seconds
        last = None
        while time.monotonic()<limit:
            if proc.poll() is not None:
                raise RuntimeError("service exited", proc.returncode)
            try:
                last = post("status")
                if last["phase"] == phase:
                    return last
                if phase in ("updated","rollback") and last["phase"]=="error":
                    raise AssertionError(last)
            except (OSError, urllib.error.URLError):
                pass
            time.sleep(0.10)
        raise AssertionError((phase,last))

    def offer(archive, version, corrupt=False):
        publish(channel,archive,version,corrupt)
        post("check")
        found=wait("available")
        assert found["latest"]==version,found
        return found["id"]

    def core(*args):
        r = sp.run([HC, "server", *args, "--json"], env=env, cwd=home,
                   stdin=sp.DEVNULL, stdout=sp.PIPE, stderr=sp.PIPE, timeout=15)
        if r.returncode:
            print((r.stderr or r.stdout).decode(errors="replace")[:400])
        r.check_returncode()
        return r

    def launch():
        return sp.Popen([exe, "--config", config], env=env, cwd=home, stdin=sp.DEVNULL,
                        stdout=log, stderr=log)

    publish(channel,starter,"1.0.0")
    with (scratch / "service.log").open("ab") as log:
        proc = launch()
        tab = None
        started = False
        try:
            first = wait("idle")
            assert not first["auto"] and not first.get("disabled"),first
            core("start")
            started=True
            assert post("list","/api")==[]
            tab = post("new","/api",program="shell",folder=str(home))
            identity = dict(address=tab["Address"],created=tab["Created"])
            def continuity():
                rows = post("list","/api")
                assert any(t["Address"]==identity["address"] and t["Created"]==identity["created"] for t in rows)
                assert config.read_bytes()==original

            key=offer(good,"1.1.0",True)
            post("install",id=key)
            rejected=wait("error")
            assert rejected["current"]=="1.0.0" and "校验" in rejected["message"],rejected
            continuity()
            # The correct copy has the exact metadata previously reviewed.
            publish(channel,good,"1.1.0")
            post("install",id=key)
            assert wait("updated")["current"]=="1.1.0"
            continuity()
            print("PASS corrupted download rejected, manual handoff and HC continuity",flush=True)
            post("install",id=offer(broken,"1.2.0"))
            assert wait("rollback")["current"]=="1.1.0"
            continuity()
            print("PASS boot failure rolled back with the same PID and live terminal",flush=True)
            publish(channel,final,"1.3.0")
            assert post("auto",enabled=True)["auto"]
            post("check")
            wait("available")
            # Keep the workspace active for longer than the test idle interval.
            for _ in range(6):
                continuity()
                time.sleep(.45)
            assert post("status")["current"]=="1.1.0"
            result=wait("updated")
            assert result["current"]=="1.3.0" and result["auto"]
            continuity()
            assert not post("auto",enabled=False)["auto"]
            proc.terminate()
            proc.wait(timeout=10)
            proc=launch()
            assert not wait("idle")["auto"]
            continuity()
            print("PASS idle gate, automatic upgrade, persistent opt-out and unchanged TOML",flush=True)
        except BaseException:
            print((scratch / "service.log").read_text()[-1800:])
            raise
        finally:
            if tab is not None:
                try:
                    post("kill","/api",**identity)
                except OSError:
                    pass
            if proc.poll() is None:
                proc.terminate()
                proc.wait(timeout=10)
            if started:
                core("stop")


if __name__=="__main__":
    if sys.platform not in ("darwin","linux") or not Path(HC).is_file():
        raise SystemExit("Run on macOS or Linux with hc installed")
    # The HC holder socket must also fit the macOS AF_UNIX path limit.
    with tempfile.TemporaryDirectory(dir="/tmp",prefix="aw") as temp:
        scratch=Path(temp).resolve()
        channel=scratch/"channel"
        channel.mkdir()
        handler=functools.partial(Fixture,directory=str(channel))
        with http.server.ThreadingHTTPServer(("127.0.0.1",0),handler) as server:
            thread=threading.Thread(target=server.serve_forever,daemon=True)
            thread.start()
            try:
                run(scratch,channel,"http://127.0.0.1:"+str(server.server_port))
            finally:
                server.shutdown()
                thread.join()
