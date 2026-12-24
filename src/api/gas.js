import { peekIdToken, withIdToken } from '../auth/googleAuth';

const GAS_URL = import.meta.env.VITE_GAS_URL;
const KAMO_GAS_URL = import.meta.env.VITE_KAMO_GAS_URL;

// GAS Web Appはスプレッドシートのロック待ちなどで数秒〜十数秒かかることがあり、
// 一時的な遅延・失敗がそのまま保存エラー表示になっていたため、軽いリトライを入れる。
async function fetchGasJson(url, options, retries = 2, delayMs = 1000) {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(url, options);
      if (!res.ok) throw new Error(`GAS request failed: ${res.status}`);
      return await res.json();
    } catch (err) {
      if (attempt >= retries) throw err;
      await new Promise((resolve) => setTimeout(resolve, delayMs * (attempt + 1)));
    }
  }
}

function throwIfError(data) {
  if (data && data.ok === false) {
    const err = new Error(data.error || 'API error');
    // 他の端末で先に更新されていて、保存を断られたとき
    if (data.conflict) err.conflict = true;
    throw err;
  }
  return data;
}

// GET: GoogleログインのIDトークンをクエリに付ける
async function getJson(baseUrl, retries) {
  return throwIfError(await withIdToken((idToken) => {
    const url = new URL(baseUrl);
    url.searchParams.set('id_token', idToken);
    return fetchGasJson(url.toString(), undefined, retries);
  }));
}

// POST: GoogleログインのIDトークンを本文に付ける
async function postJson(body) {
  return throwIfError(await withIdToken((idToken) => fetchGasJson(GAS_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ ...body, id_token: idToken }),
  })));
}

// カモの小屋のTodoを「ついでに」読む。カモの小屋に登録されていない人（仕事用メンバーなど）は
// 読めなくて当然なので、失敗してもログイン画面は出さずに空で返す。
export async function loadKamoTodos() {
  const idToken = peekIdToken();
  if (!KAMO_GAS_URL || !idToken) return { todos: [], subtasks: [] };
  try {
    const url = new URL(KAMO_GAS_URL);
    url.searchParams.set('id_token', idToken);
    const data = await fetchGasJson(url.toString(), undefined, 0);
    if (!data || data.ok === false) return { todos: [], subtasks: [] };
    return { todos: data.todos || [], subtasks: data.subtasks || [] };
  } catch {
    return { todos: [], subtasks: [] };
  }
}

export async function loadAppData() {
  const data = await getJson(GAS_URL);
  return { projects: data.projects || [], moyamoyaNotes: data.moyamoyaNotes || [], workAdj: data.workAdj || [], themes: data.themes || [], assignees: data.assignees || [], viewerScope: data.viewerScope || 'full', viewerName: data.viewerName || '', freeMaps: data.freeMaps || [], rev: data.rev ?? null };
}

// Outlook の予定(読み取り専用)。from/to は YYYY-MM-DD。outlook: ok | unset(未設定) | fetch_failed など
export async function loadOutlookEvents(from, to) {
  const url = new URL(GAS_URL);
  url.searchParams.set('outlook', '1');
  url.searchParams.set('from', from);
  url.searchParams.set('to', to);
  const data = await getJson(url.toString(), 0);
  return { events: data.events || [], status: data.outlook || 'unset' };
}

// サーバー側の今の版だけを聞く（開き直した画面が古くなっていないか確かめる用）
export async function loadRev() {
  const url = new URL(GAS_URL);
  url.searchParams.set('revOnly', '1');
  const data = await getJson(url.toString(), 0);
  return data.rev ?? null;
}

// baseRev: 読み込んだ時の版。その後に他で書かれていたら conflict エラーになる（force で上書き）
export async function saveProjects(projects, { baseRev = null, force = false } = {}) {
  return postJson({ projects, baseRev, force });
}

export async function saveMoyamoyaNotes(moyamoyaNotes) {
  return postJson({ moyamoyaNotes });
}

export async function sendToCalendar({ title, date, startTime, estimatedMinutes }) {
  return postJson({ calendarEvent: { title, date, startTime, estimatedMinutes } });
}

export async function saveWorkAdj(workAdj) {
  return postJson({ workAdj });
}

export async function saveThemes(themes) {
  return postJson({ themes });
}

export async function saveAssignees(assignees) {
  return postJson({ assignees });
}

// 自由マップは1枚ずつ保存・削除する（PJ の全件保存とは別。gas/FreeMap.gs）
export async function saveFreeMap(map) {
  return postJson({ freeMapUpsert: map });
}

export async function deleteFreeMap(id) {
  return postJson({ freeMapDelete: id });
}
