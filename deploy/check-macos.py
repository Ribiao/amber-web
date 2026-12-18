#!/usr/bin/env python3
"""Exercise a private macOS launchd job and an offline HC stub. No live service or user files."""
import os
from pathlib import Path
import socket
import sys
import tempfile
from unittest.mock import patch
from uuid import uuid4

import macos


def run(*args):
    with patch.object(sys, "argv", ["macos.py", *args]):
        macos.main()


def configure(path, port):
    path.write_text(f"""[listen]
addresses = ["localhost"]
port = {port}
[hc]
executable = "/usr/bin/false"
""", encoding="utf-8")


def next_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def check(root, source):
    app = root / "Applications" / "Amber Web.app"
    state = root / "config"
    state.mkdir(mode=0o700)
    config = state / "amber-web.toml"
    args = dict(STATE=state, CONFIG=config, APP=app, BUILD=root / "dist" / app.name,
                EXE=app / macos.BIN, LABEL="local.amber.test." + uuid4().hex, LEGACY=(),
                APPLIED=state / "applied.toml", LOG=state / "service.log")

    def expect(port):
        info = macos.config_info(macos.EXE)
        if info["port"] != port or not info["local"]["ready"] or "netbird" in info:
            raise RuntimeError("unexpected listener state", info)

    with patch.multiple(macos, **args):
        original = next_port()
        configure(config, original)
        try:
            run("install", "--app", str(source))
            run("start")
            expect(original)
            second = next_port()
            configure(config, second)
            run("restart")
            expect(second)
            run("rollback")
            expect(original)
            with socket.socket() as busy:
                busy.bind(("127.0.0.1", 0))
                busy.listen(1)
                configure(config, busy.getsockname()[1])
                try:
                    run("restart")
                except RuntimeError as exc:
                    if "监听未就绪" not in str(exc):
                        raise
                else:
                    raise AssertionError("deployment accepted an occupied port")
                expect(original)
        finally:
            run("stop")
    print("PASS install, idempotent start, restart, rollback and occupied port recovery")


if __name__ == "__main__":
    if sys.platform != "darwin" or os.getuid() == 0:
        sys.exit("Run as a macOS desktop user")
    with tempfile.TemporaryDirectory() as directory:
        check(Path(directory), macos.BUILD)
