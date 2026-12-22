import json
import os
import tempfile
import zipfile
from io import BytesIO, StringIO
from pathlib import Path
from unittest.mock import patch
from xml.etree import ElementTree

from django.conf import settings
from django.contrib.auth import get_user_model
from django.core.files.base import ContentFile
from django.core.files.storage import FileSystemStorage
from django.core.files.uploadedfile import SimpleUploadedFile
from django.core.management import call_command
from django.test import SimpleTestCase, TestCase
from django.urls import reverse

from . import xlsx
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

    def send_part(self, upload_id, offset, total, data, path="大きい/動画.mp4"):
        return self.client.post(reverse("nas:upload_chunk"), {
            "id": upload_id, "path": path, "offset": str(offset), "total": str(total), "chunk": SimpleUploadedFile("chunk", data)})

    def test_large_files_are_sent_in_pieces_and_can_resume(self):
        upload_id, body = "a" * 32, os.urandom(3000)
        self.put("大きい/動画.mp4", b"old")
        self.assertEqual(self.send_part(upload_id, 0, 3000, body[:1000]).json(), {"ok": True, "received": 1000, "done": False})
        # 途中の部品はユーザーのフォルダーには見えない
        self.assertEqual((self.root / "大きい" / "動画.mp4").read_bytes(), b"old")
        self.assertFalse(any(path.suffix == ".part" for path in self.root.rglob("*")))
        # 通信が切れて同じ部品を送り直した場合は、受け取り済みの位置を返す
        retry = self.send_part(upload_id, 0 + 2000, 3000, body[2000:])
        self.assertEqual((retry.status_code, retry.json()["received"]), (409, 1000))
        self.assertEqual(self.send_part(upload_id, 1000, 3000, body[1000:2000]).json()["received"], 2000)
        self.assertEqual(self.send_part(upload_id, 2000, 3000, body[2000:]).json(), {"ok": True, "received": 3000, "done": True})
        self.assertEqual((self.root / "大きい" / "動画.mp4").read_bytes(), body)
        self.assertFalse(any((self.base / "nas" / "~uploads").rglob("*.part")))

    def test_large_upload_checks(self):
        cases = [
            ("bad", 0, 10, b"x", "a.bin"), ("b" * 32, 0, 0, b"", "a.bin"), ("b" * 32, 0, 10, b"x", "../a.bin"),
            ("b" * 32, 0, 1, b"xx", "a.bin"), ("c" * 32, 5, 10, b"x", "a.bin"),
        ]
        for upload_id, offset, total, data, path in cases:
            with self.subTest(path=path, total=total):
                self.assertIn(self.send_part(upload_id, offset, total, data, path).status_code, (400, 409))
        with patch("app_NAS.storage.free_space", return_value=10):
            response = self.send_part("d" * 32, 0, 1000, b"x")
        self.assertEqual(response.status_code, 400)
        self.assertIn("空き容量", response.json()["error"])
        self.assertFalse(self.root.joinpath("a.bin").exists())

    def test_files_are_handed_to_nginx_in_production(self):
        self.put("写真/夏 休み.png", b"png")
        with self.settings(FILEUPLOADER_ACCEL_PREFIX="/_nas_files/"):
            response = self.get("download", "写真/夏 休み.png")
            self.assertEqual(response["X-Accel-Redirect"], "/_nas_files/owner/%E5%86%99%E7%9C%9F/%E5%A4%8F%20%E4%BC%91%E3%81%BF.png")
            self.assertEqual(response["Content-Disposition"], "attachment; filename=\"____.png\"; filename*=UTF-8''%E5%A4%8F%20%E4%BC%91%E3%81%BF.png")
            self.assertEqual(response.content, b"")
            self.assertEqual(self.get("file_content", "写真/夏 休み.png")["Content-Type"], "image/png")
        response = self.get("download", "写真/夏 休み.png")
        self.assertEqual(b"".join(response.streaming_content), b"png")
        response.close()

    def save_excel(self, changes, version, **extra):
        return self.client.post(
            reverse("nas:excel_save") + "?path=%E8%A1%A8/a%20b.xlsx",
            {"changes": SimpleUploadedFile("c.json", json.dumps(changes).encode()), "version": version, **extra},
        )

    def test_excel_save_does_not_silently_overwrite_newer_changes(self):
        path = self.root / "表" / "a b.xlsx"
        path.parent.mkdir(parents=True)
        path.write_bytes(make_xlsx())
        page = self.get("excel_editor", "表/a b.xlsx")
        self.assertEqual(page.status_code, 200)
        version = page.context["editor_config"]["version"]
        edit = lambda ref, value: {"売上": {"edits": [{"ref": ref, "t": "n", "v": value}]}}
        saved = self.save_excel(edit("A1", 11), version).json()
        self.assertTrue(saved["ok"])
        # 古い画面から保存しようとした場合
        before = path.read_bytes()
        self.assertEqual(self.save_excel(edit("B1", 22), version).status_code, 409)
        self.assertEqual(path.read_bytes(), before)
        # 明示すれば、先に保存された変更を残したまま書き込む
        self.assertTrue(self.save_excel(edit("B1", 22), version, merge="1").json()["ok"])
        sheet = read_part(path, "xl/worksheets/sheet1.xml")
        self.assertIn("<v>11</v>", sheet)
        self.assertIn("<v>22</v>", sheet)

    def test_excel_save_rejects_bad_input_without_touching_the_file(self):
        path = self.root / "表" / "a b.xlsx"
        path.parent.mkdir(parents=True)
        path.write_bytes(make_xlsx())
        before = path.read_bytes()
        version = self.get("excel_editor", "表/a b.xlsx").context["editor_config"]["version"]
        edit = {"ref": "A1", "t": "n", "v": 1}
        for changes in (
            [], {"売上": 5}, {"ない": {"edits": [edit]}}, {"売上": {"edits": ["A1"]}}, {"売上": {"edits": [{**edit, "ref": "ZZZZ1"}]}},
            {"売上": {"edits": [{**edit, "v": "x"}]}}, {"売上": {"edits": [{"ref": "A1", "t": "e", "v": "<x>"}]}},
            {"売上": {"edits": [{**edit, "ref": "F1"}]}},
        ):
            with self.subTest(changes=changes):
                self.assertEqual(self.save_excel(changes, version).status_code, 400)
        self.assertEqual(path.read_bytes(), before)
        path.write_bytes(b"not a workbook")
        self.assertEqual(self.get("excel_look", "表/a b.xlsx").status_code, 400)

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


NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"


def make_xlsx():
    """A small workbook with the parts that a rebuild would lose."""
    relations = lambda *items: '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + "".join(
        f'<Relationship Id="rId{i}" Type="{REL}/{kind}" Target="{target}"/>' for i, (kind, target) in enumerate(items, 1)) + "</Relationships>"
    parts = {
        "[Content_Types].xml": '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/calcChain.xml" ContentType="application/x.calcChain+xml"/></Types>',
        "_rels/.rels": relations(("officeDocument", "xl/workbook.xml")),
        "xl/workbook.xml": f'<workbook {NS}><sheets><sheet name="売上" sheetId="1" r:id="rId1"/><sheet name="別" sheetId="2" r:id="rId4"/></sheets></workbook>',
        "xl/_rels/workbook.xml.rels": relations(("worksheet", "worksheets/sheet1.xml"), ("styles", "styles.xml"), ("calcChain", "calcChain.xml"), ("worksheet", "/xl/worksheets/sheet2.xml")),
        "xl/calcChain.xml": "<calcChain/>",
        "xl/styles.xml": f'<styleSheet {NS}><fonts count="2"><font><sz val="11"/></font><font><b/><sz val="14"/><color rgb="FFFF0000"/><name val="Meiryo"/></font></fonts>'
            '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="solid"><fgColor theme="4" tint="0.6"/></patternFill></fill></fills>'
            '<borders count="2"><border/><border><left style="thin"><color indexed="10"/></left><bottom style="double"/></border></borders>'
            '<cellXfs count="3"><xf numFmtId="0"/><xf numFmtId="31" fontId="1" fillId="1" borderId="1"><alignment horizontal="center" wrapText="1"/></xf><xf numFmtId="3" fillId="1"/></cellXfs></styleSheet>',
        "xl/worksheets/sheet1.xml": f'<worksheet {NS}><dimension ref="A1:D3"/><sheetViews><sheetView showGridLines="0" workbookViewId="0"/></sheetViews><cols><col min="4" max="4" width="20" style="2" customWidth="1"/></cols>'
            '<sheetData><row r="1" spans="1:4" ht="30"><c r="A1" s="1"><v>1</v></c><c r="D1"><f>A1*2</f><v>2</v></c></row>'
            '<row r="3"><c r="A3"><f t="shared" ref="A3:C3" si="0">A1+1</f><v>2</v></c><c r="B3"><f t="shared" si="0"/><v>1</v></c><c r="C3"><f t="shared" si="0"/><v>1</v></c></row>'
            '<row r="5"/></sheetData><conditionalFormatting sqref="A1"><cfRule type="expression" priority="1"><formula>A1&gt;1</formula></cfRule></conditionalFormatting><drawing r:id="rId1"/></worksheet>',
        "xl/worksheets/_rels/sheet1.xml.rels": relations(("drawing", "../drawings/drawing1.xml"), ("table", "../tables/table1.xml")),
        "xl/tables/table1.xml": f'<table {NS} ref="F1:G4"/>',
        "xl/drawings/drawing1.xml": "<chart-goes-here/>",
        "xl/worksheets/sheet2.xml": f"<worksheet {NS}><sheetData/></worksheet>",
    }
    buffer = BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as target:
        for name, text in parts.items():
            target.writestr(name, text)
    return buffer.getvalue()


def read_part(path, name):
    with zipfile.ZipFile(path) as source:
        return source.read(name).decode()


class XlsxTests(SimpleTestCase):
    def setUp(self):
        self.original = zipfile.ZipFile(BytesIO(make_xlsx()))
        self.addCleanup(self.original.close)

    def apply(self, changes):
        with xlsx.apply_edits(BytesIO(make_xlsx()), changes) as edited:
            result = zipfile.ZipFile(BytesIO(edited.read()))
        self.addCleanup(result.close)
        self.assertIsNone(result.testzip())
        for name in result.namelist():
            ElementTree.fromstring(result.read(name))
        return result, result.read("xl/worksheets/sheet1.xml").decode()

    def test_only_the_edited_cells_change(self):
        result, sheet = self.apply({"売上": {"edits": [{"ref": "A1", "t": "s", "v": " <a> & b"}], "formulas": [{"ref": "D1", "f": "A1*2", "t": "e", "v": "#VALUE!"}]}})
        before = self.original.read("xl/worksheets/sheet1.xml").decode()
        expected = before.replace('<c r="A1" s="1"><v>1</v></c>', '<c r="A1" s="1" t="inlineStr"><is><t xml:space="preserve"> &lt;a&gt; &amp; b</t></is></c>').replace(
            '<c r="D1"><f>A1*2</f><v>2</v></c>', '<c r="D1" t="e"><f>A1*2</f><v>#VALUE!</v></c>')
        self.assertEqual(sheet, expected)
        for name in ("xl/styles.xml", "xl/drawings/drawing1.xml", "xl/worksheets/sheet2.xml", "xl/worksheets/_rels/sheet1.xml.rels"):
            self.assertEqual(result.read(name), self.original.read(name))
        # 計算順の控えは外し、Excel に計算し直してもらう
        self.assertNotIn("xl/calcChain.xml", result.namelist())
        self.assertNotIn(b"calcChain", result.read("[Content_Types].xml") + result.read("xl/_rels/workbook.xml.rels"))
        self.assertIn(b'fullCalcOnLoad="1"', result.read("xl/workbook.xml"))

    def test_new_cells_are_added_in_order_with_the_column_style(self):
        number = lambda ref: {"ref": ref, "t": "n", "v": 7}
        result, sheet = self.apply({"売上": {"edits": [number(ref) for ref in ("AA9", "D2", "B1", "C1", "E5", "B2", "A4")]}, "別": {"edits": [number("B2"), number("A1")]}})
        root = ElementTree.fromstring(sheet)
        refs = [cell.get("r") for cell in root.iter() if cell.tag.endswith("}c")]
        self.assertEqual(refs, ["A1", "B1", "C1", "D1", "B2", "D2", "A3", "B3", "C3", "A4", "E5", "AA9"])
        self.assertIn('<c r="D2" s="2">', sheet)
        self.assertIn('<dimension ref="A1:AA9"/>', sheet)
        self.assertIn('<sheetData><row r="1"><c r="A1"><v>7</v></c></row><row r="2"><c r="B2"><v>7</v></c></row></sheetData>', result.read("xl/worksheets/sheet2.xml").decode())

    def test_clearing_keeps_the_colour_and_dates_add_a_style(self):
        result, sheet = self.apply({"売上": {"edits": [{"ref": "A1"}, {"ref": "D1"}, {"ref": "B1", "t": "n", "v": 46375, "z": "yyyy/m/d"}, {"ref": "D2", "t": "n", "v": 0.5, "z": "0%"}]}})
        self.assertIn('<c r="A1" s="1"/><c r="B1" s="3"><v>46375</v></c></row>', sheet)
        self.assertIn('<c r="D2" s="4"><v>0.5</v></c>', sheet)
        styles = result.read("xl/styles.xml").decode()
        self.assertIn('<numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy/m/d"/></numFmts><fonts', styles)
        self.assertIn('<cellXfs count="5">', styles)
        self.assertIn('<xf numFmtId="9" fillId="1" applyNumberFormat="1"/></cellXfs>', styles)

    def test_replacing_the_first_shared_formula_keeps_the_others(self):
        formulas = [{"ref": "B3", "f": "B1+1", "t": "n", "v": 1}, {"ref": "C3", "f": "C1+1", "keep": True}]
        _, sheet = self.apply({"売上": {"edits": [{"ref": "A3", "t": "n", "v": 5}], "formulas": formulas}})
        self.assertIn('<c r="A3"><v>5</v></c><c r="B3"><f>B1+1</f><v>1</v></c><c r="C3"><f>C1+1</f><v>1</v></c>', sheet)
        with self.assertRaises(xlsx.XlsxError):
            self.apply({"売上": {"edits": [{"ref": "A3", "t": "n", "v": 5}]}})

    def test_changing_the_look_keeps_contents_and_other_settings(self):
        look = {"bold": None, "size": 20, "fill": "#00FF00", "top": "2px solid #0000FF", "align": None, "valign": "middle"}
        result, sheet = self.apply({"売上": {"looks": [{"refs": ["A1"], "look": look}, {"refs": ["D1", "E9"], "look": {"italic": True, "wrap": True, "z": "General"}}]}})
        self.assertIn('<c r="A1" s="3"><v>1</v></c><c r="D1" s="4"><f>A1*2</f><v>2</v></c>', sheet)
        self.assertIn('<row r="9"><c r="E9" s="4"/></row>', sheet)
        styles = result.read("xl/styles.xml").decode()
        self.assertIn('<font><sz val="20"/><color rgb="FFFF0000"/><name val="Meiryo"/></font><font><i/><sz val="11"/></font></fonts>', styles)
        self.assertIn('<fgColor rgb="FF00FF00"/><bgColor indexed="64"/></patternFill></fill></fills>', styles)
        self.assertIn('<border><left style="thin"><color indexed="10"/></left><top style="medium"><color rgb="FF0000FF"/></top><bottom style="double"/></border></borders>', styles)
        self.assertIn('<alignment wrapText="1" vertical="center"/></xf><xf numFmtId="0" fontId="3" applyFont="1" applyNumberFormat="1" applyAlignment="1"><alignment wrapText="1"/></xf></cellXfs>', styles)
        # 見た目だけの変更なら、計算のやり直しはいらない
        self.assertEqual(result.read("xl/workbook.xml"), self.original.read("xl/workbook.xml"))
        for bad in ({"fill": "red"}, {"top": "9px solid #000000"}, {"size": 0}, {"align": "x"}, {"z": ""}):
            with self.subTest(bad=bad), self.assertRaises(xlsx.XlsxError):
                self.apply({"売上": {"looks": [{"refs": ["A1"], "look": bad}]}})

    def test_widths_heights_and_merges(self):
        _, sheet = self.apply({"売上": {"rows": {"1": 45, "4": 22.5, "9": 10}, "cols": {"B": 30, "D": 5}, "merge": ["A7:B8", "D7:E7"]}})
        self.assertIn('<row r="1" spans="1:4" ht="45" customHeight="1">', sheet)
        self.assertIn('<row r="4" ht="22.5" customHeight="1"/><row r="5"/><row r="9" ht="10" customHeight="1"/></sheetData><mergeCells count="2">', sheet)
        self.assertIn('<cols><col width="30" customWidth="1" min="2" max="2"/><col min="4" max="4" width="5" style="2" customWidth="1"/></cols>', sheet)
        data = sheet.encode()
        self.assertNotIn(b"mergeCells", xlsx._set_merges(data, [], ["A7:B8", "D7:E7"], []))
        for area in ("B8:C9", "A20"):
            with self.assertRaises(xlsx.XlsxError):
                xlsx._set_merges(data, [area], [], [])
        with self.assertRaises(xlsx.XlsxError):  # テーブルの中
            self.apply({"売上": {"merge": ["F2:G2"]}})
        split = xlsx._set_column_widths(b'<w><cols><col min="1" max="5" width="9" style="1"/></cols><sheetData/></w>', {"C": 20}).decode()
        self.assertIn('<col min="1" max="2" width="9" style="1"/><col min="3" max="3" width="20" style="1" customWidth="1"/><col min="4" max="5" width="9" style="1"/>', split)

    def test_new_sheet(self):
        edits = {"edits": [{"ref": "B2", "t": "n", "v": 5}]}
        result, _ = self.apply({"追加 & 1": {"new": True, **edits}, "追加2": {"new": True}})
        self.assertIn('<sheetData><row r="2"><c r="B2"><v>5</v></c></row></sheetData>', result.read("xl/worksheets/sheet3.xml").decode())
        with xlsx._Package(result.fp) as package:
            self.assertEqual(package.sheets(), {"売上": "xl/worksheets/sheet1.xml", "別": "xl/worksheets/sheet2.xml", "追加 & 1": "xl/worksheets/sheet3.xml", "追加2": "xl/worksheets/sheet4.xml"})
        for name in ("売上", "a/b", "", "x" * 32, "'a"):
            with self.subTest(name=name), self.assertRaises(xlsx.XlsxError):
                self.apply({name: {"new": True}})

    def test_look(self):
        look = xlsx.read_look(BytesIO(make_xlsx()))
        self.assertEqual(look["styles"][1], {
            "size": 14, "bold": True, "color": "#FF0000", "font": "Meiryo", "fill": "#B4C7E7", "left": "1px solid #FF0000", "bottom": "3px double #000000",
            "align": "center", "wrap": True, "z": 'yyyy"年"m"月"d"日"',
        })
        sheet = look["sheets"]["売上"]
        self.assertFalse(sheet["grid"])
        self.assertEqual(sheet["rows"], {0: {"height": 30.0}})
        self.assertEqual(sheet["cols"], [{"min": 3, "max": 3, "s": 2, "width": 20.0}])
        self.assertEqual(sheet["cells"][0], [[0, 1], [3, 0]])

    def test_entities_are_refused(self):
        with self.assertRaises(xlsx.XlsxError):
            xlsx._nodes(b'<!DOCTYPE a [<!ENTITY x "y">]><a>&x;</a>')
