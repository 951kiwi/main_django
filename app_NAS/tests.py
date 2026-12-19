import os
import tempfile
from io import StringIO
from pathlib import Path
from unittest.mock import patch

from django.conf import settings
from django.contrib.auth import get_user_model
from django.core.files.base import ContentFile
from django.core.files.storage import FileSystemStorage
from django.core.files.uploadedfile import SimpleUploadedFile
from django.core.management import call_command
from django.test import TestCase
from django.urls import reverse

from .models import DocumentFile


class FileManagerTests(TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.base = Path(directory.name)
        override = self.settings(FILEUPLOADER_ROOT=self.base / "nas")
        override.enable()
        self.addCleanup(override.disable)
        self.root = self.base / "nas" / "owner"
        self.user = get_user_model().objects.create_user(username="owner")
        self.client.force_login(self.user)

    def put(self, relative_path, content=b"data"):
        """Create a file directly on disk, the way Explorer would over Samba."""
        path = self.root / relative_path
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content)

    def upload(self, *paths, content=b"data"):
        return self.client.post(reverse("nas:upload"), {
            "files": [SimpleUploadedFile(path.rsplit("/", 1)[-1], content) for path in paths],
            "relative_paths": list(paths),
        }).json()

    def browse(self, folder=""):
        response = self.client.get(reverse("nas:manager"), {"folder": folder})
        self.assertEqual(response.status_code, 200)
        return (
            [(entry.path, entry.count) for entry in response.context["folders"]],
            [item.relative_path for item in response.context["files"]],
        )

    def get(self, name, path):
        return self.client.get(reverse(f"nas:{name}"), {"path": path})

    def delete(self, path):
        return self.client.post(reverse("nas:delete"), {"path": path})

    def test_upload_keeps_the_folder_structure_on_disk(self):
        self.assertTrue(self.upload("旅行/a.txt", "旅行/1日目/b.txt", "top.txt")["ok"])
        self.assertEqual((self.root / "旅行" / "1日目" / "b.txt").read_bytes(), b"data")
        self.assertEqual(self.browse(), ([("旅行", 2)], ["top.txt"]))
        self.assertEqual(self.browse("旅行"), ([("旅行/1日目", 1)], ["旅行/a.txt"]))

    def test_files_added_outside_the_app_are_listed(self):
        self.put("共有/memo.txt", b"hello")
        self.assertEqual(self.browse("共有"), ([], ["共有/memo.txt"]))
        response = self.get("download", "共有/memo.txt")
        self.assertEqual(b"".join(response.streaming_content), b"hello")

    def test_temporary_and_system_files_are_hidden(self):
        for name in (".upload-1234", "Thumbs.db", ".DS_Store", "a.txt"):
            self.put(name)
        self.assertEqual(self.browse(), ([], ["a.txt"]))

    def test_special_characters_in_links(self):
        self.put("a & b #1/x +%.txt")
        self.assertContains(self.client.get(reverse("nas:manager")), "?folder=a%20%26%20b%20%231")
        self.assertContains(
            self.client.get(reverse("nas:manager"), {"folder": "a & b #1"}),
            "?path=a%20%26%20b%20%231/x%20%2B%25.txt",
        )

    def test_rejected_files_do_not_stop_the_others(self):
        paths = ["d/ok.txt", "../evil.txt", "d/a:b.txt", "con.txt"]
        result = self.upload(*paths)
        self.assertFalse(result["ok"])
        self.assertEqual(result["uploaded"], ["d/ok.txt"])
        self.assertEqual([item["path"] for item in result["failed"]], paths[1:])

    def test_file_cannot_replace_a_folder(self):
        self.put("x.txt/inner.txt")
        self.assertEqual(len(self.upload("x.txt")["failed"]), 1)
        self.assertEqual(os.listdir(self.root), ["x.txt"])  # 一時ファイルも残らない

    def test_uploading_the_same_path_replaces_the_file(self):
        self.upload("d/a.txt", content=b"old")
        self.upload("d/a.txt", content=b"new")
        self.assertEqual((self.root / "d" / "a.txt").read_bytes(), b"new")
        self.assertEqual(os.listdir(self.root / "d"), ["a.txt"])

    def test_failed_write_keeps_the_existing_file(self):
        self.upload("a.txt", content=b"old")
        with patch("app_NAS.storage.os.replace", side_effect=OSError):
            self.assertFalse(self.upload("a.txt", content=b"new")["ok"])
        self.assertEqual((self.root / "a.txt").read_bytes(), b"old")
        self.assertEqual(os.listdir(self.root), ["a.txt"])

    def test_paths_outside_the_own_folder_are_refused(self):
        secret = self.base / "nas" / "other" / "secret.txt"
        secret.parent.mkdir(parents=True)
        secret.write_bytes(b"secret")
        self.put("a.txt")
        for path in ("../other/secret.txt", "..\\other\\secret.txt", str(secret), "x/../../other/secret.txt", "\0"):
            with self.subTest(path=path):
                self.assertEqual(self.get("download", path).status_code, 404)
                self.assertEqual(self.get("file_content", path).status_code, 404)
                self.assertNotEqual(self.delete(path).status_code, 200)
        self.assertEqual(self.client.get(reverse("nas:manager"), {"folder": "../other"}).status_code, 404)
        self.assertTrue(secret.exists())

    def test_other_users_see_only_their_own_files(self):
        self.put("secret/a.txt")
        self.client.force_login(get_user_model().objects.create_user(username="other"))
        self.assertEqual(self.browse(), ([], []))
        self.assertEqual(self.get("download", "secret/a.txt").status_code, 404)

    def test_username_cannot_escape_the_root(self):
        user = get_user_model().objects.create_user(username="..")
        self.client.force_login(user)
        self.upload("a.txt")
        self.assertTrue((self.base / "nas" / f"user-{user.pk}" / "a.txt").exists())

    def test_login_is_required(self):
        self.client.logout()
        self.assertEqual(self.get("download", "a.txt").status_code, 302)

    def test_delete_file_and_empty_folder_only(self):
        self.put("d/a.txt")
        self.assertEqual(self.delete("d").status_code, 400)
        self.assertEqual(self.delete("").status_code, 400)
        self.assertEqual(self.delete("d/a.txt").status_code, 200)
        self.assertEqual(self.delete("d").status_code, 200)
        self.assertEqual(self.delete("d").status_code, 404)
        self.assertEqual(self.browse(), ([], []))

    def test_any_file_type_is_accepted_but_not_shown_as_a_page(self):
        paths = ["a.py", "b.html", "c.HEIC", "Makefile", "d.svg"]
        self.assertEqual(self.upload(*paths)["uploaded"], paths)
        for path in ("b.html", "d.svg"):  # サイト上でスクリプトとして動かない形で返す
            response = self.get("file_content", path)
            self.assertEqual(response["Content-Type"], "application/octet-stream")
            self.assertEqual(response["X-Content-Type-Options"], "nosniff")
            response.close()

    def post(self, view, /, **data):
        return self.client.post(reverse(f"nas:{view}"), data)

    def test_create_folder(self):
        self.assertEqual(self.post("create_folder", folder="", name=" 写真 ").status_code, 200)
        self.assertEqual(self.post("create_folder", folder="写真", name="2026").status_code, 200)
        self.assertTrue((self.root / "写真" / "2026").is_dir())
        self.assertEqual(self.post("create_folder", folder="", name="写真").status_code, 409)
        self.assertEqual(self.post("create_folder", folder="無い", name="a").status_code, 404)
        for name in ("", " ", "..", "a/b", "a\\b", "a:b", "con", "a.", "Thumbs.db"):
            with self.subTest(name=name):
                self.assertEqual(self.post("create_folder", folder="", name=name).status_code, 400)
        self.assertEqual(self.post("create_folder", folder="../other", name="a").status_code, 400)
        self.assertEqual(os.listdir(self.root), ["写真"])

    def test_rename_file_and_folder(self):
        self.put("d/a.txt", b"a")
        self.put("d/b.txt", b"b")
        self.assertEqual(self.post("rename", path="d/a.txt", name="b.txt").status_code, 409)
        self.assertEqual((self.root / "d" / "b.txt").read_bytes(), b"b")
        self.assertEqual(self.post("rename", path="d/a.txt", name="c.txt").status_code, 200)
        self.assertEqual(self.post("rename", path="d/c.txt", name="C.txt").status_code, 200)
        self.assertEqual(self.post("rename", path="d", name="新しい名前").status_code, 200)
        self.assertEqual(sorted(os.listdir(self.root / "新しい名前")), ["C.txt", "b.txt"])
        self.assertEqual(self.post("rename", path="d", name="x").status_code, 404)
        for path, name in (("", "x"), ("新しい名前", "../x"), ("../other", "x"), ("新しい名前", "")):
            with self.subTest(path=path, name=name):
                self.assertEqual(self.post("rename", path=path, name=name).status_code, 400)

    def test_subfolders_for_the_tree(self):
        self.assertEqual(self.get("subfolders", "").json(), {"folders": []})
        self.put("a/b/x.txt")
        self.put("c/x.txt")
        self.assertEqual(self.get("subfolders", "").json()["folders"], [
            {"name": "a", "path": "a", "expandable": True}, {"name": "c", "path": "c", "expandable": False},
        ])
        self.assertEqual(self.get("subfolders", "a").json()["folders"], [{"name": "b", "path": "a/b", "expandable": False}])
        self.assertEqual(self.get("subfolders", "../other").status_code, 404)

    def test_old_address_still_works(self):
        response = self.client.get("/fileuploader/", {"folder": "a b"})
        self.assertRedirects(response, "/nas/?folder=a+b", fetch_redirect_response=False)

    def save_excel(self, content, version, **extra):
        return self.client.post(
            reverse("nas:excel_save") + "?path=%E8%A1%A8/a%20b.xlsx",
            {"workbook": SimpleUploadedFile("x.xlsx", content), "version": version, **extra},
        )

    def test_excel_save_does_not_silently_overwrite_newer_changes(self):
        self.put("表/a b.xlsx", b"old")
        page = self.get("excel_editor", "表/a b.xlsx")
        self.assertEqual(page.status_code, 200)
        version = page.context["editor_config"]["version"]
        saved = self.save_excel(b"first", version).json()
        self.assertTrue(saved["ok"])
        # 古い画面から保存しようとした場合
        self.assertEqual(self.save_excel(b"second", version).status_code, 409)
        self.assertEqual((self.root / "表" / "a b.xlsx").read_bytes(), b"first")
        # 保存後に受け取った版なら続けて保存でき、明示すれば上書きもできる
        self.assertTrue(self.save_excel(b"third!", saved["version"]).json()["ok"])
        self.assertTrue(self.save_excel(b"forced", version, overwrite="1").json()["ok"])
        self.assertEqual((self.root / "表" / "a b.xlsx").read_bytes(), b"forced")

    def test_excel_page_warns_when_open_in_excel(self):
        self.put("a.xlsx")
        self.assertNotContains(self.get("excel_editor", "a.xlsx"), "今Excelで開かれている")
        self.put("~$a.xlsx")
        self.assertContains(self.get("excel_editor", "a.xlsx"), "今Excelで開かれている")

    def test_office_editor_pages(self):
        self.put("a.docx")
        self.assertEqual(self.get("office_editor", "a.docx").status_code, 200)
        with self.settings(ONLYOFFICE_DOCUMENT_SERVER_URL="http://office", ONLYOFFICE_PUBLIC_BASE_URL="http://site"):
            self.assertContains(self.get("office_editor", "a.docx"), "http://site/nas/file/content/?path=a.docx")

    def test_default_root_is_outside_public_media(self):
        from main import settings as project
        self.assertFalse(Path(project.FILEUPLOADER_ROOT).resolve().is_relative_to(Path(settings.MEDIA_ROOT).resolve()))

    def test_import_copies_old_files_without_overwriting(self):
        old = FileSystemStorage(location=self.base / "old")
        with patch.object(DocumentFile._meta.get_field("file"), "storage", old):
            for path in ("d/a.txt", "b.txt"):
                item = DocumentFile(original_name=path, relative_path=path, uploaded_by=self.user)
                item.file.save("x.txt", ContentFile(b"old"))
            self.put("b.txt", b"newer")
            call_command("import_document_files", stdout=StringIO(), stderr=StringIO())
            self.assertTrue(all(old.exists(item.file.name) for item in DocumentFile.objects.all()))
        self.assertEqual((self.root / "d" / "a.txt").read_bytes(), b"old")
        self.assertEqual((self.root / "b.txt").read_bytes(), b"newer")
