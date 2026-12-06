#!/usr/bin/env python3
"""Focused, dependency-free tests for the trusted preview publisher.

These tests are intentionally separate from the Node test command.  They cover the trust
boundary and reconciliation decisions without contacting GitHub or Pages.
"""

from __future__ import annotations

import importlib.util
import io
import json
import stat
import sys
import tempfile
import unittest
import warnings
import zipfile
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from threading import Thread
from unittest.mock import patch


MODULE_PATH = Path(__file__).resolve().parents[1] / "tools" / "publish-previews.py"
SPEC = importlib.util.spec_from_file_location("keycraft_preview_publisher", MODULE_PATH)
assert SPEC and SPEC.loader
publisher = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = publisher
SPEC.loader.exec_module(publisher)


class ArchiveTrustTests(unittest.TestCase):
    def archive(self, *entries: tuple[str | zipfile.ZipInfo, bytes]) -> bytes:
        output = io.BytesIO()
        with warnings.catch_warnings(), zipfile.ZipFile(output, "w", compression=zipfile.ZIP_DEFLATED) as archive:
            warnings.filterwarnings("ignore", message="Duplicate name:")
            for name, content in entries:
                archive.writestr(name, content)
        return output.getvalue()

    def metadata(self) -> bytes:
        return json.dumps(
            {"pr": 7, "head": "a" * 40, "merge": "b" * 40, "run": 12, "attempt": 1}
        ).encode()

    def test_extracts_only_metadata_and_site(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            metadata = publisher.extract_verified_archive(
                self.archive(("metadata.json", self.metadata()), ("site/index.html", b"preview")),
                temporary,
            )
            self.assertEqual(metadata.pr, 7)
            self.assertEqual((Path(temporary) / "site/index.html").read_bytes(), b"preview")

    def test_rejects_escape_duplicate_and_unexpected_entries(self) -> None:
        cases = [
            (("metadata.json", self.metadata()), ("site/../escape", b"bad")),
            (("metadata.json", self.metadata()), ("site/index.html", b"one"), ("site/index.html", b"two")),
            (("metadata.json", self.metadata()), ("run.sh", b"not executable")),
        ]
        for entries in cases:
            with self.subTest(entries=entries), tempfile.TemporaryDirectory() as temporary:
                with self.assertRaises(publisher.ArchiveError):
                    publisher.extract_verified_archive(self.archive(*entries), temporary)

    def test_refuses_unbound_metadata_and_symlinks(self) -> None:
        link = zipfile.ZipInfo("site/link")
        link.create_system = 3
        link.external_attr = (stat.S_IFLNK | 0o777) << 16
        wrong = publisher.CandidateMetadata.from_value(
            {"pr": 7, "head": "d" * 40, "merge": "b" * 40, "run": 12, "attempt": 1}
        )
        self.assertRaisesRegex(
            publisher.ArchiveError, "no metadata.json", self.extract,
            self.archive(("site/index.html", b"preview")),
        )
        self.assertRaisesRegex(
            publisher.ArchiveError, "does not match", self.extract,
            self.archive(("metadata.json", self.metadata()), ("site/index.html", b"preview")),
            expected=wrong,
        )
        self.assertRaisesRegex(
            publisher.ArchiveError, "link or special file", self.extract,
            self.archive(("metadata.json", self.metadata()), (link, b"index.html")),
        )

    def extract(self, data: bytes, **kwargs):
        with tempfile.TemporaryDirectory() as temporary:
            return publisher.extract_verified_archive(data, temporary, **kwargs)

    def test_applies_a_budget_to_inflated_zip_entries(self) -> None:
        data = self.archive(("metadata.json", self.metadata()), ("site/index.html", b"x" * 512))
        with patch.object(publisher, "MAX_UNCOMPRESSED_BYTES", 256):
            self.assertRaisesRegex(publisher.ArchiveError, "uncompressed size limit", self.extract, data)


class ArtifactDownloadTests(unittest.TestCase):
    def test_github_api_accepts_the_rest_media_type_before_the_zip_redirect(self) -> None:
        signed_url = "https://storage.example.test/preview.zip?signature=temporary"

        class ActionsApi(BaseHTTPRequestHandler):
            def do_GET(self):
                if self.headers.get("Accept") != "application/vnd.github+json":
                    self.send_error(415)
                    return
                self.send_response(302)
                self.send_header("Location", signed_url)
                self.end_headers()

            def log_message(self, format, *args):
                pass

        def storage_response(request, *, timeout):
            self.assertEqual(request.full_url, signed_url)
            self.assertIsNone(request.get_header("Authorization"))
            response = io.BytesIO(b"the preview archive")
            response.headers = {"Content-Length": "19"}
            return response

        with HTTPServer(("127.0.0.1", 0), ActionsApi) as server:
            server.timeout = 2
            worker = Thread(target=server.handle_request)
            worker.start()
            try:
                with patch.object(publisher.urllib.request, "urlopen", side_effect=storage_response):
                    api = publisher.GitHubClient("source-workflow-token", api_url=f"http://127.0.0.1:{server.server_port}", timeout=2)
                    self.assertEqual(api.get_bytes("/repos/xaviergmail/keycraft/actions/artifacts/7/zip"), b"the preview archive")
            finally:
                worker.join()


class WorkflowEvidenceTests(unittest.TestCase):
    repository = {"full_name": "xaviergmail/keycraft"}
    head = "a" * 40
    merge = "b" * 40
    run_id = 47015464614

    def setUp(self) -> None:
        super().setUp()
        self.internal = {
            "number": 7,
            "state": "open",
            "draft": True,
            "mergeable": True,
            "merge_commit_sha": self.merge,
            "base": {"ref": "main", "repo": self.repository},
            "head": {"sha": self.head, "repo": self.repository},
            "user": {"login": "author"},
        }
        self.run = {
            "id": self.run_id,
            "run_number": 88,
            "run_attempt": 2,
            "name": "KeyCraft preview #7",
            "display_title": "KeyCraft preview #7",
            "path": ".github/workflows/build-previews.yml",
            "workflow_id": 436733181,
            "event": "workflow_run",
            "status": "completed",
            "conclusion": "success",
            "head_sha": "c" * 40,
            "head_branch": "main",
            "repository": self.repository,
            "head_repository": self.repository,
        }
        self.pr = publisher.PullRequest(7, self.head, self.merge, "author", True)

    def api(self, *, internal=None, access=None, rows=None, jobs=()):
        pr = self.internal if internal is None else internal
        permissions = {"author": "write", "maintainer": "admin"} if access is None else access
        run = self.run
        commit = self.merge

        class FakeApi:
            def get_json(self, path, **kwargs):
                if "/collaborators/" in path:
                    return {"permission": permissions.get(path.split("/")[-2], "read")}
                if "/pulls/" in path:
                    return pr
                if path.endswith("/merge"):
                    return {"object": {"sha": commit}}
                if "/actions/runs/" in path:
                    return run
                raise AssertionError(path)

            def paginate(self, path, *, list_key=None, **kwargs):
                if path.endswith("/pulls"):
                    return iter(rows if rows is not None else [pr])
                if list_key == "jobs":
                    return iter(jobs)
                raise AssertionError(f"unexpected access before admission: {path}")

        return FakeApi()

    def test_only_main_preview_runs_are_accepted(self) -> None:
        identity = publisher.validate_workflow_run(self.run, self.pr, expected_workflow_id=436733181)
        self.assertEqual((identity.id, identity.run_number, identity.attempt), (self.run_id, 88, 2))
        for fields, message in [
            ({"head_repository": {"full_name": "someone/fork"}}, "source repository"),
            ({"head_branch": "feature"}, "did not originate on main"),
            ({"event": "pull_request"}, "did not originate on main"),
            ({"path": ".github/workflows/checks.yml"}, "preview build workflow"),
            ({"workflow_id": 1}, "main preview workflow ID"),
            ({"display_title": "KeyCraft preview #8"}, "different pull request"),
            ({"conclusion": "failure"}, "did not complete successfully"),
        ]:
            with self.subTest(message=message), self.assertRaisesRegex(publisher.PublisherError, message):
                publisher.validate_workflow_run({**self.run, **fields}, self.pr, expected_workflow_id=436733181)

    def test_dispatch_cannot_bypass_contributor_or_fork_gate(self) -> None:
        event = {"repository": self.repository, "inputs": {"pr": "7"}}
        authorize = publisher.authorize_preview
        self.assertEqual(authorize(self.api(), "workflow_dispatch", event, "maintainer", "maintainer"), self.pr)
        self.assertIsNone(authorize(self.api(), "workflow_dispatch", event, "maintainer", "reader"))
        self.assertIsNone(authorize(
            self.api(access={"author": "read", "maintainer": "admin"}),
            "workflow_dispatch", event, "maintainer", "maintainer",
        ))
        fork = {**self.internal, "head": {"sha": self.head, "repo": {"full_name": "elsewhere/keycraft"}}}
        self.assertIsNone(authorize(self.api(internal=fork), "workflow_dispatch", event, "maintainer", "maintainer"))

    def test_stale_or_failed_check_cannot_admit_a_build(self) -> None:
        checked_run = {
            "path": ".github/workflows/checks.yml", "event": "pull_request", "conclusion": "success",
            "repository": self.repository, "head_repository": self.repository, "head_sha": self.head,
            "actor": {"login": "maintainer"},
            "pull_requests": [{"number": 7, "base": {"ref": "main"}, "head": {"sha": self.head}}],
        }
        event = {"repository": self.repository, "workflow_run": checked_run}
        authorize = publisher.authorize_preview
        self.assertEqual(authorize(self.api(), "workflow_run", event, "maintainer", "maintainer"), self.pr)
        moved = {**self.internal, "head": {**self.internal["head"], "sha": "e" * 40}}
        self.assertIsNone(authorize(self.api(internal=moved), "workflow_run", event, "maintainer", "maintainer"))
        for fields in [{"conclusion": "failure"}, {"triggering_actor": {"login": "reader"}}]:
            rejected = {**event, "workflow_run": {**checked_run, **fields}}
            self.assertIsNone(authorize(self.api(), "workflow_run", rejected, "maintainer", "maintainer"))

    def test_unproven_attempt_never_downloads_a_candidate(self) -> None:
        for job in [
            {"name": f"Build preview 7 {self.head} {'d' * 40}", "conclusion": "success"},
            {"name": f"Build preview 7 {self.head} {self.merge}", "conclusion": "failure"},
        ]:
            api = self.api(jobs=[{**job, "status": "completed"}])
            with self.subTest(job=job), tempfile.TemporaryDirectory() as workspace:
                with self.assertRaisesRegex(publisher.PublisherError, "exact PR head and merge"):
                    publisher.load_verified_candidate(api, self.run, self.pr, Path(workspace), expected_workflow_id=436733181)

    def test_inventory_keeps_contributor_drafts_but_not_forks_or_readers(self) -> None:
        rows = [
            self.internal,
            {**self.internal, "number": 8, "head": {"repo": {"full_name": "someone/fork"}}},
            {**self.internal, "number": 9, "user": {"login": "reader"}, "author_association": "CONTRIBUTOR"},
        ]
        self.assertEqual(publisher.fetch_open_inventory(self.api(rows=rows)), [self.pr])


class ReconciliationTests(unittest.TestCase):
    def pr(self, number: int, head: str = "a" * 40) -> publisher.PullRequest:
        return publisher.PullRequest(number, head, "b" * 40, "author", False)

    def record(self, number: int, run: int, head: str = "a" * 40) -> publisher.PreviewRecord:
        return publisher.PreviewRecord(number, head, "b" * 40, run, 1, run, f"{run:064x}", f"pr/{number}/")

    def test_stale_candidate_cannot_replace_last_good(self) -> None:
        previous = self.record(7, 20)
        stale = self.record(7, 19)
        result = publisher.reconcile_snapshot(
            {7: previous}, [self.pr(7)], {7: stale}
        )
        self.assertEqual(result.records[7], previous)
        self.assertEqual(result.statuses[7], "stale")
        self.assertFalse(result.changed)

    def test_incomplete_inventory_does_not_retire_any_path(self) -> None:
        previous = {7: self.record(7, 20), 8: self.record(8, 20)}
        result = publisher.reconcile_snapshot(previous, [self.pr(7)], {}, inventory_complete=False)
        self.assertEqual(result.records, previous)
        self.assertFalse(result.retired)
        self.assertFalse(result.changed)

    def test_overlapping_updates_and_late_close_only_change_their_own_paths(self) -> None:
        previous = {7: self.record(7, 20), 8: self.record(8, 20)}
        first = publisher.reconcile_snapshot(previous, [self.pr(7), self.pr(8)], {7: self.record(7, 21)})
        self.assertEqual(first.records, {7: self.record(7, 21), 8: previous[8]})
        second = publisher.reconcile_snapshot(first.records, [self.pr(7), self.pr(8)], {8: self.record(8, 22)})
        self.assertEqual(second.records, {7: first.records[7], 8: self.record(8, 22)})
        closed = publisher.reconcile_snapshot(second.records, [self.pr(7)], {8: self.record(8, 23)})
        self.assertEqual(closed.records, {7: first.records[7]})
        self.assertEqual(closed.retired, frozenset({8}))
        late = publisher.reconcile_snapshot(closed.records, [self.pr(7)], {8: self.record(8, 23)}, retire_numbers=(8,))
        self.assertEqual(late.records, closed.records)
        self.assertFalse(late.changed)


class DeploymentStatusTests(unittest.TestCase):
    def test_waits_until_pages_serves_the_expected_snapshot(self) -> None:
        previous = publisher.manifest_value({})
        record = publisher.PreviewRecord(7, "a" * 40, "b" * 40, 12, 1, 12, "c" * 64, "pr/7/")
        expected = publisher.manifest_value({7: record})
        with patch.object(publisher, "fetch_live_manifest", side_effect=[previous, publisher.PublisherError("HTTP 404"), expected]):
            deployed = publisher.wait_for_destination_deployment(expected["snapshot"], poll_seconds=0)
        self.assertTrue(deployed.deployed)
        self.assertEqual(deployed.live_manifest, expected)

    def test_failed_publication_preserves_the_last_served_snapshot(self) -> None:
        previous = publisher.manifest_value({})
        with patch.object(publisher, "fetch_live_manifest", return_value=previous):
            deployed = publisher.wait_for_destination_deployment("a" * 64, timeout_seconds=0)
        self.assertFalse(deployed.deployed)
        self.assertEqual(deployed.live_manifest, previous)

    def test_rejects_a_served_manifest_with_missing_snapshot_records(self) -> None:
        record = publisher.PreviewRecord(7, "a" * 40, "b" * 40, 12, 1, 12, "c" * 64, "pr/7/")
        manifest = publisher.manifest_value({7: record})
        manifest["previews"] = []
        with self.assertRaisesRegex(publisher.PublisherError, "snapshot digest is incorrect"):
            publisher._manifest_from_bytes(publisher._canonical_json(manifest))

    def test_failed_candidate_has_no_live_link(self) -> None:
        body = publisher.build_comment(
            7,
            record=None,
            live_record=None,
            live_snapshot="old",
            expected_snapshot="new",
            open_pr=True,
            reason="candidate rejected",
        )
        self.assertIn("**Stale.**", body)
        self.assertNotIn("Open preview", body)

    def test_comment_distinguishes_live_stale_and_retired(self) -> None:
        record = publisher.PreviewRecord(7, "a" * 40, "b" * 40, 12, 1, 12, "c" * 64, "pr/7/")
        live = publisher.build_comment(
            7,
            record=record,
            live_record=record.as_dict(),
            live_snapshot="expected",
            expected_snapshot="expected",
            open_pr=True,
            current_head=record.head,
            current_merge=record.merge,
        )
        stale = publisher.build_comment(
            7,
            record=record,
            live_record=record.as_dict(),
            live_snapshot="old",
            expected_snapshot="expected",
            open_pr=True,
        )
        changed_merge = publisher.build_comment(
            7,
            record=record,
            live_record=record.as_dict(),
            live_snapshot="expected",
            expected_snapshot="expected",
            open_pr=True,
            current_head=record.head,
            current_merge="d" * 40,
        )
        retired = publisher.build_comment(
            7,
            record=None,
            live_record=None,
            live_snapshot="expected",
            expected_snapshot="expected",
            open_pr=False,
        )
        self.assertIn("**Live.**", live)
        self.assertIn("**Stale.**", stale)
        self.assertIn("**Stale.**", changed_merge)
        self.assertIn(f"Served head `{record.head}`; merge `{record.merge}`", changed_merge)
        self.assertIn("**Retired.**", retired)

    def test_failed_cleanup_keeps_the_verified_live_link(self) -> None:
        record = publisher.PreviewRecord(7, "a" * 40, "b" * 40, 12, 1, 12, "c" * 64, "pr/7/")
        body = publisher.build_comment(
            7, record=None, live_record=record.as_dict(), live_snapshot="old",
            expected_snapshot="new", open_pr=False,
        )
        self.assertIn("Retirement is pending", body)
        self.assertIn("[Open preview]", body)


if __name__ == "__main__":
    unittest.main()
