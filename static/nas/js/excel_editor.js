/* Excel 編集画面。値の読み込みは SheetJS (XLSX)、計算は formula.js (NasFormula) を使う。
   書式はサーバーから受け取り、保存では変えたセルだけを送る (app_NAS/xlsx.py)。 */
(() => {
  "use strict";
  const F = NasFormula;
  const $ = id => document.getElementById(id);
  const config = JSON.parse($("editorConfig").textContent);
  const input = $("formula-input"), grid = $("grid-wrap");
  const MAX_ROWS = 1000, MAX_COLS = 100;
  const ERROR_CODES = {"#NULL!": 0, "#DIV/0!": 7, "#VALUE!": 15, "#REF!": 23, "#NAME?": 29, "#NUM!": 36, "#N/A": 42};

  let workbook, sheetName, version = config.version, look = {styles: [], sheets: {}};
  let selected = {r: 0, c: 0}, original = "";

  const address = (r, c) => F.colName(c) + (r + 1);
  const sheet = () => workbook.Sheets[sheetName];
  const cellOf = (ws, r, c) => ws[address(r, c)];
  function status(message, isError = false) { $("status").textContent = message; $("status").classList.toggle("error", isError); }

  /* ---- セルの値と表示 ---- */
  const isDate = z => Boolean(z) && XLSX.SSF.is_date(z);
  const errorText = cell => Object.keys(ERROR_CODES).find(k => ERROR_CODES[k] === cell.v) || cell.w || "#VALUE!";
  function valueOf(cell) {
    if (!cell || cell.v === undefined || Number.isNaN(cell.v) || cell.t === "z") return null;
    return cell.t === "e" ? new F.FormulaError(errorText(cell)) : cell.v;
  }
  function display(cell) {
    const v = valueOf(cell);
    if (v === null) return "";
    if (v instanceof F.FormulaError) return v.code;
    if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
    if (typeof v === "string") return v;
    const z = cell.z === "m/d/yy" ? "yyyy/m/d" : cell.z;
    try { return XLSX.SSF.format(F.japaneseFormat(z || "General", v), v); } catch (e) { return cell.w ?? String(v); }
  }
  /** 数式バーに出す文字。そのまま確定すると同じ値に戻る形にする */
  function editText(cell) {
    if (!cell) return "";
    if (cell.f !== undefined) return "=" + F.toDisplay(cell.f);
    const v = valueOf(cell);
    if (v === null) return "";
    if (typeof v === "string") return /^[='＝]/.test(v) || /^(true|false)$/i.test(v) || F.parseNumber(v) !== null ? "'" + v : v;
    if (typeof v !== "number") return display(cell);
    if (isDate(cell.z) && v >= 1) return XLSX.SSF.format(v % 1 ? "yyyy/m/d h:mm:ss" : "yyyy/m/d", v);
    if (cell.z && cell.z.endsWith("%")) return Number((v * 100).toPrecision(15)) + "%";
    return String(v);
  }

  /* ---- 書式 ---- */
  const cellStyles = new Map(); // シート名 -> Map("行,列" -> 書式番号)
  const layout = () => look.sheets[sheetName] || {rows: {}, cols: [], grid: true};
  const columnAt = c => layout().cols.find(col => col.min <= c && c <= col.max);
  function styleAt(r, c) {
    const index = cellStyles.get(sheetName)?.get(`${r},${c}`) ?? layout().rows[r]?.s ?? columnAt(c)?.s ?? 0;
    return look.styles[index] || {};
  }
  const formatCode = z => typeof z === "number" ? XLSX.SSF.get_table()[z] || "General" : z;
  const formatAt = (r, c) => formatCode(styleAt(r, c).z);
  /** 「[赤]」のように、表示形式の中で決められた文字色 */
  const FORMAT_COLORS = {red: "#FF0000", 赤: "#FF0000", blue: "#0000FF", 青: "#0000FF", green: "#00FF00", 緑: "#00FF00", black: "#000000", 黒: "#000000",
    white: "#FFFFFF", 白: "#FFFFFF", yellow: "#FFFF00", 黄: "#FFFF00", magenta: "#FF00FF", 紫: "#FF00FF", cyan: "#00FFFF", 水: "#00FFFF"};
  function formatColor(cell) {
    if (cell?.t !== "n" || !cell.z?.includes("[")) return "";
    const parts = cell.z.split(";"), part = parts[cell.v < 0 ? 1 : cell.v === 0 ? 2 : 0] ?? parts[0];
    return FORMAT_COLORS[part.match(/\[([a-z]+|[赤青緑黒白黄紫水])\]/i)?.[1].toLowerCase()] || "";
  }

  /* ---- 変更の記録 ---- */
  const changed = new Map();   // シート名 -> 変えたセルの番地
  const savedResults = new Map(); // "シート名!番地" -> ファイルにある数式の結果
  const savedFormats = new Map(); // "シート名!番地" -> ファイルにある表示形式
  const resultKey = cell => `${cell.t}|${valueOf(cell) === null ? "" : cell.v}`;
  const isDirty = () => [...changed.values()].some(refs => refs.size);
  function valueFields(cell) {
    const v = valueOf(cell);
    if (v === null) return {};
    if (v instanceof F.FormulaError) return {t: "e", v: v.code};
    return {t: typeof v === "number" ? "n" : typeof v === "boolean" ? "b" : "s", v};
  }
  /** サーバーに送る内容と、保存できたあとに記録を進める関数を作る */
  function collect(merge) {
    const sheets = {}, after = [];
    for (const name of workbook.SheetNames) {
      const ws = workbook.Sheets[name], refs = changed.get(name), edits = [], formulas = [];
      for (const ref of refs) {
        const cell = ws[ref], key = `${name}!${ref}`, edit = {ref, ...valueFields(cell)};
        if (isFormula(cell)) edit.f = cell.f;
        if (cell?.z && cell.z !== (savedFormats.get(key) || "General")) edit.z = cell.z;
        edits.push(edit);
        after.push(() => { if (ws[ref] === cell) refs.delete(ref); if (edit.z) savedFormats.set(key, edit.z); });
      }
      // 別の場所で保存された内容に書き込むときは、古い値で計算した結果を送らない
      if (!merge) for (const ref of Object.keys(ws)) {
        const cell = ws[ref];
        if (ref[0] === "!" || !isFormula(cell)) continue;
        const key = `${name}!${ref}`, result = resultKey(cell);
        const same = savedResults.get(key) === result;
        if (!refs.has(ref) && (!same || refs.size)) formulas.push({ref, f: cell.f, ...(same ? {keep: true} : valueFields(cell))});
        after.push(() => savedResults.set(key, result));
      }
      if (edits.length || formulas.length) sheets[name] = {edits, formulas};
    }
    return {sheets, done: () => after.forEach(run => run())};
  }

  /* ---- 再計算 ---- */
  const bounds = name => { const ref = workbook.Sheets[name]["!ref"]; return ref ? XLSX.utils.decode_range(ref).e : {r: 0, c: 0}; };
  const isFormula = cell => cell && cell.f !== undefined;
  const parsed = new Map();
  function parse(source) {
    if (!parsed.has(source)) parsed.set(source, F.parse(source));
    return parsed.get(source);
  }
  function store(cell, v) {
    delete cell.w;
    if (v instanceof F.FormulaError) { cell.t = "e"; cell.v = ERROR_CODES[v.code] ?? 15; }
    else { cell.t = typeof v === "number" ? "n" : typeof v === "boolean" ? "b" : "s"; cell.v = v; }
  }
  /** すべての数式を計算し直す。対応できない数式は、Excel が保存した値を残す */
  function recalculate() {
    const done = new Set(), visiting = new Set(), kept = [], cycles = [];
    const ends = new Map(workbook.SheetNames.map(name => [name, bounds(name)]));
    const host = {
      bounds: name => ends.get(name),
      sheet: name => workbook.SheetNames.find(n => n.toLowerCase() === name.toLowerCase()) ?? null,
      name(name, current) {
        const names = workbook.Workbook?.Names || [];
        const same = names.filter(n => n.Name.toLowerCase() === name.toLowerCase());
        return (same.find(n => n.Sheet === workbook.SheetNames.indexOf(current)) || same.find(n => n.Sheet == null))?.Ref ?? null;
      },
      isSubtotal: (name, r, c) => /^\s*SUBTOTAL\(/i.test(cellOf(workbook.Sheets[name], r, c)?.f || ""),
      format(format, v) { try { return XLSX.SSF.format(F.japaneseFormat(format, v), v); } catch (e) { throw new F.Unsupported("TEXT"); } },
      cell(name, r, c) {
        const cell = cellOf(workbook.Sheets[name], r, c);
        if (isFormula(cell)) compute(name, r, c, cell);
        if (isFormula(cell) && valueOf(cell) === null) throw new F.Unsupported("値のない数式");
        return valueOf(cell);
      },
    };
    function compute(name, r, c, cell) {
      const key = `${name}!${r},${c}`;
      if (done.has(key)) return;
      if (visiting.has(key)) throw new F.Cycle(key);
      visiting.add(key);
      try {
        if (cell.F) throw new F.Unsupported("配列数式");
        store(cell, F.evaluate(parse(cell.f), {host, sheet: name, row: r, col: c}));
      } catch (e) {
        if (e instanceof F.FormulaError) store(cell, e);
        else if (e instanceof F.Cycle) cycles.push(key);
        else if (e instanceof F.Unsupported || e instanceof F.ParseError || e instanceof RangeError) kept.push(key);
        else throw e;
      } finally { visiting.delete(key); done.add(key); }
    }
    for (const name of workbook.SheetNames) {
      const ws = workbook.Sheets[name];
      // 上の行から計算すると、長い累計の列でも呼び出しが深くならない
      Object.keys(ws).filter(k => k[0] !== "!" && isFormula(ws[k])).map(k => XLSX.utils.decode_cell(k))
        .sort((a, b) => a.r - b.r || a.c - b.c).forEach(({r, c}) => compute(name, r, c, cellOf(ws, r, c)));
    }
    return {kept: kept.length, cycles: cycles.length};
  }
  function report(result, message) {
    status(message + (result.kept ? `　計算できない数式が ${result.kept} 個あり、Excelで保存された値のままです。` : "")
      + (result.cycles ? `　循環参照の数式が ${result.cycles} 個あります。` : ""));
  }

  /* ---- 入力 ---- */
  const DATE_FUNCTIONS = new Set(["TODAY", "DATE", "EDATE", "EOMONTH", "WORKDAY", "DATEVALUE"]);
  /** 日付を返す数式が 46375 のような数字で表示されないよう、書式を引き継ぐ */
  function dateFormat(ast) {
    if (ast.type === "call") return ast.name === "NOW" ? "yyyy/m/d h:mm" : DATE_FUNCTIONS.has(ast.name) ? "yyyy/m/d" : undefined;
    if (ast.type === "ref" && ast.sheet === null) { const z = cellOf(sheet(), ast.box[0], ast.box[1])?.z; return isDate(z) ? z : undefined; }
    if (ast.type === "bin" && (ast.op === "+" || ast.op === "-")) return dateFormat(ast.right) ? undefined : dateFormat(ast.left);
    return undefined;
  }
  /** 入力文字からセルを作る。書き間違いは Error を投げる。空なら null */
  function makeCell(text, old) {
    const cell = {};
    if (old?.z) cell.z = old.z;
    if (text === "") return cell.z ? {t: "z", z: cell.z} : null;
    const general = !cell.z || cell.z === "General";
    if (/^[=＝]/.test(text) && text.length > 1) {
      let ast;
      try { ast = F.parse(text.slice(1)); }
      catch (e) { throw e instanceof F.Unsupported ? Error("この書き方の数式には対応していません。") : e; }
      const unknown = F.unknownFunctions(ast);
      if (unknown.length) throw Error(`対応していない関数です: ${[...new Set(unknown)].join(", ")}`);
      cell.f = F.toFile(text.slice(1));
      if (general) { const z = dateFormat(ast); if (z) cell.z = z; }
      return cell;
    }
    if (text[0] === "'") return {...cell, t: "s", v: text.slice(1)};
    if (/^(true|false)$/i.test(text)) return {...cell, t: "b", v: text.toLowerCase() === "true"};
    const n = F.parseNumber(text);
    if (n === null) return {...cell, t: "s", v: text};
    if (general || isDate(cell.z) !== (F.parseDate(text) !== null || F.parseTime(text) !== null)) {
      if (F.parseDate(text) !== null) cell.z = n % 1 ? "yyyy/m/d h:mm" : "yyyy/m/d";
      else if (F.parseTime(text) !== null) cell.z = "h:mm";
      else if (text.trim().endsWith("%") && general) cell.z = /\./.test(text) ? "0.00%" : "0%";
    }
    return {...cell, t: "n", v: n};
  }
  /** edits: [{r, c, text}] をまとめて反映する。循環参照になる変更は元に戻す */
  function applyEdits(edits) {
    const ws = sheet();
    const cells = edits.map(e => ({...e, before: cellOf(ws, e.r, e.c), after: makeCell(e.text, cellOf(ws, e.r, e.c) || {z: formatAt(e.r, e.c)})}));
    if (cells.some(e => e.before?.F)) throw Error("配列数式の範囲は、この画面では変更できません。");
    for (const e of cells) {
      const key = `${sheetName}!${address(e.r, e.c)}`;
      if (!savedFormats.has(key)) savedFormats.set(key, formatAt(e.r, e.c));
    }
    const put = (e, cell) => { if (cell) ws[address(e.r, e.c)] = cell; else delete ws[address(e.r, e.c)]; };
    const before = recalculate();
    const ref = ws["!ref"], end = ref ? XLSX.utils.decode_range(ref).e : {r: 0, c: 0};
    cells.forEach(e => { put(e, e.after); end.r = Math.max(end.r, e.r); end.c = Math.max(end.c, e.c); });
    ws["!ref"] = XLSX.utils.encode_range({s: {r: 0, c: 0}, e: end});
    const result = recalculate();
    if (result.cycles > before.cycles) {
      cells.forEach(e => put(e, e.before));
      if (ref) ws["!ref"] = ref;
      recalculate();
      throw Error("自分自身を参照する数式（循環参照）になるため、取り消しました。");
    }
    cells.forEach(e => changed.get(sheetName).add(address(e.r, e.c)));
    refresh();
    report(result, "計算しました（まだ保存していません）。");
  }
  /** 数式バーの内容を確定する。書き間違いなら false */
  function commit() {
    if (!workbook || input.value === original) return true;
    try {
      applyEdits([{...selected, text: input.value}]);
      original = editText(cellOf(sheet(), selected.r, selected.c));
      input.value = original;
      return true;
    } catch (e) { status(e.message, true); return false; }
  }
  const revert = () => { input.value = original; };

  /* ---- 表示 ---- */
  let rowCount = 0, colCount = 0;
  const tds = new Map(); // "行,列" -> td。結合セルの範囲は、どこを指しても同じ td になる
  const tdAt = (r, c) => tds.get(`${r},${c}`);
  const ROW_HEAD = 46, DEFAULT_WIDTH = 92, DEFAULT_HEIGHT = 24;
  // Excel の列幅は文字数、行の高さはポイント
  const columnWidth = c => { const width = columnAt(c)?.width ?? layout().width; return width ? Math.round(width * 7 + 5) : DEFAULT_WIDTH; };
  const rowHeight = r => { const height = layout().rows[r]?.height ?? layout().height; return height ? Math.round(height * 4 / 3) : DEFAULT_HEIGHT; };

  function paint(td, r, c, lastR, lastC) {
    const style = styleAt(r, c), css = td.style;
    if (style.fill) { css.backgroundColor = style.fill; css.borderColor = "transparent"; }
    css.fontSize = `${style.size || 11}pt`;
    if (style.font) css.fontFamily = `${JSON.stringify(style.font)}, system-ui, sans-serif`;
    if (style.bold) css.fontWeight = "700";
    if (style.italic) css.fontStyle = "italic";
    if (style.underline || style.strike) css.textDecoration = [style.underline && "underline", style.strike && "line-through"].filter(Boolean).join(" ");
    if (style.align) css.textAlign = style.align;
    if (style.valign) css.verticalAlign = style.valign;
    if (style.indent) css[style.align === "right" ? "paddingRight" : "paddingLeft"] = `${4 + style.indent * 9}px`;
    if (style.wrap) td.classList.add("wrap");
    // 境目の罫線は、隣り合うどちらのセルに付いていても表示する
    const right = styleAt(r, lastC).right || styleAt(r, lastC + 1).left, bottom = styleAt(lastR, c).bottom || styleAt(lastR + 1, c).top;
    if (right) css.borderRight = right;
    if (bottom) css.borderBottom = bottom;
    if (c === 0 && style.left) css.borderLeft = style.left;
    if (r === 0 && style.top) css.borderTop = style.top;
  }
  function render() {
    const end = bounds(sheetName), merges = sheet()["!merges"] || [];
    rowCount = Math.min(Math.max(end.r + 21, 50), MAX_ROWS); colCount = Math.min(Math.max(end.c + 4, 15), MAX_COLS);
    const visible = (count, hidden) => Array.from({length: count}, (_, i) => i).filter(i => !hidden(i));
    const rows = visible(rowCount, r => layout().rows[r]?.hidden), cols = visible(colCount, c => columnAt(c)?.hidden);
    const table = document.createElement("table"), widths = document.createElement("colgroup");
    table.classList.toggle("plain", !layout().grid);
    let total = ROW_HEAD;
    for (const width of [ROW_HEAD, ...cols.map(columnWidth)]) { const col = document.createElement("col"); col.style.width = `${width}px`; widths.append(col); total += width; }
    table.style.width = `${total - ROW_HEAD}px`;
    table.append(widths);
    const head = table.createTHead().insertRow(), body = table.createTBody();
    head.append(document.createElement("th"));
    for (const c of cols) { const th = document.createElement("th"); th.textContent = F.colName(c); head.append(th); }
    tds.clear();
    const merged = new Map();
    for (const m of merges) for (let r = m.s.r; r <= Math.min(m.e.r, rowCount - 1); r++) for (let c = m.s.c; c <= Math.min(m.e.c, colCount - 1); c++) merged.set(`${r},${c}`, m);
    for (const r of rows) {
      const tr = body.insertRow(), th = document.createElement("th");
      tr.style.height = `${rowHeight(r)}px`;
      th.textContent = r + 1; th.className = "rowhead"; tr.append(th);
      for (const c of cols) {
        if (tds.has(`${r},${c}`)) continue;
        const td = tr.insertCell(), m = merged.get(`${r},${c}`), start = m ? m.s : {r, c};
        td.tabIndex = -1; td.dataset.r = start.r; td.dataset.c = start.c;
        tds.set(`${r},${c}`, td);
        if (m) {
          const inRows = rows.filter(i => i >= r && i <= m.e.r), inCols = cols.filter(i => i >= c && i <= m.e.c);
          td.rowSpan = inRows.length; td.colSpan = inCols.length;
          for (const i of inRows) for (const j of inCols) tds.set(`${i},${j}`, td);
          tds.set(`${start.r},${start.c}`, td);
        }
        paint(td, start.r, start.c, m ? m.e.r : r, m ? m.e.c : c);
      }
    }
    grid.replaceChildren(table);
    refresh();
    $("truncated").hidden = end.r < MAX_ROWS && end.c < MAX_COLS;
  }
  function refresh() {
    const ws = sheet();
    for (const td of new Set(tds.values())) {
      const r = Number(td.dataset.r), c = Number(td.dataset.c), cell = cellOf(ws, r, c), text = display(cell), style = styleAt(r, c);
      if (td.textContent !== text) td.textContent = text;
      const isText = !cell || cell.t === "s" || cell.t === "z";
      td.classList.toggle("number", !isText && cell.t === "n");
      td.classList.toggle("center", !isText && cell.t !== "n");
      // 長い文字は、右隣が空いていれば Excel と同じようにはみ出して見せる
      td.classList.toggle("spill", Boolean(text) && isText && !style.wrap && (!style.align || style.align === "left") && td.colSpan === 1 && display(cellOf(ws, r, c + 1)) === "");
      td.style.color = formatColor(cell) || style.color || "";
    }
  }
  function select(r, c, focus = true) {
    const td = tdAt(r, c);
    if (!td) return;
    r = Number(td.dataset.r); c = Number(td.dataset.c);
    grid.querySelector(".selected")?.classList.remove("selected");
    td.classList.add("selected");
    selected = {r, c};
    const cell = cellOf(sheet(), r, c);
    $("cell-address").textContent = address(r, c);
    $("cell-kind").textContent = isFormula(cell) ? "数式" : "値";
    original = editText(cell);
    input.value = original;
    $("hint").textContent = "";
    if (focus) { td.focus({preventScroll: true}); td.scrollIntoView({block: "nearest", inline: "nearest"}); }
  }
  function edit(text) {
    input.focus();
    if (text !== undefined) input.value = text;
    input.setSelectionRange(input.value.length, input.value.length);
  }
  /** 隣のセルへ移る。非表示の行・列と、結合セルの残りは飛ばす */
  function move(dr, dc) {
    const current = tdAt(selected.r, selected.c);
    let {r, c} = selected;
    do { r += dr; c += dc; } while (r >= 0 && c >= 0 && r < rowCount && c < colCount && (!tdAt(r, c) || tdAt(r, c) === current));
    if (tdAt(r, c)) select(r, c); else select(selected.r, selected.c);
  }

  /* ---- 操作 ---- */
  grid.addEventListener("mousedown", e => {
    const td = e.target.closest("td");
    if (!td) return;
    e.preventDefault();
    const r = Number(td.dataset.r), c = Number(td.dataset.c), caret = input.selectionStart;
    // 数式の入力中は、クリックしたセルの番地を差し込む
    if (document.activeElement === input && /^[=＝]/.test(input.value) && /[=＝(,+\-*\/^&<>:]\s*$/.test(input.value.slice(0, caret))) {
      input.setRangeText(address(r, c), caret, input.selectionEnd, "end");
      return;
    }
    if (document.activeElement === input && !commit()) return;
    select(r, c);
  });
  grid.addEventListener("dblclick", e => { if (e.target.closest("td")) edit(); });
  grid.addEventListener("keydown", e => {
    const arrows = {ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1]}[e.key];
    if (arrows) { e.preventDefault(); move(...arrows); }
    else if (e.key === "Tab") { e.preventDefault(); move(0, e.shiftKey ? -1 : 1); }
    else if (e.key === "Enter" || e.key === "F2") { e.preventDefault(); edit(); }
    else if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); input.value = ""; commit(); }
    else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); edit(e.key); suggest(); }
  });
  grid.addEventListener("copy", e => { e.preventDefault(); e.clipboardData.setData("text/plain", display(cellOf(sheet(), selected.r, selected.c))); });
  grid.addEventListener("paste", e => {
    e.preventDefault();
    const lines = e.clipboardData.getData("text/plain").replace(/\r?\n$/, "").split(/\r?\n/);
    const edits = lines.flatMap((line, i) => line.split("\t").map((text, j) => ({r: selected.r + i, c: selected.c + j, text})));
    try { applyEdits(edits); render(); select(selected.r, selected.c); } catch (error) { status(error.message, true); }
  });
  input.addEventListener("keydown", e => {
    if (e.isComposing) return;
    if (e.key === "Enter") { e.preventDefault(); if (commit()) move(1, 0); }
    else if (e.key === "Tab") { e.preventDefault(); if (commit()) move(0, e.shiftKey ? -1 : 1); }
    else if (e.key === "Escape") { e.preventDefault(); revert(); select(selected.r, selected.c); }
  });
  input.addEventListener("blur", () => { if (!commit()) revert(); });
  /** 入力中の関数名の候補を出す */
  function suggest() {
    const m = /^[=＝]/.test(input.value) && input.value.slice(0, input.selectionStart).match(/(?:^|[^A-Za-z0-9.])([A-Za-z][A-Za-z0-9.]*)$/);
    const names = m ? F.functionNames.filter(n => n.startsWith(m[1].toUpperCase())).slice(0, 10) : [];
    $("hint").textContent = names.length ? "関数の候補: " + names.join("  ") : "";
  }
  input.addEventListener("input", suggest);
  $("sheet").addEventListener("change", () => { sheetName = $("sheet").value; render(); select(0, 0, false); });
  window.addEventListener("beforeunload", e => { if (isDirty()) e.preventDefault(); });

  /* ---- 読み込みと保存 ---- */
  async function save(merge = false) {
    if (!workbook || !commit()) return;
    if (!isDirty()) { status("変更はありません。"); return; }
    const button = $("save");
    button.disabled = true;
    status("保存中…");
    try {
      const {sheets, done} = collect(merge), data = new FormData();
      data.append("changes", new Blob([JSON.stringify(sheets)], {type: "application/json"}), "changes.json");
      data.append("version", version);
      if (merge) data.append("merge", "1");
      const response = await fetch(config.saveUrl, {method: "POST", body: data, headers: {"X-CSRFToken": config.csrf}});
      const result = await response.json().catch(() => ({error: "保存できませんでした。ログインし直してください。"}));
      if (result.conflict) {
        status(result.error + " まだ保存していません。", true);
        if (confirm(result.error + "\n\nこの画面で変えたセルだけを、新しい方のファイルに書き込みますか？\n（同じセルは、この画面の内容になります。行や列が増減していると、位置がずれることがあります）")) await save(true);
        return;
      }
      if (!result.ok) throw Error(result.error);
      version = result.version;
      done();
      if (merge) { changed.forEach(refs => refs.clear()); location.reload(); return; }
      status("保存しました。");
    } catch (e) { status(e.message || "保存に失敗しました。", true); }
    finally { button.disabled = false; }
  }
  $("save").addEventListener("click", () => save());
  document.addEventListener("keydown", e => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") { e.preventDefault(); save(); } });

  (async function load() {
    try {
      const [response, lookResult] = await Promise.all([fetch(config.contentUrl), fetch(config.lookUrl).then(r => r.json()).catch(() => ({}))]);
      if (!response.ok) throw Error("ファイルを読み込めませんでした。");
      workbook = XLSX.read(await response.arrayBuffer(), {type: "array", cellNF: true, cellStyles: true, xlfn: true, sheetStubs: true});
      $("sheet").append(...workbook.SheetNames.map(name => new Option(name, name)));
      if (lookResult.ok) look = lookResult;
      for (const name of workbook.SheetNames) {
        const ws = workbook.Sheets[name], styles = new Map();
        changed.set(name, new Set());
        cellStyles.set(name, styles);
        for (const [r, cells] of Object.entries(look.sheets[name]?.cells || {})) for (const [c, s] of cells) styles.set(`${r},${c}`, s);
        sheetName = name;
        for (const ref of Object.keys(ws)) {
          if (ref[0] === "!") continue;
          const {r, c} = XLSX.utils.decode_cell(ref);
          if (lookResult.ok && styles.has(`${r},${c}`)) ws[ref].z = formatAt(r, c);
          if (ws[ref].z) savedFormats.set(`${name}!${ref}`, ws[ref].z);
          if (isFormula(ws[ref])) savedResults.set(`${name}!${ref}`, resultKey(ws[ref]));
        }
      }
      sheetName = workbook.SheetNames[0];
      const formulas = workbook.SheetNames.flatMap(name => Object.entries(workbook.Sheets[name]).filter(([k, cell]) => k[0] !== "!" && isFormula(cell)).map(([, cell]) => cell));
      // 値が入っていない数式や、今日の日付を使う数式があるときだけ、開いた時点で計算する
      const stale = formulas.some(cell => valueOf(cell) === null || cell.v === "" || /\b(TODAY|NOW)\(/i.test(cell.f)) || workbook.Workbook?.CalcPr?.fullCalcOnLoad;
      const result = stale ? recalculate() : {kept: 0, cycles: 0};
      render();
      select(0, 0);
      report(result, "読み込みました。セルを選んで入力できます。" + (lookResult.ok ? "" : "　色や罫線は表示できませんでした。"));
    } catch (e) { grid.textContent = e.message || "読み込みに失敗しました。"; }
  })();
})();
