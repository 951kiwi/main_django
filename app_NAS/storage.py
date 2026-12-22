"""Files live as ordinary files under FILEUPLOADER_ROOT/<username>/.

The folder on disk is the only source of truth, so the same tree can also be
shared over Samba without any synchronisation.
"""
import os
import re
import secrets
import shutil
import time
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath

from django.conf import settings

TEMP_PREFIX = ".upload-"
# 一覧に出さないもの（保存途中のファイルと、OSが自動で作るファイル）
HIDDEN_NAME = re.compile(r"^(\.upload-.*|thumbs\.db|desktop\.ini|\.ds_store|\._.*|~\$.*)$", re.IGNORECASE)
# Windows から開けない名前
WINDOWS_FORBIDDEN = re.compile(r'[<>:"|?*\\/\x00-\x1f]')
WINDOWS_RESERVED = re.compile(r"^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$", re.IGNORECASE)


@dataclass(frozen=True)
class StoredFile:
    relative_path: str
    path: Path
    size: int
    updated_at: datetime

    @property
    def version(self):
        """Changes whenever the file is saved, by the browser or over Samba."""
        stat = self.path.stat()
        return f"{stat.st_mtime_ns}-{stat.st_size}"

    @property
    def open_in_excel(self):
        """Excel keeps a ~$name file next to a workbook while it is open."""
        return self.path.with_name(f"~${self.name}").exists()

    @property
    def name(self):
        return self.relative_path.rpartition("/")[2]

    @property
    def folder(self):
        return self.relative_path.rpartition("/")[0]

    @property
    def extension(self):
        return PurePosixPath(self.name).suffix.lower()

    @property
    def is_image(self):
        return self.extension in {".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp"}

    @property
    def is_pdf(self):
        return self.extension == ".pdf"

    @property
    def is_office_document(self):
        return self.extension in {".docx", ".xlsx", ".pptx"}


@dataclass(frozen=True)
class StoredFolder:
    name: str
    path: str
    count: int
    updated_at: datetime


def _check_new_name(name):
    if name in (".", "..") or WINDOWS_FORBIDDEN.search(name) or WINDOWS_RESERVED.match(name) or name != name.rstrip(" ."):
        raise ValueError("使用できない文字や名前が含まれています。")
    if len(name.encode("utf-8")) > 255:
        raise ValueError("ファイル名が長すぎます。")


def clean_upload_path(raw_path):
    """Normalise a browser-provided path and make sure Windows can open it too."""
    parts = [part for part in raw_path.replace("\\", "/").split("/") if part not in ("", ".")]
    if not parts:
        raise ValueError("不正なファイルパスです。")
    for part in parts:
        _check_new_name(part)
    relative_path = "/".join(parts)
    if len(relative_path) > 1024:
        raise ValueError("ファイルパスが長すぎます。")
    return relative_path


def user_root(user):
    name = user.get_username()
    try:
        _check_new_name(name)
    except ValueError:
        name = f"user-{user.pk}"
    return Path(settings.FILEUPLOADER_ROOT) / name


def resolve(user, relative_path):
    """Return the real path, refusing anything outside the user's own folder."""
    root = user_root(user).resolve()
    target = (root / relative_path).resolve()  # ValueError: NUL 文字など
    if not target.is_relative_to(root):
        raise ValueError("不正なファイルパスです。")
    return target


def _modified(stat):
    return datetime.fromtimestamp(stat.st_mtime, tz=timezone.utc)


def _visible_entries(path):
    entries = []
    with os.scandir(path) as scan:
        for entry in scan:
            if HIDDEN_NAME.match(entry.name) or entry.is_symlink():
                continue
            try:
                entry.name.encode("utf-8")
            except UnicodeEncodeError:
                continue
            entries.append(entry)
    return sorted(entries, key=lambda entry: entry.name.lower())


def list_folder(user, folder):
    """Return (folders, files) directly inside ``folder``."""
    path = resolve(user, folder)
    if not folder and not path.exists():
        return [], []  # まだ何も保存していないユーザー
    prefix = f"{folder}/" if folder else ""
    folders, files = [], []
    for entry in _visible_entries(path):
        # エクスプローラー側で同時に消されたり、読めなかったりするものは飛ばす
        try:
            stat = entry.stat()
            if entry.is_dir():
                folders.append(StoredFolder(entry.name, prefix + entry.name, len(_visible_entries(entry.path)), _modified(stat)))
            elif entry.is_file():
                files.append(StoredFile(prefix + entry.name, Path(entry.path), stat.st_size, _modified(stat)))
        except OSError:
            continue
    return folders, files


def get_file(user, relative_path):
    path = resolve(user, relative_path)
    if not path.is_file():
        raise FileNotFoundError(relative_path)
    stat = path.stat()
    return StoredFile(relative_path, path, stat.st_size, _modified(stat))


def save_file(user, relative_path, chunks):
    """Write to a temporary file first, so a failed upload never damages an existing file."""
    target = resolve(user, relative_path)
    target.parent.mkdir(parents=True, exist_ok=True)
    temporary = target.with_name(f"{TEMP_PREFIX}{secrets.token_hex(8)}")
    try:
        with open(temporary, "xb") as handle:
            for chunk in chunks:
                handle.write(chunk)
        os.replace(temporary, target)
    finally:
        temporary.unlink(missing_ok=True)


# 分けて送られてくる大きなファイルを、つなぎ終わるまで置く場所。
# ユーザー名に使えない「~」で始め、どのユーザーのフォルダーとも重ならないようにする
UPLOADS_FOLDER = "~uploads"
UPLOAD_ID = re.compile(r"[0-9a-f]{32}")
STALE_UPLOAD_SECONDS = 2 * 24 * 3600


def _part(user, upload_id):
    if not isinstance(upload_id, str) or not UPLOAD_ID.fullmatch(upload_id):
        raise ValueError("アップロードの番号が正しくありません。")
    folder = Path(settings.FILEUPLOADER_ROOT) / UPLOADS_FOLDER / user_root(user).name
    return folder / f"{upload_id}.part"


def free_space():
    root = Path(settings.FILEUPLOADER_ROOT)
    root.mkdir(parents=True, exist_ok=True)
    return shutil.disk_usage(root).free


def append_part(user, upload_id, relative_path, offset, total, chunks):
    """
    Add one piece of a large upload. Returns the bytes received so far.
    When the last piece arrives, the file is moved to relative_path.
    """
    part = _part(user, upload_id)
    target = resolve(user, relative_path)
    if offset == 0:
        part.parent.mkdir(parents=True, exist_ok=True)
        now = time.time()
        for old in part.parent.glob("*.part"):  # 途中でやめたアップロードの片付け
            try:
                if now - old.stat().st_mtime > STALE_UPLOAD_SECONDS:
                    old.unlink()
            except OSError:
                pass
        # 送る途中で書き込みに失敗しないよう、少し余裕を見て空きを確かめる
        if total + 64 * 1024 * 1024 > free_space():
            raise ValueError(f"NASの空き容量が足りません（空き {free_space() / 1024 ** 3:.1f} GB）。")
        mode = "wb"
    else:
        size = part.stat().st_size if part.exists() else 0
        if size != offset:
            raise OffsetError(size)
        mode = "ab"
    with open(part, mode) as handle:
        for chunk in chunks:
            handle.write(chunk)
        size = handle.tell()
    if size > total:
        part.unlink(missing_ok=True)
        raise ValueError("送られたデータが、ファイルの大きさと合いません。")
    if size == total:
        target.parent.mkdir(parents=True, exist_ok=True)
        os.replace(part, target)
    return size


class OffsetError(Exception):
    """The upload has to continue from another position (after a lost connection)."""

    def __init__(self, received):
        super().__init__(received)
        self.received = received


def _check_visible_name(name):
    name = name.strip()
    if not name:
        raise ValueError("名前を入力してください。")
    _check_new_name(name)
    if HIDDEN_NAME.match(name):
        raise ValueError("この名前は使用できません。")
    return name


def create_folder(user, folder, name):
    target = resolve(user, folder) / _check_visible_name(name)
    if not folder:
        target.parent.mkdir(parents=True, exist_ok=True)
    target.mkdir()


def rename(user, relative_path, new_name):
    """Rename a file or folder in place, never replacing an existing one."""
    source = resolve(user, relative_path)
    if source == user_root(user).resolve():
        raise ValueError("このフォルダーの名前は変更できません。")
    if not source.exists():
        raise FileNotFoundError(relative_path)
    target = source.with_name(_check_visible_name(new_name))
    # 大文字小文字だけの変更は、Windows では同じファイルに見える
    if target.exists() and not target.samefile(source):
        raise FileExistsError(new_name)
    source.rename(target)


def list_subfolders(user, folder):
    """Sub-folders for the tree, with whether each one can be expanded."""
    path = resolve(user, folder)
    if not folder and not path.exists():
        return []
    prefix = f"{folder}/" if folder else ""
    result = []
    for entry in _visible_entries(path):
        try:
            if entry.is_dir():
                expandable = any(child.is_dir() for child in _visible_entries(entry.path))
                result.append({"name": entry.name, "path": prefix + entry.name, "expandable": expandable})
        except OSError:
            continue
    return result


def delete(user, relative_path):
    """Delete a file, or a folder that is already empty."""
    path = resolve(user, relative_path)
    if path == user_root(user).resolve():
        raise ValueError("このフォルダーは削除できません。")
    if path.is_dir():
        path.rmdir()
    else:
        path.unlink()
