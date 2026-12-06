#!/usr/bin/env python3
"""Reconcile checked, same-repository PR builds into the preview Pages repository.

This file is deliberately self-contained and uses only the Python standard library.  It is
run from the default branch by a trusted workflow.  Downloaded PR output is treated as bytes:
it is never imported, installed, or executed.  The only executable used for an archive is the
trusted checkout's static site verifier.
"""

from __future__ import annotations

import hashlib
import io
import json
import os
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from dataclasses import dataclass, replace
from pathlib import Path, PurePosixPath
from typing import Any, Iterable, Mapping, Sequence

SOURCE_REPOSITORY = "xaviergmail/keycraft"
DESTINATION_REPOSITORY = "xaviergmail/keycraft-previews"
BUILD_WORKFLOW = "Build KeyCraft preview"
BUILD_WORKFLOW_FILE = "build-previews.yml"
DESTINATION_WORKFLOW = "Deploy preview snapshot"
DESTINATION_BRANCH = "main"
DESTINATION_PAGES_URL = "https://xaviergmail.github.io/keycraft-previews/"
PREVIEW_ARTIFACT_PREFIX = "keycraft-preview-"
MANIFEST_NAME = "preview-snapshot.json"
PREVIEW_PATH_PREFIX = "pr"
SHA_RE = re.compile(r"^[0-9a-f]{40}$")

# These limits apply before any archive is unpacked.  They are intentionally below GitHub
# Pages and Actions limits so an accidental or malicious archive cannot consume the runner.
MAX_ARCHIVE_BYTES = 100 * 1024 * 1024
MAX_UNCOMPRESSED_BYTES = 100 * 1024 * 1024
MAX_FILE_BYTES = 25 * 1024 * 1024
MAX_PREVIEW_BYTES = 50 * 1024 * 1024
MAX_SNAPSHOT_BYTES = 200 * 1024 * 1024
MAX_SNAPSHOT_FILES = 100_000
MAX_SITE_FILES = 10_000
MAX_METADATA_BYTES = 32 * 1024
MAX_PAGINATION_PAGES = 1_000


class PublisherError(RuntimeError):
    """A candidate or GitHub response failed a trusted publisher invariant."""


class ArchiveError(PublisherError):
    """An Actions artifact is not a safe preview archive."""


class InventoryError(PublisherError):
    """The PR inventory could not be established as complete."""


@dataclass(frozen=True)
class CandidateMetadata:
    pr: int
    head: str
    merge: str
    run: int
    attempt: int

    @classmethod
    def from_value(cls, value: Any) -> "CandidateMetadata":
        if not isinstance(value, dict):
            raise ArchiveError("metadata.json must contain an object")
        required = {"pr", "head", "merge", "run", "attempt"}
        if set(value) != required:
            raise ArchiveError("metadata.json must contain exactly pr, head, merge, run and attempt")
        return cls(
            pr=_positive_int(value["pr"], "metadata.pr"),
            head=_sha(value["head"], "metadata.head"),
            merge=_sha(value["merge"], "metadata.merge"),
            run=_positive_int(value["run"], "metadata.run"),
            attempt=_positive_int(value["attempt"], "metadata.attempt"),
        )



@dataclass(frozen=True)
class RunIdentity:
    id: int
    run_number: int
    attempt: int
    head_sha: str

@dataclass(frozen=True)
class PullRequest:
    number: int
    head_sha: str
    merge_sha: str | None
    author: str
    draft: bool


@dataclass(frozen=True)
class PreviewRecord:
    pr: int
    head: str
    merge: str
    run: int
    attempt: int
    run_number: int
    site_sha256: str
    path: str

    @classmethod
    def from_value(cls, value: Any) -> "PreviewRecord":
        if not isinstance(value, dict):
            raise PublisherError("preview snapshot contains a non-object record")
        required = {"pr", "head", "merge", "run", "attempt", "run_number", "site_sha256", "path"}
        if set(value) != required:
            raise PublisherError("preview snapshot record has unexpected fields")
        pr = _positive_int(value["pr"], "preview.pr")
        head = _sha(value["head"], "preview.head")
        merge = _sha(value["merge"], "preview.merge")
        run = _positive_int(value["run"], "preview.run")
        attempt = _positive_int(value["attempt"], "preview.attempt")
        run_number = _positive_int(value["run_number"], "preview.run_number")
        site_sha256 = value["site_sha256"]
        if not isinstance(site_sha256, str) or not re.fullmatch(r"[0-9a-f]{64}", site_sha256):
            raise PublisherError("preview.site_sha256 is not a lowercase SHA-256 digest")
        path = value["path"]
        if path != f"pr/{pr}/":
            raise PublisherError("preview path is not the canonical PR path")
        return cls(pr, head, merge, run, attempt, run_number, site_sha256, path)

    @classmethod
    def from_candidate(
        cls,
        metadata: CandidateMetadata,
        site_sha256: str,
        run_number: int,
    ) -> "PreviewRecord":
        if not re.fullmatch(r"[0-9a-f]{64}", site_sha256):
            raise PublisherError("candidate site digest is invalid")
        return cls(
            metadata.pr,
            metadata.head,
            metadata.merge,
            metadata.run,
            metadata.attempt,
            _positive_int(run_number, "candidate run number"),
            site_sha256,
            f"pr/{metadata.pr}/",
        )

    def as_dict(self) -> dict[str, Any]:
        return {
            "pr": self.pr,
            "head": self.head,
            "merge": self.merge,
            "run": self.run,
            "attempt": self.attempt,
            "run_number": self.run_number,
            "site_sha256": self.site_sha256,
            "path": self.path,
        }

    @property
    def acceptance_key(self) -> tuple[int, int]:
        return self.run_number, self.attempt


@dataclass(frozen=True)
class ReconcileResult:
    records: dict[int, PreviewRecord]
    added_or_updated: frozenset[int]
    retired: frozenset[int]
    statuses: dict[int, str]
    changed: bool


@dataclass(frozen=True)
class CandidateSite:
    metadata: CandidateMetadata
    run_number: int
    site_dir: Path
    site_sha256: str


@dataclass(frozen=True)
class ApiResponse:
    value: Any
    headers: Mapping[str, str]
    status: int


@dataclass(frozen=True)
class DeploymentResult:
    deployed: bool
    live_manifest: dict[str, Any] | None
    reason: str


def _positive_int(value: Any, label: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value <= 0 or value > 2**53 - 1:
        raise PublisherError(f"{label} must be a positive safe integer")
    return value


def _sha(value: Any, label: str) -> str:
    if not isinstance(value, str) or not SHA_RE.fullmatch(value):
        raise PublisherError(f"{label} must be a lowercase full hexadecimal SHA")
    return value


def _canonical_json(value: Any) -> bytes:
    return (json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")) + "\n").encode(
        "utf-8"
    )


def _repository(value: Any) -> str | None:
    return value.get("full_name") if isinstance(value, dict) else None


def _login(user: Any) -> str:
    login = user.get("login") if isinstance(user, dict) else None
    if not isinstance(login, str) or not login:
        raise InventoryError("GitHub did not identify a PR author or workflow actor")
    return login.lower()


def has_write_access(api: GitHubClient, login: str, source_repository: str = SOURCE_REPOSITORY) -> bool:
    user = urllib.parse.quote(login, safe="")
    value = api.get_json(f"/repos/{source_repository}/collaborators/{user}/permission")
    if not isinstance(value, dict) or not isinstance(value.get("permission"), str):
        raise InventoryError(f"GitHub did not return a repository permission for {login}")
    return value["permission"] in ("admin", "maintain", "write")


def parse_pull_request(value: Any, *, source_repository: str = SOURCE_REPOSITORY) -> PullRequest | None:
    """Parse one API PR row; return None for an ineligible fork/base without hiding malformed data."""
    if not isinstance(value, dict):
        raise InventoryError("GitHub returned a non-object pull request")
    number = _positive_int(value.get("number"), "pull request number")
    if value.get("state") != "open":
        return None
    base = value.get("base")
    head = value.get("head")
    if not isinstance(base, dict) or not isinstance(head, dict):
        raise InventoryError(f"pull request #{number} has incomplete base/head metadata")
    base_repository = _repository(base.get("repo"))
    head_repository = _repository(head.get("repo"))
    # A deleted fork has no head repository and cannot be published.  It remains visible to
    # ordinary checks but is intentionally absent from the eligible inventory.
    if base_repository != source_repository or base.get("ref") != "main" or head_repository != source_repository:
        return None
    head_sha = _sha(head.get("sha"), f"pull request #{number} head SHA")
    merge_value = value.get("merge_commit_sha")
    merge_sha = None if merge_value is None else _sha(merge_value, f"pull request #{number} merge SHA")
    draft = value.get("draft", False)
    if not isinstance(draft, bool):
        raise InventoryError(f"pull request #{number} has an invalid draft flag")
    return PullRequest(number, head_sha, merge_sha, _login(value.get("user")), draft)


def _canonical_zip_name(name: str) -> tuple[str, bool]:
    if not isinstance(name, str) or not name or "\x00" in name:
        raise ArchiveError("archive contains an invalid path")
    if "\\" in name or name.startswith("/") or re.match(r"^[A-Za-z]:", name):
        raise ArchiveError(f"archive contains a non-canonical path: {name!r}")
    is_directory = name.endswith("/")
    stem = name[:-1] if is_directory else name
    parts = stem.split("/")
    if not stem or any(part in ("", ".", "..") for part in parts):
        raise ArchiveError(f"archive contains a non-canonical path: {name!r}")
    canonical = "/".join(parts) + ("/" if is_directory else "")
    if canonical != name:
        raise ArchiveError(f"archive contains a non-canonical path: {name!r}")
    return canonical, is_directory


def _entry_kind(info: zipfile.ZipInfo, name: str, is_directory: bool) -> None:
    mode = (info.external_attr >> 16) & 0o170000
    if is_directory:
        if mode not in (0, stat.S_IFDIR):
            raise ArchiveError(f"archive directory has a non-directory mode: {name}")
    elif mode not in (0, stat.S_IFREG):
        raise ArchiveError(f"archive contains a link or special file: {name}")
    if info.flag_bits & 0x1:
        raise ArchiveError("encrypted preview archives are not accepted")


def _archive_bytes(archive: bytes | bytearray | memoryview | str | os.PathLike[str]) -> bytes:
    if isinstance(archive, (bytes, bytearray, memoryview)):
        data = bytes(archive)
    else:
        try:
            data = Path(archive).read_bytes()
        except OSError as error:
            raise ArchiveError(f"cannot read preview artifact: {error}") from error
    if len(data) > MAX_ARCHIVE_BYTES:
        raise ArchiveError("preview artifact exceeds the compressed size limit")
    return data


def extract_verified_archive(
    archive: bytes | bytearray | memoryview | str | os.PathLike[str],
    destination: str | os.PathLike[str],
    *,
    expected: CandidateMetadata | None = None,
) -> CandidateMetadata:
    """Safely unpack metadata.json and site/** into *destination* and return its metadata."""
    data = _archive_bytes(archive)
    destination_path = Path(destination)
    if destination_path.exists() and destination_path.is_symlink():
        raise ArchiveError("archive destination is a symlink")
    destination_path.mkdir(parents=True, exist_ok=True)
    site_path = destination_path / "site"
    if site_path.exists() and (site_path.is_symlink() or not site_path.is_dir()):
        raise ArchiveError("archive destination site/ is not a regular directory")
    site_path.mkdir(exist_ok=True)
    try:
        archive_file = zipfile.ZipFile(io.BytesIO(data))
    except (OSError, zipfile.BadZipFile) as error:
        raise ArchiveError(f"invalid preview ZIP: {error}") from error
    with archive_file:
        infos = archive_file.infolist()
        if not infos:
            raise ArchiveError("preview artifact is empty")
        seen: set[str] = set()
        metadata_info: zipfile.ZipInfo | None = None
        site_infos: list[zipfile.ZipInfo] = []
        uncompressed_total = 0
        regular_count = 0
        for info in infos:
            name, is_directory = _canonical_zip_name(info.filename)
            if name in seen:
                raise ArchiveError(f"duplicate archive entry: {name}")
            seen.add(name)
            _entry_kind(info, name, is_directory)
            uncompressed_total += max(0, info.file_size)
            if uncompressed_total > MAX_UNCOMPRESSED_BYTES:
                raise ArchiveError("preview artifact exceeds the uncompressed size limit")
            if is_directory:
                if name != "site/" and not name.startswith("site/"):
                    raise ArchiveError(f"unexpected archive directory: {name}")
                continue
            if info.file_size > MAX_FILE_BYTES:
                raise ArchiveError(f"archive file exceeds the per-file size limit: {name}")
            regular_count += 1
            if name == "metadata.json":
                if metadata_info is not None or info.file_size > MAX_METADATA_BYTES:
                    raise ArchiveError("metadata.json is missing, duplicated or too large")
                metadata_info = info
            elif name.startswith("site/") and name != "site/":
                site_infos.append(info)
            else:
                raise ArchiveError(f"unexpected archive file: {name}")
        if metadata_info is None:
            raise ArchiveError("preview artifact has no metadata.json")
        if not site_infos:
            raise ArchiveError("preview artifact has no site files")
        try:
            metadata = CandidateMetadata.from_value(json.loads(archive_file.read(metadata_info).decode("utf-8")))
        except (UnicodeDecodeError, json.JSONDecodeError, zipfile.BadZipFile, KeyError) as error:
            raise ArchiveError(f"metadata.json is not valid UTF-8 JSON: {error}") from error
        except PublisherError as error:
            raise ArchiveError(f"metadata.json is invalid: {error}") from error
        if expected is not None and metadata != expected:
            raise ArchiveError("preview metadata does not match the trusted workflow run")
        if regular_count > MAX_SITE_FILES + 1:
            raise ArchiveError("preview artifact contains too many files")
        for info in site_infos:
            name = info.filename
            relative = name[len("site/") :]
            output = site_path / PurePosixPath(relative)
            output_parent = output.parent
            try:
                output_parent.mkdir(parents=True, exist_ok=True)
            except OSError as error:
                raise ArchiveError(f"cannot create extracted path {name}: {error}") from error
            try:
                output_resolved = output.resolve()
                site_resolved = site_path.resolve()
            except OSError as error:
                raise ArchiveError(f"cannot resolve extracted path {name}: {error}") from error
            if output_resolved != site_resolved and site_resolved not in output_resolved.parents:
                raise ArchiveError(f"archive path escapes site/: {name}")
            if output.exists() or output.is_symlink():
                raise ArchiveError(f"duplicate extracted path: {name}")
            try:
                with archive_file.open(info, "r") as source, output.open("xb") as target:
                    copied = 0
                    while True:
                        chunk = source.read(1024 * 1024)
                        if not chunk:
                            break
                        copied += len(chunk)
                        if copied > MAX_FILE_BYTES:
                            raise ArchiveError(f"archive file exceeds the per-file size limit: {name}")
                        target.write(chunk)
            except (OSError, zipfile.BadZipFile) as error:
                raise ArchiveError(f"cannot extract {name}: {error}") from error
    return metadata


def tree_sha256(root: str | os.PathLike[str]) -> str:
    """Hash every regular file and canonical relative path in a site tree."""
    root_path = Path(root)
    if not root_path.is_dir() or root_path.is_symlink():
        raise PublisherError(f"site tree does not exist: {root}")
    digest = hashlib.sha256()
    files: list[Path] = []
    for path in root_path.rglob("*"):
        if path.is_symlink():
            raise PublisherError(f"site tree contains a symlink: {path}")
        if path.is_file():
            files.append(path)
        elif not path.is_dir():
            raise PublisherError(f"site tree contains a special file: {path}")
    if len(files) > MAX_SITE_FILES:
        raise PublisherError("site tree contains too many files")
    total_bytes = 0
    for path in sorted(files, key=lambda item: item.relative_to(root_path).as_posix()):
        name = path.relative_to(root_path).as_posix()
        encoded = name.encode("utf-8")
        content = path.read_bytes()
        total_bytes += len(content)
        if len(content) > MAX_FILE_BYTES:
            raise PublisherError(f"site file exceeds the per-file size limit: {name}")
        if total_bytes > MAX_PREVIEW_BYTES:
            raise PublisherError("preview site exceeds its total size limit")
        digest.update(len(encoded).to_bytes(8, "big"))
        digest.update(encoded)
        digest.update(len(content).to_bytes(8, "big"))
        digest.update(content)
    return digest.hexdigest()

def enforce_snapshot_budget(root: str | os.PathLike[str]) -> None:
    root_path = Path(root)
    if not root_path.is_dir() or root_path.is_symlink():
        raise PublisherError("destination site tree is missing")
    total = 0
    count = 0
    for path in root_path.rglob("*"):
        if path.is_symlink():
            raise PublisherError(f"destination site contains a symlink: {path}")
        if path.is_file():
            count += 1
            if count > MAX_SNAPSHOT_FILES:
                raise PublisherError("destination snapshot contains too many files")
            size = path.stat().st_size
            if size > MAX_FILE_BYTES:
                raise PublisherError(f"destination file exceeds the per-file size limit: {path}")
            total += size
            if total > MAX_SNAPSHOT_BYTES:
                raise PublisherError("destination snapshot exceeds its total size limit")
        elif not path.is_dir():
            raise PublisherError(f"destination site contains a special file: {path}")


def verify_preview_site(site_dir: str | os.PathLike[str], metadata: CandidateMetadata, *, root: Path | None = None) -> None:
    """Run only the trusted checkout's verifier against an extracted candidate."""
    trusted_root = root or Path(__file__).resolve().parents[1]
    verifier = trusted_root / "tools" / "verify-preview.mjs"
    if not verifier.is_file():
        raise PublisherError(f"trusted site verifier is missing: {verifier}")
    command = [
        "node",
        str(verifier),
        str(Path(site_dir).resolve()),
        str(metadata.pr),
        metadata.head,
        metadata.merge,
    ]
    environment = os.environ.copy()
    environment.pop("NODE_OPTIONS", None)
    try:
        result = subprocess.run(
            command,
            cwd=trusted_root,
            env=environment,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            check=False,
            timeout=120,
        )
    except (OSError, subprocess.TimeoutExpired) as error:
        raise PublisherError(f"trusted preview verifier could not run: {error}") from error
    if result.returncode != 0:
        detail = (result.stderr or result.stdout).strip().replace("\n", " ")
        raise PublisherError(f"preview site verification failed: {detail[:500]}")


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, request: urllib.request.Request, fp: Any, code: int, msg: str, headers: Any) -> None:
        return None


class GitHubClient:
    """Small REST client with strict pagination and no GitHub SDK dependency."""

    def __init__(self, token: str | None, *, api_url: str | None = None, timeout: float = 30.0):
        self.token = token
        self.api_url = (api_url or os.environ.get("GITHUB_API_URL", "https://api.github.com")).rstrip("/")
        self.timeout = timeout

    def request(
        self,
        method: str,
        path: str,
        *,
        params: Mapping[str, Any] | None = None,
        body: Any | None = None,
        accept: str = "application/vnd.github+json",
        raw: bool = False,
    ) -> ApiResponse:
        if not path.startswith("/"):
            raise PublisherError(f"GitHub path is not absolute: {path}")
        url = self.api_url + path
        if params:
            encoded = urllib.parse.urlencode([(key, value) for key, value in params.items() if value is not None])
            if encoded:
                url += ("&" if "?" in url else "?") + encoded
        headers = {
            "Accept": accept,
            "User-Agent": "keycraft-preview-publisher",
            "X-GitHub-Api-Version": "2022-11-28",
        }
        if self.token:
            headers["Authorization"] = f"Bearer {self.token}"
        payload = None
        if body is not None:
            payload = json.dumps(body, separators=(",", ":")).encode("utf-8")
            headers["Content-Type"] = "application/json"
        request = urllib.request.Request(url, data=payload, headers=headers, method=method)
        try:
            with urllib.request.urlopen(request, timeout=self.timeout) as response:
                content = response.read()
                response_headers = {key.lower(): value for key, value in response.headers.items()}
                status = response.status
        except urllib.error.HTTPError as error:
            detail = error.read().decode("utf-8", "replace")[:500]
            raise PublisherError(f"GitHub {method} {path} returned HTTP {error.code}: {detail}") from error
        except urllib.error.URLError as error:
            raise PublisherError(f"GitHub {method} {path} failed: {error.reason}") from error
        if raw:
            value: Any = content
        elif not content:
            value = None
        else:
            try:
                value = json.loads(content.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError) as error:
                raise PublisherError(f"GitHub {method} {path} returned invalid JSON: {error}") from error
        return ApiResponse(value, response_headers, status)

    def paginate(
        self,
        path: str,
        *,
        params: Mapping[str, Any] | None = None,
        list_key: str | None = None,
        per_page: int = 100,
    ) -> Iterable[Any]:
        query = dict(params or {})
        query["per_page"] = per_page
        page = 1
        seen_pages = 0
        while True:
            seen_pages += 1
            if seen_pages > MAX_PAGINATION_PAGES:
                raise InventoryError(f"GitHub pagination exceeded {MAX_PAGINATION_PAGES} pages")
            query["page"] = page
            response = self.request("GET", path, params=query)
            payload = response.value
            if isinstance(payload, list):
                rows = payload
            elif isinstance(payload, dict):
                key = list_key
                if key is None:
                    candidates = [name for name, value in payload.items() if isinstance(value, list)]
                    if len(candidates) != 1:
                        raise InventoryError(f"GitHub response for {path} has no unambiguous list")
                    key = candidates[0]
                rows = payload.get(key)
                if not isinstance(rows, list):
                    raise InventoryError(f"GitHub response for {path} has no list named {key}")
            else:
                raise InventoryError(f"GitHub response for {path} is not a list")
            yield from rows
            link = response.headers.get("link", "")
            next_match = re.search(r"<([^>]+)>;\s*rel=[\"']next[\"']", link, re.IGNORECASE)
            if next_match:
                next_url = urllib.parse.urlparse(next_match.group(1))
                api_url = urllib.parse.urlparse(self.api_url)
                if next_url.netloc and next_url.netloc != api_url.netloc:
                    raise InventoryError("GitHub pagination points outside the configured API")
                if not next_url.path:
                    raise InventoryError("GitHub pagination has an invalid next URL")
                next_query = dict(urllib.parse.parse_qsl(next_url.query, keep_blank_values=True))
                try:
                    page = int(next_query.get("page", ""))
                except ValueError as error:
                    raise InventoryError("GitHub pagination has an invalid next page") from error
                if page <= 0:
                    raise InventoryError("GitHub pagination has an invalid next page")
                path = next_url.path
                query = next_query
                continue
            if len(rows) < per_page:
                return
            page += 1

    def get_json(self, path: str, *, params: Mapping[str, Any] | None = None) -> Any:
        return self.request("GET", path, params=params).value

    def get_bytes(self, path: str) -> bytes:
        if not path.startswith("/"):
            raise PublisherError(f"GitHub path is not absolute: {path}")
        url = self.api_url + path
        headers = {
            "Accept": "application/zip",
            "Authorization": f"Bearer {self.token}",
            "User-Agent": "keycraft-preview-publisher",
            "X-GitHub-Api-Version": "2022-11-28",
        }
        opener = urllib.request.build_opener(_NoRedirect())
        try:
            response = opener.open(urllib.request.Request(url, headers=headers), timeout=self.timeout)
        except urllib.error.HTTPError as error:
            if error.code not in (301, 302, 303, 307, 308) or not error.headers.get("Location"):
                raise PublisherError(f"GitHub artifact download returned HTTP {error.code}") from error
            redirect = urllib.parse.urlparse(urllib.parse.urljoin(url, error.headers["Location"]))
            if redirect.scheme != "https" or not redirect.netloc:
                raise PublisherError("GitHub artifact redirect is not HTTPS") from error
            # Never forward the API bearer token to the object-storage host.
            safe_request = urllib.request.Request(
                urllib.parse.urlunparse(redirect),
                headers={"Accept": "application/zip", "User-Agent": "keycraft-preview-publisher"},
            )
            try:
                response = urllib.request.urlopen(safe_request, timeout=self.timeout)
            except (urllib.error.HTTPError, urllib.error.URLError) as redirect_error:
                raise PublisherError(f"GitHub artifact redirect failed: {redirect_error}") from redirect_error
        except urllib.error.URLError as error:
            raise PublisherError(f"GitHub artifact download failed: {error.reason}") from error
        with response:
            length = response.headers.get("Content-Length")
            if length and length.isdigit() and int(length) > MAX_ARCHIVE_BYTES:
                raise PublisherError("preview artifact exceeds the compressed size limit")
            output = bytearray()
            while True:
                chunk = response.read(1024 * 1024)
                if not chunk:
                    break
                output.extend(chunk)
                if len(output) > MAX_ARCHIVE_BYTES:
                    raise PublisherError("preview artifact exceeds the compressed size limit")
        return bytes(output)

    def write_json(self, method: str, path: str, body: Any) -> Any:
        return self.request(method, path, body=body).value


def fetch_open_inventory(api: GitHubClient, *, source_repository: str = SOURCE_REPOSITORY) -> list[PullRequest]:
    raw_rows = list(
        api.paginate(
            f"/repos/{source_repository}/pulls",
            params={"state": "open", "base": "main", "sort": "updated", "direction": "asc"},
        )
    )
    inventory: list[PullRequest] = []
    seen: set[int] = set()
    contributor: dict[str, bool] = {}
    for row in raw_rows:
        parsed = parse_pull_request(row, source_repository=source_repository)
        if parsed is None:
            continue
        if parsed.number in seen:
            raise InventoryError(f"GitHub returned duplicate open PR #{parsed.number}")
        seen.add(parsed.number)
        if parsed.author not in contributor:
            contributor[parsed.author] = has_write_access(api, parsed.author, source_repository)
        if contributor[parsed.author]:
            inventory.append(parsed)
    return sorted(inventory, key=lambda item: item.number)

def fetch_current_pr(api: GitHubClient, pr: PullRequest, *, source_repository: str = SOURCE_REPOSITORY) -> PullRequest:
    value = api.get_json(f"/repos/{source_repository}/pulls/{pr.number}")
    current = parse_pull_request(value, source_repository=source_repository)
    if current is None or current.number != pr.number or not has_write_access(api, current.author, source_repository):
        raise InventoryError(f"PR #{pr.number} is no longer an eligible open internal PR")
    if current.head_sha != pr.head_sha:
        raise InventoryError(f"PR #{pr.number} head changed during preview validation")
    return resolve_merge(api, current, value, source_repository)


def resolve_merge(api: GitHubClient, pr: PullRequest, value: Mapping[str, Any], source_repository: str) -> PullRequest:
    if value.get("mergeable") is not True or pr.merge_sha is None:
        return replace(pr, merge_sha=None)
    ref = api.get_json(f"/repos/{source_repository}/git/ref/pull/{pr.number}/merge")
    merge = ref.get("object", {}).get("sha") if isinstance(ref, dict) else None
    merge = _sha(merge, f"pull request #{pr.number} merge SHA")
    if pr.merge_sha != merge:
        raise InventoryError(f"PR #{pr.number} merge ref disagrees with pull request metadata")
    return replace(pr, merge_sha=merge)


def parse_closed_pr_number(api: GitHubClient, event: Mapping[str, Any]) -> int | None:
    if event.get("action") != "closed":
        return None
    repository = event.get("repository")
    if _repository(repository) != SOURCE_REPOSITORY:
        return None
    pull_request = event.get("pull_request")
    if not isinstance(pull_request, dict):
        return None
    base = pull_request.get("base")
    head = pull_request.get("head")
    if not isinstance(base, dict) or not isinstance(head, dict):
        return None
    if (
        base.get("ref") != "main"
        or _repository(head.get("repo")) != SOURCE_REPOSITORY
        or not has_write_access(api, _login(pull_request.get("user")))
    ):
        return None
    return _positive_int(pull_request.get("number"), "closed pull request number")


def authorize_preview(
    api: GitHubClient, event_name: str, event: Mapping[str, Any], actor: str, triggering_actor: str
) -> PullRequest | None:
    """Admit a current contributor PR without executing anything from it."""
    if _repository(event.get("repository")) != SOURCE_REPOSITORY:
        return None
    actors = {actor.lower(), triggering_actor.lower()}
    checked_head = None
    if event_name == "workflow_dispatch":
        inputs = event.get("inputs", {})
        raw_number = str(inputs.get("pr", ""))
        if not re.fullmatch(r"[1-9][0-9]{0,15}", raw_number):
            raise PublisherError("Dispatch requires a positive pull request number")
        number = _positive_int(int(raw_number), "dispatched pull request number")
    elif event_name == "workflow_run":
        run = event.get("workflow_run", {})
        rows = run.get("pull_requests")
        if (
            run.get("path") != ".github/workflows/checks.yml"
            or run.get("event") != "pull_request"
            or run.get("conclusion") != "success"
            or _repository(run.get("repository")) != SOURCE_REPOSITORY
            or _repository(run.get("head_repository")) != SOURCE_REPOSITORY
            or not rows
            or rows[0].get("base", {}).get("ref") != "main"
        ):
            return None
        number = _positive_int(rows[0].get("number"), "checked pull request number")
        checked_head = _sha(rows[0].get("head", {}).get("sha"), "checked pull request head")
        if run.get("head_sha") != checked_head:
            return None
        actors = {_login(run.get("actor")), _login(run.get("triggering_actor") or run.get("actor"))}
        if triggering_actor != actor:
            actors.add(triggering_actor.lower())
    else:
        return None
    value = api.get_json(f"/repos/{SOURCE_REPOSITORY}/pulls/{number}")
    pr = parse_pull_request(value)
    if pr is None or pr.number != number or (checked_head is not None and pr.head_sha != checked_head):
        return None
    if not all(login and has_write_access(api, login) for login in sorted(actors | {pr.author})):
        return None
    return resolve_merge(api, pr, value, SOURCE_REPOSITORY)


def build_run_title(number: int) -> str:
    return f"KeyCraft preview #{number}"


def _run_identity(run: Mapping[str, Any]) -> RunIdentity:
    return RunIdentity(
        _positive_int(run.get("id"), "workflow run id"),
        _positive_int(run.get("run_number"), "workflow run number"),
        _positive_int(run.get("run_attempt"), "workflow run attempt"),
        _sha(run.get("head_sha"), "workflow run head SHA"),
    )


def validate_workflow_run(
    run: Mapping[str, Any],
    pr: PullRequest,
    *,
    expected_workflow_id: int,
    source_repository: str = SOURCE_REPOSITORY,
) -> RunIdentity:
    """Check the trusted run identity before its artifact is selected."""
    identity = _run_identity(run)
    if run.get("name") != BUILD_WORKFLOW or run.get("path") != f".github/workflows/{BUILD_WORKFLOW_FILE}":
        raise PublisherError("run does not belong to the main preview build workflow")
    if run.get("workflow_id") != expected_workflow_id:
        raise PublisherError("run does not match the main preview workflow ID")
    if run.get("event") not in ("workflow_run", "workflow_dispatch") or run.get("head_branch") != "main":
        raise PublisherError("preview build did not originate on main")
    if run.get("status") != "completed" or run.get("conclusion") != "success":
        raise PublisherError("preview source run did not complete successfully")
    if _repository(run.get("repository")) != source_repository:
        raise PublisherError("preview source run belongs to another repository")
    if _repository(run.get("head_repository")) != source_repository:
        raise PublisherError("preview build did not originate in the source repository")
    if run.get("display_title") != build_run_title(pr.number):
        raise PublisherError("preview run is for a different pull request")
    return identity


def _expected_workflow_id(api: GitHubClient, source_repository: str) -> int:
    value = api.get_json(f"/repos/{source_repository}/actions/workflows/{BUILD_WORKFLOW_FILE}")
    if not isinstance(value, dict):
        raise PublisherError("GitHub did not return the main preview workflow ID")
    return _positive_int(value.get("id"), "main preview workflow ID")


def _candidate_runs(api: GitHubClient, source_repository: str) -> list[dict[str, Any]]:
    rows = api.paginate(
        f"/repos/{source_repository}/actions/workflows/{BUILD_WORKFLOW_FILE}/runs",
        params={"branch": "main", "status": "completed"},
        list_key="workflow_runs",
    )
    result = [row for row in rows if isinstance(row, dict)]
    return sorted(
        result,
        key=lambda row: (
            row.get("run_number", 0) if isinstance(row.get("run_number"), int) else 0,
            row.get("run_attempt", 0) if isinstance(row.get("run_attempt"), int) else 0,
            row.get("id", 0) if isinstance(row.get("id"), int) else 0,
        ),
        reverse=True,
    )


def load_verified_candidate(
    api: GitHubClient,
    run: Mapping[str, Any],
    pr: PullRequest,
    workspace: Path,
    *,
    expected_workflow_id: int,
    source_repository: str = SOURCE_REPOSITORY,
    trusted_root: Path | None = None,
) -> CandidateSite:
    identity = validate_workflow_run(
        run,
        pr,
        expected_workflow_id=expected_workflow_id,
        source_repository=source_repository,
    )
    detail = api.get_json(f"/repos/{source_repository}/actions/runs/{identity.id}")
    if not isinstance(detail, dict):
        raise PublisherError("workflow run detail is not an object")
    detail_identity = validate_workflow_run(
        detail,
        pr,
        expected_workflow_id=expected_workflow_id,
        source_repository=source_repository,
    )
    if detail_identity != identity:
        raise PublisherError("workflow run changed between list and detail requests")
    pr = fetch_current_pr(api, pr, source_repository=source_repository)
    if pr.merge_sha is None:
        raise PublisherError("preview PR has no mergeable revision")
    job_name = f"Build preview {pr.number} {pr.head_sha} {pr.merge_sha}"
    jobs = api.paginate(
        f"/repos/{source_repository}/actions/runs/{identity.id}/attempts/{identity.attempt}/jobs",
        list_key="jobs",
    )
    if not any(
        isinstance(job, dict)
        and job.get("name") == job_name
        and job.get("status") == "completed"
        and job.get("conclusion") == "success"
        for job in jobs
    ):
        raise PublisherError("successful build job for the exact PR head and merge is not proven for this attempt")
    artifacts = list(
        api.paginate(
            f"/repos/{source_repository}/actions/runs/{identity.id}/artifacts",
            list_key="artifacts",
        )
    )
    artifact_name = f"{PREVIEW_ARTIFACT_PREFIX}{identity.attempt}"
    matches = [artifact for artifact in artifacts if isinstance(artifact, dict) and artifact.get("name") == artifact_name]
    if len(matches) != 1:
        raise PublisherError(f"expected exactly one artifact named {artifact_name}")
    artifact = matches[0]
    if artifact.get("expired") is True:
        raise PublisherError("preview artifact has expired")
    workflow_run = artifact.get("workflow_run")
    if isinstance(workflow_run, dict) and workflow_run.get("id") not in (None, identity.id):
        raise PublisherError("preview artifact belongs to another workflow run")
    artifact_id = _positive_int(artifact.get("id"), "artifact id")
    archive = api.get_bytes(f"/repos/{source_repository}/actions/artifacts/{artifact_id}/zip")
    candidate_root = workspace / f"candidate-{pr.number}-{identity.id}-{identity.attempt}"
    metadata = extract_verified_archive(archive, candidate_root)
    if (
        metadata.pr != pr.number
        or metadata.head != pr.head_sha
        or metadata.merge != pr.merge_sha
        or metadata.run != identity.id
        or metadata.attempt != identity.attempt
    ):
        raise ArchiveError("preview metadata does not match the trusted workflow run")
    site_dir = candidate_root / "site"
    verify_preview_site(site_dir, metadata, root=trusted_root)
    digest = tree_sha256(site_dir)
    return CandidateSite(metadata, identity.run_number, site_dir, digest)


def collect_candidates(
    api: GitHubClient,
    inventory: Sequence[PullRequest],
    workspace: Path,
    *,
    source_repository: str = SOURCE_REPOSITORY,
    trusted_root: Path | None = None,
) -> tuple[dict[int, CandidateSite], dict[int, str]]:
    """Choose only the newest verifiable candidate for each current eligible PR."""
    workflow_id = _expected_workflow_id(api, source_repository)
    runs = _candidate_runs(api, source_repository)
    candidates: dict[int, CandidateSite] = {}
    failures: dict[int, str] = {}
    for pr in inventory:
        associated = [run for run in runs if run.get("display_title") == build_run_title(pr.number)]
        for run in associated:
            try:
                candidate = load_verified_candidate(
                    api,
                    run,
                    pr,
                    workspace,
                    expected_workflow_id=workflow_id,
                    source_repository=source_repository,
                    trusted_root=trusted_root,
                )
            except PublisherError as error:
                failures[pr.number] = str(error)
                print(f"PR #{pr.number} preview run {run.get('id')} rejected: {error}", file=sys.stderr)
                continue
            candidates[pr.number] = candidate
            failures.pop(pr.number, None)
            break
        if pr.number not in candidates and pr.number not in failures:
            failures[pr.number] = "no successful verified preview artifact for the current head"
    return candidates, failures


def parse_manifest(path: str | os.PathLike[str]) -> dict[int, PreviewRecord]:
    manifest_path = Path(path)
    if not manifest_path.exists():
        if manifest_path.parent.exists() and any(manifest_path.parent.iterdir()):
            raise PublisherError("destination site has no preview-snapshot.json")
        return {}
    if manifest_path.is_symlink() or not manifest_path.is_file():
        raise PublisherError("destination preview-snapshot.json is not a regular file")
    try:
        value = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as error:
        raise PublisherError(f"destination preview snapshot is invalid: {error}") from error
    if not isinstance(value, dict) or value.get("schema") != 1 or not isinstance(value.get("previews"), list):
        raise PublisherError("destination preview snapshot has an invalid schema")
    records: dict[int, PreviewRecord] = {}
    for row in value["previews"]:
        record = PreviewRecord.from_value(row)
        if record.pr in records:
            raise PublisherError(f"destination preview snapshot duplicates PR #{record.pr}")
        records[record.pr] = record
    expected = snapshot_digest(records)
    if value.get("snapshot") != expected:
        raise PublisherError("destination preview snapshot digest is incorrect")
    site_root = manifest_path.parent
    for record in records.values():
        preview_path = site_root / PurePosixPath(record.path.rstrip("/"))
        if preview_path.is_symlink() or not preview_path.is_dir():
            raise PublisherError(f"destination preview path is missing: {record.path}")
    return records


def snapshot_digest(records: Mapping[int, PreviewRecord]) -> str:
    rows = [records[number].as_dict() for number in sorted(records)]
    return hashlib.sha256(_canonical_json({"schema": 1, "previews": rows})).hexdigest()


def manifest_value(records: Mapping[int, PreviewRecord]) -> dict[str, Any]:
    return {
        "schema": 1,
        "snapshot": snapshot_digest(records),
        "previews": [records[number].as_dict() for number in sorted(records)],
    }


def candidate_is_newer(candidate: PreviewRecord, previous: PreviewRecord | None) -> bool:
    if previous is None:
        return True
    return candidate.acceptance_key > previous.acceptance_key


def reconcile_snapshot(
    existing: Mapping[int, PreviewRecord],
    inventory: Sequence[PullRequest],
    candidates: Mapping[int, PreviewRecord],
    *,
    inventory_complete: bool = True,
    retire_numbers: Iterable[int] = (),
) -> ReconcileResult:
    """Reconcile a complete eligible inventory without allowing stale candidates to regress it."""
    current = dict(existing)
    if not inventory_complete:
        statuses = {number: "inventory-incomplete" for number in current}
        return ReconcileResult(current, frozenset(), frozenset(), statuses, False)
    by_number: dict[int, PullRequest] = {}
    for pr in inventory:
        if pr.number in by_number:
            raise InventoryError(f"duplicate eligible PR #{pr.number}")
        by_number[pr.number] = pr
    active_numbers = set(by_number)
    retired_numbers = (set(current) - active_numbers) | (set(retire_numbers) - active_numbers)
    for number in retired_numbers:
        current.pop(number, None)
    added_or_updated: set[int] = set()
    statuses: dict[int, str] = {}
    for number, pr in by_number.items():
        previous = existing.get(number)
        candidate = candidates.get(number)
        if candidate is not None:
            if (
                candidate.pr != number
                or candidate.head != pr.head_sha
                or candidate.merge != pr.merge_sha
            ):
                candidate = None
            elif candidate_is_newer(candidate, previous):
                current[number] = candidate
                added_or_updated.add(number)
                statuses[number] = "updated"
                continue
        if previous is not None:
            statuses[number] = "stale" if candidate is not None else "last-good"
        else:
            statuses[number] = "unavailable"
    changed = bool(added_or_updated or (retired_numbers & existing.keys()))
    return ReconcileResult(
        current,
        frozenset(added_or_updated),
        frozenset(retired_numbers),
        statuses,
        changed,
    )


def _run_git(args: Sequence[str], cwd: Path) -> subprocess.CompletedProcess[str]:
    try:
        result = subprocess.run(
            ["git", *args],
            cwd=cwd,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            check=False,
        )
    except OSError as error:
        raise PublisherError(f"git command failed to start: {error}") from error
    if result.returncode != 0:
        detail = (result.stderr or result.stdout).strip().replace("\n", " ")
        raise PublisherError(f"git {' '.join(args[:2])} failed: {detail[:500]}")
    return result


def checked_destination(path: str) -> Path:
    destination = Path(path)
    if not destination.is_absolute() or not (destination / ".git").is_dir():
        raise PublisherError("publisher requires the sibling checkout")
    expected = f"git@github.com:{DESTINATION_REPOSITORY}.git"
    for args in (["remote", "get-url", "origin"], ["remote", "get-url", "--push", "origin"]):
        if _run_git(args, destination).stdout.strip() != expected:
            raise PublisherError("refusing to write anywhere except the sibling preview repository")
    if _run_git(["branch", "--show-current"], destination).stdout.strip() != DESTINATION_BRANCH:
        raise PublisherError("publisher requires the sibling's main branch")
    return destination


def _safe_preview_path(site_root: Path, number: int) -> Path:
    _positive_int(number, "preview PR")
    path = site_root / PREVIEW_PATH_PREFIX / str(number)
    resolved_root = site_root.resolve()
    resolved = path.resolve()
    if resolved_root not in resolved.parents:
        raise PublisherError("preview path escapes site/")
    return path


def apply_snapshot(
    destination: Path,
    existing: Mapping[int, PreviewRecord],
    result: ReconcileResult,
    candidates: Mapping[int, CandidateSite],
) -> None:
    """Apply only site/ changes to a clean destination checkout."""
    site_root = destination / "site"
    if site_root.exists() and (site_root.is_symlink() or not site_root.is_dir()):
        raise PublisherError("destination site/ is not a regular directory")
    site_root.mkdir(parents=True, exist_ok=True)
    for number in result.retired:
        path = _safe_preview_path(site_root, number)
        if path.is_symlink():
            raise PublisherError(f"destination preview path is a symlink: {path}")
        if path.exists():
            shutil.rmtree(path)
    for number in result.added_or_updated:
        candidate = candidates.get(number)
        if candidate is None:
            raise PublisherError(f"missing extracted candidate for PR #{number}")
        source = candidate.site_dir
        target = _safe_preview_path(site_root, number)
        if target.is_symlink():
            raise PublisherError(f"destination preview path is a symlink: {target}")
        if target.exists():
            shutil.rmtree(target)
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copytree(source, target, symlinks=False)
    manifest = site_root / MANIFEST_NAME
    manifest.write_bytes(_canonical_json(manifest_value(result.records)))
    if manifest.is_symlink():
        raise PublisherError("destination manifest became a symlink")


def commit_and_push_snapshot(destination: Path, *, message: str) -> str:
    _run_git(["config", "user.name", "keycraft-preview-publisher[bot]"], destination)
    _run_git(["config", "user.email", "41898282+github-actions[bot]@users.noreply.github.com"], destination)
    _run_git(["add", "--all", "--", "site"], destination)
    staged = _run_git(["diff", "--cached", "--name-only"], destination).stdout.splitlines()
    if any(not name.startswith("site/") for name in staged):
        raise PublisherError("preview publisher attempted to change a non-site destination file")
    if not staged:
        return _run_git(["rev-parse", "HEAD"], destination).stdout.strip()
    _run_git(["commit", "-m", message], destination)
    # No force push: a concurrent destination change makes this run fail safely and be retried.
    _run_git(["push", "origin", f"HEAD:refs/heads/{DESTINATION_BRANCH}"], destination)
    return _run_git(["rev-parse", "HEAD"], destination).stdout.strip()


def _manifest_from_bytes(content: bytes) -> dict[str, Any]:
    try:
        value = json.loads(content.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise PublisherError(f"live preview manifest is invalid: {error}") from error
    if not isinstance(value, dict) or value.get("schema") != 1 or not isinstance(value.get("snapshot"), str):
        raise PublisherError("live preview manifest has an invalid schema")
    return value


def fetch_live_manifest(*, url: str = DESTINATION_PAGES_URL, timeout: float = 15.0) -> dict[str, Any]:
    base = urllib.parse.urlparse(url)
    if base.scheme != "https" or base.netloc != "xaviergmail.github.io":
        raise PublisherError("live preview URL is outside the approved Pages host")
    target = urllib.parse.urljoin(url.rstrip("/") + "/", MANIFEST_NAME)
    request = urllib.request.Request(target, headers={"Accept": "application/json", "User-Agent": "keycraft-preview-publisher"})
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            final = urllib.parse.urlparse(response.geturl())
            if final.scheme != "https" or final.netloc != base.netloc:
                raise PublisherError("live preview manifest redirected outside the approved host")
            return _manifest_from_bytes(response.read())
    except urllib.error.HTTPError as error:
        raise PublisherError(f"live preview manifest returned HTTP {error.code}") from error
    except urllib.error.URLError as error:
        raise PublisherError(f"live preview manifest request failed: {error.reason}") from error


def fetch_live_preview_stamp(number: int, record: Mapping[str, Any], *, timeout: float = 15.0) -> bool:
    head = record.get("head")
    merge = record.get("merge")
    if not isinstance(head, str) or not SHA_RE.fullmatch(head) or not isinstance(merge, str) or not SHA_RE.fullmatch(merge):
        return False
    target = urllib.parse.urljoin(DESTINATION_PAGES_URL, f"pr/{number}/")
    request = urllib.request.Request(target, headers={"Accept": "text/html", "User-Agent": "keycraft-preview-publisher"})
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            final = urllib.parse.urlparse(response.geturl())
            if final.scheme != "https" or final.netloc != "xaviergmail.github.io":
                return False
            content = response.read(4 * 1024 * 1024 + 1)
    except (urllib.error.HTTPError, urllib.error.URLError):
        return False
    if len(content) > 4 * 1024 * 1024:
        return False
    html = content.decode("utf-8", "replace")
    expected = f"{number} {head} {merge}"
    for tag in re.findall(r"<meta\b[^>]*>", html, re.IGNORECASE):
        name = re.search(r"""name\s*=\s*["']keycraft-preview["']""", tag, re.IGNORECASE)
        value = re.search(r"""content\s*=\s*["']([^"']+)["']""", tag, re.IGNORECASE)
        if name and value and value.group(1) == expected:
            return True
    return False

def _destination_runs(api: GitHubClient, commit: str) -> list[dict[str, Any]]:
    rows = api.get_json(
        f"/repos/{DESTINATION_REPOSITORY}/actions/workflows/pages.yml/runs",
        params={"branch": DESTINATION_BRANCH, "head_sha": commit, "per_page": 100},
    )
    if not isinstance(rows, dict) or not isinstance(rows.get("workflow_runs"), list):
        raise PublisherError("destination workflow API returned no run list")
    return [row for row in rows["workflow_runs"] if isinstance(row, dict) and row.get("head_sha") == commit]


def _successful_deployment(api: GitHubClient, commit: str) -> bool:
    response = api.get_json(
        f"/repos/{DESTINATION_REPOSITORY}/deployments",
        params={"sha": commit, "environment": "github-pages", "per_page": 100},
    )
    if not isinstance(response, list):
        raise PublisherError("destination deployments API returned no list")
    for deployment in response:
        if not isinstance(deployment, dict) or deployment.get("sha") != commit:
            continue
        deployment_id = deployment.get("id")
        if not isinstance(deployment_id, int):
            continue
        statuses = api.get_json(f"/repos/{DESTINATION_REPOSITORY}/deployments/{deployment_id}/statuses")
        if not isinstance(statuses, list):
            continue
        for status in statuses:
            if isinstance(status, dict) and status.get("state") == "success":
                environment_url = status.get("environment_url") or deployment.get("environment_url")
                if environment_url and urllib.parse.urlparse(environment_url).netloc == "xaviergmail.github.io":
                    return True
    return False


def wait_for_destination_deployment(
    api: GitHubClient,
    commit: str,
    expected_snapshot: str,
    *,
    timeout_seconds: int = 300,
    poll_seconds: float = 10.0,
) -> DeploymentResult:
    deadline = time.monotonic() + timeout_seconds
    while time.monotonic() < deadline:
        runs = _destination_runs(api, commit)
        matching = [run for run in runs if run.get("name") == DESTINATION_WORKFLOW]
        if matching:
            run = sorted(matching, key=lambda row: row.get("run_number", 0), reverse=True)[0]
            status = run.get("status")
            if status == "completed":
                if run.get("conclusion") != "success":
                    try:
                        live = fetch_live_manifest()
                    except PublisherError:
                        live = None
                    return DeploymentResult(False, live, "destination Pages workflow failed")
                if _successful_deployment(api, commit):
                    try:
                        live = fetch_live_manifest()
                    except PublisherError:
                        live = None
                    if live is not None and live.get("snapshot") == expected_snapshot:
                        return DeploymentResult(True, live, "destination Pages deployment is live")
                else:
                    try:
                        live = fetch_live_manifest()
                    except PublisherError:
                        live = None
                    return DeploymentResult(False, live, "destination workflow completed without a successful deployment")
        time.sleep(poll_seconds)
    try:
        live = fetch_live_manifest()
    except PublisherError:
        live = None
    return DeploymentResult(False, live, "timed out waiting for destination Pages deployment")


def build_comment(
    number: int,
    *,
    record: PreviewRecord | None,
    live_record: Mapping[str, Any] | None,
    live_snapshot: str | None,
    expected_snapshot: str,
    open_pr: bool,
    current_head: str | None = None,
    current_merge: str | None = None,
    reason: str | None = None,
) -> str:
    """Render one bot-owned status comment using only a verified served revision."""
    marker = "<!-- keycraft-preview-status -->"
    url = f"{DESTINATION_PAGES_URL}pr/{number}/"
    lines = [marker, f"### KeyCraft preview — PR #{number}"]
    if not open_pr and live_record is None and live_snapshot == expected_snapshot:
        lines.append("**Retired.** The preview path was removed from the verified live snapshot.")
        return "\n".join(lines)
    live = (
        open_pr
        and record is not None
        and live_snapshot == expected_snapshot
        and live_record == record.as_dict()
        and current_head == record.head
        and current_merge == record.merge
    )
    if live:
        lines.append("**Live.**")
    elif not open_pr:
        lines.append("**Stale.** Retirement is pending a successful destination Pages deployment.")
    elif live_record is not None:
        lines.append("**Stale.** This is the last good preview; a newer candidate is not live.")
    else:
        lines.append("**Stale.** No verified preview is available for the current revision.")
    if live_record is not None:
        lines.append(f"[Open preview]({url})")
        served = PreviewRecord.from_value(live_record)
        lines.append(
            f"Served head `{served.head}`; merge `{served.merge}`; run `{served.run}` attempt `{served.attempt}`."
        )
    if reason and not live:
        lines.append("The current candidate was rejected or is waiting for deployment.")
    return "\n".join(lines)


def update_pr_comment(api: GitHubClient, number: int, body: str, *, source_repository: str = SOURCE_REPOSITORY) -> None:
    comments = list(api.paginate(f"/repos/{source_repository}/issues/{number}/comments"))
    existing = None
    for comment in comments:
        if not isinstance(comment, dict) or "<!-- keycraft-preview-status -->" not in str(comment.get("body", "")):
            continue
        user = comment.get("user")
        if isinstance(user, dict) and user.get("login") == "github-actions[bot]":
            existing = comment
            break
    if existing is not None:
        if existing.get("body") == body:
            return
        comment_id = _positive_int(existing.get("id"), "preview comment id")
        api.write_json("PATCH", f"/repos/{source_repository}/issues/comments/{comment_id}", {"body": body})
    else:
        api.write_json("POST", f"/repos/{source_repository}/issues/{number}/comments", {"body": body})


def _read_event(path: str | os.PathLike[str] | None) -> dict[str, Any]:
    if not path:
        return {}
    try:
        value = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as error:
        raise PublisherError(f"cannot read GitHub event payload: {error}") from error
    if not isinstance(value, dict):
        raise PublisherError("GitHub event payload is not an object")
    return value


def main_source_client() -> GitHubClient:
    if os.environ.get("GITHUB_REPOSITORY") != SOURCE_REPOSITORY or os.environ.get("GITHUB_REF") != "refs/heads/main":
        raise PublisherError("this operation requires the source repository's main workflow")
    token = os.environ.pop("GITHUB_TOKEN", None)
    if not token:
        raise PublisherError("source GITHUB_TOKEN is required")
    return GitHubClient(token)


def authorize() -> int:
    api = main_source_client()
    actor = os.environ.get("GITHUB_ACTOR", "")
    pr = authorize_preview(
        api, os.environ.get("GITHUB_EVENT_NAME", ""), _read_event(os.environ.get("GITHUB_EVENT_PATH")),
        actor, os.environ.get("GITHUB_TRIGGERING_ACTOR") or actor,
    )
    if pr is None or pr.merge_sha is None:
        print("No eligible checked contributor PR with a current merge ref.")
        return 0
    print(f"Authorized PR #{pr.number}: head {pr.head_sha}, merge {pr.merge_sha}.")
    with Path(os.environ["GITHUB_OUTPUT"]).open("a", encoding="utf-8") as output:
        output.write(f"pr={pr.number}\nhead={pr.head_sha}\nmerge={pr.merge_sha}\n")
    return 0


def reconcile() -> int:
    source_api = main_source_client()
    destination_api = GitHubClient(None)
    event = _read_event(os.environ.get("GITHUB_EVENT_PATH"))
    destination = checked_destination(os.environ.get("KEYCRAFT_PREVIEW_DESTINATION", ""))
    inventory = fetch_open_inventory(source_api)
    closed_number = parse_closed_pr_number(source_api, event)
    with tempfile.TemporaryDirectory(prefix="keycraft-preview-publisher-") as temporary:
        workspace = Path(temporary)
        candidates, failures = collect_candidates(source_api, inventory, workspace / "candidates", trusted_root=Path(__file__).resolve().parents[1])
        candidate_records = {
            number: PreviewRecord.from_candidate(candidate.metadata, candidate.site_sha256, candidate.run_number)
            for number, candidate in candidates.items()
        }
        latest_inventory = fetch_open_inventory(source_api)
        initial_identity = {(pr.number, pr.head_sha) for pr in inventory}
        latest_identity = {(pr.number, pr.head_sha) for pr in latest_inventory}
        if latest_identity != initial_identity:
            raise InventoryError("eligible PR inventory changed during candidate validation")
        inventory = latest_inventory
        final_inventory = [fetch_current_pr(source_api, pr) for pr in fetch_open_inventory(source_api)]
        if {(pr.number, pr.head_sha) for pr in final_inventory} != {(pr.number, pr.head_sha) for pr in inventory}:
            raise InventoryError("eligible PR inventory changed before replacement")
        inventory = final_inventory
        site_root = destination / "site"
        existing = parse_manifest(site_root / MANIFEST_NAME)
        result = reconcile_snapshot(
            existing,
            inventory,
            candidate_records,
            inventory_complete=True,
            retire_numbers=[closed_number] if closed_number is not None else (),
        )
        manifest_path = site_root / MANIFEST_NAME
        snapshot_changed = result.changed
        if not snapshot_changed and not manifest_path.is_file():
            print("No eligible verified preview to publish.")
            return 0
        if snapshot_changed:
            apply_snapshot(destination, existing, result, candidates)
        enforce_snapshot_budget(site_root)
        expected_snapshot = snapshot_digest(result.records)
        current_commit = commit_and_push_snapshot(
            destination,
            message=f"Reconcile KeyCraft PR previews ({expected_snapshot[:12]})",
        )
        if snapshot_changed:
            deployment = wait_for_destination_deployment(destination_api, current_commit, expected_snapshot)
        else:
            try:
                live_manifest = fetch_live_manifest()
                deployment = DeploymentResult(
                    live_manifest.get("snapshot") == expected_snapshot,
                    live_manifest,
                    "destination was unchanged" if live_manifest.get("snapshot") == expected_snapshot else "destination serves another snapshot",
                )
            except PublisherError as error:
                deployment = DeploymentResult(False, None, str(error))
        live_manifest = deployment.live_manifest
        live_snapshot = live_manifest.get("snapshot") if isinstance(live_manifest, dict) else None
        live_rows = live_manifest.get("previews", []) if isinstance(live_manifest, dict) else []
        live_by_number = {
            row.get("pr"): row for row in live_rows if isinstance(row, dict) and isinstance(row.get("pr"), int)
        }
        served_by_number = {
            number: row
            for number, row in live_by_number.items()
            if fetch_live_preview_stamp(number, row)
        }
        open_heads = {pr.number: pr.head_sha for pr in inventory}
        open_merges = {pr.number: pr.merge_sha for pr in inventory}
        comment_numbers = set(result.records) | result.retired | served_by_number.keys()
        for number in sorted(comment_numbers):
            record = result.records.get(number)
            body = build_comment(
                number,
                record=record,
                live_record=served_by_number.get(number),
                live_snapshot=live_snapshot,
                expected_snapshot=expected_snapshot,
                open_pr=number in open_heads,
                current_head=open_heads.get(number),
                current_merge=open_merges.get(number),
                reason=failures.get(number) or (None if deployment.deployed else deployment.reason),
            )
            try:
                update_pr_comment(source_api, number, body)
            except PublisherError as error:
                # A comment cannot make a verified deployment unsafe.  Surface the failure
                # while retaining the Pages result and allowing a later reconciliation retry.
                print(f"warning: could not update PR #{number} preview comment: {error}", file=sys.stderr)
        if not deployment.deployed:
            raise PublisherError(f"preview snapshot {current_commit} is not live: {deployment.reason}")
        print(f"Preview snapshot {expected_snapshot} is live ({len(result.records)} paths); destination commit {current_commit}.")
    return 0




if __name__ == "__main__":
    try:
        if sys.argv[1:] == ["authorize"]:
            raise SystemExit(authorize())
        if sys.argv[1:]:
            raise PublisherError("usage: publish-previews.py [authorize]")
        raise SystemExit(reconcile())
    except PublisherError as error:
        print(f"preview publisher failed: {error}", file=sys.stderr)
        raise SystemExit(1)
