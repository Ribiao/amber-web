"""Release metadata, fail-closed policy and final promotion on GitHub Actions."""
import argparse
import json
import os
from pathlib import Path
import re
import subprocess

from packages import ROOT, inventory, sha

REPO = "Ribiao/amber-web"
PRODUCTION_REVIEWER = "Weakcat"
VERSION = re.compile(r"(?:0|[1-9][0-9]{0,8})(?:\.(?:0|[1-9][0-9]{0,8})){2}")


def require(ok, message):
    if not ok:
        raise ValueError(message)


def parse(tag):
    require(tag.startswith("v") and VERSION.fullmatch(tag[1:]), "expected vX.Y.Z")
    return tuple(map(int, tag[1:].split(".")))


def output(version, build):
    require(parse("v" + version) > (0, 0, 0), "invalid version")
    require(re.fullmatch("[1-9][0-9]{0,8}", build), "invalid build number")
    print(f"Amber Web {version} · build {build}")
    with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as f:
        print(f"version={version}\nbuild={build}", file=f)


def metadata():
    version, build = os.environ.get("VERSION"), os.environ.get("BUILD")
    if not version and not build:
        source = (ROOT / "tunnel/internal/desktop/version.go").read_text()
        version = re.search(r'releaseVersion\s*=\s*"([^"]+)"', source)[1]
        build = re.search(r'releaseBuild\s*=\s*"([^"]+)"', source)[1]
    output(version, build)


def api(path, patch=None):
    args = ["gh", "api", f"repos/{REPO}/{path}"]
    if patch is not None:
        args += ["--method", "PATCH", "--input", "-"]
    return json.loads(subprocess.check_output(
        args, input=json.dumps(patch).encode() if patch is not None else None, timeout=60))


def channel():
    require(os.environ["GITHUB_REPOSITORY"] == REPO, "unexpected release repository")
    latest = api("releases/latest")
    require(not latest["draft"] and not latest["prerelease"], "expected a stable release")
    return parse(latest["tag_name"])


def check_tag(tag, current):
    require(parse(tag) > current, "tag must be newer than the latest stable release")
    require(os.environ["GITHUB_EVENT_NAME"] == "push" and os.environ["GITHUB_REF"] == "refs/tags/" + tag,
            "only a tag push may publish")
    commit = os.environ["GITHUB_SHA"]
    require(api(f"commits/refs%2Ftags%2F{tag}")["sha"] == commit, "release tag moved")
    require(api(f"compare/{commit}...main?per_page=1")["merge_base_commit"]["sha"] == commit,
            "release commit has not been merged into main")


def plan():
    current = channel()
    if os.environ["GITHUB_EVENT_NAME"] == "workflow_dispatch":
        require(os.environ["GITHUB_REF"] == "refs/heads/main", "rehearse on main")
        version = "%d.%d.%d" % (current[0], current[1], current[2] + 1)
        print("Rehearsal only. No tag or release will be created.")
    else:
        tag = os.environ["GITHUB_REF_NAME"]
        check_tag(tag, current)
        version = tag[1:]
    # Run 1 was a rehearsal (36), followed by local builds 37 and 38.
    # Start at 39 for run 2. Reruns retain the same number.
    output(version, str(37 + int(os.environ["GITHUB_RUN_NUMBER"])))


def verify_bundle(path):
    inventory(path)
    artifact = api("actions/artifacts/" + os.environ["ARTIFACT_ID"])
    require(artifact["name"] == "amber-web-release" and not artifact["expired"]
            and str(artifact["workflow_run"]["id"]) == os.environ["GITHUB_RUN_ID"]
            and artifact["workflow_run"]["head_sha"] == os.environ["GITHUB_SHA"]
            and artifact["digest"] == "sha256:" + os.environ["ARTIFACT_DIGEST"],
            "expected the exact artifact verified by CI in this run")
    print(f"Verified workflow artifact {artifact['id']} · {artifact['digest']}")


def authorize(path):
    tag = os.environ["GITHUB_REF_NAME"]
    check_tag(tag, channel())
    # A deleted environment can be recreated without protection by GitHub.
    # Require the independent approval record as well as the job's environment.
    approvals = api(f"actions/runs/{os.environ['GITHUB_RUN_ID']}/approvals")
    require(any(item["state"] == "approved" and item["user"]["login"] == PRODUCTION_REVIEWER
                and any(env["name"] == "production" for env in item["environments"])
                for item in approvals), "missing production approval for this run")
    verify_bundle(path)
    return tag


def check_assets(release, tag, path, *, draft):
    require(release["tag_name"] == tag and release["draft"] is draft and not release["prerelease"],
            "unexpected release state")
    expected = sorted((p.name, p.stat().st_size, "sha256:" + sha(p), "uploaded") for p in path.iterdir())
    actual = sorted((a["name"], a["size"], a["digest"], a["state"]) for a in release["assets"])
    require(actual == expected, "GitHub asset names, sizes or SHA-256 digests differ")


def publish(path):
    tag = authorize(path)
    # Never overwrite an existing release. A failed upload leaves at most a draft.
    require(not any(r["tag_name"] == tag for r in api("releases?per_page=100")),
            "release or draft already exists, inspect it before retrying")
    subprocess.run(["gh", "release", "create", tag, "--repo", REPO, "--verify-tag", "--draft",
                    "--title", "Amber Web " + tag[1:], "--generate-notes", "--target",
                    os.environ["GITHUB_SHA"], *sorted(path.iterdir())], check=True, timeout=300)
    release_id = json.loads(subprocess.check_output(
        ["gh", "release", "view", tag, "--repo", REPO, "--json", "databaseId"], timeout=60))["databaseId"]
    endpoint = f"releases/{release_id}"
    check_assets(api(endpoint), tag, path, draft=True)
    check_tag(tag, channel())
    published = api(endpoint, {"draft": False, "make_latest": "true"})
    check_assets(published, tag, path, draft=False)
    print(published["html_url"])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("operation", choices=("metadata", "plan", "verify", "authorize", "publish"))
    args = parser.parse_args()
    if args.operation == "metadata":
        metadata()
    elif args.operation == "plan":
        plan()
    else:
        {"verify": verify_bundle, "authorize": authorize, "publish": publish}[args.operation](Path("out"))
