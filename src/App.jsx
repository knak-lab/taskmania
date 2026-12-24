import { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { createPortal } from "react-dom";
import * as XLSX from "xlsx";
import { loadAppData, loadOutlookEvents, loadRev, loadKamoTodos, saveProjects as gasSave, saveMoyamoyaNotes as gasSaveMoyamoyaNotes, saveWorkAdj as gasSaveWorkAdj, saveThemes as gasSaveThemes, saveAssignees as gasSaveAssignees, sendToCalendar as gasSendToCalendar, saveFreeMap, deleteFreeMap } from "./api/gas";
import MindMapView from "./MindMapView";
import RoadmapView from "./RoadmapView";
import FreeMapView from "./FreeMapView";
import PlannerView from "./PlannerView";
import { deviceGet, deviceSet } from "./auth/deviceStore";

const TOP_TABS = [
  { key: "総合", label: "総合", color: "#2C3645" },
  { key: "家族", label: "家族", color: "#6B7F6E" },
  { key: "kkr", label: "kkr", color: "#12314F" },
  { key: "acco", label: "acco", color: "#F39800" },
];

const PERSON_KEYS = ["kkr", "acco"];
// kkr>work 以外を見るためのパスワード(簡易な目隠し。データ自体は暗号化されない)
const LOCK_PASSWORD = "8888";
const UNLOCK_KEY = "tm_unlocked";
const SUB_TABS = [
  { key: "総合", label: "総合" },
  { key: "趣味", label: "PB", color: "#F39800" },
  { key: "仕事", label: "work", color: "#8B6F3E" },
];
const REAL_SUBS = SUB_TABS.slice(1);

const PRIORITIES = [
  { v: 1, label: "急", color: "#F39800" },
  { v: 2, label: "並", color: "#12314F" },
  { v: 3, label: "低", color: "#7A7A7A" },
];

const PJ_PRIORITIES = [
  { v: 1, label: "重要×緊急", color: "#F39800" },
  { v: 2, label: "重要×不急", color: "#8B6F3E" },
  { v: 3, label: "低優先×緊急", color: "#12314F" },
  { v: 4, label: "低優先×不急", color: "#7A7A7A" },
];

const PJ_STATUSES = [
  { v: "done", label: "完了", color: "#6B7F6E" },
  { v: "hold", label: "保留", color: "#9B9B9B" },
];

const MOYAMOYA_COLOR = "#8E6FA8";

const MINUTE_OPTIONS = Array.from({ length: 48 }, (_, i) => (i + 1) * 15);
const WORK_MINUTES = 8 * 60;

const TIME_OPTIONS = Array.from({ length: 96 }, (_, i) => {
  const h = String(Math.floor(i / 4)).padStart(2, "0");
  const m = String((i % 4) * 15).padStart(2, "0");
  return `${h}:${m}`;
});

function TimeDropdown({ value, onChange, style }) {
  const [open, setOpen] = useState(false);
  const noonRef = useRef(null);

  useEffect(() => {
    if (open && noonRef.current) {
      noonRef.current.scrollIntoView({ block: "start" });
    }
  }, [open]);

  return (
    <div style={{ position: "relative" }}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        style={{ ...styles.scheduleEditInput, ...style, textAlign: "left", cursor: "pointer" }}
      >
        {value || "―"}
      </button>
      {open && (
        <div style={styles.timeDropdownList}>
          <div
            onClick={() => { onChange(""); setOpen(false); }}
            style={{ ...styles.timeDropdownItem, fontWeight: 700, color: "#F39800" }}
          >
            ― (未設定)
          </div>
          {TIME_OPTIONS.map((tm) => (
            <div
              key={tm}
              ref={tm === "12:00" ? noonRef : null}
              onClick={() => { onChange(tm); setOpen(false); }}
              style={{
                ...styles.timeDropdownItem,
                background: tm === value ? "#2C3645" : "transparent",
                color: tm === value ? "#FFFFFF" : "#2C3645",
              }}
            >
              {tm}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

function sub(text, done, priority, scheduledDate, startTime, estimatedMinutes, actualMinutes) {
  return {
    id: uid(),
    text,
    done,
    priority,
    scheduledDate: scheduledDate || null,
    startTime: startTime || null,
    estimatedMinutes: estimatedMinutes || null,
    actualMinutes: actualMinutes || null,
    createdAt: Date.now(),
    steps: [],
    skipCount: 0,
  };
}

function step(text) {
  return { id: uid(), text, done: false };
}

function formatDate(dateStr) {
  if (!dateStr) return "";
  const [y, m, d] = dateStr.split("-").map(Number);
  return `${m}/${d}`;
}

function formatDuration(mins) {
  if (!mins) return "";
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h && m) return `${h}時間${m}分`;
  if (h) return `${h}時間`;
  return `${m}分`;
}

function addMinutesToTime(time, minutes) {
  if (!time || !minutes) return "";
  const [h, m] = time.split(":").map(Number);
  const total = (h * 60 + m + minutes + 24 * 60) % (24 * 60);
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

function task(name, subtasks, startDate, endDate, estimatedMinutes) {
  return { id: uid(), name, subtasks, startDate: startDate || null, endDate: endDate || null, estimatedMinutes: estimatedMinutes || null, done: false };
}

function project(owner, name, tasks, subcategory, priority) {
  return { id: uid(), owner, name, tasks, subcategory: subcategory || null, priority: priority || 2, completedNote: "", nextAction: "", moyamoya: false };
}

// カモの小屋のTODO(あっこ/かける担当のサブタスクを含む親TODO)を、家族タブの
// 既存「カモの小屋」PJに同期する。内容(タスク名・サブタスク名)はカモ側が正、
// 完了状態(done)はタイムスタンプが新しい方が勝つ双方向。削除は行わない。
const KAMO_PROJECT_ID = "mrv5lsgyl1o3t";
const KAMO_SYNC_ASSIGNEES = ["あっこ", "かける"];

function mergeKamoSync(projects, kamoTodos, kamoSubtasks) {
  const kamoProject = projects.find((p) => p.id === KAMO_PROJECT_ID)
    || projects.find((p) => p.owner === "家族" && p.name === "カモの小屋");
  if (!kamoProject) return projects;

  const kamoSubsByTodo = {};
  (kamoSubtasks || []).forEach((s) => {
    if (!KAMO_SYNC_ASSIGNEES.includes(s.assignee)) return;
    (kamoSubsByTodo[s.parentTaskId] ||= []).push(s);
  });

  const qualifyingTodos = (kamoTodos || []).filter((t) => (kamoSubsByTodo[t.id] || []).length > 0);
  if (qualifyingTodos.length === 0) return projects;

  let changed = false;
  const existingTasks = kamoProject.tasks || [];
  const nextTasks = existingTasks.map((t) => ({ ...t, subtasks: t.subtasks.map((s) => ({ ...s })) }));

  qualifyingTodos.forEach((todo) => {
    let t = nextTasks.find((tt) => tt.sourceTodoId === todo.id);
    if (!t) {
      t = task(todo.task, [], null, null, null);
      t.sourceTodoId = todo.id;
      nextTasks.push(t);
      changed = true;
    } else if (t.name !== todo.task) {
      t.name = todo.task;
      changed = true;
    }

    kamoSubsByTodo[todo.id].forEach((kamoSub) => {
      const wantText = `【${kamoSub.assignee}】${kamoSub.name}`;
      let s = t.subtasks.find((ss) => ss.sourceSubtaskId === kamoSub.id);
      if (!s) {
        s = sub(wantText, kamoSub.status === "完了", 2, kamoSub.deadline || null, null, null, null);
        s.sourceSubtaskId = kamoSub.id;
        s.doneUpdatedAt = kamoSub.statusUpdatedAt || Date.now();
        t.subtasks.push(s);
        changed = true;
        return;
      }
      if (s.text !== wantText) {
        s.text = wantText;
        changed = true;
      }
      if (kamoSub.deadline && s.scheduledDate !== kamoSub.deadline) {
        s.scheduledDate = kamoSub.deadline;
        changed = true;
      }
      const kamoUpdatedAt = kamoSub.statusUpdatedAt || 0;
      if (kamoUpdatedAt > (s.doneUpdatedAt || 0)) {
        const wantDone = kamoSub.status === "完了";
        if (s.done !== wantDone) {
          s.done = wantDone;
          changed = true;
        }
        s.doneUpdatedAt = kamoUpdatedAt;
      }
    });
  });

  if (!changed) return projects;
  return projects.map((p) => (p.id === kamoProject.id ? { ...p, tasks: nextTasks } : p));
}

function seedProjects() {
  return [
    project("kkr", "サンプルPJ", [
      task("サンプルタスク", [
        sub("サブタスクA", false, 2),
        sub("サブタスクB", false, 1),
      ]),
    ], "仕事"),
  ];
}

function countSubtasks(items) {
  let done = 0, total = 0;
  for (const t of items) { total += 1; if (t.done) done += 1; }
  return { done, total };
}

function taskProgress(t) { return countSubtasks(t.subtasks); }

// タスク自体がdone、またはサブタスクに未完了が無い(0件含む)場合に「実質完了」とみなす
function taskEffectivelyDone(t) {
  return !!t.done || !t.subtasks.some((s) => !s.done);
}

function taskEstimatedSubtotal(t) {
  return t.subtasks.reduce((sum, s) => sum + (s.estimatedMinutes || 0), 0);
}

function taskActualSubtotal(t) {
  return t.subtasks.reduce((sum, s) => sum + (s.actualMinutes || 0), 0);
}

function taskEstimatedEffective(t) {
  return t.estimatedMinutes != null ? t.estimatedMinutes : taskEstimatedSubtotal(t);
}

// 過去の予定日は実績時間、未来(今日以降)の予定日は想定時間で集計する(ダッシュボード用)
function subEffectiveMinutes(s, todayStr) {
  return s.scheduledDate >= todayStr ? (s.estimatedMinutes || 0) : (s.actualMinutes || 0);
}

function pjProgress(p) {
  let done = 0, total = 0;
  for (const t of p.tasks) {
    const r = taskProgress(t);
    done += r.done;
    total += r.total;
  }
  return { done, total };
}

// PJ内に未完了タスク・未完了サブタスクがどちらも無い(=やり残しが無い)場合にtrue
function pjEffectivelyDone(p) {
  return p.tasks.length > 0 && p.tasks.every(taskEffectivelyDone);
}

const GRANULARITIES = [
  { key: "week", label: "週" },
  { key: "month", label: "月" },
  { key: "quarter", label: "四半期" },
];

// ガントのバー色は「優先度」ではなく「状態」で塗る(俯瞰時に遅れ・進行中が一目で分かるように)
const GANTT_STATUS = {
  upcoming: { key: "upcoming", label: "予定", color: "#9B9B9B" },
  active: { key: "active", label: "進行中", color: "#12314F" },
  overdue: { key: "overdue", label: "遅延", color: "#D64550" },
  done: { key: "done", label: "完了", color: "#8FA893" },
};

function ganttStatusOf(startDate, endDate, done, total, todayStr) {
  if (total > 0 && done >= total) return GANTT_STATUS.done;
  if (endDate && endDate < todayStr) return GANTT_STATUS.overdue;
  if (startDate && startDate <= todayStr) return GANTT_STATUS.active;
  return GANTT_STATUS.upcoming;
}

function startOfWeek(d) {
  const day = d.getDay();
  const diff = (day === 0 ? -6 : 1) - day;
  const monday = new Date(d);
  monday.setDate(d.getDate() + diff);
  return monday;
}

function isWeekdayStr(dateStr) {
  const day = new Date(dateStr + "T00:00:00").getDay();
  return day >= 1 && day <= 5;
}

function toDateStr(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function addDaysStr(dateStr, days) {
  const d = new Date(dateStr + "T00:00:00");
  d.setDate(d.getDate() + days);
  return toDateStr(d);
}

const WEEKDAY_LABELS = ["日", "月", "火", "水", "木", "金", "土"];
const MON_FIRST_LABELS = ["月", "火", "水", "木", "金", "土", "日"];

// 毎月第N◯曜は "m{N}-{曜日}" で持つ(N=1〜4、5は最終)。例: "m2-3" = 毎月第2水曜
function parseMonthlyRepeat(v) {
  const m = typeof v === "string" && v.match(/^m([1-5])-([0-6])$/);
  return m ? { n: Number(m[1]), w: Number(m[2]) } : null;
}
function monthlyRepeatValue(n, w) {
  return `m${n}-${w}`;
}
function monthlyRepeatLabel(n, w) {
  return `${n === 5 ? "最終" : `第${n}`}${WEEKDAY_LABELS[w]}曜`;
}
// 日付から「第何◯曜」を求める(29日以降=5回目は最終扱い)
function monthlyRepeatFromDate(dateStr) {
  const d = new Date(dateStr + "T00:00:00");
  return monthlyRepeatValue(Math.min(5, Math.ceil(d.getDate() / 7)), d.getDay());
}
// y年m月(1始まり)の毎月繰り返し日。n=5は最終◯曜
function monthlyRepeatDateIn(y, m, n, w) {
  if (n !== 5) return nthWeekdayOfMonth(y, m, w, n);
  const last = new Date(y, m, 0);
  last.setDate(last.getDate() - ((last.getDay() - w + 7) % 7));
  return toDateStr(last);
}

// 毎月◯日は "d{日}" で持つ(1〜31。"dL"は末日)。その月に無い日(2月30日など)は月末に寄せる
function parseMonthDayRepeat(v) {
  const m = typeof v === "string" && v.match(/^d([1-9]|[12]\d|3[01]|L)$/);
  return m ? (m[1] === "L" ? "L" : Number(m[1])) : null;
}
function monthDayRepeatLabel(day) {
  return day === "L" ? "末日" : `${day}日`;
}
// y年m月(1始まり)の毎月◯日
function monthDayDateIn(y, m, day) {
  const last = new Date(y, m, 0).getDate();
  const dd = day === "L" ? last : Math.min(day, last);
  return `${y}-${String(m).padStart(2, "0")}-${String(dd).padStart(2, "0")}`;
}
// dateStr当日を含めて、繰り返し設定に合う最初の日(設定直後に予定日を合わせるのに使う)
function firstOccurrenceOnOrAfter(dateStr, v) {
  if (typeof v === "number") return nextWeekdayOnOrAfter(dateStr, v);
  const md = parseMonthDayRepeat(v);
  if (md != null) {
    const [y, m] = dateStr.split("-").map(Number);
    const here = monthDayDateIn(y, m, md);
    return here >= dateStr ? here : monthDayDateIn(m === 12 ? y + 1 : y, m === 12 ? 1 : m + 1, md);
  }
  return dateStr;
}

function repeatWeekdayShortLabel(v) {
  const mr = parseMonthlyRepeat(v);
  if (mr) return monthlyRepeatLabel(mr.n, mr.w);
  const md = parseMonthDayRepeat(v);
  if (md != null) return monthDayRepeatLabel(md);
  if (v === "daily") return "毎日";
  if (v === "weekday") return "平日";
  if (v === "satsun") return "土日";
  if (v === "3m") return "3ヶ月毎";
  if (v === "6m") return "半年毎";
  if (v === "1y") return "1年毎";
  return `${WEEKDAY_LABELS[v]}曜`;
}

function repeatWeekdayTitle(v) {
  const mr = parseMonthlyRepeat(v);
  if (mr) return `毎月${monthlyRepeatLabel(mr.n, mr.w)}`;
  const md = parseMonthDayRepeat(v);
  if (md != null) return `毎月${monthDayRepeatLabel(md)}`;
  if (v === "daily") return "毎日";
  if (v === "weekday") return "平日(月〜金・祝日除く)";
  if (v === "satsun") return "毎週土曜・日曜";
  if (v === "3m") return "3ヶ月毎";
  if (v === "6m") return "半年毎";
  if (v === "1y") return "1年毎";
  return `毎週${WEEKDAY_LABELS[v]}曜`;
}

function addMonthsPreserveDay(dateStr, months) {
  const [y, m, day] = dateStr.split("-").map(Number);
  return toDateStr(new Date(y, m - 1 + months, day));
}

function addMonthsStr(dateStr, months) {
  const [y, m] = dateStr.split("-").map(Number);
  const d = new Date(y, m - 1 + months, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-01`;
}

// 月表示用に、その月を含む週の月曜始まりを7日区切りで敷き詰めた日付一覧を返す(前後月の日付も含む)
function monthGridDates(dateStr) {
  const [y, m] = dateStr.split("-").map(Number);
  const firstOfMonth = new Date(y, m - 1, 1);
  const lastOfMonth = new Date(y, m, 0);
  const gridStart = startOfWeek(firstOfMonth);
  const gridEnd = startOfWeek(lastOfMonth);
  gridEnd.setDate(gridEnd.getDate() + 6);
  const dates = [];
  for (let d = new Date(gridStart); d <= gridEnd; d.setDate(d.getDate() + 1)) dates.push(toDateStr(d));
  return dates;
}

function timeToMinutes(time) {
  if (!time) return null;
  const [h, m] = time.split(":").map(Number);
  return h * 60 + m;
}

function nthWeekdayOfMonth(year, month, weekday, nth) {
  const d = new Date(year, month - 1, 1);
  let count = 0;
  while (d.getMonth() === month - 1) {
    if (d.getDay() === weekday) {
      count += 1;
      if (count === nth) return toDateStr(d);
    }
    d.setDate(d.getDate() + 1);
  }
  return null;
}

function equinoxDateStr(year, season) {
  const base = season === "spring" ? 20.8431 : 23.2488;
  const day = Math.floor(base + 0.242194 * (year - 1980) - Math.floor((year - 1980) / 4));
  const month = season === "spring" ? 3 : 9;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

// 固定日・ハッピーマンデー・春分秋分から日本の祝日を算出し、振替休日/国民の休日も補う
function japanHolidaysOfYear(year) {
  const map = {
    [`${year}-01-01`]: "元日",
    [`${year}-02-11`]: "建国記念の日",
    [`${year}-02-23`]: "天皇誕生日",
    [`${year}-04-29`]: "昭和の日",
    [`${year}-05-03`]: "憲法記念日",
    [`${year}-05-04`]: "みどりの日",
    [`${year}-05-05`]: "こどもの日",
    [`${year}-08-11`]: "山の日",
    [`${year}-11-03`]: "文化の日",
    [`${year}-11-23`]: "勤労感謝の日",
    [nthWeekdayOfMonth(year, 1, 1, 2)]: "成人の日",
    [nthWeekdayOfMonth(year, 7, 1, 3)]: "海の日",
    [nthWeekdayOfMonth(year, 9, 1, 3)]: "敬老の日",
    [nthWeekdayOfMonth(year, 10, 1, 2)]: "スポーツの日",
    [equinoxDateStr(year, "spring")]: "春分の日",
    [equinoxDateStr(year, "autumn")]: "秋分の日",
  };
  for (const dstr of Object.keys(map)) {
    if (new Date(dstr + "T00:00:00").getDay() === 0) {
      let sub = dstr;
      do { sub = addDaysStr(sub, 1); } while (map[sub]);
      map[sub] = map[sub] || "振替休日";
    }
  }
  for (const dstr of Object.keys(map)) {
    const mid = addDaysStr(dstr, 1);
    const after = addDaysStr(dstr, 2);
    if (!map[mid] && map[after] && new Date(mid + "T00:00:00").getDay() !== 0) {
      map[mid] = "国民の休日";
    }
  }
  return map;
}

const _holidayCache = {};
function isJapanHoliday(dateStr) {
  const year = Number(dateStr.slice(0, 4));
  if (!_holidayCache[year]) _holidayCache[year] = japanHolidaysOfYear(year);
  return !!_holidayCache[year][dateStr];
}

function isWeekendOrHoliday(dateStr) {
  const day = new Date(dateStr + "T00:00:00").getDay();
  return day === 0 || day === 6 || isJapanHoliday(dateStr);
}

function nextWeekdayOnOrAfter(dateStr, weekday) {
  let d = dateStr;
  while (new Date(d + "T00:00:00").getDay() !== weekday) d = addDaysStr(d, 1);
  return d;
}

function nextBusinessDayOnOrAfter(dateStr) {
  let d = dateStr;
  while (isWeekendOrHoliday(d)) d = addDaysStr(d, 1);
  return d;
}

// 次回発生日を計算。weekdayが"weekday"なら平日(月~金・祝日除く)を繰り返す。shiftHolidayがtrueなら祝日・土日の場合1日ずつ後ろへずらす
// 繰り返しの「毎週◯曜」「毎月◯日」を選ぶポップアップ
function RepeatPickerModal({ kind, initial, onConfirm, onClose }) {
  const [val, setVal] = useState(initial);
  const cell = (selected) => ({ padding: "8px 0", fontSize: 13, fontWeight: 700, borderRadius: 6, cursor: "pointer", fontFamily: "inherit", border: "1.5px solid #2C3645", background: selected ? "#2C3645" : "#FFFFFF", color: selected ? "#FFFFFF" : "#2C3645" });
  return createPortal(
    <div style={{ ...styles.modalOverlay, zIndex: 60 }} onClick={(e) => { e.stopPropagation(); onClose(); }}>
      <div style={{ ...styles.modalBox, maxWidth: 340 }} onClick={(e) => e.stopPropagation()}>
        <div style={styles.modalHeader}>
          <h3 style={styles.modalTitle}>{kind === "weekly" ? "毎週 何曜日？" : "毎月 何日？"}</h3>
          <button type="button" onClick={onClose} aria-label="閉じる" style={styles.modalCloseBtn}>×</button>
        </div>
        {kind === "weekly" ? (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 4 }}>
            {MON_FIRST_LABELS.map((label) => {
              const idx = WEEKDAY_LABELS.indexOf(label);
              return <button key={idx} type="button" onClick={() => setVal(idx)} style={cell(val === idx)}>{label}</button>;
            })}
          </div>
        ) : (
          <>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 4 }}>
              {Array.from({ length: 31 }, (_, i) => i + 1).map((d) => (
                <button key={d} type="button" onClick={() => setVal(d)} style={cell(val === d)}>{d}</button>
              ))}
              <button type="button" onClick={() => setVal("L")} style={{ ...cell(val === "L"), gridColumn: "span 4" }}>末日</button>
            </div>
            <p style={{ ...styles.emptySmall, marginTop: 6 }}>29〜31日はその日が無い月は月末になります</p>
          </>
        )}
        <div style={styles.modalActions}>
          <button type="button" disabled={val == null} onClick={() => onConfirm(val)} style={{ ...styles.addBtn, opacity: val == null ? 0.4 : 1 }}>決定</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

// 繰り返しのプルダウン。「毎週◯曜…」「毎月◯日…」はポップアップで曜日・日にちを選ぶ
function RepeatSelect({ value, scheduledDate, onChange, style }) {
  const [picker, setPicker] = useState(null);
  const md = parseMonthDayRepeat(value);
  const isWeekly = typeof value === "number";
  const selectValue = parseMonthlyRepeat(value) ? "monthly" : isWeekly ? "weekly" : md != null ? "monthday" : (value ?? "");
  const baseDate = scheduledDate || toDateStr(new Date());
  // 確定時は予定日を最初の該当日へ合わせる(当日が該当日ならそのまま)
  const apply = (v) => {
    const aligned = firstOccurrenceOnOrAfter(baseDate, v);
    onChange(v, aligned !== scheduledDate ? aligned : null);
  };
  return (
    <>
      <select value={selectValue} onChange={(e) => {
        const v = e.target.value;
        if (v === "weekly") { setPicker({ kind: "weekly", initial: isWeekly ? value : new Date(baseDate + "T00:00:00").getDay() }); return; }
        if (v === "monthday") { setPicker({ kind: "monthday", initial: md ?? Number(baseDate.slice(8, 10)) }); return; }
        if (v === "monthly-same") { onChange(`d${Number(baseDate.slice(8, 10))}`, null); return; }
        onChange(v === "" ? "" : v === "monthly" ? monthlyRepeatFromDate(baseDate) : v, null);
      }} style={style}>
        <option value="">なし</option>
        <option value="daily">毎日</option>
        <option value="weekday">平日(月〜金・祝日除く)</option>
        <option value="satsun">毎週土曜・日曜</option>
        <option value="weekly">毎週◯曜…</option>
        <option value="monthly-same">毎月(予定日と同じ日)</option>
        <option value="monthday">毎月◯日…</option>
        <option value="monthly">毎月第N◯曜</option>
        <option value="3m">3ヶ月毎</option>
        <option value="6m">半年毎</option>
        <option value="1y">1年毎</option>
      </select>
      {(isWeekly || md != null) && (
        <button type="button" onClick={(e) => { e.preventDefault(); setPicker(isWeekly ? { kind: "weekly", initial: value } : { kind: "monthday", initial: md }); }}
          style={{ ...styles.inlineAddBtn, marginTop: 3, alignSelf: "flex-start" }} title="曜日・日にちを変更">
          {repeatWeekdayTitle(value)} ✎
        </button>
      )}
      {picker && (
        <RepeatPickerModal kind={picker.kind} initial={picker.initial} onClose={() => setPicker(null)}
          onConfirm={(v) => { setPicker(null); apply(picker.kind === "weekly" ? v : `d${v}`); }} />
      )}
    </>
  );
}

function computeNextRecurrenceDate(currentDateStr, weekday, shiftHoliday) {
  if (weekday === "daily") {
    let d = addDaysStr(currentDateStr, 1);
    if (shiftHoliday) {
      while (isWeekendOrHoliday(d)) d = addDaysStr(d, 1);
    }
    return d;
  }
  if (weekday === "weekday") {
    return nextBusinessDayOnOrAfter(addDaysStr(currentDateStr, 1));
  }
  if (weekday === "satsun") {
    let d = addDaysStr(currentDateStr, 1);
    while (![0, 6].includes(new Date(d + "T00:00:00").getDay())) d = addDaysStr(d, 1);
    return d;
  }
  const mr = parseMonthlyRepeat(weekday);
  if (mr) {
    const [y, m] = currentDateStr.split("-").map(Number);
    let next = monthlyRepeatDateIn(y, m, mr.n, mr.w);
    if (next <= currentDateStr) next = monthlyRepeatDateIn(m === 12 ? y + 1 : y, m === 12 ? 1 : m + 1, mr.n, mr.w);
    if (shiftHoliday) {
      while (isWeekendOrHoliday(next)) next = addDaysStr(next, 1);
    }
    return next;
  }
  const md = parseMonthDayRepeat(weekday);
  if (md != null) {
    const [y, m] = currentDateStr.split("-").map(Number);
    let next = monthDayDateIn(y, m, md);
    if (next <= currentDateStr) next = monthDayDateIn(m === 12 ? y + 1 : y, m === 12 ? 1 : m + 1, md);
    if (shiftHoliday) {
      while (isWeekendOrHoliday(next)) next = addDaysStr(next, 1);
    }
    return next;
  }
  if (weekday === "3m") return addMonthsPreserveDay(currentDateStr, 3);
  if (weekday === "6m") return addMonthsPreserveDay(currentDateStr, 6);
  if (weekday === "1y") return addMonthsPreserveDay(currentDateStr, 12);
  let next = nextWeekdayOnOrAfter(addDaysStr(currentDateStr, 1), weekday);
  if (shiftHoliday) {
    while (isWeekendOrHoliday(next)) next = addDaysStr(next, 1);
  }
  return next;
}

function bucketKeyFor(dateStr, granularity) {
  const d = new Date(dateStr + "T00:00:00");
  if (granularity === "day") return dateStr;
  if (granularity === "week") return toDateStr(startOfWeek(d));
  if (granularity === "month") return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
  if (granularity === "quarter") return `${d.getFullYear()}-Q${Math.floor(d.getMonth() / 3) + 1}`;
  return `${d.getFullYear()}`;
}

function bucketLabel(key, granularity) {
  if (granularity === "day") return formatDate(key);
  if (granularity === "week") { const [, m, d] = key.split("-").map(Number); return `${m}/${d}`; }
  if (granularity === "month") { const [y, m] = key.split("-").map(Number); return `${y}/${m}`; }
  if (granularity === "quarter") return key.replace("-", " ");
  return `${key}年`;
}

function generateBuckets(allStart, allEnd, granularity) {
  const buckets = [];
  if (granularity === "day") {
    for (let d = new Date(allStart + "T00:00:00"); d <= new Date(allEnd + "T00:00:00"); d.setDate(d.getDate() + 1)) {
      buckets.push(toDateStr(d));
    }
  } else if (granularity === "week") {
    let cur = startOfWeek(new Date(allStart + "T00:00:00"));
    const endW = startOfWeek(new Date(allEnd + "T00:00:00"));
    while (cur <= endW) { buckets.push(toDateStr(cur)); cur.setDate(cur.getDate() + 7); }
  } else if (granularity === "month") {
    let y = Number(allStart.slice(0, 4)), m = Number(allStart.slice(5, 7));
    const ey = Number(allEnd.slice(0, 4)), em = Number(allEnd.slice(5, 7));
    while (y < ey || (y === ey && m <= em)) {
      buckets.push(`${y}-${String(m).padStart(2, "0")}`);
      m += 1; if (m > 12) { m = 1; y += 1; }
    }
  } else if (granularity === "quarter") {
    let y = Number(allStart.slice(0, 4)), q = Math.floor((Number(allStart.slice(5, 7)) - 1) / 3) + 1;
    const ey = Number(allEnd.slice(0, 4)), eq = Math.floor((Number(allEnd.slice(5, 7)) - 1) / 3) + 1;
    while (y < ey || (y === ey && q <= eq)) {
      buckets.push(`${y}-Q${q}`);
      q += 1; if (q > 4) { q = 1; y += 1; }
    }
  } else {
    let y = Number(allStart.slice(0, 4)); const ey = Number(allEnd.slice(0, 4));
    while (y <= ey) { buckets.push(`${y}`); y += 1; }
  }
  return buckets;
}

// バケットキー(週なら月曜日付、月なら"YYYY-MM"等)の開始日を返す
function bucketStartDate(key, granularity) {
  if (granularity === "month") { const [y, m] = key.split("-").map(Number); return new Date(y, m - 1, 1); }
  if (granularity === "quarter") { const [y, q] = key.split("-Q").map(Number); return new Date(y, (q - 1) * 3, 1); }
  if (granularity === "year") return new Date(Number(key), 0, 1);
  return new Date(key + "T00:00:00"); // day / week
}

// 今日がバケット列の何列目あたり(小数)に来るか。範囲外ならnull
function todayColOffset(buckets, granularity, todayStr) {
  if (buckets.length === 0) return null;
  const idx = buckets.indexOf(bucketKeyFor(todayStr, granularity));
  if (idx === -1) return null;
  const start = bucketStartDate(buckets[idx], granularity).getTime();
  let end;
  if (idx + 1 < buckets.length) {
    end = bucketStartDate(buckets[idx + 1], granularity).getTime();
  } else {
    const s = bucketStartDate(buckets[idx], granularity);
    if (granularity === "month") end = new Date(s.getFullYear(), s.getMonth() + 1, 1).getTime();
    else if (granularity === "quarter") end = new Date(s.getFullYear(), s.getMonth() + 3, 1).getTime();
    else if (granularity === "year") end = new Date(s.getFullYear() + 1, 0, 1).getTime();
    else end = s.getTime() + 7 * 86400000;
  }
  const t = new Date(todayStr + "T00:00:00").getTime();
  return idx + Math.min(1, Math.max(0, (t - start) / (end - start)));
}

// 実タスクの期間に前後マージンを付け、常に今日を含む表示範囲を返す
function ganttRange(dateList, todayStr, fallbackDays) {
  const sorted = [...dateList].sort();
  const lo = sorted.length && sorted[0] < todayStr ? sorted[0] : todayStr;
  const hi = sorted.length && sorted[sorted.length - 1] > todayStr ? sorted[sorted.length - 1] : (sorted.length ? todayStr : addDaysStr(todayStr, fallbackDays));
  return { rangeStart: addDaysStr(lo, -7), rangeEnd: addDaysStr(hi, 14) };
}

function GanttToolbar({ granularity, setGranularity }) {
  return (
    <div style={styles.ganttToolbar}>
      <div style={styles.granularityGroup}>
        {GRANULARITIES.map((g) => (
          <button type="button" key={g.key} onClick={() => setGranularity(g.key)}
            style={{ ...styles.granularityBtn, background: granularity === g.key ? "#2C3645" : "transparent", color: granularity === g.key ? "#FFFFFF" : "#2C3645" }}>
            {g.label}
          </button>
        ))}
      </div>
      <div style={styles.ganttLegend}>
        {Object.values(GANTT_STATUS).map((st) => (
          <span key={st.key} style={styles.ganttLegendItem}>
            <span style={{ ...styles.ganttLegendDot, background: st.color }} />{st.label}
          </span>
        ))}
      </div>
    </div>
  );
}

function GanttTodayLine({ offset, colWidth }) {
  if (offset == null) return null;
  return (
    <div style={{ ...styles.ganttTodayLine, left: offset * (colWidth + 2) }}>
      <span style={styles.ganttTodayFlag}>今日</span>
    </div>
  );
}

function GanttLabelCell({ name, pct, onClick }) {
  const body = (
    <>
      <span style={styles.ganttLabelName}>{name}</span>
      <span style={styles.ganttLabelPct}>{pct == null ? "–" : `${pct}%`}</span>
    </>
  );
  if (onClick) {
    return <button type="button" onClick={onClick} style={{ ...styles.ganttLabelCell, ...styles.ganttLabelBtn }} title={name}>{body}</button>;
  }
  return <div style={styles.ganttLabelCell} title={name}>{body}</div>;
}

function GanttChart({ project }) {
  const [granularity, setGranularity] = useState("week");
  const todayStr = toDateStr(new Date());
  const rows = [];
  for (const t of project.tasks) {
    if (!t.startDate || !t.endDate) continue;
    const { done, total } = taskProgress(t);
    rows.push({ id: t.id, name: t.name, startDate: t.startDate, endDate: t.endDate, done, total });
  }
  const rowsSorted = [...rows].sort((a, b) => a.startDate.localeCompare(b.startDate));
  const { rangeStart, rangeEnd } = ganttRange(rows.flatMap((r) => [r.startDate, r.endDate]), todayStr, 30);
  const buckets = generateBuckets(rangeStart, rangeEnd, granularity);
  const colWidth = { week: 46, month: 52, quarter: 60 }[granularity] || 46;
  const todayOff = todayColOffset(buckets, granularity, todayStr);
  const clampIdx = (dateStr) => {
    const d = dateStr < rangeStart ? rangeStart : dateStr > rangeEnd ? rangeEnd : dateStr;
    const i = buckets.indexOf(bucketKeyFor(d, granularity));
    return i === -1 ? 0 : i;
  };

  return (
    <div style={styles.ganttWrap}>
      <GanttToolbar granularity={granularity} setGranularity={setGranularity} />
      {rowsSorted.length === 0 ? (
        <p style={styles.ganttEmpty}>開始日・終了日が設定されたタスクがまだない。</p>
      ) : (
        <div style={styles.ganttSplitWrap}>
          <div style={{ ...styles.ganttLabelCol, width: 132 }}>
            <div style={styles.ganttLabelHeaderCell} />
            {rowsSorted.map((r) => <GanttLabelCell key={r.id} name={r.name} pct={r.total ? Math.round((r.done / r.total) * 100) : null} />)}
          </div>
          <div style={styles.ganttScroll}>
            <div style={{ ...styles.ganttGrid, position: "relative", gridTemplateColumns: `repeat(${buckets.length}, ${colWidth}px)`, gridTemplateRows: `26px repeat(${rowsSorted.length}, 22px)` }}>
              {buckets.map((b, i) => <div key={b} style={{ ...styles.ganttDateCell, gridRow: 1, gridColumn: i + 1 }}>{bucketLabel(b, granularity)}</div>)}
              <GanttTodayLine offset={todayOff} colWidth={colWidth} />
              {rowsSorted.map((r, idx) => {
                const s = clampIdx(r.startDate);
                const e = clampIdx(r.endDate);
                const pct = r.total ? Math.round((r.done / r.total) * 100) : 0;
                const st = ganttStatusOf(r.startDate, r.endDate, r.done, r.total, todayStr);
                return (
                  <div key={r.id} style={{ ...styles.ganttBarTrack, background: st.color + "30", gridRow: idx + 2, gridColumn: `${s + 1} / ${e + 2}` }}
                    title={`${r.name}　${formatDate(r.startDate)}〜${formatDate(r.endDate)}　${r.done}/${r.total}　${st.label}`}>
                    <div style={{ ...styles.ganttBarFill, width: r.total ? `${pct}%` : "100%", background: st.color }} />
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function exportProjectExcel(project) {
  const wb = XLSX.utils.book_new();

  const rows = [
    ["タスク一覧"],
    ["タスク名", "開始日", "終了日", "想定時間(分)", "進捗"],
    ...project.tasks.map((t) => {
      const { done, total } = taskProgress(t);
      return [t.name, t.startDate || "", t.endDate || "", taskEstimatedEffective(t) || "", `${done}/${total}`];
    }),
    [],
    ["完了事項"],
    [project.completedNote || ""],
    [],
    ["ネクストアクション"],
    [project.nextAction || ""],
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), "PJ詳細");

  const dateStr = toDateStr(new Date()).replace(/-/g, "");
  const safeName = (project.name || "PJ").replace(/[\\/:*?"<>|]/g, "_");
  XLSX.writeFile(wb, `${safeName}_${dateStr}.xlsx`);
}

function exportWeekTasksExcel(label, tasks) {
  const wb = XLSX.utils.book_new();

  const rows = [
    ["日付", "曜日", "完了", "サブタスク名", "想定時間(分)", "タスク名", "PJ名"],
    ...tasks.map(({ pjName, taskName, sub: s }) => {
      const dt = new Date(s.scheduledDate + "T00:00:00");
      return [s.scheduledDate, WEEKDAY_LABELS[dt.getDay()], s.done ? "済" : "", s.text, s.estimatedMinutes || "", taskName, pjName];
    }),
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), label);

  const dateStr = toDateStr(new Date()).replace(/-/g, "");
  XLSX.writeFile(wb, `${label}_${dateStr}.xlsx`);
}

function NoteField({ title, placeholder, value, onChange }) {
  return (
    <>
      <h4 style={styles.sectionTitle}>{title}</h4>
      <textarea value={value || ""} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} style={styles.noteTextarea} />
    </>
  );
}

// 目標管理対象のPJは名前の頭に☆を付けて表示する
function pjLabel(p) {
  return p ? `${p.goalTarget ? "☆" : ""}${p.name}` : "";
}

// PJ選択リスト用の並び: 名前の先頭の数字の小さい順(☆などの記号は無視)→数字で始まらないPJは元の順のまま後ろ
function sortPJsByNumber(list) {
  const num = (p) => { const m = String(p.name || "").replace(/^[\s☆★]+/, "").match(/^\d+/); return m ? Number(m[0]) : null; };
  return list.map((p, i) => ({ p, i, n: num(p) }))
    .sort((a, b) => (a.n == null) - (b.n == null) || (a.n ?? 0) - (b.n ?? 0) || a.i - b.i)
    .map((x) => x.p);
}

// kkr>workのPJ・タスク・サブタスクには担当を付けられる。選択肢はスプレッドシート(Assigneesシート)で端末間同期
const DEFAULT_ASSIGNEES = ["永井", "田之上"];
function isWorkPJ(p) {
  return !!p && p.owner === "kkr" && p.subcategory === "仕事";
}

// 担当(複数選択)。ボタンを押すとチェックボックスの選択画面が開き、そこから担当者リストの編集も開ける。
// labelや別モーダルの中に置いても誤作動しないよう、選択画面はbody直下にポータルで出す
function AssigneePicker({ value, assignees, onChange, onEditList, style }) {
  const [open, setOpen] = useState(false);
  const selected = value || [];
  const extra = selected.filter((n) => !assignees.includes(n));
  const toggle = (n) => onChange(selected.includes(n) ? selected.filter((x) => x !== n) : [...assignees, ...extra].filter((x) => x === n || selected.includes(x)));
  return (
    <>
      <button type="button" onClick={(e) => { e.preventDefault(); setOpen(true); }}
        style={{ ...styles.moveSelect, ...styles.assigneeBtn, ...(selected.length ? styles.assigneeSet : null), ...style }} aria-label="担当を変更" title="担当">
        {selected.length ? selected.join("・") : "担当なし"}
      </button>
      {open && createPortal(
        <div style={{ ...styles.modalOverlay, zIndex: 60 }} onClick={(e) => { e.stopPropagation(); setOpen(false); }}>
          <div style={{ ...styles.modalBox, maxWidth: 320 }} onClick={(e) => e.stopPropagation()}>
            <div style={styles.modalHeader}>
              <h3 style={styles.modalTitle}>担当を選ぶ</h3>
              <button type="button" onClick={() => setOpen(false)} aria-label="閉じる" style={styles.modalCloseBtn}>×</button>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {[...assignees, ...extra].map((n) => (
                <label key={n} style={styles.goalCheckLabel}>
                  <input type="checkbox" checked={selected.includes(n)} onChange={() => toggle(n)} />
                  {n}{!assignees.includes(n) && <span style={{ color: "#9B9B9B", fontWeight: 400 }}>(リスト外)</span>}
                </label>
              ))}
              {assignees.length === 0 && extra.length === 0 && <p style={styles.emptySmall}>担当者リストが空です</p>}
            </div>
            <div style={{ ...styles.modalActions, justifyContent: "space-between" }}>
              <div style={{ display: "flex", gap: 6 }}>
                <button type="button" onClick={() => onChange([])} style={styles.inlineAddBtn}>クリア</button>
                <button type="button" onClick={() => { setOpen(false); onEditList(); }} style={styles.inlineAddBtn}>✎ リストを編集</button>
              </div>
              <button type="button" onClick={() => setOpen(false)} style={styles.addBtn}>閉じる</button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}

// 担当者リストの編集(追加・名前変更・並び替え・削除)。保存時に名前変更をPJ/タスク/サブタスクへ反映する
function AssigneeListModal({ assignees, onSave, onClose }) {
  const [rows, setRows] = useState(() => assignees.map((n) => ({ key: uid(), orig: n, name: n })));
  const [newName, setNewName] = useState("");
  const names = rows.map((r) => r.name.trim());
  const dup = names.find((n, i) => n && names.indexOf(n) !== i);
  const empty = names.some((n) => !n);
  function addRow(e) {
    e.preventDefault();
    const n = newName.trim();
    if (!n || names.includes(n)) return;
    setRows((prev) => [...prev, { key: uid(), orig: null, name: n }]);
    setNewName("");
  }
  function move(i, d) {
    setRows((prev) => { const next = prev.slice(); const j = i + d; if (j < 0 || j >= next.length) return prev; [next[i], next[j]] = [next[j], next[i]]; return next; });
  }
  function save() {
    if (dup || empty) return;
    const renames = {};
    rows.forEach((r) => { if (r.orig && r.orig !== r.name.trim()) renames[r.orig] = r.name.trim(); });
    onSave(names, renames);
  }
  return (
    <div style={styles.modalOverlay} onClick={onClose}>
      <div style={styles.modalBox} onClick={(e) => e.stopPropagation()}>
        <div style={styles.modalHeader}>
          <h3 style={styles.modalTitle}>担当者リストを編集</h3>
          <button type="button" onClick={onClose} aria-label="閉じる" style={styles.modalCloseBtn}>×</button>
        </div>
        <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
          {rows.length === 0 && <li style={styles.emptySmall}>担当者なし</li>}
          {rows.map((r, i) => (
            <li key={r.key} style={{ ...styles.calendarLine1, marginBottom: 6 }}>
              <div style={styles.reorderBtns}>
                <button type="button" onClick={() => move(i, -1)} disabled={i === 0} style={{ ...styles.reorderBtn, opacity: i === 0 ? 0.3 : 1 }} aria-label="上へ移動">▲</button>
                <button type="button" onClick={() => move(i, 1)} disabled={i === rows.length - 1} style={{ ...styles.reorderBtn, opacity: i === rows.length - 1 ? 0.3 : 1 }} aria-label="下へ移動">▼</button>
              </div>
              <input type="text" value={r.name} onChange={(e) => setRows((prev) => prev.map((x) => (x.key === r.key ? { ...x, name: e.target.value } : x)))}
                style={{ ...styles.scheduleEditInput, flex: 1, minWidth: 0 }} aria-label="担当者名" />
              <button type="button" onClick={() => setRows((prev) => prev.filter((x) => x.key !== r.key))} aria-label="担当者を削除" style={styles.deleteBtn}>×</button>
            </li>
          ))}
        </ul>
        <form onSubmit={addRow} style={{ ...styles.calendarLine1, marginTop: 8 }}>
          <input type="text" value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="担当者を追加…" style={{ ...styles.scheduleEditInput, flex: 1, minWidth: 0 }} />
          <button type="submit" style={styles.inlineAddBtn}>＋追加</button>
        </form>
        <p style={{ ...styles.emptySmall, marginTop: 8 }}>名前を変えると、その担当が付いたPJ・タスク・サブタスクも新しい名前に変わる。削除しても付いている担当はそのまま残る(リスト外と表示)。</p>
        {(dup || empty) && <p style={{ fontSize: 12, color: "#C0392B", margin: "4px 0" }}>{empty ? "空欄の名前がある" : `「${dup}」が重複している`}</p>}
        <div style={styles.modalActions}>
          <button type="button" onClick={onClose} style={styles.inlineAddBtn}>キャンセル</button>
          <button type="button" onClick={save} disabled={!!dup || empty} style={styles.addBtn}>保存</button>
        </div>
      </div>
    </div>
  );
}

// 関連リンク: スキーム無しで入力されたURLはhttps://を補う
function normalizeLink(v) {
  const s = (v || "").trim();
  if (!s) return "";
  return /^[a-z][a-z0-9+.-]*:/i.test(s) ? s : `https://${s}`;
}

function PJDetailModal({ project, onUpdateNote, onUpdateName, onUpdateStatus, onUpdatePriority, onUpdateSubcategory, onToggleMoyamoya, onRemove, onOpenTask, onOpenSub, onClose, onAddTask, onAddSubtask, themes, assignees, onEditAssignees, onUpdateTaskAssignees, onUpdateSubtaskAssignees }) {
  const [exporting, setExporting] = useState(false);
  const [linkDraft, setLinkDraft] = useState(null); // null=表示中、文字列=編集中
  function saveLink() {
    onUpdateNote(project.id, "relatedLink", normalizeLink(linkDraft));
    setLinkDraft(null);
  }
  // PJ名の入力中の値。空欄は保存せず、フォーカスが外れたら直前の名前に戻す
  const [nameDraft, setNameDraft] = useState(project.name);
  const [openTasks, setOpenTasks] = useState(() => new Set());
  const [doneVisibleTasks, setDoneVisibleTasks] = useState(() => new Set());

  function toggleOpenTask(id) { setOpenTasks((prev) => { const next = new Set(prev); next.has(id) ? next.delete(id) : next.add(id); return next; }); }
  function toggleDoneVisible(id) { setDoneVisibleTasks((prev) => { const next = new Set(prev); next.has(id) ? next.delete(id) : next.add(id); return next; }); }

  async function handleExport() {
    setExporting(true);
    try {
      exportProjectExcel(project);
    } finally {
      setExporting(false);
    }
  }

  return (
    <div style={styles.modalOverlay} onClick={onClose}>
      <div style={styles.modalBoxLarge} onClick={(e) => e.stopPropagation()}>
        <div style={styles.modalHeader}>
          {project.goalTarget && <span style={{ ...styles.goalStar, fontSize: 26 }} title="目標管理対象">☆</span>}
          <input type="text" value={nameDraft}
            onChange={(e) => { setNameDraft(e.target.value); if (e.target.value.trim()) onUpdateName(project.id, e.target.value); }}
            onBlur={() => { if (!nameDraft.trim()) setNameDraft(project.name); }}
            style={{ ...styles.modalTitle, fontSize: 26, fontWeight: 800, flex: 1, minWidth: 0, border: "none", borderBottom: "1.5px dashed #D8D8D8", background: "transparent", padding: "4px 4px", marginRight: 8 }}
            aria-label="PJ名を編集" />
          <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
            <button type="button" onClick={handleExport} disabled={exporting} style={styles.addBtn}>{exporting ? "出力中…" : "Excelで出力"}</button>
            <button type="button" onClick={onClose} aria-label="閉じる" style={styles.modalCloseBtn}>×</button>
          </div>
        </div>

        <div style={{ ...styles.pjLinkRow, flexDirection: "column", alignItems: "stretch", gap: 8 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <select value={project.status || ""} onChange={(e) => onUpdateStatus(project.id, e.target.value)} style={{ ...styles.moveSelect, fontSize: 12, padding: "4px 6px" }} aria-label="状態を変更">
              <option value="">進行中</option>
              {PJ_STATUSES.map((st) => <option key={st.v} value={st.v}>{st.label}</option>)}
            </select>
            {isWorkPJ(project) && (
              <span style={styles.goalCheckLabel}>担当
                <AssigneePicker value={project.assignees} assignees={assignees} onChange={(v) => onUpdateNote(project.id, "assignees", v)} onEditList={onEditAssignees} style={{ fontSize: 12, maxWidth: 160 }} />
              </span>
            )}
            {project.relatedLink
              ? <a href={project.relatedLink} target="_blank" rel="noopener noreferrer" style={{ ...styles.pjLinkLabel, color: "#1F5FA8", textDecoration: "underline" }} title={project.relatedLink}>関連リンク</a>
              : <span style={{ ...styles.pjLinkLabel, color: "#9B9B9B" }} title="未設定">関連リンク</span>}
            {linkDraft === null ? (
              <>
                <button type="button" onClick={() => setLinkDraft(project.relatedLink || "")} style={styles.inlineAddBtn}>編集</button>
              </>
            ) : (
              <form onSubmit={(e) => { e.preventDefault(); saveLink(); }} style={{ display: "flex", gap: 6, flex: 1, minWidth: 0, alignItems: "center" }}>
                <input type="text" value={linkDraft} onChange={(e) => setLinkDraft(e.target.value)} autoFocus placeholder="https://… (空にして保存で削除)"
                  style={{ ...styles.scheduleEditInput, flex: 1, minWidth: 0 }} aria-label="関連リンクのURL" />
                <button type="submit" style={styles.inlineAddBtn}>保存</button>
                <button type="button" onClick={() => setLinkDraft(null)} style={{ ...styles.inlineAddBtn, color: "#7A7A7A", borderColor: "#B5B5B5" }}>キャンセル</button>
              </form>
            )}
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <span style={styles.pjLinkLabel}>テーマ</span>
            <select value={project.themeId || ""} onChange={(e) => onUpdateNote(project.id, "themeId", e.target.value || null)} style={{ ...styles.moveSelect, fontSize: 12, maxWidth: 200 }} aria-label="テーマを変更">
              <option value="">テーマなし</option>
              {(themes || []).filter((t) => t.owner === project.owner && (!PERSON_KEYS.includes(project.owner) || t.subcategory === project.subcategory) || t.id === project.themeId).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
            <select value={project.priority || 2} onChange={(e) => onUpdatePriority(project.id, Number(e.target.value))} style={{ ...styles.moveSelect, fontSize: 12 }} aria-label="優先度を変更">
              {PJ_PRIORITIES.map((pr) => <option key={pr.v} value={pr.v}>{pr.label}</option>)}
            </select>
            {PERSON_KEYS.includes(project.owner) && (
              <select value={project.subcategory || ""} onChange={(e) => onUpdateSubcategory(project.id, e.target.value)} style={{ ...styles.moveSelect, fontSize: 12 }} aria-label="サブカテゴリを変更">
                {REAL_SUBS.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
              </select>
            )}
            {isWorkPJ(project) && (
              <button type="button" onClick={() => onToggleMoyamoya(project.id)}
                style={{ ...styles.moyamoyaToggleBtn, background: project.moyamoya ? MOYAMOYA_COLOR : "transparent", color: project.moyamoya ? "#FFFFFF" : MOYAMOYA_COLOR, borderColor: MOYAMOYA_COLOR }}
                aria-label={project.moyamoya ? "もやもやから外す" : "もやもやに入れる"}>もや</button>
            )}
            <label style={styles.goalCheckLabel}>
              <input type="checkbox" checked={!!project.goalTarget} onChange={(e) => onUpdateNote(project.id, "goalTarget", e.target.checked)} />
              目標管理対象
            </label>
          </div>
        </div>

        {(() => {
          const rate = Math.max(0, Math.min(100, Number(project.progressRate) || 0));
          return (
            <div style={styles.pjProgressRow}>
              <span style={styles.pjProgressLabel}>進捗率</span>
              <div style={styles.pjProgressBarOuter}>
                <div style={{ ...styles.pjProgressBarFill, width: `${rate}%` }} />
              </div>
              <input
                type="number"
                min={0}
                max={100}
                step={5}
                value={project.progressRate ?? 0}
                onChange={(e) => {
                  const v = Math.max(0, Math.min(100, Number(e.target.value) || 0));
                  onUpdateNote(project.id, "progressRate", v);
                }}
                style={styles.pjProgressInput}
                aria-label="進捗率を入力"
              />
              <span style={styles.pjProgressPct}>%</span>
            </div>
          );
        })()}

        <GanttChart project={project} />

        <NoteField
          title="ネクストアクション"
          placeholder="次にやることを入力…"
          value={project.nextAction}
          onChange={(v) => onUpdateNote(project.id, "nextAction", v)}
        />

        <NoteField
          title="完了事項"
          placeholder="完了した内容を入力…"
          value={project.completedNote}
          onChange={(v) => onUpdateNote(project.id, "completedNote", v)}
        />

        <NoteField
          title="依頼元・ねらい"
          placeholder="誰に求められ、何のためにやるか（例：松岡COO／経営と現場をつなぐ）"
          value={project.purpose || ""}
          onChange={(v) => onUpdateNote(project.id, "purpose", v)}
        />

        <div style={styles.sectionTitleRow}>
          <h4 style={styles.sectionTitleFlush}>タスク・サブタスク一覧</h4>
          <button type="button" onClick={() => onAddTask(project.id, pjLabel(project))} style={styles.inlineAddBtn}>＋タスク</button>
        </div>
        <ul style={styles.detailTaskList}>
          {project.tasks.length === 0 && <li style={styles.emptySmall}>タスクなし</li>}
          {project.tasks.map((t) => {
            const { done, total } = taskProgress(t);
            const open = openTasks.has(t.id);
            const showDone = doneVisibleTasks.has(t.id);
            const visibleSubtasks = showDone ? t.subtasks : t.subtasks.filter((s) => !s.done);
            return (
              <li key={t.id} style={styles.detailTaskGroup}>
                <div style={styles.detailTaskRow}>
                  <button type="button" onClick={() => toggleOpenTask(t.id)} style={styles.collapseBtnSm} aria-label={open ? "折りたたむ" : "展開する"}>{open ? "▾" : "▸"}</button>
                  <button type="button" onClick={() => onOpenTask(project.id, t.id)} style={{ ...styles.taskEditSubBtn, ...styles.detailTaskName, textDecoration: t.done ? "line-through" : "none" }} title="タスクを編集">{t.name}</button>
                  {isWorkPJ(project) && <AssigneePicker value={t.assignees} assignees={assignees} onChange={(v) => onUpdateTaskAssignees(project.id, t.id, v)} onEditList={onEditAssignees} />}
                  <span style={styles.calEstTag}>{t.startDate ? formatDate(t.startDate) : "―"}〜{t.endDate ? formatDate(t.endDate) : "―"}</span>
                  <span style={styles.progressTagSm}>{done}/{total}</span>
                  <button type="button" onClick={() => toggleDoneVisible(t.id)}
                    style={{ ...styles.eyeToggleBtn, background: showDone ? "#F0F0F0" : "transparent" }}
                    aria-label={showDone ? "完了済みサブタスクを隠す" : "完了済みサブタスクを表示"}>
                    {showDone ? "👁" : "🙈"}
                  </button>
                  <button type="button" onClick={() => onAddSubtask(project.id, t.id, pjLabel(project), t.name)} style={styles.inlineAddBtn}>＋サブ</button>
                </div>
                {open && (
                  <ul style={styles.detailSubList}>
                    {t.subtasks.length === 0 && <li style={styles.emptySmall}>サブタスクなし</li>}
                    {t.subtasks.length > 0 && visibleSubtasks.length === 0 && <li style={styles.emptySmall}>完了済みサブタスクのみ(👁で表示できる)</li>}
                    {visibleSubtasks.map((s) => (
                      <li key={s.id} style={styles.detailSubRow}>
                        <span style={{ ...styles.doneMark, opacity: s.done ? 1 : 0.15 }}>✅</span>
                        <button type="button" onClick={() => onOpenSub(project.id, t.id, s.id)} style={{ ...styles.taskEditSubBtn, ...styles.subText, textDecoration: s.done ? "line-through" : "none", color: s.done ? "#9B9B9B" : "#2C3645" }} title="サブタスクを編集">{s.text}</button>
                        {s.scheduledDate && <span style={styles.calEstTag}>{formatDate(s.scheduledDate)}</span>}
                        {isWorkPJ(project) && <AssigneePicker value={s.assignees} assignees={assignees} onChange={(v) => onUpdateSubtaskAssignees(project.id, t.id, s.id, v)} onEditList={onEditAssignees} />}
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>

        <div style={{ ...styles.modalActions, justifyContent: "space-between" }}>
          <button type="button" onClick={() => onRemove(project.id)} style={styles.inlineAddBtn}>PJを削除</button>
          <button type="button" onClick={onClose} style={styles.addBtn}>閉じる</button>
        </div>
      </div>
    </div>
  );
}

const DAY_JP = ["日", "月", "火", "水", "木", "金", "土"];

function DateGroupedTaskList({ dates, tasks, openDates, onToggleDate, onToggleDone, onMoveDate, stamping, dayViewDate, emptyMessage, showActual, renderSendButton, onSkip, onUpdateSchedule }) {
  const groups = dates
    .map((d) => ({ date: d, items: tasks.filter((t) => t.sub.scheduledDate === d) }))
    .filter((g) => g.items.length > 0);

  if (groups.length === 0) return <p style={styles.emptySmall}>{emptyMessage}</p>;

  return (
    <ul style={styles.todayList}>
      {groups.map((g) => {
        const dt = new Date(g.date + "T00:00:00");
        const open = openDates.has(g.date);
        const estTotal = g.items.reduce((sum, t) => sum + (t.sub.estimatedMinutes || 0), 0);
        return (
          <li key={g.date} style={styles.dateGroupCard}>
            <button type="button" onClick={() => onToggleDate(g.date)} style={styles.dateGroupHeader} aria-label={open ? "折りたたむ" : "展開する"}>
              <span style={styles.collapseBtnSm}>{open ? "▾" : "▸"}</span>
              <span style={styles.dateGroupLabel}>{formatDate(g.date)}({DAY_JP[dt.getDay()]})</span>
              <span style={styles.dateGroupCount}>{g.items.length}件</span>
              {estTotal > 0 && <span style={styles.calEstTag}>想定計{formatDuration(estTotal)}</span>}
            </button>
            {open && (
              <ul style={styles.dateGroupList}>
                {g.items.map(({ pjId, pjName, taskId, taskName, sub: s }) => (
                  <li key={s.id} style={styles.calendarCard} className="row-in">
                    <div style={styles.calendarLine1}>
                      <button onClick={() => onToggleDone(pjId, taskId, s.id)} aria-label={s.done ? "未完了に戻す" : "完了にする"} style={styles.stampWrap}>
                        {s.done ? <span style={styles.hankoStamp} className={stamping === s.id ? "hanko-pop" : ""}>済</span> : <span style={styles.hankoEmpty} />}
                      </button>
                      <span style={styles.calEstTag}>想定{s.estimatedMinutes ? formatDuration(s.estimatedMinutes) : "―"}</span>
                      {showActual && (
                        onUpdateSchedule ? (
                          <>
                            <span style={styles.calendarLine2Label}>実績</span>
                            <select value={s.actualMinutes || ""} onChange={(e) => onUpdateSchedule(pjId, taskId, s.id, "actualMinutes", e.target.value ? Number(e.target.value) : "")} style={{ ...styles.scheduleEditInput, width: 64 }}>
                              <option value="">―</option>
                              {MINUTE_OPTIONS.map((m) => <option key={m} value={m}>{formatDuration(m)}</option>)}
                            </select>
                          </>
                        ) : (
                          <span style={styles.calEstTag}>実績{s.actualMinutes ? formatDuration(s.actualMinutes) : "―"}</span>
                        )
                      )}
                      <span style={{ ...styles.calSubCol, textDecoration: s.done ? "line-through" : "none", color: s.done ? "#9B9B9B" : "#2C3645" }} title={s.text}>{s.text}</span>
                    </div>
                    <div style={styles.calendarLine2}>
                      <button type="button" onClick={() => onMoveDate({ pjId, taskId, subId: s.id, date: s.scheduledDate || dayViewDate, time: s.startTime || "" })} aria-label="予定日を変更" style={styles.inlineAddBtn}>📅変更</button>
                      {onSkip && (
                        <button type="button" onClick={() => onSkip(pjId, taskId, s.id)}
                          title={s.repeatWeekday != null ? "次回発生日へ先送り" : "翌日へ先送り"}
                          aria-label="先送り" style={styles.inlineAddBtn}>⏭先送り</button>
                      )}
                      {!!s.skipCount && <span style={styles.skipBadge} title={`先送り${s.skipCount}回`}>⏭×{s.skipCount}</span>}
                      {renderSendButton && renderSendButton(s)}
                      <span style={styles.calPjCol} title={pjName}>{pjName}</span>
                      <span style={styles.calTaskCol} title={taskName}>{taskName}</span>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </li>
        );
      })}
    </ul>
  );
}

const CAL_HOUR_START = 6;
const CAL_HOUR_END = 24;
const CAL_HOUR_HEIGHT = 36;
const CAL_TIME_BANDS = [
  { start: 0, end: 7, color: "#EAE6F7" },
  { start: 7, end: 9, color: "#FFF6D9" },
  { start: 9, end: 18, color: "#E4F5E9" },
  { start: 18, end: 24, color: "#E1F0FA" },
];
function calBandColorForHour(h) {
  const band = CAL_TIME_BANDS.find((b) => h >= b.start && h < b.end);
  return band ? band.color : "#FFFFFF";
}

function CalendarMonthView({ monthDateStr, tasksByDate, todayStr, ownerColorOf, onSelectDay }) {
  const [y, m] = monthDateStr.split("-").map(Number);
  const dates = monthGridDates(monthDateStr);
  return (
    <div>
      <div style={styles.calMonthHeaderRow}>
        {MON_FIRST_LABELS.map((l) => <span key={l} style={styles.calMonthHeaderCell}>{l}</span>)}
      </div>
      <div style={styles.calMonthGrid}>
        {dates.map((d) => {
          const dt = new Date(d + "T00:00:00");
          const inMonth = dt.getMonth() + 1 === m && dt.getFullYear() === y;
          const items = tasksByDate[d] || [];
          const owners = [...new Set(items.map((i) => i.owner))];
          const holiday = isJapanHoliday(d);
          const weekday = dt.getDay();
          const dateColor = holiday || weekday === 0 ? "#D64550" : weekday === 6 ? "#2E86DE" : "#2C3645";
          return (
            <button
              type="button"
              key={d}
              onClick={() => onSelectDay(d)}
              style={{ ...styles.calMonthCell, opacity: inMonth ? 1 : 0.4, background: d === todayStr ? "#FFF6E5" : "#FFFFFF" }}
              title={holiday ? d : undefined}
            >
              <span style={{ ...styles.calMonthDateNum, color: dateColor }}>{dt.getDate()}</span>
              {items.length > 0 && <span style={styles.calMonthBadge}>{items.length}</span>}
              {owners.length > 0 && (
                <span style={styles.calMonthDots}>
                  {owners.map((o) => <span key={o} style={{ ...styles.calMonthDot, background: ownerColorOf(o) }} />)}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}

// 時間指定ありサブタスクの重なりを検出し、同時間帯のものは列分割して並列表示できるよう col/totalCols を付与する
function layoutTimedCalItems(items) {
  const sorted = [...items].sort((a, b) => a.startMin - b.startMin || a.endMin - b.endMin);
  const laidOut = [];
  let cluster = [];
  let clusterEnd = -Infinity;
  const flushCluster = () => {
    if (cluster.length === 0) return;
    const columnEnds = [];
    for (const it of cluster) {
      let colIndex = columnEnds.findIndex((end) => end <= it.startMin);
      if (colIndex === -1) {
        colIndex = columnEnds.length;
        columnEnds.push(it.endMin);
      } else {
        columnEnds[colIndex] = it.endMin;
      }
      it.col = colIndex;
    }
    const totalCols = columnEnds.length;
    for (const it of cluster) {
      it.totalCols = totalCols;
      laidOut.push(it);
    }
    cluster = [];
  };
  for (const it of sorted) {
    if (cluster.length === 0 || it.startMin < clusterEnd) {
      cluster.push(it);
      clusterEnd = Math.max(clusterEnd, it.endMin);
    } else {
      flushCluster();
      cluster.push(it);
      clusterEnd = it.endMin;
    }
  }
  flushCluster();
  return laidOut;
}

const CAL_UNTIMED_COLLAPSED_ROWS = 3;

function CalendarTimeGrid({ dates, tasksByDate, todayStr, ownerColorOf, onOpenSubtask, onSelectDay }) {
  const hours = Array.from({ length: CAL_HOUR_END - CAL_HOUR_START }, (_, i) => i + CAL_HOUR_START);
  const gridHeight = hours.length * CAL_HOUR_HEIGHT;
  const rangeStartMin = CAL_HOUR_START * 60;
  const timeBands = CAL_TIME_BANDS.map((b) => {
    const visStart = Math.max(b.start, CAL_HOUR_START);
    const visEnd = Math.min(b.end, CAL_HOUR_END);
    return { color: b.color, top: (visStart - CAL_HOUR_START) * CAL_HOUR_HEIGHT, height: (visEnd - visStart) * CAL_HOUR_HEIGHT };
  }).filter((b) => b.height > 0);
  const [expandedUntimed, setExpandedUntimed] = useState(() => new Set());
  const toggleUntimedExpanded = (d) => setExpandedUntimed((prev) => {
    const next = new Set(prev);
    next.has(d) ? next.delete(d) : next.add(d);
    return next;
  });
  return (
    <div style={styles.calGridWrap}>
      <div style={styles.calGridHeaderRow}>
        <span style={styles.calGridTimeColHeader} />
        {dates.map((d) => {
          const dt = new Date(d + "T00:00:00");
          const items = tasksByDate[d] || [];
          const untimed = items.filter((i) => !i.sub.startTime);
          const expanded = expandedUntimed.has(d);
          const visibleUntimed = expanded ? untimed : untimed.slice(0, CAL_UNTIMED_COLLAPSED_ROWS);
          const hiddenCount = untimed.length - visibleUntimed.length;
          return (
            <div key={d} style={styles.calGridDayHeaderCol}>
              <button type="button" onClick={() => onSelectDay(d)} style={{ ...styles.calGridDayHeaderBtn, color: d === todayStr ? "#F39800" : "#2C3645" }}>
                {formatDate(d)}({DAY_JP[dt.getDay()]})
              </button>
              {visibleUntimed.map(({ pjId, taskId, sub: s, owner }) => (
                <button
                  type="button"
                  key={s.id}
                  onClick={() => onOpenSubtask(pjId, taskId, s.id)}
                  style={{ ...styles.calGridUntimedChip, background: ownerColorOf(owner), textDecoration: s.done ? "line-through" : "none" }}
                  title={s.text}
                >
                  {s.text}
                </button>
              ))}
              {untimed.length > CAL_UNTIMED_COLLAPSED_ROWS && (
                <button type="button" onClick={() => toggleUntimedExpanded(d)} style={styles.calGridUntimedToggle}>
                  {expanded ? "▲閉じる" : `▼他${hiddenCount}件`}
                </button>
              )}
            </div>
          );
        })}
      </div>
      <div style={{ ...styles.calGridBody, height: gridHeight }}>
        <div style={styles.calGridTimeCol}>
          {hours.map((h) => <div key={h} style={{ ...styles.calGridTimeLabel, height: CAL_HOUR_HEIGHT, background: calBandColorForHour(h) }}>{h}:00</div>)}
        </div>
        {dates.map((d) => {
          const rawItems = (tasksByDate[d] || [])
            .filter((i) => i.sub.startTime)
            .map((i) => {
              const startMin = timeToMinutes(i.sub.startTime);
              const endMin = startMin + Math.max(i.sub.estimatedMinutes || 30, 15);
              return { ...i, startMin, endMin };
            });
          const items = layoutTimedCalItems(rawItems);
          return (
            <div key={d} style={{ ...styles.calGridDayCol, height: gridHeight }}>
              {timeBands.map((b, i) => <div key={i} style={{ position: "absolute", left: 0, right: 0, top: b.top, height: b.height, background: b.color }} />)}
              {hours.map((h) => <div key={h} style={{ ...styles.calGridHourLine, top: (h - CAL_HOUR_START) * CAL_HOUR_HEIGHT }} />)}
              {items.map(({ pjId, taskId, pjName, sub: s, owner, startMin, col, totalCols }) => {
                const top = Math.max(0, (startMin - rangeStartMin) / 60) * CAL_HOUR_HEIGHT;
                const height = Math.max(16, ((s.estimatedMinutes || 30) / 60) * CAL_HOUR_HEIGHT);
                const widthPct = 100 / totalCols;
                const leftPct = col * widthPct;
                return (
                  <button
                    type="button"
                    key={s.id}
                    onClick={() => onOpenSubtask(pjId, taskId, s.id)}
                    style={{
                      ...styles.calGridBlock,
                      top,
                      height,
                      left: `calc(${leftPct}% + 2px)`,
                      right: "auto",
                      width: `calc(${widthPct}% - 4px)`,
                      background: ownerColorOf(owner),
                      textDecoration: s.done ? "line-through" : "none",
                    }}
                    title={`${s.startTime} ${s.text}(${pjName})`}
                  >
                    {s.startTime} {s.text}
                  </button>
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
}

const DASHBOARD_CATEGORICAL_COLORS = ["#2a78d6", "#eb6834", "#1baf7a", "#eda100", "#e87ba4", "#008300", "#4a3aa7", "#e34948"];
const DASHBOARD_OTHER_COLOR = "#9B9B9B";

const DASHBOARD_RANGES = [
  { key: "lastWeek", label: "先週" },
  { key: "thisWeek", label: "今週" },
  { key: "nextWeek", label: "来週" },
  { key: "thisMonth", label: "今月" },
  { key: "lastMonth", label: "先月" },
  { key: "past3Months", label: "過去3ヶ月" },
];

function dashboardRangeDates(rangeKey) {
  const today = new Date();
  const monday = startOfWeek(today);
  if (rangeKey === "thisWeek") {
    const start = toDateStr(monday);
    return { start, end: addDaysStr(start, 6) };
  }
  if (rangeKey === "lastWeek") {
    const start = addDaysStr(toDateStr(monday), -7);
    return { start, end: addDaysStr(start, 6) };
  }
  if (rangeKey === "nextWeek") {
    const start = addDaysStr(toDateStr(monday), 7);
    return { start, end: addDaysStr(start, 6) };
  }
  if (rangeKey === "thisMonth") {
    const y = today.getFullYear(), m = today.getMonth();
    return { start: toDateStr(new Date(y, m, 1)), end: toDateStr(new Date(y, m + 1, 0)) };
  }
  if (rangeKey === "lastMonth") {
    const y = today.getFullYear(), m = today.getMonth();
    return { start: toDateStr(new Date(y, m - 1, 1)), end: toDateStr(new Date(y, m, 0)) };
  }
  // past3Months
  const start = new Date(today);
  start.setMonth(start.getMonth() - 3);
  return { start: toDateStr(start), end: toDateStr(today) };
}

// 積み上げ棒グラフのY軸目盛りを「きりのいい」分単位の間隔にする(15分/30分/1〜24時間刻み)。
// 目盛りが3〜5本になる最小の間隔を選ぶ
function niceMinuteStep(maxMinutes) {
  const steps = [15, 30, 60, 120, 180, 240, 360, 480, 600, 720, 900, 1080, 1260, 1440];
  for (const step of steps) {
    if (Math.ceil(maxMinutes / step) <= 5) return step;
  }
  return Math.ceil(maxMinutes / 5 / 1440) * 1440;
}

function PieChart({ title, data }) {
  const total = data.reduce((sum, d) => sum + d.minutes, 0);
  const size = 140, outerR = 60, innerR = 34, cx = size / 2, cy = size / 2;
  const gapDeg = data.length > 1 ? 1.5 : 0;

  let acc = 0;
  const wedges = data.map((d) => {
    const span = (d.minutes / total) * 360;
    const start = acc + gapDeg / 2;
    let end = acc + span - gapDeg / 2;
    if (end - start >= 360) end = start + 359.99; // 単一カテゴリ100%の場合、弧が退化しないようにする
    const wedge = { ...d, start, end };
    acc += span;
    return wedge;
  });

  function toXY(angle, radius) {
    const rad = (angle - 90) * Math.PI / 180;
    return [cx + radius * Math.cos(rad), cy + radius * Math.sin(rad)];
  }
  function arcPath(w) {
    const [x1, y1] = toXY(w.start, outerR);
    const [x2, y2] = toXY(w.end, outerR);
    const [x3, y3] = toXY(w.end, innerR);
    const [x4, y4] = toXY(w.start, innerR);
    const largeArc = w.end - w.start > 180 ? 1 : 0;
    return `M ${x1} ${y1} A ${outerR} ${outerR} 0 ${largeArc} 1 ${x2} ${y2} L ${x3} ${y3} A ${innerR} ${innerR} 0 ${largeArc} 0 ${x4} ${y4} Z`;
  }

  return (
    <div style={styles.dashboardChartCol}>
      <h4 style={styles.dashboardChartTitle}>{title}</h4>
      {total === 0 ? (
        <p style={styles.emptySmall}>データなし</p>
      ) : (
        <>
          <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
            {wedges.map((w, i) => w.end > w.start && (
              <path key={i} d={arcPath(w)} fill={w.color}>
                <title>{w.label} {formatDuration(w.minutes)}({Math.round((w.minutes / total) * 100)}%)</title>
              </path>
            ))}
            <text x={cx} y={cy} textAnchor="middle" dominantBaseline="middle" fontSize="11" fontWeight="700" fill="#2C3645">{formatDuration(total)}</text>
          </svg>
          <ul style={styles.dashboardLegend}>
            {wedges.map((w, i) => (
              <li key={i} style={styles.dashboardLegendItem}>
                <span style={{ ...styles.dashboardLegendSwatch, background: w.color }} />
                <span style={styles.dashboardLegendLabel}>{w.label}</span>
                <span style={styles.dashboardLegendValue}>{formatDuration(w.minutes)}({Math.round((w.minutes / total) * 100)}%)</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function StackedBarChart({ dates, series }) {
  const chartH = 160, barW = 22, gap = 10, axisW = 40;
  const plotW = dates.length * (barW + gap) + gap;
  const maxTotal = Math.max(1, ...dates.map((d) => series.reduce((sum, s) => sum + (s.valuesByDate.get(d) || 0), 0)));
  const step = niceMinuteStep(maxTotal);
  const tickMax = Math.ceil(maxTotal / step) * step;
  const ticks = [];
  for (let v = 0; v <= tickMax; v += step) ticks.push(v);
  const yFor = (mins) => chartH - (mins / tickMax) * (chartH - 8);

  return (
    <div style={styles.dashboardBarWrap}>
      <h4 style={styles.dashboardChartTitle}>日別 実績/想定時間(PJ別積み上げ)</h4>
      {series.length === 0 ? (
        <p style={styles.emptySmall}>データなし</p>
      ) : (
        <>
          <div style={{ display: "flex" }}>
            <svg width={axisW} height={chartH + 24} viewBox={`0 0 ${axisW} ${chartH + 24}`} style={{ flexShrink: 0 }}>
              {ticks.map((t) => (
                <text key={t} x={axisW - 6} y={yFor(t)} textAnchor="end" dominantBaseline="middle" fontSize="9" fill="#7A7A7A">
                  {t === 0 ? "0" : formatDuration(t)}
                </text>
              ))}
            </svg>
            <div style={{ overflowX: "auto", flex: 1 }}>
              <svg width={plotW} height={chartH + 24} viewBox={`0 0 ${plotW} ${chartH + 24}`}>
                {ticks.map((t) => (
                  <line key={t} x1={0} y1={yFor(t)} x2={plotW} y2={yFor(t)} stroke="#E0E0E0" strokeWidth={1} />
                ))}
                {dates.map((d, i) => {
                  const x = gap + i * (barW + gap);
                  let y = chartH;
                  return (
                    <g key={d}>
                      {series.map((s) => {
                        const mins = s.valuesByDate.get(d) || 0;
                        if (mins <= 0) return null;
                        const h = (mins / tickMax) * (chartH - 8);
                        const barY = y - h;
                        y = barY - 2;
                        return (
                          <rect key={s.pjId} x={x} y={barY} width={barW} height={h} fill={s.color}>
                            <title>{s.label} {formatDate(d)} {formatDuration(mins)}</title>
                          </rect>
                        );
                      })}
                      <text x={x + barW / 2} y={chartH + 14} textAnchor="middle" fontSize="9" fill="#7A7A7A">{formatDate(d)}</text>
                    </g>
                  );
                })}
              </svg>
            </div>
          </div>
          <ul style={styles.dashboardLegend}>
            {series.map((s) => (
              <li key={s.pjId} style={styles.dashboardLegendItem}>
                <span style={{ ...styles.dashboardLegendSwatch, background: s.color }} />
                <span style={styles.dashboardLegendLabel}>{s.label}</span>
                <span style={styles.dashboardLegendValue}>{formatDuration([...s.valuesByDate.values()].reduce((a, b) => a + b, 0))}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function DashboardModal({ projects, onClose, onToggleDone, onMoveDate, stamping, dayViewDate, renderSendButton, workAdj, onAddWorkAdj, onRemoveWorkAdj, onUpdateSchedule }) {
  const [range, setRange] = useState("thisWeek");
  const { start, end } = useMemo(() => dashboardRangeDates(range), [range]);
  const todayStr = toDateStr(new Date());

  const filteredSubs = useMemo(() => {
    const list = [];
    for (const p of projects) {
      for (const t of p.tasks) {
        for (const s of t.subtasks) {
          if (s.scheduledDate && s.scheduledDate >= start && s.scheduledDate <= end) list.push({ p, t, s });
        }
      }
    }
    return list;
  }, [projects, start, end]);

  // 選択中の期間内の実績/想定時間(過去は実績、未来は想定)が多い順にPJを並べ、上位のみ固有色を割り当てる。
  // (プロジェクト総数が多いと全PJ分の固有色は用意できないため、それ以外は「その他」にまとめる)
  const projectTotals = useMemo(() => {
    const totals = new Map();
    for (const { p, s } of filteredSubs) {
      const cur = totals.get(p.id) || { p, minutes: 0 };
      cur.minutes += subEffectiveMinutes(s, todayStr);
      totals.set(p.id, cur);
    }
    return [...totals.values()].filter((d) => d.minutes > 0).sort((a, b) => b.minutes - a.minutes);
  }, [filteredSubs, todayStr]);

  const topProjectIds = useMemo(
    () => new Set(projectTotals.slice(0, DASHBOARD_CATEGORICAL_COLORS.length).map((d) => d.p.id)),
    [projectTotals]
  );

  const pjColorMap = useMemo(() => {
    const map = new Map();
    projectTotals.forEach((d, i) => {
      map.set(d.p.id, i < DASHBOARD_CATEGORICAL_COLORS.length ? DASHBOARD_CATEGORICAL_COLORS[i] : DASHBOARD_OTHER_COLOR);
    });
    return map;
  }, [projectTotals]);

  const pjPieData = useMemo(() => {
    const top = projectTotals
      .filter((d) => topProjectIds.has(d.p.id))
      .map((d) => ({ label: pjLabel(d.p), minutes: d.minutes, color: pjColorMap.get(d.p.id) }));
    const otherMinutes = projectTotals
      .filter((d) => !topProjectIds.has(d.p.id))
      .reduce((sum, d) => sum + d.minutes, 0);
    if (otherMinutes > 0) top.push({ label: "その他", minutes: otherMinutes, color: DASHBOARD_OTHER_COLOR });
    return top;
  }, [projectTotals, topProjectIds, pjColorMap]);

  const priorityPieData = useMemo(() => {
    const totals = new Map();
    for (const { p, s } of filteredSubs) {
      const v = p.priority || 2;
      totals.set(v, (totals.get(v) || 0) + subEffectiveMinutes(s, todayStr));
    }
    return PJ_PRIORITIES.map((pri) => ({ label: pri.label, color: pri.color, minutes: totals.get(pri.v) || 0 })).filter((d) => d.minutes > 0);
  }, [filteredSubs, todayStr]);

  const barDates = useMemo(() => generateBuckets(start, end, "day"), [start, end]);

  const barSeries = useMemo(() => {
    const seriesMap = new Map();
    for (const { p, s } of filteredSubs) {
      const minutes = subEffectiveMinutes(s, todayStr);
      if (!minutes) continue;
      const isTop = topProjectIds.has(p.id);
      const key = isTop ? p.id : "__other__";
      let entry = seriesMap.get(key);
      if (!entry) {
        entry = { pjId: key, label: isTop ? pjLabel(p) : "その他", color: isTop ? pjColorMap.get(p.id) : DASHBOARD_OTHER_COLOR, valuesByDate: new Map() };
        seriesMap.set(key, entry);
      }
      entry.valuesByDate.set(s.scheduledDate, (entry.valuesByDate.get(s.scheduledDate) || 0) + minutes);
    }
    const ordered = projectTotals.filter((d) => topProjectIds.has(d.p.id) && seriesMap.has(d.p.id)).map((d) => seriesMap.get(d.p.id));
    const other = seriesMap.get("__other__");
    if (other) ordered.push(other);
    return ordered;
  }, [filteredSubs, projectTotals, topProjectIds, pjColorMap, todayStr]);

  const totalMin = pjPieData.reduce((sum, d) => sum + d.minutes, 0);

  const dashboardTasks = useMemo(() => {
    const tasks = filteredSubs.map(({ p, t, s }) => ({ pjId: p.id, pjName: pjLabel(p), taskId: t.id, taskName: t.name, sub: s }));
    tasks.sort((a, b) => {
      if (a.sub.scheduledDate !== b.sub.scheduledDate) return a.sub.scheduledDate.localeCompare(b.sub.scheduledDate);
      if (!a.sub.startTime && !b.sub.startTime) return 0;
      if (!a.sub.startTime) return 1; if (!b.sub.startTime) return -1;
      return a.sub.startTime.localeCompare(b.sub.startTime);
    });
    return tasks;
  }, [filteredSubs]);

  const [openDates, setOpenDates] = useState(() => new Set());
  function toggleDate(date) { setOpenDates((prev) => { const next = new Set(prev); next.has(date) ? next.delete(date) : next.add(date); return next; }); }

  // 稼働調整: 選択中の期間に含まれる未来の平日のみ対象にできる
  const futureWeekdaysInRange = useMemo(() => barDates.filter((d) => d >= todayStr && isWeekdayStr(d)), [barDates, todayStr]);
  const [adjDateVal, setAdjDateVal] = useState("");
  const [adjHoursVal, setAdjHoursVal] = useState(1);
  useEffect(() => {
    setAdjDateVal((prev) => (futureWeekdaysInRange.includes(prev) ? prev : (futureWeekdaysInRange[0] || "")));
  }, [futureWeekdaysInRange]);
  const rangeWorkAdj = useMemo(() => workAdj.filter((a) => barDates.includes(a.date)), [workAdj, barDates]);
  const addAdj = () => { if (adjDateVal && adjHoursVal) onAddWorkAdj(adjDateVal, Number(adjHoursVal)); };

  return (
    <div style={styles.modalOverlay} onClick={onClose}>
      <div style={styles.modalBoxDashboard} onClick={(e) => e.stopPropagation()}>
        <div style={styles.modalHeader}>
          <h3 style={styles.modalTitle}>ダッシュボード</h3>
          <button type="button" onClick={onClose} aria-label="閉じる" style={styles.modalCloseBtn}>×</button>
        </div>

        <div style={styles.dashboardFilterRow}>
          {DASHBOARD_RANGES.map((r) => (
            <button key={r.key} type="button" onClick={() => setRange(r.key)}
              style={{ ...styles.dashboardFilterBtn, background: range === r.key ? "#2C3645" : "transparent", color: range === r.key ? "#FFFFFF" : "#2C3645", borderColor: "#2C3645" }}>
              {r.label}
            </button>
          ))}
          <span style={styles.dashboardRangeLabel}>{formatDate(start)}〜{formatDate(end)}</span>
        </div>

        {totalMin === 0 ? (
          <p style={styles.emptySmall}>この期間の実績・想定時間の記録はない。</p>
        ) : (
          <>
            <div style={styles.dashboardPieRow}>
              <PieChart title="PJ単位" data={pjPieData} />
              <PieChart title="重要度別" data={priorityPieData} />
            </div>
            <StackedBarChart dates={barDates} series={barSeries} />
          </>
        )}

        <div style={styles.sectionTitleRow}>
          <h3 style={{ ...styles.sectionTitleFlush, fontWeight: 900 }}>稼働調整</h3>
        </div>
        {futureWeekdaysInRange.length > 0 && (
          <div style={styles.scheduleEditRow}>
            <label style={styles.scheduleEditField}>
              <span style={styles.scheduleEditLabel}>稼働調整日</span>
              <select value={adjDateVal} onChange={(e) => setAdjDateVal(e.target.value)} style={styles.scheduleEditInput}>
                {futureWeekdaysInRange.map((d) => {
                  const dt = new Date(d + "T00:00:00");
                  return <option key={d} value={d}>{formatDate(d)}({DAY_JP[dt.getDay()]})</option>;
                })}
              </select>
            </label>
            <label style={styles.scheduleEditField}>
              <span style={styles.scheduleEditLabel}>減らす時間</span>
              <select value={adjHoursVal} onChange={(e) => setAdjHoursVal(Number(e.target.value))} style={{ ...styles.scheduleEditInput, width: 64 }}>
                {[1, 2, 3, 4, 5, 6, 7, 8].map((h) => <option key={h} value={h}>{h}時間</option>)}
              </select>
            </label>
            <button type="button" onClick={addAdj} style={styles.addBtn}>調整を追加</button>
          </div>
        )}
        {rangeWorkAdj.length > 0 && (
          <ul style={styles.todayList}>
            {rangeWorkAdj.map((a) => {
              const dt = new Date(a.date + "T00:00:00");
              return (
                <li key={a.date} style={{ ...styles.calendarLine1, justifyContent: "space-between" }}>
                  <span style={styles.calSubCol}>{formatDate(a.date)}({DAY_JP[dt.getDay()]}) 稼働 -{a.hours}時間</span>
                  <button type="button" onClick={() => onRemoveWorkAdj(a.date)} style={styles.deleteBtn} aria-label="調整を削除">×</button>
                </li>
              );
            })}
          </ul>
        )}

        <div style={styles.sectionTitleRow}>
          <h3 style={{ ...styles.sectionTitleFlush, fontWeight: 900 }}>タスク一覧</h3>
          <button type="button" onClick={() => exportWeekTasksExcel(DASHBOARD_RANGES.find((r) => r.key === range)?.label || "タスク一覧", dashboardTasks)} style={styles.inlineAddBtn}>Excelで出力</button>
        </div>
        <DateGroupedTaskList
          dates={barDates}
          tasks={dashboardTasks}
          openDates={openDates}
          onToggleDate={toggleDate}
          onToggleDone={onToggleDone}
          onMoveDate={onMoveDate}
          stamping={stamping}
          dayViewDate={dayViewDate}
          emptyMessage="この期間の予定日が入ってるサブタスクはない。"
          renderSendButton={renderSendButton}
          onUpdateSchedule={onUpdateSchedule}
          showActual
        />
      </div>
    </div>
  );
}

const BRAIN_LEVEL_COLORS = { blue: "#2E86DE", orange: "#F39800", red: "#D64550" };

function brainLevelFor(ratio) {
  if (ratio >= 1.2) return "red-steam";
  if (ratio >= 1) return "red";
  if (ratio >= 0.8) return "orange";
  return "blue";
}

function BrainIcon({ color, size = 30 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" fill="none" xmlns="http://www.w3.org/2000/svg">
      <path
        fill={color}
        d="M17 6c-3.5 0-6.3 2.3-6.9 5.4C7.4 12.4 5.6 14.8 5.6 17.6c0 2 .9 3.8 2.3 5-.8 1.1-1.3 2.5-1.3 4 0 3.6 2.9 6.5 6.4 6.7.6 3 3.2 5.3 6.4 5.3 1.7 0 3.2-.6 4.4-1.7 1.2 1.1 2.7 1.7 4.4 1.7 3.2 0 5.9-2.3 6.4-5.3 3.5-.2 6.4-3.1 6.4-6.7 0-1.5-.5-2.9-1.3-4 1.4-1.2 2.3-3 2.3-5 0-2.8-1.8-5.2-4.5-6.2C36.4 8.4 33.9 6 30.4 6c-1.6 0-3 .5-4.2 1.4C25 6.5 23.6 6 22.2 6H17z"
      />
      <path
        stroke="rgba(0,0,0,0.28)" strokeWidth="1.3" strokeLinecap="round" fill="none"
        d="M24 8v31M15 13c2 1.2 3.2 3.2 3.2 5.5M33 13c-2 1.2-3.2 3.2-3.2 5.5M11.5 23c2.2 0 4.3 1.1 5.3 3.2M36.5 23c-2.2 0-4.3 1.1-5.3 3.2M16 31.5c1.9 0 3.2-1.1 4-3M32 31.5c-1.9 0-3.2-1.1-4-3"
      />
    </svg>
  );
}

function SteamIcon() {
  return (
    <svg width="20" height="15" viewBox="0 0 24 18" style={styles.brainSteamIcon} fill="none" xmlns="http://www.w3.org/2000/svg">
      <path d="M6 17c2.2-3.2-2-5.2 0-8.4M12 17c2.2-3.2-2-5.2 0-8.4M18 17c2.2-3.2-2-5.2 0-8.4" stroke="#9B9B9B" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

function BrainBadge({ label, ratio, moyaCount }) {
  const level = brainLevelFor(ratio);
  const color = BRAIN_LEVEL_COLORS[level === "red-steam" ? "red" : level];
  return (
    <div style={styles.brainBadgeWrap}>
      <div style={styles.brainIconBox}>
        {level === "red-steam" && <SteamIcon />}
        <BrainIcon color={color} />
        {typeof moyaCount === "number" && moyaCount > 0 && (
          <span style={styles.brainMoyaBadge}>{moyaCount}</span>
        )}
      </div>
      <span style={{ ...styles.brainBadgeLabel, color }}>{label}</span>
    </div>
  );
}

export default function App() {
  const [projects, setProjects] = useState(null);
  const [topTab, setTopTab] = useState("kkr");
  const [subTab, setSubTab] = useState("仕事");
  const [menuOpen, setMenuOpen] = useState(false);
  // パスワード解除状態はアプリ(タブ)を閉じるまで保持
  const [unlocked, setUnlocked] = useState(() => {
    try { return sessionStorage.getItem(UNLOCK_KEY) === "1"; } catch { return false; }
  });
  const [lockInput, setLockInput] = useState("");
  const [lockError, setLockError] = useState(false);
  const isLocked = !unlocked && !(topTab === "kkr" && subTab === "仕事");
  const submitUnlock = (e) => {
    e.preventDefault();
    if (lockInput === LOCK_PASSWORD) {
      setUnlocked(true);
      setLockInput("");
      setLockError(false);
      try { sessionStorage.setItem(UNLOCK_KEY, "1"); } catch { /* ignore */ }
    } else {
      setLockError(true);
    }
  };
  const relock = () => {
    setUnlocked(false);
    try { sessionStorage.removeItem(UNLOCK_KEY); } catch { /* ignore */ }
  };
  const [openPJ, setOpenPJ] = useState(() => new Set());
  const [openTask, setOpenTask] = useState(() => new Set());
  const [showDoneSubtasks, setShowDoneSubtasks] = useState(() => new Set());
  const [hiddenCompletedTasks, setHiddenCompletedTasks] = useState(() => new Set());
  const [hiddenCompletedPJSections, setHiddenCompletedPJSections] = useState(() => new Set());
  const [pjDetailModal, setPjDetailModal] = useState(null);
  // ---- 自由マップ(FreeMapView)。PJの全件保存とは別に、1枚ずつ1.5秒遅らせてまとめて保存する ----
  const [freeMaps, setFreeMaps] = useState([]);
  const [freeMapSave, setFreeMapSave] = useState("idle"); // idle | saving | saved | error
  const freeMapsRef = useRef([]);
  freeMapsRef.current = freeMaps;
  const freeMapTimers = useRef({}); // id → 保存待ちのタイマー
  const freeMapPending = useRef(new Set()); // まだ保存できていない id(読み込み直しで上書きしない)
  const flushFreeMap = useCallback(async (id) => {
    clearTimeout(freeMapTimers.current[id]);
    delete freeMapTimers.current[id];
    const m = freeMapsRef.current.find((x) => x.id === id);
    if (!m) return;
    setFreeMapSave("saving");
    try {
      const res = await saveFreeMap(m);
      // 古いGAS(自由マップ未対応)は何もせず ok だけ返すので、updatedAt が無ければ失敗扱い
      if (res?.updatedAt == null) throw new Error("サーバーが自由マップの保存に対応していません(GAS未反映)");
      if (freeMapsRef.current.find((x) => x.id === id)?.updatedAt === m.updatedAt) freeMapPending.current.delete(id);
      setFreeMapSave(Object.keys(freeMapTimers.current).length ? "saving" : "saved");
    } catch (err) {
      console.warn("[freemap] save failed", err);
      setFreeMapSave("error");
    }
  }, []);
  const upsertFreeMap = useCallback((map) => {
    const m = { ...map, updatedAt: Date.now() };
    freeMapPending.current.add(m.id);
    setFreeMaps((prev) => (prev.some((x) => x.id === m.id) ? prev.map((x) => (x.id === m.id ? m : x)) : [...prev, m]));
    freeMapsRef.current = freeMapsRef.current.some((x) => x.id === m.id) ? freeMapsRef.current.map((x) => (x.id === m.id ? m : x)) : [...freeMapsRef.current, m];
    clearTimeout(freeMapTimers.current[m.id]);
    freeMapTimers.current[m.id] = setTimeout(() => flushFreeMap(m.id), 1500);
    setFreeMapSave("saving");
  }, [flushFreeMap]);
  const removeFreeMap = useCallback(async (id) => {
    clearTimeout(freeMapTimers.current[id]);
    delete freeMapTimers.current[id];
    freeMapPending.current.delete(id);
    setFreeMaps((prev) => prev.filter((x) => x.id !== id));
    setFreeMapSave("saving");
    try {
      const res = await deleteFreeMap(id);
      if (res?.deleted == null) throw new Error("サーバーが自由マップの削除に対応していません(GAS未反映)");
      setFreeMapSave("saved");
    } catch (err) {
      console.warn("[freemap] delete failed", err);
      setFreeMapSave("error");
    }
  }, []);
  const retryFreeMaps = useCallback(() => { [...freeMapPending.current].forEach((id) => flushFreeMap(id)); }, [flushFreeMap]);

  // 入口の4ビュー切替(マップ/ロードマップ/今日/PJ)。デフォルトは「今日」。端末ローカルに保持
  const [mainView, setMainView] = useState(() => {
    try { return localStorage.getItem("tm_main_view") || "today"; } catch { return "today"; }
  });
  useEffect(() => { try { localStorage.setItem("tm_main_view", mainView); } catch { /* ignore */ } }, [mainView]);

  // インボックス(クイックキャプチャ)。試作中は端末ローカルのみ(GAS同期は後日)
  // 保存先は auth/deviceStore.js（指紋・顔認証の金庫が使えれば暗号化して保存）
  const [inbox, setInbox] = useState(() => {
    const v = deviceGet("tm_inbox", []);
    return Array.isArray(v) ? v : [];
  });
  const [inboxText, setInboxText] = useState("");
  useEffect(() => { deviceSet("tm_inbox", inbox); }, [inbox]);
  function addInboxItem(e) {
    if (e && e.preventDefault) e.preventDefault();
    const t = inboxText.trim();
    if (!t) return;
    setInbox((prev) => [...prev, { id: uid(), text: t }]);
    setInboxText("");
  }
  function updateInboxItem(id, text) { setInbox((prev) => prev.map((n) => (n.id === id ? { ...n, text } : n))); }
  function removeInboxItem(id) { setInbox((prev) => prev.filter((n) => n.id !== id)); }

  const [runningTarget, setRunningTarget] = useState(() => deviceGet("tm_running_target", null));
  const [, setTick] = useState(0);

  useEffect(() => { deviceSet("tm_running_target", runningTarget || null); }, [runningTarget]);

  useEffect(() => {
    if (!runningTarget || runningTarget.paused) return;
    const iv = setInterval(() => setTick((t) => t + 1), 1000);
    return () => clearInterval(iv);
  }, [runningTarget]);

  const [stamping, setStamping] = useState(null);
  const [saveState, setSaveState] = useState("idle"); // idle | loading | saving | saved | error

  const [addLevel, setAddLevel] = useState("subtask");
  const [addOwner, setAddOwner] = useState("家族");
  const [addSub, setAddSub] = useState(REAL_SUBS[0].key);
  const [addPJId, setAddPJId] = useState("");
  const [addTaskId, setAddTaskId] = useState("");
  const [addText, setAddText] = useState("");
  const [addPriority, setAddPriority] = useState(2);
  const [addPJPriority, setAddPJPriority] = useState(2);
  const [collapsedPrioritySection, setCollapsedPrioritySection] = useState(() => new Set([...PJ_PRIORITIES.map((p) => p.v), ...PJ_STATUSES.map((s) => s.v)]));
  const [addTaskStartDate, setAddTaskStartDate] = useState("");
  const [addTaskEndDate, setAddTaskEndDate] = useState("");
  const [addDate, setAddDate] = useState("");
  const [addStartTime, setAddStartTime] = useState("");
  const [addEstMinutes, setAddEstMinutes] = useState("");
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [modalPJName, setModalPJName] = useState("");
  const [modalTaskName, setModalTaskName] = useState("");
  const [stepsModalTarget, setStepsModalTarget] = useState(null);
  const [newStepText, setNewStepText] = useState("");
  const [dayViewDate, setDayViewDate] = useState(() => toDateStr(new Date()));
  const [copyDateModal, setCopyDateModal] = useState(null);
  const [dashboardOpen, setDashboardOpen] = useState(false);
  const [moveDateModal, setMoveDateModal] = useState(null);
  const [calSubtaskModal, setCalSubtaskModal] = useState(null);
  // Outlookの予定をPJ・タスクに紐づける(サブタスクとして取り込む)画面。{ ev, pjId, taskId }
  const [olLinkModal, setOlLinkModal] = useState(null);
  const lastOlLinkRef = useRef({ pjId: "", taskId: "" });
  // カレンダーの空き枠から作るサブタスクの画面。{ date, start, dur, title, pjId, taskId, assignees }
  const [calNewModal, setCalNewModal] = useState(null);
  // ログインしている人の担当者名(GASの ASSIGNEE_EMAILS で対応づけ)。新しく作るものの担当の初期値
  const [viewerName, setViewerName] = useState("");
  // 俯瞰ガントからタスクを押したときの編集モーダル({ pjId, taskId })
  const [taskEditModal, setTaskEditModal] = useState(null);
  // タスク編集で完了済みサブタスクを出すか(端末ごとに覚える)
  const [showDoneSubs, setShowDoneSubs] = useState(() => { try { return localStorage.getItem("tm_taskedit_showdone") !== "0"; } catch { return true; } });
  const toggleShowDoneSubs = () => setShowDoneSubs((v) => { try { localStorage.setItem("tm_taskedit_showdone", v ? "0" : "1"); } catch { /* 保存できなくても切替だけはする */ } return !v; });
  const [calGranularity, setCalGranularity] = useState("week");
  const [calDate, setCalDate] = useState(() => toDateStr(new Date()));
  const [calCollapsed, setCalCollapsed] = useState(false);
  const [calHiddenOwners, setCalHiddenOwners] = useState(() => new Set());
  const toggleCalOwner = (owner) => setCalHiddenOwners((prev) => {
    const next = new Set(prev);
    next.has(owner) ? next.delete(owner) : next.add(owner);
    return next;
  });

  const inputRef = useRef(null);
  const saveTimer = useRef(null);
  // サーバーからの読み込みに一度でも成功するまでは自動保存を止める安全弁。
  // これがないと、読み込み失敗時にサンプルデータへフォールバックした直後の
  // 自動保存でスプレッドシートの実データを上書き消去してしまう。
  const hasLoadedRef = useRef(false);
  // setProjectsは「サーバーからの読み込み」と「ユーザーの編集」を区別できないため、
  // 読み込み直後のsetProjectsで自動保存が誤発火しないようにするガード。
  // これがないと、読み込み結果がたまたま不完全だった場合にその内容がそのまま
  // 自動保存され、スプレッドシートの全件洗い替えで実データを消してしまう。
  const skipNextSaveRef = useRef(false);
  // 保存リクエストが多重に飛ぶと(GAS側はスプレッドシートのロックで直列化するため)
  // かえって待ち時間が伸びたりエラーになったりするので、実行中は次を「保留」にして
  // 完了後にまとめて最新状態を1回だけ送るようにするためのガード。
  const savingProjectsRef = useRef(false);
  const pendingProjectsSaveRef = useRef(false);
  const projectsRef = useRef(projects);
  useEffect(() => { projectsRef.current = projects; }, [projects]);
  // 読み込んだ時のサーバー側の版。保存のたびに添えて送り、他の端末やCLIが先に書いていたら
  // 保存を断ってもらう(開きっぱなしの古い画面が、相手の分を全件洗い替えで消さないため)
  const projectsRevRef = useRef(null);
  // 断られたら自動保存を止めて、どうするかを選んでもらう
  const [saveConflict, setSaveConflict] = useState(false);
  const saveConflictRef = useRef(false);
  // 画面で変えたがまだ保存し終わっていない変更があるか(この間は最新の自動読み込みをしない)
  const projectsDirtyRef = useRef(false);
  const moyamoyaSaveTimer = useRef(null);
  const skipNextMoyamoyaSaveRef = useRef(false);
  const workAdjSaveTimer = useRef(null);
  const skipNextWorkAdjSaveRef = useRef(false);
  const themesSaveTimer = useRef(null);
  const skipNextThemesSaveRef = useRef(false);
  const assigneesSaveTimer = useRef(null);
  const skipNextAssigneesSaveRef = useRef(false);

  // Outlook の予定(kkr>work のカレンダーに読み取り専用で出す)。今日の5週間前〜4ヶ月後を読む
  const [outlook, setOutlook] = useState({ events: [], status: "" });
  const loadOutlook = async () => {
    try {
      const now = new Date();
      const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      const from = new Date(now); from.setDate(from.getDate() - 35);
      const to = new Date(now); to.setDate(to.getDate() + 120);
      setOutlook(await loadOutlookEvents(ymd(from), ymd(to)));
    } catch {
      setOutlook((prev) => ({ ...prev, status: "fetch_failed" }));
    }
  };

  // 初回ロード
  // quiet: 開き直した時の自動読み込み。全画面の読み込み表示を出さず、失敗しても今の表示のまま
  const handleLoad = async ({ quiet = false } = {}) => {
    if (!quiet) setSaveState("loading");
    try {
      const data = await loadAppData();
      projectsRevRef.current = data.rev;
      projectsDirtyRef.current = false;
      saveConflictRef.current = false;
      setSaveConflict(false);
      if (data.projects.length > 0 || !hasLoadedRef.current) {
        skipNextSaveRef.current = true;
        setProjects(data.projects.length > 0 ? data.projects : seedProjects());
      }
      skipNextMoyamoyaSaveRef.current = true;
      setMoyamoyaNotes(data.moyamoyaNotes);
      skipNextWorkAdjSaveRef.current = true;
      setWorkAdj(data.workAdj);
      skipNextThemesSaveRef.current = true;
      setThemes(data.themes);
      // 担当者リストが未登録(初回)なら初期値を入れてそのまま保存させる
      if (data.assignees.length > 0) {
        skipNextAssigneesSaveRef.current = true;
        setAssignees(data.assignees);
      } else {
        setAssignees((prev) => (prev === DEFAULT_ASSIGNEES ? [...DEFAULT_ASSIGNEES] : prev));
      }
      hasLoadedRef.current = true;
      setSaveState("idle");
      setViewerName(data.viewerName || "");
      // 自由マップ: まだ保存できていない手元の変更は残し、それ以外はサーバーの内容にそろえる
      setFreeMaps((prev) => {
        const pending = prev.filter((m) => freeMapPending.current.has(m.id));
        return [...data.freeMaps.filter((m) => !freeMapPending.current.has(m.id)), ...pending];
      });
      if (data.viewerScope !== "work") loadOutlook();
      try {
        const kamo = await loadKamoTodos();
        setProjects((prev) => mergeKamoSync(prev, kamo.todos, kamo.subtasks));
      } catch {
        // カモの小屋側が読み込めなくても、タスクマニア自体の読み込みは成功扱いのまま続行する
      }
    } catch {
      if (quiet) return;
      // 既に一度でも読み込みに成功していれば、今持っているデータを保持したまま
      // エラー表示のみ行う(サンプルデータで上書きして自動保存させない)。
      if (!hasLoadedRef.current) {
        skipNextSaveRef.current = true;
        setProjects(seedProjects());
      }
      setSaveState("error");
    }
  };

  useEffect(() => { handleLoad(); }, []);

  // スマホのホーム画面アプリなどを開き直した時、他の端末やCLIで更新されていたら最新を読み込み直す。
  // まだ保存していない変更があるときは読み込まない(その変更は保存時に版の食い違いとして知らせる)
  const handleLoadRef = useRef(handleLoad);
  handleLoadRef.current = handleLoad;
  useEffect(() => {
    let checking = false;
    const check = async () => {
      if (document.visibilityState !== "visible" || checking) return;
      if (!hasLoadedRef.current || projectsRevRef.current == null) return;
      if (projectsDirtyRef.current || savingProjectsRef.current || saveConflictRef.current) return;
      checking = true;
      try {
        const rev = await loadRev();
        if (rev != null && rev !== projectsRevRef.current && !projectsDirtyRef.current && !savingProjectsRef.current) {
          await handleLoadRef.current({ quiet: true });
        }
      } catch {
        // 確かめられなくても、保存時の版チェックで上書きは防げるのでそのままにする
      } finally {
        checking = false;
      }
    };
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    return () => {
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("focus", check);
    };
  }, []);

  // 変更時に自動保存(初回読み込みが成功するまでは保存しない)
  function runProjectsSave(force = false) {
    if (saveConflictRef.current && !force) return;
    if (savingProjectsRef.current) { pendingProjectsSaveRef.current = true; return; }
    savingProjectsRef.current = true;
    gasSave(projectsRef.current, { baseRev: projectsRevRef.current, force })
      .then((res) => {
        if (res && res.rev != null) projectsRevRef.current = res.rev;
        if (force) { saveConflictRef.current = false; setSaveConflict(false); }
        if (!pendingProjectsSaveRef.current) projectsDirtyRef.current = false;
        setSaveState("saved");
        setTimeout(() => setSaveState("idle"), 2000);
      })
      .catch((err) => {
        if (err && err.conflict) {
          saveConflictRef.current = true;
          setSaveConflict(true);
          setSaveState("idle");
        } else {
          setSaveState("error");
        }
      })
      .finally(() => {
        savingProjectsRef.current = false;
        if (pendingProjectsSaveRef.current && !saveConflictRef.current) {
          pendingProjectsSaveRef.current = false;
          runProjectsSave();
        }
      });
  }
  useEffect(() => {
    if (projects === null || !hasLoadedRef.current) return;
    if (skipNextSaveRef.current) { skipNextSaveRef.current = false; return; }
    projectsDirtyRef.current = true;
    if (saveConflictRef.current) return;
    setSaveState("saving");
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(runProjectsSave, 800);
    return () => clearTimeout(saveTimer.current);
  }, [projects]);

  const isFirstTabEffect = useRef(true);
  useEffect(() => {
    if (isFirstTabEffect.current) { isFirstTabEffect.current = false; if (topTab !== "総合") setAddOwner(topTab); return; }
    setSubTab("総合");
    if (topTab !== "総合") setAddOwner(topTab);
  }, [topTab]);

  const effectiveOwner = topTab === "総合" ? addOwner : topTab;
  const ownerHasSub = PERSON_KEYS.includes(effectiveOwner);
  const showTaskSections = true;

  useEffect(() => {
    if (!ownerHasSub) return;
    if (topTab === effectiveOwner && subTab !== "総合") setAddSub(subTab);
    else setAddSub((prev) => (REAL_SUBS.some((s) => s.key === prev) ? prev : REAL_SUBS[0].key));
  }, [effectiveOwner, subTab, topTab, ownerHasSub]);

  // 自由マップ: 開いているタブのものだけ(総合タブでは全部)。PJの絞り込みと同じ考え方
  const visibleFreeMaps = useMemo(() => {
    if (topTab === "総合") return freeMaps;
    if (topTab === "家族") return freeMaps.filter((m) => m.owner === "家族");
    let list = freeMaps.filter((m) => m.owner === topTab);
    if (subTab !== "総合") list = list.filter((m) => m.subcategory === subTab);
    return list;
  }, [freeMaps, topTab, subTab]);

  const visibleProjects = useMemo(() => {
    if (!projects) return [];
    if (topTab === "総合") return projects;
    if (topTab === "家族") return projects.filter((p) => p.owner === "家族");
    let list = projects.filter((p) => p.owner === topTab);
    if (subTab !== "総合") list = list.filter((p) => p.subcategory === subTab);
    return list;
  }, [projects, topTab, subTab]);

  const todayStr = toDateStr(new Date());
  const dayTasks = [];
  if (showTaskSections) {
    for (const p of visibleProjects) {
      for (const t of p.tasks) {
        for (const s of t.subtasks) {
          if (s.scheduledDate === dayViewDate) dayTasks.push({ pjId: p.id, pjName: pjLabel(p), taskId: t.id, taskName: t.name, sub: s });
        }
      }
    }
    dayTasks.sort((a, b) => {
      if (!a.sub.startTime && !b.sub.startTime) return 0;
      if (!a.sub.startTime) return 1;
      if (!b.sub.startTime) return -1;
      return a.sub.startTime.localeCompare(b.sub.startTime);
    });
  }

  const visibleDayTasks = dayTasks.filter((t) => !t.sub.done);

  // 残タスク: 表示中の日付(dayViewDate)より前が予定日で、まだ完了していないサブタスク
  const [overdueCollapsed, setOverdueCollapsed] = useState(true);
  const [overdueOpenDates, setOverdueOpenDates] = useState(() => new Set());
  function toggleOverdueDate(date) { setOverdueOpenDates((prev) => { const next = new Set(prev); next.has(date) ? next.delete(date) : next.add(date); return next; }); }

  const overdueTasks = [];
  if (showTaskSections) {
    for (const p of visibleProjects) {
      for (const t of p.tasks) {
        for (const s of t.subtasks) {
          if (s.scheduledDate && s.scheduledDate < dayViewDate && !s.done) overdueTasks.push({ pjId: p.id, pjName: pjLabel(p), taskId: t.id, taskName: t.name, sub: s });
        }
      }
    }
    overdueTasks.sort((a, b) => {
      if (a.sub.scheduledDate !== b.sub.scheduledDate) return a.sub.scheduledDate.localeCompare(b.sub.scheduledDate);
      if (!a.sub.startTime && !b.sub.startTime) return 0;
      if (!a.sub.startTime) return 1;
      if (!b.sub.startTime) return -1;
      return a.sub.startTime.localeCompare(b.sub.startTime);
    });
  }
  const overdueDates = [...new Set(overdueTasks.map((t) => t.sub.scheduledDate))].sort();

  // 日次未設定タスク一覧: 予定日が設定されておらず、まだ完了していないサブタスク
  const [unscheduledCollapsed, setUnscheduledCollapsed] = useState(true);
  const unscheduledTasks = [];
  if (showTaskSections) {
    for (const p of visibleProjects) {
      for (const t of p.tasks) {
        for (const s of t.subtasks) {
          if (!s.scheduledDate && !s.done) unscheduledTasks.push({ pjId: p.id, pjName: pjLabel(p), taskId: t.id, taskName: t.name, sub: s });
        }
      }
    }
    unscheduledTasks.sort((a, b) => a.pjName.localeCompare(b.pjName) || a.taskName.localeCompare(b.taskName));
  }

  // カレンダー(月/週/日)用: 予定日が入っている全サブタスクを日付ごとにグルーピング
  const calendarTasksByDate = useMemo(() => {
    const map = {};
    if (!showTaskSections) return map;
    for (const p of visibleProjects) {
      for (const t of p.tasks) {
        for (const s of t.subtasks) {
          if (!s.scheduledDate) continue;
          (map[s.scheduledDate] ||= []).push({ pjId: p.id, pjName: pjLabel(p), taskId: t.id, taskName: t.name, owner: p.owner, sub: s });
        }
      }
    }
    for (const d of Object.keys(map)) {
      map[d].sort((a, b) => {
        if (!a.sub.startTime && !b.sub.startTime) return 0;
        if (!a.sub.startTime) return 1;
        if (!b.sub.startTime) return -1;
        return a.sub.startTime.localeCompare(b.sub.startTime);
      });
    }
    return map;
  }, [visibleProjects, showTaskSections]);

  const calVisibleTasksByDate = useMemo(() => {
    if (calHiddenOwners.size === 0) return calendarTasksByDate;
    const map = {};
    for (const d of Object.keys(calendarTasksByDate)) {
      const items = calendarTasksByDate[d].filter((i) => !calHiddenOwners.has(i.owner));
      if (items.length > 0) map[d] = items;
    }
    return map;
  }, [calendarTasksByDate, calHiddenOwners]);

  function calShift(delta) {
    if (calGranularity === "month") setCalDate((d) => addMonthsStr(d, delta));
    else if (calGranularity === "week" || calGranularity === "weekday" || calGranularity === "weekend") setCalDate((d) => addDaysStr(d, delta * 7));
    else setCalDate((d) => addDaysStr(d, delta));
  }
  function calGoToday() {
    setCalDate(toDateStr(new Date()));
  }
  function calSelectDay(d) {
    setCalDate(d);
    setCalGranularity("day");
  }
  const calWeekDates = useMemo(() => {
    const monday = startOfWeek(new Date(calDate + "T00:00:00"));
    return Array.from({ length: 7 }, (_, i) => addDaysStr(toDateStr(monday), i));
  }, [calDate]);
  const calWeekdayDates = calWeekDates.slice(0, 5);
  const calWeekendDates = calWeekDates.slice(5, 7);
  const calLabel = calGranularity === "month"
    ? `${calDate.slice(0, 4)}年${Number(calDate.slice(5, 7))}月`
    : calGranularity === "week"
      ? `${formatDate(calWeekDates[0])} 〜 ${formatDate(calWeekDates[6])}`
      : calGranularity === "weekday"
        ? `${formatDate(calWeekdayDates[0])} 〜 ${formatDate(calWeekdayDates[4])}`
        : calGranularity === "weekend"
          ? `${formatDate(calWeekendDates[0])} 〜 ${formatDate(calWeekendDates[1])}`
          : `${formatDate(calDate)}(${DAY_JP[new Date(calDate + "T00:00:00").getDay()]})`;

  const showWorkSummary = topTab === "kkr" && subTab === "仕事";
  const totalEstMin = dayTasks.reduce((sum, t) => sum + (t.sub.estimatedMinutes || 0), 0);
  const totalActualMin = dayTasks.reduce((sum, t) => sum + (t.sub.actualMinutes || 0), 0);
  const estRatio = totalEstMin / WORK_MINUTES;
  const estWarnLevel = estRatio >= 0.8 ? "red" : estRatio >= 0.6 ? "amber" : null;
  // 脳バッジ用: 未来(表示中の日付が今日以降)は想定時間、過去は実績時間で集計する
  const dayBrainRatio = (dayViewDate >= todayStr ? totalEstMin : totalActualMin) / WORK_MINUTES;

  // マップ画面のテーマ(PJの上の見出し。PJ側のthemeIdで所属を持つ)。スプレッドシート経由で端末間同期
  const [themes, setThemes] = useState([]);
  useEffect(() => {
    if (!hasLoadedRef.current) return;
    if (skipNextThemesSaveRef.current) { skipNextThemesSaveRef.current = false; return; }
    clearTimeout(themesSaveTimer.current);
    themesSaveTimer.current = setTimeout(() => {
      gasSaveThemes(themes).catch(() => setSaveState("error"));
    }, 800);
    return () => clearTimeout(themesSaveTimer.current);
  }, [themes]);
  // kkr>workの担当者リスト。スプレッドシート経由で端末間同期
  const [assignees, setAssignees] = useState(DEFAULT_ASSIGNEES);
  const [assigneeListOpen, setAssigneeListOpen] = useState(false);
  useEffect(() => {
    if (!hasLoadedRef.current) return;
    if (skipNextAssigneesSaveRef.current) { skipNextAssigneesSaveRef.current = false; return; }
    clearTimeout(assigneesSaveTimer.current);
    assigneesSaveTimer.current = setTimeout(() => {
      gasSaveAssignees(assignees).catch(() => setSaveState("error"));
    }, 800);
    return () => clearTimeout(assigneesSaveTimer.current);
  }, [assignees]);
  function saveAssigneeList(names, renames) {
    setAssignees(names);
    if (Object.keys(renames).length > 0) {
      const rn = (o) => (o.assignees && o.assignees.some((n) => renames[n]) ? { ...o, assignees: o.assignees.map((n) => renames[n] || n) } : o);
      setProjects((prev) => prev.map((p) => rn({ ...p, tasks: p.tasks.map((t) => rn({ ...t, subtasks: t.subtasks.map(rn) })) })));
    }
    setAssigneeListOpen(false);
  }
  const editAssignees = () => setAssigneeListOpen(true);

  const viewGroups = useMemo(() => (
    PERSON_KEYS.includes(topTab) && subTab === "総合"
      ? REAL_SUBS.map((s) => ({ key: s.key, label: s.label, color: s.color, owner: topTab, subcategory: s.key }))
      : null
  ), [topTab, subTab]);
  const visibleThemes = useMemo(() => {
    if (topTab === "総合") return themes;
    if (topTab === "家族") return themes.filter((t) => t.owner === "家族");
    return themes.filter((t) => t.owner === topTab && (subTab === "総合" || t.subcategory === subTab));
  }, [themes, topTab, subTab]);

  // もやもや(フリーテキストのメモ。スプレッドシート経由で端末間同期)
  const [moyamoyaNotes, setMoyamoyaNotes] = useState([]);
  const [moyamoyaNewText, setMoyamoyaNewText] = useState("");
  useEffect(() => {
    if (!hasLoadedRef.current) return;
    if (skipNextMoyamoyaSaveRef.current) { skipNextMoyamoyaSaveRef.current = false; return; }
    clearTimeout(moyamoyaSaveTimer.current);
    moyamoyaSaveTimer.current = setTimeout(() => {
      gasSaveMoyamoyaNotes(moyamoyaNotes).catch(() => {});
    }, 800);
    return () => clearTimeout(moyamoyaSaveTimer.current);
  }, [moyamoyaNotes]);

  function addMoyamoyaNote(e) {
    if (e && e.preventDefault) e.preventDefault();
    const trimmed = moyamoyaNewText.trim();
    if (!trimmed) return;
    setMoyamoyaNotes((prev) => [...prev, { id: uid(), text: trimmed }]);
    setMoyamoyaNewText("");
  }
  function updateMoyamoyaNote(id, text) {
    setMoyamoyaNotes((prev) => prev.map((n) => (n.id === id ? { ...n, text } : n)));
  }
  function removeMoyamoyaNote(id) {
    setMoyamoyaNotes((prev) => prev.filter((n) => n.id !== id));
  }
  const moyamoyaPjCount = useMemo(() => visibleProjects.filter((pp) => !pp.status && pp.moyamoya).length, [visibleProjects]);
  const totalMoyamoyaCount = moyamoyaNotes.length + moyamoyaPjCount;

  // 稼働調整(今週・来週・先週で共通の日付単位の調整値。スプレッドシート経由で端末間同期)
  const [workAdj, setWorkAdj] = useState([]);
  useEffect(() => {
    if (!hasLoadedRef.current) return;
    if (skipNextWorkAdjSaveRef.current) { skipNextWorkAdjSaveRef.current = false; return; }
    clearTimeout(workAdjSaveTimer.current);
    workAdjSaveTimer.current = setTimeout(() => {
      gasSaveWorkAdj(workAdj).catch(() => {});
    }, 800);
    return () => clearTimeout(workAdjSaveTimer.current);
  }, [workAdj]);

  // 稼働調整(ダッシュボードのタスク一覧から追加・削除する)
  const addWorkAdj = (date, hours) => {
    setWorkAdj((prev) => {
      const others = prev.filter((a) => a.date !== date);
      return [...others, { date, hours }].sort((a, b) => a.date.localeCompare(b.date));
    });
  };
  const removeWorkAdj = (date) => setWorkAdj((prev) => prev.filter((a) => a.date !== date));

  // 今週のタスク(ブレイン負荷バッジの集計に使用)
  const weekDates = useMemo(() => {
    const monday = startOfWeek(new Date());
    return Array.from({ length: 7 }, (_, i) => {
      const d = new Date(monday); d.setDate(monday.getDate() + i); return toDateStr(d);
    });
  }, []);

  const weekTasks = useMemo(() => {
    if (!showTaskSections) return [];
    const tasks = [];
    for (const p of visibleProjects) {
      for (const t of p.tasks) {
        for (const s of t.subtasks) {
          if (weekDates.includes(s.scheduledDate))
            tasks.push({ pjId: p.id, pjName: pjLabel(p), taskId: t.id, taskName: t.name, sub: s });
        }
      }
    }
    tasks.sort((a, b) => {
      if (a.sub.scheduledDate !== b.sub.scheduledDate) return a.sub.scheduledDate.localeCompare(b.sub.scheduledDate);
      if (!a.sub.startTime && !b.sub.startTime) return 0;
      if (!a.sub.startTime) return 1; if (!b.sub.startTime) return -1;
      return a.sub.startTime.localeCompare(b.sub.startTime);
    });
    return tasks;
  }, [visibleProjects, weekDates, showTaskSections]);

  const weekSummary = useMemo(() => {
    const futureWeekdays = weekDates.filter(d => d >= todayStr && isWeekdayStr(d));
    const baseMinutes = futureWeekdays.length * 8 * 60;
    const adjMinutes = workAdj.filter(a => futureWeekdays.includes(a.date)).reduce((sum, a) => sum + a.hours * 60, 0);
    const effectiveMinutes = Math.max(0, baseMinutes - adjMinutes);
    const estMinutes = weekTasks.filter(t => t.sub.scheduledDate >= todayStr).reduce((sum, t) => sum + (t.sub.estimatedMinutes || 0), 0);
    const ratio = effectiveMinutes > 0 ? estMinutes / effectiveMinutes : 0;
    const warnLevel = ratio >= 0.8 ? "red" : ratio >= 0.6 ? "black" : null;
    // 脳バッジ用: 未来(今日以降)は想定時間、過去(週内の今日より前の日)は実績時間で集計し、
    // 分母も週全体の稼働可能時間(過去分含む)にする
    const weekdayDates = weekDates.filter(isWeekdayStr);
    const fullBaseMinutes = weekdayDates.length * 8 * 60;
    const fullAdjMinutes = workAdj.filter(a => weekdayDates.includes(a.date)).reduce((sum, a) => sum + a.hours * 60, 0);
    const fullEffectiveMinutes = Math.max(0, fullBaseMinutes - fullAdjMinutes);
    const pastActualMinutes = weekTasks.filter(t => t.sub.scheduledDate < todayStr).reduce((sum, t) => sum + (t.sub.actualMinutes || 0), 0);
    const brainRatio = fullEffectiveMinutes > 0 ? (estMinutes + pastActualMinutes) / fullEffectiveMinutes : 0;
    return { baseMinutes, adjMinutes, effectiveMinutes, estMinutes, ratio, warnLevel, brainRatio };
  }, [weekTasks, workAdj, weekDates, todayStr]);

  // 来週のタスク(今週のタスクと同じ内容、期間のみ+7日。ブレイン負荷バッジの集計に使用)
  const nextWeekDates = useMemo(() => {
    const monday = startOfWeek(new Date());
    return Array.from({ length: 7 }, (_, i) => {
      const d = new Date(monday); d.setDate(monday.getDate() + 7 + i); return toDateStr(d);
    });
  }, []);

  const nextWeekTasks = useMemo(() => {
    if (!showTaskSections) return [];
    const tasks = [];
    for (const p of visibleProjects) {
      for (const t of p.tasks) {
        for (const s of t.subtasks) {
          if (nextWeekDates.includes(s.scheduledDate))
            tasks.push({ pjId: p.id, pjName: pjLabel(p), taskId: t.id, taskName: t.name, sub: s });
        }
      }
    }
    tasks.sort((a, b) => {
      if (a.sub.scheduledDate !== b.sub.scheduledDate) return a.sub.scheduledDate.localeCompare(b.sub.scheduledDate);
      if (!a.sub.startTime && !b.sub.startTime) return 0;
      if (!a.sub.startTime) return 1; if (!b.sub.startTime) return -1;
      return a.sub.startTime.localeCompare(b.sub.startTime);
    });
    return tasks;
  }, [visibleProjects, nextWeekDates, showTaskSections]);

  const nextWeekSummary = useMemo(() => {
    const futureWeekdays = nextWeekDates.filter(d => d >= todayStr && isWeekdayStr(d));
    const baseMinutes = futureWeekdays.length * 8 * 60;
    const adjMinutes = workAdj.filter(a => futureWeekdays.includes(a.date)).reduce((sum, a) => sum + a.hours * 60, 0);
    const effectiveMinutes = Math.max(0, baseMinutes - adjMinutes);
    const estMinutes = nextWeekTasks.filter(t => t.sub.scheduledDate >= todayStr).reduce((sum, t) => sum + (t.sub.estimatedMinutes || 0), 0);
    const ratio = effectiveMinutes > 0 ? estMinutes / effectiveMinutes : 0;
    const warnLevel = ratio >= 0.8 ? "red" : ratio >= 0.6 ? "black" : null;
    return { baseMinutes, adjMinutes, effectiveMinutes, estMinutes, ratio, warnLevel };
  }, [nextWeekTasks, workAdj, nextWeekDates, todayStr]);

  // 先週のタスク(今週のタスクと同じ内容、期間のみ-7日。稼働調整はworkAdjを日付で参照。ブレイン負荷バッジの集計に使用)
  const lastWeekDates = useMemo(() => {
    const monday = startOfWeek(new Date());
    return Array.from({ length: 7 }, (_, i) => {
      const d = new Date(monday); d.setDate(monday.getDate() - 7 + i); return toDateStr(d);
    });
  }, []);

  const lastWeekTasks = useMemo(() => {
    if (!showTaskSections) return [];
    const tasks = [];
    for (const p of visibleProjects) {
      for (const t of p.tasks) {
        for (const s of t.subtasks) {
          if (lastWeekDates.includes(s.scheduledDate))
            tasks.push({ pjId: p.id, pjName: pjLabel(p), taskId: t.id, taskName: t.name, sub: s });
        }
      }
    }
    tasks.sort((a, b) => {
      if (a.sub.scheduledDate !== b.sub.scheduledDate) return a.sub.scheduledDate.localeCompare(b.sub.scheduledDate);
      if (!a.sub.startTime && !b.sub.startTime) return 0;
      if (!a.sub.startTime) return 1; if (!b.sub.startTime) return -1;
      return a.sub.startTime.localeCompare(b.sub.startTime);
    });
    return tasks;
  }, [visibleProjects, lastWeekDates, showTaskSections]);

  const lastWeekSummary = useMemo(() => {
    const estMinutes = lastWeekTasks.reduce((sum, t) => sum + (t.sub.estimatedMinutes || 0), 0);
    const actualMinutes = lastWeekTasks.reduce((sum, t) => sum + (t.sub.actualMinutes || 0), 0);
    const weekdayDates = lastWeekDates.filter(isWeekdayStr);
    const rawMinutes = weekdayDates.length * 8 * 60;
    const adjMinutes = workAdj.filter((a) => weekdayDates.includes(a.date)).reduce((sum, a) => sum + a.hours * 60, 0);
    const baseMinutes = Math.max(0, rawMinutes - adjMinutes);
    const ratio = baseMinutes > 0 ? actualMinutes / baseMinutes : 0;
    return { estMinutes, actualMinutes, baseMinutes, ratio };
  }, [lastWeekTasks, lastWeekDates, workAdj]);

  const openCountFor = (owner, subcat) => {
    if (!projects) return 0;
    let open = 0;
    for (const p of projects) {
      if (p.owner !== owner) continue;
      if (subcat != null && p.subcategory !== subcat) continue;
      for (const t of p.tasks) for (const s of t.subtasks) if (!s.done) open += 1;
    }
    return open;
  };

  const topBadge = (key) => {
    if (!projects) return 0;
    if (key === "総合") { let open = 0; for (const p of projects) for (const t of p.tasks) for (const s of t.subtasks) if (!s.done) open += 1; return open; }
    return openCountFor(key, null);
  };

  function toggleOpenPJ(id) { setOpenPJ((prev) => { const next = new Set(prev); next.has(id) ? next.delete(id) : next.add(id); return next; }); }
  function toggleOpenTask(id) { setOpenTask((prev) => { const next = new Set(prev); next.has(id) ? next.delete(id) : next.add(id); return next; }); }
  function toggleShowDoneSubtasks(id) { setShowDoneSubtasks((prev) => { const next = new Set(prev); next.has(id) ? next.delete(id) : next.add(id); return next; }); }
  function toggleShowCompletedTasks(pjId) { setHiddenCompletedTasks((prev) => { const next = new Set(prev); next.has(pjId) ? next.delete(pjId) : next.add(pjId); return next; }); }
  function toggleShowCompletedPJSection(key) { setHiddenCompletedPJSections((prev) => { const next = new Set(prev); next.has(key) ? next.delete(key) : next.add(key); return next; }); }
  function togglePrioritySection(v) { setCollapsedPrioritySection((prev) => { const next = new Set(prev); next.has(v) ? next.delete(v) : next.add(v); return next; }); }

  function updatePJPriority(pjId, priority) {
    setProjects((prev) => prev.map((p) => (p.id === pjId ? { ...p, priority } : p)));
  }

  function togglePJMoyamoya(pjId) {
    setProjects((prev) => prev.map((p) => (p.id === pjId ? { ...p, moyamoya: !p.moyamoya } : p)));
  }

  function movePJInSection(groupIds, pjId, direction) {
    const idx = groupIds.indexOf(pjId);
    const swapIdx = direction === "up" ? idx - 1 : idx + 1;
    if (idx === -1 || swapIdx < 0 || swapIdx >= groupIds.length) return;
    const targetId = groupIds[swapIdx];
    setProjects((prev) => {
      const a = prev.findIndex((p) => p.id === pjId);
      const b = prev.findIndex((p) => p.id === targetId);
      if (a === -1 || b === -1) return prev;
      const next = [...prev];
      [next[a], next[b]] = [next[b], next[a]];
      return next;
    });
  }

  function moveTaskInPJ(pjId, taskId, direction) {
    setProjects((prev) => prev.map((p) => {
      if (p.id !== pjId) return p;
      const idx = p.tasks.findIndex((t) => t.id === taskId);
      const swapIdx = direction === "up" ? idx - 1 : idx + 1;
      if (idx === -1 || swapIdx < 0 || swapIdx >= p.tasks.length) return p;
      const tasks = [...p.tasks];
      [tasks[idx], tasks[swapIdx]] = [tasks[swapIdx], tasks[idx]];
      return { ...p, tasks };
    }));
  }

  // タスク内でサブタスクdragIdをtargetIdの前(after=trueなら後)へ移す(タスク編集のドラッグ並び替え)
  function moveSubtaskTo(pjId, taskId, dragId, targetId, after) {
    setProjects((prev) => prev.map((p) => (p.id !== pjId ? p : {
      ...p,
      tasks: p.tasks.map((t) => {
        if (t.id !== taskId || dragId === targetId) return t;
        const moving = t.subtasks.find((s) => s.id === dragId);
        if (!moving) return t;
        const rest = t.subtasks.filter((s) => s.id !== dragId);
        const k = rest.findIndex((s) => s.id === targetId);
        if (k < 0) return t;
        rest.splice(after ? k + 1 : k, 0, moving);
        return { ...t, subtasks: rest };
      }),
    })));
  }
  // ドラッグ中の状態 { id, overId, after }。⋮⋮をつまんで上下に動かし、離した位置に入れる
  const [subDrag, setSubDrag] = useState(null);
  const subDragRef = useRef(null);
  const subListRef = useRef(null);
  function onSubGripDown(e, id) {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    subDragRef.current = { id, overId: null, after: false };
    setSubDrag(subDragRef.current);
  }
  function onSubGripMove(e) {
    const d = subDragRef.current;
    if (!d || !subListRef.current) return;
    let overId = null, after = false;
    for (const el of subListRef.current.querySelectorAll("li[data-sub]")) {
      const rc = el.getBoundingClientRect();
      overId = el.dataset.sub;
      if (e.clientY < rc.top + rc.height / 2) { after = false; break; }
      after = true;
    }
    if (overId === d.overId && after === d.after) return;
    subDragRef.current = { ...d, overId, after };
    setSubDrag(subDragRef.current);
  }
  function onSubGripUp(pjId, taskId) {
    const d = subDragRef.current;
    subDragRef.current = null;
    setSubDrag(null);
    if (d?.overId && d.overId !== d.id) moveSubtaskTo(pjId, taskId, d.id, d.overId, d.after);
  }

  function updatePJStatus(pjId, status) {
    setProjects((prev) => prev.map((p) => (p.id === pjId ? { ...p, status: status || null } : p)));
  }

  // タブ(PB / work)を変えたとき、別のタブのテーマに入っていたらテーマなしに戻す(マップで区分とテーマが食い違わないように)
  function updatePJSubcategory(pjId, subcategory) {
    setProjects((prev) => prev.map((p) => {
      if (p.id !== pjId) return p;
      const th = p.themeId && themes.find((t) => t.id === p.themeId);
      const keepTheme = !th || (th.subcategory || null) === (subcategory || null);
      return { ...p, subcategory: subcategory || null, themeId: keepTheme ? p.themeId : null };
    }));
  }

  function updatePJName(pjId, name) {
    setProjects((prev) => prev.map((p) => (p.id === pjId ? { ...p, name } : p)));
  }

  // ロードマップのドラッグ並び替え: dragIdのPJをtargetIdの前(after=trueなら後)へ移す。PJの並びは配列順そのもの
  // テーマの並び替え(マップ・ロードマップ共通。themes配列内の位置を動かす)
  function moveThemeTo(dragId, targetId, after) {
    if (dragId === targetId) return;
    setThemes((prev) => {
      const moving = prev.find((t) => t.id === dragId);
      if (!moving) return prev;
      const rest = prev.filter((t) => t.id !== dragId);
      const i = rest.findIndex((t) => t.id === targetId);
      if (i === -1) return prev;
      rest.splice(after ? i + 1 : i, 0, moving);
      return rest;
    });
  }

  function movePJTo(dragId, targetId, after) {
    if (dragId === targetId) return;
    setProjects((prev) => {
      const moving = prev.find((p) => p.id === dragId);
      if (!moving) return prev;
      const rest = prev.filter((p) => p.id !== dragId);
      const i = rest.findIndex((p) => p.id === targetId);
      if (i === -1) return prev;
      rest.splice(after ? i + 1 : i, 0, moving);
      return rest;
    });
  }

  function updatePJNote(pjId, field, value) {
    setProjects((prev) => prev.map((p) => (p.id === pjId ? { ...p, [field]: value } : p)));
  }

  function updateTaskName(pjId, taskId, name) {
    setProjects((prev) => prev.map((p) => p.id !== pjId ? p : { ...p, tasks: p.tasks.map((t) => (t.id === taskId ? { ...t, name } : t)) }));
  }

  function updateTaskAssignees(pjId, taskId, assignees) {
    setProjects((prev) => prev.map((p) => p.id !== pjId ? p : { ...p, tasks: p.tasks.map((t) => (t.id === taskId ? { ...t, assignees } : t)) }));
  }

  function toggleTaskDone(pjId, taskId) {
    const p = projects.find((p) => p.id === pjId);
    const t = p?.tasks.find((t) => t.id === taskId);
    if (t && !t.done) {
      setStamping(taskId);
      setTimeout(() => setStamping(null), 550);
    }
    setProjects((prev) => prev.map((p) => p.id !== pjId ? p : { ...p, tasks: p.tasks.map((t) => (t.id === taskId ? { ...t, done: !t.done } : t)) }));
  }

  function updateSubtaskText(pjId, taskId, subId, text) {
    setProjects((prev) => prev.map((p) => p.id !== pjId ? p : { ...p, tasks: p.tasks.map((t) => t.id !== taskId ? t : { ...t, subtasks: t.subtasks.map((s) => (s.id === subId ? { ...s, text } : s)) }) }));
  }

  function addItem(e) {
    if (e && e.preventDefault) e.preventDefault();
    const trimmed = (inputRef.current ? inputRef.current.value : addText).trim();
    if (!trimmed) return;
    // 担当の初期値: 親に担当があれば引き継ぐ。無ければ(kkr>workのとき)ログインしている人
    const meIfWork = (p) => (isWorkPJ(p) && viewerName ? [viewerName] : []);
    if (addLevel === "pj") {
      const np = project(effectiveOwner, trimmed, [], ownerHasSub ? addSub : null, addPJPriority);
      setProjects((prev) => [...prev, { ...np, assignees: meIfWork(np) }]);
    } else if (addLevel === "task") {
      if (!addPJId) return;
      setProjects((prev) => prev.map((p) => (p.id === addPJId ? { ...p, tasks: [...p.tasks, { ...task(trimmed, [], addTaskStartDate, addTaskEndDate), assignees: p.assignees?.length ? p.assignees : meIfWork(p) }] } : p)));
    } else {
      if (!addPJId || !addTaskId) return;
      const parentTask = projects.find((p) => p.id === addPJId)?.tasks.find((t) => t.id === addTaskId);
      let clampedDate = addDate || null;
      if (clampedDate && parentTask) {
        if (parentTask.startDate && clampedDate < parentTask.startDate) clampedDate = parentTask.startDate;
        if (parentTask.endDate && clampedDate > parentTask.endDate) clampedDate = parentTask.endDate;
      }
      setProjects((prev) => prev.map((p) => {
        if (p.id !== addPJId) return p;
        return { ...p, tasks: p.tasks.map((t) => t.id === addTaskId ? { ...t, subtasks: [...t.subtasks, { ...sub(trimmed, false, addPriority, clampedDate, addStartTime, addEstMinutes ? Number(addEstMinutes) : null), assignees: t.assignees?.length ? t.assignees : p.assignees?.length ? p.assignees : meIfWork(p) }] } : t) };
      }));
    }
    setAddText(""); setAddDate(""); setAddStartTime(""); setAddEstMinutes(""); setAddTaskStartDate(""); setAddTaskEndDate("");
    setAddModalOpen(false);
  }

  // PJの追加はマップで行う: マップへ切り替え、選択中のテーマ(なければ先頭)の下に入力欄を出す
  const [mapAddPJRequest, setMapAddPJRequest] = useState(null);
  function openAddPJModal() {
    setMainView("map");
    setMapAddPJRequest(Date.now());
  }

  function openAddTaskModal(pjId, pjName) {
    setAddLevel("task");
    setAddPJId(pjId);
    setModalPJName(pjName);
    setAddText(""); setAddTaskStartDate(""); setAddTaskEndDate("");
    setAddModalOpen(true);
  }

  function openAddSubtaskModal(pjId, taskId, pjName, taskName) {
    setAddLevel("subtask");
    setAddPJId(pjId);
    setAddTaskId(taskId);
    setModalPJName(pjName);
    setModalTaskName(taskName);
    setAddText(""); setAddDate(""); setAddStartTime(""); setAddEstMinutes("");
    setAddModalOpen(true);
  }

  function toggleSubtaskDone(pjId, taskId, subId) {
    const p = projects.find((p) => p.id === pjId);
    const t = p?.tasks.find((t) => t.id === taskId);
    const s = t?.subtasks.find((s) => s.id === subId);
    const completing = s && !s.done;
    if (completing) {
      setStamping(subId);
      setTimeout(() => setStamping(null), 550);
      if (runningTarget && runningTarget.subId === subId) {
        commitStopwatch(runningTarget);
        setRunningTarget(null);
      }
    }
    setProjects((prev) => prev.map((pp) => {
      if (pp.id !== pjId) return pp;
      return {
        ...pp, tasks: pp.tasks.map((tt) => {
          if (tt.id !== taskId) return tt;
          const subtasks = tt.subtasks.map((ss) => (ss.id === subId ? { ...ss, done: !ss.done, doneUpdatedAt: Date.now() } : ss));
          if (completing && s.repeatWeekday != null && s.scheduledDate) {
            const shiftHoliday = pp.owner === "kkr" && pp.subcategory === "仕事";
            const nextDate = computeNextRecurrenceDate(s.scheduledDate, s.repeatWeekday, shiftHoliday);
            const withinTaskEnd = !tt.endDate || nextDate <= tt.endDate;
            const withinRepeatEnd = !s.repeatEndDate || nextDate <= s.repeatEndDate;
            if (withinTaskEnd && withinRepeatEnd) {
              const idx = subtasks.findIndex((ss) => ss.id === subId);
              const nextSub = {
                ...s,
                id: uid(),
                done: false,
                actualMinutes: null,
                scheduledDate: nextDate,
                createdAt: Date.now(),
                steps: (s.steps || []).map((st) => ({ ...st, id: uid(), done: false })),
              };
              subtasks.splice(idx + 1, 0, nextSub);
            }
          }
          return { ...tt, subtasks };
        }),
      };
    }));
  }

  // 繰り返しタスクは次回発生日へ、通常タスクは翌日へ予定日をずらして先送り回数を+1する
  function skipSubtask(pjId, taskId, subId) {
    setProjects((prev) => prev.map((p) => {
      if (p.id !== pjId) return p;
      return {
        ...p, tasks: p.tasks.map((t) => {
          if (t.id !== taskId) return t;
          return {
            ...t, subtasks: t.subtasks.map((s) => {
              if (s.id !== subId) return s;
              const baseDate = s.scheduledDate || todayStr;
              let nextDate;
              if (s.repeatWeekday != null) {
                const shiftHoliday = p.owner === "kkr" && p.subcategory === "仕事";
                nextDate = computeNextRecurrenceDate(baseDate, s.repeatWeekday, shiftHoliday);
              } else {
                nextDate = addDaysStr(baseDate, 1);
              }
              return { ...s, scheduledDate: nextDate, skipCount: (s.skipCount || 0) + 1 };
            }),
          };
        }),
      };
    }));
  }

  function updateSubtaskSchedule(pjId, taskId, subId, field, value) {
    setProjects((prev) => prev.map((p) => p.id !== pjId ? p : {
      ...p, tasks: p.tasks.map((t) => {
        if (t.id !== taskId) return t;
        return {
          ...t, subtasks: t.subtasks.map((s) => {
            if (s.id !== subId) return s;
            let v = value === "" ? null : value;
            if (field === "scheduledDate" && v) {
              if (t.startDate && v < t.startDate) v = t.startDate;
              if (t.endDate && v > t.endDate) v = t.endDate;
            }
            return { ...s, [field]: v };
          }),
        };
      }),
    }));
  }

  function updateSubtaskFields(pjId, taskId, subId, patch) {
    setProjects((prev) => prev.map((p) => p.id !== pjId ? p : {
      ...p, tasks: p.tasks.map((t) => t.id !== taskId ? t : { ...t, subtasks: t.subtasks.map((x) => (x.id === subId ? { ...x, ...patch } : x)) }),
    }));
  }

  function updateTaskDates(pjId, taskId, startDate, endDate) {
    setProjects((prev) => prev.map((p) => p.id !== pjId ? p : { ...p, tasks: p.tasks.map((t) => (t.id === taskId ? { ...t, startDate, endDate } : t)) }));
  }

  function updateTaskDate(pjId, taskId, field, value) {
    setProjects((prev) => prev.map((p) => p.id !== pjId ? p : { ...p, tasks: p.tasks.map((t) => (t.id === taskId ? { ...t, [field]: value || null } : t)) }));
  }

  function updateTaskEstimatedMinutes(pjId, taskId, value) {
    const v = value === "" ? null : Number(value);
    setProjects((prev) => prev.map((p) => p.id !== pjId ? p : { ...p, tasks: p.tasks.map((t) => (t.id === taskId ? { ...t, estimatedMinutes: v } : t)) }));
  }

  function stopwatchElapsedMs(target) {
    if (!target) return 0;
    return (target.accumulatedMs || 0) + (target.paused ? 0 : Date.now() - target.startAt);
  }

  function commitStopwatch(target) {
    if (!target) return;
    const rawMin = stopwatchElapsedMs(target) / 60000;
    if (rawMin <= 0) return;
    const elapsedMin = Math.max(15, Math.round(rawMin / 15) * 15);
    const { pjId, taskId, subId } = target;
    setProjects((prev) => prev.map((p) => p.id !== pjId ? p : { ...p, tasks: p.tasks.map((t) => t.id !== taskId ? t : { ...t, subtasks: t.subtasks.map((s) => s.id === subId ? { ...s, actualMinutes: (s.actualMinutes || 0) + elapsedMin } : s) }) }));
  }

  function toggleStopwatch(pjId, taskId, subId) {
    if (runningTarget && runningTarget.subId === subId) {
      if (runningTarget.paused) {
        setRunningTarget({ ...runningTarget, paused: false, startAt: Date.now() });
      } else {
        setRunningTarget({ ...runningTarget, paused: true, accumulatedMs: stopwatchElapsedMs(runningTarget), startAt: null });
      }
      return;
    }
    if (runningTarget) commitStopwatch(runningTarget);
    setRunningTarget({ pjId, taskId, subId, startAt: Date.now(), accumulatedMs: 0, paused: false });
  }

  // 一時停止中の計測時間を手修正(止め忘れて計測が長くなりすぎた場合の救済用)
  function updateRunningAccumulatedMinutes(value) {
    if (!runningTarget || !runningTarget.paused) return;
    const minutes = Math.max(0, Number(value) || 0);
    setRunningTarget({ ...runningTarget, accumulatedMs: minutes * 60000 });
  }

  function renderStopwatchControl(pjId, taskId, subId) {
    const isActive = runningTarget?.subId === subId;
    const isPaused = isActive && runningTarget.paused;
    const isRunning = isActive && !runningTarget.paused;
    if (isPaused) {
      const minutes = Math.floor(stopwatchElapsedMs(runningTarget) / 60000);
      return (
        <span style={styles.stopwatchEditGroup}>
          <input type="number" min="0" step="1" value={minutes}
            onChange={(e) => updateRunningAccumulatedMinutes(e.target.value)}
            style={styles.stopwatchEditInput} aria-label="計測時間を修正(分)" />
          <button type="button" onClick={() => toggleStopwatch(pjId, taskId, subId)}
            style={{ ...styles.stopwatchBtn, background: "transparent", color: "#12314F", borderColor: "#12314F" }}
            aria-label="計測を再開">▶</button>
        </span>
      );
    }
    return (
      <button type="button" onClick={() => toggleStopwatch(pjId, taskId, subId)}
        style={{ ...styles.stopwatchBtn, background: isRunning ? "#F39800" : "transparent", color: isRunning ? "#FFFFFF" : "#12314F", borderColor: "#12314F" }}
        aria-label={isActive ? "一時停止" : "計測を開始"}>
        {isRunning ? (() => { const sec = Math.max(0, Math.floor(stopwatchElapsedMs(runningTarget) / 1000)); return `⏸ ${String(Math.floor(sec / 60)).padStart(2, "0")}:${String(sec % 60).padStart(2, "0")}`; })() : "▶"}
      </button>
    );
  }

  // サブタスクをGoogleカレンダーへ送る(予定日が入っているサブタスクのみ)
  const [sendingCalId, setSendingCalId] = useState(null);
  const [calSendFeedback, setCalSendFeedback] = useState({});
  async function sendSubtaskToCalendar(s) {
    setSendingCalId(s.id);
    try {
      await gasSendToCalendar({ title: s.text, date: s.scheduledDate, startTime: s.startTime, estimatedMinutes: s.estimatedMinutes });
      setCalSendFeedback((prev) => ({ ...prev, [s.id]: "ok" }));
    } catch {
      setCalSendFeedback((prev) => ({ ...prev, [s.id]: "error" }));
    } finally {
      setSendingCalId(null);
      setTimeout(() => setCalSendFeedback((prev) => {
        const next = { ...prev };
        delete next[s.id];
        return next;
      }), 2000);
    }
  }
  // サブタスクの繰り返し設定(PJタブの行とサブタスク編集画面で共通)
  function renderRepeatFields(p, t, s) {
    return (
      <>
        <label style={styles.scheduleEditField}>
          <span style={styles.scheduleEditLabel}>繰り返し{p.owner === "kkr" && p.subcategory === "仕事" ? "(休日は翌日へ)" : ""}</span>
          <RepeatSelect value={s.repeatWeekday} scheduledDate={s.scheduledDate} style={styles.scheduleEditInput}
            onChange={(v, alignedDate) => {
              const patch = { repeatWeekday: v === "" ? null : v };
              if (alignedDate && (!t.endDate || alignedDate <= t.endDate)) patch.scheduledDate = alignedDate;
              updateSubtaskFields(p.id, t.id, s.id, patch);
            }} />
        </label>
        {parseMonthlyRepeat(s.repeatWeekday) && (() => {
          const mr = parseMonthlyRepeat(s.repeatWeekday);
          return (
            <label style={styles.scheduleEditField}>
              <span style={styles.scheduleEditLabel}>毎月</span>
              <span style={{ display: "flex", gap: 4 }}>
                <select value={mr.n} onChange={(e) => updateSubtaskSchedule(p.id, t.id, s.id, "repeatWeekday", monthlyRepeatValue(Number(e.target.value), mr.w))} style={styles.scheduleEditInput}>
                  {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n === 5 ? "最終" : `第${n}`}</option>)}
                </select>
                <select value={mr.w} onChange={(e) => updateSubtaskSchedule(p.id, t.id, s.id, "repeatWeekday", monthlyRepeatValue(mr.n, Number(e.target.value)))} style={styles.scheduleEditInput}>
                  {WEEKDAY_LABELS.map((label, idx) => <option key={idx} value={idx}>{label}曜</option>)}
                </select>
              </span>
            </label>
          );
        })()}
        {s.repeatWeekday != null && (
          <label style={styles.scheduleEditField}>
            <span style={styles.scheduleEditLabel}>繰り返し終了日</span>
            <input type="date" value={s.repeatEndDate || ""} onChange={(e) => updateSubtaskSchedule(p.id, t.id, s.id, "repeatEndDate", e.target.value)} min={s.scheduledDate || undefined} max={t.endDate || undefined} style={styles.scheduleEditInput} />
          </label>
        )}
      </>
    );
  }

  function renderSendToCalendarButton(s) {
    if (!s.scheduledDate) return null;
    const sending = sendingCalId === s.id;
    const feedback = calSendFeedback[s.id];
    const label = sending ? "送信中" : feedback === "ok" ? "✓送った" : feedback === "error" ? "!失敗" : "📤送る";
    return (
      <button type="button" onClick={() => sendSubtaskToCalendar(s)} disabled={sending} aria-label="Googleカレンダーに送る" style={styles.inlineAddBtn}>
        {label}
      </button>
    );
  }

  function moveSubtask(fromPjId, fromTaskId, subId, toPjId, toTaskId) {
    setProjects((prev) => {
      let moved = null;
      const removed = prev.map((p) => {
        if (p.id !== fromPjId) return p;
        return { ...p, tasks: p.tasks.map((t) => {
          if (t.id !== fromTaskId) return t;
          const idx = t.subtasks.findIndex((s) => s.id === subId);
          if (idx === -1) return t;
          moved = t.subtasks[idx];
          return { ...t, subtasks: t.subtasks.filter((s) => s.id !== subId) };
        }) };
      });
      if (!moved) return prev;
      return removed.map((p) => (p.id !== toPjId ? p : { ...p, tasks: p.tasks.map((t) => (t.id === toTaskId ? { ...t, subtasks: [...t.subtasks, moved] } : t)) }));
    });
  }

  function moveTask(fromPjId, taskId, toPjId) {
    if (fromPjId === toPjId) return;
    setProjects((prev) => {
      let moved = null;
      const removed = prev.map((p) => {
        if (p.id !== fromPjId) return p;
        const idx = p.tasks.findIndex((t) => t.id === taskId);
        if (idx === -1) return p;
        moved = p.tasks[idx];
        return { ...p, tasks: p.tasks.filter((t) => t.id !== taskId) };
      });
      if (!moved) return prev;
      return removed.map((p) => (p.id === toPjId ? { ...p, tasks: [...p.tasks, moved] } : p));
    });
  }

  function removePJ(id) {
    const p = projects.find((pp) => pp.id === id);
    if (!window.confirm(`PJ「${p?.name || ""}」を削除します。配下のタスク・サブタスクも全て消えますが、よろしいですか？`)) return;
    setProjects((prev) => prev.filter((p) => p.id !== id));
  }
  function removeTask(pjId, taskId) {
    const p = projects.find((pp) => pp.id === pjId);
    const t = p?.tasks.find((tt) => tt.id === taskId);
    if (!window.confirm(`タスク「${t?.name || ""}」を削除します。配下のサブタスクも全て消えますが、よろしいですか？`)) return;
    setProjects((prev) => prev.map((p) => (p.id === pjId ? { ...p, tasks: p.tasks.filter((t) => t.id !== taskId) } : p)));
  }
  function removeSubtask(pjId, taskId, subId) {
    const p = projects.find((pp) => pp.id === pjId);
    const t = p?.tasks.find((tt) => tt.id === taskId);
    const s = t?.subtasks.find((ss) => ss.id === subId);
    if (!window.confirm(`サブタスク「${s?.text || ""}」を削除します。よろしいですか？`)) return;
    setProjects((prev) => prev.map((p) => p.id !== pjId ? p : { ...p, tasks: p.tasks.map((t) => t.id !== taskId ? t : { ...t, subtasks: t.subtasks.filter((s) => s.id !== subId) }) }));
  }
  function duplicateSubtask(pjId, taskId, subId, overrides = {}) {
    setProjects((prev) => prev.map((p) => p.id !== pjId ? p : {
      ...p, tasks: p.tasks.map((t) => {
        if (t.id !== taskId) return t;
        const idx = t.subtasks.findIndex((s) => s.id === subId);
        if (idx === -1) return t;
        const orig = t.subtasks[idx];
        const copy = {
          ...orig,
          ...overrides,
          id: uid(),
          done: false,
          actualMinutes: null,
          createdAt: Date.now(),
          steps: (orig.steps || []).map((st) => ({ ...st, id: uid(), done: false })),
        };
        const subtasks = [...t.subtasks];
        subtasks.splice(idx + 1, 0, copy);
        return { ...t, subtasks };
      }),
    }));
  }

  function openStepsModal(pjId, taskId, subId) { setStepsModalTarget({ pjId, taskId, subId }); setNewStepText(""); }
  function closeStepsModal() { setStepsModalTarget(null); setNewStepText(""); }

  function toggleStepDone(pjId, taskId, subId, stepId) {
    setProjects((prev) => prev.map((p) => p.id !== pjId ? p : {
      ...p, tasks: p.tasks.map((t) => t.id !== taskId ? t : {
        ...t, subtasks: t.subtasks.map((s) => {
          if (s.id !== subId) return s;
          const steps = (s.steps || []).map((st) => (st.id === stepId ? { ...st, done: !st.done } : st));
          const allDone = steps.length > 0 && steps.every((st) => st.done);
          return { ...s, steps, done: allDone, doneUpdatedAt: allDone !== s.done ? Date.now() : s.doneUpdatedAt };
        }),
      }),
    }));
  }

  function addStep(pjId, taskId, subId, text) {
    setProjects((prev) => prev.map((p) => p.id !== pjId ? p : {
      ...p, tasks: p.tasks.map((t) => t.id !== taskId ? t : {
        ...t, subtasks: t.subtasks.map((s) => (s.id !== subId ? s : { ...s, steps: [...(s.steps || []), step(text)] })),
      }),
    }));
  }

  function removeStep(pjId, taskId, subId, stepId) {
    setProjects((prev) => prev.map((p) => p.id !== pjId ? p : {
      ...p, tasks: p.tasks.map((t) => t.id !== taskId ? t : {
        ...t, subtasks: t.subtasks.map((s) => {
          if (s.id !== subId) return s;
          const steps = (s.steps || []).filter((st) => st.id !== stepId);
          const allDone = steps.length > 0 && steps.every((st) => st.done);
          const nextDone = steps.length > 0 ? allDone : s.done;
          return { ...s, steps, done: nextDone, doneUpdatedAt: nextDone !== s.done ? Date.now() : s.doneUpdatedAt };
        }),
      }),
    }));
  }

  function updateStepText(pjId, taskId, subId, stepId, text) {
    setProjects((prev) => prev.map((p) => p.id !== pjId ? p : {
      ...p, tasks: p.tasks.map((t) => t.id !== taskId ? t : {
        ...t, subtasks: t.subtasks.map((s) => (s.id !== subId ? s : { ...s, steps: (s.steps || []).map((st) => (st.id === stepId ? { ...st, text } : st)) })),
      }),
    }));
  }

  const activeTopColor = TOP_TABS.find((c) => c.key === topTab).color;
  const ownerColorOf = (key) => TOP_TABS.find((c) => c.key === key)?.color || activeTopColor;

  const saveLabel = { idle: "", loading: "読込中…", saving: "保存中…", saved: "保存済み", error: "保存失敗" }[saveState];

  function renderPrioritySection(sec) {
    const group = sec.group;
    if (group.length === 0 && !sec.moyamoya) return null;
    const sectionOpen = !collapsedPrioritySection.has(sec.key);
    return (
      <div key={sec.key} style={sec.small ? styles.statusSection : styles.prioritySection}>
        <div style={{ display: "flex", alignItems: "center", width: "100%", borderBottom: sec.small ? "1px dashed" : "1.5px solid", borderColor: sec.color, paddingBottom: sec.small ? 3 : 4, opacity: sec.small ? 0.85 : 1 }}>
          <button type="button" onClick={() => togglePrioritySection(sec.key)} style={{ display: "flex", alignItems: "center", gap: 6, flex: 1, minWidth: 0, background: "transparent", border: "none", padding: 0, cursor: "pointer", fontFamily: "inherit", fontSize: sec.small ? 11 : 12.5, fontWeight: 700, textAlign: "left", color: sec.color }}>
            <span>{sectionOpen ? "▾" : "▸"}</span>
            <span>{sec.label}</span>
            <span style={styles.prioritySectionCount}>{group.length}</span>
          </button>
          {!sec.small && !sec.moyamoya && (
            <button type="button" onClick={() => toggleShowCompletedPJSection(sec.key)}
              style={{ ...styles.eyeToggleBtn, background: !hiddenCompletedPJSections.has(sec.key) ? "#F0F0F0" : "transparent" }}
              aria-label={!hiddenCompletedPJSections.has(sec.key) ? "完了済みPJを隠す" : "完了済みPJを表示"}>
              {!hiddenCompletedPJSections.has(sec.key) ? "👁" : "🙈"}
            </button>
          )}
        </div>
        {sectionOpen && (
          <div style={styles.prioritySectionBody}>
            {sec.moyamoya && (
              <div style={styles.moyamoyaNotes}>
                <form onSubmit={addMoyamoyaNote} style={styles.moyamoyaAddForm}>
                  <input type="text" value={moyamoyaNewText} onChange={(e) => setMoyamoyaNewText(e.target.value)}
                    placeholder="もやもやしていることを書く…" style={styles.moyamoyaInput} aria-label="もやもやを追加" />
                  <button type="submit" style={styles.moyamoyaAddBtn}>＋</button>
                </form>
                {moyamoyaNotes.map((n) => (
                  <div key={n.id} style={styles.moyamoyaNoteRow}>
                    <input type="text" value={n.text} onChange={(e) => updateMoyamoyaNote(n.id, e.target.value)}
                      style={styles.moyamoyaInput} aria-label="もやもやを編集" />
                    <button type="button" onClick={() => removeMoyamoyaNote(n.id)} aria-label="もやもやを削除" style={styles.deleteBtn}>×</button>
                  </div>
                ))}
              </div>
            )}
            {!sec.small && !sec.moyamoya && hiddenCompletedPJSections.has(sec.key) && group.length > 0 && group.every(pjEffectivelyDone) && (
              <p style={styles.emptySmall}>完了済みPJのみ(👁で表示できる)</p>
            )}
            {group.map((p, pIdx) => {
              if (!sec.small && !sec.moyamoya && hiddenCompletedPJSections.has(sec.key) && pjEffectivelyDone(p)) return null;
              const groupIds = group.map((gp) => gp.id);
              const pjOpen = openPJ.has(p.id);
              const { done: pd, total: pt } = pjProgress(p);
              const oColor = ownerColorOf(p.owner);
              return (
                <div key={p.id} data-pj-card={`${sec.key}:${p.id}`} style={{ ...styles.pjCard, borderLeftColor: oColor, scrollMarginTop: 12 }} className="row-in">
                  <div style={styles.pjHeader} className="pj-header">
                    <div style={styles.reorderBtns}>
                      <button type="button" onClick={() => movePJInSection(groupIds, p.id, "up")} disabled={pIdx === 0} style={{ ...styles.reorderBtn, opacity: pIdx === 0 ? 0.3 : 1, cursor: pIdx === 0 ? "default" : "pointer" }} aria-label="上へ移動">▲</button>
                      <button type="button" onClick={() => movePJInSection(groupIds, p.id, "down")} disabled={pIdx === groupIds.length - 1} style={{ ...styles.reorderBtn, opacity: pIdx === groupIds.length - 1 ? 0.3 : 1, cursor: pIdx === groupIds.length - 1 ? "default" : "pointer" }} aria-label="下へ移動">▼</button>
                    </div>
                    <button onClick={() => toggleOpenPJ(p.id)} style={styles.collapseBtn} aria-label={pjOpen ? "折りたたむ" : "展開する"}>{pjOpen ? "▾" : "▸"}</button>
                    {p.goalTarget && <span style={styles.goalStar} title="目標管理対象">☆</span>}
                    <input type="text" value={p.name} onChange={(e) => updatePJName(p.id, e.target.value)} style={styles.pjNameInput} className="pj-title-input" aria-label="PJ名を編集" />
                    {pt > 0 && pd === pt && <span style={styles.doneMark}>✅</span>}
                    <button type="button" onClick={() => setPjDetailModal(p.id)} style={styles.ganttToggleBtn} aria-label="ガントチャートを表示">📊</button>
                    <button type="button" onClick={() => toggleShowCompletedTasks(p.id)}
                      style={{ ...styles.eyeToggleBtn, background: !hiddenCompletedTasks.has(p.id) ? "#F0F0F0" : "transparent" }}
                      aria-label={!hiddenCompletedTasks.has(p.id) ? "完了済みタスクを隠す" : "完了済みタスクを表示"}>
                      {!hiddenCompletedTasks.has(p.id) ? "👁" : "🙈"}
                    </button>
                    {p.owner === "kkr" && p.subcategory === "仕事" && (
                      <button type="button" onClick={() => togglePJMoyamoya(p.id)}
                        style={{ ...styles.moyamoyaToggleBtn, background: p.moyamoya ? MOYAMOYA_COLOR : "transparent", color: p.moyamoya ? "#FFFFFF" : MOYAMOYA_COLOR, borderColor: MOYAMOYA_COLOR }}
                        aria-label={p.moyamoya ? "もやもやから外す" : "もやもやに入れる"}>もや</button>
                    )}
                    {isWorkPJ(p) && <AssigneePicker value={p.assignees} assignees={assignees} onChange={(v) => updatePJNote(p.id, "assignees", v)} onEditList={editAssignees} />}
                    <select value={p.priority || 2} onChange={(e) => updatePJPriority(p.id, Number(e.target.value))} style={styles.moveSelect} aria-label="優先度を変更">
                      {PJ_PRIORITIES.map((pr) => <option key={pr.v} value={pr.v}>{pr.label}</option>)}
                    </select>
                    <select value={p.status || ""} onChange={(e) => updatePJStatus(p.id, e.target.value)} style={styles.moveSelect} aria-label="状態を変更">
                      <option value="">進行中</option>
                      {PJ_STATUSES.map((st) => <option key={st.v} value={st.v}>{st.label}</option>)}
                    </select>
                    {topTab === "総合" && <span style={{ ...styles.metaTag, borderColor: oColor, color: oColor }}>{TOP_TABS.find((c) => c.key === p.owner)?.label}</span>}
                    {PERSON_KEYS.includes(p.owner) && (
                      <select value={p.subcategory || ""} onChange={(e) => updatePJSubcategory(p.id, e.target.value)} style={styles.moveSelect} aria-label="サブカテゴリを変更">
                        {REAL_SUBS.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
                      </select>
                    )}
                    <span style={styles.progressTag}>{pd}/{pt}</span>
                    <button type="button" onClick={() => openAddTaskModal(p.id, pjLabel(p))} style={styles.inlineAddBtn}>＋タスク</button>
                    <button onClick={() => removePJ(p.id)} aria-label="PJを削除" style={styles.deleteBtn}>×</button>
                  </div>
                  {pjOpen && (
                    <div style={styles.taskList}>
                      {p.tasks.length === 0 && <p style={styles.emptySmall}>タスクなし</p>}
                      {p.tasks.length > 0 && hiddenCompletedTasks.has(p.id) && p.tasks.every(taskEffectivelyDone) && (
                        <p style={styles.emptySmall}>完了済みタスクのみ(👁で表示できる)</p>
                      )}
                      {p.tasks.map((t, tIdx) => {
                        if (hiddenCompletedTasks.has(p.id) && taskEffectivelyDone(t)) return null;
                        const taskOpen = openTask.has(t.id);
                        const { done: td, total: tt } = taskProgress(t);
                        return (
                          <div key={t.id} style={styles.taskCard} className="row-in">
                            <div style={styles.taskHeader} className="task-header">
                              <div style={styles.reorderBtns}>
                                <button type="button" onClick={() => moveTaskInPJ(p.id, t.id, "up")} disabled={tIdx === 0} style={{ ...styles.reorderBtn, opacity: tIdx === 0 ? 0.3 : 1, cursor: tIdx === 0 ? "default" : "pointer" }} aria-label="上へ移動">▲</button>
                                <button type="button" onClick={() => moveTaskInPJ(p.id, t.id, "down")} disabled={tIdx === p.tasks.length - 1} style={{ ...styles.reorderBtn, opacity: tIdx === p.tasks.length - 1 ? 0.3 : 1, cursor: tIdx === p.tasks.length - 1 ? "default" : "pointer" }} aria-label="下へ移動">▼</button>
                              </div>
                              <button onClick={() => toggleOpenTask(t.id)} style={styles.collapseBtnSm} aria-label={taskOpen ? "折りたたむ" : "展開する"}>{taskOpen ? "▾" : "▸"}</button>
                              <button onClick={() => toggleTaskDone(p.id, t.id)} aria-label={t.done ? "未完了に戻す" : "完了にする"} style={styles.stampWrap}>
                                {t.done ? <span style={styles.hankoStamp} className={stamping === t.id ? "hanko-pop" : ""}>済</span> : <span style={styles.hankoEmpty} />}
                              </button>
                              <input type="text" value={t.name} onChange={(e) => updateTaskName(p.id, t.id, e.target.value)} style={{ ...styles.taskNameInput, textDecoration: t.done ? "line-through" : "underline", color: t.done ? "#9B9B9B" : "#2C3645" }} className="task-title-input" aria-label="タスク名を編集" />
                              {(t.done || (tt > 0 && td === tt)) && <span style={styles.doneMark}>✅</span>}
                              <span style={styles.progressTagSm}>{td}/{tt}</span>
                              <button type="button" onClick={() => toggleShowDoneSubtasks(t.id)}
                                style={{ ...styles.eyeToggleBtn, background: showDoneSubtasks.has(t.id) ? "#F0F0F0" : "transparent" }}
                                aria-label={showDoneSubtasks.has(t.id) ? "完了済みサブタスクを隠す" : "完了済みサブタスクを表示"}>
                                {showDoneSubtasks.has(t.id) ? "👁" : "🙈"}
                              </button>
                              {isWorkPJ(p) && <AssigneePicker value={t.assignees} assignees={assignees} onChange={(v) => updateTaskAssignees(p.id, t.id, v)} onEditList={editAssignees} />}
                              <select value={p.id} onChange={(e) => moveTask(p.id, t.id, e.target.value)} style={styles.moveSelect} aria-label="PJを変更">
                                {projects.map((pp) => <option key={pp.id} value={pp.id}>{pjLabel(pp)}</option>)}
                              </select>
                              <button type="button" onClick={() => openAddSubtaskModal(p.id, t.id, pjLabel(p), t.name)} style={styles.inlineAddBtn}>＋サブ</button>
                              <button onClick={() => removeTask(p.id, t.id)} aria-label="タスクを削除" style={styles.deleteBtn}>×</button>
                            </div>
                            <div style={styles.taskDatesRow}>
                              <label style={styles.scheduleEditField}>
                                <span style={styles.scheduleEditLabel}>開始日</span>
                                <input type="date" value={t.startDate || ""} onChange={(e) => updateTaskDate(p.id, t.id, "startDate", e.target.value)} max={t.endDate || undefined} style={styles.scheduleEditInput} aria-label="タスク開始日" />
                              </label>
                              <label style={styles.scheduleEditField}>
                                <span style={styles.scheduleEditLabel}>終了日</span>
                                <input type="date" value={t.endDate || ""} onChange={(e) => updateTaskDate(p.id, t.id, "endDate", e.target.value)} min={t.startDate || undefined} style={styles.scheduleEditInput} aria-label="タスク終了日" />
                              </label>
                              <label style={styles.scheduleEditField}>
                                <span style={styles.scheduleEditLabel}>想定(分・手入力優先)</span>
                                <input type="number" min="0" step="15" value={t.estimatedMinutes ?? ""} onChange={(e) => updateTaskEstimatedMinutes(p.id, t.id, e.target.value)}
                                  placeholder={taskEstimatedSubtotal(t) ? String(taskEstimatedSubtotal(t)) : "―"} style={{ ...styles.scheduleEditInput, width: 64 }} aria-label="タスク想定時間(分)" />
                              </label>
                              <span style={styles.calEstTag} title={t.estimatedMinutes != null ? "手入力値" : "サブタスクの想定(分)の合計"}>想定{taskEstimatedEffective(t) ? formatDuration(taskEstimatedEffective(t)) : "―"}</span>
                              <span style={styles.calEstTag} title="サブタスクの実績(分)の合計">実績{taskActualSubtotal(t) ? formatDuration(taskActualSubtotal(t)) : "―"}</span>
                            </div>
                            {taskOpen && (() => {
                              const doneHidden = !showDoneSubtasks.has(t.id);
                              const visibleSubtasks = doneHidden ? t.subtasks.filter((s) => !s.done) : t.subtasks;
                              return (
                              <ul style={styles.subList}>
                                {t.subtasks.length === 0 && <li style={styles.emptySmall}>サブタスクなし</li>}
                                {t.subtasks.length > 0 && visibleSubtasks.length === 0 && <li style={styles.emptySmall}>完了済みサブタスクのみ(👁で表示できる)</li>}
                                {visibleSubtasks.map((s) => {
                                  const pInfo = PRIORITIES.find((pr) => pr.v === s.priority);
                                  return (
                                    <li key={s.id} style={styles.subRowWrap} className="row-in">
                                      <div style={styles.subRow} className="sub-row">
                                        <button onClick={() => toggleSubtaskDone(p.id, t.id, s.id)} aria-label={s.done ? "未完了に戻す" : "完了にする"} style={styles.stampWrap}>
                                          {s.done ? <span style={styles.hankoStamp} className={stamping === s.id ? "hanko-pop" : ""}>済</span> : <span style={styles.hankoEmpty} />}
                                        </button>
                                        <div style={styles.subBody} className="sub-body">
                                          <input type="text" value={s.text} onChange={(e) => updateSubtaskText(p.id, t.id, s.id, e.target.value)} style={{ ...styles.subTextInput, textDecoration: s.done ? "line-through" : "none", color: s.done ? "#9B9B9B" : "#2C3645" }} aria-label="サブタスク名を編集" />
                                          <div style={styles.scheduleEditRow}>
                                            <label style={styles.scheduleEditField}>
                                              <span style={styles.scheduleEditLabel}>予定日</span>
                                              <input type="date" value={s.scheduledDate || ""} onChange={(e) => updateSubtaskSchedule(p.id, t.id, s.id, "scheduledDate", e.target.value)} min={t.startDate || undefined} max={t.endDate || undefined} style={styles.scheduleEditInput} />
                                            </label>
                                            {isWorkPJ(p) && (
                                              <label style={styles.scheduleEditField}>
                                                <span style={styles.scheduleEditLabel}>担当</span>
                                                <AssigneePicker value={s.assignees} assignees={assignees} onChange={(v) => updateSubtaskSchedule(p.id, t.id, s.id, "assignees", v)} onEditList={editAssignees} style={styles.scheduleEditInput} />
                                              </label>
                                            )}
                                            {renderRepeatFields(p, t, s)}
                                            <label style={styles.scheduleEditField}>
                                              <span style={styles.scheduleEditLabel}>想定(分)</span>
                                              <select value={s.estimatedMinutes || ""} onChange={(e) => updateSubtaskSchedule(p.id, t.id, s.id, "estimatedMinutes", e.target.value ? Number(e.target.value) : "")} style={{ ...styles.scheduleEditInput, width: 64 }}>
                                                <option value="">―</option>
                                                {MINUTE_OPTIONS.map((m) => <option key={m} value={m}>{formatDuration(m)}</option>)}
                                              </select>
                                            </label>
                                            <label style={styles.scheduleEditField}>
                                              <span style={styles.scheduleEditLabel}>実績(分)</span>
                                              <div style={styles.actualRow}>
                                                <select value={s.actualMinutes || ""} onChange={(e) => updateSubtaskSchedule(p.id, t.id, s.id, "actualMinutes", e.target.value ? Number(e.target.value) : "")} style={{ ...styles.scheduleEditInput, width: 64 }}>
                                                  <option value="">―</option>
                                                  {MINUTE_OPTIONS.map((m) => <option key={m} value={m}>{formatDuration(m)}</option>)}
                                                </select>
                                                {renderStopwatchControl(p.id, t.id, s.id)}
                                              </div>
                                            </label>
                                            <label style={styles.scheduleEditField}>
                                              <span style={styles.scheduleEditLabel}>PJ</span>
                                              <select value={p.id} onChange={(e) => {
                                                const toPjId = e.target.value;
                                                const toPj = projects.find((pp) => pp.id === toPjId);
                                                const toTaskId = toPj?.tasks[0]?.id;
                                                if (toTaskId) moveSubtask(p.id, t.id, s.id, toPjId, toTaskId);
                                              }} style={styles.moveSelect}>
                                                {projects.map((pp) => <option key={pp.id} value={pp.id}>{pjLabel(pp)}</option>)}
                                              </select>
                                            </label>
                                            <label style={styles.scheduleEditField}>
                                              <span style={styles.scheduleEditLabel}>タスク</span>
                                              <select value={t.id} onChange={(e) => moveSubtask(p.id, t.id, s.id, p.id, e.target.value)} style={styles.moveSelect} disabled={p.tasks.length <= 1}>
                                                {p.tasks.map((tt) => <option key={tt.id} value={tt.id}>{tt.name}</option>)}
                                              </select>
                                            </label>
                                          </div>
                                        </div>
                                        <span style={{ ...styles.metaTag, borderColor: pInfo.color, color: pInfo.color }}>{pInfo.label}</span>
                                        <button type="button" onClick={() => openStepsModal(p.id, t.id, s.id)} aria-label="ステップを開く" style={styles.inlineAddBtn}>☑ステップ</button>
                                        <button type="button" onClick={() => setCopyDateModal({ pjId: p.id, taskId: t.id, subId: s.id, date: s.scheduledDate || todayStr, text: s.text })} aria-label="サブタスクをコピー" style={styles.inlineAddBtn}>📋コピー</button>
                                        <button type="button" onClick={() => skipSubtask(p.id, t.id, s.id)}
                                          title={s.repeatWeekday != null ? "次回発生日へ先送り" : "翌日へ先送り"}
                                          aria-label="先送り" style={styles.inlineAddBtn}>⏭先送り</button>
                                        {!!s.skipCount && <span style={styles.skipBadge} title={`先送り${s.skipCount}回`}>⏭×{s.skipCount}</span>}
                                        {renderSendToCalendarButton(s)}
                                        <button onClick={() => removeSubtask(p.id, t.id, s.id)} aria-label="削除" style={styles.deleteBtn}>×</button>
                                      </div>
                                    </li>
                                  );
                                })}
                              </ul>
                              );
                            })()}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  return (
    <div style={styles.page} className="tm-page">
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=Shippori+Mincho:wght@500;700&family=Zen+Kaku+Gothic+New:wght@400;500;700;900&display=swap');
        * { box-sizing: border-box; }
        body { margin: 0; }
        .row-in { animation: fadeIn 0.2s ease; }
        @keyframes fadeIn { from { opacity: 0; transform: translateY(4px);} to { opacity:1; transform: translateY(0);} }
        @keyframes stampIn {
          0% { transform: scale(2.4) rotate(-14deg); opacity: 0; }
          55% { transform: scale(0.92) rotate(-10deg); opacity: 1; }
          75% { transform: scale(1.06) rotate(-11deg); }
          100% { transform: scale(1) rotate(-10deg); opacity: 1; }
        }
        .hanko-pop { animation: stampIn 0.5s cubic-bezier(.2,.9,.3,1.2); }
        @keyframes wobble {
          0%, 100% { transform: rotate(-8deg); }
          50% { transform: rotate(8deg); }
        }
        .loading-wobble { animation: wobble 0.9s ease-in-out infinite; }
        @keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
        .spin-loading { animation: spin 0.8s linear infinite; }
        input:focus, select:focus, button:focus-visible { outline: 2px solid #12314F; outline-offset: 2px; }
        ::placeholder { color: #9B9B9B; }
        @media (min-width: 768px) {
          .tm-page { padding: 24px 32px 60px !important; }
        }
        .day-pc-row { display: contents; }
        .day-mobile-row { display: none; }
        @media (max-width: 767px) {
          .pj-header { flex-wrap: wrap; }
          .pj-header .pj-title-input { order: -1; flex: 1 1 100% !important; width: 100%; }
          .task-header { flex-wrap: wrap; }
          .task-header .task-title-input { order: -1; flex: 1 1 100% !important; width: 100%; }
          .sub-row { flex-wrap: wrap; }
          .sub-row .sub-body { order: -1; flex: 1 1 100% !important; width: 100%; }
          .day-pc-row { display: none; }
          .day-mobile-row { display: contents; }
        }
        /* タスク編集・サブタスク編集の画面は文字と入力欄を大きく(インラインの小さい指定を上書き) */
        .tm-edit-modal { font-size: 15px; }
        .tm-edit-modal h3 { font-size: 21px !important; }
        .tm-edit-modal p { font-size: 13.5px !important; }
        .tm-edit-modal input, .tm-edit-modal select { font-size: 15px !important; padding: 7px 9px !important; max-width: none !important; }
        .tm-edit-modal label > span:first-child { font-size: 12px !important; margin-bottom: 2px; }
        .tm-edit-modal button:not([aria-label="閉じる"]) { font-size: 14px !important; }
        .tm-edit-modal ul button { font-size: 15px !important; }
        .tm-edit-modal label { margin-right: 6px; }
      `}</style>

      {saveConflict && (
        <div style={{ ...styles.modalOverlay, zIndex: 70 }}>
          <div style={styles.modalBox} role="alertdialog" aria-labelledby="save-conflict-title">
            <div style={styles.modalHeader}>
              <h3 id="save-conflict-title" style={styles.modalTitle}>他の端末で更新されています</h3>
            </div>
            <p style={{ fontSize: 13, color: "#2C3645", lineHeight: 1.7, margin: "8px 0" }}>
              この画面を開いている間に、別の端末(または会話からの登録)でタスクが更新されました。
              この画面での最後の変更は<b>まだ保存されていません</b>。
            </p>
            <p style={{ fontSize: 12, color: "#7A7A7A", lineHeight: 1.7, margin: "0 0 8px" }}>
              ふつうは「最新を読み込む」を選んでください。この画面の変更は消えるので、必要ならもう一度入力します。
              「この画面の内容で上書き」は、別の端末で足した分を消してしまいます。
            </p>
            <div style={{ ...styles.modalActions, gap: 8, flexWrap: "wrap" }}>
              <button type="button" onClick={() => { if (window.confirm("別の端末で足した・変えた分が消えます。上書きしますか？")) runProjectsSave(true); }} style={styles.reloadBtn}>
                この画面の内容で上書き
              </button>
              <button type="button" onClick={() => handleLoad()} style={{ ...styles.reloadBtn, background: "#2C3645", color: "#FFFFFF", borderColor: "#2C3645", fontWeight: 700 }}>
                最新を読み込む
              </button>
            </div>
          </div>
        </div>
      )}

      {saveState === "loading" && (
        <div style={styles.loadingOverlay}>
          <img src={`${import.meta.env.BASE_URL}icon-512.png`} alt="読み込み中" className="loading-wobble" style={styles.loadingOverlayIcon} />
        </div>
      )}

      {menuOpen && (
        <div style={styles.menuOverlay} onClick={() => setMenuOpen(false)}>
          <nav style={styles.menuDrawer} role="tablist" aria-label="メインメニュー" onClick={(e) => e.stopPropagation()}>
            <div style={styles.menuDrawerHeader}>
              <img src={`${import.meta.env.BASE_URL}icon-192.png`} alt="" style={styles.menuDrawerLogo} />
              <span style={styles.menuDrawerTitle}>タスクマニア！</span>
              <button type="button" onClick={() => setMenuOpen(false)} aria-label="メニューを閉じる" style={styles.menuCloseBtn}>×</button>
            </div>
            {TOP_TABS.map((c) => {
              const active = topTab === c.key;
              const count = topBadge(c.key);
              return (
                <button key={c.key} role="tab" aria-selected={active}
                  onClick={() => { setTopTab(c.key); setMenuOpen(false); }}
                  style={{ ...styles.menuDrawerBtn, color: active ? "#FFFFFF" : c.color, background: active ? c.color : "transparent" }}>
                  <span style={{ ...styles.tabDot, background: active ? "#FFFFFF" : c.color }} />
                  {c.label}
                  <span style={{ ...styles.tabCount, color: active ? "#FFFFFF" : c.color, opacity: count ? 1 : 0.35 }}>{count}</span>
                </button>
              );
            })}
          </nav>
        </div>
      )}

      <div style={styles.shell}>
        <header style={styles.header}>
          <div style={styles.logoRow}>
            <button type="button" onClick={() => setMenuOpen(true)} aria-label="メニューを開く" aria-expanded={menuOpen} style={styles.hamburgerBtn}>
              <span style={styles.hamburgerBar} />
              <span style={styles.hamburgerBar} />
              <span style={styles.hamburgerBar} />
            </button>
            <img src={`${import.meta.env.BASE_URL}icon-192.png`} alt="" style={styles.logoMark} />
            <div>
              <h1 style={styles.title}>タスクマニア！</h1>
            </div>
          </div>
          <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 4 }}>
            <div style={styles.saveIndicator} aria-live="polite">{saveLabel}</div>
            <div style={{ display: "flex", gap: 6 }}>
              {unlocked && (
                <button type="button" onClick={relock} aria-label="ロックする" title="ロックする" style={styles.reloadBtn}>
                  🔒
                </button>
              )}
              {!isLocked && (
                <button type="button" onClick={openAddPJModal} style={styles.reloadBtn}>
                  PJ追加
                </button>
              )}
              <button type="button" onClick={() => handleLoad()} disabled={saveState === "loading"} style={styles.reloadBtn}>
                読込
              </button>
            </div>
          </div>
        </header>

        {PERSON_KEYS.includes(topTab) && (
          <nav style={styles.subTabs} role="tablist" aria-label="サブタブ">
            {SUB_TABS.map((s) => {
              const active = subTab === s.key;
              const color = s.color || activeTopColor;
              const count = s.key === "総合" ? topBadge(topTab) : openCountFor(topTab, s.key);
              return (
                <button key={s.key} role="tab" aria-selected={active} onClick={() => setSubTab(s.key)}
                  style={{ ...styles.subTabBtn, color: active ? "#FFFFFF" : color, background: active ? color : "transparent", borderColor: color }}>
                  {s.label}
                  <span style={{ ...styles.subTabCount, color: active ? "#FFFFFF" : color, opacity: count ? 1 : 0.35 }}>{count}</span>
                </button>
              );
            })}
          </nav>
        )}

        {isLocked ? (
        <section style={{ ...styles.panel, borderColor: activeTopColor, borderRadius: PERSON_KEYS.includes(topTab) ? "0 0 10px 10px" : styles.panel.borderRadius }}>
          <form onSubmit={submitUnlock} style={styles.lockForm}>
            <div style={styles.lockIcon}>🔒</div>
            <p style={styles.lockText}>このタブを見るにはパスワードを入力してください</p>
            <input type="password" inputMode="numeric" autoComplete="off" value={lockInput} autoFocus
              onChange={(e) => { setLockInput(e.target.value); setLockError(false); }}
              aria-label="パスワード" style={{ ...styles.lockInput, borderColor: lockError ? "#C0392B" : "#D8D8D8" }} />
            {lockError && <p style={styles.lockError}>パスワードが違います</p>}
            <button type="submit" style={{ ...styles.reloadBtn, padding: "6px 18px", fontSize: 13 }}>解除</button>
          </form>
        </section>
        ) : (
        <section style={{ ...styles.panel, borderColor: activeTopColor, borderRadius: PERSON_KEYS.includes(topTab) ? "0 0 10px 10px" : styles.panel.borderRadius }}>
          {showTaskSections && (
            <nav style={styles.viewSwitcher} role="tablist" aria-label="表示切替">
              {[{ k: "map", label: "マップ" }, { k: "freemap", label: "自由マップ" }, { k: "overview", label: "ロードマップ" }, { k: "today", label: "カレンダー" }, { k: "pj", label: "PJ" }].map((v) => (
                <button key={v.k} type="button" role="tab" aria-selected={mainView === v.k} onClick={() => setMainView(v.k)}
                  style={{ ...styles.viewSwitcherBtn, background: mainView === v.k ? activeTopColor : "transparent", color: mainView === v.k ? "#FFFFFF" : activeTopColor, borderColor: activeTopColor }}>
                  {v.label}
                </button>
              ))}
            </nav>
          )}
          {showTaskSections && (
            <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: 8 }}>
              <button type="button" onClick={() => setDashboardOpen(true)} style={styles.addBtn}>📊ダッシュボード</button>
            </div>
          )}
          {dashboardOpen && (
            <DashboardModal
              projects={visibleProjects}
              onClose={() => setDashboardOpen(false)}
              onToggleDone={toggleSubtaskDone}
              onMoveDate={setMoveDateModal}
              stamping={stamping}
              dayViewDate={dayViewDate}
              renderSendButton={renderSendToCalendarButton}
              workAdj={workAdj}
              onAddWorkAdj={addWorkAdj}
              onRemoveWorkAdj={removeWorkAdj}
              onUpdateSchedule={updateSubtaskSchedule}
            />
          )}
          {showTaskSections && mainView === "pj" && (
            <>
              {showWorkSummary && (
                <div style={styles.brainRow}>
                  <BrainBadge label="1日" ratio={dayBrainRatio} moyaCount={totalMoyamoyaCount} />
                  <BrainBadge label="今週" ratio={weekSummary.brainRatio} />
                  <BrainBadge label="来週" ratio={nextWeekSummary.ratio} />
                  <BrainBadge label="先週" ratio={lastWeekSummary.ratio} />
                </div>
              )}
              {showWorkSummary && projects !== null && renderPrioritySection({ key: "moyamoya", label: "もやもや", color: MOYAMOYA_COLOR, small: false, moyamoya: true, group: visibleProjects.filter((pp) => !pp.status && pp.moyamoya) })}

              {topTab === "総合" && (
                <>
                  <div style={styles.sectionTitleRow}>
                    <h3 style={styles.sectionTitleFlush}>カレンダー</h3>
                    <button type="button" onClick={() => setCalCollapsed((v) => !v)} style={styles.collapseBtnSm} aria-label={calCollapsed ? "カレンダーを展開する" : "カレンダーを折りたたむ"}>
                      {calCollapsed ? "▸" : "▾"}
                    </button>
                  </div>
                  {!calCollapsed && (
                    <div style={styles.calWrap}>
                      <div style={styles.calToolbar}>
                        <div style={styles.granularityGroup}>
                          {[{ key: "month", label: "月" }, { key: "week", label: "週" }, { key: "weekday", label: "平日" }, { key: "weekend", label: "休日" }, { key: "day", label: "日" }].map((g) => (
                            <button
                              key={g.key}
                              type="button"
                              onClick={() => setCalGranularity(g.key)}
                              style={{ ...styles.granularityBtn, background: calGranularity === g.key ? "#2C3645" : "transparent", color: calGranularity === g.key ? "#FFFFFF" : "#2C3645" }}
                            >
                              {g.label}
                            </button>
                          ))}
                        </div>
                        <div style={styles.calNavGroup}>
                          <button type="button" onClick={() => calShift(-1)} aria-label="前へ" style={styles.calNavBtn}>◀</button>
                          <span style={styles.calNavLabel}>{calLabel}</span>
                          <button type="button" onClick={() => calShift(1)} aria-label="次へ" style={styles.calNavBtn}>▶</button>
                          <button type="button" onClick={calGoToday} style={styles.inlineAddBtn}>今日</button>
                          <button type="button" onClick={() => handleLoad()} disabled={saveState === "loading"} aria-label="カレンダーを更新" style={styles.calNavBtn}>
                            <span className={saveState === "loading" ? "spin-loading" : ""} style={{ display: "inline-block" }}>🔄</span>
                          </button>
                        </div>
                      </div>
                      <div style={styles.calLegend}>
                        {TOP_TABS.filter((c) => c.key !== "総合").map((c) => {
                          const hidden = calHiddenOwners.has(c.key);
                          return (
                            <button type="button" key={c.key} onClick={() => toggleCalOwner(c.key)} style={{ ...styles.calLegendItem, opacity: hidden ? 0.4 : 1 }}>
                              <span style={{ ...styles.calMonthDot, background: c.color }} />
                              {c.label}
                            </button>
                          );
                        })}
                      </div>
                      {calGranularity === "month" && (
                        <CalendarMonthView monthDateStr={calDate} tasksByDate={calVisibleTasksByDate} todayStr={todayStr} ownerColorOf={ownerColorOf} onSelectDay={calSelectDay} />
                      )}
                      {calGranularity === "week" && (
                        <CalendarTimeGrid dates={calWeekDates} tasksByDate={calVisibleTasksByDate} todayStr={todayStr} ownerColorOf={ownerColorOf} onOpenSubtask={(pjId, taskId, subId) => setCalSubtaskModal({ pjId, taskId, subId })} onSelectDay={calSelectDay} />
                      )}
                      {calGranularity === "weekday" && (
                        <CalendarTimeGrid dates={calWeekdayDates} tasksByDate={calVisibleTasksByDate} todayStr={todayStr} ownerColorOf={ownerColorOf} onOpenSubtask={(pjId, taskId, subId) => setCalSubtaskModal({ pjId, taskId, subId })} onSelectDay={calSelectDay} />
                      )}
                      {calGranularity === "weekend" && (
                        <CalendarTimeGrid dates={calWeekendDates} tasksByDate={calVisibleTasksByDate} todayStr={todayStr} ownerColorOf={ownerColorOf} onOpenSubtask={(pjId, taskId, subId) => setCalSubtaskModal({ pjId, taskId, subId })} onSelectDay={calSelectDay} />
                      )}
                      {calGranularity === "day" && (
                        <CalendarTimeGrid dates={[calDate]} tasksByDate={calVisibleTasksByDate} todayStr={todayStr} ownerColorOf={ownerColorOf} onOpenSubtask={(pjId, taskId, subId) => setCalSubtaskModal({ pjId, taskId, subId })} onSelectDay={calSelectDay} />
                      )}
                    </div>
                  )}
                </>
              )}

              <div style={styles.sectionTitleRow}>
                <h3 style={{ ...styles.sectionTitleFlush, fontWeight: 900 }}>1日のタスク</h3>
                <input type="date" value={dayViewDate} onChange={(e) => setDayViewDate(e.target.value)} style={styles.scheduleEditInput} aria-label="表示する日付" />
              </div>
              <div style={styles.workSummaryBar}>
                {showWorkSummary && <span style={styles.workSummaryItem}>業務時間 8時間</span>}
                <span style={styles.workSummaryItem}>
                  想定時間計 {totalEstMin ? formatDuration(totalEstMin) : "0分"}
                  {showWorkSummary && estWarnLevel && <span style={{ ...styles.workWarnIcon, color: estWarnLevel === "red" ? "#F39800" : "#2C3645" }}>⚠</span>}
                </span>
                <span style={styles.workSummaryItem}>実績計 {totalActualMin ? formatDuration(totalActualMin) : "0分"}</span>
              </div>
              {visibleDayTasks.length === 0 ? (
                <p style={styles.emptySmall}>この日の予定日が入ってるサブタスクはない。</p>
              ) : (
                <ul style={styles.todayList}>
                  {visibleDayTasks.map(({ pjId, pjName, taskId, taskName, sub: s }) => (
                    <li key={s.id} style={styles.calendarCard} className="row-in">
                      <div className="day-pc-row">
                        <div style={styles.calendarLine1}>
                          <button onClick={() => toggleSubtaskDone(pjId, taskId, s.id)} aria-label={s.done ? "未完了に戻す" : "完了にする"} style={styles.stampWrap}>
                            {s.done ? <span style={styles.hankoStamp} className={stamping === s.id ? "hanko-pop" : ""}>済</span> : <span style={styles.hankoEmpty} />}
                          </button>
                          <TimeDropdown value={s.startTime || ""} onChange={(v) => updateSubtaskSchedule(pjId, taskId, s.id, "startTime", v)} style={{ width: 54 }} />
                          <span style={{ ...styles.calTimeCol, width: 40 }}>{addMinutesToTime(s.startTime, s.estimatedMinutes) || "―"}</span>
                          <input
                            type="text"
                            value={s.text}
                            onChange={(e) => updateSubtaskText(pjId, taskId, s.id, e.target.value)}
                            aria-label="サブタスク名を編集"
                            style={{ ...styles.calSubCol, border: "none", background: "transparent", fontFamily: "inherit", padding: 0, textDecoration: s.done ? "line-through" : "none", color: s.done ? "#9B9B9B" : "#2C3645" }}
                          />
                          {s.repeatWeekday != null && <span title={repeatWeekdayTitle(s.repeatWeekday)} style={styles.calEstTag}>🔁{repeatWeekdayShortLabel(s.repeatWeekday)}</span>}
                        </div>
                        <div style={styles.calendarLine2}>
                          <span style={styles.calendarLine2Label}>想定</span>
                          <select value={s.estimatedMinutes || ""} onChange={(e) => updateSubtaskSchedule(pjId, taskId, s.id, "estimatedMinutes", e.target.value ? Number(e.target.value) : "")} style={{ ...styles.scheduleEditInput, width: 64 }}>
                            <option value="">―</option>
                            {MINUTE_OPTIONS.map((m) => <option key={m} value={m}>{formatDuration(m)}</option>)}
                          </select>
                          <span style={styles.calendarLine2Label}>実績</span>
                          <select value={s.actualMinutes || ""} onChange={(e) => updateSubtaskSchedule(pjId, taskId, s.id, "actualMinutes", e.target.value ? Number(e.target.value) : "")} style={{ ...styles.scheduleEditInput, width: 64 }}>
                            <option value="">―</option>
                            {MINUTE_OPTIONS.map((m) => <option key={m} value={m}>{formatDuration(m)}</option>)}
                          </select>
                          {renderStopwatchControl(pjId, taskId, s.id)}
                          <button type="button" onClick={() => openStepsModal(pjId, taskId, s.id)} aria-label="ステップを開く" style={styles.inlineAddBtn}>☑ステップ</button>
                          <button type="button" onClick={() => setMoveDateModal({ pjId, taskId, subId: s.id, date: s.scheduledDate || dayViewDate, time: s.startTime || "" })} aria-label="予定日を変更" style={styles.inlineAddBtn}>📅変更</button>
                          <button type="button" onClick={() => setCopyDateModal({ pjId, taskId, subId: s.id, date: dayViewDate, text: s.text })} aria-label="サブタスクをコピー" style={styles.inlineAddBtn}>📋コピー</button>
                          <button type="button" onClick={() => skipSubtask(pjId, taskId, s.id)}
                            title={s.repeatWeekday != null ? "次回発生日へ先送り" : "翌日へ先送り"}
                            aria-label="先送り" style={styles.inlineAddBtn}>⏭先送り</button>
                          {!!s.skipCount && <span style={styles.skipBadge} title={`先送り${s.skipCount}回`}>⏭×{s.skipCount}</span>}
                          {renderSendToCalendarButton(s)}
                          <span style={styles.calPjCol} title={pjName}>{pjName}</span>
                          <span style={styles.calTaskCol} title={taskName}>{taskName}</span>
                        </div>
                      </div>
                      <div className="day-mobile-row">
                        <div style={styles.calendarLine1}>
                          <TimeDropdown value={s.startTime || ""} onChange={(v) => updateSubtaskSchedule(pjId, taskId, s.id, "startTime", v)} style={{ width: 54 }} />
                          <span style={{ ...styles.calTimeCol, width: 40 }}>{addMinutesToTime(s.startTime, s.estimatedMinutes) || "―"}</span>
                          <button type="button" onClick={() => setMoveDateModal({ pjId, taskId, subId: s.id, date: s.scheduledDate || dayViewDate, time: s.startTime || "" })} aria-label="予定日を変更" style={{ ...styles.inlineAddBtn, borderWidth: 0.5 }}>📅変更</button>
                          <button type="button" onClick={() => setCopyDateModal({ pjId, taskId, subId: s.id, date: dayViewDate, text: s.text })} aria-label="サブタスクをコピー" style={{ ...styles.inlineAddBtn, borderWidth: 0.5 }}>📋コピー</button>
                          <button type="button" onClick={() => skipSubtask(pjId, taskId, s.id)}
                            title={s.repeatWeekday != null ? "次回発生日へ先送り" : "翌日へ先送り"}
                            aria-label="先送り" style={{ ...styles.inlineAddBtn, borderWidth: 0.5 }}>⏭先送り</button>
                          {!!s.skipCount && <span style={styles.skipBadge} title={`先送り${s.skipCount}回`}>⏭×{s.skipCount}</span>}
                        </div>
                        <div style={styles.calendarLine1}>
                          <button onClick={() => toggleSubtaskDone(pjId, taskId, s.id)} aria-label={s.done ? "未完了に戻す" : "完了にする"} style={styles.stampWrap}>
                            {s.done ? <span style={styles.hankoStamp} className={stamping === s.id ? "hanko-pop" : ""}>済</span> : <span style={styles.hankoEmpty} />}
                          </button>
                          <input
                            type="text"
                            value={s.text}
                            onChange={(e) => updateSubtaskText(pjId, taskId, s.id, e.target.value)}
                            aria-label="サブタスク名を編集"
                            style={{ ...styles.calSubCol, border: "none", background: "transparent", fontFamily: "inherit", padding: 0, fontWeight: 700, textDecoration: s.done ? "line-through" : "none", color: s.done ? "#9B9B9B" : "#2C3645" }}
                          />
                          {s.repeatWeekday != null && <span title={repeatWeekdayTitle(s.repeatWeekday)} style={styles.calEstTag}>🔁{repeatWeekdayShortLabel(s.repeatWeekday)}</span>}
                        </div>
                        <div style={styles.calendarLine2}>
                          <span style={styles.calendarLine2Label}>想定</span>
                          <select value={s.estimatedMinutes || ""} onChange={(e) => updateSubtaskSchedule(pjId, taskId, s.id, "estimatedMinutes", e.target.value ? Number(e.target.value) : "")} style={{ ...styles.scheduleEditInput, width: 64 }}>
                            <option value="">―</option>
                            {MINUTE_OPTIONS.map((m) => <option key={m} value={m}>{formatDuration(m)}</option>)}
                          </select>
                          <span style={styles.calendarLine2Label}>実績</span>
                          <select value={s.actualMinutes || ""} onChange={(e) => updateSubtaskSchedule(pjId, taskId, s.id, "actualMinutes", e.target.value ? Number(e.target.value) : "")} style={{ ...styles.scheduleEditInput, width: 64 }}>
                            <option value="">―</option>
                            {MINUTE_OPTIONS.map((m) => <option key={m} value={m}>{formatDuration(m)}</option>)}
                          </select>
                          {renderStopwatchControl(pjId, taskId, s.id)}
                          <button type="button" onClick={() => openStepsModal(pjId, taskId, s.id)} aria-label="ステップを開く" style={styles.inlineAddBtn}>☑ステップ</button>
                          {renderSendToCalendarButton(s)}
                          <span style={styles.calPjCol} title={pjName}>{pjName}</span>
                          <span style={styles.calTaskCol} title={taskName}>{taskName}</span>
                        </div>
                      </div>
                    </li>
                  ))}
                </ul>
              )}

              <div style={styles.sectionTitleRow}>
                <h3 style={{ ...styles.sectionTitleFlush, fontWeight: 900 }}>残タスク</h3>
                <button type="button" onClick={() => setOverdueCollapsed((v) => !v)} style={styles.collapseBtnSm} aria-label={overdueCollapsed ? "詳細を展開する" : "詳細を折りたたむ"}>
                  {overdueCollapsed ? "▸" : "▾"}
                </button>
              </div>

              {!overdueCollapsed && (
                <DateGroupedTaskList
                  dates={overdueDates}
                  tasks={overdueTasks}
                  openDates={overdueOpenDates}
                  onToggleDate={toggleOverdueDate}
                  onToggleDone={toggleSubtaskDone}
                  onMoveDate={setMoveDateModal}
                  stamping={stamping}
                  dayViewDate={dayViewDate}
                  emptyMessage="予定日が過去で残っているタスクはない。"
                  onSkip={skipSubtask}
                  onUpdateSchedule={updateSubtaskSchedule}
                  showActual
                />
              )}

              <div style={styles.sectionTitleRow}>
                <h3 style={{ ...styles.sectionTitleFlush, fontWeight: 900 }}>日次未設定タスク一覧</h3>
                <button type="button" onClick={() => setUnscheduledCollapsed((v) => !v)} style={styles.collapseBtnSm} aria-label={unscheduledCollapsed ? "詳細を展開する" : "詳細を折りたたむ"}>
                  {unscheduledCollapsed ? "▸" : "▾"}
                </button>
              </div>

              {!unscheduledCollapsed && (
                unscheduledTasks.length === 0 ? (
                  <p style={styles.emptySmall}>予定日が未設定のタスクはない。</p>
                ) : (
                  <ul style={styles.todayList}>
                    {unscheduledTasks.map(({ pjId, pjName, taskId, taskName, sub: s }) => (
                      <li key={s.id} style={styles.calendarCard} className="row-in">
                        <div style={styles.calendarLine1}>
                          <button onClick={() => toggleSubtaskDone(pjId, taskId, s.id)} aria-label={s.done ? "未完了に戻す" : "完了にする"} style={styles.stampWrap}>
                            {s.done ? <span style={styles.hankoStamp} className={stamping === s.id ? "hanko-pop" : ""}>済</span> : <span style={styles.hankoEmpty} />}
                          </button>
                          <input
                            type="text"
                            value={s.text}
                            onChange={(e) => updateSubtaskText(pjId, taskId, s.id, e.target.value)}
                            aria-label="サブタスク名を編集"
                            style={{ ...styles.calSubCol, border: "none", background: "transparent", fontFamily: "inherit", padding: 0, textDecoration: s.done ? "line-through" : "none", color: s.done ? "#9B9B9B" : "#2C3645" }}
                          />
                        </div>
                        <div style={styles.calendarLine2}>
                          <span style={styles.calendarLine2Label}>想定</span>
                          <select value={s.estimatedMinutes || ""} onChange={(e) => updateSubtaskSchedule(pjId, taskId, s.id, "estimatedMinutes", e.target.value ? Number(e.target.value) : "")} style={{ ...styles.scheduleEditInput, width: 64 }}>
                            <option value="">―</option>
                            {MINUTE_OPTIONS.map((m) => <option key={m} value={m}>{formatDuration(m)}</option>)}
                          </select>
                          <span style={styles.calendarLine2Label}>実績</span>
                          <select value={s.actualMinutes || ""} onChange={(e) => updateSubtaskSchedule(pjId, taskId, s.id, "actualMinutes", e.target.value ? Number(e.target.value) : "")} style={{ ...styles.scheduleEditInput, width: 64 }}>
                            <option value="">―</option>
                            {MINUTE_OPTIONS.map((m) => <option key={m} value={m}>{formatDuration(m)}</option>)}
                          </select>
                          {renderStopwatchControl(pjId, taskId, s.id)}
                          <button type="button" onClick={() => openStepsModal(pjId, taskId, s.id)} aria-label="ステップを開く" style={styles.inlineAddBtn}>☑ステップ</button>
                          <button type="button" onClick={() => setMoveDateModal({ pjId, taskId, subId: s.id, date: s.scheduledDate || dayViewDate, time: s.startTime || "" })} aria-label="予定日を設定" style={styles.inlineAddBtn}>📅設定</button>
                          <button type="button" onClick={() => setCopyDateModal({ pjId, taskId, subId: s.id, date: dayViewDate, text: s.text })} aria-label="サブタスクをコピー" style={styles.inlineAddBtn}>📋コピー</button>
                          <span style={styles.calPjCol} title={pjName}>{pjName}</span>
                          <span style={styles.calTaskCol} title={taskName}>{taskName}</span>
                        </div>
                      </li>
                    ))}
                  </ul>
                )
              )}

            </>
          )}

          {showTaskSections && mainView === "today" && showWorkSummary && (
            <div style={styles.brainRow}>
              <BrainBadge label="1日" ratio={dayBrainRatio} moyaCount={totalMoyamoyaCount} />
              <BrainBadge label="今週" ratio={weekSummary.brainRatio} />
              <BrainBadge label="来週" ratio={nextWeekSummary.ratio} />
              <BrainBadge label="先週" ratio={lastWeekSummary.ratio} />
            </div>
          )}
          {showTaskSections && mainView === "today" && (
            <PlannerView
              projects={visibleProjects}
              todayStr={todayStr}
              ownerColorOf={ownerColorOf}
              onUpdateFields={updateSubtaskFields}
              onOpenSub={(pjId, taskId, subId) => setCalSubtaskModal({ pjId, taskId, subId })}
              onToggleDone={toggleSubtaskDone}
              assignees={showWorkSummary ? assignees : undefined}
              outlook={showWorkSummary && outlook.status ? outlook : undefined}
              onLinkOutlook={(ev) => {
                // 前回選んだPJ・タスクがこのタブにまだあれば、それを最初から選んでおく
                const last = lastOlLinkRef.current;
                const p = visibleProjects.find((x) => x.id === last.pjId && !x.status);
                const t = p && p.tasks.find((x) => x.id === last.taskId);
                setOlLinkModal({ ev, pjId: p ? p.id : "", taskId: t ? t.id : "" });
              }}
              onCreateAt={(date, start, who) => {
                const last = lastOlLinkRef.current;
                const p = visibleProjects.find((x) => x.id === last.pjId && !x.status);
                const t = p && p.tasks.find((x) => x.id === last.taskId);
                // 担当: カレンダーで担当者を選んでいればその人、そうでなければログインしている人
                const me = who || viewerName;
                setCalNewModal({ date, start, dur: 60, title: "", pjId: p ? p.id : "", taskId: t ? t.id : "", assignees: me ? [me] : [] });
              }}
              extra={(
                <section style={styles.todayView}>
                  <div style={styles.sectionTitleRow}>
                    <h3 style={{ ...styles.sectionTitleFlush, fontWeight: 900 }}>インボックス</h3>
                    <span style={styles.todayCountTag}>{inbox.length}</span>
                  </div>
                  <form onSubmit={addInboxItem} style={styles.inboxForm}>
                    <input type="text" value={inboxText} onChange={(e) => setInboxText(e.target.value)} placeholder="思いついたことを1行で…（あとで仕分け）" style={styles.moyamoyaInput} aria-label="インボックスに追加" />
                    <button type="submit" style={styles.moyamoyaAddBtn}>＋</button>
                  </form>
                  {inbox.length > 0 && (
                    <ul style={styles.todayList}>
                      {inbox.map((n) => (
                        <li key={n.id} style={styles.moyamoyaNoteRow}>
                          <input type="text" value={n.text} onChange={(e) => updateInboxItem(n.id, e.target.value)} style={styles.moyamoyaInput} aria-label="インボックスを編集" />
                          <button type="button" onClick={() => removeInboxItem(n.id)} aria-label="削除" style={styles.deleteBtn}>×</button>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              )}
            />
          )}

          {showTaskSections && mainView === "overview" && (
            <>
              <div style={styles.sectionTitleRow}>
                <h3 style={{ ...styles.sectionTitleFlush, fontWeight: 900 }}>ロードマップ（月×PJ）</h3>
              </div>
              <p style={styles.ganttHint}>矢羽根＝タスク(開始日〜終了日)。矢羽根を押すとタスク編集、端をつまむと日程変更・真ん中で移動。PJ名を押すとPJ詳細、▸サブでサブタスク、＋でタスク追加。</p>
              <RoadmapView projects={visibleProjects.filter((p) => !p.status)} themes={visibleThemes} onOpenPJ={setPjDetailModal} onMovePJ={movePJTo} onMoveTheme={moveThemeTo} sections={viewGroups} onUpdateTaskDates={updateTaskDates} onOpenSub={(pjId, taskId, subId) => setCalSubtaskModal({ pjId, taskId, subId })} onOpenTask={(pjId, taskId) => setTaskEditModal({ pjId, taskId })} onAddTask={(pjId) => { const p = projects.find((pp) => pp.id === pjId); if (p) openAddTaskModal(p.id, pjLabel(p)); }} />
            </>
          )}

          {showTaskSections && mainView === "map" && (
            <MindMapView
              defaultAssignee={viewerName}
              rootLabel={topTab === "総合" ? "総合" : topTab === "家族" ? "家族" : subTab === "総合" ? topTab : `${topTab}・${SUB_TABS.find((s) => s.key === subTab)?.label || subTab}`}
              projects={visibleProjects.filter((p) => !p.status)}
              themes={visibleThemes}
              allProjects={projects || []}
              allThemes={themes}
              scope={{ owner: effectiveOwner, subcategory: ownerHasSub ? addSub : null }}
              setProjects={setProjects}
              setThemes={setThemes}
              onOpenPJ={setPjDetailModal}
              onToggleSub={toggleSubtaskDone}
              onOpenSub={(pjId, taskId, subId) => setCalSubtaskModal({ pjId, taskId, subId })}
              onOpenTask={(pjId, taskId) => setTaskEditModal({ pjId, taskId })}
              addPJRequest={mapAddPJRequest}
              groups={viewGroups}
              onAddPJRequestDone={() => setMapAddPJRequest(null)}
            />
          )}

          {showTaskSections && mainView === "freemap" && (
            <FreeMapView
              maps={visibleFreeMaps}
              tabKey={`${topTab}/${subTab}`}
              scope={{ owner: effectiveOwner, subcategory: ownerHasSub ? addSub : null }}
              projects={projects || []}
              tabProjects={visibleProjects.filter((p) => !p.status)}
              todayStr={todayStr}
              onUpsert={upsertFreeMap}
              onDelete={removeFreeMap}
              saveState={freeMapSave}
              onRetrySave={retryFreeMaps}
              onOpenPJ={setPjDetailModal}
              onOpenTask={(pjId, taskId) => setTaskEditModal({ pjId, taskId })}
              onOpenSub={(pjId, taskId, subId) => setCalSubtaskModal({ pjId, taskId, subId })}
            />
          )}

          {showTaskSections && mainView === "pj" && <h3 style={{ ...styles.sectionTitle, fontWeight: 900 }}>タスク一覧</h3>}

          {pjDetailModal && (() => {
            const p = (projects || []).find((pp) => pp.id === pjDetailModal);
            if (!p) return null;
            return <PJDetailModal key={p.id} project={p} onUpdateNote={updatePJNote} onUpdateName={updatePJName} onUpdateStatus={updatePJStatus} onUpdatePriority={updatePJPriority} onUpdateSubcategory={updatePJSubcategory} onToggleMoyamoya={togglePJMoyamoya}
              onRemove={removePJ} onOpenTask={(pjId, taskId) => setTaskEditModal({ pjId, taskId })} onOpenSub={(pjId, taskId, subId) => setCalSubtaskModal({ pjId, taskId, subId })}
              onClose={() => setPjDetailModal(null)} onAddTask={openAddTaskModal} onAddSubtask={openAddSubtaskModal} themes={themes} assignees={assignees} onEditAssignees={() => setAssigneeListOpen(true)} onUpdateTaskAssignees={updateTaskAssignees} onUpdateSubtaskAssignees={(pjId, taskId, subId, v) => updateSubtaskSchedule(pjId, taskId, subId, "assignees", v)} />;
          })()}

          {taskEditModal && (() => {
            // PJ変更でpjIdが変わっても追従できるよう、taskIdで全PJから引き直す
            const p = (projects || []).find((pp) => pp.tasks.some((tt) => tt.id === taskEditModal.taskId));
            const t = p?.tasks.find((tt) => tt.id === taskEditModal.taskId);
            if (!t) return null;
            const pjId = p.id;
            const { done: td, total: tt } = taskProgress(t);
            const close = () => setTaskEditModal(null);
            return (
              <div style={styles.modalOverlay} onClick={close}>
                <div style={{ ...styles.modalBox, maxWidth: 760, padding: 26 }} className="tm-edit-modal" onClick={(e) => e.stopPropagation()}>
                  <div style={styles.modalHeader}>
                    <h3 style={styles.modalTitle}>タスクを編集</h3>
                    <button type="button" onClick={close} aria-label="閉じる" style={styles.modalCloseBtn}>×</button>
                  </div>
                  <p style={styles.modalContext}>{pjLabel(p)}</p>
                  <div style={{ ...styles.calendarLine1, marginBottom: 10 }}>
                    <button onClick={() => toggleTaskDone(pjId, t.id)} aria-label={t.done ? "未完了に戻す" : "完了にする"} style={styles.stampWrap}>
                      {t.done ? <span style={styles.hankoStamp} className={stamping === t.id ? "hanko-pop" : ""}>済</span> : <span style={styles.hankoEmpty} />}
                    </button>
                    <input
                      type="text"
                      value={t.name}
                      onChange={(e) => updateTaskName(pjId, t.id, e.target.value)}
                      aria-label="タスク名を編集"
                      style={{ ...styles.calSubCol, border: "1.5px solid #E5E5E5", borderRadius: 5, padding: "3px 6px", fontFamily: "inherit", textDecoration: t.done ? "line-through" : "none", color: t.done ? "#9B9B9B" : "#2C3645" }}
                    />
                    <span style={styles.progressTagSm}>{td}/{tt}</span>
                  </div>
                  <div style={styles.scheduleEditRow}>
                    <label style={styles.scheduleEditField}>
                      <span style={styles.scheduleEditLabel}>開始日</span>
                      <input type="date" value={t.startDate || ""} onChange={(e) => updateTaskDate(pjId, t.id, "startDate", e.target.value)} max={t.endDate || undefined} style={styles.scheduleEditInput} />
                    </label>
                    <label style={styles.scheduleEditField}>
                      <span style={styles.scheduleEditLabel}>終了日</span>
                      <input type="date" value={t.endDate || ""} onChange={(e) => updateTaskDate(pjId, t.id, "endDate", e.target.value)} min={t.startDate || undefined} style={styles.scheduleEditInput} />
                    </label>
                    <label style={styles.scheduleEditField}>
                      <span style={styles.scheduleEditLabel}>想定(分)</span>
                      <input type="number" min="0" step="15" value={t.estimatedMinutes ?? ""} onChange={(e) => updateTaskEstimatedMinutes(pjId, t.id, e.target.value)}
                        placeholder={taskEstimatedSubtotal(t) ? String(taskEstimatedSubtotal(t)) : "―"} style={{ ...styles.scheduleEditInput, width: 64 }} />
                    </label>
                    {isWorkPJ(p) && (
                      <label style={styles.scheduleEditField}>
                        <span style={styles.scheduleEditLabel}>担当</span>
                        <AssigneePicker value={t.assignees} assignees={assignees} onChange={(v) => updateTaskAssignees(pjId, t.id, v)} onEditList={editAssignees} style={styles.scheduleEditInput} />
                      </label>
                    )}
                    <label style={styles.scheduleEditField}>
                      <span style={styles.scheduleEditLabel}>PJ</span>
                      <select value={pjId} onChange={(e) => moveTask(pjId, t.id, e.target.value)} style={styles.moveSelect}>
                        {projects.map((pp) => <option key={pp.id} value={pp.id}>{pjLabel(pp)}</option>)}
                      </select>
                    </label>
                  </div>
                  <div style={{ ...styles.sectionTitleRow, marginTop: 12 }}>
                    <h4 style={styles.sectionTitleFlush}>サブタスク</h4>
                    <div style={{ display: "flex", gap: 6 }}>
                      {t.subtasks.some((s) => s.done) && (
                        <button type="button" onClick={toggleShowDoneSubs} aria-pressed={!showDoneSubs}
                          title={showDoneSubs ? "完了済みのサブタスクを隠す" : "完了済みのサブタスクを表示"}
                          style={{ ...styles.inlineAddBtn, fontSize: 16, lineHeight: 1, padding: "3px 8px", display: "inline-flex", alignItems: "center", gap: 3, background: showDoneSubs ? undefined : "#FFF1E0", borderColor: showDoneSubs ? undefined : "#EE8A12" }}>
                          🙈{!showDoneSubs && <span style={{ fontSize: 11, fontWeight: 700, color: "#B5650A" }}>{t.subtasks.filter((s) => s.done).length}</span>}
                        </button>
                      )}
                      <button type="button" onClick={() => openAddSubtaskModal(pjId, t.id, pjLabel(p), t.name)} style={styles.inlineAddBtn}>＋サブ</button>
                    </div>
                  </div>
                  <ul style={styles.detailTaskList} ref={subListRef}>
                    {t.subtasks.length === 0 && <li style={styles.emptySmall}>サブタスクなし</li>}
                    {t.subtasks.length > 0 && !showDoneSubs && t.subtasks.every((s) => s.done) && <li style={styles.emptySmall}>未完了のサブタスクなし</li>}
                    {(showDoneSubs ? t.subtasks : t.subtasks.filter((s) => !s.done)).map((s) => (
                      <li key={s.id} data-sub={s.id} style={{
                        ...styles.calendarLine1, marginBottom: 4,
                        opacity: subDrag?.id === s.id ? 0.45 : 1,
                        boxShadow: subDrag && subDrag.overId === s.id && subDrag.id !== s.id ? (subDrag.after ? "0 3px 0 #2C3645" : "0 -3px 0 #2C3645") : "none",
                      }}>
                        <span onPointerDown={(e) => onSubGripDown(e, s.id)} onPointerMove={onSubGripMove} onPointerUp={() => onSubGripUp(pjId, t.id)} onPointerCancel={() => onSubGripUp(pjId, t.id)}
                          title="ドラッグで並び替え" aria-label="ドラッグで並び替え"
                          style={{ cursor: subDrag?.id === s.id ? "grabbing" : "grab", touchAction: "none", userSelect: "none", color: "#A3ADB7", fontSize: 13, letterSpacing: -3, padding: "6px 6px 6px 0", flex: "none" }}>⋮⋮</span>
                        <button onClick={() => toggleSubtaskDone(pjId, t.id, s.id)} aria-label={s.done ? "未完了に戻す" : "完了にする"} style={styles.stampWrap}>
                          {s.done ? <span style={styles.hankoStamp} className={stamping === s.id ? "hanko-pop" : ""}>済</span> : <span style={styles.hankoEmpty} />}
                        </button>
                        <button type="button" onClick={() => setCalSubtaskModal({ pjId, taskId: t.id, subId: s.id })} style={{ ...styles.taskEditSubBtn, textDecoration: s.done ? "line-through" : "none", color: s.done ? "#9B9B9B" : "#2C3645" }} title="サブタスクを編集">
                          {s.text}{s.scheduledDate ? `　${formatDate(s.scheduledDate)}` : ""}
                        </button>
                      </li>
                    ))}
                  </ul>
                  <div style={{ ...styles.modalActions, justifyContent: "space-between" }}>
                    <button type="button" onClick={() => removeTask(pjId, t.id)} style={styles.inlineAddBtn}>タスクを削除</button>
                    <button type="button" onClick={close} style={styles.addBtn}>閉じる</button>
                  </div>
                </div>
              </div>
            );
          })()}

          {(() => {
            const modalTargetTask = addLevel === "subtask" ? (projects || []).find((pp) => pp.id === addPJId)?.tasks.find((tt) => tt.id === addTaskId) : null;
            return addModalOpen && (
            <div style={styles.modalOverlay} onClick={() => setAddModalOpen(false)}>
              <div style={styles.modalBox} onClick={(e) => e.stopPropagation()}>
                <div style={styles.modalHeader}>
                  <h3 style={styles.modalTitle}>
                    {addLevel === "pj" ? "PJを追加" : addLevel === "task" ? "タスクを追加" : "サブタスクを追加"}
                  </h3>
                  <button type="button" onClick={() => setAddModalOpen(false)} aria-label="閉じる" style={styles.modalCloseBtn}>×</button>
                </div>
                {addLevel !== "pj" && (
                  <p style={styles.modalContext}>
                    {addLevel === "task" ? `PJ: ${modalPJName}` : `PJ: ${modalPJName} ／ タスク: ${modalTaskName}`}
                  </p>
                )}
                <form onSubmit={addItem}>
                  <div style={styles.formRow}>
                    {addLevel === "pj" && topTab === "総合" && (
                      <select value={addOwner} onChange={(e) => setAddOwner(e.target.value)} style={styles.select}>
                        {TOP_TABS.filter((c) => c.key !== "総合").map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
                      </select>
                    )}
                    {addLevel === "pj" && ownerHasSub && (
                      <select value={addSub} onChange={(e) => setAddSub(e.target.value)} style={styles.select}>
                        {REAL_SUBS.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
                      </select>
                    )}
                  </div>
                  <div style={styles.inputRow}>
                    <input ref={inputRef} autoFocus value={addText} onChange={(e) => setAddText(e.target.value)}
                      placeholder={addLevel === "pj" ? "新しいPJ名…" : addLevel === "task" ? "新しいタスク名…" : "新しいサブタスク…"}
                      style={styles.input} />
                    {addLevel === "pj" && (
                      <div style={styles.priorityGroup}>
                        {PJ_PRIORITIES.map((p) => (
                          <button type="button" key={p.v} onClick={() => setAddPJPriority(p.v)}
                            style={{ ...styles.priorityBtn, background: addPJPriority === p.v ? p.color : "transparent", color: addPJPriority === p.v ? "#FFFFFF" : p.color, borderColor: p.color }}>
                            {p.label}
                          </button>
                        ))}
                      </div>
                    )}
                    {addLevel === "subtask" && (
                      <div style={styles.priorityGroup}>
                        {PRIORITIES.map((p) => (
                          <button type="button" key={p.v} onClick={() => setAddPriority(p.v)}
                            style={{ ...styles.priorityBtn, background: addPriority === p.v ? p.color : "transparent", color: addPriority === p.v ? "#FFFFFF" : p.color, borderColor: p.color }}>
                            {p.label}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  {addLevel === "task" && (
                    <div style={styles.scheduleRow}>
                      <label style={styles.scheduleField}>
                        <span style={styles.scheduleLabel}>開始日</span>
                        <input type="date" value={addTaskStartDate} onChange={(e) => setAddTaskStartDate(e.target.value)} max={addTaskEndDate || undefined} style={styles.scheduleInput} />
                      </label>
                      <label style={styles.scheduleField}>
                        <span style={styles.scheduleLabel}>終了日</span>
                        <input type="date" value={addTaskEndDate} onChange={(e) => setAddTaskEndDate(e.target.value)} min={addTaskStartDate || undefined} style={styles.scheduleInput} />
                      </label>
                    </div>
                  )}
                  {addLevel === "subtask" && (
                    <div style={styles.scheduleRow}>
                      <label style={styles.scheduleField}>
                        <span style={styles.scheduleLabel}>予定日</span>
                        <input type="date" value={addDate} onChange={(e) => setAddDate(e.target.value)}
                          min={modalTargetTask?.startDate || undefined} max={modalTargetTask?.endDate || undefined}
                          style={styles.scheduleInput} />
                      </label>
                      <label style={styles.scheduleField}>
                        <span style={styles.scheduleLabel}>開始</span>
                        <TimeDropdown value={addStartTime} onChange={setAddStartTime} style={styles.scheduleInput} />
                      </label>
                      <label style={styles.scheduleField}>
                        <span style={styles.scheduleLabel}>想定(分)</span>
                        <select value={addEstMinutes} onChange={(e) => setAddEstMinutes(e.target.value)} style={{ ...styles.scheduleInput, width: 72 }}>
                          <option value="">―</option>
                          {MINUTE_OPTIONS.map((m) => <option key={m} value={m}>{formatDuration(m)}</option>)}
                        </select>
                      </label>
                    </div>
                  )}
                  <div style={styles.modalActions}>
                    <button type="submit" style={styles.addBtn}>記す</button>
                  </div>
                </form>
              </div>
            </div>
            );
          })()}

          {stepsModalTarget && (() => {
            const p = (projects || []).find((pp) => pp.id === stepsModalTarget.pjId);
            const t = p?.tasks.find((tt) => tt.id === stepsModalTarget.taskId);
            const s = t?.subtasks.find((ss) => ss.id === stepsModalTarget.subId);
            if (!s) return null;
            return (
              <div style={{ ...styles.modalOverlay, zIndex: 65 }} onClick={closeStepsModal}>
                <div style={styles.modalBox} onClick={(e) => e.stopPropagation()}>
                  <div style={styles.modalHeader}>
                    <h3 style={styles.modalTitle}>ステップ</h3>
                    <button type="button" onClick={closeStepsModal} aria-label="閉じる" style={styles.modalCloseBtn}>×</button>
                  </div>
                  <p style={styles.modalContext}>{s.text}</p>
                  <ul style={styles.stepList}>
                    {(s.steps || []).length === 0 && <li style={styles.emptySmall}>ステップなし</li>}
                    {(s.steps || []).map((st) => (
                      <li key={st.id} style={styles.stepRow}>
                        <button onClick={() => toggleStepDone(p.id, t.id, s.id, st.id)} aria-label={st.done ? "未完了に戻す" : "完了にする"} style={styles.stampWrap}>
                          {st.done ? <span style={styles.hankoStamp}>済</span> : <span style={styles.hankoEmpty} />}
                        </button>
                        <input type="text" value={st.text} onChange={(e) => updateStepText(p.id, t.id, s.id, st.id, e.target.value)}
                          style={{ ...styles.subTextInput, textDecoration: st.done ? "line-through" : "none", color: st.done ? "#9B9B9B" : "#2C3645" }}
                          aria-label="ステップ名を編集" />
                        <button onClick={() => removeStep(p.id, t.id, s.id, st.id)} aria-label="削除" style={styles.deleteBtn}>×</button>
                      </li>
                    ))}
                  </ul>
                  <form onSubmit={(e) => { e.preventDefault(); const trimmed = newStepText.trim(); if (!trimmed) return; addStep(p.id, t.id, s.id, trimmed); setNewStepText(""); }} style={styles.inputRow}>
                    <input autoFocus value={newStepText} onChange={(e) => setNewStepText(e.target.value)} placeholder="新しいステップ…" style={styles.input} />
                    <button type="submit" style={styles.addBtn}>追加</button>
                  </form>
                </div>
              </div>
            );
          })()}

          {copyDateModal && (() => {
            const p = (projects || []).find((pp) => pp.id === copyDateModal.pjId);
            const t = p?.tasks.find((tt) => tt.id === copyDateModal.taskId);
            const s = t?.subtasks.find((ss) => ss.id === copyDateModal.subId);
            if (!s) return null;
            return (
              <div style={{ ...styles.modalOverlay, zIndex: 65 }} onClick={() => setCopyDateModal(null)}>
                <div style={styles.modalBox} onClick={(e) => e.stopPropagation()}>
                  <div style={styles.modalHeader}>
                    <h3 style={styles.modalTitle}>サブタスクをコピー</h3>
                    <button type="button" onClick={() => setCopyDateModal(null)} aria-label="閉じる" style={styles.modalCloseBtn}>×</button>
                  </div>
                  <label style={styles.scheduleEditField}>
                    <span style={styles.scheduleEditLabel}>タイトル</span>
                    <input type="text" value={copyDateModal.text} onChange={(e) => setCopyDateModal((prev) => ({ ...prev, text: e.target.value }))} style={styles.scheduleEditInput} />
                  </label>
                  <label style={styles.scheduleEditField}>
                    <span style={styles.scheduleEditLabel}>コピー先の予定日</span>
                    <input type="date" value={copyDateModal.date} onChange={(e) => setCopyDateModal((prev) => ({ ...prev, date: e.target.value }))} style={styles.scheduleEditInput} />
                  </label>
                  <div style={styles.modalActions}>
                    <button type="button" onClick={() => { duplicateSubtask(p.id, t.id, s.id, { scheduledDate: copyDateModal.date || null, text: (copyDateModal.text || "").trim() || s.text }); setCopyDateModal(null); }} style={styles.addBtn}>コピー</button>
                  </div>
                </div>
              </div>
            );
          })()}

          {moveDateModal && (() => {
            const p = (projects || []).find((pp) => pp.id === moveDateModal.pjId);
            const t = p?.tasks.find((tt) => tt.id === moveDateModal.taskId);
            const s = t?.subtasks.find((ss) => ss.id === moveDateModal.subId);
            if (!s) return null;
            return (
              <div style={{ ...styles.modalOverlay, zIndex: 65 }} onClick={() => setMoveDateModal(null)}>
                <div style={styles.modalBox} onClick={(e) => e.stopPropagation()}>
                  <div style={styles.modalHeader}>
                    <h3 style={styles.modalTitle}>予定日・開始時間を変更</h3>
                    <button type="button" onClick={() => setMoveDateModal(null)} aria-label="閉じる" style={styles.modalCloseBtn}>×</button>
                  </div>
                  <p style={styles.modalContext}>{s.text}</p>
                  <label style={styles.scheduleEditField}>
                    <span style={styles.scheduleEditLabel}>新しい予定日</span>
                    <input type="date" value={moveDateModal.date} onChange={(e) => setMoveDateModal((prev) => ({ ...prev, date: e.target.value }))} min={t.startDate || undefined} max={t.endDate || undefined} style={styles.scheduleEditInput} />
                  </label>
                  <label style={styles.scheduleEditField}>
                    <span style={styles.scheduleEditLabel}>新しい開始時間</span>
                    <TimeDropdown value={moveDateModal.time || ""} onChange={(v) => setMoveDateModal((prev) => ({ ...prev, time: v }))} />
                  </label>
                  <div style={styles.modalActions}>
                    <button type="button" onClick={() => { updateSubtaskSchedule(p.id, t.id, s.id, "scheduledDate", moveDateModal.date || null); updateSubtaskSchedule(p.id, t.id, s.id, "startTime", moveDateModal.time || null); setMoveDateModal(null); }} style={styles.addBtn}>変更</button>
                  </div>
                </div>
              </div>
            );
          })()}

          {calNewModal && (() => {
            const m = calNewModal;
            const set = (patch) => setCalNewModal({ ...m, ...patch });
            const pjs = sortPJsByNumber(visibleProjects.filter((p) => !p.status));
            const p = pjs.find((x) => x.id === m.pjId);
            const ok = !!(p && m.taskId && m.title.trim());
            const create = (e) => {
              e?.preventDefault();
              if (!ok) return;
              const s = { ...sub(m.title.trim(), false, 2, m.date, m.start, m.dur ? Number(m.dur) : null), assignees: isWorkPJ(p) ? m.assignees : [] };
              setProjects((prev) => prev.map((pp) => (pp.id !== m.pjId ? pp : { ...pp, tasks: pp.tasks.map((t) => (t.id !== m.taskId ? t : { ...t, subtasks: [...t.subtasks, s] })) })));
              lastOlLinkRef.current = { pjId: m.pjId, taskId: m.taskId };
              setCalNewModal(null);
            };
            return (
              <div style={styles.modalOverlay} onClick={() => setCalNewModal(null)}>
                <div style={styles.modalBox} onClick={(e) => e.stopPropagation()}>
                  <div style={styles.modalHeader}>
                    <h3 style={styles.modalTitle}>サブタスクを追加</h3>
                    <button type="button" onClick={() => setCalNewModal(null)} aria-label="閉じる" style={styles.modalCloseBtn}>×</button>
                  </div>
                  <form onSubmit={create}>
                    <input autoFocus value={m.title} onChange={(e) => set({ title: e.target.value })} placeholder="新しいサブタスク…" style={{ ...styles.input, width: "100%", boxSizing: "border-box", marginBottom: 10 }} aria-label="サブタスク名" />
                    <div style={styles.scheduleEditRow}>
                      <label style={styles.scheduleEditField}>
                        <span style={styles.scheduleEditLabel}>日付</span>
                        <input type="date" value={m.date} onChange={(e) => set({ date: e.target.value })} style={styles.scheduleEditInput} />
                      </label>
                      <label style={styles.scheduleEditField}>
                        <span style={styles.scheduleEditLabel}>開始</span>
                        <input type="time" step="900" value={m.start} onChange={(e) => set({ start: e.target.value })} style={styles.scheduleEditInput} />
                      </label>
                      <label style={styles.scheduleEditField}>
                        <span style={styles.scheduleEditLabel}>想定(分)</span>
                        <input type="number" min="0" step="15" value={m.dur} onChange={(e) => set({ dur: e.target.value })} style={{ ...styles.scheduleEditInput, width: 64 }} />
                      </label>
                      {p && isWorkPJ(p) && (
                        <label style={styles.scheduleEditField}>
                          <span style={styles.scheduleEditLabel}>担当</span>
                          <AssigneePicker value={m.assignees} assignees={assignees} onChange={(v) => set({ assignees: v })} onEditList={editAssignees} style={styles.scheduleEditInput} />
                        </label>
                      )}
                    </div>
                    <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 10 }}>
                      <select value={m.pjId} onChange={(e) => set({ pjId: e.target.value, taskId: "" })} style={styles.select} aria-label="PJ">
                        <option value="">PJを選ぶ…</option>
                        {pjs.map((x) => <option key={x.id} value={x.id}>{pjLabel(x)}</option>)}
                      </select>
                      <select value={m.taskId} onChange={(e) => set({ taskId: e.target.value })} style={styles.select} aria-label="タスク" disabled={!p}>
                        <option value="">{p ? (p.tasks.length ? "タスクを選ぶ…" : "このPJにはタスクがありません") : "先にPJを選んでください"}</option>
                        {(p ? p.tasks : []).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                      </select>
                    </div>
                    <div style={styles.modalActions}>
                      <button type="submit" disabled={!ok} style={{ ...styles.addBtn, opacity: ok ? 1 : 0.4 }}>追加</button>
                    </div>
                  </form>
                </div>
              </div>
            );
          })()}

          {olLinkModal && (() => {
            const { ev, pjId, taskId } = olLinkModal;
            const pjs = sortPJsByNumber(visibleProjects.filter((p) => !p.status));
            const p = pjs.find((x) => x.id === pjId);
            const dur = ev.start ? Math.max(15, timeToMinutes(ev.end) - timeToMinutes(ev.start)) : null;
            const link = () => {
              if (!p || !taskId) return;
              const s = { ...sub(ev.title, false, 2, ev.date, ev.start, dur), outlookId: ev.id, assignees: ev.who ? [ev.who] : [] };
              setProjects((prev) => prev.map((pp) => (pp.id !== pjId ? pp : { ...pp, tasks: pp.tasks.map((t) => (t.id !== taskId ? t : { ...t, subtasks: [...t.subtasks, s] })) })));
              lastOlLinkRef.current = { pjId, taskId };
              setOlLinkModal(null);
            };
            return (
              <div style={styles.modalOverlay} onClick={() => setOlLinkModal(null)}>
                <div style={styles.modalBox} onClick={(e) => e.stopPropagation()}>
                  <div style={styles.modalHeader}>
                    <h3 style={styles.modalTitle}>Outlookの予定をPJ・タスクに紐づける</h3>
                    <button type="button" onClick={() => setOlLinkModal(null)} aria-label="閉じる" style={styles.modalCloseBtn}>×</button>
                  </div>
                  <p style={styles.modalContext}>選んだタスクの下にサブタスクとして取り込みます(件名・日時・時間をコピー)。カレンダーにはOutlookの予定の代わりにそのサブタスクが出ます。</p>
                  <div style={{ fontSize: 14, fontWeight: 700, color: "#2C3645", marginBottom: 2 }}>{ev.title}</div>
                  <div style={{ fontSize: 12, color: "#66727F", marginBottom: 12 }}>
                    {ev.date.slice(5).replace("-", "/")} {ev.start ? `${ev.start}〜${ev.end}（${dur}分）` : "終日"}{ev.location ? ` ／ ${ev.location}` : ""}
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    <select value={pjId} onChange={(e) => setOlLinkModal({ ...olLinkModal, pjId: e.target.value, taskId: "" })} style={styles.select} aria-label="PJ">
                      <option value="">PJを選ぶ…</option>
                      {pjs.map((x) => <option key={x.id} value={x.id}>{pjLabel(x)}</option>)}
                    </select>
                    <select value={taskId} onChange={(e) => setOlLinkModal({ ...olLinkModal, taskId: e.target.value })} style={styles.select} aria-label="タスク" disabled={!p}>
                      <option value="">{p ? (p.tasks.length ? "タスクを選ぶ…" : "このPJにはタスクがありません") : "先にPJを選んでください"}</option>
                      {(p ? p.tasks : []).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                    </select>
                  </div>
                  <div style={styles.modalActions}>
                    <button type="button" onClick={link} disabled={!p || !taskId} style={{ ...styles.addBtn, opacity: !p || !taskId ? 0.4 : 1 }}>紐づける</button>
                  </div>
                </div>
              </div>
            );
          })()}

          {calSubtaskModal && (() => {
            // PJ・タスクを移しても開いたままにできるよう、subIdで全PJから引き直す
            let p, t, s;
            for (const pp of projects || []) {
              for (const tt of pp.tasks) {
                const ss = tt.subtasks.find((x) => x.id === calSubtaskModal.subId);
                if (ss) { p = pp; t = tt; s = ss; break; }
              }
              if (s) break;
            }
            if (!s) return null;
            const pjId = p.id;
            const taskId = t.id;
            return (
              <div style={styles.modalOverlay} onClick={() => setCalSubtaskModal(null)}>
                <div style={{ ...styles.modalBox, maxWidth: 760, padding: 26 }} className="tm-edit-modal" onClick={(e) => e.stopPropagation()}>
                  <div style={styles.modalHeader}>
                    <h3 style={styles.modalTitle}>サブタスクを編集</h3>
                    <button type="button" onClick={() => setCalSubtaskModal(null)} aria-label="閉じる" style={styles.modalCloseBtn}>×</button>
                  </div>
                  <p style={styles.modalContext}>{pjLabel(p)} ／ {t.name}</p>
                  <div style={{ ...styles.calendarLine1, marginBottom: 10 }}>
                    <button onClick={() => toggleSubtaskDone(pjId, taskId, s.id)} aria-label={s.done ? "未完了に戻す" : "完了にする"} style={styles.stampWrap}>
                      {s.done ? <span style={styles.hankoStamp} className={stamping === s.id ? "hanko-pop" : ""}>済</span> : <span style={styles.hankoEmpty} />}
                    </button>
                    <input
                      type="text"
                      value={s.text}
                      onChange={(e) => updateSubtaskText(pjId, taskId, s.id, e.target.value)}
                      aria-label="サブタスク名を編集"
                      style={{ ...styles.calSubCol, border: "1.5px solid #E5E5E5", borderRadius: 5, padding: "3px 6px", fontFamily: "inherit", textDecoration: s.done ? "line-through" : "none", color: s.done ? "#9B9B9B" : "#2C3645" }}
                    />
                  </div>
                  <div style={styles.scheduleEditRow}>
                    <label style={styles.scheduleEditField}>
                      <span style={styles.scheduleEditLabel}>予定日</span>
                      <input type="date" value={s.scheduledDate || ""} onChange={(e) => updateSubtaskSchedule(pjId, taskId, s.id, "scheduledDate", e.target.value)} min={t.startDate || undefined} max={t.endDate || undefined} style={styles.scheduleEditInput} />
                    </label>
                    <label style={styles.scheduleEditField}>
                      <span style={styles.scheduleEditLabel}>開始時刻</span>
                      <TimeDropdown value={s.startTime || ""} onChange={(v) => updateSubtaskSchedule(pjId, taskId, s.id, "startTime", v)} />
                    </label>
                    <label style={styles.scheduleEditField}>
                      <span style={styles.scheduleEditLabel}>想定</span>
                      <select value={s.estimatedMinutes || ""} onChange={(e) => updateSubtaskSchedule(pjId, taskId, s.id, "estimatedMinutes", e.target.value ? Number(e.target.value) : "")} style={{ ...styles.scheduleEditInput, width: 72 }}>
                        <option value="">―</option>
                        {MINUTE_OPTIONS.map((m) => <option key={m} value={m}>{formatDuration(m)}</option>)}
                      </select>
                    </label>
                    <label style={styles.scheduleEditField}>
                      <span style={styles.scheduleEditLabel}>実績</span>
                      <select value={s.actualMinutes || ""} onChange={(e) => updateSubtaskSchedule(pjId, taskId, s.id, "actualMinutes", e.target.value ? Number(e.target.value) : "")} style={{ ...styles.scheduleEditInput, width: 72 }}>
                        <option value="">―</option>
                        {MINUTE_OPTIONS.map((m) => <option key={m} value={m}>{formatDuration(m)}</option>)}
                      </select>
                    </label>
                    {isWorkPJ(p) && (
                      <label style={styles.scheduleEditField}>
                        <span style={styles.scheduleEditLabel}>担当</span>
                        <AssigneePicker value={s.assignees} assignees={assignees} onChange={(v) => updateSubtaskSchedule(pjId, taskId, s.id, "assignees", v)} onEditList={editAssignees} style={styles.scheduleEditInput} />
                      </label>
                    )}
                    {renderRepeatFields(p, t, s)}
                    <label style={styles.scheduleEditField}>
                      <span style={styles.scheduleEditLabel}>PJ</span>
                      <select value={pjId} onChange={(e) => {
                        const toPj = projects.find((pp) => pp.id === e.target.value);
                        const toTaskId = toPj?.tasks[0]?.id;
                        if (toTaskId) moveSubtask(pjId, taskId, s.id, toPj.id, toTaskId);
                        else window.alert("移動先のPJにタスクがありません。先にタスクを作ってください。");
                      }} style={styles.moveSelect}>
                        {projects.map((pp) => <option key={pp.id} value={pp.id}>{pjLabel(pp)}</option>)}
                      </select>
                    </label>
                    <label style={styles.scheduleEditField}>
                      <span style={styles.scheduleEditLabel}>タスク</span>
                      <select value={taskId} onChange={(e) => moveSubtask(pjId, taskId, s.id, pjId, e.target.value)} style={styles.moveSelect} disabled={p.tasks.length <= 1}>
                        {p.tasks.map((tt) => <option key={tt.id} value={tt.id}>{tt.name}</option>)}
                      </select>
                    </label>
                  </div>
                  <div style={{ ...styles.modalActions, justifyContent: "flex-start", flexWrap: "wrap", gap: 6 }}>
                    {renderStopwatchControl(pjId, taskId, s.id)}
                    <button type="button" onClick={() => openStepsModal(pjId, taskId, s.id)} aria-label="ステップを開く" style={styles.inlineAddBtn}>☑ステップ</button>
                    <button type="button" onClick={() => setCopyDateModal({ pjId, taskId, subId: s.id, date: s.scheduledDate || dayViewDate, text: s.text })} aria-label="サブタスクをコピー" style={styles.inlineAddBtn}>📋コピー</button>
                    <button type="button" onClick={() => skipSubtask(pjId, taskId, s.id)}
                      title={s.repeatWeekday != null ? "次回発生日へ先送り" : "翌日へ先送り"}
                      aria-label="先送り" style={styles.inlineAddBtn}>⏭先送り</button>
                    {!!s.skipCount && <span style={styles.skipBadge} title={`先送り${s.skipCount}回`}>⏭×{s.skipCount}</span>}
                    {renderSendToCalendarButton(s)}
                  </div>
                  <div style={{ ...styles.modalActions, justifyContent: "space-between" }}>
                    <button type="button" onClick={() => removeSubtask(pjId, taskId, s.id)} style={styles.inlineAddBtn}>サブタスクを削除</button>
                    <button type="button" onClick={() => setCalSubtaskModal(null)} style={styles.addBtn}>閉じる</button>
                  </div>
                </div>
              </div>
            );
          })()}

          {assigneeListOpen && <AssigneeListModal assignees={assignees} onSave={saveAssigneeList} onClose={() => setAssigneeListOpen(false)} />}

          {mainView === "pj" && (
            <div style={styles.tree}>
              {projects === null && <p style={styles.empty}>読み込み中…</p>}
              {projects !== null && visibleProjects.length === 0 && <p style={styles.empty}>まだPJがない。上のフォームから作成できる。</p>}
              {projects !== null && visibleProjects.length > 0 && [
                ...PJ_PRIORITIES.map((pri) => ({ key: pri.v, label: pri.label, color: pri.color, small: false, group: visibleProjects.filter((pp) => !pp.status && (pp.priority || 2) === pri.v) })),
                ...PJ_STATUSES.map((st) => ({ key: st.v, label: st.label, color: st.color, small: true, group: visibleProjects.filter((pp) => pp.status === st.v) })),
              ].map(renderPrioritySection)}
            </div>
          )}
        </section>
        )}
      </div>
    </div>
  );
}

const styles = {
  page: { minHeight: "100vh", background: "#FFFFFF", backgroundImage: "repeating-linear-gradient(0deg, rgba(44,54,69,0.025) 0px, rgba(44,54,69,0.025) 1px, transparent 1px, transparent 28px)", fontFamily: "'Zen Kaku Gothic New', sans-serif", padding: "20px 12px 60px" },
  shell: { width: "fit-content", maxWidth: "100%", margin: "0 auto" },
  header: { display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 18 },
  logoRow: { display: "flex", alignItems: "center", gap: 12 },
  logoMark: { width: 80, height: 80, flexShrink: 0, objectFit: "contain" },
  loadingOverlay: { position: "fixed", inset: 0, background: "rgba(255,255,255,0.85)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 9999 },
  loadingOverlayIcon: { width: 120, height: 120, objectFit: "contain" },
  title: { fontFamily: "Arial, sans-serif", fontWeight: 700, fontSize: 32, color: "#2C3645", margin: 0, letterSpacing: "0.02em" },
  saveIndicator: { fontSize: 11, color: "#7A7A7A", minWidth: 60, textAlign: "right" },
  reloadBtn: { fontSize: 11, fontWeight: 700, color: "#12314F", background: "transparent", border: "1.5px solid #12314F", borderRadius: 5, padding: "3px 8px", cursor: "pointer", fontFamily: "inherit" },
  tabDot: { width: 6, height: 6, borderRadius: "50%", flexShrink: 0 },
  tabCount: { fontSize: 10.5, fontWeight: 700 },
  hamburgerBtn: { display: "flex", flexDirection: "column", justifyContent: "center", gap: 4, width: 34, height: 34, padding: 7, background: "transparent", border: "1.5px solid #2C3645", borderRadius: 6, cursor: "pointer", flexShrink: 0 },
  hamburgerBar: { display: "block", width: "100%", height: 2, background: "#2C3645", borderRadius: 1 },
  menuOverlay: { position: "fixed", inset: 0, background: "rgba(44,54,69,0.35)", zIndex: 1000, display: "flex" },
  menuDrawer: { width: 240, maxWidth: "80vw", height: "100%", background: "#FFFFFF", boxShadow: "3px 0 16px rgba(44,54,69,0.2)", display: "flex", flexDirection: "column", padding: 12, gap: 6, overflowY: "auto" },
  menuDrawerHeader: { display: "flex", alignItems: "center", gap: 8, marginBottom: 10, paddingBottom: 10, borderBottom: "1.5px solid #E5E5E5" },
  menuDrawerLogo: { width: 32, height: 32, objectFit: "contain", flexShrink: 0 },
  menuDrawerTitle: { flex: 1, fontFamily: "Arial, sans-serif", fontWeight: 700, fontSize: 16, color: "#2C3645" },
  menuCloseBtn: { width: 28, height: 28, fontSize: 18, lineHeight: 1, background: "transparent", border: "none", color: "#7A7A7A", cursor: "pointer" },
  menuDrawerBtn: { display: "flex", alignItems: "center", gap: 8, padding: "10px 12px", fontSize: 13.5, fontWeight: 700, fontFamily: "inherit", border: "none", borderRadius: 8, cursor: "pointer", textAlign: "left", transition: "background 0.15s, color 0.15s" },
  subTabs: { display: "flex", gap: 5, padding: "8px 8px 8px", background: "#F5F5F5", border: "1.5px solid #D8D8D8", borderBottom: "none", borderRadius: "10px 10px 0 0", position: "relative", zIndex: 1, marginBottom: -1 },
  subTabBtn: { flex: 1, display: "flex", alignItems: "center", justifyContent: "center", gap: 4, padding: "6px 2px", fontSize: 11.5, fontWeight: 700, fontFamily: "inherit", border: "1.5px solid", borderRadius: 6, cursor: "pointer" },
  subTabCount: { fontSize: 9.5, fontWeight: 700 },
  panel: { background: "#FFFFFF", border: "1.5px solid", borderRadius: 10, padding: 16, boxShadow: "0 3px 14px rgba(44,54,69,0.08)" },
  formRow: { display: "flex", gap: 6, marginBottom: 6, flexWrap: "wrap" },
  modalOverlay: { position: "fixed", inset: 0, background: "rgba(44,54,69,0.45)", display: "flex", alignItems: "center", justifyContent: "center", padding: 16, zIndex: 50 },
  modalBox: { width: "100%", maxWidth: 420, maxHeight: "86vh", overflowY: "auto", background: "#FFFFFF", border: "1.5px solid #2C3645", borderRadius: 10, padding: 18, boxShadow: "0 8px 28px rgba(44,54,69,0.3)" },
  modalHeader: { display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 4 },
  modalTitle: { fontFamily: "'Shippori Mincho', serif", fontSize: 16, fontWeight: 700, color: "#2C3645", margin: 0 },
  modalCloseBtn: { background: "none", border: "none", fontSize: 20, lineHeight: 1, color: "#7A7A7A", cursor: "pointer", padding: 4 },
  modalContext: { fontSize: 11.5, color: "#7A7A7A", margin: "0 0 12px" },
  modalActions: { display: "flex", justifyContent: "flex-end", marginTop: 12 },
  modalBoxLarge: { width: "100%", maxWidth: 860, maxHeight: "88vh", overflowY: "auto", background: "#FFFFFF", border: "1.5px solid #2C3645", borderRadius: 10, padding: 18, boxShadow: "0 8px 28px rgba(44,54,69,0.3)", display: "flex", flexDirection: "column", gap: 10 },
  modalBoxDashboard: { width: "100%", maxWidth: 960, maxHeight: "90vh", overflowY: "auto", background: "#FFFFFF", border: "1.5px solid #2C3645", borderRadius: 10, padding: 18, boxShadow: "0 8px 28px rgba(44,54,69,0.3)", display: "flex", flexDirection: "column", gap: 12 },
  dashboardFilterRow: { display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" },
  dashboardFilterBtn: { padding: "6px 12px", fontSize: 12, fontWeight: 700, border: "1.5px solid", borderRadius: 6, cursor: "pointer", fontFamily: "inherit" },
  dashboardRangeLabel: { fontSize: 11, color: "#7A7A7A", marginLeft: "auto" },
  dashboardPieRow: { display: "flex", gap: 20, flexWrap: "wrap" },
  dashboardChartCol: { flex: "1 1 220px", minWidth: 200 },
  dashboardChartTitle: { fontSize: 12, fontWeight: 700, color: "#2C3645", margin: "0 0 8px" },
  dashboardLegend: { listStyle: "none", margin: "8px 0 0", padding: 0, display: "flex", flexDirection: "column", gap: 4 },
  dashboardLegendItem: { display: "flex", alignItems: "center", gap: 6, fontSize: 11 },
  dashboardLegendSwatch: { width: 10, height: 10, borderRadius: 2, flexShrink: 0 },
  dashboardLegendLabel: { flex: 1, color: "#2C3645", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  dashboardLegendValue: { color: "#7A7A7A", fontWeight: 700, whiteSpace: "nowrap" },
  dashboardBarWrap: { display: "flex", flexDirection: "column" },
  detailTaskList: { listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 4, flexShrink: 0 },
  detailTaskGroup: { display: "flex", flexDirection: "column" },
  detailTaskRow: { display: "flex", alignItems: "center", gap: 8, padding: "5px 4px", borderBottom: "1px dashed #E5E5E5" },
  detailTaskName: { flex: 1, fontSize: 12.5, fontWeight: 600, color: "#2C3645", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  noteTextarea: { minHeight: 64, padding: "8px 10px", fontSize: 13, border: "1.5px solid #D8D8D8", borderRadius: 6, background: "#FFFFFF", color: "#2C3645", fontFamily: "inherit", resize: "vertical" },
  detailSubList: { listStyle: "none", margin: 0, padding: 0, paddingLeft: 20, display: "flex", flexDirection: "column", gap: 4, maxHeight: 220, overflowY: "auto" },
  detailSubRow: { display: "flex", alignItems: "center", gap: 8, padding: "4px 4px", borderBottom: "1px dashed #E5E5E5" },
  pjLinkRow: { display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", padding: "6px 8px", background: "#F6F8FA", border: "1px solid #E3E7EB", borderRadius: 6 },
  pjOpenBtn: { fontSize: 11.5, fontWeight: 700, color: "#FFFFFF", background: "#12314F", border: "none", borderRadius: 5, padding: "4px 10px", cursor: "pointer", fontFamily: "inherit", whiteSpace: "nowrap", marginRight: 6 },
  pjLinkLabel: { fontSize: 11, fontWeight: 700, color: "#66727F", whiteSpace: "nowrap" },
  pjLinkUrl: { flex: 1, minWidth: 0, fontSize: 12, color: "#3A62A8", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  inlineAddBtn: { fontSize: 10.5, fontWeight: 700, color: "#12314F", background: "transparent", border: "1.5px solid #12314F", borderRadius: 5, padding: "2px 7px", cursor: "pointer", fontFamily: "inherit", whiteSpace: "nowrap", flexShrink: 0 },
  select: { flex: 1, minWidth: 100, fontSize: 12.5, padding: "7px 6px", borderRadius: 6, border: "1.5px solid #D8D8D8", background: "#FFFFFF", color: "#2C3645", fontFamily: "inherit" },
  hint: { fontSize: 11.5, color: "#F39800", margin: "0 0 6px" },
  sectionTitle: { fontSize: 12.5, fontWeight: 700, color: "#2C3645", margin: "14px 0 8px", paddingBottom: 4, borderBottom: "1.5px solid #E0E0E0" },
  sectionTitleRow: { display: "flex", justifyContent: "space-between", alignItems: "center", margin: "14px 0 8px", paddingBottom: 4, borderBottom: "1.5px solid #E0E0E0" },
  sectionTitleFlush: { fontSize: 12.5, fontWeight: 700, color: "#2C3645", margin: 0 },
  workSummaryBar: { display: "flex", gap: 10, flexWrap: "wrap", padding: "6px 8px", marginBottom: 8, background: "#FFFFFF", border: "1px solid #E0E0E0", borderRadius: 6 },
  workSummaryItem: { fontSize: 11, fontWeight: 700, color: "#2C3645", display: "flex", alignItems: "center" },
  workWarnIcon: { marginLeft: 4, fontSize: 13, fontWeight: 900 },
  todayList: { listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 4 },
  calendarCard: { padding: "7px 2px", borderBottom: "1px dashed #E0E0E0", display: "flex", flexDirection: "column", gap: 4 },
  calendarLine1: { display: "flex", alignItems: "center", gap: 8 },
  calendarLine2: { display: "flex", alignItems: "center", gap: 6, paddingLeft: 34 },
  calendarLine2Label: { fontSize: 9.5, color: "#9B9B9B", fontWeight: 700 },
  calTimeCol: { width: 40, flexShrink: 0, fontSize: 10.5, fontWeight: 700, color: "#7A7A7A", fontVariantNumeric: "tabular-nums" },
  calEstTag: { fontSize: 9.5, fontWeight: 700, color: "#6B7F6E", background: "#F0F0F0", padding: "1px 6px", borderRadius: 8, flexShrink: 0, whiteSpace: "nowrap" },
  skipBadge: { fontSize: 9.5, fontWeight: 700, color: "#F39800", background: "#FFF3E0", padding: "1px 6px", borderRadius: 8, flexShrink: 0, whiteSpace: "nowrap" },
  calSubCol: { flex: "1 1 auto", minWidth: 0, fontSize: 12.5, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  calPjCol: { fontSize: 10, color: "#12314F", fontWeight: 700, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: 90 },
  calTaskCol: { fontSize: 10, color: "#8B6F3E", fontWeight: 700, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: 90 },
  dateGroupCard: { border: "1px solid #E0E0E0", borderRadius: 6, background: "#FFFFFF", overflow: "hidden" },
  dateGroupHeader: { display: "flex", alignItems: "center", gap: 8, width: "100%", padding: "7px 8px", background: "transparent", border: "none", cursor: "pointer", fontFamily: "inherit", textAlign: "left" },
  dateGroupLabel: { fontSize: 12.5, fontWeight: 700, color: "#2C3645" },
  dateGroupCount: { fontSize: 10, fontWeight: 700, color: "#9B9B9B" },
  dateGroupList: { listStyle: "none", margin: 0, padding: "0 8px 4px", display: "flex", flexDirection: "column", gap: 4, borderTop: "1px dashed #E0E0E0" },
  inputRow: { display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" },
  input: { flex: "1 1 160px", padding: "10px 12px", fontSize: 14, border: "1.5px solid #D8D8D8", borderRadius: 6, background: "#FFFFFF", color: "#2C3645", fontFamily: "inherit" },
  priorityGroup: { display: "flex", gap: 4 },
  priorityBtn: { padding: "7px 9px", fontSize: 12, fontWeight: 700, border: "1.5px solid", borderRadius: 6, cursor: "pointer", fontFamily: "inherit" },
  scheduleRow: { display: "flex", gap: 8, marginTop: 8, flexWrap: "wrap" },
  scheduleField: { display: "flex", flexDirection: "column", gap: 2 },
  scheduleLabel: { fontSize: 10, color: "#7A7A7A", fontWeight: 700 },
  scheduleInput: { fontSize: 12.5, padding: "6px 6px", borderRadius: 6, border: "1.5px solid #D8D8D8", background: "#FFFFFF", color: "#2C3645", fontFamily: "inherit" },
  addBtn: { padding: "9px 14px", fontSize: 13, fontWeight: 700, color: "#FFFFFF", background: "#2C3645", border: "none", borderRadius: 6, cursor: "pointer", fontFamily: "inherit", whiteSpace: "nowrap" },
  tree: { display: "flex", flexDirection: "column", gap: 14 },
  prioritySection: { display: "flex", flexDirection: "column", gap: 8 },
  prioritySectionHeader: { display: "flex", alignItems: "center", gap: 6, width: "100%", background: "transparent", border: "none", borderBottom: "1.5px solid", padding: "0 0 4px", cursor: "pointer", fontFamily: "inherit", fontSize: 12.5, fontWeight: 700, textAlign: "left" },
  prioritySectionCount: { marginLeft: "auto", fontSize: 10.5, fontWeight: 700, color: "#7A7A7A" },
  prioritySectionBody: { display: "flex", flexDirection: "column", gap: 10 },
  statusSection: { display: "flex", flexDirection: "column", gap: 6, marginTop: 4, paddingTop: 10, borderTop: "1px dashed #D8D8D8" },
  statusSectionHeader: { display: "flex", alignItems: "center", gap: 6, width: "100%", background: "transparent", border: "none", borderBottom: "1px dashed", padding: "0 0 3px", cursor: "pointer", fontFamily: "inherit", fontSize: 11, fontWeight: 700, textAlign: "left", opacity: 0.85 },
  lockForm: { display: "flex", flexDirection: "column", alignItems: "center", gap: 10, padding: "32px 12px" },
  lockIcon: { fontSize: 32 },
  lockText: { margin: 0, fontSize: 13, color: "#555555", textAlign: "center" },
  lockInput: { width: 160, fontSize: 16, padding: "6px 10px", border: "1.5px solid", borderRadius: 6, textAlign: "center", fontFamily: "inherit" },
  lockError: { margin: 0, fontSize: 12, color: "#C0392B" },
  empty: { padding: "18px 4px", color: "#9B9B9B", fontSize: 13, textAlign: "center" },
  emptySmall: { padding: "6px 4px", color: "#9B9B9B", fontSize: 11.5, margin: 0 },
  pjCard: { background: "#FFFFFF", border: "1px solid #E0E0E0", borderLeft: "4px solid", borderRadius: 8, padding: 10 },
  pjHeader: { display: "flex", alignItems: "center", gap: 6 },
  reorderBtns: { display: "flex", flexDirection: "column", gap: 1, flexShrink: 0 },
  reorderBtn: { background: "none", border: "none", fontSize: 8, lineHeight: 1, color: "#7A7A7A", cursor: "pointer", width: 14, height: 9, padding: 0 },
  collapseBtn: { background: "none", border: "none", fontSize: 13, color: "#2C3645", cursor: "pointer", width: 18, padding: 0, flexShrink: 0 },
  collapseBtnSm: { background: "none", border: "none", fontSize: 11, color: "#12314F", cursor: "pointer", width: 16, padding: 0, flexShrink: 0 },
  goalStar: { flex: "none", fontSize: 15, fontWeight: 700, color: "#F39800", marginRight: -4 },
  goalCheckLabel: { display: "inline-flex", alignItems: "center", gap: 4, fontSize: 12, fontWeight: 700, color: "#2C3645", whiteSpace: "nowrap", cursor: "pointer" },
  pjNameInput: { flex: 1, fontSize: 14, fontWeight: 700, color: "#2C3645", minWidth: 0, textAlign: "left", border: "none", background: "transparent", fontFamily: "inherit", padding: "3px 5px", borderRadius: 5 },
  taskNameInput: { flex: 1, fontSize: 13, fontWeight: 600, color: "#2C3645", minWidth: 0, border: "none", background: "transparent", fontFamily: "inherit", padding: "2px 4px", borderRadius: 5, textDecoration: "underline" },
  ganttToggleBtn: { flexShrink: 0, border: "none", borderRadius: 5, padding: "3px 6px", fontSize: 13, cursor: "pointer", fontFamily: "inherit", lineHeight: 1 },
  eyeToggleBtn: { flexShrink: 0, border: "none", borderRadius: 5, padding: "3px 6px", fontSize: 12, cursor: "pointer", fontFamily: "inherit", lineHeight: 1 },
  doneMark: { flexShrink: 0, fontSize: 12 },
  progressTag: { fontSize: 10.5, fontWeight: 700, color: "#6B7F6E", background: "#F0F0F0", padding: "2px 6px", borderRadius: 8, flexShrink: 0 },
  progressTagSm: { fontSize: 10, fontWeight: 700, color: "#6B7F6E", background: "#F0F0F0", padding: "1px 5px", borderRadius: 8, flexShrink: 0 },
  pjProgressRow: { display: "flex", alignItems: "center", gap: 8, marginTop: 6, marginBottom: 4 },
  pjProgressLabel: { fontSize: 11.5, fontWeight: 700, color: "#2C3645", flexShrink: 0 },
  pjProgressBarOuter: { flex: 1, height: 10, background: "#E5E5E5", borderRadius: 5, overflow: "hidden" },
  pjProgressBarFill: { height: "100%", borderRadius: 5, background: "#6B7F6E", transition: "width 0.2s" },
  pjProgressPct: { fontSize: 11.5, fontWeight: 700, color: "#6B7F6E", flexShrink: 0 },
  pjProgressInput: { width: 44, fontSize: 11, padding: "3px 5px", borderRadius: 5, border: "1.5px solid #E5E5E5", background: "#FFFFFF", color: "#2C3645", fontFamily: "inherit", textAlign: "right", flexShrink: 0 },
  taskList: { marginTop: 8, display: "flex", flexDirection: "column", gap: 6, paddingLeft: 18 },
  taskDatesRow: { display: "flex", gap: 8, marginTop: 6, paddingLeft: 24, flexWrap: "wrap" },
  ganttWrap: { marginTop: 8, padding: 10, background: "#FFFFFF", border: "1px dashed #D8D8D8", borderRadius: 8 },
  ganttEmpty: { fontSize: 11.5, color: "#9B9B9B", margin: 0, lineHeight: 1.5 },
  ganttToolbar: { display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 8 },
  granularityGroup: { display: "flex", gap: 3 },
  granularityBtn: { padding: "4px 8px", fontSize: 10.5, fontWeight: 700, border: "1.5px solid #2C3645", borderRadius: 5, cursor: "pointer", fontFamily: "inherit" },
  ganttLegend: { display: "flex", gap: 10, flexWrap: "wrap" },
  ganttLegendItem: { display: "flex", alignItems: "center", gap: 4, fontSize: 10.5, color: "#7A7A7A", fontWeight: 700 },
  ganttLegendDot: { width: 8, height: 8, borderRadius: "50%", display: "inline-block" },
  ganttScroll: { overflowX: "auto", paddingBottom: 4, flex: 1, minWidth: 0 },
  ganttSplitWrap: { display: "flex", gap: 6 },
  ganttLabelCol: { flexShrink: 0, width: 112, display: "flex", flexDirection: "column", gap: 3 },
  ganttLabelHeaderCell: { height: 26 },
  ganttLabelCell: { height: 22, display: "flex", alignItems: "center", fontSize: 10.5, color: "#2C3645", paddingRight: 6, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  ganttGrid: { display: "grid", rowGap: 3, columnGap: 2, alignItems: "center" },
  ganttDateCell: { fontSize: 9.5, fontWeight: 700, color: "#7A7A7A", textAlign: "center", paddingBottom: 4, borderBottom: "1px solid #E0E0E0" },
  ganttBarTrack: { height: 14, background: "#E5E5E5", borderRadius: 5, overflow: "hidden", display: "flex", alignItems: "stretch" },
  ganttBarFill: { height: "100%", borderRadius: 5, minWidth: 4 },
  ganttPjRow: { display: "flex", alignItems: "center", gap: 6, background: "#E5E5E5", border: "none", borderRadius: 5, padding: "0 6px", height: 22, boxSizing: "border-box", cursor: "pointer", fontFamily: "inherit", fontSize: 11.5, fontWeight: 700, color: "#2C3645", textAlign: "left", width: "100%" },
  ganttPjName: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  ganttPjCount: { fontSize: 9.5, color: "#7A7A7A", fontWeight: 700, marginLeft: "auto", flexShrink: 0 },
  taskCard: { background: "#FFFFFF", border: "1px solid #E5E5E5", borderRadius: 6, padding: 8 },
  taskHeader: { display: "flex", alignItems: "center", gap: 6 },
  subList: { listStyle: "none", margin: "6px 0 0", padding: "0 0 0 16px", display: "flex", flexDirection: "column", gap: 2 },
  subRowWrap: { borderBottom: "1px dashed #E5E5E5" },
  subRow: { display: "flex", alignItems: "flex-start", gap: 7, padding: "6px 0" },
  stepList: { listStyle: "none", margin: "0 0 10px", padding: 0, display: "flex", flexDirection: "column", gap: 2 },
  stepRow: { display: "flex", alignItems: "center", gap: 7, padding: "5px 0", borderBottom: "1px dashed #E5E5E5" },
  subBody: { flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 4, paddingTop: 2 },
  scheduleEditRow: { display: "flex", gap: 6, flexWrap: "wrap" },
  scheduleEditField: { display: "flex", flexDirection: "column", gap: 1 },
  scheduleEditLabel: { fontSize: 9, color: "#9B9B9B", fontWeight: 700 },
  scheduleEditInput: { fontSize: 11, padding: "3px 5px", borderRadius: 5, border: "1.5px solid #E5E5E5", background: "#FFFFFF", color: "#2C3645", fontFamily: "inherit" },
  assigneeBtn: { cursor: "pointer", maxWidth: 140, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", textAlign: "left" },
  assigneeSet: { borderColor: "#8B6F3E", color: "#8B6F3E", fontWeight: 700 },
  moveSelect: { fontSize: 10, padding: "2px 4px", borderRadius: 5, border: "1.5px solid #D8D8D8", background: "#FFFFFF", color: "#2C3645", fontFamily: "inherit", maxWidth: 92 },
  moyamoyaToggleBtn: { fontSize: 10, fontWeight: 700, padding: "3px 7px", borderRadius: 5, border: "1.5px solid", cursor: "pointer", fontFamily: "inherit", flexShrink: 0 },
  brainRow: { display: "flex", gap: 18, marginBottom: 12, flexWrap: "wrap" },
  brainBadgeWrap: { display: "flex", flexDirection: "column", alignItems: "center", gap: 3 },
  brainIconBox: { position: "relative", display: "flex", alignItems: "center", justifyContent: "center", width: 34, height: 34, flexShrink: 0 },
  brainSteamIcon: { position: "absolute", top: -12, left: "50%", transform: "translateX(-50%)" },
  brainBadgeLabel: { fontSize: 10, fontWeight: 700 },
  brainMoyaBadge: { position: "absolute", bottom: -3, right: -7, minWidth: 15, height: 15, borderRadius: 8, background: MOYAMOYA_COLOR, color: "#FFFFFF", fontSize: 9, fontWeight: 700, display: "flex", alignItems: "center", justifyContent: "center", padding: "0 3px", lineHeight: 1 },
  moyamoyaNotes: { display: "flex", flexDirection: "column", gap: 6, marginBottom: 10, paddingBottom: 10, borderBottom: "1px dashed #D8D8D8" },
  moyamoyaAddForm: { display: "flex", gap: 6 },
  moyamoyaNoteRow: { display: "flex", gap: 6, alignItems: "center" },
  moyamoyaInput: { flex: 1, fontSize: 13, padding: "7px 9px", borderRadius: 6, border: "1.5px solid #D8D8D8", background: "#FFFFFF", color: "#2C3645", fontFamily: "inherit" },
  moyamoyaAddBtn: { fontSize: 15, fontWeight: 700, color: "#FFFFFF", background: MOYAMOYA_COLOR, border: "none", borderRadius: 6, padding: "0 12px", cursor: "pointer", fontFamily: "inherit" },
  timeDropdownList: { position: "absolute", top: "100%", left: 0, zIndex: 10, marginTop: 2, width: 90, maxHeight: 180, overflowY: "auto", background: "#FFFFFF", border: "1.5px solid #D8D8D8", borderRadius: 6, boxShadow: "0 4px 12px rgba(44,54,69,0.18)" },
  timeDropdownItem: { padding: "5px 8px", fontSize: 11.5, cursor: "pointer", borderBottom: "1px solid #F0F0F0" },
  actualRow: { display: "flex", gap: 3, alignItems: "center" },
  stopwatchBtn: { fontSize: 10.5, fontWeight: 700, padding: "3px 6px", borderRadius: 5, border: "1.5px solid", cursor: "pointer", fontFamily: "inherit", whiteSpace: "nowrap" },
  stopwatchEditGroup: { display: "inline-flex", gap: 3, alignItems: "center" },
  stopwatchEditInput: { width: 44, fontSize: 11, padding: "3px 4px", borderRadius: 5, border: "1.5px solid #F39800", background: "#FFFFFF", color: "#2C3645", fontFamily: "inherit" },
  stampWrap: { background: "none", border: "none", padding: 0, cursor: "pointer", width: 26, height: 26, flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center" },
  hankoEmpty: { width: 20, height: 20, borderRadius: "50%", border: "2px solid #D8D8D8", display: "block" },
  hankoStamp: { width: 22, height: 22, borderRadius: "50%", border: "2px solid #F39800", color: "#F39800", display: "flex", alignItems: "center", justifyContent: "center", fontFamily: "'Shippori Mincho', serif", fontWeight: 700, fontSize: 9.5, transform: "rotate(-10deg)" },
  subText: { flex: 1, fontSize: 13, lineHeight: 1.4, wordBreak: "break-word", minWidth: 0 },
  subTextInput: { flex: 1, fontSize: 13, fontWeight: 700, lineHeight: 1.4, minWidth: 0, border: "none", background: "transparent", fontFamily: "inherit", padding: "2px 4px", borderRadius: 5, width: "100%" },
  metaTag: { fontSize: 9.5, fontWeight: 700, padding: "1px 6px", borderRadius: 10, border: "1px solid", flexShrink: 0 },
  deleteBtn: { background: "none", border: "none", color: "#D8D8D8", fontSize: 16, cursor: "pointer", padding: "0 2px", flexShrink: 0, lineHeight: 1 },

  calWrap: { display: "flex", flexDirection: "column", gap: 8, marginBottom: 4 },
  calToolbar: { display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" },
  calNavGroup: { display: "flex", alignItems: "center", gap: 6 },
  calNavBtn: { background: "none", border: "1.5px solid #D8D8D8", borderRadius: 5, color: "#2C3645", fontSize: 11, cursor: "pointer", width: 22, height: 22, padding: 0, fontFamily: "inherit" },
  calNavLabel: { fontSize: 12.5, fontWeight: 700, color: "#2C3645", minWidth: 90, textAlign: "center" },
  calLegend: { display: "flex", gap: 12, flexWrap: "wrap" },
  calLegendItem: { display: "flex", alignItems: "center", gap: 4, fontSize: 10.5, color: "#7A7A7A", fontWeight: 700, background: "none", border: "none", padding: "2px 4px", cursor: "pointer", fontFamily: "inherit" },

  calMonthHeaderRow: { display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 3, marginBottom: 3 },
  calMonthHeaderCell: { fontSize: 10, fontWeight: 700, color: "#9B9B9B", textAlign: "center" },
  calMonthGrid: { display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 3 },
  calMonthCell: { position: "relative", aspectRatio: "1", minHeight: 40, border: "1px solid #E0E0E0", borderRadius: 6, cursor: "pointer", fontFamily: "inherit", display: "flex", flexDirection: "column", alignItems: "flex-start", padding: 4, gap: 2 },
  calMonthDateNum: { fontSize: 11, fontWeight: 700 },
  calMonthBadge: { position: "absolute", top: 3, right: 3, minWidth: 14, height: 14, borderRadius: 7, background: "#12314F", color: "#FFFFFF", fontSize: 8.5, fontWeight: 700, display: "flex", alignItems: "center", justifyContent: "center", padding: "0 3px" },
  calMonthDots: { display: "flex", gap: 2, marginTop: "auto" },
  calMonthDot: { width: 6, height: 6, borderRadius: "50%", flexShrink: 0 },

  calGridWrap: { border: "1px solid #E0E0E0", borderRadius: 6, overflowX: "auto", overflowY: "hidden", maxWidth: "100%" },
  calGridHeaderRow: { display: "flex", borderBottom: "1px solid #E0E0E0", background: "#F9F9F9", width: "fit-content", minWidth: "100%" },
  calGridTimeColHeader: { width: 40, flexShrink: 0 },
  calGridDayHeaderCol: { flex: "1 0 90px", minWidth: 90, display: "flex", flexDirection: "column", gap: 2, padding: "4px 3px", borderLeft: "1px solid #E0E0E0" },
  calGridDayHeaderBtn: { background: "none", border: "none", fontSize: 10.5, fontWeight: 700, cursor: "pointer", fontFamily: "inherit", padding: 0, textAlign: "left" },
  calGridUntimedChip: { fontSize: 9, fontWeight: 700, color: "#FFFFFF", border: "none", borderRadius: 4, padding: "1px 4px", cursor: "pointer", fontFamily: "inherit", textAlign: "left", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  calGridUntimedToggle: { fontSize: 8.5, fontWeight: 700, color: "#12314F", background: "none", border: "none", padding: "1px 2px", cursor: "pointer", fontFamily: "inherit", textAlign: "left" },
  calGridBody: { display: "flex", position: "relative", overflowY: "auto", maxHeight: 480, width: "fit-content", minWidth: "100%" },
  calGridTimeCol: { width: 40, flexShrink: 0 },
  calGridTimeLabel: { fontSize: 9, color: "#9B9B9B", textAlign: "right", paddingRight: 4, boxSizing: "border-box", borderTop: "1px solid #F0F0F0" },
  calGridDayCol: { flex: "1 0 90px", minWidth: 90, position: "relative", borderLeft: "1px solid #E0E0E0" },
  calGridHourLine: { position: "absolute", left: 0, right: 0, borderTop: "1px solid #F0F0F0" },
  calGridBlock: { position: "absolute", left: 2, right: 2, border: "none", borderRadius: 4, color: "#FFFFFF", fontSize: 9.5, fontWeight: 700, padding: "1px 4px", cursor: "pointer", fontFamily: "inherit", textAlign: "left", overflow: "hidden", whiteSpace: "nowrap" },

  // 入口の3ビュー切替
  viewSwitcher: { display: "flex", gap: 5, marginBottom: 12 },
  viewSwitcherBtn: { flex: 1, padding: "9px 4px", fontSize: 13.5, fontWeight: 700, fontFamily: "inherit", border: "1.5px solid", borderRadius: 7, cursor: "pointer" },

  // ガント: 今日ライン・ラベル・PJ集約行
  ganttHint: { fontSize: 10.5, color: "#9B9B9B", margin: "0 0 6px" },
  ganttTodayLine: { position: "absolute", top: 0, bottom: 0, width: 2, background: "#D64550", opacity: 0.55, pointerEvents: "none", zIndex: 2 },
  ganttTodayFlag: { position: "absolute", top: -1, left: -9, fontSize: 8, fontWeight: 700, color: "#D64550", background: "#FFFFFF", padding: "0 2px", borderRadius: 2, whiteSpace: "nowrap", lineHeight: 1.4 },
  ganttLabelName: { flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  ganttLabelPct: { flexShrink: 0, fontSize: 9, fontWeight: 700, color: "#7A7A7A", marginLeft: 4 },
  ganttPjToggle: { background: "none", border: "none", cursor: "pointer", fontSize: 10, color: "#2C3645", padding: 0, width: 12, flexShrink: 0, fontFamily: "inherit", lineHeight: 1 },
  ganttPjNameBtn: { flex: 1, minWidth: 0, background: "none", border: "none", cursor: "pointer", fontFamily: "inherit", fontSize: 11, fontWeight: 700, color: "#12314F", textAlign: "left", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", padding: 0, textDecoration: "underline" },
  ganttPjBarTrack: { border: "none", padding: 0, cursor: "pointer" },
  ganttLabelBtn: { width: "100%", background: "none", border: "none", cursor: "pointer", fontFamily: "inherit", textAlign: "left", padding: "0 6px 0 0", textDecoration: "underline", textDecorationColor: "#C8C8C8" },
  taskEditSubBtn: { flex: 1, minWidth: 0, background: "none", border: "none", cursor: "pointer", fontFamily: "inherit", fontSize: 12.5, textAlign: "left", padding: "2px 0", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },

  // 「今日」ビュー
  todayView: { display: "flex", flexDirection: "column" },
  todayCountTag: { fontSize: 10.5, fontWeight: 700, color: "#7A7A7A" },
  inboxForm: { display: "flex", gap: 6, marginBottom: 6 },
  todayRow: { display: "flex", alignItems: "flex-start", gap: 6, padding: "7px 2px", borderBottom: "1px dashed #E0E0E0" },
  todayRowBody: { flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 4 },
  todayRowLine1: { display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" },
  todayRowText: { fontSize: 13, fontWeight: 700, color: "#2C3645" },
  todayRowLine2: { display: "flex", alignItems: "center", gap: 5, flexWrap: "wrap" },
  todayPjTag: { fontSize: 9.5, fontWeight: 700, color: "#12314F", background: "#F0F0F0", padding: "1px 6px", borderRadius: 8, whiteSpace: "nowrap", maxWidth: 130, overflow: "hidden", textOverflow: "ellipsis" },
  todayOverdueTag: { fontSize: 9.5, fontWeight: 700, color: "#FFFFFF", background: "#D64550", padding: "1px 6px", borderRadius: 8, whiteSpace: "nowrap" },
  todayPickBtn: { flexShrink: 0, width: 26, height: 26, border: "1.5px solid #F39800", borderRadius: 6, cursor: "pointer", fontFamily: "inherit", fontSize: 13, lineHeight: 1, padding: 0 },
  todayPickError: { fontSize: 11, fontWeight: 700, color: "#D64550", margin: "0 0 6px" },
};
