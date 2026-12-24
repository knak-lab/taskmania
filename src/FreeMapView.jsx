import { useState, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import "./FreeMapView.css";

// 自由マップ: どこにでも置けるマインドマップ(何枚でも作れる)。仕様は docs/FREEMAP_BRIEF.md
//  - ノードは3種類: node(自由ノード) / memo(付箋) / link(PJ・タスク・サブタスクへのリンク)
//  - link は名前・完了状態を元のデータ(projects)から毎回引くだけで、元のデータには一切書き戻さない
//  - 位置 x, y はノードの中心(ワールド座標)。表示位置とズームはマップごとに端末ローカルに持つ

const BRANCH = ["#1D7179", "#3A62A8", "#84569A", "#66772A", "#A4513A", "#4D6273"]; // マップ(MindMapView)と同じ色
const MEMO_BG = "#FFF4B8";
const HIST_MAX = 50;
const RADIAL_STEP = 190;

function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}
function loadLS(key, fallback) {
  try { const v = localStorage.getItem(key); return v == null ? fallback : JSON.parse(v); } catch { return fallback; }
}
function saveLS(key, v) {
  try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* 保存できなくても表示はそのまま */ }
}
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// parentId から子の一覧
function childrenIndex(nodes) {
  const m = new Map();
  nodes.forEach((n) => { if (n.parentId) { if (!m.has(n.parentId)) m.set(n.parentId, []); m.get(n.parentId).push(n); } });
  return m;
}
function descendantIds(nodes, id) {
  const kids = childrenIndex(nodes);
  const out = [];
  const walk = (x) => (kids.get(x) || []).forEach((c) => { out.push(c.id); walk(c.id); });
  walk(id);
  return out;
}

// 放射状に並べる(葉の数に比例した扇形を割り当てる、一般的な放射状ツリー)。roots が複数なら見えない中心の周りに並べる
function radialLayout(roots, cx, cy) {
  const pos = new Map();
  const leaves = (n) => (n.kids.length ? n.kids.reduce((a, k) => a + leaves(k), 0) : 1);
  const place = (n, a0, a1, depth) => {
    const a = (a0 + a1) / 2;
    const r = depth * RADIAL_STEP;
    pos.set(n.key, { x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r });
    const total = leaves(n);
    let cur = a0;
    n.kids.forEach((k) => {
      const span = ((a1 - a0) * leaves(k)) / total;
      place(k, cur, cur + span, depth + 1);
      cur += span;
    });
  };
  if (roots.length === 1) {
    const root = roots[0];
    pos.set(root.key, { x: cx, y: cy });
    const total = leaves(root) || 1;
    let cur = -Math.PI / 2;
    root.kids.forEach((k) => {
      const span = (Math.PI * 2 * leaves(k)) / total;
      place(k, cur, cur + span, 1);
      cur += span;
    });
  } else {
    const total = roots.reduce((a, r) => a + leaves(r), 0) || 1;
    let cur = -Math.PI / 2;
    roots.forEach((r) => {
      const span = (Math.PI * 2 * leaves(r)) / total;
      place(r, cur, cur + span, 1);
      cur += span;
    });
  }
  return pos;
}

export default function FreeMapView({ maps, tabKey, scope, projects, tabProjects, todayStr, onUpsert, onDelete, saveState, onRetrySave, onOpenPJ, onOpenTask, onOpenSub }) {
  // ---- どのマップを開いているか(タブごとに端末で覚える) ----
  const selKey = `tm_freemap_sel:${tabKey}`;
  const [selMapId, setSelMapId] = useState(() => loadLS(selKey, ""));
  useEffect(() => { setSelMapId(loadLS(selKey, "")); }, [selKey]);
  useEffect(() => { if (selMapId) saveLS(selKey, selMapId); }, [selKey, selMapId]);
  const map = maps.find((m) => m.id === selMapId) || maps[0] || null;
  const mapId = map ? map.id : "";

  // ---- 元データ(PJ・タスク・サブタスク)の引き当て ----
  const index = useMemo(() => {
    const pj = new Map(), task = new Map(), sub = new Map();
    projects.forEach((p) => {
      pj.set(p.id, p);
      (p.tasks || []).forEach((t) => {
        task.set(t.id, { p, t });
        (t.subtasks || []).forEach((s) => sub.set(s.id, { p, t, s }));
      });
    });
    return { pj, task, sub };
  }, [projects]);
  const progress = (subs) => ({ done: subs.filter((s) => s.done).length, total: subs.length, late: subs.some((s) => !s.done && s.scheduledDate && s.scheduledDate < todayStr) });
  function resolve(ref) {
    if (!ref) return null;
    if (ref.kind === "pj") {
      const p = index.pj.get(ref.pjId);
      return p && { text: (p.goalTarget ? "☆" : "") + p.name, prog: progress((p.tasks || []).flatMap((t) => t.subtasks || [])), open: () => onOpenPJ(p.id) };
    }
    if (ref.kind === "task") {
      const x = index.task.get(ref.taskId);
      return x && { text: x.t.name, done: !!x.t.done, prog: progress(x.t.subtasks || []), open: () => onOpenTask(x.p.id, x.t.id) };
    }
    const x = index.sub.get(ref.subId);
    return x && { text: x.s.text, done: !!x.s.done, open: () => onOpenSub(x.p.id, x.t.id, x.s.id) };
  }

  // ---- 表示位置とズーム(マップごとに端末ローカル) ----
  const rootRef = useRef(null);
  const [view, setView] = useState({ x: 400, y: 260, z: 1 });
  const viewRef = useRef(view);
  viewRef.current = view;
  const viewKey = mapId ? `tm_freemap_view:${mapId}` : "";
  useLayoutEffect(() => {
    if (!viewKey) return;
    const saved = loadLS(viewKey, null);
    if (saved && Number.isFinite(saved.x)) { setView(saved); return; }
    const r = rootRef.current?.getBoundingClientRect();
    setView({ x: r ? r.width / 2 : 400, y: r ? r.height / 2 : 260, z: 1 });
    requestAnimationFrame(() => fitAll());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewKey]);
  useEffect(() => {
    if (!viewKey) return;
    const t = setTimeout(() => saveLS(viewKey, view), 400);
    return () => clearTimeout(t);
  }, [view, viewKey]);
  const toWorld = (sx, sy) => {
    const r = rootRef.current.getBoundingClientRect();
    const v = viewRef.current;
    return { x: (sx - r.left - v.x) / v.z, y: (sy - r.top - v.y) / v.z };
  };
  const centerWorld = () => {
    const r = rootRef.current.getBoundingClientRect();
    return toWorld(r.left + r.width / 2, r.top + r.height / 2);
  };
  function zoomAt(factor, sx, sy) {
    const r = rootRef.current.getBoundingClientRect();
    const px = sx ?? r.left + r.width / 2, py = sy ?? r.top + r.height / 2;
    setView((v) => {
      const z = clamp(v.z * factor, 0.2, 3);
      const wx = (px - r.left - v.x) / v.z, wy = (py - r.top - v.y) / v.z;
      return { x: px - r.left - wx * z, y: py - r.top - wy * z, z };
    });
  }
  function fitAll() {
    const root = rootRef.current;
    if (!root) return;
    const els = root.querySelectorAll("[data-fm-node]");
    const r = root.getBoundingClientRect();
    if (!els.length) { setView({ x: r.width / 2, y: r.height / 2, z: 1 }); return; }
    const v = viewRef.current;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    els.forEach((el) => {
      const b = el.getBoundingClientRect();
      x0 = Math.min(x0, (b.left - r.left - v.x) / v.z); y0 = Math.min(y0, (b.top - r.top - v.y) / v.z);
      x1 = Math.max(x1, (b.right - r.left - v.x) / v.z); y1 = Math.max(y1, (b.bottom - r.top - v.y) / v.z);
    });
    const pad = 40;
    const z = clamp(Math.min((r.width - pad * 2) / Math.max(x1 - x0, 1), (r.height - pad * 2) / Math.max(y1 - y0, 1)), 0.2, 1.5);
    setView({ x: r.width / 2 - ((x0 + x1) / 2) * z, y: r.height / 2 - ((y0 + y1) / 2) * z, z });
  }
  // ホイールでズーム(カーソル位置中心)。React の onWheel は preventDefault できないので直接つける
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const onWheel = (e) => {
      e.preventDefault();
      if (e.ctrlKey || Math.abs(e.deltaY) >= Math.abs(e.deltaX)) zoomAt(Math.exp(-e.deltaY * 0.0015), e.clientX, e.clientY);
      else setView((v) => ({ ...v, x: v.x - e.deltaX }));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapId]);

  // ---- 編集(元に戻す / やり直し付き) ----
  const [live, setLive] = useState(null); // ドラッグ中だけの nodes(離したら確定)
  const nodes = live || map?.nodes || [];
  const edges = map?.edges || [];
  const hist = useRef({ id: "", undo: [], redo: [] });
  if (hist.current.id !== mapId) hist.current = { id: mapId, undo: [], redo: [] };
  const [, setHistTick] = useState(0);
  // link の lastText(元が消えたときに出す名前)を今の名前にそろえる
  const withLastText = (ns) => ns.map((n) => {
    if (n.type !== "link") return n;
    const r = resolve(n.ref);
    return r && r.text !== n.lastText ? { ...n, lastText: r.text } : n;
  });
  // 最後に確定した内容。同じ操作の中で続けて変更しても(入力確定→子を作る など)古い内容で上書きしないように
  const latest = useRef({ map: null, nodes: [], edges: [] });
  if (map && latest.current.map !== map) latest.current = { map, nodes: map.nodes || [], edges: map.edges || [] };
  const cur = () => latest.current;
  function commit(nextNodes, nextEdges = cur().edges, record = true) {
    if (!map) return;
    if (record) {
      hist.current.undo.push({ nodes: cur().nodes, edges: cur().edges });
      if (hist.current.undo.length > HIST_MAX) hist.current.undo.shift();
      hist.current.redo = [];
      setHistTick((t) => t + 1);
    }
    const next = { ...map, nodes: withLastText(nextNodes), edges: nextEdges };
    latest.current = { map: latest.current.map, nodes: next.nodes, edges: next.edges };
    onUpsert(next);
  }
  function undo() {
    const h = hist.current;
    if (!map || !h.undo.length) return;
    h.redo.push({ nodes: cur().nodes, edges: cur().edges });
    const s = h.undo.pop();
    latest.current = { map: latest.current.map, nodes: s.nodes, edges: s.edges };
    onUpsert({ ...map, nodes: s.nodes, edges: s.edges });
    setSel(null); setHistTick((t) => t + 1);
  }
  function redo() {
    const h = hist.current;
    if (!map || !h.redo.length) return;
    h.undo.push({ nodes: cur().nodes, edges: cur().edges });
    const s = h.redo.pop();
    latest.current = { map: latest.current.map, nodes: s.nodes, edges: s.edges };
    onUpsert({ ...map, nodes: s.nodes, edges: s.edges });
    setSel(null); setHistTick((t) => t + 1);
  }

  const [sel, setSel] = useState(null); // { kind: "node"|"edge", id }
  const [editing, setEditingState] = useState(null); // { id, text, isNew }
  const editingRef = useRef(null); // blur と pointerdown の両方から閉じられても1回だけ確定させる
  const setEditing = (v) => { editingRef.current = v; setEditingState(v); };
  const [menu, setMenu] = useState(null); // 右クリックメニュー { sx, sy, wx, wy, nodeId }
  const [importAt, setImportAt] = useState(null); // 取り込みダイアログ { x, y }(ワールド座標)
  const [dropTarget, setDropTarget] = useState(null); // Shift+ドラッグで親を変えるときの相手
  const [linkDraft, setLinkDraft] = useState(null); // 自由な線を引いている途中 { from, x, y }
  useEffect(() => { setSel(null); setEditing(null); setLive(null); setMenu(null); }, [mapId]);
  const selNode = sel?.kind === "node" ? nodes.find((n) => n.id === sel.id) : null;
  const selEdge = sel?.kind === "edge" ? edges.find((e) => e.id === sel.id) : null;

  function addNode(type, at, extra = {}) {
    const { nodes } = cur();
    const n = type === "memo"
      ? { id: "n_" + uid(), type: "memo", x: at.x, y: at.y, w: 180, h: 120, text: "", color: null, parentId: null, ...extra }
      : { id: "n_" + uid(), type: "node", x: at.x, y: at.y, text: "", color: BRANCH[nodes.filter((x) => !x.parentId).length % BRANCH.length], parentId: null, ...extra };
    commit([...nodes, n]);
    setSel({ kind: "node", id: n.id });
    setEditing({ id: n.id, text: "", isNew: true });
    return n;
  }
  function addChild(parent) {
    const { nodes } = cur();
    const kids = nodes.filter((n) => n.parentId === parent.id);
    const y = kids.length ? Math.max(...kids.map((k) => k.y)) + 52 : parent.y;
    addNode("node", { x: parent.x + 210, y }, { parentId: parent.id, color: parent.type === "node" && parent.color ? parent.color : BRANCH[1] });
  }
  function addSibling(n) {
    const { nodes } = cur();
    const sibs = nodes.filter((x) => (x.parentId || null) === (n.parentId || null) && (n.parentId ? true : x.id === n.id));
    const y = Math.max(...sibs.map((k) => k.y)) + 52;
    addNode("node", { x: n.x, y }, { parentId: n.parentId || null, color: n.type === "node" ? n.color : BRANCH[0] });
  }
  function removeNode(id) {
    const { nodes, edges } = cur();
    const gone = new Set([id, ...descendantIds(nodes, id)]);
    commit(nodes.filter((n) => !gone.has(n.id)), edges.filter((e) => !gone.has(e.from) && !gone.has(e.to)));
    setSel(null);
  }
  function finishEdit(next) {
    const ed = editingRef.current;
    if (!ed) return;
    setEditing(null);
    const { nodes, edges } = cur();
    const n = nodes.find((x) => x.id === ed.id);
    if (!n) return;
    const text = ed.text.replace(/\s+$/, "");
    if (!text.trim() && ed.isNew && n.type === "node") {
      // 作ったばかりで空のまま閉じたら、作らなかったことにする(元に戻すの履歴にも残さない)
      hist.current.undo.pop();
      commit(nodes.filter((x) => x.id !== n.id), edges, false);
      setSel(null);
      return;
    }
    if (text === (n.text || "")) { if (next) next(n); return; }
    const updated = nodes.map((x) => (x.id === n.id ? { ...x, text } : x));
    // 作ったばかりのノードは作成と同じ1手にまとめる
    commit(updated, edges, !ed.isNew);
    if (next) next({ ...n, text });
  }

  // ---- ポインタ操作(パン・ノード移動・サイズ変更・線を引く) ----
  const spaceRef = useRef(false);
  const opRef = useRef(null);
  const listenersRef = useRef(null);
  function detach() {
    const l = listenersRef.current;
    if (!l) return;
    window.removeEventListener("pointermove", l.move);
    window.removeEventListener("pointerup", l.up);
    window.removeEventListener("pointercancel", l.up);
    listenersRef.current = null;
  }
  function startOp(e, op) {
    detach();
    opRef.current = { ...op, sx: e.clientX, sy: e.clientY, active: false };
    listenersRef.current = { move: onOpMove, up: onOpUp };
    window.addEventListener("pointermove", onOpMove);
    window.addEventListener("pointerup", onOpUp);
    window.addEventListener("pointercancel", onOpUp);
  }
  function onOpMove(e) {
    const op = opRef.current;
    if (!op) return;
    if (!op.active) {
      if (Math.hypot(e.clientX - op.sx, e.clientY - op.sy) < 4) return;
      op.active = true;
    }
    const v = viewRef.current;
    const dx = (e.clientX - op.sx) / v.z, dy = (e.clientY - op.sy) / v.z;
    if (op.kind === "pan") {
      setView({ ...v, x: op.vx + (e.clientX - op.sx), y: op.vy + (e.clientY - op.sy) });
    } else if (op.kind === "move") {
      op.next = op.base.map((n) => (op.ids.has(n.id) ? { ...n, x: n.x + dx, y: n.y + dy } : n));
      setLive(op.next);
      op.shift = e.shiftKey;
      if (e.shiftKey) {
        const hit = document.elementsFromPoint(e.clientX, e.clientY).map((el) => el.closest?.("[data-fm-node]")).find((el) => el && !op.ids.has(el.dataset.fmNode));
        setDropTarget(hit ? hit.dataset.fmNode : "");
      } else setDropTarget(null);
    } else if (op.kind === "resize") {
      const n = op.node;
      const w = Math.max(100, n.w + dx), h = Math.max(60, n.h + dy);
      const left = n.x - n.w / 2, top = n.y - n.h / 2;
      op.next = op.base.map((x) => (x.id === n.id ? { ...x, w, h, x: left + w / 2, y: top + h / 2 } : x));
      setLive(op.next);
    } else if (op.kind === "link") {
      const p = toWorld(e.clientX, e.clientY);
      setLinkDraft({ from: op.from, x: p.x, y: p.y });
    }
  }
  function onOpUp(e) {
    const op = opRef.current;
    opRef.current = null;
    detach();
    if (!op) return;
    if (op.kind === "move") {
      const target = dropTargetRef.current;
      setDropTarget(null);
      setLive(null);
      if (!op.active) {
        // 動かさずに離した = 押した。リンクなら元の編集画面を開く(キャンバス上では何も変えない)
        const n = op.base.find((x) => x.id === op.id);
        if (n?.type === "link") resolve(n.ref)?.open();
        return;
      }
      let next = op.next || op.base;
      if (target !== null && (op.shift || e.shiftKey)) {
        // Shift を押したまま別のノードの上で離したら、そのノードの子にする(何もない所なら親なし)
        const bad = new Set([op.id, ...descendantIds(op.base, op.id)]);
        if (!target || !bad.has(target)) next = next.map((n) => (n.id === op.id ? { ...n, parentId: target || null } : n));
      }
      commit(next);
    } else if (op.kind === "resize") {
      setLive(null);
      if (op.active && op.next) commit(op.next);
    } else if (op.kind === "link") {
      setLinkDraft(null);
      const hit = document.elementsFromPoint(e.clientX, e.clientY).map((el) => el.closest?.("[data-fm-node]")).find((el) => el && el.dataset.fmNode !== op.from);
      const to = hit?.dataset.fmNode;
      if (to && !edges.some((x) => (x.from === op.from && x.to === to) || (x.from === to && x.to === op.from))) {
        const edge = { id: "e_" + uid(), from: op.from, to, label: "" };
        commit(nodes, [...edges, edge]);
        setSel({ kind: "edge", id: edge.id });
      }
    }
  }
  const dropTargetRef = useRef(null);
  dropTargetRef.current = dropTarget;
  useEffect(() => () => detach(), []);

  function onBgPointerDown(e) {
    if (e.button !== 0 && e.button !== 1) return;
    rootRef.current.focus({ preventScroll: true });
    setMenu(null);
    finishEdit();
    setSel(null);
    startOp(e, { kind: "pan", vx: viewRef.current.x, vy: viewRef.current.y });
  }
  function onNodePointerDown(e, n) {
    if (e.button !== 0) return;
    if (editing?.id === n.id) return;
    e.stopPropagation();
    rootRef.current.focus({ preventScroll: true });
    setMenu(null);
    finishEdit();
    if (spaceRef.current) { startOp(e, { kind: "pan", vx: viewRef.current.x, vy: viewRef.current.y }); return; }
    setSel({ kind: "node", id: n.id });
    const ids = new Set([n.id, ...(e.altKey ? [] : descendantIds(nodes, n.id))]);
    startOp(e, { kind: "move", id: n.id, ids, base: nodes });
  }

  // ---- キーボード ----
  function onKeyDown(e) {
    if (editing || importAt) return;
    if (e.target !== rootRef.current) return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && (e.key === "z" || e.key === "Z")) { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
    if (mod && (e.key === "y" || e.key === "Y")) { e.preventDefault(); redo(); return; }
    if (e.key === " ") { spaceRef.current = true; e.preventDefault(); return; }
    if (e.key === "Escape") { setSel(null); setMenu(null); return; }
    if (e.key === "Delete" || e.key === "Backspace") {
      if (selNode) { e.preventDefault(); removeNode(selNode.id); }
      else if (selEdge) { e.preventDefault(); commit(nodes, edges.filter((x) => x.id !== selEdge.id)); setSel(null); }
      return;
    }
    if (!selNode) return;
    if (e.key === "Tab") { e.preventDefault(); addChild(selNode); return; }
    if (e.key === "Enter") { e.preventDefault(); addSibling(selNode); return; }
    if (e.key === "F2" && selNode.type !== "link") { e.preventDefault(); setEditing({ id: selNode.id, text: selNode.text || "", isNew: false }); }
  }
  function onKeyUp(e) { if (e.key === " ") spaceRef.current = false; }

  // ---- マップの管理(新規・名前変更・削除) ----
  const [renaming, setRenaming] = useState(null); // 入力中の名前
  function createMap() {
    const m = { id: "fm_" + uid(), name: "新しいマップ", owner: scope.owner, subcategory: scope.subcategory || null, nodes: [], edges: [] };
    onUpsert(m);
    setSelMapId(m.id);
    setRenaming(m.name);
  }
  function finishRename() {
    if (renaming == null) return;
    const name = renaming.trim();
    setRenaming(null);
    if (map && name && name !== map.name) onUpsert({ ...map, name });
  }
  function deleteMap() {
    if (!map) return;
    if (!window.confirm(`マップ「${map.name}」を削除します。よろしいですか？`)) return;
    onDelete(map.id);
    setSelMapId((maps.find((m) => m.id !== map.id) || {}).id || "");
  }

  // ---- 表示 ----
  const byId = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);
  const colorOf = (n) => (n.type === "node" ? n.color || BRANCH[5] : n.type === "memo" ? n.color || "#C9A227" : "#8A96A3");
  const curve = (a, b) => {
    const mx = (a.x + b.x) / 2;
    return `M${a.x},${a.y} C${mx},${a.y} ${mx},${b.y} ${b.x},${b.y}`;
  };
  const saveLabel = { saving: "保存中…", saved: "保存済み", error: "保存できませんでした（押すと再送）" }[saveState] || "";

  function renderNode(n) {
    const isSel = sel?.kind === "node" && sel.id === n.id;
    const cls = `fm-n fm-${n.type}${isSel ? " sel" : ""}${dropTarget === n.id ? " drop" : ""}`;
    const style = { left: n.x, top: n.y };
    const ed = editing?.id === n.id ? editing : null;
    const common = {
      key: n.id, "data-fm-node": n.id, className: cls,
      onPointerDown: (e) => onNodePointerDown(e, n),
      onDoubleClick: (e) => { e.stopPropagation(); if (n.type !== "link") setEditing({ id: n.id, text: n.text || "", isNew: false }); },
      onContextMenu: (e) => { e.preventDefault(); e.stopPropagation(); setSel({ kind: "node", id: n.id }); setMenu({ sx: e.clientX, sy: e.clientY, ...toWorld(e.clientX, e.clientY), nodeId: n.id }); },
    };
    const handle = isSel && !ed && (
      <span className="fm-handle" title="ドラッグして別のノードへ線を引く"
        onPointerDown={(e) => { e.stopPropagation(); if (e.button !== 0) return; startOp(e, { kind: "link", from: n.id }); const p = toWorld(e.clientX, e.clientY); setLinkDraft({ from: n.id, x: p.x, y: p.y }); }} />
    );
    if (n.type === "memo") {
      const bg = n.color ? `color-mix(in srgb, ${n.color} 20%, #fff)` : MEMO_BG;
      return (
        <div {...common} style={{ ...style, width: n.w || 180, height: n.h || 120, background: bg, borderColor: n.color || "#E2CF6B" }}>
          {ed ? (
            <textarea autoFocus value={ed.text} onChange={(e) => setEditing({ ...ed, text: e.target.value })} onBlur={() => finishEdit()}
              onKeyDown={(e) => { if (e.key === "Escape" || (e.key === "Enter" && (e.ctrlKey || e.metaKey))) { e.preventDefault(); finishEdit(); rootRef.current.focus(); } }}
              onPointerDown={(e) => e.stopPropagation()} placeholder="メモ…" />
          ) : (
            <div className="fm-memo-t">{n.text || <span className="fm-ph">ダブルクリックで書く</span>}</div>
          )}
          {isSel && !ed && <span className="fm-resize" title="ドラッグでサイズ変更" onPointerDown={(e) => { e.stopPropagation(); if (e.button !== 0) return; startOp(e, { kind: "resize", node: { ...n, w: n.w || 180, h: n.h || 120 }, base: nodes }); }} />}
          {handle}
        </div>
      );
    }
    if (n.type === "link") {
      const r = resolve(n.ref);
      const kind = n.ref?.kind;
      const p = r?.prog;
      return (
        <div {...common} style={style} className={`${cls} k-${kind}${r ? "" : " gone"}`} title={r ? "押すと元の編集画面を開く" : "元のデータが見つかりません"}>
          <span className="fm-kind">{kind === "pj" ? "PJ" : kind === "task" ? "タスク" : "サブ"}</span>
          <span className={`fm-link-t${r?.done ? " done" : ""}`}>{r ? r.text : `（削除済み）${n.lastText || ""}`}</span>
          {p && p.total > 0 && <span className={`fm-prog${p.done === p.total ? " ok" : p.late ? " warn" : ""}`}>{p.done}/{p.total}</span>}
          {handle}
        </div>
      );
    }
    return (
      <div {...common} style={{ ...style, background: colorOf(n) }}>
        {ed ? (
          <input autoFocus value={ed.text} size={Math.max(4, ed.text.length + 1)} onChange={(e) => setEditing({ ...ed, text: e.target.value })} onBlur={() => finishEdit()}
            onKeyDown={(e) => {
              if (e.key === "Enter") { e.preventDefault(); finishEdit(); rootRef.current.focus(); }
              else if (e.key === "Tab") { e.preventDefault(); finishEdit((x) => addChild(x)); }
              else if (e.key === "Escape") { e.preventDefault(); finishEdit(); rootRef.current.focus(); }
            }}
            onPointerDown={(e) => e.stopPropagation()} placeholder="ノード" />
        ) : <span className="fm-node-t">{n.text || <span className="fm-ph">（空）</span>}</span>}
        {handle}
      </div>
    );
  }

  return (
    <div className="fm">
      <div className="fm-bar">
        {renaming != null ? (
          <input className="fm-rename" autoFocus value={renaming} onChange={(e) => setRenaming(e.target.value)} onBlur={finishRename}
            onKeyDown={(e) => { if (e.key === "Enter") finishRename(); if (e.key === "Escape") setRenaming(null); }} aria-label="マップの名前" />
        ) : (
          <select value={mapId} onChange={(e) => setSelMapId(e.target.value)} disabled={!maps.length} aria-label="マップを選ぶ">
            {!maps.length && <option value="">マップがありません</option>}
            {maps.map((m) => <option key={m.id} value={m.id}>{m.name || "（名前なし）"}</option>)}
          </select>
        )}
        <button type="button" onClick={createMap}>＋新規</button>
        <button type="button" onClick={() => map && setRenaming(map.name)} disabled={!map}>名前変更</button>
        <button type="button" onClick={deleteMap} disabled={!map}>削除</button>
        <span className="fm-sep" />
        <button type="button" onClick={() => map && addNode("node", centerWorld())} disabled={!map}>＋ノード</button>
        <button type="button" onClick={() => map && addNode("memo", centerWorld())} disabled={!map}>＋メモ</button>
        <button type="button" onClick={() => map && setImportAt(centerWorld())} disabled={!map}>取り込み</button>
        <span className="fm-sep" />
        <button type="button" onClick={undo} disabled={!hist.current.undo.length} title="元に戻す (Ctrl+Z)">↶</button>
        <button type="button" onClick={redo} disabled={!hist.current.redo.length} title="やり直し (Ctrl+Y)">↷</button>
        <span className="fm-sep" />
        <button type="button" onClick={() => zoomAt(1 / 1.2)} aria-label="縮小">−</button>
        <span className="fm-zoom">{Math.round(view.z * 100)}%</span>
        <button type="button" onClick={() => zoomAt(1.2)} aria-label="拡大">＋</button>
        <button type="button" onClick={fitAll}>全体表示</button>
        {selNode && selNode.type !== "link" && (
          <span className="fm-colors" role="group" aria-label="色">
            {(selNode.type === "memo" ? [null, ...BRANCH] : BRANCH).map((c) => (
              <button type="button" key={c || "none"} className={`fm-color${(selNode.color || null) === c ? " on" : ""}`} style={{ background: c || MEMO_BG }}
                onClick={() => commit(nodes.map((n) => (n.id === selNode.id ? { ...n, color: c } : n)))} aria-label={c ? `色 ${c}` : "黄色(標準)"} />
            ))}
          </span>
        )}
        {selEdge && <EdgeLabel key={selEdge.id} edge={selEdge} onCommit={(label) => commit(nodes, edges.map((x) => (x.id === selEdge.id ? { ...x, label } : x)))} />}
        <span className="fm-sp" />
        {saveLabel && <button type="button" className={`fm-save ${saveState}`} onClick={saveState === "error" ? onRetrySave : undefined}>{saveLabel}</button>}
      </div>

      <div className={`fm-canvas${linkDraft ? " linking" : ""}`} ref={rootRef} tabIndex={0} onKeyDown={onKeyDown} onKeyUp={onKeyUp} onBlur={() => { spaceRef.current = false; }}
        onPointerDown={onBgPointerDown}
        onDoubleClick={(e) => { if (map && !e.target.closest("[data-fm-node]")) addNode("node", toWorld(e.clientX, e.clientY)); }}
        onContextMenu={(e) => { e.preventDefault(); if (map) setMenu({ sx: e.clientX, sy: e.clientY, ...toWorld(e.clientX, e.clientY) }); }}>
        {!map ? (
          <div className="fm-empty">
            <p>このタブの自由マップはまだありません。</p>
            <button type="button" onClick={createMap} onPointerDown={(e) => e.stopPropagation()}>＋新しいマップを作る</button>
          </div>
        ) : (
          <div className="fm-layer" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.z})` }}>
            <svg className="fm-svg" width="100000" height="100000">
              <g transform="translate(50000,50000)">
                {nodes.map((n) => {
                  const p = n.parentId && byId.get(n.parentId);
                  return p ? <path key={"p" + n.id} d={curve(p, n)} className="fm-pline" style={{ stroke: colorOf(n) }} /> : null;
                })}
                {edges.map((e) => {
                  const a = byId.get(e.from), b = byId.get(e.to);
                  if (!a || !b) return null;
                  const d = `M${a.x},${a.y} L${b.x},${b.y}`;
                  const isSel = sel?.kind === "edge" && sel.id === e.id;
                  return (
                    <g key={e.id} className={`fm-edge${isSel ? " sel" : ""}`}>
                      <path d={d} className="fm-eline" />
                      <path d={d} className="fm-ehit" onPointerDown={(ev) => { ev.stopPropagation(); rootRef.current.focus({ preventScroll: true }); setMenu(null); setSel({ kind: "edge", id: e.id }); }} />
                      {e.label && <text x={(a.x + b.x) / 2} y={(a.y + b.y) / 2 - 6} className="fm-elabel">{e.label}</text>}
                    </g>
                  );
                })}
                {linkDraft && byId.get(linkDraft.from) && <path d={`M${byId.get(linkDraft.from).x},${byId.get(linkDraft.from).y} L${linkDraft.x},${linkDraft.y}`} className="fm-eline draft" />}
              </g>
            </svg>
            {nodes.map(renderNode)}
          </div>
        )}
        {map && !nodes.length && <div className="fm-hint">空いている所をダブルクリックでノード、右クリックでメモ・取り込み。選んで Tab で子、Enter で兄弟。</div>}
      </div>

      {menu && (
        <div className="fm-menu" style={{ left: menu.sx, top: menu.sy }} onPointerDown={(e) => e.stopPropagation()}>
          <button type="button" onClick={() => { setMenu(null); addNode("node", menu); }}>ノードを追加</button>
          <button type="button" onClick={() => { setMenu(null); addNode("memo", menu); }}>メモを追加</button>
          <button type="button" onClick={() => { setMenu(null); setImportAt({ x: menu.x, y: menu.y }); }}>ここに取り込み…</button>
          {menu.nodeId && <button type="button" className="danger" onClick={() => { setMenu(null); removeNode(menu.nodeId); }}>削除</button>}
        </div>
      )}

      {importAt && (
        <ImportDialog projects={tabProjects} onClose={() => setImportAt(null)}
          onImport={(picked) => {
            const at = importAt;
            setImportAt(null);
            const created = importNodes(picked, at);
            if (created.length) commit([...nodes, ...created]);
          }} />
      )}
    </div>
  );
}

// 取り込み: 選んだ PJ・タスク・サブタスクを、元の親子関係のまま link ノードにして放射状に置く
function importNodes(picked, at) {
  const items = picked.map((x) => ({ ...x, key: x.ref.kind + ":" + (x.ref.subId || x.ref.taskId || x.ref.pjId), kids: [] }));
  const byKey = new Map(items.map((x) => [x.key, x]));
  const roots = [];
  items.forEach((x) => {
    const parent = x.parentKeys.map((k) => byKey.get(k)).find(Boolean);
    if (parent) parent.kids.push(x); else roots.push(x);
  });
  const pos = radialLayout(roots, at.x, at.y);
  const ids = new Map(items.map((x) => [x.key, "n_" + uid()]));
  return items.map((x) => {
    const parent = x.parentKeys.map((k) => byKey.get(k)).find(Boolean);
    const p = pos.get(x.key);
    return { id: ids.get(x.key), type: "link", x: p.x, y: p.y, ref: x.ref, lastText: x.text, parentId: parent ? ids.get(parent.key) : null };
  });
}

function EdgeLabel({ edge, onCommit }) {
  const [text, setText] = useState(edge.label || "");
  const commit = () => { if (text !== (edge.label || "")) onCommit(text); };
  return (
    <input className="fm-elabel-in" value={text} placeholder="線のラベル" maxLength={30} onChange={(e) => setText(e.target.value)} onBlur={commit}
      onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); commit(); } }} aria-label="線のラベル" />
  );
}

// 今のタブの PJ → タスク → サブタスクを選ぶ。上の段を選ぶと下の段もまとめて選ばれる
function ImportDialog({ projects, onClose, onImport }) {
  const [checked, setChecked] = useState(() => new Set());
  const [open, setOpen] = useState(() => new Set());
  const keysUnder = (kind, obj) => {
    if (kind === "s") return ["s:" + obj.id];
    if (kind === "t") return ["t:" + obj.id, ...(obj.subtasks || []).map((s) => "s:" + s.id)];
    return ["p:" + obj.id, ...(obj.tasks || []).flatMap((t) => keysUnder("t", t))];
  };
  const toggle = (kind, obj) => setChecked((prev) => {
    const next = new Set(prev);
    const on = !prev.has(kind + ":" + obj.id);
    keysUnder(kind, obj).forEach((k) => (on ? next.add(k) : next.delete(k)));
    return next;
  });
  const flip = (k) => setOpen((prev) => { const n = new Set(prev); n.has(k) ? n.delete(k) : n.add(k); return n; });
  function submit() {
    const picked = [];
    projects.forEach((p) => {
      const pk = "pj:" + p.id;
      if (checked.has("p:" + p.id)) picked.push({ ref: { kind: "pj", pjId: p.id }, text: (p.goalTarget ? "☆" : "") + p.name, parentKeys: [] });
      (p.tasks || []).forEach((t) => {
        const tk = "task:" + t.id;
        if (checked.has("t:" + t.id)) picked.push({ ref: { kind: "task", pjId: p.id, taskId: t.id }, text: t.name, parentKeys: [pk] });
        (t.subtasks || []).forEach((s) => {
          if (checked.has("s:" + s.id)) picked.push({ ref: { kind: "sub", pjId: p.id, taskId: t.id, subId: s.id }, text: s.text, parentKeys: [tk, pk] });
        });
      });
    });
    onImport(picked);
  }
  return (
    <div className="fm-modal-bg" onPointerDown={onClose}>
      <div className="fm-modal" onPointerDown={(e) => e.stopPropagation()}>
        <div className="fm-modal-h">
          <h3>取り込み（PJ・タスク・サブタスク）</h3>
          <button type="button" onClick={onClose} aria-label="閉じる">×</button>
        </div>
        <p className="fm-modal-note">選んだものをリンクとして置きます。名前や完了は元のデータに合わせて表示され、自由マップからは元のデータを変えません。</p>
        <div className="fm-tree">
          {!projects.length && <p className="fm-ph">このタブにPJがありません</p>}
          {projects.map((p) => (
            <div key={p.id}>
              <label className="fm-tr pj">
                <button type="button" className="fm-tw" onClick={() => flip("p" + p.id)}>{open.has("p" + p.id) ? "▾" : "▸"}</button>
                <input type="checkbox" checked={checked.has("p:" + p.id)} onChange={() => toggle("p", p)} />
                {(p.goalTarget ? "☆" : "") + p.name}
              </label>
              {open.has("p" + p.id) && (p.tasks || []).map((t) => (
                <div key={t.id}>
                  <label className="fm-tr task">
                    <button type="button" className="fm-tw" onClick={() => flip("t" + t.id)} disabled={!(t.subtasks || []).length}>{(t.subtasks || []).length ? (open.has("t" + t.id) ? "▾" : "▸") : "・"}</button>
                    <input type="checkbox" checked={checked.has("t:" + t.id)} onChange={() => toggle("t", t)} />
                    {t.name}
                  </label>
                  {open.has("t" + t.id) && (t.subtasks || []).map((s) => (
                    <label key={s.id} className={`fm-tr sub${s.done ? " done" : ""}`}>
                      <input type="checkbox" checked={checked.has("s:" + s.id)} onChange={() => toggle("s", s)} />
                      {s.text}
                    </label>
                  ))}
                </div>
              ))}
            </div>
          ))}
        </div>
        <div className="fm-modal-f">
          <span>{checked.size}件</span>
          <button type="button" onClick={onClose}>やめる</button>
          <button type="button" className="primary" disabled={!checked.size} onClick={submit}>取り込む</button>
        </div>
      </div>
    </div>
  );
}
