/* Excel の数式を計算する。画面には依存しない（app_NAS/formula.test.cjs でテスト）。 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.NasFormula = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  /** Excel のエラー値 (#N/A など)。IFERROR で受けられる。 */
  class FormulaError extends Error { constructor(code) { super(code); this.code = code; } }
  /** この計算部分では対応していない数式。Excel が保存した値をそのまま残す。 */
  class Unsupported extends Error {}
  class Cycle extends Error {}
  class ParseError extends Error {}
  const err = code => new FormulaError(code);
  const VALUE = "#VALUE!", NA = "#N/A", NUM = "#NUM!", REF = "#REF!", DIV = "#DIV/0!";

  /* ---- セル番地 ---- */
  const MAX_ROW = 1048575, MAX_COL = 16383;
  function colIndex(name) { let n = 0; for (const ch of name.toUpperCase()) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; }
  function colName(n) { let s = ""; while (n >= 0) { s = String.fromCharCode(n % 26 + 65) + s; n = Math.floor(n / 26) - 1; } return s; }

  class Ref {
    constructor(sheet, r1, c1, r2, c2) {
      this.sheet = sheet;
      this.r1 = Math.min(r1, r2); this.c1 = Math.min(c1, c2);
      this.r2 = Math.max(r1, r2); this.c2 = Math.max(c1, c2);
      if (this.r1 < 0 || this.c1 < 0 || this.r2 > MAX_ROW || this.c2 > MAX_COL) throw err(REF);
    }
    get rows() { return this.r2 - this.r1 + 1; }
    get cols() { return this.c2 - this.c1 + 1; }
  }

  /* ---- 字句解析 ---- */
  const SHEET = /^(?:'((?:[^']|'')+)'|([\p{L}_][\p{L}\p{N}_.]*))!/u;
  const CELL = /^\$?([A-Za-z]{1,3})\$?([1-9]\d{0,6})(?![\p{L}\p{N}_(.])/u;
  const COLS = /^\$?([A-Za-z]{1,3}):\$?([A-Za-z]{1,3})(?![\p{L}\p{N}_(.!])/u;
  const ROWS = /^\$?([1-9]\d{0,6}):\$?([1-9]\d{0,6})(?![\p{L}\p{N}_.])/u;

  function readRef(rest) {
    let m = rest.match(CELL);
    if (m) {
      let length = m[0].length;
      const a = [Number(m[2]) - 1, colIndex(m[1])];
      let b = a;
      const tail = rest.slice(length).match(/^\s*:\s*/);
      const m2 = tail && rest.slice(length + tail[0].length).match(CELL);
      if (m2) { b = [Number(m2[2]) - 1, colIndex(m2[1])]; length += tail[0].length + m2[0].length; }
      return {length, box: [a[0], a[1], b[0], b[1]]};
    }
    if ((m = rest.match(COLS))) return {length: m[0].length, box: [0, colIndex(m[1]), MAX_ROW, colIndex(m[2])]};
    if ((m = rest.match(ROWS))) return {length: m[0].length, box: [Number(m[1]) - 1, 0, Number(m[2]) - 1, MAX_COL]};
    return null;
  }

  function tokenize(src) {
    const out = [];
    let i = 0;
    while (i < src.length) {
      const rest = src.slice(i);
      let m;
      if ((m = rest.match(/^\s+/))) { i += m[0].length; continue; }
      if ((m = rest.match(/^"((?:[^"]|"")*)"/))) { out.push({type: "str", value: m[1].replace(/""/g, '"')}); i += m[0].length; continue; }
      if ((m = rest.match(/^#(?:N\/A|VALUE!|REF!|DIV\/0!|NUM!|NAME\?|NULL!)/i))) { out.push({type: "err", value: m[0].toUpperCase()}); i += m[0].length; continue; }
      let sheet = null, skip = 0;
      if ((m = rest.match(SHEET))) { sheet = (m[1] || m[2]).replace(/''/g, "'"); skip = m[0].length; }
      const ref = readRef(rest.slice(skip));
      if (ref) { out.push({type: "ref", sheet, box: ref.box}); i += skip + ref.length; continue; }
      if (sheet !== null) throw new Unsupported("シート参照");
      if ((m = rest.match(/^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/))) { out.push({type: "num", value: Number(m[0])}); i += m[0].length; continue; }
      if ((m = rest.match(/^[\p{L}_\\][\p{L}\p{N}_.\\]*/u))) { out.push({type: "name", value: m[0]}); i += m[0].length; continue; }
      if ((m = rest.match(/^(?:<>|<=|>=|[-+*\/^&=<>%(),;{}])/))) { out.push({type: m[0]}); i += m[0].length; continue; }
      if (/^[\[\]@#:!]/.test(rest)) throw new Unsupported(rest[0]); // テーブル参照・スピルなど
      throw new ParseError(`使えない文字があります: ${rest[0]}`);
    }
    return out;
  }

  /* ---- 構文解析 ---- */
  const BINARY = [["=", "<>", "<", ">", "<=", ">="], ["&"], ["+", "-"], ["*", "/"], ["^"]];
  function parse(src) {
    const tokens = tokenize(src);
    let pos = 0;
    const at = type => pos < tokens.length && tokens[pos].type === type;
    const eat = type => {
      if (!at(type)) throw new ParseError(type === ")" ? "かっこが閉じられていません。" : "数式の書き方が正しくありません。");
      return tokens[pos++];
    };
    function binary(level) {
      if (level === BINARY.length) return unary();
      let left = binary(level + 1);
      while (pos < tokens.length && BINARY[level].includes(tokens[pos].type)) {
        const op = tokens[pos++].type;
        left = {type: "bin", op, left, right: binary(level + 1)};
      }
      return left;
    }
    function unary() {
      if (at("-")) { pos++; return {type: "neg", arg: unary()}; }
      if (at("+")) { pos++; return unary(); }
      let node = primary();
      while (at("%")) { pos++; node = {type: "pct", arg: node}; }
      return node;
    }
    function primary() {
      if (at("num") || at("str")) return {type: "const", value: tokens[pos++].value};
      if (at("err")) return {type: "err", code: tokens[pos++].value};
      if (at("ref")) return tokens[pos++];
      if (at("(")) { pos++; const node = binary(0); eat(")"); return node; }
      if (at("{")) return arrayLiteral();
      if (at("name")) {
        const raw = tokens[pos++].value;
        const name = raw.replace(/^_xlfn\./i, "").replace(/^_xlws\./i, "").toUpperCase();
        if (!at("(")) return name === "TRUE" || name === "FALSE" ? {type: "const", value: name === "TRUE"} : {type: "name", name: raw};
        pos++;
        const args = [];
        if (!at(")")) for (;;) {
          args.push(at(",") || at(")") ? {type: "missing"} : binary(0));
          if (!at(",")) break;
          pos++;
        }
        eat(")");
        return {type: "call", name, args};
      }
      throw new ParseError("数式の書き方が正しくありません。");
    }
    function arrayLiteral() {
      eat("{");
      const rows = [[]];
      for (;;) {
        const node = unary();
        const value = node.type === "neg" && node.arg.type === "const" ? -node.arg.value : node.value;
        if (value === undefined) throw new ParseError("配列の書き方が正しくありません。");
        rows[rows.length - 1].push(value);
        if (at(",")) pos++;
        else if (at(";")) { pos++; rows.push([]); }
        else break;
      }
      eat("}");
      return {type: "const", value: rows};
    }
    if (!tokens.length) throw new ParseError("数式が空です。");
    const ast = binary(0);
    if (pos !== tokens.length) throw new ParseError("数式の書き方が正しくありません。");
    return ast;
  }
  /** 数式に含まれる、対応していない関数名 */
  function unknownFunctions(node) {
    if (!node || typeof node !== "object") return [];
    const own = node.type === "call" && !Object.hasOwn(FUNCTIONS, node.name) ? [node.name] : [];
    return own.concat(...[node.left, node.right, node.arg, ...(node.args || [])].map(unknownFunctions));
  }

  /* ---- 値の変換 ---- */
  // 値: 数値 / 文字列 / 真偽値 / null(空) / FormulaError / 二次元配列 / Ref
  const DAY = 86400000;
  const serial = (y, m, d) => Date.UTC(y, m, d) / DAY + 25569;
  const toDate = n => { if (n < 0) throw err(NUM); return new Date(Math.round((n - 25569) * DAY)); };

  function parseDate(text) {
    const m = text.trim().match(/^(\d{4})[\/\-年](\d{1,2})[\/\-月](\d{1,2})日?(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
    if (!m) return null;
    const value = serial(Number(m[1]), m[2] - 1, Number(m[3]));
    if (value < 0) return null;
    const check = toDate(value);
    if (check.getUTCMonth() !== m[2] - 1 || check.getUTCDate() !== Number(m[3])) return null;
    return value + ((m[4] || 0) * 3600 + (m[5] || 0) * 60 + Number(m[6] || 0)) / 86400;
  }
  function parseTime(text) {
    const m = text.trim().match(/^(\d{1,4}):([0-5]\d)(?::([0-5]\d))?$/);
    return m ? (m[1] * 3600 + m[2] * 60 + Number(m[3] || 0)) / 86400 : null;
  }
  function parseNumber(text) {
    const t = text.trim();
    if (/^[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)?(?:\.\d*)?(?:[eE][+-]?\d+)?%?$/.test(t) && /\d/.test(t)) {
      const n = Number(t.replace(/,/g, "").replace("%", ""));
      if (Number.isFinite(n)) return t.endsWith("%") ? n / 100 : n;
    }
    return parseDate(t) ?? parseTime(t);
  }
  function num(v) {
    if (typeof v === "number") return v;
    if (v === null) return 0;
    if (typeof v === "boolean") return v ? 1 : 0;
    if (v instanceof FormulaError) throw v;
    const n = parseNumber(String(v));
    if (n === null) throw err(VALUE);
    return n;
  }
  function str(v) {
    if (v === null) return "";
    if (v instanceof FormulaError) throw v;
    if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
    return typeof v === "number" ? String(fix(v)) : v;
  }
  function bool(v) {
    if (typeof v === "boolean") return v;
    if (typeof v === "string") {
      if (/^true$/i.test(v)) return true;
      if (/^false$/i.test(v)) return false;
      throw err(VALUE);
    }
    return num(v) !== 0;
  }
  const finite = n => { if (!Number.isFinite(n)) throw err(NUM); return n; };
  const fix = n => Number(n.toPrecision(15)); // 0.1+0.2 のような誤差を Excel と同じ 15 桁で丸める

  const rank = v => typeof v === "number" ? 0 : typeof v === "string" ? 1 : 2;
  function compare(a, b) {
    if (a instanceof FormulaError) throw a;
    if (b instanceof FormulaError) throw b;
    if (a === null) a = typeof b === "string" ? "" : typeof b === "boolean" ? false : 0;
    if (b === null) b = typeof a === "string" ? "" : typeof a === "boolean" ? false : 0;
    if (rank(a) !== rank(b)) return rank(a) - rank(b);
    if (typeof a === "string") { a = a.toLowerCase(); b = b.toLowerCase(); }
    if (typeof a === "number") { a = fix(a); b = fix(b); }
    return a < b ? -1 : a > b ? 1 : 0;
  }
  function wildcard(pattern) {
    let out = "";
    for (let i = 0; i < pattern.length; i++) {
      const ch = pattern[i];
      if (ch === "~" && /[*?~]/.test(pattern[i + 1] || "")) out += "\\" + pattern[++i];
      else if (ch === "*") out += "[^]*";
      else if (ch === "?") out += "[^]";
      else out += ch.replace(/[.*+?^${}()|[\]\\\/-]/g, "\\$&");
    }
    return out;
  }
  /** COUNTIF などの条件 (">=10", "りんご*", 5) を判定関数にする。 */
  function criterion(raw) {
    if (raw instanceof FormulaError) return v => v instanceof FormulaError && v.code === raw.code;
    if (typeof raw !== "string") {
      const want = raw === null ? 0 : raw;
      return v => typeof v === typeof want && compare(v, want) === 0;
    }
    const [, op, text] = raw.match(/^(<>|<=|>=|=|<|>)?([^]*)$/);
    const n = text === "" ? null : parseNumber(text);
    if (!op || op === "=" || op === "<>") {
      let same;
      if (text === "") same = op ? v => v === null : v => v === null || v === "";
      else if (n !== null) same = v => typeof v === "number" ? compare(v, n) === 0 : typeof v === "string" && parseNumber(v) === n;
      else if (/^(true|false)$/i.test(text)) same = v => v === (text.toLowerCase() === "true");
      else { const re = new RegExp(`^${wildcard(text)}$`, "i"); same = v => typeof v === "string" && re.test(v); }
      return op === "<>" ? v => !same(v) : same;
    }
    const want = n === null ? text : n;
    return v => {
      if (typeof v !== typeof want) return false;
      const c = compare(v, want);
      return op === "<" ? c < 0 : op === ">" ? c > 0 : op === "<=" ? c <= 0 : c >= 0;
    };
  }

  /* ---- 計算 ---- */
  /**
   * host.cell(sheet, r, c) -> 値, host.bounds(sheet) -> {r, c} 使用範囲の末尾,
   * host.sheet(name) -> 正式なシート名 or null, host.name(name, sheet) -> 数式文字列 or null,
   * host.isSubtotal(sheet, r, c) -> 真偽値, host.format(書式, 値) -> 文字列
   */
  function evaluate(ast, ctx) {
    const result = scalar(ev(ast, ctx), ctx);
    return typeof result === "number" ? finite(result) : result === null ? 0 : result;
  }
  function single(ref, ctx) {
    if (ref.rows === 1 && ref.cols === 1) return ctx.host.cell(ref.sheet, ref.r1, ref.c1);
    // 範囲だけを書いた数式は、同じ行・列の値を使う
    if (ref.cols === 1 && ctx.row >= ref.r1 && ctx.row <= ref.r2) return ctx.host.cell(ref.sheet, ctx.row, ref.c1);
    if (ref.rows === 1 && ctx.col >= ref.c1 && ctx.col <= ref.c2) return ctx.host.cell(ref.sheet, ref.r1, ctx.col);
    throw err(VALUE);
  }
  /** 使用範囲で切り詰める。A:A のような列全体の参照で 100 万行を調べないため。 */
  function clip(ref, ctx) {
    const end = ctx.host.bounds(ref.sheet);
    return {r1: ref.r1, c1: ref.c1, r2: Math.min(ref.r2, Math.max(end.r, ref.r1)), c2: Math.min(ref.c2, Math.max(end.c, ref.c1))};
  }
  function matrix(v, ctx) {
    if (Array.isArray(v)) return v;
    if (!(v instanceof Ref)) return [[v]];
    const box = clip(v, ctx), rows = [];
    for (let r = box.r1; r <= box.r2; r++) {
      const row = [];
      for (let c = box.c1; c <= box.c2; c++) row.push(ctx.host.cell(v.sheet, r, c));
      rows.push(row);
    }
    return rows;
  }
  const flat = (v, ctx) => matrix(v, ctx).flat();
  function scalar(v, ctx) {
    if (v instanceof Ref) v = single(v, ctx);
    if (Array.isArray(v)) v = v[0][0];
    if (v instanceof FormulaError) throw v;
    return v;
  }
  const isMulti = v => Array.isArray(v) || (v instanceof Ref && (v.rows > 1 || v.cols > 1));
  const sizeOf = v => v instanceof Ref ? [v.rows, v.cols] : Array.isArray(v) ? [v.length, v[0].length] : [1, 1];
  function caught(fn) { try { return fn(); } catch (e) { if (e instanceof FormulaError) return e; throw e; } }
  /** SUMPRODUCT の中では、範囲どうしの計算を 1 セルずつ行う */
  function broadcast(values, ctx, fn) {
    const ms = values.map(v => matrix(v, ctx));
    const rows = Math.max(...ms.map(m => m.length)), cols = Math.max(...ms.map(m => m[0].length));
    return Array.from({length: rows}, (_, r) => Array.from({length: cols}, (_, c) => caught(() => fn(ms.map(m => {
      const v = (m[m.length === 1 ? 0 : r] || [])[m[0].length === 1 ? 0 : c];
      if (v === undefined) throw err(NA);
      if (v instanceof FormulaError) throw v;
      return v;
    })))));
  }
  function apply(values, ctx, fn) {
    return ctx.array && values.some(isMulti) ? broadcast(values, ctx, fn) : fn(values.map(v => scalar(v, ctx)));
  }

  function operate(op, a, b) {
    if (op === "&") return str(a) + str(b);
    if (op === "+") return fix(num(a) + num(b));
    if (op === "-") return fix(num(a) - num(b));
    if (op === "*") return num(a) * num(b);
    if (op === "/") { const x = num(a), y = num(b); if (y === 0) throw err(DIV); return x / y; }
    if (op === "^") return finite(Math.pow(num(a), num(b)));
    const c = compare(a, b);
    return op === "=" ? c === 0 : op === "<>" ? c !== 0 : op === "<" ? c < 0 : op === ">" ? c > 0 : op === "<=" ? c <= 0 : c >= 0;
  }
  function ev(node, ctx) {
    switch (node.type) {
      case "const": return node.value;
      case "missing": return null;
      case "err": throw err(node.code);
      case "ref": {
        const sheet = node.sheet === null ? ctx.sheet : ctx.host.sheet(node.sheet);
        if (sheet === null) throw err(REF);
        return new Ref(sheet, ...node.box);
      }
      case "name": {
        const source = ctx.host.name(node.name, ctx.sheet);
        if (source === null) throw err("#NAME?");
        return ev(parse(source), ctx);
      }
      case "neg": return apply([ev(node.arg, ctx)], ctx, ([v]) => -num(v));
      case "pct": return apply([ev(node.arg, ctx)], ctx, ([v]) => num(v) / 100);
      case "bin": return apply([ev(node.left, ctx), ev(node.right, ctx)], ctx, ([a, b]) => operate(node.op, a, b));
      case "call": {
        if (!Object.hasOwn(FUNCTIONS, node.name)) throw new Unsupported(node.name);
        const fn = FUNCTIONS[node.name];
        if (node.args.length < fn.min || node.args.length > fn.max) throw err(VALUE);
        return fn.run(node.args, node.name === "SUMPRODUCT" ? {...ctx, array: true} : ctx);
      }
    }
    throw new Unsupported(node.type);
  }

  /* ---- 関数 ---- */
  const FUNCTIONS = {};
  /** lazy: 引数を計算せずに受け取る関数 */
  function lazy(names, min, max, run) { for (const name of names.split(" ")) FUNCTIONS[name] = {min, max, run}; }
  /** raw: 範囲は Ref のまま受け取る関数 */
  function raw(names, min, max, run) { lazy(names, min, max, (args, ctx) => run(args.map(a => ev(a, ctx)), ctx)); }
  /** simple: 引数をすべて単一の値で受け取る関数 */
  function simple(names, min, max, run) { raw(names, min, max, (args, ctx) => apply(args, ctx, values => run(values, ctx))); }
  const many = Infinity;

  /** SUM などの数値: 範囲内の文字や空白は無視し、直接書いた値は数値に変換する */
  function numbers(args, ctx) {
    const out = [];
    for (const a of args) {
      if (a instanceof Ref || Array.isArray(a)) {
        for (const v of flat(a, ctx)) {
          if (v instanceof FormulaError) throw v;
          if (typeof v === "number") out.push(v);
        }
      } else out.push(num(scalar(a, ctx)));
    }
    return out;
  }
  const sum = list => fix(list.reduce((a, b) => a + b, 0));
  const average = list => { if (!list.length) throw err(DIV); return sum(list) / list.length; };
  const largest = list => list.reduce((a, b) => Math.max(a, b), list.length ? -Infinity : 0);
  const smallest = list => list.reduce((a, b) => Math.min(a, b), list.length ? Infinity : 0);
  const ascending = list => [...list].sort((a, b) => a - b);
  function variance(list, sample) {
    if (list.length < (sample ? 2 : 1)) throw err(DIV);
    const mean = list.reduce((a, b) => a + b, 0) / list.length;
    return list.reduce((a, b) => a + (b - mean) ** 2, 0) / (list.length - (sample ? 1 : 0));
  }
  function percentile(list, p) {
    if (!list.length || p < 0 || p > 1) throw err(NUM);
    const s = ascending(list), k = p * (s.length - 1), low = Math.floor(k);
    return s[low] + (k - low) * ((s[low + 1] ?? s[low]) - s[low]);
  }
  function aggregate(names, fn) { raw(names, 1, many, (args, ctx) => fn(numbers(args, ctx))); }
  aggregate("SUM", sum);
  aggregate("AVERAGE", average);
  aggregate("MAX", largest);
  aggregate("MIN", smallest);
  aggregate("PRODUCT", list => list.length ? list.reduce((a, b) => a * b, 1) : 0);
  aggregate("SUMSQ", list => sum(list.map(v => v * v)));
  aggregate("MEDIAN", list => percentile(list, 0.5));
  aggregate("STDEV STDEV.S", list => Math.sqrt(variance(list, true)));
  aggregate("STDEVP STDEV.P", list => Math.sqrt(variance(list, false)));
  aggregate("VAR VAR.S", list => variance(list, true));
  aggregate("VARP VAR.P", list => variance(list, false));
  aggregate("MODE MODE.SNGL", list => {
    const counts = new Map();
    for (const v of list) counts.set(v, (counts.get(v) || 0) + 1);
    const top = largest([...counts.values()]);
    if (top < 2) throw err(NA);
    return [...counts].find(([, n]) => n === top)[0];
  });
  function nth(list, k) { k = Math.ceil(k); if (k < 1 || k > list.length) throw err(NUM); return list[k - 1]; }
  raw("LARGE", 2, 2, ([a, k], ctx) => nth(ascending(numbers([a], ctx)).reverse(), num(scalar(k, ctx))));
  raw("SMALL", 2, 2, ([a, k], ctx) => nth(ascending(numbers([a], ctx)), num(scalar(k, ctx))));
  raw("PERCENTILE PERCENTILE.INC", 2, 2, ([a, p], ctx) => percentile(numbers([a], ctx), num(scalar(p, ctx))));
  raw("QUARTILE QUARTILE.INC", 2, 2, ([a, q], ctx) => percentile(numbers([a], ctx), Math.trunc(num(scalar(q, ctx))) / 4));
  raw("RANK RANK.EQ", 2, 3, ([v, a, order], ctx) => {
    const target = num(scalar(v, ctx)), list = numbers([a], ctx), up = order !== undefined && num(scalar(order, ctx)) !== 0;
    if (!list.includes(target)) throw err(NA);
    return list.filter(x => up ? x < target : x > target).length + 1;
  });
  raw("COUNT", 1, many, (args, ctx) => args.reduce((n, a) => n + (a instanceof Ref || Array.isArray(a)
    ? flat(a, ctx).filter(v => typeof v === "number").length
    : typeof a === "number" || typeof a === "boolean" || (typeof a === "string" && parseNumber(a) !== null) ? 1 : 0), 0));
  raw("COUNTA", 1, many, (args, ctx) => args.reduce((n, a) => n + flat(a, ctx).filter(v => v !== null).length, 0));
  raw("COUNTBLANK", 1, 1, ([a], ctx) => {
    const [rows, cols] = sizeOf(a);
    return rows * cols - flat(a, ctx).filter(v => v !== null && v !== "").length;
  });
  raw("SUBTOTAL", 2, many, ([code, ...refs], ctx) => {
    const kind = num(scalar(code, ctx)) % 100;
    const cells = [];
    for (const ref of refs) {
      if (!(ref instanceof Ref)) throw err(VALUE);
      const box = clip(ref, ctx);
      for (let r = box.r1; r <= box.r2; r++) for (let c = box.c1; c <= box.c2; c++) {
        if (!ctx.host.isSubtotal(ref.sheet, r, c)) cells.push(ctx.host.cell(ref.sheet, r, c));
      }
    }
    const names = {1: "AVERAGE", 2: "COUNT", 3: "COUNTA", 4: "MAX", 5: "MIN", 6: "PRODUCT", 7: "STDEV", 8: "STDEVP", 9: "SUM", 10: "VAR", 11: "VARP"};
    if (!names[kind]) throw err(VALUE);
    return FUNCTIONS[names[kind]].run([{type: "const", value: [cells.length ? cells : [null]]}], ctx);
  });

  /* 条件付き集計 */
  const cellAt = (ref, r, c, ctx) => ctx.host.cell(ref.sheet, ref.r1 + r, ref.c1 + c);
  /** 条件をすべて満たす位置を [行, 列] で返す */
  function matches(pairs, ctx) {
    if (pairs.length % 2) throw err(VALUE);
    const tests = [];
    for (let i = 0; i < pairs.length; i += 2) {
      if (!(pairs[i] instanceof Ref)) throw err(VALUE);
      let want = pairs[i + 1];
      if (ctx.array && isMulti(want)) throw new Unsupported("配列の条件");
      if (want instanceof Ref) want = single(want, ctx);
      else if (Array.isArray(want)) want = want[0][0];
      tests.push([pairs[i], criterion(want)]);
    }
    const [rows, cols] = sizeOf(tests[0][0]);
    if (tests.some(([ref]) => ref.rows !== rows || ref.cols !== cols)) throw err(VALUE);
    let maxR = 0, maxC = 0;
    for (const [ref] of tests) {
      const box = clip(ref, ctx);
      maxR = Math.max(maxR, box.r2 - box.r1); maxC = Math.max(maxC, box.c2 - box.c1);
    }
    const hits = [];
    for (let r = 0; r <= maxR; r++) for (let c = 0; c <= maxC; c++) {
      if (tests.every(([ref, test]) => test(cellAt(ref, r, c, ctx)))) hits.push([r, c]);
    }
    return hits;
  }
  function picked(target, hits, ctx) {
    if (!(target instanceof Ref)) throw err(VALUE);
    const out = [];
    for (const [r, c] of hits) {
      const v = cellAt(target, r, c, ctx);
      if (v instanceof FormulaError) throw v;
      if (typeof v === "number") out.push(v);
    }
    return out;
  }
  raw("COUNTIFS", 2, many, (args, ctx) => matches(args, ctx).length);
  raw("COUNTIF", 2, 2, ([ref, want], ctx) => {
    // 使用範囲の外の空白セルも、空白を数える条件では対象になる
    const hits = matches([ref, want], ctx).length, box = clip(ref, ctx);
    const outside = ref.rows * ref.cols - (box.r2 - box.r1 + 1) * (box.c2 - box.c1 + 1);
    return hits + (outside && criterion(scalar(want, ctx))(null) ? outside : 0);
  });
  raw("SUMIF", 2, 3, ([ref, want, target = ref], ctx) => sum(picked(target, matches([ref, want], ctx), ctx)));
  raw("AVERAGEIF", 2, 3, ([ref, want, target = ref], ctx) => average(picked(target, matches([ref, want], ctx), ctx)));
  function conditional(name, fn) {
    raw(name, 3, many, ([target, ...pairs], ctx) => {
      const hits = matches(pairs, ctx);
      if (String(sizeOf(target)) !== String(sizeOf(pairs[0]))) throw err(VALUE);
      return fn(picked(target, hits, ctx));
    });
  }
  conditional("SUMIFS", sum);
  conditional("AVERAGEIFS", average);
  conditional("MAXIFS", largest);
  conditional("MINIFS", smallest);
  raw("SUMPRODUCT", 1, many, (args, ctx) => {
    if (args.some(a => String(sizeOf(a)) !== String(sizeOf(args[0])))) throw err(VALUE);
    const ms = args.map(a => matrix(a, ctx));
    let total = 0;
    ms[0].forEach((row, r) => row.forEach((_, c) => {
      total += ms.reduce((p, m) => {
        const v = (m[r] || [])[c] ?? null;
        if (v instanceof FormulaError) throw v;
        return p * (typeof v === "number" ? v : 0);
      }, 1);
    }));
    return fix(total);
  });

  /* 数学 */
  function shift(x, digits, fn) {
    const scale = 10 ** Math.trunc(digits);
    return Math.sign(x) * fix(fn(fix(Math.abs(x) * scale)) / scale);
  }
  const math = (names, min, max, fn) => simple(names, min, max, args => finite(fn(...args.map(num))));
  math("ROUND", 2, 2, (x, d) => shift(x, d, Math.round));
  math("ROUNDUP", 2, 2, (x, d) => shift(x, d, Math.ceil));
  math("ROUNDDOWN", 2, 2, (x, d) => shift(x, d, Math.floor));
  math("TRUNC", 1, 2, (x, d = 0) => shift(x, d, Math.floor));
  math("INT", 1, 1, x => Math.floor(fix(x)));
  math("MOD", 2, 2, (a, b) => { if (b === 0) throw err(DIV); return fix(a - b * Math.floor(fix(a / b))); });
  math("QUOTIENT", 2, 2, (a, b) => { if (b === 0) throw err(DIV); return Math.trunc(fix(a / b)); });
  math("MROUND", 2, 2, (x, m) => { if (m === 0) return 0; if (x * m < 0) throw err(NUM); return fix(Math.round(fix(x / m)) * m); });
  math("CEILING CEILING.MATH", 1, 2, (x, s = 1) => s === 0 ? 0 : fix(Math.ceil(fix(x / Math.abs(s))) * Math.abs(s)));
  math("FLOOR FLOOR.MATH", 1, 2, (x, s = 1) => { if (s === 0) throw err(DIV); return fix(Math.floor(fix(x / Math.abs(s))) * Math.abs(s)); });
  math("EVEN", 1, 1, x => Math.sign(x) * Math.ceil(Math.abs(x) / 2) * 2);
  math("ODD", 1, 1, x => x === 0 ? 1 : Math.sign(x) * (Math.ceil((Math.abs(x) - 1) / 2) * 2 + 1));
  math("ABS", 1, 1, Math.abs);
  math("SIGN", 1, 1, Math.sign);
  math("SQRT", 1, 1, Math.sqrt);
  math("POWER", 2, 2, Math.pow);
  math("EXP", 1, 1, Math.exp);
  math("LN", 1, 1, Math.log);
  math("LOG10", 1, 1, Math.log10);
  math("LOG", 1, 2, (x, b = 10) => b === 10 ? Math.log10(x) : fix(Math.log(x) / Math.log(b)));
  math("PI", 0, 0, () => Math.PI);
  for (const name of ["sin", "cos", "tan", "asin", "acos", "atan"]) math(name.toUpperCase(), 1, 1, Math[name]);
  math("ATAN2", 2, 2, (x, y) => Math.atan2(y, x));
  math("RADIANS", 1, 1, x => x * Math.PI / 180);
  math("DEGREES", 1, 1, x => x * 180 / Math.PI);
  math("FACT", 1, 1, x => { if (x < 0) throw err(NUM); let n = 1; for (let i = 2; i <= Math.min(x, 171); i++) n *= i; return n; });
  math("COMBIN", 2, 2, (n, k) => {
    n = Math.trunc(n); k = Math.trunc(k);
    if (k < 0 || n < k) throw err(NUM);
    k = Math.min(k, n - k);
    let x = 1;
    for (let i = 1; i <= k && Number.isFinite(x); i++) x = x * (n - k + i) / i;
    return Math.round(x);
  });
  const gcd = (a, b) => b ? gcd(b, a % b) : a;
  aggregate("GCD", list => list.map(Math.trunc).reduce(gcd, 0));
  aggregate("LCM", list => list.map(Math.trunc).reduce((a, b) => a && b ? a * b / gcd(a, b) : 0, 1));
  math("RAND", 0, 0, () => Math.random());
  math("RANDBETWEEN", 2, 2, (a, b) => { a = Math.ceil(a); b = Math.floor(b); if (b < a) throw err(NUM); return a + Math.floor(Math.random() * (b - a + 1)); });
  math("PMT", 3, 5, (rate, n, pv, fv = 0, due = 0) => {
    if (n === 0) throw err(NUM);
    if (rate === 0) return -(pv + fv) / n;
    const g = (1 + rate) ** n;
    return -rate * (pv * g + fv) / ((1 + rate * (due ? 1 : 0)) * (g - 1));
  });
  math("FV", 3, 5, (rate, n, pmt, pv = 0, due = 0) => {
    const g = (1 + rate) ** n;
    return rate === 0 ? -(pv + pmt * n) : -(pv * g + pmt * (1 + rate * (due ? 1 : 0)) * (g - 1) / rate);
  });
  math("PV", 3, 5, (rate, n, pmt, fv = 0, due = 0) => {
    const g = (1 + rate) ** n;
    return rate === 0 ? -(fv + pmt * n) : -(fv + pmt * (1 + rate * (due ? 1 : 0)) * (g - 1) / rate) / g;
  });

  /* 論理 */
  function value(node, ctx) {
    const v = ev(node, ctx);
    if (ctx.array && isMulti(v)) throw new Unsupported("配列の計算");
    return scalar(v, ctx);
  }
  lazy("IF", 2, 3, ([test, yes, no], ctx) => bool(value(test, ctx)) ? ev(yes, ctx) : no ? ev(no, ctx) : false);
  lazy("IFS", 2, many, (args, ctx) => {
    if (args.length % 2) throw err(VALUE);
    for (let i = 0; i < args.length; i += 2) if (bool(value(args[i], ctx))) return ev(args[i + 1], ctx);
    throw err(NA);
  });
  lazy("SWITCH", 3, many, ([target, ...rest], ctx) => {
    const v = value(target, ctx);
    for (let i = 0; i + 1 < rest.length; i += 2) if (compare(v, value(rest[i], ctx)) === 0) return ev(rest[i + 1], ctx);
    if (rest.length % 2) return ev(rest[rest.length - 1], ctx);
    throw err(NA);
  });
  lazy("IFERROR", 2, 2, ([a, b], ctx) => { const v = caught(() => value(a, ctx)); return v instanceof FormulaError ? ev(b, ctx) : v; });
  lazy("IFNA", 2, 2, ([a, b], ctx) => {
    const v = caught(() => value(a, ctx));
    if (!(v instanceof FormulaError)) return v;
    if (v.code !== NA) throw v;
    return ev(b, ctx);
  });
  function bools(args, ctx) {
    const out = [];
    for (const a of args) {
      if (a instanceof Ref || Array.isArray(a)) {
        for (const v of flat(a, ctx)) {
          if (v instanceof FormulaError) throw v;
          if (typeof v === "boolean" || typeof v === "number") out.push(Boolean(v));
        }
      } else out.push(bool(a));
    }
    if (!out.length) throw err(VALUE);
    return out;
  }
  raw("AND", 1, many, (args, ctx) => bools(args, ctx).every(Boolean));
  raw("OR", 1, many, (args, ctx) => bools(args, ctx).some(Boolean));
  raw("XOR", 1, many, (args, ctx) => bools(args, ctx).filter(Boolean).length % 2 === 1);
  simple("NOT", 1, 1, ([a]) => !bool(a));
  lazy("TRUE", 0, 0, () => true);
  lazy("FALSE", 0, 0, () => false);

  /* 検索 */
  const sameType = (a, b) => typeof a === typeof b && a !== null && !(a instanceof FormulaError);
  function exactTest(want) {
    if (typeof want === "string" && /[*?~]/.test(want)) {
      const re = new RegExp(`^${wildcard(want)}$`, "i");
      return v => typeof v === "string" && re.test(v);
    }
    if (want === null) want = 0;
    return v => sameType(v, want) && compare(v, want) === 0;
  }
  /** 並べ替え済みの一覧から、want 以下で最後の位置 */
  function lastNotGreater(list, want) {
    let at = -1;
    list.forEach((v, i) => { if (sameType(v, want) && compare(v, want) <= 0) at = i; });
    return at;
  }
  function found(index) { if (index < 0) throw err(NA); return index; }
  function lookup(byColumn) {
    return ([want, table, index, approx], ctx) => {
      want = scalar(want, ctx) ?? 0;
      const n = Math.trunc(num(scalar(index, ctx))), m = matrix(table, ctx);
      const [rows, cols] = sizeOf(table);
      if (n < 1) throw err(VALUE);
      if (n > (byColumn ? cols : rows)) throw err(REF);
      const keys = byColumn ? m.map(row => row[0]) : m[0];
      const near = approx === undefined || bool(scalar(approx, ctx));
      const at = found(near ? lastNotGreater(keys, want) : keys.findIndex(exactTest(want)));
      return (byColumn ? m[at][n - 1] : (m[n - 1] || [])[at]) ?? null;
    };
  }
  raw("VLOOKUP", 3, 4, lookup(true));
  raw("HLOOKUP", 3, 4, lookup(false));
  raw("LOOKUP", 2, 3, ([want, keys, result = keys], ctx) => {
    const at = found(lastNotGreater(flat(keys, ctx), scalar(want, ctx) ?? 0));
    return flat(result, ctx)[at] ?? null;
  });
  raw("MATCH", 2, 3, ([want, list, type = 1], ctx) => {
    want = scalar(want, ctx) ?? 0;
    const keys = flat(list, ctx), mode = num(scalar(type, ctx));
    if (mode === 0) return found(keys.findIndex(exactTest(want))) + 1;
    if (mode > 0) return found(lastNotGreater(keys, want)) + 1;
    let at = -1;
    keys.forEach((v, i) => { if (sameType(v, want) && compare(v, want) >= 0) at = i; });
    return found(at) + 1;
  });
  function xfind(want, keys, mode, search) {
    const order = keys.map((_, i) => i);
    if (search < 0) order.reverse();
    const test = mode === 2 ? exactTest(want) : v => want === null ? v === null : sameType(v, want) && compare(v, want) === 0;
    const hit = order.find(i => test(keys[i]));
    if (hit !== undefined) return hit;
    if (mode !== 1 && mode !== -1) return -1;
    let best = -1;
    for (const i of order) {
      if (!sameType(keys[i], want) || compare(keys[i], want) * mode < 0) continue;
      if (best < 0 || compare(keys[i], keys[best]) * mode < 0) best = i;
    }
    return best;
  }
  raw("XMATCH", 2, 4, ([want, list, mode = 0, search = 1], ctx) =>
    found(xfind(scalar(want, ctx), flat(list, ctx), num(scalar(mode, ctx)), num(scalar(search, ctx)))) + 1);
  lazy("XLOOKUP", 3, 6, ([want, keys, result, missing, mode, search], ctx) => {
    const option = (node, fallback) => node && node.type !== "missing" ? num(value(node, ctx)) : fallback;
    const at = xfind(value(want, ctx), flat(ev(keys, ctx), ctx), option(mode, 0), option(search, 1));
    if (at < 0) { if (missing && missing.type !== "missing") return ev(missing, ctx); throw err(NA); }
    const target = ev(result, ctx), [rows, cols] = sizeOf(target);
    if (rows > 1 && cols > 1) throw new Unsupported("複数列のXLOOKUP");
    return flat(target, ctx)[at] ?? null;
  });
  raw("INDEX", 2, 3, ([area, row, col], ctx) => {
    let r = Math.trunc(num(scalar(row, ctx))), c = col === undefined ? null : Math.trunc(num(scalar(col, ctx)));
    const [rows, cols] = sizeOf(area);
    if (c === null) { if (rows === 1) { c = r; r = 1; } else c = cols === 1 ? 1 : 0; }
    if (r < 0 || c < 0 || r > rows || c > cols) throw err(REF);
    if (area instanceof Ref) {
      return new Ref(area.sheet, r ? area.r1 + r - 1 : area.r1, c ? area.c1 + c - 1 : area.c1, r ? area.r1 + r - 1 : area.r2, c ? area.c1 + c - 1 : area.c2);
    }
    const m = matrix(area, ctx).filter((_, i) => !r || i === r - 1).map(line => c ? [line[c - 1]] : line);
    return m.length === 1 && m[0].length === 1 ? m[0][0] : m;
  });
  lazy("CHOOSE", 2, many, ([index, ...list], ctx) => {
    const n = Math.trunc(num(value(index, ctx)));
    if (n < 1 || n > list.length) throw err(VALUE);
    return ev(list[n - 1], ctx);
  });
  raw("OFFSET", 3, 5, ([ref, dr, dc, h, w], ctx) => {
    if (!(ref instanceof Ref)) throw err(VALUE);
    const n = (v, fallback) => v === undefined || v === null ? fallback : Math.trunc(num(scalar(v, ctx)));
    const r = ref.r1 + n(dr, 0), c = ref.c1 + n(dc, 0), rows = n(h, ref.rows), cols = n(w, ref.cols);
    if (rows < 1 || cols < 1) throw err(REF);
    return new Ref(ref.sheet, r, c, r + rows - 1, c + cols - 1);
  });
  raw("INDIRECT", 1, 2, ([text], ctx) => {
    let node;
    try { node = parse(str(scalar(text, ctx))); } catch (e) { throw err(REF); }
    if (node.type !== "ref") throw err(REF);
    return ev(node, ctx);
  });
  function position(name, key, own) {
    lazy(name, 0, 1, ([a], ctx) => {
      if (!a) return ctx[own] + 1;
      const v = ev(a, ctx);
      if (!(v instanceof Ref)) throw err(VALUE);
      if (ctx.array && isMulti(v)) throw new Unsupported(name);
      return v[key] + 1;
    });
  }
  position("ROW", "r1", "row");
  position("COLUMN", "c1", "col");
  raw("ROWS", 1, 1, ([a]) => sizeOf(a)[0]);
  raw("COLUMNS", 1, 1, ([a]) => sizeOf(a)[1]);

  /* 文字列 */
  const length = v => { const n = Math.trunc(num(v)); if (n < 0) throw err(VALUE); return n; };
  const start = v => { const n = length(v); if (n < 1) throw err(VALUE); return n; };
  simple("LEFT", 1, 2, ([s, n = 1]) => str(s).slice(0, length(n)));
  simple("RIGHT", 1, 2, ([s, n = 1]) => { const k = length(n); return k ? str(s).slice(-k) : ""; });
  simple("MID", 3, 3, ([s, from, n]) => str(s).slice(start(from) - 1, start(from) - 1 + length(n)));
  simple("LEN", 1, 1, ([s]) => str(s).length);
  simple("UPPER", 1, 1, ([s]) => str(s).toUpperCase());
  simple("LOWER", 1, 1, ([s]) => str(s).toLowerCase());
  simple("PROPER", 1, 1, ([s]) => str(s).toLowerCase().replace(/\p{L}+/gu, w => w[0].toUpperCase() + w.slice(1)));
  simple("TRIM", 1, 1, ([s]) => str(s).replace(/ +/g, " ").replace(/^ | $/g, ""));
  simple("CLEAN", 1, 1, ([s]) => str(s).replace(/[\x00-\x1f]/g, ""));
  simple("EXACT", 2, 2, ([a, b]) => str(a) === str(b));
  simple("REPT", 2, 2, ([s, n]) => { if (str(s).length * length(n) > 32767) throw err(VALUE); return str(s).repeat(length(n)); });
  simple("SUBSTITUTE", 3, 4, ([s, from, to, hit]) => {
    if (str(from) === "") return str(s);
    const parts = str(s).split(str(from));
    if (hit === undefined) return parts.join(str(to));
    const n = start(hit);
    return n >= parts.length ? str(s) : parts.slice(0, n).join(str(from)) + str(to) + parts.slice(n).join(str(from));
  });
  simple("REPLACE", 4, 4, ([s, from, n, to]) => str(s).slice(0, start(from) - 1) + str(to) + str(s).slice(start(from) - 1 + length(n)));
  simple("FIND", 2, 3, ([what, s, from = 1]) => { const at = str(s).indexOf(str(what), start(from) - 1); if (at < 0) throw err(VALUE); return at + 1; });
  simple("SEARCH", 2, 3, ([what, s, from = 1]) => {
    const at = str(s).slice(start(from) - 1).search(new RegExp(wildcard(str(what)), "i"));
    if (at < 0) throw err(VALUE);
    return at + start(from);
  });
  simple("TEXT", 2, 2, ([v, format], ctx) => {
    const n = typeof v === "string" ? parseNumber(v) : v === null ? 0 : v;
    return n === null ? v : ctx.host.format(str(format), n);
  });
  simple("VALUE", 1, 1, ([v]) => num(v));
  simple("DATEVALUE", 1, 1, ([v]) => { const n = parseDate(str(v)); if (n === null) throw err(VALUE); return Math.floor(n); });
  simple("TIMEVALUE", 1, 1, ([v]) => { const n = parseTime(str(v)); if (n === null) throw err(VALUE); return n % 1; });
  simple("UNICHAR", 1, 1, ([n]) => { const k = start(n); if (k > 0x10ffff) throw err(VALUE); return String.fromCodePoint(k); });
  simple("CHAR", 1, 1, ([n]) => { const k = start(n); if (k > 127) throw new Unsupported("CHAR"); return String.fromCharCode(k); });
  simple("UNICODE", 1, 1, ([s]) => { if (str(s) === "") throw err(VALUE); return str(s).codePointAt(0); });
  simple("CODE", 1, 1, ([s]) => { if (str(s) === "") throw err(VALUE); const k = str(s).charCodeAt(0); if (k > 127) throw new Unsupported("CODE"); return k; });
  simple("T", 1, 1, ([v]) => typeof v === "string" ? v : "");
  simple("CONCATENATE", 1, many, args => args.map(str).join(""));
  raw("CONCAT", 1, many, (args, ctx) => args.flatMap(a => flat(a, ctx)).map(str).join(""));
  raw("TEXTJOIN", 3, many, ([sep, skip, ...args], ctx) => {
    const list = args.flatMap(a => flat(a, ctx)).map(str);
    return (bool(scalar(skip, ctx)) ? list.filter(s => s !== "") : list).join(str(scalar(sep, ctx)));
  });

  /* 日付 */
  const whole = v => Math.floor(num(v));
  function now() {
    const d = new Date();
    return serial(d.getFullYear(), d.getMonth(), d.getDate()) + (d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds()) / 86400;
  }
  lazy("TODAY", 0, 0, () => Math.floor(now()));
  lazy("NOW", 0, 0, now);
  math("DATE", 3, 3, (y, m, d) => { const n = serial(Math.trunc(y) + (y < 1900 ? 1900 : 0), Math.trunc(m) - 1, Math.trunc(d)); if (n < 0) throw err(NUM); return n; });
  math("TIME", 3, 3, (h, m, s) => ((h * 3600 + m * 60 + s) / 86400) % 1);
  simple("YEAR", 1, 1, ([v]) => toDate(whole(v)).getUTCFullYear());
  simple("MONTH", 1, 1, ([v]) => toDate(whole(v)).getUTCMonth() + 1);
  simple("DAY", 1, 1, ([v]) => toDate(whole(v)).getUTCDate());
  const seconds = v => Math.round((num(v) % 1) * 86400) % 86400;
  simple("HOUR", 1, 1, ([v]) => Math.floor(seconds(v) / 3600));
  simple("MINUTE", 1, 1, ([v]) => Math.floor(seconds(v) / 60) % 60);
  simple("SECOND", 1, 1, ([v]) => seconds(v) % 60);
  const weekday = n => toDate(n).getUTCDay(); // 0 = 日曜
  simple("WEEKDAY", 1, 2, ([v, type = 1]) => {
    const d = weekday(whole(v)), t = num(type);
    if (t === 1) return d + 1;
    if (t === 2) return (d + 6) % 7 + 1;
    if (t === 3) return (d + 6) % 7;
    if (t >= 11 && t <= 17) return (d - (t - 10) + 7) % 7 + 1;
    throw err(NUM);
  });
  simple("WEEKNUM", 1, 2, ([v, type = 1]) => {
    const n = whole(v), first = serial(toDate(n).getUTCFullYear(), 0, 1), t = num(type);
    if (t !== 1 && t !== 2) throw new Unsupported("WEEKNUM");
    return Math.floor((n - first + (weekday(first) + (t === 2 ? 6 : 0)) % 7) / 7) + 1;
  });
  simple("EDATE", 2, 2, ([v, n]) => {
    const d = toDate(whole(v)), y = d.getUTCFullYear(), m = d.getUTCMonth() + Math.trunc(num(n));
    return Math.min(serial(y, m, d.getUTCDate()), serial(y, m + 1, 0));
  });
  simple("EOMONTH", 2, 2, ([v, n]) => { const d = toDate(whole(v)); return serial(d.getUTCFullYear(), d.getUTCMonth() + Math.trunc(num(n)) + 1, 0); });
  simple("DAYS", 2, 2, ([end, begin]) => whole(end) - whole(begin));
  simple("DATEDIF", 3, 3, ([begin, end, unit]) => {
    const a = whole(begin), b = whole(end), x = toDate(a), y = toDate(b), kind = str(unit).toUpperCase();
    if (a > b) throw err(NUM);
    const months = (y.getUTCFullYear() - x.getUTCFullYear()) * 12 + y.getUTCMonth() - x.getUTCMonth() - (y.getUTCDate() < x.getUTCDate() ? 1 : 0);
    if (kind === "D") return b - a;
    if (kind === "M") return months;
    if (kind === "Y") return Math.floor(months / 12);
    if (kind === "YM") return months % 12;
    throw new Unsupported(`DATEDIF ${kind}`);
  });
  const holidaySet = (ref, ctx) => new Set(ref === undefined ? [] : numbers([ref], ctx).map(Math.floor));
  const isWorkday = (n, holidays) => ![0, 6].includes(weekday(n)) && !holidays.has(n);
  raw("NETWORKDAYS", 2, 3, ([begin, end, days], ctx) => {
    let a = whole(scalar(begin, ctx)), b = whole(scalar(end, ctx)), sign = 1, count = 0;
    if (a > b) { [a, b] = [b, a]; sign = -1; }
    if (b - a > 200000) throw err(NUM);
    const holidays = holidaySet(days, ctx);
    for (let n = a; n <= b; n++) if (isWorkday(n, holidays)) count++;
    return count * sign;
  });
  raw("WORKDAY", 2, 3, ([begin, count, days], ctx) => {
    let n = whole(scalar(begin, ctx)), left = Math.trunc(num(scalar(count, ctx)));
    if (Math.abs(left) > 100000) throw err(NUM);
    const step = Math.sign(left), holidays = holidaySet(days, ctx);
    while (left) { n += step; if (isWorkday(n, holidays)) left -= step; }
    return n;
  });

  /* 情報 */
  const info = (name, test) => lazy(name, 1, 1, ([a], ctx) => test(caught(() => value(a, ctx))));
  info("ISBLANK", v => v === null);
  info("ISNUMBER", v => typeof v === "number");
  info("ISTEXT", v => typeof v === "string");
  info("ISNONTEXT", v => typeof v !== "string");
  info("ISLOGICAL", v => typeof v === "boolean");
  info("ISERROR", v => v instanceof FormulaError);
  info("ISERR", v => v instanceof FormulaError && v.code !== NA);
  info("ISNA", v => v instanceof FormulaError && v.code === NA);
  simple("ISEVEN", 1, 1, ([v]) => Math.trunc(num(v)) % 2 === 0);
  simple("ISODD", 1, 1, ([v]) => Math.trunc(num(v)) % 2 !== 0);
  lazy("NA", 0, 0, () => { throw err(NA); });
  simple("N", 1, 1, ([v]) => typeof v === "number" ? v : v === true ? 1 : 0);

  const ERAS = [[43586, "令和", "令", "R", 2018], [32516, "平成", "平", "H", 1988], [9856, "昭和", "昭", "S", 1925], [4595, "大正", "大", "T", 1911]];
  /** 曜日 (aaa)・和暦 (ggge)・「年」「円」などを、SheetJS が扱える引用符付きの書式に直す */
  function japaneseFormat(format, v) {
    const parts = format.split(/("[^"]*"|\\.|\[[^\]]*\])/);
    const era = typeof v === "number" && parts.some((p, i) => i % 2 === 0 && /g/.test(p) && /e/.test(p)) ? ERAS.find(e => v >= e[0]) : null;
    return parts.map((part, i) => {
      if (i % 2) return part;
      let out = part.replace(/[^\x00-\x7f]+/g, '"$&"');
      if (typeof v === "number" && v >= 0) out = out.replace(/a{3,4}/g, m => `"${"日月火水木金土"[toDate(Math.floor(v)).getUTCDay()]}${m.length === 4 ? "曜日" : ""}"`);
      if (era) {
        const year = String(toDate(v).getUTCFullYear() - era[4]);
        out = out.replace(/("[^"]*")|(g{1,3})|(e{1,2})/g, (m, quoted, g, e) => quoted || (g ? `"${era[4 - g.length]}"` : `"${e.length === 2 ? year.padStart(2, "0") : year}"`));
      }
      return out;
    }).join("");
  }

  // ファイル内では接頭辞を付けて保存する必要がある、新しい関数
  const NEWER = new Set(("CEILING.MATH CONCAT DAYS FLOOR.MATH IFNA IFS MAXIFS MINIFS MODE.SNGL PERCENTILE.INC QUARTILE.INC RANK.EQ " +
    "STDEV.P STDEV.S SWITCH TEXTJOIN UNICHAR UNICODE VAR.P VAR.S XLOOKUP XMATCH XOR").split(" "));
  /** 入力した数式 → ファイルに保存する形。文字列の中は変えない */
  function toFile(source) {
    return source.split(/("(?:[^"]|"")*"|'(?:[^']|'')*')/).map((part, i) => i % 2 ? part
      : part.replace(/(?:_xlfn\.)?(?:_xlws\.)?([\p{L}_][\p{L}\p{N}_.]*)(?=\s*\()/giu, (_, name) => (NEWER.has(name.toUpperCase()) ? "_xlfn." : "") + name.toUpperCase())).join("");
  }
  const MOVABLE = new RegExp("(?<![\\p{L}\\p{N}_.$])(?:" + [
    "(\\$?)([A-Za-z]{1,3})(\\$?)([1-9]\\d{0,6})(?![\\p{L}\\p{N}_(.!])",
    "(\\$?)([A-Za-z]{1,3}):(\\$?)([A-Za-z]{1,3})(?![\\p{L}\\p{N}_(.!])",
    "(\\$?)([1-9]\\d{0,6}):(\\$?)([1-9]\\d{0,6})(?![\\p{L}\\p{N}_.])",
  ].join("|") + ")", "gu");
  /** 数式を別のセルへ写すときに、$ の付いていない番地をずらす */
  function moveRefs(source, rows, cols) {
    const row = (fixed, text) => { const n = Number(text) + (fixed ? 0 : rows); return n < 1 || n > MAX_ROW + 1 ? null : fixed + n; };
    const col = (fixed, text) => { const n = colIndex(text) + (fixed ? 0 : cols); return n < 0 || n > MAX_COL ? null : fixed + colName(n); };
    const join = (a, b, mark) => a === null || b === null ? REF : a + mark + b;
    return source.split(/("(?:[^"]|"")*"|'(?:[^']|'')*')/).map((part, i) => i % 2 ? part : part.replace(MOVABLE, (...m) =>
      m[2] ? join(col(m[1], m[2]), row(m[3], m[4]), "") : m[6] ? join(col(m[5], m[6]), col(m[7], m[8]), ":") : join(row(m[9], m[10]), row(m[11], m[12]), ":"))).join("");
  }
  /** ファイル内の数式 → 画面に見せる形 */
  const toDisplay = source => source.replace(/_xlfn\.(?:_xlws\.)?/gi, "");

  return {
    parse, evaluate, unknownFunctions, toFile, toDisplay, shift: moveRefs, japaneseFormat, parseNumber, parseDate, parseTime, colName, colIndex,
    FormulaError, Unsupported, Cycle, ParseError, functionNames: Object.keys(FUNCTIONS).sort(),
  };
});
