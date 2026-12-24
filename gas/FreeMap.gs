// =============================================================
//  自由マップ（画面: src/FreeMapView.jsx）
//    1枚 = シート FreeMaps の1行: id | owner | subcategory | name | updatedAt | data1 | data2 | …
//    data は { nodes, edges } の JSON。セルの上限(5万字)を避けるため 4万字ごとに data1, data2… に分ける
//    PJ の全件保存とは別に、1枚ずつ足す・書き換える・消す（他の端末との衝突を減らす）
//    仕事用メンバー（scope "work"）は kkr > 仕事 のマップだけ読み書きできる
// =============================================================

const SHEET_FREEMAPS = "FreeMaps";
const FREEMAPS_HEADERS = ["id", "owner", "subcategory", "name", "updatedAt", "data1"];
const FREEMAP_CHUNK_ = 40000;

function freeMapSheet_() {
  return getOrCreateSheet_(SHEET_FREEMAPS, FREEMAPS_HEADERS);
}

function readFreeMaps_(scope) {
  const sheet = freeMapSheet_();
  const out = [];
  getDataRows_(sheet).forEach(function (r) {
    const id = String(r[0] || "");
    if (!id) return;
    const m = { id: id, owner: String(r[1] || ""), subcategory: r[2] ? String(r[2]) : null, name: String(r[3] || ""), updatedAt: Number(r[4]) || 0 };
    if (scope === "work" && !isWorkItem_(m)) return;
    let json = "";
    for (let i = 5; i < r.length; i++) json += String(r[i] || "");
    let data = {};
    try { data = json ? JSON.parse(json) : {}; } catch (e) { data = {}; }
    m.nodes = Array.isArray(data.nodes) ? data.nodes : [];
    m.edges = Array.isArray(data.edges) ? data.edges : [];
    out.push(m);
  });
  return out;
}

// 見つかった行番号（2始まり）。無ければ 0
function findFreeMapRow_(sheet, id) {
  const last = sheet.getLastRow();
  if (last < 2) return 0;
  const ids = sheet.getRange(2, 1, last - 1, 1).getValues();
  for (let i = 0; i < ids.length; i++) if (String(ids[i][0]) === id) return i + 2;
  return 0;
}

function upsertFreeMap_(m, scope) {
  if (!m || !m.id) throw new Error("freeMapUpsert: id is required");
  const id = String(m.id);
  const sheet = freeMapSheet_();
  const row = findFreeMapRow_(sheet, id);
  if (scope === "work") {
    // 仕事用メンバーは仕事タブのマップだけ。既存の行が仕事タブ以外なら触らせない
    if (row) {
      const cur = sheet.getRange(row, 2, 1, 2).getValues()[0];
      if (!isWorkItem_({ owner: cur[0], subcategory: cur[1] })) throw new Error("このマップは操作できません");
    }
    m = Object.assign({}, m, { owner: WORK_OWNER, subcategory: WORK_SUB });
  }
  const json = JSON.stringify({ nodes: m.nodes || [], edges: m.edges || [] });
  const chunks = [];
  for (let i = 0; i < json.length; i += FREEMAP_CHUNK_) chunks.push(json.slice(i, i + FREEMAP_CHUNK_));
  if (!chunks.length) chunks.push("");
  const updatedAt = Number(m.updatedAt) || Date.now();
  const values = [id, String(m.owner || ""), m.subcategory || "", String(m.name || ""), updatedAt].concat(chunks);
  const target = row || sheet.getLastRow() + 1;
  // 前に長かった分(data列)の残りを消す
  const width = Math.max(values.length, row ? sheet.getLastColumn() : 0);
  while (values.length < width) values.push("");
  // data 列は文字列のまま入れる（数字だけ・= で始まる文字が式や数値に化けないように）
  sheet.getRange(target, 6, 1, width - 5).setNumberFormat("@");
  sheet.getRange(target, 1, 1, width).setValues([values]);
  if (sheet.getRange(1, width).getValue() === "") {
    const head = FREEMAPS_HEADERS.slice(0, 5);
    for (let i = 1; i <= width - 5; i++) head.push("data" + i);
    sheet.getRange(1, 1, 1, width).setValues([head]);
  }
  return updatedAt;
}

function deleteFreeMap_(id, scope) {
  const sheet = freeMapSheet_();
  const row = findFreeMapRow_(sheet, String(id || ""));
  if (!row) return false;
  if (scope === "work") {
    const cur = sheet.getRange(row, 2, 1, 2).getValues()[0];
    if (!isWorkItem_({ owner: cur[0], subcategory: cur[1] })) throw new Error("このマップは操作できません");
  }
  sheet.deleteRow(row);
  return true;
}
