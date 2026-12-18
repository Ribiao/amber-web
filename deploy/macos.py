#!/usr/bin/env python3
"""Manage Amber Web for this macOS login, without modifying the NetBird client."""
import argparse
import fcntl
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import subprocess as sp
import sys
import tempfile
import time
import urllib.request

ROOT = Path(__file__).resolve().parent.parent
TOOLS = ROOT / "tunnel/cmd/amber-web"
HOME = Path.home()
STATE = HOME / "Library/Application Support/Amber Web"
CONFIG = Path(os.environ.get("AMBER_WEB_CONFIG", STATE / "amber-web.toml")).expanduser().absolute()
APP = HOME / "Applications/Amber Web.app"
BUILD = ROOT / "dist/web/Amber Web.app"
BIN = Path("Contents/MacOS/AmberWeb")
EXE = APP / BIN
LABEL = "local.amber.web.service"
LEGACY = ("local.amber.web", "local.amber.web.loopback")
DOMAIN = f"gui/{os.getuid()}/"
APPLIED = STATE / "applied.toml"
LOG = STATE / "service.log"


def capture(*cmd):
    return sp.check_output(cmd, text=True, timeout=15).strip()


def verify(app):
    if app.is_symlink() or not (app / BIN).is_file():
        raise RuntimeError(f"无法识别 Amber Web 应用 {app}")
    with (app / "Contents/Info.plist").open("rb") as file:
        if plistlib.load(file)["CFBundleIdentifier"] != "local.amber.web.launcher":
            raise RuntimeError(f"应用标识不匹配 {app}")
    sp.run(["codesign", "--verify", "--strict", app], check=True)


def replace_app(src, dest):
    verify(src)
    if dest.exists():
        verify(dest)
    dest.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=dest.parent, prefix=".amber-update-") as tree:
        stage, old = Path(tree) / "new.app", Path(tree) / "old.app"
        sp.run(["ditto", src, stage], check=True)
        verify(stage)
        if dest.exists():
            dest.rename(old)
        try:
            stage.rename(dest)
        except BaseException:
            if old.exists():
                old.rename(dest)
            raise


def job(label):
    proc = sp.run(["launchctl", "print", DOMAIN + label], text=True, capture_output=True)
    if proc.returncode:
        return None
    program = re.search(r"(?m)^\s*program = (.+)$", proc.stdout)
    argv = re.search(r"(?ms)^\s*arguments = \{\n(.*?)^\s*\}", proc.stdout)
    if not program or program[1] != str(EXE) or not argv:
        raise RuntimeError(f"{label} 不属于当前 Amber Web，未做变更")
    args = [line.strip() for line in argv[1].splitlines() if line.strip()]
    if not args or args[0] != str(EXE):
        raise RuntimeError(f"{label} 的程序路径异常")
    return args[1:]


def stop(label):
    if job(label) is None:
        return
    sp.run(["launchctl", "remove", label], check=True)
    for _ in range(70):
        if job(label) is None:
            return
        time.sleep(0.1)
    raise RuntimeError(f"{label} 未能停止")


def submit(label, args):
    sp.run(["launchctl", "submit", "-l", label, "-o", LOG, "-e", LOG, "--", EXE, *args], check=True)


def config_info(binary):
    return json.loads(capture(binary, "-config", CONFIG, "-check-config"))


def wait_ready():
    for _ in range(36):
        info = config_info(EXE)
        local, remote = info.get("local"), info.get("netbird")
        if (not local or local["ready"]) and (not remote or remote["ready"] or (local and remote.get("error"))):
            if local:
                direct = urllib.request.build_opener(urllib.request.ProxyHandler({}))
                with direct.open(local["url"], timeout=4) as response:
                    if response.status != 200 or b"app.js?v=" not in response.read():
                        raise RuntimeError("回环端口返回了其他页面")
            print(json.dumps(info, ensure_ascii=False))
            return
        time.sleep(0.2)
    raise RuntimeError(f"监听未就绪，请检查 {LOG}")


def save_applied():
    shutil.copyfile(CONFIG, APPLIED)
    os.chmod(APPLIED, 0o600)


def start():
    verify(APP)
    config_info(EXE)
    running = job(LABEL)
    if running is None:
        submit(LABEL, ["-open=false", "-config", str(CONFIG)])
    elif running != ["-open=false", "-config", str(CONFIG)] or (APPLIED.exists() and CONFIG.read_bytes() != APPLIED.read_bytes()):
        raise RuntimeError("运行参数或配置已改变，请执行 restart")
    wait_ready()
    save_applied()


def snapshot():
    backups = STATE / "backups"
    backups.mkdir(mode=0o700, exist_ok=True)
    folder = Path(tempfile.mkdtemp(dir=backups, prefix=time.strftime("%Y%m%d-%H%M%S-")))
    jobs = {name: job(name) for name in (LABEL, *LEGACY)}
    (folder / "jobs.json").write_text(json.dumps(jobs))
    if APP.exists():
        verify(APP)
        sp.run(["ditto", APP, folder / APP.name], check=True)
    shutil.copyfile(APPLIED if APPLIED.exists() else CONFIG, folder / "amber-web.toml")
    (folder / "target").write_text(str(CONFIG))
    return folder


def restore(folder):
    backup = folder / APP.name
    if (folder / "target").read_text() != str(CONFIG):
        raise RuntimeError("备份使用了不同的配置路径，请用对应的 AMBER_WEB_CONFIG")
    jobs = json.loads((folder / "jobs.json").read_text())
    if backup.exists():
        verify(backup)
    stop(LABEL)
    if backup.exists():
        replace_app(backup, APP)
        replace_app(backup, BUILD)
    shutil.copyfile(folder / "amber-web.toml", CONFIG)
    for name in (LABEL, *LEGACY):
        if jobs.get(name) is not None and job(name) is None:
            submit(name, jobs[name])
    if jobs.get(LABEL) is not None:
        wait_ready()
        save_applied()
    else:
        APPLIED.unlink(missing_ok=True)
    print(f"已恢复 {folder}")


def deploy(source, keep_legacy):
    verify(source)
    if not CONFIG.exists():
        sp.run([source / BIN, "-config", CONFIG, "-init-config"], check=True)
    info = config_info(source / BIN)
    # A pre-existing, unrelated listener must not be mistaken for our new job.
    active = job(LABEL)
    if active is None and any(info.get(k, {}).get("ready") for k in ("local", "netbird")):
        raise RuntimeError("目标端口已有其他 Amber 实例，请先检查运行中的服务")
    folder = snapshot()
    print(f"回退副本 {folder}", flush=True)
    try:
        stop(LABEL)
        if source != APP:
            replace_app(source, APP)
            replace_app(source, BUILD)
        start()
        if not keep_legacy:
            for old in LEGACY:
                stop(old)
        (STATE / "previous").write_text(str(folder))
    except BaseException:
        shutil.copyfile(CONFIG, folder / "failed.toml")
        restore(folder)
        raise


def migrate(old_port, hostname):
    from migrate_local import transfer
    if job(LABEL) is None:
        raise RuntimeError("请先安装新版并确认新入口可以使用")
    info = config_info(EXE)
    if not info.get("local", {}).get("ready") or info["port"] == old_port:
        raise RuntimeError("需要一个已运行的本机入口和不同的旧端口")
    if not 1024 <= old_port <= 65535 or info["port"] < 1024:
        raise RuntimeError("请检查新旧端口")
    # Shut down only positively identified Amber jobs. The temporary
    # listeners cannot serve a terminal or any files. Start again on timeout.
    for legacy in LEGACY:
        stop(legacy)
    stop(LABEL)
    try:
        transfer(old_port, info["port"], hostname=hostname)
    finally:
        start()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=["install", "check", "start", "status", "restart", "stop", "rollback", "retire-legacy", "migrate"])
    parser.add_argument("--from-port", type=int, default=7823, help="previous loopback port for migrate")
    parser.add_argument("--hostname", choices=["localhost", "127.0.0.1"], default="127.0.0.1")
    parser.add_argument("--app", type=Path, help="install an already built Amber Web.app")
    parser.add_argument("--keep-legacy", action="store_true", help="keep the two 0.7.x jobs during a port transition")
    args = parser.parse_args()
    if sys.platform != "darwin" or os.getuid() == 0:
        raise RuntimeError("请使用当前 macOS 图形登录用户执行")
    os.umask(0o077)
    STATE.mkdir(parents=True, exist_ok=True)
    if STATE.is_symlink() or STATE.stat().st_mode & 0o077 or CONFIG.is_symlink():
        raise RuntimeError("请检查 Amber Web 私有目录和配置路径")
    with (STATE / "deploy.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if args.command == "install":
            with tempfile.TemporaryDirectory() as tmp:
                source = args.app.absolute() if args.app else Path(tmp) / APP.name
                if not args.app:
                    sp.run([TOOLS / "build.sh", source], check=True)
                deploy(source, args.keep_legacy)
        elif args.command == "migrate":
            migrate(args.from_port, args.hostname)
        elif args.command == "restart":
            deploy(APP, args.keep_legacy)
        elif args.command == "rollback":
            folder = Path((STATE / "previous").read_text())
            if folder.parent != STATE / "backups" or folder.is_symlink():
                raise RuntimeError("无效的回退副本")
            restore(folder)
        elif args.command in ("status", "check"):
            sys.exit(sp.call([EXE, "-config", CONFIG, "-status" if args.command == "status" else "-check-config"]))
        elif args.command == "start":
            start()
        elif args.command == "retire-legacy":
            if job(LABEL) is None:
                raise RuntimeError("新版尚未启动")
            wait_ready()
            for old in LEGACY:
                stop(old)
        else:
            for label in (LABEL, *LEGACY):
                stop(label)


if __name__ == "__main__":
    try:
        main()
    except (OSError, RuntimeError, sp.SubprocessError, ValueError) as exc:
        sys.exit(f"Amber Web 部署失败  {exc}")
