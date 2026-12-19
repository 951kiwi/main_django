// 実行: node --test app_NAS/formula.test.cjs
const test = require("node:test");
const assert = require("node:assert/strict");
const F = require("../static/nas/js/formula.js");

//        A   B       C      D(日付 2026/12/19 = 46375)
const DATA = [
  [10, "りんご", true, 46375],
  [20, "みかん", null, 46376],
  [30, "りんご", "", 46377],
  [null, "Apple", "5", 46388],
];
const SHEETS = {Sheet1: DATA, "売上 1": [[7]]};
function calc(source, row = 9, col = 9) {
  const host = {
    cell: (s, r, c) => (SHEETS[s][r] || [])[c] ?? null,
    bounds: s => ({r: SHEETS[s].length - 1, c: 3}),
    sheet: n => Object.keys(SHEETS).find(k => k.toLowerCase() === n.toLowerCase()) ?? null,
    name: n => n === "税率" ? "0.1" : null,
    isSubtotal: () => false,
    format: (f, v) => `${f}:${v}`,
  };
  try { return F.evaluate(F.parse(source), {host, sheet: "Sheet1", row, col}); }
  catch (e) { if (e instanceof F.FormulaError) return e.code; throw e; }
}
function table(name, cases) {
  test(name, () => {
    for (const [source, want] of cases) {
      const got = calc(source);
      if (typeof want === "number" && typeof got === "number") assert.ok(Math.abs(got - want) < 1e-9, `${source} → ${got}（期待 ${want}）`);
      else assert.equal(got, want, source);
    }
  });
}

table("演算子", [
  ["1+2*3", 7], ["(1+2)*3", 9], ["-2^2", 4], ["2^3^2", 64], ["10%", 0.1], ["50%*A1", 5], ["0.1+0.2=0.3", true], ["1/0", "#DIV/0!"],
  ['"a"&1&TRUE', "a1TRUE"], ['"A"="a"', true], ['"x"+1', "#VALUE!"], ['"3"+1', 4], ["A4+1", 1], ["1<>2", true], ['"1"=1', false], ["$A$1+a2", 30],
  ["'売上 1'!A1*2", 14], ["なし!A1", "#REF!"], ["A1*税率", 1], ["未定義", "#NAME?"], ["1e3+.5", 1000.5], ["3-1-1", 1],
]);
table("集計", [
  ["SUM(A1:A4)", 60], ["sum(a1:a4,5)", 65], ["SUM(A:A)", 60], ["SUM(1:1)", 46385], ["SUM(C1:C4)", 0], ['SUM("3",TRUE)', 4],
  ["AVERAGE(A1:A4)", 20], ["AVERAGE(B1:B4)", "#DIV/0!"], ["MAX(A1:A4)", 30], ["MIN(A1:A4)", 10], ["MAX(B1:B2)", 0],
  ["COUNT(A1:C4)", 3], ["COUNTA(C1:C4)", 3], ["COUNTBLANK(C1:C4)", 2], ["MEDIAN(1,2,3,10)", 2.5], ["MODE(1,2,2)", 2],
  ["LARGE(A1:A4,2)", 20], ["SMALL(A1:A4,1)", 10], ["LARGE(A1:A4,9)", "#NUM!"], ["RANK(20,A1:A4)", 2], ["RANK.EQ(10,A1:A4,1)", 1],
  ["STDEV.S(1,2,3,4)", 1.2909944487358056], ["VAR.P(1,2,3,4)", 1.25], ["SUBTOTAL(9,A1:A4)", 60], ["SUBTOTAL(103,B1:B4)", 4],
  ["PRODUCT(A1:A2)", 200], ["QUARTILE(A1:A3,1)", 15],
]);
table("条件付き集計", [
  ['SUMIF(B1:B4,"りんご",A1:A4)', 40], ['SUMIF(A1:A4,">=20")', 50], ['COUNTIF(B1:B4,"りん*")', 2], ['COUNTIF(B1:B4,"apple")', 1],
  ['COUNTIF(A1:A4,"<>10")', 3], ["COUNTIF(A1:A3,A2)", 1], ['COUNTIF(A:A,">5")', 3], ['SUMIFS(A1:A4,B1:B4,"りんご",A1:A4,">10")', 30],
  ['COUNTIFS(B1:B4,"りんご",A1:A4,10)', 1], ['AVERAGEIF(B1:B4,"りんご",A1:A4)', 20], ['AVERAGEIFS(A1:A4,A1:A4,">99")', "#DIV/0!"],
  ['MAXIFS(A1:A4,B1:B4,"りんご")', 30], ['MINIFS(A1:A4,B1:B4,"りんご")', 10], ["SUMIFS(A1:A4,B1:B3,1)", "#VALUE!"],
  ["SUMPRODUCT(A1:A3,A1:A3)", 1400], ['SUMPRODUCT((B1:B3="りんご")*A1:A3)', 40], ["SUMPRODUCT((MONTH(D1:D4)=12)*1)", 3],
]);
table("論理", [
  ['IF(A1>5,"大","小")', "大"], ["IF(FALSE,1)", false], ["IF(TRUE,A1,1/0)", 10], ['IFS(A1>50,"a",TRUE,"b")', "b"],
  ['SWITCH(A1,10,"x","y")', "x"], ['SWITCH(9,10,"x","y")', "y"], ["AND(TRUE,A1>5)", true], ["OR(FALSE,A1>50)", false], ["XOR(TRUE,TRUE)", false],
  ["NOT(1)", false], ['IFERROR(1/0,"e")', "e"], ['IFNA(VLOOKUP("無",B1:B4,1,FALSE),"-")', "-"], ["IFNA(1/0,1)", "#DIV/0!"],
  ['IF(A1="","空","有")', "有"], ['IF(A4="","空","有")', "空"],
]);
table("検索", [
  ["VLOOKUP(20,A1:B4,2,FALSE)", "みかん"], ["VLOOKUP(25,A1:B4,2)", "みかん"], ["VLOOKUP(25,A1:B4,2,0)", "#N/A"], ["VLOOKUP(10,A1:B4,3,0)", "#REF!"],
  ["HLOOKUP(10,A1:D4,2,FALSE)", 20], ['INDEX(A1:A4,MATCH("みかん",B1:B4,0))', 20], ["INDEX(A1:B4,2,2)", "みかん"], ["SUM(INDEX(A1:B4,0,1))", 60],
  ["INDEX(A1:A4,9)", "#REF!"], ["INDEX({1,2;3,4},2,1)", 3], ["MATCH(25,A1:A3)", 2], ["MATCH(25,A1:A3,-1)", 3],
  ['XLOOKUP("みかん",B1:B4,A1:A4)', 20], ['XLOOKUP("無",B1:B4,A1:A4,"なし")', "なし"], ['XLOOKUP("無",B1:B4,A1:A4)', "#N/A"],
  ["XLOOKUP(25,A1:A3,B1:B3,,-1)", "みかん"], ['XLOOKUP("りんご",B1:B4,A1:A4,,0,-1)', 30], ['CHOOSE(2,"a","b")', "b"],
  ["SUM(OFFSET(A1,1,0,2,1))", 50], ['INDIRECT("A"&2)', 20], ["ROW()", 10], ["ROW(A3)", 3], ["COLUMN(C1)", 3], ["ROWS(A1:B4)", 4], ["COLUMNS(A1:B4)", 2],
]);
table("文字列", [
  ['LEFT("あいう",2)', "あい"], ['RIGHT("あいう",1)', "う"], ['RIGHT("abc",0)', ""], ['MID("abcde",2,3)', "bcd"], ['LEN("あいう")', 3],
  ['TRIM("  a   b ")', "a b"], ['SUBSTITUTE("aaa","a","b",2)', "aba"], ['SUBSTITUTE("a.a",".","-")', "a-a"], ['REPLACE("abcd",2,2,"X")', "aXd"],
  ['FIND("b","abc")', 2], ['FIND("B","abc")', "#VALUE!"], ['SEARCH("B","abc")', 2], ['TEXT(1.5,"0.00")', "0.00:1.5"], ['VALUE("1,234")', 1234],
  ["CONCAT(B1:B2)", "りんごみかん"], ['TEXTJOIN("、",TRUE,B1:B2,"")', "りんご、みかん"], ['UPPER("ab")&PROPER("john smith")', "ABJohn Smith"],
  ['"a""b"', 'a"b'], ['EXACT("a","A")', false], ['REPT("ab",2)', "abab"],
]);
table("数学", [
  ["ROUND(2.5,0)", 3], ["ROUND(-2.5,0)", -3], ["ROUND(1.005,2)", 1.01], ["ROUND(1234,-2)", 1200], ["ROUNDUP(1.21,1)", 1.3], ["ROUNDUP(-1.2,0)", -2],
  ["ROUNDDOWN(1.29,1)", 1.2], ["INT(-1.5)", -2], ["TRUNC(-1.5)", -1], ["MOD(-3,2)", 1], ["MOD(5,0)", "#DIV/0!"], ["CEILING(7,5)", 10], ["FLOOR(7,5)", 5],
  ["SQRT(16)", 4], ["SQRT(-1)", "#NUM!"], ["LOG(8,2)", 3], ["LOG10(1000)", 3], ["ABS(-3)", 3], ["COMBIN(5,2)", 10], ["FACT(5)", 120], ["GCD(12,18)", 6],
  ["LCM(4,6)", 12], ["PMT(0.01,12,-1000)", 88.84878867834166], ["EVEN(3)", 4], ["ODD(2)", 3],
]);
table("日付", [
  ["DATE(2026,12,19)", 46375], ["DATE(2026,13,1)", 46388], ["YEAR(D1)", 2026], ["MONTH(D1)", 12], ["DAY(D1)", 19], ["WEEKDAY(D1)", 7], ["WEEKDAY(D1,2)", 6],
  ["EDATE(DATE(2026,1,31),1)", 46081], ["EOMONTH(D1,0)", 46387], ['DATEDIF(DATE(2000,12,20),D1,"Y")', 25], ['DATEDIF(D1,D4,"D")', 13],
  ["NETWORKDAYS(DATE(2026,12,14),DATE(2026,12,20))", 5], ["WORKDAY(DATE(2026,12,18),1)", 46377], ['DATEVALUE("2026/12/19")', 46375],
  ['"2026/12/19"+1', 46376], ["HOUR(TIME(13,30,0))", 13], ["MINUTE(0.5625)", 30], ["DAYS(D2,D1)", 1], ["WEEKNUM(DATE(2026,1,4))", 2],
]);
table("情報", [["ISBLANK(A4)", true], ["ISNUMBER(A1)", true], ["ISTEXT(B1)", true], ["ISERROR(1/0)", true], ["ISNA(NA())", true], ["ISERR(NA())", false], ["ISODD(3)", true]]);

test("書き間違いは ParseError になる", () => {
  for (const source of ["SUM(A1", "1+", "(1", "1 2", "", "SUM(A1))", "*3", "~1"]) assert.throws(() => F.parse(source), F.ParseError, source);
});
test("対応外の数式は Unsupported になり、エラー値にしない", () => {
  for (const source of ["UNIQUE(A1:A3)", "IFERROR(NOSUCH(1),0)", "表1[列]", "constructor(1)", "SUMPRODUCT(1/COUNTIF(A1:A3,A1:A3))"]) {
    assert.throws(() => calc(source), F.Unsupported, source);
  }
  assert.deepEqual(F.unknownFunctions(F.parse("1+IF(A1,UNIQUE(A1:A3),-NOSUCH())")), ["UNIQUE", "NOSUCH"]);
});
test("新しい関数の接頭辞を付け外しする", () => {
  assert.equal(F.toFile('xlookup(1,A1:A2,B1:B2)&"ifs("&sum(1)'), '_xlfn.XLOOKUP(1,A1:A2,B1:B2)&"ifs("&SUM(1)');
  assert.equal(F.toDisplay("_xlfn.XLOOKUP(1,A1,B1)"), "XLOOKUP(1,A1,B1)");
  assert.equal(F.toFile("_xlfn.IFS(TRUE,1)"), "_xlfn.IFS(TRUE,1)");
  assert.equal(calc("_xlfn.IFS(TRUE,1)"), 1);
});
test("日本語の書式を引用符付きに直す", () => {
  for (const [format, value, want] of [
    ["yyyy年m月d日", 46375, 'yyyy"年"m"月"d"日"'], ["#,##0円", 1, '#,##0"円"'], ['yyyy"年"', 1, 'yyyy"年"'], ["m/d(aaa)", 46375, 'm/d("土")'], ["aaaa", 46376, '"日曜日"'],
    ["ggge年m月", 46375, '"令和""8""年"m"月"'], ["gee.m.d", 43585, '"H""31".m.d'], ["General", 1, "General"], ["0.0e+0", 1, "0.0e+0"], ['[$-411]ge.m.d;@', 46375, '[$-411]"R""8".m.d;@'],
  ]) assert.equal(F.japaneseFormat(format, value), want, format);
});
test("写した数式は $ のない番地だけがずれる", () => {
  for (const [source, rows, cols, want] of [
    ["A1+$B1+C$1+$D$1", 2, 1, "B3+$B3+D$1+$D$1"], ["SUM(A1:B2)", 1, 0, "SUM(A2:B3)"], ['LOG10(A1)&"A1"', 1, 0, 'LOG10(A2)&"A1"'],
    ["'A1 表'!B2+売上!C3+A1!B2", 1, 1, "'A1 表'!C3+売上!D4+A1!C3"], ["SUM(A:B)+SUM($A:C)+SUM(1:$2)", 1, 1, "SUM(B:C)+SUM($A:D)+SUM(2:$2)"],
    ["A1+B2", -1, 0, "#REF!+B1"], ["XFD1", 0, 1, "#REF!"], ["_xlfn.XLOOKUP(A1,B1:B9,1.5)", 0, 1, "_xlfn.XLOOKUP(B1,C1:C9,1.5)"],
  ]) assert.equal(F.shift(source, rows, cols), want, source);
});
