"""Edit cells inside an .xlsx file without rebuilding it.

An .xlsx file is a zip of XML parts. Libraries that load and re-save a workbook
drop whatever they do not understand (charts, images, conditional formatting).
Here only the bytes of the edited cells are replaced; everything else is copied
through unchanged.
"""
import colorsys
import posixpath
import re
import tempfile
import xml.etree.ElementTree as ET
import zipfile
from xml.parsers import expat
from xml.sax.saxutils import escape, quoteattr

MAX_PART_BYTES = 200 * 1024 * 1024
# 画面に表示する範囲。excel_editor.js の MAX_ROWS / MAX_COLS と合わせる
VIEW_ROWS, VIEW_COLS = 1000, 100


class XlsxError(ValueError):
    """Shown to the user as it is."""


# ---- XML のバイト位置 ------------------------------------------------------

_TAG = re.compile(rb"<([^\s/>]+)(?:\s+[^\s=>]+\s*=\s*(?:\"[^\"]*\"|'[^']*'))*\s*(/?)>")


def _local(name):
    return name.rpartition(":")[2]


class _Node:
    __slots__ = ("name", "attrs", "start", "tag_end", "end", "empty", "parent")

    def __init__(self, data, start, name, attrs, parent=None):
        tag = _TAG.match(data, start)
        if tag is None:
            raise XlsxError("Excelファイルの中身を読み取れませんでした。")
        self.name, self.attrs, self.start, self.parent = name, attrs, start, parent
        self.tag_end, self.empty = tag.end(), bool(tag[2])
        self.end = self.tag_end

    @property
    def prefix(self):
        return self.name[:-len(_local(self.name))]

    def close(self, data, index):
        """index: where expat reports the end event."""
        if not self.empty:
            self.end = data.index(b">", index) + 1

    def body_end(self, data):
        return self.end if self.empty else data.rindex(b"</", self.start, self.end)


def _parse(data, start, end):
    parser = expat.ParserCreate()

    def declaration(version, encoding, standalone):
        if encoding and encoding.lower() not in ("utf-8", "utf8", "us-ascii"):
            raise XlsxError("この文字コードのExcelファイルには対応していません。")

    def doctype(*args):  # 正しい xlsx には含まれない。実体展開による攻撃を避ける
        raise XlsxError("Excelファイルの中身を読み取れませんでした。")

    parser.XmlDeclHandler = declaration
    parser.StartDoctypeDeclHandler = doctype
    parser.StartElementHandler = lambda name, attrs: start(parser, name, attrs)
    parser.EndElementHandler = lambda name: end(parser, name)
    try:
        parser.Parse(data, True)
    except expat.ExpatError:
        raise XlsxError("Excelファイルの中身を読み取れませんでした。")


def _nodes(data):
    """All elements of a small part, in document order."""
    found, stack = [], []

    def start(parser, name, attrs):
        node = _Node(data, parser.CurrentByteIndex, name, attrs, stack[-1] if stack else None)
        found.append(node)
        stack.append(node)

    def end(parser, name):
        stack.pop().close(data, parser.CurrentByteIndex)

    _parse(data, start, end)
    return found


def _splice(data, changes):
    """Apply (start, end, replacement) changes. Insertions at one place keep their order."""
    out, position = [], 0
    for start, end, replacement in sorted(changes, key=lambda change: (change[0], change[1])):
        if start < position:
            raise XlsxError("Excelファイルを書き換えられませんでした。")
        out += (data[position:start], replacement)
        position = end
    out.append(data[position:])
    return b"".join(out)


def _set_attribute(tag, name, value):
    new = f" {name}={quoteattr(str(value))}".encode()
    pattern = rb"\s" + name.encode() + rb"\s*=\s*(?:\"[^\"]*\"|'[^']*')"
    if re.search(pattern, tag):
        return re.sub(pattern, lambda match: new, tag, count=1)
    return re.sub(rb"\s*(/?)>$", lambda match: new + match[1] + b">", tag)


# ---- セル番地 --------------------------------------------------------------

_REF = re.compile(r"([A-Z]{1,3})([1-9]\d{0,6})")


def _position(ref):
    match = _REF.fullmatch(ref) if isinstance(ref, str) else None
    if not match:
        raise XlsxError("セルの番地が正しくありません。")
    column = 0
    for letter in match[1]:
        column = column * 26 + ord(letter) - 64
    if column > 16384 or int(match[2]) > 1048576:
        raise XlsxError("セルの番地が正しくありません。")
    return int(match[2]), column


def _column_name(column):
    name = ""
    while column:
        column, rest = divmod(column - 1, 26)
        name = chr(65 + rest) + name
    return name


def _area(ref):
    first, _, last = ref.replace("$", "").partition(":")
    (r1, c1), (r2, c2) = _position(first), _position(last or first)
    return r1, c1, r2, c2


# ---- ブックの構成 ----------------------------------------------------------

class _Package:
    def __init__(self, path):
        try:
            self.zip = zipfile.ZipFile(path)
        except zipfile.BadZipFile:
            raise XlsxError("このファイルは開けません。パスワード付きか、壊れている可能性があります。")
        self.names = set(self.zip.namelist())

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.zip.close()

    def read(self, name):
        try:
            if self.zip.getinfo(name).file_size > MAX_PART_BYTES:
                raise XlsxError("シートが大きすぎるため、この画面では扱えません。")
            return self.zip.read(name)
        except (KeyError, zipfile.BadZipFile, RuntimeError):
            raise XlsxError("Excelファイルの中身を読み取れませんでした。")

    def relations(self, part):
        """{id: (type, part name)} for the parts that ``part`` refers to."""
        folder, name = posixpath.split(part)
        rels = posixpath.join(folder, "_rels", name + ".rels")
        result = {}
        if rels in self.names:
            for node in _nodes(self.read(rels)):
                if _local(node.name) == "Relationship" and node.attrs.get("TargetMode") != "External":
                    target = posixpath.normpath(posixpath.join("/" + folder, node.attrs.get("Target", "")))
                    result[node.attrs.get("Id")] = (node.attrs.get("Type", "").rpartition("/")[2], target.lstrip("/"))
        return result

    def related(self, part, kind):
        return [target for relation, target in self.relations(part).values() if relation == kind]

    @property
    def workbook(self):
        found = self.related("", "officeDocument")
        if not found:
            raise XlsxError("Excelファイルの中身を読み取れませんでした。")
        return found[0]

    def sheets(self):
        """{sheet name: part name} for the normal worksheets."""
        relations = self.relations(self.workbook)
        result = {}
        for node in _nodes(self.read(self.workbook)):
            if _local(node.name) == "sheet":
                key = next((value for name, value in node.attrs.items() if _local(name) == "id" and ":" in name), None)
                kind, target = relations.get(key, ("", ""))
                if kind == "worksheet":
                    result[node.attrs["name"]] = target
        return result


# ---- シートの書き換え ------------------------------------------------------

class _Cell:
    __slots__ = ("node", "column", "formula")


class _Row:
    __slots__ = ("node", "cells")


class _Sheet:
    """Byte positions of the rows that are going to change."""

    def __init__(self, data, wanted_rows):
        self.data = data
        self.row_starts = []  # すべての行の (番号, 開始位置)
        self.rows = {}
        self.columns = []  # (最小列, 最大列, 書式番号)
        self.sheet_data = self.dimension = None
        self.shared = {}  # 共有数式の番号 -> [(行, 列)]、先頭が定義元
        path, state = [], {"row": 0, "column": 0, "current": None, "cell": None, "formula": None}

        def start(parser, name, attrs):
            local, parent = _local(name), path[-1] if path else None
            path.append(local)
            if local == "c" and parent == "row":
                state["column"] = _position(attrs["r"])[1] if "r" in attrs else state["column"] + 1
                if state["current"] is not None:
                    cell = _Cell()
                    cell.node = _Node(data, parser.CurrentByteIndex, name, attrs)
                    cell.column, cell.formula = state["column"], None
                    state["current"].cells.append(cell)
                    state["cell"] = cell
            elif local == "f" and parent == "c":
                if attrs.get("t") == "shared":
                    members = self.shared.setdefault(attrs.get("si"), [])
                    position = (state["row"], state["column"])
                    members.insert(0, position) if "ref" in attrs else members.append(position)
                if state["cell"] is not None:
                    state["cell"].formula = state["formula"] = _Node(data, parser.CurrentByteIndex, name, attrs)
            elif local == "row" and parent == "sheetData":
                state["row"] = int(attrs.get("r", state["row"] + 1))
                state["column"] = 0
                self.row_starts.append((state["row"], parser.CurrentByteIndex))
                if state["row"] in wanted_rows:
                    row = _Row()
                    row.node, row.cells = _Node(data, parser.CurrentByteIndex, name, attrs), []
                    self.rows[state["row"]] = state["current"] = row
            elif local == "col" and parent == "cols":
                if "style" in attrs:
                    self.columns.append((int(attrs["min"]), int(attrs["max"]), attrs["style"]))
            elif local == "sheetData" and len(path) == 2:
                self.sheet_data = _Node(data, parser.CurrentByteIndex, name, attrs)
            elif local == "dimension" and len(path) == 2:
                self.dimension = _Node(data, parser.CurrentByteIndex, name, attrs)

        def end(parser, name):
            local = path.pop()
            parent = path[-1] if path else None
            if local == "c" and parent == "row":
                if state["cell"] is not None:
                    state["cell"].node.close(data, parser.CurrentByteIndex)
                    state["cell"] = None
            elif local == "f" and parent == "c":
                if state["formula"] is not None:
                    state["formula"].close(data, parser.CurrentByteIndex)
                    state["formula"] = None
            elif local == "row" and parent == "sheetData":
                if state["current"] is not None:
                    state["current"].node.close(data, parser.CurrentByteIndex)
                    state["current"] = None
            elif local == "sheetData" and len(path) == 1:
                self.sheet_data.close(data, parser.CurrentByteIndex)

        _parse(data, start, end)
        if self.sheet_data is None:
            raise XlsxError("Excelファイルの中身を読み取れませんでした。")

    def cell(self, row, column):
        found = self.rows.get(row)
        return next((cell for cell in found.cells if cell.column == column), None) if found else None

    def style(self, row, column):
        """The style a cell has now, or would get from its row or column."""
        cell = self.cell(row, column)
        if cell:
            return cell.node.attrs.get("s", "0")
        found = self.rows.get(row)
        if found and found.node.attrs.get("customFormat") in ("1", "true") and "s" in found.node.attrs:
            return found.node.attrs["s"]
        return next((style for low, high, style in self.columns if low <= column <= high), "0")


_ILLEGAL = re.compile("[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]")
_ERRORS = {"#NULL!", "#DIV/0!", "#VALUE!", "#REF!", "#NAME?", "#NUM!", "#N/A"}


def _text(value, limit):
    if not isinstance(value, str) or len(value) > limit:
        raise XlsxError("文字が長すぎるため保存できません。")
    return escape(_ILLEGAL.sub("", value).replace("\r\n", "\n").replace("\r", "\n"))


def _value(change, prefix, has_formula):
    """Return (the t attribute, the XML holding the value)."""
    kind, value = change.get("t"), change.get("v")
    if kind is None:
        return None, ""
    if kind == "n" and isinstance(value, (int, float)) and not isinstance(value, bool) and abs(value) < 1e308:
        return None, f"<{prefix}v>{value!r}</{prefix}v>"
    if kind == "b" and isinstance(value, bool):
        return "b", f"<{prefix}v>{int(value)}</{prefix}v>"
    if kind == "e" and value in _ERRORS:
        return "e", f"<{prefix}v>{value}</{prefix}v>"
    if kind == "s":
        text = _text(value, 32767)
        if has_formula:
            return "str", f"<{prefix}v>{text}</{prefix}v>"
        return "inlineStr", f'<{prefix}is><{prefix}t xml:space="preserve">{text}</{prefix}t></{prefix}is>'
    raise XlsxError("保存できない値が含まれています。")


def _formula_xml(source, prefix):
    return f"<{prefix}f>{_text(source, 8192)}</{prefix}f>"


def _edit_sheet(data, edits, formulas, styles, header_areas):
    """
    edits: cells changed on the screen. formulas: every other formula cell, with its new result.
    """
    edits = {_position(change.get("ref")): change for change in edits}
    results = {_position(change.get("ref")): change for change in formulas}
    sheet = _Sheet(data, {row for row, _ in edits} | {row for row, _ in results})
    for row, column in edits:
        cell = sheet.cell(row, column)
        if cell and cell.formula and cell.formula.attrs.get("t") in ("array", "dataTable"):
            raise XlsxError(f"{_column_name(column)}{row} は配列数式のため、この画面では変更できません。")
        if any(r1 <= row <= r2 and c1 <= column <= c2 for r1, c1, r2, c2 in header_areas):
            raise XlsxError(f"{_column_name(column)}{row} はテーブルの見出しのため、Excelで変更してください。")

    # 共有数式の定義元を変えるときは、それを使っているセルを普通の数式に直す
    unshared = set()
    for members in sheet.shared.values():
        if members[0] in edits:
            unshared.update(position for position in members if position not in edits)
    for position in unshared:
        if not results.get(position, {}).get("f") or sheet.cell(*position) is None:
            raise XlsxError("共有された数式を書き換えられませんでした。Excelで変更してください。")

    prefix = sheet.sheet_data.prefix
    changes, new_rows = [], {}
    for (row, column), change in sorted(edits.items()):
        cell, style = sheet.cell(row, column), sheet.style(row, column)
        if change.get("z"):
            style = styles.with_format(style, change["z"])
        formula = _formula_xml(change["f"], prefix) if change.get("f") else ""
        kind, value = _value(change, prefix, bool(formula))
        attributes = f' r="{_column_name(column)}{row}"' + (f" s={quoteattr(style)}" if style != "0" else "") + (f' t="{kind}"' if kind else "")
        if formula or value:
            xml = f"<{prefix}c{attributes}>{formula}{value}</{prefix}c>"
        else:
            xml = f"<{prefix}c{attributes}/>" if cell and style != "0" else ""
        xml = xml.encode()
        if cell:
            changes.append((cell.node.start, cell.node.end, xml))
        elif xml and row in sheet.rows:
            target = sheet.rows[row]
            if target.node.empty:
                new_rows.setdefault(row, []).append(xml)
            else:
                after = next((other for other in target.cells if other.column > column), None)
                place = after.node.start if after else target.node.body_end(data)
                changes.append((place, place, xml))
        elif xml:
            new_rows.setdefault(row, []).append(xml)

    for position, change in results.items():
        cell = sheet.cell(*position)
        if position in edits or cell is None or cell.formula is None:
            continue
        separate = position in unshared
        if change.get("keep") and not separate:
            continue
        formula = _formula_xml(change["f"], prefix).encode() if separate else data[cell.formula.start:cell.formula.end]
        if change.get("keep"):
            changes.append((cell.formula.start, cell.formula.end, formula))
            continue
        kind, value = _value(change, prefix, True)
        attributes = {name: text for name, text in cell.node.attrs.items() if name != "t"}
        if kind:
            attributes["t"] = kind
        tag = f"<{prefix}c" + "".join(f" {name}={quoteattr(text)}" for name, text in attributes.items()) + ">"
        changes.append((cell.node.start, cell.node.end, tag.encode() + formula + f"{value}</{prefix}c>".encode()))

    # 行の追加と、セルが増えた行の目印 (spans) の取り消し
    for row, cells in sorted(new_rows.items()):
        existing = sheet.rows.get(row)
        if existing:
            tag = data[existing.node.start:existing.node.end]
            tag = re.sub(rb"\sspans\s*=\s*(?:\"[^\"]*\"|'[^']*')", b"", tag)
            tag = re.sub(rb"\s*/>$", b">", tag)
            changes.append((existing.node.start, existing.node.end, tag + b"".join(cells) + f"</{prefix}row>".encode()))
            continue
        xml = f'<{prefix}row r="{row}">'.encode() + b"".join(cells) + f"</{prefix}row>".encode()
        place = next((start for number, start in sheet.row_starts if number > row), None)
        if place is None and not sheet.sheet_data.empty:
            place = sheet.sheet_data.body_end(data)
        if place is not None:
            changes.append((place, place, xml))
        else:
            new_rows[row] = xml
    if sheet.sheet_data.empty and new_rows:
        body = b"".join(new_rows[row] for row in sorted(new_rows))
        changes.append((sheet.sheet_data.start, sheet.sheet_data.end, f"<{prefix}sheetData>".encode() + body + f"</{prefix}sheetData>".encode()))
    for row in {row for row, _ in edits} & set(sheet.rows):
        node = sheet.rows[row].node
        if not node.empty and "spans" in node.attrs:
            tag = data[node.start:node.tag_end]
            changes.append((node.start, node.tag_end, re.sub(rb"\sspans\s*=\s*(?:\"[^\"]*\"|'[^']*')", b"", tag)))

    if sheet.dimension is not None and edits:
        try:
            r1, c1, r2, c2 = _area(sheet.dimension.attrs.get("ref", "A1"))
        except XlsxError:
            r1, c1, r2, c2 = 1, 1, 1, 1
        rows, columns = [row for row, _ in edits], [column for _, column in edits]
        r1, c1, r2, c2 = min(r1, *rows), min(c1, *columns), max(r2, *rows), max(c2, *columns)
        tag = data[sheet.dimension.start:sheet.dimension.tag_end]
        ref = f"{_column_name(c1)}{r1}:{_column_name(c2)}{r2}"
        changes.append((sheet.dimension.start, sheet.dimension.tag_end, _set_attribute(tag, "ref", ref)))
    return _splice(data, changes)


class _Styles:
    """Adds number formats (dates, percentages) while keeping the colours of the cell."""
    BUILT_IN = {"0%": 9, "0.00%": 10, "m/d/yy": 14}

    def __init__(self, data):
        self.data, self.added, self.formats, self.known = data, [], [], {}
        nodes = _nodes(data) if data else []
        named = lambda name: [node for node in nodes if _local(node.name) == name]
        self.root = nodes[0] if nodes else None
        self.table = next(iter(named("cellXfs")), None)
        self.xfs = [node for node in named("xf") if node.parent is self.table]
        self.num_fmts = next((node for node in named("numFmts") if node.parent is self.root), None)
        self.codes = {node.attrs.get("formatCode"): int(node.attrs["numFmtId"]) for node in named("numFmt") if node.parent is self.num_fmts}

    def with_format(self, style, code):
        if not isinstance(code, str) or len(code) > 255 or _ILLEGAL.search(code):
            raise XlsxError("表示形式を保存できませんでした。")
        if not self.table or int(style) >= len(self.xfs):
            return style
        if (style, code) not in self.known:
            number = self.BUILT_IN.get(code) or self.codes.get(code)
            if number is None:
                number = max([163, *self.codes.values()]) + 1
                self.codes[code] = number
                self.formats.append((number, code))
            base = self.xfs[int(style)]
            tag = _set_attribute(_set_attribute(self.data[base.start:base.tag_end], "numFmtId", number), "applyNumberFormat", 1)
            self.added.append(tag + self.data[base.tag_end:base.end])
            self.known[style, code] = str(len(self.xfs) + len(self.added) - 1)
        return self.known[style, code]

    def result(self):
        if not self.added:
            return self.data
        tag = _set_attribute(self.data[self.table.start:self.table.tag_end], "count", len(self.xfs) + len(self.added))
        place = self.table.body_end(self.data)
        changes = [(self.table.start, self.table.tag_end, tag), (place, place, b"".join(self.added))]
        if self.formats:
            prefix = self.table.prefix
            xml = "".join(f"<{prefix}numFmt numFmtId=\"{number}\" formatCode={quoteattr(code)}/>" for number, code in self.formats)
            if self.num_fmts and not self.num_fmts.empty:
                tag = self.data[self.num_fmts.start:self.num_fmts.tag_end]
                changes.append((self.num_fmts.start, self.num_fmts.tag_end, _set_attribute(tag, "count", len(self.codes))))
                place = self.num_fmts.body_end(self.data)
                changes.append((place, place, xml.encode()))
            else:
                start, end = (self.num_fmts.start, self.num_fmts.end) if self.num_fmts else (self.root.tag_end, self.root.tag_end)
                changes.append((start, end, f'<{prefix}numFmts count="{len(self.formats)}">{xml}</{prefix}numFmts>'.encode()))
        return _splice(self.data, changes)


def _recalculate_on_open(data):
    """Ask Excel to calculate everything again when it opens the file."""
    nodes = _nodes(data)
    found = next((node for node in nodes if _local(node.name) == "calcPr"), None)
    if found:
        tag = _set_attribute(data[found.start:found.tag_end], "fullCalcOnLoad", 1)
        return _splice(data, [(found.start, found.tag_end, tag)])
    before = [node for node in nodes if node.parent is nodes[0] and _local(node.name) in ("sheets", "functionGroups", "externalReferences", "definedNames")]
    xml = f'<{before[-1].prefix}calcPr fullCalcOnLoad="1"/>'.encode()
    return _splice(data, [(before[-1].end, before[-1].end, xml)])


def _without_calc_chain(data, element):
    pattern = rb"<(?:\w+:)?" + element + rb"\b[^>]*calcChain[^>]*?(?:/>|>\s*</[^>]*>)"
    return re.sub(pattern, b"", data)


def apply_edits(path, sheets):
    """
    Return a temporary file holding the workbook with the changes applied.

    sheets: {sheet name: {"edits": [...], "formulas": [...]}}. An edit is {ref, f, t, v, z};
    without f and v the cell is cleared. A formula is {ref, f, t, v} or {ref, f, keep}.
    """
    if not isinstance(sheets, dict):
        raise XlsxError("保存する内容を読み取れませんでした。")
    with _Package(path) as package:
        parts, workbook = package.sheets(), package.workbook
        style_parts = [name for name in package.related(workbook, "styles") if name in package.names]
        styles = _Styles(package.read(style_parts[0]) if style_parts else b"")
        replaced = {}
        for name, change in sheets.items():
            edits, formulas = change.get("edits", []), change.get("formulas", [])
            if not edits and not formulas:
                continue
            if name not in parts:
                raise XlsxError(f"シート「{name}」が見つかりません。")
            headers = []
            for table in package.related(parts[name], "table") if edits else ():
                attrs = _nodes(package.read(table))[0].attrs
                if attrs.get("headerRowCount", "1") != "0":
                    r1, c1, _, c2 = _area(attrs["ref"])
                    headers.append((r1, c1, r1, c2))
            replaced[parts[name]] = _edit_sheet(package.read(parts[name]), edits, formulas, styles, headers)
        if styles.added:
            replaced[style_parts[0]] = styles.result()
        replaced[workbook] = _recalculate_on_open(package.read(workbook))
        # 計算順の控えは、数式が変わると食い違って Excel が修復を求めるため外す（Excel が作り直す）
        dropped = {name for name in package.related(workbook, "calcChain")}
        folder, name = posixpath.split(workbook)
        rels = posixpath.join(folder, "_rels", name + ".rels")
        if dropped:
            replaced[rels] = _without_calc_chain(package.read(rels), rb"Relationship")
            replaced["[Content_Types].xml"] = _without_calc_chain(package.read("[Content_Types].xml"), rb"Override")

        output = tempfile.SpooledTemporaryFile(max_size=20 * 1024 * 1024)
        try:
            with zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED) as target:
                for info in package.zip.infolist():
                    if info.filename in dropped:
                        continue
                    if info.filename in replaced:
                        target.writestr(info, replaced[info.filename])
                    else:
                        with package.zip.open(info) as source, target.open(_copy_info(info), "w") as copy:
                            while chunk := source.read(1024 * 1024):
                                copy.write(chunk)
            output.seek(0)
        except zipfile.BadZipFile:
            output.close()
            raise XlsxError("Excelファイルの中身を読み取れませんでした。")
        except BaseException:
            output.close()
            raise
        return output


def _copy_info(info):
    copy = zipfile.ZipInfo(info.filename, info.date_time)
    copy.compress_type, copy.external_attr, copy.file_size = info.compress_type, info.external_attr, info.file_size
    return copy


# ---- 画面に出す書式 --------------------------------------------------------

_INDEXED = (
    "000000 FFFFFF FF0000 00FF00 0000FF FFFF00 FF00FF 00FFFF 000000 FFFFFF FF0000 00FF00 0000FF FFFF00 FF00FF 00FFFF "
    "800000 008000 000080 808000 800080 008080 C0C0C0 808080 9999FF 993366 FFFFCC CCFFFF 660066 FF8080 0066CC CCCCFF "
    "000080 FF00FF FFFF00 00FFFF 800080 800000 008080 0000FF 00CCFF CCFFFF CCFFCC FFFF99 99CCFF FF99CC CC99FF FFCC99 "
    "3366FF 33CCCC 99CC00 FFCC00 FF9900 FF6600 666699 969696 003366 339966 003300 333300 993300 993366 333399 333333"
).split()
_THEME = "FFFFFF 000000 E7E6E6 44546A 4472C4 ED7D31 A5A5A5 FFC000 5B9BD5 70AD47 0563C1 954F72".split()
_BORDERS = {
    "thin": "1px solid", "hair": "1px dotted", "dotted": "1px dotted", "dashed": "1px dashed", "dashDot": "1px dashed", "dashDotDot": "1px dashed",
    "medium": "2px solid", "mediumDashed": "2px dashed", "mediumDashDot": "2px dashed", "mediumDashDotDot": "2px dashed", "slantDashDot": "2px dashed",
    "thick": "3px solid", "double": "3px double",
}
# 番号だけで保存される表示形式のうち、日本語版 Excel 固有のもの
_JAPANESE_FORMATS = {
    number: code for numbers, code in (
        ((27, 36, 50, 57), "ge.m.d"), ((28, 29, 51, 54, 58), 'ggge"年"m"月"d"日"'), ((30,), "m/d/yy"), ((31,), 'yyyy"年"m"月"d"日"'),
        ((32,), 'h"時"mm"分"'), ((33,), 'h"時"mm"分"ss"秒"'), ((34, 52, 55), 'yyyy"年"m"月"'), ((35, 53, 56), 'm"月"d"日"'),
        ((5,), '"¥"#,##0;"¥"-#,##0'), ((6,), '"¥"#,##0;[Red]"¥"-#,##0'), ((7,), '"¥"#,##0.00;"¥"-#,##0.00'), ((8,), '"¥"#,##0.00;[Red]"¥"-#,##0.00'),
        ((37,), "#,##0;-#,##0"), ((38,), "#,##0;[Red]-#,##0"), ((39,), "#,##0.00;-#,##0.00"), ((40,), "#,##0.00;[Red]-#,##0.00"),
    ) for number in numbers
}
_HEX = re.compile(r"[0-9A-Fa-f]{6}")


def _tree(data):
    _parse(data, lambda *args: None, lambda *args: None)  # DOCTYPE と文字コードの確認
    root = ET.fromstring(data)
    for element in root.iter():
        if isinstance(element.tag, str):
            element.tag = element.tag.rpartition("}")[2]
    return root


def _theme_colors(data):
    scheme = _tree(data).find(".//clrScheme")
    colors = []
    for element in scheme if scheme is not None else ():
        color = element[0].get("lastClr") or element[0].get("val") or ""
        colors.append(color if _HEX.fullmatch(color) else "000000")
    if len(colors) < 12:
        return _THEME
    # ファイル内は 濃1 淡1 濃2 淡2 の順、番号は 淡1 濃1 淡2 濃2 の順
    return [colors[1], colors[0], colors[3], colors[2], *colors[4:12]]


class _Look:
    def __init__(self, styles, theme):
        self.theme = _theme_colors(theme) if theme else _THEME
        root = _tree(styles)
        custom = [(element.get("rgb") or "")[-6:] for element in root.findall("./colors/indexedColors/rgbColor")]
        self.indexed = custom + _INDEXED[len(custom):]
        fonts = [self.font(element) for element in root.findall("./fonts/font")]
        fills = [self.fill(element) for element in root.findall("./fills/fill")]
        borders = [self.border(element) for element in root.findall("./borders/border")]
        formats = {**_JAPANESE_FORMATS, **{int(element.get("numFmtId")): element.get("formatCode") for element in root.findall("./numFmts/numFmt")}}
        pick = lambda items, index: items[int(index)] if 0 <= int(index) < len(items) else {}
        self.styles = []
        for xf in root.findall("./cellXfs/xf"):
            look = {**pick(fonts, xf.get("fontId", 0)), **pick(fills, xf.get("fillId", 0)), **pick(borders, xf.get("borderId", 0))}
            number = int(xf.get("numFmtId", 0))
            look["z"] = formats.get(number, number)  # 標準の番号は画面側で書式に直す
            alignment = xf.find("alignment")
            if alignment is not None:
                horizontal = {"left": "left", "right": "right", "center": "center", "centerContinuous": "center", "distributed": "center"}.get(alignment.get("horizontal"))
                vertical = {"top": "top", "center": "middle", "distributed": "middle"}.get(alignment.get("vertical"))
                look.update({key: value for key, value in (("align", horizontal), ("valign", vertical)) if value})
                if alignment.get("wrapText") in ("1", "true"):
                    look["wrap"] = True
                if alignment.get("indent", "0").isdigit() and int(alignment.get("indent", "0")):
                    look["indent"] = min(int(alignment.get("indent")), 30)
            self.styles.append(look)

    def color(self, element):
        if element is None:
            return None
        base = None
        if _HEX.fullmatch((element.get("rgb") or "")[-6:]):
            base = element.get("rgb")[-6:]
        elif (element.get("theme") or "").isdigit() and int(element.get("theme")) < len(self.theme):
            base = self.theme[int(element.get("theme"))]
        elif (element.get("indexed") or "").isdigit() and int(element.get("indexed")) < len(self.indexed):
            base = self.indexed[int(element.get("indexed"))]
        if not base or not _HEX.fullmatch(base):
            return None
        try:
            tint = max(-1.0, min(1.0, float(element.get("tint", 0))))
        except ValueError:
            tint = 0
        if tint:
            hue, light, saturation = colorsys.rgb_to_hls(*(int(base[i:i + 2], 16) / 255 for i in (0, 2, 4)))
            light = light * (1 + tint) if tint < 0 else light * (1 - tint) + tint
            base = "".join(f"{round(part * 255):02X}" for part in colorsys.hls_to_rgb(hue, light, saturation))
        return "#" + base.upper()

    def font(self, element):
        on = lambda name: element.find(name) is not None and element.find(name).get("val", "1") not in ("0", "false", "none")
        look = {key: True for key, name in (("bold", "b"), ("italic", "i"), ("underline", "u"), ("strike", "strike")) if on(name)}
        color = self.color(element.find("color"))
        if color and color != "#000000":
            look["color"] = color
        size, name = element.find("sz"), element.find("name")
        try:
            look["size"] = max(1.0, min(409.0, float(size.get("val")))) if size is not None else 11
        except (TypeError, ValueError):
            look["size"] = 11
        if name is not None and name.get("val"):
            look["font"] = name.get("val")
        return look

    def fill(self, element):
        pattern = element.find("patternFill")
        if pattern is None:
            color = self.color(element.find("./gradientFill/stop/color"))
        elif pattern.get("patternType", "none") == "none":
            color = None
        elif pattern.get("patternType") == "solid":
            color = self.color(pattern.find("fgColor"))
        else:
            color = self.color(pattern.find("bgColor")) or "#E0E0E0"
        return {"fill": color} if color else {}

    def border(self, element):
        look = {}
        for side in ("left", "right", "top", "bottom"):
            part = element.find(side)
            if part is not None and part.get("style") in _BORDERS:
                look[side] = f"{_BORDERS[part.get('style')]} {self.color(part.find('color')) or '#000000'}"
        return look


class _Enough(Exception):
    pass


def _sheet_look(data):
    """Style numbers, sizes and hidden parts of the visible area of one sheet."""
    result = {"cells": {}, "rows": {}, "cols": [], "grid": True}
    path, state = [], {"row": 0, "column": 0}
    hidden = lambda attrs: attrs.get("hidden") in ("1", "true")

    def start(parser, name, attrs):
        local, parent = _local(name), path[-1] if path else None
        path.append(local)
        if local == "c" and parent == "row":
            state["column"] = _position(attrs["r"])[1] if "r" in attrs else state["column"] + 1
            if state["column"] <= VIEW_COLS:
                # 書式 0 も、列や行の書式より優先されるので残す
                result["cells"].setdefault(state["row"] - 1, []).append([state["column"] - 1, int(attrs.get("s", 0))])
        elif local == "row" and parent == "sheetData":
            state["row"], state["column"] = int(attrs.get("r", state["row"] + 1)), 0
            if state["row"] > VIEW_ROWS:
                raise _Enough
            row = {}
            if "ht" in attrs:
                row["height"] = float(attrs["ht"])
            if hidden(attrs):
                row["hidden"] = True
            if attrs.get("customFormat") in ("1", "true"):
                row["s"] = int(attrs.get("s", 0))
            if row:
                result["rows"][state["row"] - 1] = row
        elif local == "col" and parent == "cols" and int(attrs["min"]) <= VIEW_COLS:
            column = {"min": int(attrs["min"]) - 1, "max": min(int(attrs["max"]), VIEW_COLS) - 1, "s": int(attrs.get("style", 0))}
            if "width" in attrs:
                column["width"] = float(attrs["width"])
            if hidden(attrs):
                column["hidden"] = True
            result["cols"].append(column)
        elif local == "sheetFormatPr":
            for key, name in (("width", "defaultColWidth"), ("height", "defaultRowHeight")):
                if name in attrs:
                    result[key] = float(attrs[name])
        elif local == "sheetView" and attrs.get("showGridLines") in ("0", "false"):
            result["grid"] = False

    def end(parser, name):
        path.pop()

    try:
        _parse(data, start, end)
    except _Enough:
        pass
    return result


def read_look(path):
    """Colours, borders and sizes for the editor screen."""
    with _Package(path) as package:
        workbook = package.workbook
        read = lambda kind: next((package.read(name) for name in package.related(workbook, kind) if name in package.names), None)
        styles = read("styles")
        try:
            return {
                "styles": _Look(styles, read("theme")).styles if styles else [],
                "sheets": {name: _sheet_look(package.read(part)) for name, part in package.sheets().items()},
            }
        except (ET.ParseError, KeyError, IndexError, ValueError) as exc:
            if isinstance(exc, XlsxError):
                raise
            raise XlsxError("書式を読み取れませんでした。")
