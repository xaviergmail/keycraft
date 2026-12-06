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
from pathlib import Path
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


class WorkflowEvidenceTests(unittest.TestCase):
    def test_run_id_and_run_number_are_not_confused_with_merge_sha(self) -> None:
        head = "a" * 40
        run = {
            "id": 47015464614,
            "run_number": 88,
            "run_attempt": 2,
            "name": "Check pull requests",
            "path": ".github/workflows/checks.yml",
            "workflow_id": 436733181,
            "event": "pull_request",
            "status": "completed",
            "conclusion": "success",
            "head_sha": head,
            "head_branch": "feature",
            "repository": {"full_name": "xaviergmail/keycraft"},
            "head_repository": {"full_name": "xaviergmail/keycraft"},
            "pull_requests": [
                {"number": 7, "base": {"ref": "main"}, "head": {"sha": head}}
            ],
        }
        pr = publisher.PullRequest(
            7, head, "b" * 40, "main", "xaviergmail/keycraft", "xaviergmail/keycraft", False
        )
        identity = publisher.validate_workflow_run(run, pr, expected_workflow_id=436733181)
        self.assertEqual(identity.id, 47015464614)
        self.assertEqual(identity.run_number, 88)
        self.assertNotEqual(identity.head_sha, pr.merge_sha)
        for wrong, message in [
            ({**run, "head_repository": {"full_name": "someone/fork"}}, "fork workflow"),
            ({**run, "head_sha": "d" * 40}, "not the current PR head"),
            ({**run, "conclusion": "failure"}, "did not complete successfully"),
        ]:
            with self.subTest(message=message), self.assertRaisesRegex(publisher.PublisherError, message):
                publisher.validate_workflow_run(wrong, pr, expected_workflow_id=436733181)

    def test_complete_inventory_seam_keeps_internal_and_skips_fork(self) -> None:
        internal = {
            "number": 7,
            "state": "open",
            "draft": True,
            "merge_commit_sha": "b" * 40,
            "base": {"ref": "main", "repo": {"full_name": "xaviergmail/keycraft"}},
            "head": {"sha": "a" * 40, "repo": {"full_name": "xaviergmail/keycraft"}},
        }
        fork = {
            "number": 8,
            "state": "open",
            "base": {"ref": "main", "repo": {"full_name": "xaviergmail/keycraft"}},
            "head": {"sha": "c" * 40, "repo": {"full_name": "someone/fork"}},
        }

        class FakeApi:
            def paginate(self, *args, **kwargs):
                return iter([internal, fork])

        inventory = publisher.fetch_open_inventory(FakeApi())
        self.assertEqual([pr.number for pr in inventory], [7])
        self.assertEqual(inventory[0].merge_sha, "b" * 40)


class ReconciliationTests(unittest.TestCase):
    def pr(self, number: int, head: str = "a" * 40) -> publisher.PullRequest:
        return publisher.PullRequest(
            number, head, "b" * 40, "main", "xaviergmail/keycraft", "xaviergmail/keycraft", False
        )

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
