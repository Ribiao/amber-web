"""Exercise the write path with an in-memory GitHub. No network or credentials."""
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import packages
import release


class TestRelease(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name)
        for name in packages.PACKAGES.values():
            (self.path / name).write_bytes(name.encode())
        packages.inventory(self.path, seal=True)
        self.tag = "v0.10.1"
        self.commit = "b" * 40
        self.env = dict(GITHUB_REPOSITORY=release.REPO, GITHUB_SHA=self.commit,
                        GITHUB_EVENT_NAME="push", GITHUB_REF_NAME=self.tag,
                        GITHUB_REF="refs/tags/" + self.tag, GITHUB_RUN_ID="123",
                        ARTIFACT_ID="42", ARTIFACT_DIGEST="a" * 64)
        self.approved = dict(state="approved", user=dict(login="Weakcat"),
                             environments=[dict(name="production")])
        self.artifact = dict(name="amber-web-release", id=42, expired=False,
                             digest="sha256:" + self.env["ARTIFACT_DIGEST"],
                             workflow_run=dict(id=123, head_sha=self.commit))
        self.draft = dict(tag_name=self.tag, draft=True, prerelease=False, html_url="fixture",
                          assets=[dict(name=p.name, size=p.stat().st_size, state="uploaded",
                                       digest="sha256:" + packages.sha(p)) for p in self.path.iterdir()])
        self.responses = {
            "releases/latest": dict(tag_name="v0.10.0", draft=False, prerelease=False),
            "commits/refs%2Ftags%2F" + self.tag: dict(sha=self.commit),
            f"compare/{self.commit}...main?per_page=1": dict(merge_base_commit=dict(sha=self.commit)),
            "actions/runs/123/approvals": [self.approved], "actions/artifacts/42": self.artifact,
            "releases?per_page=100": [], "releases/17": self.draft,
        }
        self.writes = []
        env = patch.dict(os.environ, self.env, clear=True)
        env.start()
        self.addCleanup(env.stop)
        for target, kwargs in [
                ("release.api", dict(side_effect=self.api)),
                ("release.subprocess.run", dict(side_effect=self.create)),
                ("release.subprocess.check_output", dict(return_value=json.dumps(dict(databaseId=17))))]:
            mock = patch(target, **kwargs)
            mock.start()
            self.addCleanup(mock.stop)

    def api(self, endpoint, patch=None):
        if patch:
            self.assertEqual(endpoint, "releases/17")
            self.assertEqual(patch, {"draft": False, "make_latest": "true"})
            self.writes.append("publish")
            return dict(self.draft, draft=False)
        return self.responses[endpoint]

    def create(self, args, **kwargs):
        self.assertEqual(args[:4], ["gh", "release", "create", self.tag])
        self.assertIn("--draft", args)
        self.assertIn("--verify-tag", args)
        self.assertEqual(set(args[-5:]), set(self.path.iterdir()))
        self.writes.append("draft")

    def test_build_follows_local_trials_and_is_stable_on_rerun(self):
        os.environ["GITHUB_RUN_NUMBER"] = "2"
        for attempt in ("1", "2"):
            os.environ["GITHUB_RUN_ATTEMPT"] = attempt
            with patch("release.output") as result:
                release.plan()
                result.assert_called_once_with("0.10.1", "39")
        self.assertEqual(self.writes, [])

    def test_approved_draft_promoted_once(self):
        release.publish(self.path)
        self.assertEqual(self.writes, ["draft", "publish"])

    def test_manual_run_cannot_publish(self):
        os.environ["GITHUB_EVENT_NAME"] = "workflow_dispatch"
        with self.assertRaises(ValueError):
            release.publish(self.path)
        self.assertEqual(self.writes, [])

    def test_version_and_tag_rules(self):
        for tag in ["v0.9.99", "v0.10.0", "0.10.1", "v1", "v1.00.1", "v1.0.0-rc",
                    "v1.2.3\n", "v1234567890.0.0", "v1.2.3/branch", "v١.0.0"]:
            with self.subTest(tag=tag), self.assertRaises(ValueError):
                release.check_tag(tag, release.channel())
        self.assertGreater(release.parse("v0.10.10"), release.parse("v0.10.9"))

    def test_invalid_authority_or_stale_input_never_creates_draft(self):
        for obj, key, value in [
                (os.environ, "GITHUB_REPOSITORY", "Weakcat/amber-web"),
                (self.approved, "user", dict(login="Ribiao")),
                (self.approved, "state", "rejected"), (self.approved, "user", dict(login="someone")),
                (self.approved, "environments", [dict(name="staging")]),
                (self.responses, "actions/runs/123/approvals", []),
                (self.responses, "releases?per_page=100", [self.draft]),
                (self.responses["releases/latest"], "tag_name", "v0.11.0"),
                (self.responses["commits/refs%2Ftags%2F" + self.tag], "sha", "other"),
                (self.responses, f"compare/{self.commit}...main?per_page=1",
                 dict(merge_base_commit=dict(sha="other"))),
                (self.artifact, "expired", True), (self.artifact, "digest", "sha256:other"),
                (self.artifact["workflow_run"], "id", 321),
                (self.artifact["workflow_run"], "head_sha", "other")]:
            with self.subTest(key=key), patch.dict(obj, {key: value}), self.assertRaises(ValueError):
                release.publish(self.path)
        self.assertEqual(self.writes, [])

    def test_modified_files_or_unexpected_entries(self):
        unexpected = self.path / "private.toml"
        unexpected.write_text("private")
        with self.assertRaises(ValueError):
            release.publish(self.path)
        unexpected.unlink()
        package = self.path / packages.PACKAGES["linux-arm64"]
        package.write_bytes(b"bad")
        with self.assertRaises(ValueError):
            release.publish(self.path)
        package.unlink()
        with self.assertRaises(ValueError):
            release.publish(self.path)
        self.assertEqual(self.writes, [])

    def test_corrupt_upload_stays_in_draft(self):
        for field, value in [("state", "new"), ("size", 0), ("digest", "wrong"), ("name", "other")]:
            self.writes.clear()
            with self.subTest(field=field), patch.dict(self.draft["assets"][0], {field: value}):
                with self.assertRaises(ValueError):
                    release.publish(self.path)
                self.assertEqual(self.writes, ["draft"])

    def test_tag_moved_during_upload(self):
        def move(*args, **kwargs):
            self.responses["commits/refs%2Ftags%2F" + self.tag]["sha"] = "moved"
            self.writes.append("draft")

        with patch("release.subprocess.run", side_effect=move), self.assertRaises(ValueError):
            release.publish(self.path)
        self.assertEqual(self.writes, ["draft"])
