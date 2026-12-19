/* Excel 編集画面。値の読み込みは SheetJS (XLSX)、計算は formula.js (NasFormula) を使う。
   書式はサーバーから受け取り、保存では変えたセルだけを送る (app_NAS/xlsx.py)。 */
(() => {
  "use strict";
  const F = NasFormula;
  const $ = id => document.getElementById(id);
  const config = JSON.parse($("editorConfig").textContent);
  const input = $("formula-input"), grid = $("grid-wrap");
  const MAX_ROWS = 1000, MAX_COLS = 100, MAX_TARGET = 20000;
  const ERROR_CODES = {"#NULL!": 0, "#DIV/0!": 7, "#VALUE!": 15, "#REF!": 23, "#NAME?": 29, "#NUM!": 36, "#N/A": 42};

  let workbook, sheetName, version = config.version, look = {styles: [], sheets: {}};
  let selected = {r: 0, c: 0}, original = "", leaving = false;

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
  const overrides = new Map();  // シート名 -> Map("行,列" -> この画面で変えた書式)
  const savedLooks = new Map(); // 同じ形で、ファイルに保存済みのもの
  const sizes = new Map(), savedSizes = new Map(); // シート名 -> {cols, rows}。この画面で変えた幅と高さ
  const NO_LAYOUT = {rows: {}, cols: [], grid: true};
  const layout = (name = sheetName) => look.sheets[name] || NO_LAYOUT;
  const columnAt = (c, name) => layout(name).cols.find(col => col.min <= c && c <= col.max);
  function fileStyle(r, c, name) {
    const index = cellStyles.get(name)?.get(`${r},${c}`) ?? layout(name).rows[r]?.s ?? columnAt(c, name)?.s ?? 0;
    return look.styles[index] || {};
  }
  const styleAt = (r, c, name = sheetName) => overrides.get(name)?.get(`${r},${c}`) || fileStyle(r, c, name);
  const formatCode = z => typeof z === "number" ? XLSX.SSF.get_table()[z] || "General" : z;
  const formatAt = (r, c, name) => formatCode(styleAt(r, c, name).z);
  // 列の幅は文字数、行の高さはポイント
  const COLUMN_UNIT = 7, DEFAULT_COLUMN = 13, DEFAULT_ROW = 18;
  const columnSize = c => sizes.get(sheetName).cols.get(c) ?? columnAt(c)?.width ?? layout().width ?? DEFAULT_COLUMN;
  const rowSize = r => sizes.get(sheetName).rows.get(r) ?? layout().rows[r]?.height ?? layout().height ?? DEFAULT_ROW;
  const columnWidth = c => Math.round(columnSize(c) * COLUMN_UNIT), rowHeight = r => Math.round(rowSize(r) * 4 / 3);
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
  const savedMerges = new Map(); // シート名 -> ファイルにある結合セル
  const addedSheets = new Set(); // まだファイルにないシート
  const resultKey = cell => `${cell.t}|${valueOf(cell) === null ? "" : cell.v}`;
  const isDirty = () => !leaving && Object.keys(collect(false, true).sheets).length > 0;
  const LOOK_KEYS = ["bold", "italic", "underline", "strike", "color", "size", "fill", "align", "valign", "wrap", "left", "right", "top", "bottom", "z"];
  /** ファイルにある書式からの差。なくなった設定は null */
  function lookChanges(now, before) {
    const patch = {};
    for (const k of LOOK_KEYS) {
      const read = style => k === "z" ? formatCode(style.z) || "General" : k === "size" ? style.size || 11 : style[k] || null, value = read(now);
      if (value !== read(before)) patch[k] = value;
    }
    return patch;
  }
  function valueFields(cell) {
    const v = valueOf(cell);
    if (v === null) return {};
    if (v instanceof F.FormulaError) return {t: "e", v: v.code};
    return {t: typeof v === "number" ? "n" : typeof v === "boolean" ? "b" : "s", v};
  }
  /** サーバーに送る内容と、保存できたあとに記録を進める関数を作る。quick なら数式の結果は調べない */
  function collect(merge, quick = false) {
    const sheets = {}, after = [];
    for (const name of workbook?.SheetNames || []) {
      const ws = workbook.Sheets[name], refs = changed.get(name), out = {}, groups = new Map();
      if (addedSheets.has(name)) { out.new = true; after.push(() => addedSheets.delete(name)); }
      const edits = [], formulas = [];
      for (const ref of refs) {
        const cell = ws[ref];
        edits.push({ref, ...valueFields(cell), ...(isFormula(cell) ? {f: cell.f} : {})});
        after.push(() => { if (ws[ref] === cell) refs.delete(ref); });
      }
      // 別の場所で保存された内容に書き込むときは、古い値で計算した結果を送らない
      if (!merge && !quick) for (const ref of Object.keys(ws)) {
        const cell = ws[ref];
        if (ref[0] === "!" || !isFormula(cell)) continue;
        const key = `${name}!${ref}`, result = resultKey(cell);
        const same = savedResults.get(key) === result;
        if (!refs.has(ref) && (!same || refs.size)) formulas.push({ref, f: cell.f, ...(same ? {keep: true} : valueFields(cell))});
        after.push(() => savedResults.set(key, result));
      }
      if (edits.length) out.edits = edits;
      if (formulas.length) out.formulas = formulas;
      for (const [key, now] of overrides.get(name)) {
        const [r, c] = key.split(",").map(Number), patch = lookChanges(now, savedLooks.get(name).get(key) || fileStyle(r, c, name)), id = JSON.stringify(patch);
        if (id === "{}") continue;
        if (!groups.has(id)) groups.set(id, {refs: [], look: patch});
        groups.get(id).refs.push(address(r, c));
        after.push(() => savedLooks.get(name).set(key, now));
      }
      if (groups.size) out.looks = [...groups.values()];
      for (const kind of ["cols", "rows"]) for (const [i, size] of sizes.get(name)[kind]) {
        if (savedSizes.get(name)[kind].get(i) === size) continue;
        (out[kind] ||= {})[kind === "cols" ? F.colName(i) : i + 1] = size;
        after.push(() => savedSizes.get(name)[kind].set(i, size));
      }
      const before = savedMerges.get(name), now = new Set((ws["!merges"] || []).map(m => XLSX.utils.encode_range(m)));
      const added = [...now].filter(ref => !before.has(ref)), removed = [...before].filter(ref => !now.has(ref));
      if (added.length) out.merge = added;
      if (removed.length) out.unmerge = removed;
      if (added.length || removed.length) after.push(() => savedMerges.set(name, now));
      if (Object.keys(out).length) sheets[name] = out;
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
    status(message + (result?.kept ? `　計算できない数式が ${result.kept} 個あり、Excelで保存された値のままです。` : "")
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
  /** 入力文字から {cell, z: 表示形式} を作る。書き間違いは Error を投げる。空なら cell は null */
  function makeCell(text, z) {
    if (text === "") return {cell: null, z};
    const cell = readCell(text, z);
    return {cell, z: cell.z};
  }
  function readCell(text, z) {
    const cell = z ? {z} : {};
    const general = !cell.z || cell.z === "General";
    if (/^[=＝]/.test(text) && text.length > 1) {
      let ast;
      // 閉じかっこの書き忘れは、Excel と同じように補う
      for (let missing = 0; missing < 5; missing++) {
        try { F.parse(text.slice(1)); break; } catch (e) { if (!/かっこが閉じられて/.test(e.message)) break; text += ")"; }
      }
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
    const n = cell.z === "@" ? null : F.parseNumber(text);
    if (n === null) return {...cell, t: "s", v: text};
    if (general || isDate(cell.z) !== (F.parseDate(text) !== null || F.parseTime(text) !== null)) {
      if (F.parseDate(text) !== null) cell.z = n % 1 ? "yyyy/m/d h:mm" : "yyyy/m/d";
      else if (F.parseTime(text) !== null) cell.z = "h:mm";
      else if (text.trim().endsWith("%") && general) cell.z = /\./.test(text) ? "0.00%" : "0%";
    }
    return {...cell, t: "n", v: n};
  }
  /* ---- 変更をまとめて反映する（元に戻す・やり直しもここを通る） ---- */
  const undoStack = [], redoStack = [];
  let cycleCount = null; // 直前の計算で見つかった循環参照の数
  const areaText = box => XLSX.utils.encode_range({s: {r: box.r1, c: box.c1}, e: {r: box.r2, c: box.c2}});
  /**
   * action: {sheet, cells: [{r, c, cell}], looks: [{r, c, look}], cols: [{i, size}], rows: [{i, size}], merges}
   * 反映して、元に戻すための action を返す
   */
  function perform(action, check) {
    if (action.sheet !== sheetName) showSheet(action.sheet);
    const ws = sheet(), {cells = [], looks = [], cols = [], rows = [], merges} = action, key = e => `${e.r},${e.c}`;
    if (cells.some(e => cellOf(ws, e.r, e.c)?.F)) throw Error("配列数式の範囲は、この画面では変更できません。");
    if (cells.length && check && cycleCount === null) cycleCount = recalculate().cycles;
    const inverse = {sheet: sheetName, cells: [], looks: [], cols: [], rows: []}, marked = [];
    const own = overrides.get(sheetName), refs = changed.get(sheetName);
    for (const e of looks) { inverse.looks.unshift({r: e.r, c: e.c, look: styleAt(e.r, e.c)}); own.set(key(e), e.look); }
    const end = bounds(sheetName);
    for (const e of cells) {
      const ref = address(e.r, e.c), before = ws[ref];
      inverse.cells.unshift({r: e.r, c: e.c, cell: before ? {...before} : null});
      if (e.cell) ws[ref] = {...e.cell}; else delete ws[ref];
      if (!refs.has(ref)) { refs.add(ref); marked.push(ref); }
      end.r = Math.max(end.r, e.r); end.c = Math.max(end.c, e.c);
    }
    if (cells.length) ws["!ref"] = XLSX.utils.encode_range({s: {r: 0, c: 0}, e: end});
    for (const e of [...looks, ...cells]) { const cell = cellOf(ws, e.r, e.c); if (cell) cell.z = formatAt(e.r, e.c); }
    for (const [list, kind] of [[cols, "cols"], [rows, "rows"]]) for (const {i, size} of list) {
      inverse[kind].unshift({i, size: kind === "cols" ? columnSize(i) : rowSize(i)});
      sizes.get(sheetName)[kind].set(i, size);
    }
    if (merges) { inverse.merges = ws["!merges"] || []; ws["!merges"] = merges; }
    if (cells.length) {
      const result = recalculate();
      if (check && result.cycles > cycleCount) {
        perform(inverse, false);
        marked.forEach(ref => refs.delete(ref));
        throw Error("自分自身を参照する数式（循環参照）になるため、取り消しました。");
      }
      cycleCount = result.cycles;
      inverse.result = result;
    }
    if (merges || rows.length || [...cells, ...looks].some(e => e.r >= rowCount && rowCount < MAX_ROWS || e.c >= colCount && colCount < MAX_COLS)) render();
    else {
      const near = new Set(looks.flatMap(({r, c}) => [[r, c], [r - 1, c], [r, c - 1]]).map(([r, c]) => tdAt(r, c)).filter(Boolean));
      near.forEach(paint);
      cols.forEach(({i}) => resizeColumn(i));
      refresh();
    }
    return inverse;
  }
  function run(action, message = "変更しました（まだ保存していません）。") {
    const inverse = perform({sheet: sheetName, ...action}, true);
    undoStack.push(inverse);
    if (undoStack.length > 200) undoStack.shift();
    redoStack.length = 0;
    showSelection();
    report(inverse.result || {}, message);
  }
  function stepBack(from, to, message) {
    if (!commit()) return;
    const action = from.pop();
    if (!action) { status(message + "操作はありません。"); return; }
    to.push(perform(action, false));
    const first = [...action.cells, ...action.looks][0];
    if (first) select(first.r, first.c); else showSelection();
    status(message + "操作をしました。");
  }
  const undo = () => stepBack(undoStack, redoStack, "元に戻す");
  const redo = () => stepBack(redoStack, undoStack, "やり直す");
  /** ボタンやキーの操作を実行し、できないときは理由を出す */
  function attempt(work) {
    if (!workbook || !commit()) return;
    try { work(); } catch (e) { status(e.message, true); }
    focusGrid();
  }

  /** 入力文字を、セルと表示形式の変更にする */
  function textAction(edits) {
    const cells = [], looks = [], wide = new Set();
    for (const {r, c, text} of edits) {
      const style = styleAt(r, c), z = formatAt(r, c), made = makeCell(text, z), patch = {};
      if (made.z !== z) patch.z = made.z;
      if (/\n/.test(text) && !/^[=＝]/.test(text) && !style.wrap) patch.wrap = true;
      cells.push({r, c, cell: made.cell});
      // 幅が決まっていない列の日付は、Excel の標準の幅だと ##### になるので広げておく
      if (made.cell && isDate(made.z) && !sizes.get(sheetName).cols.has(c) && !columnAt(c)?.width) wide.add(c);
      if (Object.keys(patch).length) looks.push({r, c, look: {...style, ...patch}});
    }
    return {cells, looks, cols: [...wide].map(i => ({i, size: Math.max(columnSize(i), DEFAULT_COLUMN)}))};
  }

  /* ---- 表示 ---- */
  let rowCount = 0, colCount = 0, colElements = new Map(), table = null;
  const tds = new Map(); // "行,列" -> td。結合セルの範囲は、どこを指しても同じ td になる
  const tdAt = (r, c) => tds.get(`${r},${c}`);
  const ROW_HEAD = 46;

  function paint(td) {
    const [r, c, lastR, lastC] = td.area, style = styleAt(r, c), css = td.style;
    css.cssText = "";
    if (style.fill) { css.backgroundColor = style.fill; css.borderColor = "transparent"; }
    css.fontSize = `${style.size || 11}pt`;
    if (style.font) css.fontFamily = `${JSON.stringify(style.font)}, system-ui, sans-serif`;
    if (style.bold) css.fontWeight = "700";
    if (style.italic) css.fontStyle = "italic";
    if (style.underline || style.strike) css.textDecoration = [style.underline && "underline", style.strike && "line-through"].filter(Boolean).join(" ");
    if (style.align) css.textAlign = style.align;
    if (style.valign) css.verticalAlign = style.valign;
    if (style.indent) css[style.align === "right" ? "paddingRight" : "paddingLeft"] = `${4 + style.indent * 9}px`;
    td.classList.toggle("wrap", Boolean(style.wrap));
    // 境目の罫線は、隣り合うどちらのセルに付いていても表示する
    const right = styleAt(r, lastC).right || styleAt(r, lastC + 1).left, bottom = styleAt(lastR, c).bottom || styleAt(lastR + 1, c).top;
    if (right) css.borderRight = right;
    if (bottom) css.borderBottom = bottom;
    if (c === 0 && style.left) css.borderLeft = style.left;
    if (r === 0 && style.top) css.borderTop = style.top;
  }
  function header(kind, i) {
    const th = document.createElement("th"), handle = document.createElement("span");
    th.textContent = kind === "col" ? F.colName(i) : i + 1;
    th.dataset[kind] = i;
    handle.className = `${kind}-handle`;
    handle.title = "ドラッグで大きさを変更、ダブルクリックで自動調整";
    th.append(handle);
    return th;
  }
  function tableWidth() { table.style.width = `${ROW_HEAD + [...colElements.keys()].reduce((sum, c) => sum + columnWidth(c), 0)}px`; }
  function resizeColumn(c) { const col = colElements.get(c); if (col) { col.style.width = `${columnWidth(c)}px`; tableWidth(); } }
  function render() {
    const end = bounds(sheetName), merges = sheet()["!merges"] || [];
    rowCount = Math.min(Math.max(end.r + 21, 50), MAX_ROWS); colCount = Math.min(Math.max(end.c + 6, 15), MAX_COLS);
    const visible = (count, hidden) => Array.from({length: count}, (_, i) => i).filter(i => !hidden(i));
    const rows = visible(rowCount, r => layout().rows[r]?.hidden), cols = visible(colCount, c => columnAt(c)?.hidden);
    const widths = document.createElement("colgroup"), headCol = document.createElement("col");
    table = document.createElement("table");
    table.classList.toggle("plain", !layout().grid);
    headCol.style.width = `${ROW_HEAD}px`;
    widths.append(headCol);
    colElements = new Map(cols.map(c => [c, widths.appendChild(document.createElement("col"))]));
    table.append(widths);
    const head = table.createTHead().insertRow(), body = table.createTBody(), corner = document.createElement("th");
    corner.dataset.all = ""; corner.title = "すべて選択";
    head.append(corner, ...cols.map(c => header("col", c)));
    tds.clear();
    const merged = new Map();
    for (const m of merges) for (let r = m.s.r; r <= Math.min(m.e.r, rowCount - 1); r++) for (let c = m.s.c; c <= Math.min(m.e.c, colCount - 1); c++) merged.set(`${r},${c}`, m);
    for (const r of rows) {
      const tr = body.insertRow(), th = header("row", r);
      tr.style.height = `${rowHeight(r)}px`;
      th.className = "rowhead"; tr.append(th);
      for (const c of cols) {
        if (tds.has(`${r},${c}`)) continue;
        const td = tr.insertCell(), m = merged.get(`${r},${c}`), start = m ? m.s : {r, c};
        td.dataset.r = start.r; td.dataset.c = start.c;
        td.area = m ? [m.s.r, m.s.c, m.e.r, m.e.c] : [r, c, r, c];
        tds.set(`${r},${c}`, td);
        if (m) {
          const inRows = rows.filter(i => i >= r && i <= m.e.r), inCols = cols.filter(i => i >= c && i <= m.e.c);
          td.rowSpan = inRows.length; td.colSpan = inCols.length;
          for (const i of inRows) for (const j of inCols) tds.set(`${i},${j}`, td);
          tds.set(`${start.r},${start.c}`, td);
        }
        paint(td);
      }
    }
    cols.forEach(c => { colElements.get(c).style.width = `${columnWidth(c)}px`; });
    tableWidth();
    canvas.replaceChildren(table, overlay, cellInput);
    if (!canvas.isConnected) grid.replaceChildren(canvas);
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

  /* ---- 選択 ---- */
  const overlay = document.createElement("div"), fillHandle = document.createElement("span"), canvas = document.createElement("div");
  const cellInput = document.createElement("textarea");
  overlay.id = "selection"; fillHandle.id = "fill-handle"; fillHandle.title = "ドラッグで、数式や連続する値を写します"; overlay.append(fillHandle);
  canvas.id = "canvas";
  cellInput.id = "cell-input"; cellInput.rows = 1; cellInput.spellcheck = false; cellInput.autocomplete = "off"; cellInput.setAttribute("aria-label", "選んだセルへの入力");
  let head = {r: 0, c: 0}, whole = null, box = {r1: 0, c1: 0, r2: 0, c2: 0}; // whole: "cols" | "rows" | "all"

  const makeBox = (a, b) => ({r1: Math.min(a.r, b.r), c1: Math.min(a.c, b.c), r2: Math.max(a.r, b.r), c2: Math.max(a.c, b.c)});
  /** 一部だけ含まれる結合セルがあれば、全体が入るまで範囲を広げる */
  function includeMerges(area) {
    for (let grown = true; grown;) {
      grown = false;
      for (const {s, e} of sheet()["!merges"] || []) {
        if (s.r > area.r2 || e.r < area.r1 || s.c > area.c2 || e.c < area.c1) continue;
        const next = {r1: Math.min(area.r1, s.r), c1: Math.min(area.c1, s.c), r2: Math.max(area.r2, e.r), c2: Math.max(area.c2, e.c)};
        if (Object.keys(next).some(k => next[k] !== area[k])) { area = next; grown = true; }
      }
    }
    return area;
  }
  /** 操作の対象。列や行を丸ごと選んだときは、使われている範囲までにする */
  function target() {
    const end = bounds(sheetName), area = {...box};
    if (whole === "cols" || whole === "all") area.r2 = Math.max(end.r, selected.r);
    if (whole === "rows" || whole === "all") area.c2 = Math.max(end.c, selected.c);
    if ((area.r2 - area.r1 + 1) * (area.c2 - area.c1 + 1) > MAX_TARGET) throw Error(`範囲が広すぎます。一度に変更できるのは${MAX_TARGET.toLocaleString()}セルまでです。`);
    return area;
  }
  function cellsIn(area) {
    const list = [];
    for (let r = area.r1; r <= area.r2; r++) for (let c = area.c1; c <= area.c2; c++) list.push({r, c});
    return list;
  }
  function boxRect(area) {
    const at = (r, c, dr, dc) => { while (r >= area.r1 && c >= area.c1 && r <= area.r2 && c <= area.c2) { const td = tdAt(r, c); if (td) return td.getBoundingClientRect(); r += dr; c += dc; } return null; };
    // 端の行や列が非表示のときは、見えているところまで内側へ寄せる
    const a = at(area.r1, area.c1, 1, 0) || at(area.r1, area.c1, 0, 1), b = at(area.r2, area.c2, -1, 0) || at(area.r2, area.c2, 0, -1), o = canvas.getBoundingClientRect();
    return a && b ? {left: a.left - o.left, top: a.top - o.top, width: b.right - a.left, height: b.bottom - a.top} : null;
  }
  function place(element, rect) { element.hidden = !rect; if (rect) for (const k of ["left", "top", "width", "height"]) element.style[k] = `${rect[k]}px`; }
  function showSelection() {
    grid.querySelector("td.selected")?.classList.remove("selected");
    const td = tdAt(selected.r, selected.c);
    td?.classList.add("selected");
    place(overlay, boxRect(box));
    if (td) place(cellInput, boxRect({r1: selected.r, c1: selected.c, r2: td.area[2], c2: td.area[3]}));
    for (const th of grid.querySelectorAll("th[data-col], th[data-row]")) {
      const i = Number(th.dataset.col ?? th.dataset.row);
      th.classList.toggle("active", th.dataset.col !== undefined ? i >= box.c1 && i <= box.c2 : i >= box.r1 && i <= box.r2);
    }
    const cell = cellOf(sheet(), selected.r, selected.c), single = td && box.r1 === td.area[0] && box.c1 === td.area[1] && box.r2 === td.area[2] && box.c2 === td.area[3];
    $("cell-address").textContent = single ? address(selected.r, selected.c) : areaText(box);
    $("cell-kind").textContent = isFormula(cell) ? "数式" : "値";
    if (!editing) input.value = original = editText(cell).replace(/\r\n?/g, "\n");
    showTools();
    showTotals(single);
  }
  function showTotals(single) {
    let count = 0, numbers = [];
    if (!single) {
      const end = bounds(sheetName);
      for (let r = box.r1; r <= Math.min(box.r2, end.r); r++) for (let c = box.c1; c <= Math.min(box.c2, end.c); c++) {
        const v = valueOf(cellOf(sheet(), r, c));
        if (v !== null) count++;
        if (typeof v === "number") numbers.push(v);
      }
    }
    const show = n => Number(n.toPrecision(12)).toLocaleString("ja-JP", {maximumFractionDigits: 10}), sum = numbers.reduce((a, b) => a + b, 0);
    $("totals").textContent = !count ? "" : (numbers.length ? `合計 ${show(sum)}　平均 ${show(sum / numbers.length)}　最小 ${show(numbers.reduce((a, b) => Math.min(a, b)))}　最大 ${show(numbers.reduce((a, b) => Math.max(a, b)))}　` : "") + `個数 ${count}`;
  }
  const touch = matchMedia("(pointer: coarse)").matches;
  function focusGrid() { if (!touch) cellInput.focus({preventScroll: true}); }
  function select(r, c, focus = true) {
    const td = tdAt(r, c);
    if (!td) return;
    [r, c] = td.area;
    selected = {r, c}; head = {r, c}; whole = null;
    box = {r1: r, c1: c, r2: td.area[2], c2: td.area[3]};
    $("hint").textContent = "";
    showSelection();
    if (focus) { focusGrid(); td.scrollIntoView({block: "nearest", inline: "nearest"}); }
  }
  function extend(r, c) {
    if (!tdAt(r, c)) return;
    head = {r, c}; whole = null;
    box = includeMerges(makeBox(selected, head));
    showSelection();
  }
  function selectWhole(kind, from, to) {
    const low = Math.min(from, to), high = Math.max(from, to);
    whole = kind;
    box = kind === "cols" ? {r1: 0, c1: low, r2: rowCount - 1, c2: high} : kind === "rows" ? {r1: low, c1: 0, r2: high, c2: colCount - 1} : {r1: 0, c1: 0, r2: rowCount - 1, c2: colCount - 1};
    selected = kind === "cols" ? {r: 0, c: from} : kind === "rows" ? {r: from, c: 0} : {r: 0, c: 0};
    const td = tdAt(selected.r, selected.c);
    if (td) selected = {r: td.area[0], c: td.area[1]};
    showSelection();
    focusGrid();
  }
  /** from の隣のセル。非表示の行・列と、結合セルの残りは飛ばす */
  function neighbor(from, dr, dc) {
    const current = tdAt(from.r, from.c);
    let {r, c} = from;
    do { r += dr; c += dc; } while (r >= 0 && c >= 0 && r < rowCount && c < colCount && (!tdAt(r, c) || tdAt(r, c) === current));
    return tdAt(r, c) ? {r, c} : from;
  }
  /** Ctrl + 矢印。値が続く端か、次に値があるところまで進む */
  function jump(from, dr, dc) {
    const filled = p => display(cellOf(sheet(), p.r, p.c)) !== "";
    let at = neighbor(from, dr, dc);
    const along = filled(from) && filled(at);
    for (;;) {
      const next = neighbor(at, dr, dc);
      if (next === at) return at;
      if (along ? !filled(next) : filled(at)) return at;
      at = next;
    }
  }
  function move(dr, dc, grow = false, far = false) {
    const from = grow ? head : selected, to = (far ? jump : neighbor)(from, dr, dc);
    if (grow) { extend(to.r, to.c); tdAt(to.r, to.c)?.scrollIntoView({block: "nearest", inline: "nearest"}); } else select(to.r, to.c);
  }

  /* ---- 文字の入力 ---- */
  let editing = null; // {mode: "type" は入力で始めた場合、"edit" は F2 など}
  const startsFormula = text => /^[=＝]/.test(text);
  function beginEdit(mode) {
    if (!editing) {
      original = editText(cellOf(sheet(), selected.r, selected.c)).replace(/\r\n?/g, "\n");
      if (mode === "edit") { input.value = original; cellInput.value = original; }
      tdAt(selected.r, selected.c)?.scrollIntoView({block: "nearest", inline: "nearest"});
    }
    editing = {mode};
    cellInput.classList.add("editing");
    growInput();
  }
  function growInput() {
    const rect = boxRect({r1: selected.r, c1: selected.c, r2: selected.r, c2: selected.c}), style = styleAt(selected.r, selected.c);
    if (!rect) return;
    cellInput.style.fontSize = `${style.size || 11}pt`;
    cellInput.style.width = `${rect.width}px`; cellInput.style.height = `${rect.height}px`;
    cellInput.style.width = `${Math.min(Math.max(rect.width, cellInput.scrollWidth + 12), 600)}px`;
    cellInput.style.height = `${Math.max(rect.height, cellInput.scrollHeight + 2)}px`;
  }
  function endEdit() {
    editing = null;
    cellInput.classList.remove("editing");
    cellInput.value = "";
    $("hint").textContent = "";
  }
  function cancelEdit() { endEdit(); showSelection(); }
  /** 入力中の内容を確定する。書き間違いなら false */
  function commit() {
    if (!editing) return true;
    const text = input.value;
    if (text === original) { cancelEdit(); return true; }
    try {
      const action = textAction([{...selected, text}]);
      const before = editing;
      editing = null;
      try { run(action, "計算しました（まだ保存していません）。"); } catch (e) { editing = before; throw e; }
      cancelEdit();
      return true;
    } catch (e) { status(e.message, true); return false; }
  }
  function openEditor() { beginEdit("edit"); cellInput.focus({preventScroll: true}); cellInput.setSelectionRange(cellInput.value.length, cellInput.value.length); }
  /** 入力中の関数名の候補を出す */
  function suggest(element) {
    const m = startsFormula(element.value) && element.value.slice(0, element.selectionStart).match(/(?:^|[^A-Za-z0-9.])([A-Za-z][A-Za-z0-9.]*)$/);
    const names = m ? F.functionNames.filter(n => n.startsWith(m[1].toUpperCase())).slice(0, 10) : [];
    $("hint").textContent = names.length ? "関数の候補: " + names.join("  ") : "";
  }
  cellInput.addEventListener("compositionstart", () => { if (!editing) { input.value = ""; beginEdit("type"); } });
  cellInput.addEventListener("input", () => { if (!editing) beginEdit("type"); input.value = cellInput.value; growInput(); suggest(cellInput); });
  input.addEventListener("focus", () => { if (!workbook) return; beginEdit("edit"); });
  input.addEventListener("input", () => { if (!editing) beginEdit("edit"); cellInput.value = input.value; growInput(); suggest(input); });
  for (const element of [input, cellInput]) {
    element.addEventListener("blur", e => {
      // 数式バーとセルの間の移動や、ほかのウィンドウへの切り替えでは確定しない
      if (!editing || e.relatedTarget === input || e.relatedTarget === cellInput || document.activeElement === element) return;
      if (!commit()) cancelEdit();
    });
    element.addEventListener("keydown", e => {
      if (e.isComposing || e.keyCode === 229 || !editing) return;
      const arrow = ARROWS[e.key];
      if (e.key === "Enter" && e.altKey) { e.preventDefault(); element.setRangeText("\n", element.selectionStart, element.selectionEnd, "end"); element.dispatchEvent(new Event("input")); }
      else if (e.key === "Enter") { e.preventDefault(); if (commit()) move(e.shiftKey ? -1 : 1, 0); }
      else if (e.key === "Tab") { e.preventDefault(); if (commit()) move(0, e.shiftKey ? -1 : 1); }
      else if (e.key === "Escape") { e.preventDefault(); cancelEdit(); focusGrid(); }
      else if (arrow && editing.mode === "type" && !startsFormula(element.value)) { e.preventDefault(); if (commit()) move(...arrow); }
      e.stopImmediatePropagation();
    });
  }
  const ARROWS = {ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1]};
  const SHORTCUTS = {z: () => undo(), y: () => redo(), b: () => toggle("bold"), i: () => toggle("italic"), u: () => toggle("underline"),
    d: () => attempt(() => fillInside(1, 0)), r: () => attempt(() => fillInside(0, 1)), a: () => selectWhole("all", 0, 0),
    c: () => document.execCommand("copy"), x: () => document.execCommand("cut")};
  cellInput.addEventListener("keydown", e => {
    if (e.isComposing || e.keyCode === 229) return;
    const arrow = ARROWS[e.key], ctrl = e.ctrlKey || e.metaKey, page = Math.max(1, Math.floor(grid.clientHeight / 26) - 2);
    let work = null;
    if (arrow) work = () => move(...arrow, e.shiftKey, ctrl);
    else if (e.key === "Tab") work = () => move(0, e.shiftKey ? -1 : 1);
    else if (e.key === "Enter") work = () => move(e.shiftKey ? -1 : 1, 0);
    else if (e.key === "F2") work = openEditor;
    else if (e.key === "Delete" || e.key === "Backspace") work = () => attempt(clearCells);
    else if (e.key === "Home") work = () => select(ctrl ? 0 : selected.r, 0);
    else if (e.key === "End" && ctrl) work = () => { const end = bounds(sheetName); select(Math.min(end.r, rowCount - 1), Math.min(end.c, colCount - 1)); };
    else if (e.key === "PageDown" || e.key === "PageUp") work = () => { for (let i = 0; i < page; i++) selected = neighbor(selected, e.key === "PageDown" ? 1 : -1, 0); select(selected.r, selected.c); };
    else if (ctrl && e.shiftKey && e.key.toLowerCase() === "z") work = redo;
    else if (ctrl && !e.altKey && SHORTCUTS[e.key.toLowerCase()]) work = SHORTCUTS[e.key.toLowerCase()];
    else if (e.altKey && e.key === "=") work = autoSum;
    if (work) { e.preventDefault(); work(); }
  });

  /* ---- マウス ---- */
  let drag = null;
  const pointAt = e => { const td = document.elementFromPoint(e.clientX, e.clientY)?.closest?.("#canvas td"); return td ? {r: Number(td.dataset.r), c: Number(td.dataset.c)} : null; };
  const headAt = (e, kind) => { const th = document.elementFromPoint(e.clientX, e.clientY)?.closest?.(`#canvas th[data-${kind}]`); return th ? Number(th.dataset[kind]) : null; };
  grid.addEventListener("mousedown", e => {
    if (e.button !== 0 || !workbook || e.target === cellInput && editing) return;
    const handle = e.target.closest(".col-handle, .row-handle"), th = e.target.closest("th"), td = e.target === cellInput ? tdAt(selected.r, selected.c) : e.target.closest("td");
    if (!handle && !th && !td && e.target !== fillHandle) return;
    e.preventDefault();
    const element = document.activeElement;
    // 数式の入力中は、クリックしたセルやドラッグした範囲の番地を差し込む
    if (td && editing && (element === input || element === cellInput) && startsFormula(element.value)) {
      const start = element.selectionStart, point = {r: Number(td.dataset.r), c: Number(td.dataset.c)};
      if (/[=＝(,+\-*\/^&<>:]\s*$/.test(element.value.slice(0, start))) {
        drag = {kind: "reference", element, start, from: point, length: 0};
        insertReference(point);
        return;
      }
    }
    if (!commit()) return;
    if (handle) return;
    if (e.target === fillHandle) drag = {kind: "fill", source: {...box}, to: null};
    else if (th) {
      const kind = th.dataset.col !== undefined ? "col" : th.dataset.row !== undefined ? "row" : null, i = kind && Number(th.dataset[kind]);
      if (!kind) selectWhole("all", 0, 0);
      else { const from = e.shiftKey ? (kind === "col" ? selected.c : selected.r) : i; selectWhole(kind + "s", from, i); drag = {kind, from}; }
    } else {
      const r = Number(td.dataset.r), c = Number(td.dataset.c);
      if (e.shiftKey) { extend(r, c); focusGrid(); } else select(r, c);
      drag = {kind: "select"};
    }
  });
  function insertReference(point) {
    const area = makeBox(drag.from, point), text = area.r1 === area.r2 && area.c1 === area.c2 ? address(area.r1, area.c1) : areaText(area);
    drag.element.setRangeText(text, drag.start, drag.start + drag.length || drag.element.selectionEnd, "end");
    drag.length = text.length;
    drag.element.dispatchEvent(new Event("input"));
  }
  document.addEventListener("mousemove", e => {
    if (!drag) return;
    if (!(e.buttons & 1)) { drag = null; showSelection(); return; }
    if (drag.kind === "col" || drag.kind === "row") { const i = headAt(e, drag.kind); if (i !== null && i !== drag.last) { drag.last = i; selectWhole(drag.kind + "s", drag.from, i); } return; }
    const point = pointAt(e);
    if (!point || point.r === drag.last?.r && point.c === drag.last?.c) return;
    drag.last = point;
    if (drag.kind === "select") extend(point.r, point.c);
    else if (drag.kind === "reference") insertReference(point);
    else if (drag.kind === "fill") {
      const s = drag.source, down = point.r - s.r2, right = point.c - s.c2;
      drag.to = down <= 0 && right <= 0 ? null : down >= right ? {...s, r2: point.r} : {...s, c2: point.c};
      place(overlay, boxRect(drag.to || s));
    }
  });
  document.addEventListener("mouseup", () => {
    const done = drag;
    drag = null;
    if (done?.kind !== "fill") return;
    if (!done.to) { showSelection(); return; }
    attempt(() => {
      run(fillAction(done.source, done.to, true), "写しました（まだ保存していません）。");
      box = done.to; whole = null;
    });
    showSelection();
  });
  grid.addEventListener("dblclick", e => {
    const handle = e.target.closest(".col-handle, .row-handle");
    if (handle) { const kind = handle.className === "col-handle" ? "col" : "row"; attempt(() => fit(kind, sizeTargets(kind, Number(handle.parentElement.dataset[kind])))); }
    else if (!editing && (e.target === cellInput || e.target.closest("td"))) openEditor();
  });

  /* ---- 列の幅と行の高さ ---- */
  /** 見出しで複数の列・行を選んでいれば、まとめて変える */
  function sizeTargets(kind, i) {
    const [low, high] = kind === "col" ? [box.c1, box.c2] : [box.r1, box.r2];
    const list = whole === kind + "s" && i >= low && i <= high ? Array.from({length: high - low + 1}, (_, k) => low + k) : [i];
    return list.filter(k => kind === "col" ? colElements.has(k) : !layout().rows[k]?.hidden);
  }
  grid.addEventListener("pointerdown", e => {
    const handle = e.target.closest(".col-handle, .row-handle");
    if (!handle || e.button !== 0) return;
    e.preventDefault();
    if (!commit()) return;
    const kind = handle.className === "col-handle" ? "col" : "row", i = Number(handle.parentElement.dataset[kind]), tr = handle.closest("tr");
    const from = kind === "col" ? e.clientX : e.clientY, before = kind === "col" ? columnWidth(i) : tr.offsetHeight;
    let now = before;
    handle.setPointerCapture(e.pointerId);
    handle.onpointermove = move => {
      now = Math.max(kind === "col" ? 12 : 8, before + (kind === "col" ? move.clientX : move.clientY) - from);
      if (kind === "col") { colElements.get(i).style.width = `${now}px`; table.style.width = `${table.offsetWidth - columnWidth(i) + now}px`; tableWidthWith(i, now); }
      else tr.style.height = `${now}px`;
      place(overlay, boxRect(box));
      status(kind === "col" ? `列 ${F.colName(i)} の幅: ${Math.round(now)}px` : `行 ${i + 1} の高さ: ${Math.round(now)}px`);
    };
    handle.onpointerup = handle.onpointercancel = () => {
      handle.onpointermove = handle.onpointerup = handle.onpointercancel = null;
      if (Math.abs(now - before) < 1) { showSelection(); return; }
      attempt(() => resize(kind, sizeTargets(kind, i).map(k => [k, now])));
    };
  });
  function tableWidthWith(i, px) { table.style.width = `${ROW_HEAD + [...colElements.keys()].reduce((sum, c) => sum + (c === i ? px : columnWidth(c)), 0)}px`; }
  function resize(kind, list) {
    const sizesOf = list.map(([i, px]) => ({i, size: kind === "col" ? Math.min(255, Math.round(px / COLUMN_UNIT * 100) / 100) : Math.min(409, Math.round(px * 75) / 100)}));
    run({[kind + "s"]: sizesOf}, kind === "col" ? "列の幅を変えました（まだ保存していません）。" : "行の高さを変えました（まだ保存していません）。");
  }
  /** 中の文字がちょうど収まる大きさにする */
  function fit(kind, list) {
    const result = [], wanted = new Set(list);
    if (kind === "col") {
      const widest = new Map(), range = document.createRange();
      for (const td of new Set(tds.values())) {
        const c = td.area[1];
        if (!wanted.has(c) || td.colSpan > 1 || !td.textContent || td.classList.contains("wrap")) continue;
        range.selectNodeContents(td);
        widest.set(c, Math.max(widest.get(c) || 0, range.getBoundingClientRect().width));
      }
      for (const c of list) if (widest.has(c)) result.push([c, Math.ceil(widest.get(c)) + 14]);
    } else {
      const rows = new Map([...table.tBodies[0].rows].map(tr => [Number(tr.cells[0].dataset.row), tr]));
      for (const r of list) { const tr = rows.get(r); tr.style.height = "0"; const px = tr.offsetHeight; result.push([r, Math.max(px, 24)]); }
    }
    if (result.length) resize(kind, result); else status("この列には、合わせる文字がありません。");
  }

  /* ---- コピーと貼り付け ---- */
  let clip = null;
  const quote = text => /[\t\n"]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  function readTable(text) {
    const rows = [[]];
    let i = 0;
    text = text.replace(/\r\n?/g, "\n").replace(/\n$/, "");
    while (i <= text.length) {
      let value, m = text.slice(i).match(/^"((?:[^"]|"")*)"(?=\t|\n|$)/);
      if (m) value = m[1].replace(/""/g, '"');
      else { m = text.slice(i).match(/^[^\t\n]*/); value = m[0]; }
      rows[rows.length - 1].push(value);
      i += m[0].length;
      if (text[i] === "\n") rows.push([]);
      i++;
    }
    return rows;
  }
  const gridActive = () => workbook && !editing && document.activeElement === cellInput;
  function copy(e, cut) {
    if (!gridActive()) return;
    e.preventDefault();
    try {
      const area = target(), ws = sheet(), lines = [];
      for (let r = area.r1; r <= area.r2; r++) { const line = []; for (let c = area.c1; c <= area.c2; c++) line.push(quote(display(cellOf(ws, r, c)))); lines.push(line.join("\t")); }
      clip = {sheet: sheetName, area, cut, text: lines.join("\n"),
        cells: cellsIn(area).map(({r, c}) => ({dr: r - area.r1, dc: c - area.c1, cell: cellOf(ws, r, c) ? {...cellOf(ws, r, c)} : null, look: styleAt(r, c)}))};
      e.clipboardData.setData("text/plain", clip.text);
      status(cut ? "切り取りました。貼り付ける場所を選んで Ctrl + V を押してください。" : "コピーしました。");
    } catch (error) { status(error.message, true); }
  }
  document.addEventListener("copy", e => copy(e, false));
  document.addEventListener("cut", e => copy(e, true));
  document.addEventListener("paste", e => {
    if (!gridActive()) return;
    e.preventDefault();
    const text = e.clipboardData.getData("text/plain").replace(/\r\n?/g, "\n");
    if (!text && !clip) return;
    attempt(() => {
      const inside = clip && text.replace(/\n$/, "") === clip.text.replace(/\n$/, ""), area = target();
      const source = inside ? null : readTable(text);
      const h = inside ? clip.area.r2 - clip.area.r1 + 1 : source.length, w = inside ? clip.area.c2 - clip.area.c1 + 1 : Math.max(...source.map(row => row.length));
      // 選んだ範囲が元の整数倍なら、繰り返して埋める
      const across = (area.r2 - area.r1 + 1) % h || (area.c2 - area.c1 + 1) % w ? [1, 1] : [(area.r2 - area.r1 + 1) / h, (area.c2 - area.c1 + 1) / w];
      const times = inside && clip.cut ? [1, 1] : across;
      if (h * w * times[0] * times[1] > MAX_TARGET) throw Error("貼り付ける範囲が広すぎます。");
      let action = {cells: [], looks: [], cols: []};
      for (let i = 0; i < times[0]; i++) for (let j = 0; j < times[1]; j++) {
        const top = area.r1 + i * h, left = area.c1 + j * w;
        if (inside) for (const {dr, dc, cell, look} of clip.cells) {
          const at = {r: top + dr, c: left + dc};
          action.cells.push({...at, cell: cell && moveCell(cell, clip.cut ? 0 : top - clip.area.r1, clip.cut ? 0 : left - clip.area.c1)});
          action.looks.push({...at, look});
        } else {
          const part = textAction(source.flatMap((row, dr) => row.map((value, dc) => ({r: top + dr, c: left + dc, text: value}))));
          action.cells.push(...part.cells); action.looks.push(...part.looks); action.cols.push(...part.cols);
        }
      }
      if (inside && clip.cut) {
        if (clip.sheet !== sheetName) throw Error("切り取ったセルは、同じシートの中にだけ貼り付けられます。コピーを使ってください。");
        const filled = new Set(action.cells.map(e => `${e.r},${e.c}`)), empty = cellsIn(clip.area).filter(p => !filled.has(`${p.r},${p.c}`));
        action = {cells: [...empty.map(p => ({...p, cell: null})), ...action.cells], looks: [...empty.map(p => ({...p, look: {}})), ...action.looks]};
      }
      run(action, "貼り付けました（まだ保存していません）。");
      box = includeMerges({r1: area.r1, c1: area.c1, r2: Math.min(area.r1 + h * times[0], rowCount) - 1, c2: Math.min(area.c1 + w * times[1], colCount) - 1});
      whole = null;
      if (clip?.cut) clip = null;
      showSelection();
    });
  });

  /* ---- 便利な操作 ---- */
  function moveCell(cell, rows, cols) {
    const copy = {...cell};
    delete copy.F;
    if (isFormula(cell)) copy.f = F.shift(cell.f, rows, cols);
    return copy;
  }
  function clearCells() { run({cells: cellsIn(target()).filter(({r, c}) => valueOf(cellOf(sheet(), r, c)) !== null || isFormula(cellOf(sheet(), r, c))).map(p => ({...p, cell: null}))}, "消しました（まだ保存していません）。"); }
  /** 続きの値を作る。数字の並びは同じ間隔で、日付と「商品1」のような文字は 1 ずつ増やす */
  function series(cells) {
    const values = cells.map(cell => isFormula(cell) ? undefined : valueOf(cell)), n = values.length, last = cells[n - 1];
    if (values.every(v => typeof v === "number")) {
      const step = n > 1 ? values[1] - values[0] : isDate(last.z) ? 1 : 0;
      if (values.every((v, i) => !i || Math.abs(v - values[i - 1] - step) < 1e-9)) return k => ({...last, v: Number((values[n - 1] + step * k).toPrecision(15)), w: undefined});
    }
    const m = n === 1 && typeof values[0] === "string" && values[0].match(/^(.*?)(\d{1,9})(\D*)$/s);
    if (m) return k => ({...last, v: m[1] + String(Number(m[2]) + k).padStart(m[2].length, "0") + m[3], w: undefined});
    return null;
  }
  function fillAction(from, to, smart) {
    const ws = sheet(), down = to.r2 > from.r2, action = {cells: [], looks: []};
    if ((to.r2 - to.r1 + 1) * (to.c2 - to.c1 + 1) > MAX_TARGET) throw Error("範囲が広すぎます。");
    if ((ws["!merges"] || []).some(({s, e}) => s.r <= to.r2 && e.r >= to.r1 && s.c <= to.c2 && e.c >= to.c1)) throw Error("結合セルを含む範囲には写せません。");
    const length = down ? from.r2 - from.r1 + 1 : from.c2 - from.c1 + 1, extra = down ? to.r2 - from.r2 : to.c2 - from.c2;
    for (let line = down ? from.c1 : from.r1; line <= (down ? from.c2 : from.r2); line++) {
      const at = k => down ? {r: from.r1 + k, c: line} : {r: line, c: from.c1 + k};
      const cells = Array.from({length}, (_, k) => cellOf(ws, at(k).r, at(k).c)), next = smart ? series(cells) : null;
      for (let k = 0; k < extra; k++) {
        const goal = at(length + k), source = at(k % length), cell = cells[k % length];
        action.cells.push({...goal, cell: next ? next(k + 1) : cell ? moveCell(cell, goal.r - source.r, goal.c - source.c) : null});
        action.looks.push({...goal, look: styleAt(source.r, source.c)});
      }
    }
    return action;
  }
  function fillInside(dr, dc) {
    let area = target();
    // 1 行（1 列）だけなら、1 つ上（左）のセルを写す
    if (dr && area.r1 === area.r2) { if (!area.r1) throw Error("写す元のセルがありません。"); area = {...area, r1: area.r1 - 1}; }
    if (dc && area.c1 === area.c2) { if (!area.c1) throw Error("写す元のセルがありません。"); area = {...area, c1: area.c1 - 1}; }
    run(fillAction(dr ? {...area, r2: area.r1} : {...area, c2: area.c1}, area, false), "写しました（まだ保存していません）。");
  }
  function changeLook(patch) {
    run({looks: cellsIn(target()).map(p => ({...p, look: {...styleAt(p.r, p.c), ...(typeof patch === "function" ? patch(p) : patch)}}))}, "書式を変えました（まだ保存していません）。");
  }
  const toggle = key => attempt(() => changeLook({[key]: styleAt(selected.r, selected.c)[key] ? null : true}));
  function setBorder(kind) {
    const area = target(), thin = "1px solid #000000", thick = "2px solid #000000", looks = new Map();
    const put = (r, c, patch) => { if (r < 0 || c < 0) return; const key = `${r},${c}`; looks.set(key, {r, c, look: {...(looks.get(key)?.look || styleAt(r, c)), ...patch}}); };
    for (const {r, c} of cellsIn(area)) {
      const edge = {left: c === area.c1, right: c === area.c2, top: r === area.r1, bottom: r === area.r2};
      if (kind === "all") put(r, c, {left: thin, right: thin, top: thin, bottom: thin});
      else if (kind === "none") put(r, c, {left: null, right: null, top: null, bottom: null});
      else if (kind === "outer" || kind === "thick") for (const side in edge) { if (edge[side]) put(r, c, {[side]: kind === "thick" ? thick : thin}); }
      else if (edge[kind]) put(r, c, {[kind]: thin});
      // 消すときは、隣のセルに付いている境目の線も消す
      if (kind === "none") {
        if (edge.left && styleAt(r, c - 1).right) put(r, c - 1, {right: null});
        if (edge.right && styleAt(r, c + 1).left) put(r, c + 1, {left: null});
        if (edge.top && styleAt(r - 1, c).bottom) put(r - 1, c, {bottom: null});
        if (edge.bottom && styleAt(r + 1, c).top) put(r + 1, c, {top: null});
      }
    }
    run({looks: [...looks.values()]}, "罫線を変えました（まだ保存していません）。");
  }
  function changeDecimals(step) {
    const cell = cellOf(sheet(), selected.r, selected.c);
    let code = formatAt(selected.r, selected.c) || "General";
    if (isDate(code) || code === "@") throw Error("日付や文字列では、小数点以下の桁数を変えられません。");
    if (code === "General") { const digits = (String(cell?.t === "n" ? Number(cell.v.toPrecision(12)) : 0).split(".")[1] || "").length; code = digits ? "0." + "0".repeat(digits) : "0"; }
    const next = code.replace(/0(?:\.(0+))?(?![0#,.])/g, (_, zeros = "") => { const n = Math.min(15, Math.max(0, zeros.length + step)); return n ? "0." + "0".repeat(n) : "0"; });
    changeLook({z: next});
  }
  function toggleMerge() {
    const area = includeMerges(target()), ws = sheet(), merges = ws["!merges"] || [];
    const inside = merges.filter(({s, e}) => s.r <= area.r2 && e.r >= area.r1 && s.c <= area.c2 && e.c >= area.c1);
    if (inside.length) run({merges: merges.filter(m => !inside.includes(m))}, "結合を解除しました（まだ保存していません）。");
    else {
      if (area.r1 === area.r2 && area.c1 === area.c2) throw Error("結合する範囲を、2つ以上のセルで選んでください。");
      const rest = cellsIn(area).slice(1).filter(p => cellOf(ws, p.r, p.c) && (valueOf(cellOf(ws, p.r, p.c)) !== null || isFormula(cellOf(ws, p.r, p.c))));
      if (rest.length && !confirm("結合すると、左上以外のセルの値は消えます。続けますか？")) return;
      run({merges: [...merges, {s: {r: area.r1, c: area.c1}, e: {r: area.r2, c: area.c2}}], cells: rest.map(p => ({...p, cell: null})),
        looks: [{r: area.r1, c: area.c1, look: {...styleAt(area.r1, area.c1), align: "center"}}]}, "結合しました（まだ保存していません）。");
    }
    select(area.r1, area.c1);
  }
  /** 上（なければ左）に続く数字を合計する数式を入れる */
  function autoSum() {
    attempt(() => {
      const isNumber = (r, c) => r >= 0 && c >= 0 && typeof valueOf(cellOf(sheet(), r, c)) === "number", area = target();
      if (area.r1 !== area.r2) {
        // 範囲を選んでいれば、列ごとの合計をすぐ下に入れる
        const edits = [];
        for (let c = area.c1; c <= area.c2; c++) {
          const last = display(cellOf(sheet(), area.r2, c)) === "" ? area.r2 - 1 : area.r2;
          let below = last + 1;
          while (layout().rows[below]?.hidden) below++;
          if (cellsIn({...area, c1: c, c2: c}).some(p => isNumber(p.r, p.c))) edits.push({r: below, c, text: `=SUM(${areaText({r1: area.r1, c1: c, r2: last, c2: c})})`});
        }
        if (!edits.length) throw Error("合計する数字がありません。");
        if (edits.some(e => e.r > area.r2 && display(cellOf(sheet(), e.r, e.c)) !== "")) throw Error("合計を入れるすぐ下のセルが空いていません。");
        run(textAction(edits), "合計を入れました（まだ保存していません）。");
        return;
      }
      const {r, c} = selected;
      let r1 = r, c1 = c;
      while (isNumber(r1 - 1, c)) r1--;
      if (r1 === r) while (isNumber(r, c1 - 1)) c1--;
      const range = r1 < r ? areaText({r1, c1: c, r2: r - 1, c2: c}) : c1 < c ? areaText({r1: r, c1, r2: r, c2: c - 1}) : "";
      if (!range) throw Error("上か左に数字が続くセルを選んでください。");
      run(textAction([{r, c, text: `=SUM(${range})`}]), `${range} の合計を入れました（まだ保存していません）。`);
    });
  }
  function sort(direction) {
    const area = target(), ws = sheet(), key = selected.c;
    if (area.r1 === area.r2) throw Error("並べ替える表を、見出しも含めて範囲で選んでください。");
    const list = cellsIn(area).map(p => cellOf(ws, p.r, p.c));
    if (list.some(isFormula)) throw Error("数式を含む範囲は、計算がずれるため並べ替えられません。");
    if ((ws["!merges"] || []).some(({s, e}) => s.r <= area.r2 && e.r >= area.r1 && s.c <= area.c2 && e.c >= area.c1)) throw Error("結合セルを含む範囲は並べ替えられません。");
    const values = Array.from({length: area.r2 - area.r1 + 1}, (_, i) => valueOf(cellOf(ws, area.r1 + i, key)));
    const style = styleAt(area.r1, key), below = styleAt(area.r1 + 1, key);
    const hasHeader = typeof values[0] === "string" && (values.slice(1).some(v => typeof v === "number") && !values.slice(1).some(v => typeof v === "string") || Boolean(style.bold) !== Boolean(below.bold) || (style.fill || "") !== (below.fill || ""));
    const start = area.r1 + (hasHeader ? 1 : 0), rank = v => typeof v === "number" ? 0 : typeof v === "string" ? 1 : typeof v === "boolean" ? 2 : 3;
    const rows = Array.from({length: area.r2 - start + 1}, (_, i) => ({r: start + i, v: valueOf(cellOf(ws, start + i, key))}));
    const compare = (a, b) => rank(a) - rank(b) || (typeof a === "string" ? a.localeCompare(b, "ja", {numeric: true}) : a > b ? 1 : a < b ? -1 : 0);
    // 空のセルは、どちらの順でも最後にする
    rows.sort((a, b) => a.v === null || b.v === null ? (a.v === null) - (b.v === null) : compare(a.v, b.v) * direction || a.r - b.r);
    const action = {cells: [], looks: []};
    rows.forEach((row, i) => { for (let c = area.c1; c <= area.c2; c++) {
      const to = start + i;
      if (row.r === to) continue;
      action.cells.push({r: to, c, cell: cellOf(ws, row.r, c) || null});
      if (formatAt(row.r, c) !== formatAt(to, c)) action.looks.push({r: to, c, look: {...styleAt(to, c), z: formatAt(row.r, c) || "General"}});
    } });
    run(action, `${F.colName(key)} 列で並べ替えました${hasHeader ? "（1行目は見出しとして残しました）" : ""}。まだ保存していません。`);
  }

  /* ---- 検索と置換 ---- */
  const plain = text => text.normalize("NFKC").toLowerCase();
  function matches() {
    const word = plain($("find-text").value), ws = sheet();
    if (!word) return [];
    return Object.keys(ws).filter(ref => ref[0] !== "!" && (plain(display(ws[ref])).includes(word) || plain(editText(ws[ref])).includes(word)))
      .map(ref => XLSX.utils.decode_cell(ref)).filter(p => tdAt(p.r, p.c)).sort((a, b) => a.r - b.r || a.c - b.c);
  }
  function findNext(step = 1) {
    const found = matches(), after = p => (p.r - selected.r || p.c - selected.c) * step > 0;
    if (!found.length) { status("見つかりませんでした。", true); return; }
    if (step < 0) found.reverse();
    const next = found.find(after) || found[0], all = step < 0 ? [...found].reverse() : found;
    select(next.r, next.c, false);
    tdAt(next.r, next.c).scrollIntoView({block: "center", inline: "nearest"});
    status(`${found.length} 件中 ${all.indexOf(next) + 1} 件目`);
  }
  function replace(all) {
    const word = $("find-text").value, to = $("replace-text").value, ws = sheet();
    if (!word) return;
    const list = all ? matches() : matches().filter(p => p.r === selected.r && p.c === selected.c);
    const pattern = new RegExp(word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
    const edits = list.filter(p => !isFormula(cellOf(ws, p.r, p.c))).map(p => ({...p, before: editText(cellOf(ws, p.r, p.c))})).map(p => ({...p, text: p.before.replace(pattern, () => to)})).filter(p => p.text !== p.before);
    if (edits.length) run(textAction(edits), `${edits.length} 件を置き換えました（まだ保存していません）。`);
    else if (all) throw Error("置き換えられるセルがありません（数式の中は置き換えません）。");
    if (!all) findNext();
  }
  function openFind() { if (!commit()) return; $("find-bar").hidden = false; $("find-text").focus(); $("find-text").select(); }
  function closeFind() { $("find-bar").hidden = true; focusGrid(); }
  $("find-bar").addEventListener("keydown", e => {
    if (e.isComposing) return;
    if (e.key === "Escape") closeFind();
    else if (e.key === "Enter" && e.target === $("find-text")) { e.preventDefault(); findNext(e.shiftKey ? -1 : 1); }
  });
  const safely = work => () => { if (!workbook) return; try { work(); } catch (e) { status(e.message, true); } };
  $("find-next").addEventListener("click", safely(() => findNext()));
  $("find-prev").addEventListener("click", safely(() => findNext(-1)));
  $("replace-one").addEventListener("click", safely(() => replace(false)));
  $("replace-all").addEventListener("click", safely(() => replace(true)));
  $("find-close").addEventListener("click", closeFind);

  /* ---- ツールバー ---- */
  const COLORS = ["#000000", "#7F7F7F", "#C00000", "#FF0000", "#FFC000", "#FFFF00", "#92D050", "#00B050", "#00B0F0", "#0070C0", "#002060", "#7030A0",
    "#FFFFFF", "#D9D9D9", "#F8CBAD", "#FFCCCC", "#FFE699", "#FFFFCC", "#E2EFDA", "#C6E0B4", "#DDEBF7", "#BDD7EE", "#B4C7E7", "#E4DFEC"];
  for (const menu of document.querySelectorAll("[data-colors]")) {
    const key = menu.dataset.colors, box = menu.querySelector(".choices"), none = document.createElement("button"), other = document.createElement("label"), picker = document.createElement("input");
    const choose = color => { menu.open = false; attempt(() => changeLook({[key]: color})); };
    none.type = "button"; none.textContent = key === "fill" ? "塗りつぶしなし" : "自動（黒）"; none.className = "wide";
    none.addEventListener("click", () => choose(null));
    box.append(none, ...COLORS.map(color => { const b = document.createElement("button"); b.type = "button"; b.className = "swatch"; b.style.background = color; b.title = b.ariaLabel = color; b.addEventListener("click", () => choose(color)); return b; }));
    picker.type = "color"; picker.value = key === "fill" ? "#ffff00" : "#ff0000"; picker.addEventListener("change", () => choose(picker.value.toUpperCase()));
    other.className = "wide"; other.append("ほかの色 ", picker); box.append(other);
  }
  for (const b of document.querySelectorAll("[data-border]")) b.addEventListener("click", () => { b.closest("details").open = false; attempt(() => setBorder(b.dataset.border)); });
  document.addEventListener("mousedown", e => { for (const menu of document.querySelectorAll("#tools details[open]")) if (!menu.contains(e.target)) menu.open = false; });
  // ボタンを押しても、セルの選択と入力の位置を失わないようにする
  $("tools").addEventListener("mousedown", e => { if (!e.target.closest("select, input")) e.preventDefault(); });
  const COMMANDS = {
    undo, redo, sum: autoSum, find: openFind,
    merge: () => attempt(toggleMerge), more: () => attempt(() => changeDecimals(1)), less: () => attempt(() => changeDecimals(-1)),
    up: () => attempt(() => sort(1)), down: () => attempt(() => sort(-1)),
  };
  for (const b of document.querySelectorAll("[data-command]")) b.addEventListener("click", () => { if (workbook) { COMMANDS[b.dataset.command](); if (b.dataset.command !== "find") focusGrid(); } });
  for (const b of document.querySelectorAll("[data-toggle]")) b.addEventListener("click", () => toggle(b.dataset.toggle));
  for (const b of document.querySelectorAll("[data-align]")) b.addEventListener("click", () => attempt(() => changeLook({align: styleAt(selected.r, selected.c).align === b.dataset.align ? null : b.dataset.align})));
  $("font-size").addEventListener("change", e => attempt(() => changeLook({size: Number(e.target.value)})));
  $("number-format").addEventListener("change", e => { if (e.target.value) attempt(() => changeLook({z: e.target.value})); });
  function showTools() {
    const style = styleAt(selected.r, selected.c), z = formatAt(selected.r, selected.c) || "General", size = $("font-size"), format = $("number-format");
    for (const b of document.querySelectorAll("[data-toggle]")) b.setAttribute("aria-pressed", Boolean(style[b.dataset.toggle]));
    for (const b of document.querySelectorAll("[data-align]")) b.setAttribute("aria-pressed", style.align === b.dataset.align);
    const value = String(style.size || 11);
    if (![...size.options].some(o => o.value === value)) size.add(new Option(value, value), [...size.options].find(o => Number(o.value) > Number(value)) || null);
    size.value = value;
    format.value = [...format.options].some(o => o.value === z) ? z : "";
    for (const menu of document.querySelectorAll("[data-colors]")) menu.querySelector("summary").style.setProperty("--now", style[menu.dataset.colors] || (menu.dataset.colors === "fill" ? "transparent" : "#000000"));
    document.querySelector('[data-command="undo"]').disabled = !undoStack.length;
    document.querySelector('[data-command="redo"]').disabled = !redoStack.length;
  }

  /* ---- シートのタブ ---- */
  const views = new Map(); // シート名 -> 最後に見ていた位置
  const isHiddenSheet = name => Boolean(workbook.Workbook?.Sheets?.[workbook.SheetNames.indexOf(name)]?.Hidden);
  function showTabs() {
    const add = document.createElement("button");
    add.type = "button"; add.textContent = "＋"; add.title = "シートを追加"; add.className = "add"; add.addEventListener("click", addSheet);
    $("tabs").replaceChildren(...workbook.SheetNames.filter(name => !isHiddenSheet(name)).map(name => {
      const tab = document.createElement("button");
      tab.type = "button"; tab.role = "tab"; tab.textContent = name; tab.ariaSelected = String(name === sheetName);
      tab.addEventListener("click", () => { if (name !== sheetName && commit()) { showSheet(name); focusGrid(); } });
      return tab;
    }), add);
    $("tabs").querySelector('[aria-selected="true"]')?.scrollIntoView({block: "nearest", inline: "nearest"});
  }
  function showSheet(name) {
    if (table) views.set(sheetName, {...selected, left: grid.scrollLeft, top: grid.scrollTop});
    sheetName = name;
    render();
    showTabs();
    const view = views.get(name) || {r: 0, c: 0, left: 0, top: 0};
    grid.scrollTo(view.left, view.top);
    if (!tdAt(view.r, view.c)) { const [first] = tds.values(); if (first) [view.r, view.c] = first.area; }
    select(view.r, view.c, false);
  }
  function addSheet() {
    if (!commit()) return;
    const used = new Set(workbook.SheetNames.map(name => name.toLowerCase())), field = document.createElement("input"), button = $("tabs").querySelector(".add");
    let n = workbook.SheetNames.length + 1;
    while (used.has(`sheet${n}`)) n++;
    field.value = `Sheet${n}`; field.maxLength = 31; field.ariaLabel = "新しいシートの名前";
    button.replaceWith(field);
    field.focus(); field.select();
    status("新しいシートの名前を入れて、Enter を押してください。");
    let closed = false;
    const close = create => {
      if (closed) return;
      const name = field.value.trim();
      if (create) {
        const problem = !name ? "シート名を入れてください。" : used.has(name.toLowerCase()) ? "同じ名前のシートがすでにあります。"
          : /[\[\]:*?/\\]/.test(name) || /^'|'$/.test(name) || name.toLowerCase() === "history" ? "シート名に [ ] : * ? / \\ は使えません。" : "";
        if (problem) { status(problem, true); return; }
      }
      closed = true;
      if (!create) { showTabs(); status(""); return; }
      workbook.SheetNames.push(name);
      workbook.Sheets[name] = {"!ref": "A1"};
      look.sheets[name] = {cells: {}, rows: {}, cols: [], grid: true};
      prepare(name);
      addedSheets.add(name);
      showSheet(name);
      focusGrid();
      status("シートを追加しました（まだ保存していません）。");
    };
    field.addEventListener("keydown", e => { if (e.isComposing) return; if (e.key === "Enter") { e.preventDefault(); close(true); } else if (e.key === "Escape") close(false); });
    field.addEventListener("blur", () => close(false));
  }
  window.addEventListener("beforeunload", e => { if (isDirty() || editing) e.preventDefault(); });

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
        if (confirm(result.error + "\n\nこの画面で変えたところだけを、新しい方のファイルに書き込みますか？\n（同じセルは、この画面の内容になります。行や列が増減していると、位置がずれることがあります）")) await save(true);
        return;
      }
      if (!result.ok) throw Error(result.error);
      version = result.version;
      done();
      if (merge) { leaving = true; location.reload(); return; }
      status("保存しました。");
    } catch (e) { status(e.message || "保存に失敗しました。", true); }
    finally { button.disabled = false; }
  }
  $("save").addEventListener("click", () => save());
  document.addEventListener("keydown", e => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || !workbook) return;
    const key = e.key.toLowerCase();
    if (key === "s") { e.preventDefault(); save(); }
    else if (key === "f" || key === "h") { e.preventDefault(); openFind(); }
  });
  window.addEventListener("resize", () => { if (workbook) place(overlay, boxRect(box)); });

  /** 読み込んだシート（追加したシート）の、変更を記録する場所を用意する */
  function prepare(name) {
    changed.set(name, new Set()); overrides.set(name, new Map()); savedLooks.set(name, new Map());
    sizes.set(name, {cols: new Map(), rows: new Map()}); savedSizes.set(name, {cols: new Map(), rows: new Map()});
    const styles = new Map();
    cellStyles.set(name, styles);
    for (const [r, cells] of Object.entries(look.sheets[name]?.cells || {})) for (const [c, s] of cells) styles.set(`${r},${c}`, s);
    savedMerges.set(name, new Set((workbook.Sheets[name]["!merges"] || []).map(m => XLSX.utils.encode_range(m))));
  }
  (async function load() {
    try {
      const [response, lookResult] = await Promise.all([fetch(config.contentUrl), fetch(config.lookUrl).then(r => r.json()).catch(() => ({}))]);
      if (!response.ok) throw Error("ファイルを読み込めませんでした。");
      const book = XLSX.read(await response.arrayBuffer(), {type: "array", cellNF: true, cellStyles: true, xlfn: true, sheetStubs: true});
      workbook = book;
      if (lookResult.ok) look = lookResult;
      for (const name of book.SheetNames) {
        const ws = book.Sheets[name];
        prepare(name);
        for (const ref of Object.keys(ws)) {
          if (ref[0] === "!") continue;
          const {r, c} = XLSX.utils.decode_cell(ref);
          if (lookResult.ok) ws[ref].z = formatAt(r, c, name);
          else if (ws[ref].z) cellStyles.get(name).set(`${r},${c}`, look.styles.push({z: ws[ref].z}) - 1);
          if (isFormula(ws[ref])) savedResults.set(`${name}!${ref}`, resultKey(ws[ref]));
        }
      }
      const formulas = book.SheetNames.flatMap(name => Object.entries(book.Sheets[name]).filter(([k, cell]) => k[0] !== "!" && isFormula(cell)).map(([, cell]) => cell));
      // 値が入っていない数式や、今日の日付を使う数式があるときだけ、開いた時点で計算する
      const stale = formulas.some(cell => valueOf(cell) === null || cell.v === "" || /\b(TODAY|NOW)\(/i.test(cell.f)) || book.Workbook?.CalcPr?.fullCalcOnLoad;
      sheetName = book.SheetNames.find(name => !isHiddenSheet(name)) || book.SheetNames[0];
      const result = stale ? recalculate() : {kept: 0, cycles: 0};
      showSheet(sheetName);
      focusGrid();
      report(result, "読み込みました。セルを選んで入力できます。" + (lookResult.ok ? "" : "　色や罫線は表示できませんでした。"));
    } catch (e) { workbook = undefined; grid.textContent = e.message || "読み込みに失敗しました。"; }
  })();
})();
