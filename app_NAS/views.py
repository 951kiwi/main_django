import hashlib
import json
import secrets
import re
from pathlib import Path
from urllib.parse import quote, urlencode

from django.conf import settings
from django.contrib.auth.decorators import login_required
from django.http import FileResponse, Http404, HttpResponse, HttpResponseBadRequest, JsonResponse
from django.shortcuts import render
from django.urls import reverse
from django.views.decorators.http import require_GET, require_POST
from django.views.decorators.csrf import csrf_exempt
from django.middleware.csrf import get_token
from . import storage, xlsx

MAX_UPLOAD_BYTES = int(getattr(settings, "FILEUPLOADER_MAX_UPLOAD_BYTES", 100 * 1024 * 1024))
# 分けて送る場合の 1 ファイルの上限。実際には NAS の空き容量までになる
MAX_FILE_BYTES = int(getattr(settings, "FILEUPLOADER_MAX_FILE_BYTES", 200 * 1024 ** 3))
# 分けて送るときの 1 回分。nginx の client_max_body_size より十分小さくする
CHUNK_BYTES = 16 * 1024 * 1024

def _stored_file(request):
    try:
        return storage.get_file(request.user, request.GET.get("path", ""))
    except (ValueError, OSError):
        raise Http404("ファイルが見つかりません。")

def _file_url(name, item):
    return f"{reverse(name)}?{urlencode({'path': item.relative_path})}"

def _breadcrumbs(folder):
    parts = folder.split("/") if folder else []
    return [{"name": part, "path": "/".join(parts[:index + 1])} for index, part in enumerate(parts)]

@login_required
def file_manager(request):
    folder = request.GET.get("folder", "").strip("/")
    try:
        folders, files = storage.list_folder(request.user, folder)
    except (ValueError, OSError):
        raise Http404("フォルダーが見つかりません。")
    return render(request, "nas/manager.html", {
        "folders": folders, "files": files, "current_folder": folder,
        "breadcrumbs": _breadcrumbs(folder),
        "free_gb": f"{storage.free_space() / 1024 ** 3:.1f}",
        "upload_config": {"folder": folder, "maxBytes": MAX_FILE_BYTES, "chunkBytes": CHUNK_BYTES, "chunkUrl": reverse("nas:upload_chunk")},
    })

@login_required
@require_POST
def upload_files(request):
    uploads = request.FILES.getlist("files")
    paths = request.POST.getlist("relative_paths")
    if not uploads:
        return JsonResponse({"ok": False, "error": "アップロードするファイルを選択してください。"}, status=400)
    if len(uploads) != len(paths):
        return JsonResponse({"ok": False, "error": "ファイル情報が一致しません。"}, status=400)
    created, failed = [], []
    for uploaded, raw_path in zip(uploads, paths):
        try:
            if uploaded.size > MAX_UPLOAD_BYTES:
                raise ValueError(f"1ファイルの上限は{MAX_UPLOAD_BYTES // (1024 * 1024)}MBです。")
            relative_path = storage.clean_upload_path(raw_path or uploaded.name)
            storage.save_file(request.user, relative_path, uploaded.chunks())
            created.append(relative_path)
        except ValueError as exc:
            failed.append({"path": raw_path, "error": str(exc)})
        except OSError:
            failed.append({"path": raw_path, "error": "サーバーに保存できませんでした。"})
    return JsonResponse({"ok": not failed, "uploaded": created, "failed": failed})

def _integer(value):
    if not isinstance(value, str) or not re.fullmatch(r"\d{1,15}", value):
        raise ValueError("アップロードの情報が正しくありません。")
    return int(value)

@login_required
@require_POST
def upload_chunk(request):
    """Receive one piece of a large file. The pieces arrive in order, one at a time."""
    piece = request.FILES.get("chunk")
    try:
        offset, total = _integer(request.POST.get("offset")), _integer(request.POST.get("total"))
        if piece is None or piece.size > CHUNK_BYTES * 2 or not 0 < total <= MAX_FILE_BYTES:
            raise ValueError(f"1ファイルの上限は{MAX_FILE_BYTES // 1024 ** 3}GBです。" if total > MAX_FILE_BYTES else "アップロードの情報が正しくありません。")
        relative_path = storage.clean_upload_path(request.POST.get("path", ""))
        received = storage.append_part(request.user, request.POST.get("id"), relative_path, offset, total, piece.chunks())
    except storage.OffsetError as exc:
        return JsonResponse({"ok": False, "received": exc.received}, status=409)
    except ValueError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=400)
    except OSError:
        return JsonResponse({"ok": False, "error": "サーバーに保存できませんでした。"}, status=500)
    return JsonResponse({"ok": True, "received": received, "done": received == total})

@login_required
@require_GET
def subfolders(request):
    try:
        return JsonResponse({"folders": storage.list_subfolders(request.user, request.GET.get("path", ""))})
    except (ValueError, OSError):
        raise Http404("フォルダーが見つかりません。")

def _change(action):
    """Run a folder operation and turn its errors into messages for the dialog."""
    try:
        action()
    except ValueError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=400)
    except FileExistsError:
        return JsonResponse({"ok": False, "error": "同じ名前のファイルまたはフォルダーがすでにあります。"}, status=409)
    except FileNotFoundError:
        return JsonResponse({"ok": False, "error": "見つかりませんでした。一覧を更新してください。"}, status=404)
    except OSError:
        return JsonResponse({"ok": False, "error": "変更できませんでした。ほかのアプリで開いている場合は閉じてください。"}, status=400)
    return JsonResponse({"ok": True})

@login_required
@require_POST
def create_folder(request):
    return _change(lambda: storage.create_folder(request.user, request.POST.get("folder", ""), request.POST.get("name", "")))

@login_required
@require_POST
def rename(request):
    return _change(lambda: storage.rename(request.user, request.POST.get("path", ""), request.POST.get("name", "")))

def _send(item, content_type, disposition):
    """
    Send a stored file. In production nginx sends it (X-Accel-Redirect), so large files
    are not cut off by gunicorn's time limit and can be resumed or seeked.
    """
    prefix = getattr(settings, "FILEUPLOADER_ACCEL_PREFIX", "")
    if prefix:
        response = HttpResponse(content_type=content_type)
        location = item.path.resolve().relative_to(Path(settings.FILEUPLOADER_ROOT).resolve()).as_posix()
        response["X-Accel-Redirect"] = prefix.rstrip("/") + "/" + quote(location)
    else:
        try:
            response = FileResponse(item.path.open("rb"), content_type=content_type)
        except OSError:
            raise Http404("ファイルが見つかりません。")
    response["Content-Disposition"] = disposition
    response["X-Content-Type-Options"] = "nosniff"
    response["Cache-Control"] = "private, no-store"
    return response

@login_required
@require_GET
def file_content(request):
    item = _stored_file(request)
    ext = item.extension
    content_type = {".pdf": "application/pdf", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".bmp": "image/bmp", ".txt": "text/plain; charset=utf-8", ".csv": "text/csv; charset=utf-8"}.get(ext, "application/octet-stream")
    return _send(item, content_type, f'inline; filename="{secrets.token_hex(4)}{ext}"')

@login_required
@require_GET
def download_file(request):
    item = _stored_file(request)
    ascii_name = re.sub(r"[^A-Za-z0-9._-]", "_", item.name) or "download"
    return _send(item, "application/octet-stream", f"attachment; filename=\"{ascii_name}\"; filename*=UTF-8''{quote(item.name)}")

@login_required
@require_POST
def delete_file(request):
    try:
        storage.delete(request.user, request.POST.get("path", ""))
    except FileNotFoundError:
        raise Http404("ファイルが見つかりません。")
    except (ValueError, OSError):
        return JsonResponse({"ok": False, "error": "削除できませんでした。"}, status=400)
    return JsonResponse({"ok": True})

@login_required
@require_GET
def excel_editor(request):
    item = _stored_file(request)
    if item.extension != ".xlsx":
        raise Http404("この編集画面は .xlsx ファイル専用です。")
    return render(request, "nas/excel_editor.html", {
        "item": item,
        "font_sizes": (8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 36, 48, 72),
        "editor_config": {
            "contentUrl": _file_url("nas:file_content", item),
            "lookUrl": _file_url("nas:excel_look", item),
            "saveUrl": _file_url("nas:excel_save", item),
            "version": item.version,
            "csrf": get_token(request),
        },
    })

@login_required
@require_GET
def excel_look(request):
    """Colours, borders and column widths, which SheetJS does not read."""
    item = _stored_file(request)
    if item.extension != ".xlsx":
        raise Http404("この編集画面は .xlsx ファイル専用です。")
    try:
        response = JsonResponse({"ok": True, **xlsx.read_look(item.path)})
    except xlsx.XlsxError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=400)
    except OSError:
        raise Http404("ファイルが見つかりません。")
    response["Cache-Control"] = "private, no-store"
    return response

@login_required
@require_POST
def excel_save(request):
    """Write the changed cells into the stored file. Everything else in it stays as it is."""
    item = _stored_file(request)
    if item.extension != ".xlsx":
        raise Http404("この編集画面は .xlsx ファイル専用です。")
    uploaded = request.FILES.get("changes")
    if not uploaded:
        return JsonResponse({"ok": False, "error": "画面が古いため保存できません。Ctrl + F5 で読み込み直してください。"}, status=400)
    if uploaded.size > MAX_UPLOAD_BYTES:
        return JsonResponse({"ok": False, "error": "変更が多すぎるため、一度に保存できません。"}, status=400)
    # 開いた後にほかの画面やExcelで保存されていたら、確認なしに書き込まない
    conflict = JsonResponse({"ok": False, "conflict": True, "error": "開いている間に、別の場所でこのファイルが保存されました。"}, status=409)
    version = item.version
    if request.POST.get("version") != version and request.POST.get("merge") != "1":
        return conflict
    try:
        with xlsx.apply_edits(item.path, json.loads(uploaded.read().decode("utf-8"))) as edited:
            if item.version != version:
                return conflict
            storage.save_file(request.user, item.relative_path, iter(lambda: edited.read(1024 * 1024), b""))
    except xlsx.XlsxError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=400)
    except (ValueError, KeyError, TypeError, AttributeError, IndexError):
        return JsonResponse({"ok": False, "error": "保存する内容を読み取れませんでした。"}, status=400)
    except OSError:
        return JsonResponse({"ok": False, "error": "サーバーに保存できませんでした。"}, status=500)
    return JsonResponse({"ok": True, "version": item.version})

@login_required
@require_GET
def office_editor(request):
    item = _stored_file(request)
    if not item.is_office_document:
        raise Http404("このファイル形式はオンライン編集に対応していません。")
    server_url = getattr(settings, "ONLYOFFICE_DOCUMENT_SERVER_URL", "")
    public_base = getattr(settings, "ONLYOFFICE_PUBLIC_BASE_URL", "").rstrip("/")
    if not server_url or not public_base:
        return render(request, "nas/office_unconfigured.html", {"item": item})
    # ファイルと更新日時ごとに一意で、ONLYOFFICE が受け付ける文字だけのキー
    document_key = hashlib.sha256(f"{item.path}|{item.updated_at.timestamp()}".encode()).hexdigest()[:40]
    config = {
        "document": {"fileType": item.extension.lstrip("."), "key": document_key, "title": item.name,
            "url": f"{public_base}{_file_url('nas:file_content', item)}", "permissions": {"edit": True, "download": True}},
        "documentType": "word" if item.extension == ".docx" else ("cell" if item.extension == ".xlsx" else "slide"),
        "editorConfig": {"mode": "edit", "callbackUrl": f"{public_base}{_file_url('nas:onlyoffice_callback', item)}", "user": {"id": str(request.user.pk), "name": request.user.get_username()}},
    }
    return render(request, "nas/office_editor.html", {"item": item, "server_url": server_url, "config_json": json.dumps(config).replace("<", "\\u003c")})

@login_required
@csrf_exempt
@require_POST
def onlyoffice_callback(request):
    # WARNING: add ONLYOFFICE JWT verification before exposing this endpoint publicly.
    item = _stored_file(request)
    try:
        payload = json.loads(request.body.decode("utf-8"))
    except (json.JSONDecodeError, UnicodeDecodeError):
        return HttpResponseBadRequest("Invalid JSON")
    if payload.get("status") in (2, 6):
        download_url = payload.get("url")
        if not download_url:
            return JsonResponse({"error": 1})
        import requests
        try:
            result = requests.get(download_url, timeout=60)
            result.raise_for_status()
        except requests.RequestException:
            return JsonResponse({"error": 1})
        try:
            storage.save_file(request.user, item.relative_path, [result.content])
        except OSError:
            return JsonResponse({"error": 1})
    return JsonResponse({"error": 0})
