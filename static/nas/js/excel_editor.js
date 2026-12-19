/* Excel 編集画面。ファイルの読み書きは SheetJS (XLSX)、計算は formula.js (NasFormula) を使う。 */
(() => {
  "use strict";
  const F = NasFormula;
  const $ = id => document.getElementById(id);
  const config = JSON.parse($("editorConfig").textContent);
  const input = $("formula-input"), grid = $("grid-wrap");
  const MAX_ROWS = 1000, MAX_COLS = 100;
  const ERROR_CODES = {"#NULL!": 0, "#DIV/0!": 7, "#VALUE!": 15, "#REF!": 23, "#NAME?": 29, "#NUM!": 36, "#N/A": 42};

  let workbook, sheetName, version = config.version, dirty = false;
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
    if (text === "") return null;
    const cell = {};
    if (old?.z) cell.z = old.z;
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
    const cells = edits.map(e => ({...e, before: cellOf(ws, e.r, e.c), after: makeCell(e.text, cellOf(ws, e.r, e.c))}));
    if (cells.some(e => e.before?.F)) throw Error("配列数式の範囲は、この画面では変更できません。");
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
    dirty = true;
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
  function render() {
    const end = bounds(sheetName);
    const rows = Math.min(Math.max(end.r + 21, 50), MAX_ROWS), cols = Math.min(Math.max(end.c + 4, 15), MAX_COLS);
    const table = document.createElement("table"), head = table.createTHead().insertRow(), body = table.createTBody();
    head.append(document.createElement("th"));
    for (let c = 0; c < cols; c++) { const th = document.createElement("th"); th.textContent = F.colName(c); head.append(th); }
    for (let r = 0; r < rows; r++) {
      const tr = body.insertRow(), th = document.createElement("th");
      th.textContent = r + 1; th.className = "rowhead"; tr.append(th);
      for (let c = 0; c < cols; c++) { const td = tr.insertCell(); td.tabIndex = -1; td.dataset.r = r; td.dataset.c = c; }
    }
    grid.replaceChildren(table);
    refresh();
    $("truncated").hidden = end.r < MAX_ROWS && end.c < MAX_COLS;
  }
  const tdAt = (r, c) => grid.querySelector("tbody")?.rows[r]?.cells[c + 1];
  function refresh() {
    const ws = sheet();
    for (const td of grid.querySelectorAll("td")) {
      const cell = cellOf(ws, Number(td.dataset.r), Number(td.dataset.c)), text = display(cell);
      if (td.textContent !== text) td.textContent = text;
      td.className = !cell || cell.t === "s" || cell.t === "z" ? "" : cell.t === "n" ? "number" : "center";
    }
  }
  function select(r, c, focus = true) {
    const td = tdAt(r, c);
    if (!td) return;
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
  const move = (dr, dc) => select(Math.max(0, selected.r + dr), Math.max(0, selected.c + dc));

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
  window.addEventListener("beforeunload", e => { if (dirty) e.preventDefault(); });

  /* ---- 読み込みと保存 ---- */
  async function save(overwrite = false) {
    if (!workbook || !commit()) return;
    const button = $("save");
    button.disabled = true;
    status("保存中…");
    try {
      const data = new FormData();
      data.append("workbook", new Blob([XLSX.write(workbook, {bookType: "xlsx", type: "array"})]), "edited.xlsx");
      data.append("version", version);
      if (overwrite) data.append("overwrite", "1");
      const response = await fetch(config.saveUrl, {method: "POST", body: data, headers: {"X-CSRFToken": config.csrf}});
      const result = await response.json().catch(() => ({error: "保存できませんでした。ログインし直してください。"}));
      if (result.conflict) {
        status(result.error + " まだ保存していません。", true);
        if (confirm(result.error + "\n\nこの画面の内容で上書きしますか？\n（上書きすると、あとから保存された変更は消えます）")) await save(true);
        return;
      }
      if (!result.ok) throw Error(result.error);
      version = result.version;
      dirty = false;
      status("保存しました。");
    } catch (e) { status(e.message || "保存に失敗しました。", true); }
    finally { button.disabled = false; }
  }
  $("save").addEventListener("click", () => save());
  document.addEventListener("keydown", e => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") { e.preventDefault(); save(); } });

  (async function load() {
    try {
      const response = await fetch(config.contentUrl);
      if (!response.ok) throw Error("ファイルを読み込めませんでした。");
      workbook = XLSX.read(await response.arrayBuffer(), {type: "array", cellNF: true, cellStyles: true, xlfn: true, sheetStubs: true});
      $("sheet").append(...workbook.SheetNames.map(name => new Option(name, name)));
      sheetName = workbook.SheetNames[0];
      const formulas = workbook.SheetNames.flatMap(name => Object.entries(workbook.Sheets[name]).filter(([k, cell]) => k[0] !== "!" && isFormula(cell)).map(([, cell]) => cell));
      // 値が入っていない数式や、今日の日付を使う数式があるときだけ、開いた時点で計算する
      const stale = formulas.some(cell => valueOf(cell) === null || cell.v === "" || /\b(TODAY|NOW)\(/i.test(cell.f));
      const result = stale ? recalculate() : {kept: 0, cycles: 0};
      render();
      select(0, 0);
      report(result, "読み込みました。セルを選んで入力できます。");
    } catch (e) { grid.textContent = e.message || "読み込みに失敗しました。"; }
  })();
})();
