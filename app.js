// =========================================================
// Tradememo PWA
// 写真＋文字を送って、トレードごとにまとめて残す。
// データは Supabase（トレード記録・画像）に保存する。
// =========================================================

import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.1/+esm';
import { compressImage } from './compress.js';

const APP_VERSION = '1.17.0';
const BUCKET = 'trade-images';
const LS = { url: 'tm.sbUrl', key: 'tm.sbKey', view: 'tm.view' };
const DEFAULT_SYMBOLS = ['NQ', 'ES', 'ゴールド'];
const DIRECTIONS = [['long', 'ロング'], ['short', 'ショート']];
const RESULTS = [['win', '勝ち'], ['loss', '負け'], ['be', '建値']];
const RULES = [[true, '守れた'], [false, '守れんかった']];
const PAGE = 30;
const LONG_PRESS_MS = 450;
const WD = ['日', '月', '火', '水', '木', '金', '土'];

const $app = document.getElementById('app');
const $layer = document.getElementById('layer');
const $toast = document.getElementById('toast');

let sb = null;

const state = {
  user: null,
  settings: { tags: [], symbols: [...DEFAULT_SYMBOLS] },
  view: 'home',          // 開いたらまずホーム（カレンダー）。ホーム／一覧／区切り
  cal: { y: new Date().getFullYear(), m: new Date().getMonth(), days: new Map(), loaded: false },
  jump: null,            // カレンダーで選んだ日（区切りでその日まで読み込んで、そこを見せる）
  editing: null,         // 長押しで、その場で文字を直している記録のID
  editDraft: '',         // 直している途中の文字（画面を描き直しても消えんように）
  screen: 'boot',
  trades: [],            // 一覧型：最近やりとりした順
  tradesHasMore: false,
  singleTrades: [],      // 区切り型：作った順（古い→新しい）
  singleHasMore: false,
  talkTradeId: null,
  loaded: { list: false, single: false },
  draft: { text: '', files: [], sentAt: null },
  sending: false,
  appendTo: null,        // 区切り型で「追記」を押したトレード（null なら、送ると新しいトレードになる）
  // 区切り型で、まだ送ってない新しいトレードの銘柄・方向など（送ったときに、これでトレードを作る）
  newTrade: { symbol: null, direction: null, result: null, rule_kept: null, rr: null, tags: [] },
  slideTo: null,         // ボタンを選んだあと、ここまで横にスライドする（次の選択肢）
};

const tradesById = new Map();      // トレードID → トレード（一覧型と区切り型で同じものを使う）
const messagesByTrade = new Map(); // トレードID → メッセージ（日時の古い順）
const urlCache = new Map();        // 画像パス → { url, exp }

// ---------------------------------------------------------
// 小さい道具
// ---------------------------------------------------------
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

const ICON = {
  back: '<path d="M15 18l-6-6 6-6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="4"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="M21 15l-5-5L5 21"/>',
  send: '<path d="M5 12h13"/><path d="M13 6l6 6-6 6"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 3"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.6 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.6a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
  more: '<circle cx="5" cy="12" r="1.1"/><circle cx="12" cy="12" r="1.1"/><circle cx="19" cy="12" r="1.1"/>',
  x: '<path d="M18 6L6 18M6 6l12 12"/>',
  refresh: '<path d="M21 4v6h-6"/><path d="M20.5 10A8.5 8.5 0 1 0 19 16.5"/>',
  left: '<path d="M15 18l-6-6 6-6"/>',
  right: '<path d="M9 18l6-6-6-6"/>',
  pen: '<path d="M4 20h4L19 9l-4-4L4 16v4z"/><path d="M13.5 6.5l4 4"/>',
  down: '<path d="M6 9l6 6 6-6"/>',
};

function icon(name) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('class', 'ic');
  s.setAttribute('aria-hidden', 'true');
  s.innerHTML = ICON[name];
  return s;
}

let toastTimer = null;
function toast(msg) {
  $toast.textContent = msg;
  $toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $toast.classList.remove('show'), 2800);
}

function fail(e, label) {
  console.error(e);
  const msg = e?.message || String(e);
  if (/column .*rr|'rr' column|rr.* does not exist/i.test(msg)) {
    toast('SupabaseにRRの列がまだないみたい。RR用のSQLを実行してな');
  } else if (/relation .* does not exist|Could not find the table/i.test(msg)) {
    toast('Supabaseにテーブルがまだないみたい。schema.sql を実行してな');
  } else {
    toast(`${label}：${msg}`);
  }
}

const pad = (n) => String(n).padStart(2, '0');
function dayKey(v) { const d = new Date(v); return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`; }
function fmtTime(v) { const d = new Date(v); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; }
function fmtDateTime(v) { const d = new Date(v); return `${d.getMonth() + 1}/${d.getDate()} ${fmtTime(v)}`; }
function toLocalInput(v) {
  const d = new Date(v);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function fromLocalInput(v) { return new Date(v).toISOString(); }
function wdClass(wd) { return wd === 0 ? ' sun' : wd === 6 ? ' sat' : ''; }

function autoGrow(ta) {
  ta.style.height = 'auto';
  ta.style.height = `${Math.min(ta.scrollHeight, 140)}px`;
}

/** 画像のファイル名に入れた幅と高さ（例：…_1920x1341.webp） */
function dimsOf(path) {
  const m = /_(\d+)x(\d+)\.(webp|jpe?g|png)$/i.exec(path || '');
  return m ? { w: Number(m[1]), h: Number(m[2]) } : null;
}

// ---------------------------------------------------------
// トレードの表示用
// ---------------------------------------------------------
const dirLabel = (d) => (d === 'long' ? 'ロング' : d === 'short' ? 'ショート' : '');

function tradeTitle(t) {
  const d = new Date(t.started_at || t.created_at);
  const parts = [`${d.getMonth() + 1}/${d.getDate()}`];
  if (t.symbol) parts.push(t.symbol);
  if (t.direction) parts.push(dirLabel(t.direction));
  if (parts.length === 1) parts.push('のトレード');
  return parts.join(' ');
}

/** RR の数字（2.40 → 2.4） */
function fmtNum(v) {
  return String(Math.round(Number(v) * 100) / 100);
}

/** 「+2.4R」「-1R」 */
function fmtRR(v) {
  const n = Number(v);
  return `${n > 0 ? '+' : ''}${fmtNum(n)}R`;
}

function rrClass(v) {
  const n = Number(v);
  return n > 0 ? 'win' : n < 0 ? 'loss' : 'be';
}

/** 入力された RR を数字にする（「+2.4」「-1」「2,4」「2.4R」などを受け付ける。空なら null、読めなければ NaN） */
function parseRR(text) {
  const v = String(text).trim().replace(/[rR]$/, '').replace(/[−ー－]/g, '-').replace(/[＋]/g, '+').replace(',', '.').trim();
  if (!v) return null;
  if (!/^[+-]?\d*\.?\d+$/.test(v)) return NaN;
  return Number(v);
}

function tradeBadges(t) {
  const b = [];
  if (t.result) b.push(h('span', { class: `mini dot ${t.result}` }, RESULTS.find((r) => r[0] === t.result)[1]));
  if (t.rr != null) b.push(h('span', { class: `mini ${rrClass(t.rr)}` }, fmtRR(t.rr)));
  if (t.rule_kept === true) b.push(h('span', { class: 'mini win' }, 'ルール○'));
  if (t.rule_kept === false) b.push(h('span', { class: 'mini loss' }, 'ルール×'));
  for (const tag of t.tags || []) b.push(h('span', { class: 'mini tag' }, `#${tag}`));
  return b;
}

// 保存中の項目（サーバーから古い値が返ってきても上書きせんように覚えておく）
const savingFields = new Map(); // トレードID → Map(項目名 → 保存中の数)

function markSaving(id, key, delta) {
  if (!savingFields.has(id)) savingFields.set(id, new Map());
  const m = savingFields.get(id);
  const n = (m.get(key) || 0) + delta;
  if (n > 0) m.set(key, n); else m.delete(key);
}

function canon(t) {
  const c = tradesById.get(t.id);
  if (c) {
    const saving = savingFields.get(t.id);
    const incoming = { ...t };
    if (saving) for (const key of saving.keys()) delete incoming[key];
    return Object.assign(c, incoming);
  }
  tradesById.set(t.id, t);
  return t;
}

// 書き込みが1つも無いトレード（銘柄などを選んでても、書き込みが無ければ空あつかい）
function isEmptyTrade(t) {
  return !(messagesByTrade.get(t.id)?.length);
}

// 書き込みが無くて、作ってから10分以上たったトレードを消す。
// 念のため、サーバーで書き込みが本当に無いのを確かめてから消す。消したIDを返す。
const EMPTY_GRACE_MS = 10 * 60 * 1000;
async function sweepEmpty(rows) {
  try {
    const now = Date.now();
    const busy = (id) => (messagesByTrade.get(id) || []).some((x) => x.pending);
    const cand = rows.filter((t) => !t.preview && !busy(t.id) && t.id !== state.talkTradeId
      && now - new Date(t.created_at).getTime() > EMPTY_GRACE_MS).map((t) => t.id);
    if (!cand.length) return new Set();
    const { data, error } = await sb.from('messages').select('trade_id').in('trade_id', cand);
    if (error) return new Set();
    const has = new Set(data.map((r) => r.trade_id));
    const gone = cand.filter((id) => !has.has(id));
    if (!gone.length) return new Set();
    const del = await sb.from('trades').delete().in('id', gone);
    if (del.error) return new Set();
    for (const id of gone) dropTrade(id);
    return new Set(gone);
  } catch {
    return new Set();
  }
}

// 記録を消したあと、そのトレードに何も残ってなかったらトレードも消す。消したら true
async function deleteTradeIfEmpty(tradeId) {
  const { data, error } = await sb.from('messages').select('id').eq('trade_id', tradeId).limit(1);
  if (error || data.length) return false;
  const del = await sb.from('trades').delete().eq('id', tradeId);
  if (del.error) return false;
  dropTrade(tradeId);
  if (state.appendTo === tradeId) state.appendTo = null;
  return true;
}

function dropTrade(id) {
  tradesById.delete(id);
  messagesByTrade.delete(id);
  state.trades = state.trades.filter((x) => x.id !== id);
  state.singleTrades = state.singleTrades.filter((x) => x.id !== id);
}

// ---------------------------------------------------------
// メッセージの置き場
// ---------------------------------------------------------
function msgList(tradeId) {
  if (!messagesByTrade.has(tradeId)) messagesByTrade.set(tradeId, []);
  return messagesByTrade.get(tradeId);
}
function sortMsgs(list) { list.sort((a, b) => new Date(a.sent_at) - new Date(b.sent_at)); }
function pushMessage(m) { const l = msgList(m.trade_id); l.push(m); sortMsgs(l); }
function replaceMessage(id, data) {
  for (const l of messagesByTrade.values()) {
    const i = l.findIndex((x) => x.id === id);
    if (i >= 0) { l[i] = data; sortMsgs(l); touchTrade(data.trade_id); return; }
  }
}
function removeMessage(id) {
  for (const [k, l] of messagesByTrade) {
    const i = l.findIndex((x) => x.id === id);
    if (i >= 0) { l.splice(i, 1); touchTrade(k); return; }
  }
}
// サーバーでも自動で計算してるけど、画面をすぐ合わせるために手元でも計算する
function touchTrade(id) {
  const t = tradesById.get(id);
  if (!t) return;
  const l = (messagesByTrade.get(id) || []).filter((x) => !x.pending);
  if (l.length) {
    t.started_at = l[0].sent_at;
    t.last_message_at = l[l.length - 1].sent_at;
    const last = l[l.length - 1];
    t.preview = (last.body || '').slice(0, 80) || (last.images.length ? '[画像]' : '');
  } else {
    t.started_at = t.created_at;
    t.last_message_at = t.created_at;
    t.preview = '';
  }
  t.cover = l.find((x) => x.images.length)?.images[0] || null;
}

// ---------------------------------------------------------
// 画像（非公開なので、期限つきのURLをもらって表示する）
// ---------------------------------------------------------
async function signedUrls(paths) {
  const now = Date.now();
  const need = [...new Set(paths)].filter((p) => {
    const c = urlCache.get(p);
    return !c || c.exp < now + 60_000;
  });
  for (let i = 0; i < need.length; i += 100) {
    const chunk = need.slice(i, i + 100);
    const { data, error } = await sb.storage.from(BUCKET).createSignedUrls(chunk, 3600);
    if (error) throw error;
    for (const d of data || []) {
      if (d.signedUrl) urlCache.set(d.path, { url: d.signedUrl, exp: now + 3600_000 });
    }
  }
  return paths.map((p) => urlCache.get(p)?.url);
}

async function hydrateImages(root) {
  const imgs = [...root.querySelectorAll('img[data-path]:not([src])')];
  if (!imgs.length) return;
  try {
    const urls = await signedUrls(imgs.map((i) => i.dataset.path));
    imgs.forEach((img, i) => { if (urls[i]) img.src = urls[i]; });
  } catch (e) {
    fail(e, '画像の読み込みに失敗');
  }
}

function stickToBottom(el) {
  const m = el.closest('.main');
  if (m && m.dataset.stick) m.scrollTop = m.scrollHeight;
}

async function uploadImage(f, tradeId) {
  const { blob, width, height } = await compressImage(f.file);
  const ext = blob.type === 'image/webp' ? 'webp' : 'jpg';
  const path = `${state.user.id}/${tradeId}/${crypto.randomUUID()}_${width}x${height}.${ext}`;
  const { error } = await sb.storage.from(BUCKET).upload(path, blob, { contentType: blob.type, upsert: false });
  if (error) throw error;
  urlCache.set(path, { url: f.url, exp: Infinity });
  return path;
}

async function removeImages(paths) {
  for (let i = 0; i < paths.length; i += 100) {
    const { error } = await sb.storage.from(BUCKET).remove(paths.slice(i, i + 100));
    if (error) throw error;
  }
}

// ---------------------------------------------------------
// 画面の組み立て
// ---------------------------------------------------------
const SCREENS = {
  boot: { main: bootMain },
  setup: { main: setupMain },
  login: { main: loginMain },
  home: { top: safeTop, main: homeMain, dock: homeDock, extra: homeFab },
  list: { top: safeTop, main: listMain, dock: homeDock, extra: listFab },
  single: { top: safeTop, main: singleMain, bottom: composer, dock: homeDock },
  talk: { top: talkTop, main: talkMain, bottom: composer, dock: talkDock },
  settings: { top: settingsTop, main: settingsMain, dock: settingsDock },
};

function render(scroll = 'top') {
  const s = SCREENS[state.screen];
  const nodes = [];
  if (s.top) nodes.push(s.top());
  const main = s.main();
  nodes.push(main);
  if (s.bottom) nodes.push(s.bottom());
  if (s.dock) nodes.push(s.dock());
  if (s.extra) nodes.push(s.extra());
  $app.replaceChildren(...nodes);
  applyScroll(main, scroll, null);
}

function refreshMain(scroll = 'keep') {
  const s = SCREENS[state.screen];
  const old = $app.querySelector('.main');
  if (!old) return render(scroll);
  const prev = {
    top: old.scrollTop,
    h: old.scrollHeight,
    atBottom: old.scrollHeight - old.scrollTop - old.clientHeight < 60,
  };
  const nm = s.main();
  old.replaceWith(nm);
  applyScroll(nm, scroll, prev);
}

function refreshTop() {
  const s = SCREENS[state.screen];
  const old = $app.querySelector('.topbar');
  if (old && s.top) old.replaceWith(s.top());
}

function composerPlaceholder() {
  if (state.screen !== 'single') return 'メモを書く';
  return appendTarget() ? '追記を書く' : '新しいトレードを書く';
}

function refreshChips() {
  const old = $app.querySelector('.chips');
  if (old) {
    const left = old.scrollLeft;
    const row = buildChips();
    old.replaceWith(row);
    row.scrollLeft = left;
    // 選んだら、次の選択肢をスライドして見せる
    const next = state.slideTo && row.querySelector(`[data-key="${state.slideTo}"]`);
    state.slideTo = null;
    if (next) {
      requestAnimationFrame(() => {
        const x = next.getBoundingClientRect().left - row.getBoundingClientRect().left + row.scrollLeft - 12;
        row.scrollTo({ left: Math.max(0, x), behavior: 'smooth' });
      });
    }
  }
  const ta = $app.querySelector('.composer textarea');
  if (ta) ta.placeholder = composerPlaceholder();
  const note = $app.querySelector('.target-note');
  if (note) note.replaceWith(buildTargetNote());
}

function refreshExtra() {
  const old = $app.querySelector('.composer-extra');
  if (old) old.replaceWith(buildComposerExtra());
  updateSendState();
}

function refreshChrome() {
  refreshChips();
  refreshTop();
  if (state.screen === 'single' || state.screen === 'talk') refreshMain('keep');
}

function applyScroll(main, mode, prev) {
  if (mode === 'bottom' || (mode === 'auto' && (!prev || prev.atBottom))) {
    main.dataset.stick = '1';
    main.scrollTop = main.scrollHeight;
  } else if (mode === 'prepend' && prev) {
    main.scrollTop = main.scrollHeight - prev.h + prev.top;
  } else if (mode === 'anchor') {
    // 追記中のマークが画面の外なら、入力欄のすぐ上に見えるところまで動かす
    if (prev) main.scrollTop = prev.top;
    const el = main.querySelector('.append.on');
    if (el) {
      const r = el.getBoundingClientRect();
      const m = main.getBoundingClientRect();
      if (r.bottom > m.bottom - 8) main.scrollTop += r.bottom - m.bottom + 16;
      else if (r.top < m.top + 8) main.scrollTop -= m.top - r.top + 16;
    }
  } else if (mode === 'jump') {
    // カレンダーで選んだ日の、最初のトレードを上に出す
    const el = state.jump ? main.querySelector(`.session[data-day="${state.jump.key}"]`) : null;
    if (el) {
      main.scrollTop += el.getBoundingClientRect().top - main.getBoundingClientRect().top - 6;
      el.classList.add('flash');
    } else {
      main.dataset.stick = '1';
      main.scrollTop = main.scrollHeight;
    }
    state.jump = null;
  } else if (mode === 'keep' && prev) {
    main.scrollTop = prev.top;
  } else {
    main.scrollTop = 0;
  }
  const unstick = () => { delete main.dataset.stick; };
  main.addEventListener('touchstart', unstick, { passive: true, once: true });
  main.addEventListener('wheel', unstick, { passive: true, once: true });
  hydrateImages(main);
}

// ---------------------------------------------------------
// 画面の移動
// ---------------------------------------------------------
const LOADERS = {
  home: () => loadCalendar(),
  list: () => loadTrades(true),
  single: async () => {
    await loadSingle(true);
    if (state.jump) await loadBackTo(state.jump);
  },
  talk: () => loadTalk(state.talkTradeId),
};

const CHAT_SCREENS = ['talk', 'single'];

async function go(screen, opts = {}) {
  const prev = state.screen;
  if (screen === 'talk' && opts.tradeId) {
    if (state.talkTradeId !== opts.tradeId) resetDraft();
    state.talkTradeId = opts.tradeId;
  }
  if (CHAT_SCREENS.includes(screen) && CHAT_SCREENS.includes(prev) && screen !== prev) resetDraft();
  state.screen = screen;
  if ((screen === 'talk' || screen === 'settings') && !opts.fromPop) history.pushState({ screen }, '');
  render(CHAT_SCREENS.includes(screen) ? 'bottom' : 'top');
  const loader = LOADERS[screen];
  if (!loader) return;
  try {
    await loader();
    if (state.screen !== screen) return;
    refreshMain(screen === 'single' && state.jump ? 'jump' : CHAT_SCREENS.includes(screen) ? 'bottom' : 'keep');
    refreshTop();
    refreshChips();
  } catch (e) {
    fail(e, '読み込みに失敗');
  }
}

async function goHome(fromPop = false) {
  const prev = state.screen === 'talk' ? tradesById.get(state.talkTradeId) : null;
  if (prev && isEmptyTrade(prev)) {
    // 何も書かずに戻ったトレードは消しておく
    const { error } = await sb.from('trades').delete().eq('id', prev.id);
    if (!error) dropTrade(prev.id);
  }
  go(state.view, { fromPop });
}

function back() {
  if (history.state && history.state.screen) history.back();
  else goHome();
}

window.addEventListener('popstate', () => {
  if (state.screen === 'talk' || state.screen === 'settings') goHome(true);
});

function setView(v) {
  state.view = v;
  state.appendTo = null;
  if (v !== 'single') state.jump = null;
  if (state.screen === 'settings') { refreshMain('keep'); return Promise.resolve(); }
  return go(v);
}

function resetDraft() {
  for (const f of state.draft.files) URL.revokeObjectURL(f.url);
  state.draft = { text: '', files: [], sentAt: null };
}

// ---------------------------------------------------------
// データの読み込み
// ---------------------------------------------------------
async function loadSettings() {
  const { data, error } = await sb.from('user_settings').select('*').maybeSingle();
  if (error) throw error;
  if (data) {
    state.settings = {
      tags: data.tags || [],
      symbols: data.symbols && data.symbols.length ? data.symbols : [...DEFAULT_SYMBOLS],
    };
  } else {
    state.settings = { tags: [], symbols: [...DEFAULT_SYMBOLS] };
    await saveSettings();
  }
}

async function saveSettings() {
  const { error } = await sb.from('user_settings').upsert({
    user_id: state.user.id,
    tags: state.settings.tags,
    symbols: state.settings.symbols,
  });
  if (error) fail(error, '設定の保存に失敗');
}

/** 一覧のサムネイル用に、各トレードの最初の画像を探す */
async function loadCovers(trades) {
  const ids = trades.map((t) => t.id);
  if (!ids.length) return;
  const { data, error } = await sb.from('messages').select('trade_id,images')
    .in('trade_id', ids)
    .order('sent_at', { ascending: true });
  if (error) return;
  const cover = new Map();
  for (const r of data || []) {
    if (!cover.has(r.trade_id) && r.images && r.images.length) cover.set(r.trade_id, r.images[0]);
  }
  for (const t of trades) t.cover = cover.get(t.id) || null;
}

async function loadTrades(reset) {
  const from = reset ? 0 : state.trades.length;
  const { data, error } = await sb.from('trades').select('*')
    .order('last_message_at', { ascending: false })
    .range(from, from + PAGE);
  if (error) throw error;
  const gone = await sweepEmpty(data.slice(0, PAGE));
  const page = data.slice(0, PAGE).filter((t) => !gone.has(t.id)).map(canon);
  await loadCovers(page);
  state.trades = reset ? page : [...state.trades, ...page];
  state.tradesHasMore = data.length > PAGE;
  state.loaded.list = true;
}

async function loadMessagesFor(ids) {
  if (!ids.length) return;
  const { data, error } = await sb.from('messages').select('*')
    .in('trade_id', ids)
    .order('sent_at', { ascending: true });
  if (error) throw error;
  const fresh = new Map(ids.map((id) => [id, []]));
  for (const m of data) fresh.get(m.trade_id)?.push(m);
  for (const [id, list] of fresh) {
    // 送信中のものは消さずに残す
    const pending = (messagesByTrade.get(id) || []).filter((x) => x.pending);
    const merged = [...list, ...pending];
    sortMsgs(merged);
    messagesByTrade.set(id, merged);
  }
}

// ホームのカレンダー：表示している月のトレードを、日ごとにまとめる
async function loadCalendar() {
  const { y, m } = state.cal;
  const from = new Date(y, m, 1);
  const to = new Date(y, m + 1, 1);
  const { data, error } = await sb.from('trades')
    .select('id,symbol,direction,result,rule_kept,rr,started_at,created_at')
    .gte('started_at', from.toISOString())
    .lt('started_at', to.toISOString())
    .order('started_at', { ascending: true });
  if (error) throw error;
  const days = new Map();
  for (const t of data || []) {
    const k = dayKey(t.started_at || t.created_at);
    if (!days.has(k)) days.set(k, []);
    days.get(k).push(t);
  }
  if (state.cal.y !== y || state.cal.m !== m) return; // 読み込み中に月を変えた
  state.cal.days = days;
  state.cal.list = data || [];
  state.cal.loaded = true;
}

// 区切り型で、カレンダーで選んだ日まで、さかのぼって読み込む
async function loadBackTo(jump) {
  const has = () => state.singleTrades.some((t) => dayKey(t.started_at || t.created_at) === jump.key);
  let guard = 0;
  while (state.singleHasMore && guard++ < 40) {
    const oldest = state.singleTrades[0];
    if (oldest && new Date(oldest.created_at) <= jump.start && has()) break;
    await loadSingle(false);
  }
}

async function loadSingle(reset) {
  const before = reset ? null : state.singleTrades[0]?.created_at;
  let q = sb.from('trades').select('*').order('created_at', { ascending: false }).limit(PAGE + 1);
  if (before) q = q.lt('created_at', before);
  const { data, error } = await q;
  if (error) throw error;
  const gone = await sweepEmpty(data.slice(0, PAGE));
  const page = data.slice(0, PAGE).reverse().filter((t) => !gone.has(t.id)).map(canon);
  await loadMessagesFor(page.map((t) => t.id));
  state.singleTrades = reset ? page : [...page, ...state.singleTrades];
  state.singleHasMore = data.length > PAGE;
  state.loaded.single = true;
}

async function loadTalk(id) {
  const [tr, ms] = await Promise.all([
    sb.from('trades').select('*').eq('id', id).maybeSingle(),
    sb.from('messages').select('*').eq('trade_id', id).order('sent_at', { ascending: true }),
  ]);
  if (tr.error) throw tr.error;
  if (ms.error) throw ms.error;
  if (!tr.data) {
    toast('このトレードは見つからんかった');
    dropTrade(id);
    goHome();
    return;
  }
  canon(tr.data);
  const pending = (messagesByTrade.get(id) || []).filter((x) => x.pending);
  const merged = [...ms.data, ...pending];
  sortMsgs(merged);
  messagesByTrade.set(id, merged);
}

// ---------------------------------------------------------
// 受け取り：iPad のショートカットから届いた画像（JPEG など）を WebP に直す
// 受け取り役（Apps Script）は「ユーザーID/inbox/」に置くので、そこにあるものを直して、
// 記録の中の画像の場所を書き換えて、元のファイルは消す。
// ---------------------------------------------------------
let convertingInbox = false;

async function convertInbox() {
  if (convertingInbox || !state.user || !sb) return false;
  convertingInbox = true;
  let changed = false;
  try {
    const uid = state.user.id;
    const { data: files, error } = await sb.storage.from(BUCKET).list(`${uid}/inbox`, { limit: 100 });
    if (error || !files?.length) return false;
    for (const f of files) {
      if (!f.name || f.name.startsWith('.')) continue;
      const oldPath = `${uid}/inbox/${f.name}`;
      try {
        const { data: rows, error: se } = await sb.from('messages').select('id,trade_id,images').contains('images', [oldPath]).limit(1);
        if (se || !rows?.length) continue;
        const m = rows[0];
        const { data: blob, error: de } = await sb.storage.from(BUCKET).download(oldPath);
        if (de || !blob) continue;
        const { blob: webp, width, height } = await compressImage(blob);
        const newPath = `${uid}/${m.trade_id}/${crypto.randomUUID()}_${width}x${height}.webp`;
        const up = await sb.storage.from(BUCKET).upload(newPath, webp, { contentType: 'image/webp', upsert: false });
        if (up.error) continue;
        const images = (m.images || []).map((p) => (p === oldPath ? newPath : p));
        // ほかの端末が先に直していたら（もう古い場所が入ってなかったら）、今作ったほうを消す
        const { data: upd, error: ue } = await sb.from('messages').update({ images })
          .eq('id', m.id).contains('images', [oldPath]).select('id');
        if (ue || !upd?.length) {
          await sb.storage.from(BUCKET).remove([newPath]);
          continue;
        }
        await sb.storage.from(BUCKET).remove([oldPath]);
        const local = (messagesByTrade.get(m.trade_id) || []).find((x) => x.id === m.id);
        if (local) local.images = images;
        changed = true;
      } catch (e) {
        console.warn('受け取った画像の変換に失敗', oldPath, e);
      }
    }
  } catch (e) {
    console.warn('受け取りの確認に失敗', e);
  } finally {
    convertingInbox = false;
  }
  return changed;
}

async function refreshCurrent() {
  const loader = LOADERS[state.screen];
  if (!loader || state.sending) return;
  try {
    await loader();
    refreshMain('auto');
    refreshTop();
    refreshChips();
  } catch (e) {
    fail(e, '更新に失敗');
  }
}

// ---------------------------------------------------------
// トレードを作る・変える・消す
// ---------------------------------------------------------
/** 区切り型で「追記」を押したトレード（なければ null） */
function appendTarget() {
  if (state.screen !== 'single' || !state.appendTo) return null;
  const t = tradesById.get(state.appendTo);
  return t && state.singleTrades.includes(t) ? t : null;
}

/** 書く先のトレード。区切り型で追記中でなければ null（送ると新しいトレードになる） */
function targetTrade() {
  if (state.screen === 'talk') return tradesById.get(state.talkTradeId) || null;
  if (state.screen === 'single') return appendTarget();
  return null;
}

/** ボタンが表しているもの（区切り型で追記中でなければ、これから作る新しいトレード） */
function chipTarget() {
  return targetTrade() || (state.screen === 'single' ? state.newTrade : null);
}

function clearNewTrade() {
  state.newTrade = { symbol: null, direction: null, result: null, rule_kept: null, rr: null, tags: [] };
}

/** 追記先を切り替える（null なら、次に送ったものは新しいトレードになる） */
function setAppendTo(id) {
  const same = (id || null) === state.appendTo;
  state.appendTo = id || null;
  if (!same) {
    refreshChips();
    refreshMain(state.appendTo ? 'anchor' : 'keep');
  }
  const ta = $app.querySelector('.composer textarea');
  if (state.appendTo) ta?.focus();
  else ta?.blur();
}

async function createTrade(fields = {}) {
  const { data, error } = await sb.from('trades').insert({ ...fields, id: crypto.randomUUID() }).select().single();
  if (error) throw error;
  const t = canon(data);
  messagesByTrade.set(t.id, []);
  state.trades.unshift(t);
  state.singleTrades.push(t);
  return t;
}

async function setTradeField(key, value) {
  let t = targetTrade();
  if (!t && state.screen === 'single') {
    // まだ送ってない新しいトレード：送るときにまとめて保存する
    state.newTrade[key] = value;
    refreshChips();
    return;
  }
  try {
    if (!t) t = await createTrade();
    const before = t[key];
    t[key] = value;
    refreshChrome();
    markSaving(t.id, key, 1);
    const { error } = await sb.from('trades').update({ [key]: value }).eq('id', t.id);
    markSaving(t.id, key, -1);
    if (error) {
      t[key] = before;
      refreshChrome();
      throw error;
    }
  } catch (e) {
    fail(e, '保存に失敗');
  }
}

async function toggleTag(tag) {
  let t = targetTrade();
  if (!t && state.screen === 'single') {
    const nt = state.newTrade;
    nt.tags = nt.tags.includes(tag) ? nt.tags.filter((x) => x !== tag) : [...nt.tags, tag];
    refreshChips();
    return;
  }
  try {
    if (!t) t = await createTrade();
    const before = [...(t.tags || [])];
    t.tags = before.includes(tag) ? before.filter((x) => x !== tag) : [...before, tag];
    refreshChrome();
    markSaving(t.id, 'tags', 1);
    const { error } = await sb.from('trades').update({ tags: t.tags }).eq('id', t.id);
    markSaving(t.id, 'tags', -1);
    if (error) {
      t.tags = before;
      refreshChrome();
      throw error;
    }
  } catch (e) {
    fail(e, '保存に失敗');
  }
}

async function deleteTrade(t) {
  const ok = await confirmSheet('このトレードを丸ごと削除する？\nメッセージと画像も全部消えて、元に戻せへん。', '削除する');
  if (!ok) return;
  try {
    const { data, error } = await sb.from('messages').select('images').eq('trade_id', t.id);
    if (error) throw error;
    const paths = data.flatMap((r) => r.images || []);
    const del = await sb.from('trades').delete().eq('id', t.id);
    if (del.error) throw del.error;
    dropTrade(t.id);
    if (paths.length) await removeImages(paths);
    toast('削除した');
    back();
  } catch (e) {
    fail(e, '削除に失敗');
  }
}

// ---------------------------------------------------------
// 送信
// ---------------------------------------------------------
function addFiles(fileList) {
  for (const file of fileList) {
    if (file.type && !file.type.startsWith('image/')) continue;
    state.draft.files.push({ file, url: URL.createObjectURL(file) });
  }
  refreshExtra();
}

function setPendingNote(m, note) {
  m.note = note;
  const el = $app.querySelector(`[data-mid="${m.id}"] .entry-time`);
  if (el) el.textContent = note;
}

function setSendBusy(busy) {
  const btn = $app.querySelector('.sendbtn');
  if (btn) btn.classList.toggle('busy', busy);
}

function updateSendState() {
  const btn = $app.querySelector('.sendbtn');
  if (btn) btn.classList.toggle('idle', !state.draft.text.trim() && !state.draft.files.length);
}

async function send() {
  if (state.sending) return;
  const d = state.draft;
  const text = d.text.trim();
  if (!text && !d.files.length) return;

  state.sending = true;
  const files = d.files;
  const sentAt = d.sentAt || new Date().toISOString();
  const backup = { text: d.text, files: [...files], sentAt: d.sentAt };
  state.draft = { text: '', files: [], sentAt: null };
  const ta = $app.querySelector('.composer textarea');
  if (ta) { ta.value = ''; autoGrow(ta); }
  refreshExtra();
  setSendBusy(true);

  const id = crypto.randomUUID();
  const uploaded = [];
  let pending = null;
  const scrollMode = appendTarget() ? 'anchor' : 'bottom';
  let createdNew = null;
  try {
    let trade = targetTrade();
    if (!trade) {
      // 追記中じゃないときは、送るたびに新しいトレードになる（銘柄などは押しておいたボタンのとおり）
      // 選んだ項目だけ送る（RR の列がまだないときでも、RR を入れてなければ送れるように）
      const fields = {};
      if (state.screen === 'single') {
        for (const k of ['symbol', 'direction', 'result', 'rule_kept', 'rr']) {
          if (state.newTrade[k] != null) fields[k] = state.newTrade[k];
        }
        if (state.newTrade.tags.length) fields.tags = state.newTrade.tags;
      }
      trade = await createTrade(fields);
      createdNew = trade;
    }
    pending = {
      id, trade_id: trade.id, body: text, images: [], localImages: files.map((f) => f.url),
      sent_at: sentAt, pending: true, note: files.length ? '画像を準備中…' : '送信中…',
    };
    pushMessage(pending);
    refreshMain(scrollMode);
    for (let i = 0; i < files.length; i++) {
      setPendingNote(pending, `画像 ${i + 1}/${files.length} を送信中…`);
      uploaded.push(await uploadImage(files[i], trade.id));
    }
    setPendingNote(pending, '保存中…');
    const { data, error } = await sb.from('messages')
      .insert({ id, trade_id: trade.id, body: text, images: uploaded, sent_at: sentAt })
      .select().single();
    if (error) throw error;
    replaceMessage(id, data);
    if (createdNew && state.screen === 'single') clearNewTrade();
  } catch (e) {
    if (uploaded.length) removeImages(uploaded).catch(() => {});
    if (pending) removeMessage(id);
    // この送信で作ったトレードは、中身が入らんかったので消しておく（ボタンの選択は残す）
    if (createdNew) {
      dropTrade(createdNew.id);
      sb.from('trades').delete().eq('id', createdNew.id).then(() => {}, () => {});
    }
    state.draft = backup;
    const ta2 = $app.querySelector('.composer textarea');
    if (ta2) { ta2.value = backup.text; autoGrow(ta2); }
    refreshExtra();
    fail(e, '送信に失敗');
  } finally {
    state.sending = false;
    setSendBusy(false);
    refreshMain(scrollMode);
    refreshChips();
    refreshTop();
  }
}

// ---------------------------------------------------------
// メッセージの編集・削除
// ---------------------------------------------------------
function openMessageMenu(m) {
  actionSheet([
    ['画像・日時も編集', () => { if (state.editing === m.id) stopInlineEdit(); openEditSheet(m); }],
    m.body ? ['文字をコピー', async () => {
      try { await navigator.clipboard.writeText(m.body); toast('コピーした'); } catch { toast('コピーできんかった'); }
    }] : null,
    ['削除', () => deleteMessage(m), 'danger'],
  ]);
}

async function deleteMessage(m) {
  const ok = await confirmSheet('このメッセージを削除する？', '削除する');
  if (!ok) return;
  try {
    const { error } = await sb.from('messages').delete().eq('id', m.id);
    if (error) throw error;
    removeMessage(m.id);
    if (m.images.length) await removeImages(m.images);
    if (state.editing === m.id) { state.editing = null; state.editDraft = ''; }
    // 最後の1つやったら、空になったトレードも消す
    const gone = await deleteTradeIfEmpty(m.trade_id).catch(() => false);
    toast('削除した');
    if (gone && state.screen === 'talk' && state.talkTradeId === m.trade_id) {
      back();
      return;
    }
    refreshMain('keep');
    refreshTop();
    refreshChips();
  } catch (e) {
    fail(e, '削除に失敗');
  }
}

function openEditSheet(m) {
  const ed = { keep: [...m.images], add: [] };
  const ta = h('textarea', { class: 'sinput', rows: '5' });
  ta.value = m.body;
  const dt = h('input', { type: 'datetime-local', class: 'sinput' });
  const originalLocal = toLocalInput(m.sent_at);
  dt.value = originalLocal;
  const file = h('input', {
    type: 'file', accept: 'image/*', multiple: true, hidden: true,
    onchange: (e) => {
      for (const f of e.target.files) ed.add.push({ file: f, url: URL.createObjectURL(f) });
      e.target.value = '';
      drawImgs();
    },
  });
  const imgsBox = h('div', { class: 'attach', style: 'padding-left:0' });
  function drawImgs() {
    imgsBox.replaceChildren(
      ...ed.keep.map((p, i) => {
        const img = h('img', { alt: '' });
        img.dataset.path = p;
        return h('div', { class: 'th' }, img,
          h('button', { class: 'rm', 'aria-label': '画像を外す', onclick: () => { ed.keep.splice(i, 1); drawImgs(); } }, icon('x')));
      }),
      ...ed.add.map((f, i) => h('div', { class: 'th' }, h('img', { src: f.url, alt: '' }),
        h('button', { class: 'rm', 'aria-label': '画像を外す', onclick: () => { ed.add.splice(i, 1); drawImgs(); } }, icon('x')))),
      h('button', { class: 'addimg', 'aria-label': '画像を追加', onclick: () => file.click() }, icon('plus')),
    );
    hydrateImages(imgsBox);
  }
  drawImgs();

  const saveBtn = h('button', { class: 'btn' }, '保存');
  saveBtn.addEventListener('click', async () => {
    if (!dt.value) { toast('日時を入れてな'); return; }
    const body = ta.value.trim();
    if (!body && !ed.keep.length && !ed.add.length) { toast('文字か画像のどっちかは残してな'); return; }
    saveBtn.disabled = true;
    saveBtn.textContent = '保存中…';
    const uploaded = [];
    try {
      for (let i = 0; i < ed.add.length; i++) {
        saveBtn.textContent = `画像 ${i + 1}/${ed.add.length} を送信中…`;
        uploaded.push(await uploadImage(ed.add[i], m.trade_id));
      }
      // 日時の欄をさわってないときは、元の日時（秒まで）をそのまま残す
      const sentAt = dt.value === originalLocal ? m.sent_at : fromLocalInput(dt.value);
      const patch = { body, sent_at: sentAt, images: [...ed.keep, ...uploaded], edited: true };
      const { data, error } = await sb.from('messages').update(patch).eq('id', m.id).select().single();
      if (error) throw error;
      const removed = m.images.filter((p) => !ed.keep.includes(p));
      replaceMessage(m.id, data);
      closeSheet();
      refreshMain('keep');
      refreshTop();
      toast('保存した');
      if (removed.length) removeImages(removed).catch((e) => fail(e, '古い画像の削除に失敗'));
    } catch (e) {
      if (uploaded.length) removeImages(uploaded).catch(() => {});
      saveBtn.disabled = false;
      saveBtn.textContent = '保存';
      fail(e, '保存に失敗');
    }
  });

  openSheet(h('div', { class: 'sheet' },
    h('p', { class: 'stitle' }, 'メッセージを編集'),
    h('label', { class: 'field' }, h('span', {}, '文字'), ta),
    h('label', { class: 'field' }, h('span', {}, '日時'), dt),
    h('div', { class: 'field' }, h('span', {}, '画像'), imgsBox),
    file,
    saveBtn,
    h('button', { class: 'sbtn muted', onclick: closeSheet }, 'キャンセル')));
}

// ---------------------------------------------------------
// 下から出てくるシート
// ---------------------------------------------------------
let sheetOnClose = null;

function openSheet(node, onClose = null) {
  if (sheetOnClose) { const f = sheetOnClose; sheetOnClose = null; f(); }
  sheetOnClose = onClose;
  const bd = h('div', { class: 'backdrop' }, node);
  bd.addEventListener('click', (e) => { if (e.target === bd) closeSheet(); });
  $layer.replaceChildren(bd);
}

function closeSheet() {
  $layer.replaceChildren();
  if (sheetOnClose) { const f = sheetOnClose; sheetOnClose = null; f(); }
}

function actionSheet(items) {
  openSheet(h('div', { class: 'sheet' },
    items.filter(Boolean).map(([label, fn, cls]) =>
      h('button', { class: `sbtn ${cls || ''}`, onclick: () => { closeSheet(); fn(); } }, label)),
    h('button', { class: 'sbtn muted', onclick: closeSheet }, 'キャンセル')));
}

function confirmSheet(title, okLabel) {
  return new Promise((resolve) => {
    let answered = false;
    const answer = (v) => { if (!answered) { answered = true; resolve(v); } };
    openSheet(h('div', { class: 'sheet' },
      h('p', { class: 'stitle', style: 'white-space:pre-line;font-size:17px' }, title),
      h('button', { class: 'sbtn danger', onclick: () => { answer(true); closeSheet(); } }, okLabel),
      h('button', { class: 'sbtn muted', onclick: () => { answer(false); closeSheet(); } }, 'キャンセル')),
    () => answer(false));
  });
}

function openWhenSheet() {
  const dt = h('input', { type: 'datetime-local', class: 'sinput' });
  dt.value = toLocalInput(state.draft.sentAt || new Date());
  openSheet(h('div', { class: 'sheet' },
    h('p', { class: 'stitle' }, '記録の日時'),
    h('p', { class: 'hint', style: 'text-align:center' }, 'ふだんは送った時間になる。昨日のトレードを今書くときとかに変えてな。'),
    dt,
    h('button', {
      class: 'btn',
      onclick: () => {
        if (!dt.value) return;
        state.draft.sentAt = fromLocalInput(dt.value);
        closeSheet();
        refreshExtra();
      },
    }, 'この日時にする'),
    state.draft.sentAt ? h('button', {
      class: 'sbtn',
      onclick: () => { state.draft.sentAt = null; closeSheet(); refreshExtra(); },
    }, '今に戻す') : null,
    h('button', { class: 'sbtn muted', onclick: closeSheet }, 'キャンセル')));
}

function openTagSheet() {
  const draw = () => {
    const t = chipTarget();
    const tags = state.settings.tags;
    const input = h('input', { class: 'sinput', placeholder: '新しいタグ（例：FVG）', enterkeyhint: 'done' });
    const add = async () => {
      const v = input.value.trim().replace(/^#/, '');
      if (!v) return;
      if (!state.settings.tags.includes(v)) {
        state.settings.tags.push(v);
        await saveSettings();
      }
      draw();
    };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } });
    openSheet(h('div', { class: 'sheet' },
      h('p', { class: 'stitle' }, '根拠タグ'),
      tags.length
        ? h('div', { class: 'tagwrap' }, tags.map((tag) => {
          const on = !!t?.tags?.includes(tag);
          return h('button', { class: `cpill${on ? ' on' : ''}`, onclick: () => toggleTag(tag).then(draw) }, `#${tag}`);
        }))
        : h('p', { class: 'hint', style: 'text-align:center' }, 'まだタグがない。下で追加してな。'),
      h('div', { class: 'addrow' }, input, h('button', { class: 'btn small', onclick: add }, '追加')),
      h('button', { class: 'sbtn muted', onclick: closeSheet }, '閉じる')));
  };
  draw();
}

function openTradeMenu(t) {
  if (!t) return;
  actionSheet([['このトレードを削除', () => deleteTrade(t), 'danger']]);
}

// ---------------------------------------------------------
// 画像ビューア（左右にスワイプで次の画像・タップで拡大）
// ---------------------------------------------------------
function openViewer(paths, index) {
  let i = index;
  const img = h('img', { alt: '' });
  const count = h('span', { class: 'vcount' });
  const viewer = h('div', { class: 'viewer', role: 'dialog', 'aria-label': '画像' });
  // 切り替えのときに画面が真っ白・真っ暗に光らんように、
  // 次の画像は裏で読み込み・展開まで済ませてから、前の画像と入れ替える（となりの画像も先に読んでおく）
  const ready = new Map(); // パス → 展開まで済んだ URL
  const prep = async (p) => {
    if (ready.has(p)) return ready.get(p);
    const [url] = await signedUrls([p]);
    if (!url) return null;
    const pre = new Image();
    pre.src = url;
    try { await pre.decode(); } catch { /* 展開に失敗しても、そのまま出す */ }
    ready.set(p, url);
    return url;
  };
  let turn = 0;
  const show = async (dir = 0) => {
    const my = ++turn;
    count.textContent = `${i + 1} / ${paths.length}`;
    viewer.classList.remove('zoom');
    try {
      const url = await prep(paths[i]);
      if (my !== turn || !url) return;
      img.src = url;
      if (dir && img.animate) {
        img.animate([{ transform: `translateX(${dir * 36}px)` }, { transform: 'none' }],
          { duration: 200, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' });
      }
    } catch (e) {
      fail(e, '画像の読み込みに失敗');
    }
    if (paths.length > 1) {
      for (const d of [1, -1]) prep(paths[(i + d + paths.length) % paths.length]).catch(() => {});
    }
  };
  const move = (d) => {
    if (paths.length < 2) return;
    i = (i + d + paths.length) % paths.length;
    show(d);
  };
  const body = h('div', { class: 'vbody' }, img);
  img.addEventListener('click', () => viewer.classList.toggle('zoom'));
  let sx = null;
  body.addEventListener('touchstart', (e) => {
    sx = !viewer.classList.contains('zoom') && e.touches.length === 1 ? e.touches[0].clientX : null;
  }, { passive: true });
  body.addEventListener('touchend', (e) => {
    if (sx == null) return;
    const dx = e.changedTouches[0].clientX - sx;
    sx = null;
    if (Math.abs(dx) > 50) move(dx < 0 ? 1 : -1);
  });
  viewer.append(
    h('div', { class: 'vbar' },
      count,
      h('span', { class: 'vhint' }, paths.length > 1 ? 'タップで拡大 ・ 左右にスワイプ' : 'タップで拡大')),
    body,
    h('div', { class: 'vnav' },
      h('button', { class: 'iconbtn', 'aria-label': '前の画像', disabled: paths.length < 2, onclick: () => move(-1) }, icon('left')),
      h('button', { class: 'vclose', onclick: () => $layer.replaceChildren() }, icon('x'), '閉じる'),
      h('button', { class: 'iconbtn', 'aria-label': '次の画像', disabled: paths.length < 2, onclick: () => move(1) }, icon('right'))),
  );
  $layer.replaceChildren(viewer);
  show();
}

// ---------------------------------------------------------
// 長押し
// ---------------------------------------------------------
function attachLongPress(el, fn) {
  let timer = null;
  let sx = 0;
  let sy = 0;
  let fired = false;
  const clear = () => { clearTimeout(timer); timer = null; };
  el.addEventListener('pointerdown', (e) => {
    fired = false;
    sx = e.clientX;
    sy = e.clientY;
    clear();
    timer = setTimeout(() => {
      fired = true;
      if (navigator.vibrate) navigator.vibrate(15);
      fn();
    }, LONG_PRESS_MS);
  });
  el.addEventListener('pointermove', (e) => {
    if (timer && Math.hypot(e.clientX - sx, e.clientY - sy) > 10) clear();
  });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach((t) => el.addEventListener(t, clear));
  el.addEventListener('scroll', clear, true);
  el.addEventListener('click', (e) => {
    if (fired) { e.stopPropagation(); e.preventDefault(); fired = false; }
  }, true);
  el.addEventListener('contextmenu', (e) => e.preventDefault());
}

// ---------------------------------------------------------
// 部品：トレードの見出し・日付の区切り
// ---------------------------------------------------------
function sessionHead(t, { link = false } = {}) {
  const d = new Date(t.started_at || t.created_at);
  const wd = d.getDay();
  const date = h('div', { class: 'session-date' },
    h('span', {}, `${d.getMonth() + 1}月${d.getDate()}日 `, h('span', { class: wdClass(wd).trim() }, `${WD[wd]}曜日`)));
  const chev = link ? icon('right') : null;
  if (chev) chev.classList.add('session-chev');
  const title = h('h2', { class: `session-title${t.symbol ? '' : ' none'}` },
    t.symbol || '銘柄なし',
    t.direction ? h('span', { class: 'dir' }, dirLabel(t.direction)) : null,
    chev);
  const badges = tradeBadges(t);
  const parts = [date, title, badges.length ? h('div', { class: 'badges center' }, badges) : null];
  const day = dayKey(t.started_at || t.created_at);
  if (!link) return h('header', { class: 'session', dataset: { day } }, parts);
  return h('button', {
    class: 'session link',
    dataset: { day },
    'aria-label': `${tradeTitle(t)}を開く`,
    onclick: () => go('talk', { tradeId: t.id }),
  }, parts);
}

function daySepEl(v) {
  const d = new Date(v);
  const y = d.getFullYear() !== new Date().getFullYear() ? `${d.getFullYear()}年` : '';
  const wd = d.getDay();
  return h('div', { class: 'daysep' },
    h('span', {}, `${y}${d.getMonth() + 1}月${d.getDate()}日 `, h('span', { class: `wd${wdClass(wd)}` }, `${WD[wd]}曜日`)));
}

// ---------------------------------------------------------
// 部品：記録（真ん中揃え・画像は横スクロール）
// ---------------------------------------------------------
/** skipDay：トレードの見出しと同じ日なら、最初の日付の区切りは出さない */
// 同じトレードの記録は、1つの箱にまとめる。箱の中で、記録ごとに時刻を付けて区切る。
// skipDay：トレードの最初の日。それとちがう日の記録は、時刻の前に日付も付ける。
// opts.tid があると、箱をタップしたときにそのトレードに追記できる（区切り型）。
// opts.sel のときは、箱のふちを色付きにする（いま追記中のトレード）。
function renderEntries(msgs, skipDay = null, opts = {}) {
  if (!msgs.length) return [];
  const box = h('div', {
    class: `tbox${opts.tid ? ' tappable' : ''}${opts.sel ? ' sel' : ''}`,
    dataset: opts.tid ? { tid: opts.tid } : {},
  });
  for (const m of msgs) box.append(renderEntry(m, skipDay));
  return [box];
}

function renderEntry(m, skipDay = null) {
  const imgs = m.pending ? m.localImages : m.images;
  const el = h('article', { class: `entry${m.pending ? ' pending' : ''}`, dataset: { mid: m.id } });
  let when = '';
  if (!m.pending) {
    const d = new Date(m.sent_at);
    const other = skipDay && dayKey(m.sent_at) !== skipDay;
    when = `${other ? `${d.getMonth() + 1}月${d.getDate()}日  ` : ''}${fmtTime(m.sent_at)}${m.edited ? '  ·  編集済' : ''}`;
  }
  el.append(h('div', { class: 'entry-time' }, m.pending ? (m.note || '送信中…') : when));
  if (imgs.length) el.append(renderReel(m, imgs));
  if (state.editing === m.id && !m.pending) {
    el.classList.add('editing');
    el.append(inlineEditor(m));
  } else if (m.body) {
    el.append(h('div', { class: 'entry-text' }, m.body));
  }
  // 長押し → その場で文字を直す（画面は描き直さず、文章のところだけ入力欄に入れ替える）
  if (!m.pending) attachLongPress(el, () => startInlineEdit(findMessage(m.id) || m, el));
  return el;
}

// ---------------------------------------------------------
// その場で文字を直す（長押し）
// ---------------------------------------------------------
function startInlineEdit(m, el) {
  if (state.editing === m.id) return;
  if (state.editing) {
    if (state.editDraft !== (findMessage(state.editing)?.body || '')) {
      toast('先に、直してる途中の文を保存するかやめるかしてな');
      return;
    }
    restoreInline();
  }
  state.editing = m.id;
  state.editDraft = m.body || '';
  const txt = el.querySelector(':scope > .entry-text');
  const ed = inlineEditor(m);
  if (txt) txt.replaceWith(ed); else el.append(ed);
  el.classList.add('editing');
  const ta = ed.querySelector('textarea');
  ta.focus({ preventScroll: true });
  ta.setSelectionRange(ta.value.length, ta.value.length);
  // キーボードが出て見える所がせまくなったら、「保存」のボタンまで見えるところまでだけ動かす
  const reveal = () => { if (ed.isConnected) ed.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); };
  setTimeout(reveal, 350);
  window.visualViewport?.addEventListener('resize', reveal, { once: true });
}

// 入力欄を元の文章に戻す（text があれば、その文章にする）
function restoreInline(text = null) {
  const ed = $app.querySelector('.inline-edit');
  if (!ed) return;
  const el = ed.closest('.entry');
  const m = findMessage(state.editing);
  const body = text != null ? text : (m?.body || '');
  if (body) ed.replaceWith(h('div', { class: 'entry-text' }, body)); else ed.remove();
  el?.classList.remove('editing');
}

function stopInlineEdit() {
  restoreInline();
  state.editing = null;
  state.editDraft = '';
}

function findMessage(id) {
  for (const l of messagesByTrade.values()) {
    const m = l.find((x) => x.id === id);
    if (m) return m;
  }
  return null;
}

// 直してる途中に、ほかの所をタップしたとき：変えてたら保存、変えてなければそのまま閉じる。
// 直してなかったら false（ふつうのタップとして扱う）
function finishInlineEdit() {
  if (!state.editing) return false;
  const m = findMessage(state.editing);
  const btn = $app.querySelector('.inline-edit .ie-save');
  if (btn?.disabled) return true; // 保存中
  const body = state.editDraft.trim();
  if (!m || body === (m.body || '').trim()) {
    stopInlineEdit();
  } else if (!body && !m.images.length) {
    toast('空にはできへんから、元に戻した');
    stopInlineEdit();
  } else if (btn) {
    saveInlineEdit(m, btn);
  } else {
    stopInlineEdit();
  }
  return true;
}

// 入力欄の外をタップしたら、直すのを終わる（区切り・トークの両方）
function watchInlineOutside(main) {
  main.addEventListener('click', (e) => {
    if (!state.editing || e.target.closest('.inline-edit')) return;
    finishInlineEdit();
  }, true);
}

async function saveInlineEdit(m, btn) {
  const body = state.editDraft.trim();
  if (body === (m.body || '').trim()) { stopInlineEdit(); return; }
  if (!body && !m.images.length) { toast('文字を全部消すなら、「その他」→「削除」でな'); return; }
  btn.disabled = true;
  btn.textContent = '保存中…';
  try {
    const { data, error } = await sb.from('messages').update({ body, edited: true }).eq('id', m.id).select().single();
    if (error) throw error;
    const el = $app.querySelector('.inline-edit')?.closest('.entry');
    replaceMessage(m.id, data);
    restoreInline(data.body);
    state.editing = null;
    state.editDraft = '';
    // 時刻のところに「編集済」を付ける
    const t = el?.querySelector('.entry-time');
    if (t && !t.textContent.endsWith('編集済')) t.textContent += '  ·  編集済';
    toast('保存した');
  } catch (e) {
    btn.disabled = false;
    btn.textContent = '保存';
    fail(e, '保存に失敗');
  }
}

function inlineEditor(m) {
  const ta = h('textarea', { class: 'entry-text', rows: 1, 'aria-label': '文字を直す', placeholder: '文字を書く' });
  ta.value = state.editDraft;
  const grow = () => { ta.style.height = 'auto'; ta.style.height = `${ta.scrollHeight}px`; };
  ta.addEventListener('input', () => { state.editDraft = ta.value; grow(); });
  requestAnimationFrame(grow);
  const save = h('button', { class: 'ie-save', onclick: () => saveInlineEdit(m, save) }, '保存');
  return h('div', { class: 'inline-edit' },
    ta,
    h('div', { class: 'ie-bar' },
      h('button', { class: 'ie-more', onclick: () => openMessageMenu(m) }, 'その他'),
      h('span', { class: 'dock-space' }),
      h('button', { class: 'ie-cancel', onclick: stopInlineEdit }, 'やめる'),
      save));
}

function renderReel(m, imgs) {
  const reel = h('div', { class: `reel${imgs.length === 1 ? ' single' : ''}` });
  // いちばん横長の画像がまるごと入る高さにする（大きさが分からん画像は 4:3 として計算）
  const maxAr = Math.min(1.9, Math.max(...imgs.map((p) => {
    const d = m.pending ? null : dimsOf(p);
    return d ? d.w / d.h : 4 / 3;
  })));
  reel.style.setProperty('--max-ar', maxAr.toFixed(4));
  imgs.forEach((p, i) => {
    const shot = h('button', {
      class: 'shot',
      'aria-label': `画像${i + 1}を大きく見る`,
      onclick: () => { if (!m.pending) openViewer(m.images, i); },
    });
    const dims = m.pending ? null : dimsOf(p);
    if (dims) shot.style.setProperty('--ar', (dims.w / dims.h).toFixed(4));
    const img = h('img', { alt: `画像${i + 1}`, draggable: 'false' });
    img.addEventListener('load', () => {
      if (!dims && img.naturalWidth) shot.style.setProperty('--ar', (img.naturalWidth / img.naturalHeight).toFixed(4));
      stickToBottom(img);
    });
    if (m.pending) img.src = p;
    else img.dataset.path = p;
    shot.append(img);
    if (imgs.length > 1) shot.append(h('span', { class: 'count' }, `${i + 1} / ${imgs.length}`));
    reel.append(shot);
  });
  return reel;
}

// ---------------------------------------------------------
// 部品：入力欄
// ---------------------------------------------------------
function buildTargetNote() {
  const t = appendTarget();
  if (!t) return h('div', { class: 'target-note', hidden: true });
  return h('div', { class: 'target-note' },
    icon('pen'),
    h('span', { class: 't' }, `${tradeTitle(t)} に追記中`),
    h('button', { 'aria-label': '追記をやめて、いちばん下のトレードに書く', onclick: () => setAppendTo(null) }, icon('x')));
}

// ボタンの並び（選んだら、次のまとまりが自動で横にスライドしてくる）
const CHIP_ORDER = ['symbol', 'direction', 'result', 'rule_kept', 'rr', 'tags'];
function nextChip(key) {
  return CHIP_ORDER[CHIP_ORDER.indexOf(key) + 1] || null;
}

function buildRR(t) {
  const has = t?.rr != null;
  const input = h('input', {
    class: `rrin${has ? ` ${rrClass(t.rr)}` : ''}`,
    type: 'text',
    inputmode: 'decimal',
    enterkeyhint: 'done',
    autocomplete: 'off',
    placeholder: '--',
    'aria-label': 'RR（リスクリワード）',
    value: has ? `${t.rr > 0 ? '+' : ''}${fmtNum(t.rr)}` : '',
  });
  const commit = () => {
    const v = parseRR(input.value);
    if (Number.isNaN(v)) {
      toast('RRは「2.4」「-1」みたいに数字で入れてな');
      input.value = has ? `${t.rr > 0 ? '+' : ''}${fmtNum(t.rr)}` : '';
      return;
    }
    const cur = t?.rr ?? null;
    if (v === cur) return;
    if (v != null) state.slideTo = 'tags';
    setTradeField('rr', v);
  };
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); input.blur(); } });
  input.addEventListener('change', commit);
  return h('div', { class: `cgroup rr${has ? ' set' : ''}`, role: 'group', 'aria-label': 'RR', dataset: { key: 'rr' } },
    h('span', { class: 'clabel' }, 'RR'), input, h('span', { class: 'rrsuf' }, 'R'));
}

function buildChips() {
  const t = chipTarget();
  const items = [];
  const group = (label, options, key, colorOf, showLabel = false) => h('div', { class: 'cgroup', role: 'group', 'aria-label': label, dataset: { key } },
    showLabel ? h('span', { class: 'clabel' }, label) : null,
    options.map(([value, text]) => {
      const on = !!t && t[key] === value;
      return h('button', {
        class: `${colorOf ? colorOf(value) : ''}${on ? ' on' : ''}`,
        'aria-pressed': on ? 'true' : 'false',
        onclick: () => {
          if (!on) state.slideTo = nextChip(key);
          setTradeField(key, on ? null : value);
        },
      }, text);
    }));
  items.push(group('銘柄', state.settings.symbols.map((s) => [s, s]), 'symbol'));
  items.push(group('方向', DIRECTIONS, 'direction'));
  items.push(group('結果', RESULTS, 'result', (v) => v));
  items.push(group('ルール', RULES, 'rule_kept', (v) => (v ? 'win' : 'loss'), true));
  items.push(buildRR(t));
  const n = t?.tags?.length || 0;
  items.push(h('button', { class: `cpill${n ? ' on' : ''}`, dataset: { key: 'tags' }, onclick: openTagSheet }, n ? `# 根拠 ${n}` : '# 根拠'));
  const row = h('div', { class: 'chips more' }, items);
  // 右にまだボタンがあるときは、右端をうすくして「横にスクロールできる」と分かるようにする
  const updateFade = () => row.classList.toggle('more', row.scrollLeft + row.clientWidth < row.scrollWidth - 4);
  row.addEventListener('scroll', updateFade, { passive: true });
  requestAnimationFrame(updateFade);
  return row;
}

function buildComposerExtra() {
  const d = state.draft;
  return h('div', { class: 'composer-extra' },
    d.sentAt ? h('div', { class: 'when' }, icon('clock'), `${fmtDateTime(d.sentAt)} の記録として送る`,
      h('button', { class: 'linkbtn', onclick: () => { d.sentAt = null; refreshExtra(); } }, '今に戻す')) : null,
    d.files.length ? h('div', { class: 'attach' }, d.files.map((f, i) => h('div', { class: 'th' },
      h('img', { src: f.url, alt: '' }),
      h('button', {
        class: 'rm',
        'aria-label': '画像を外す',
        onclick: () => { URL.revokeObjectURL(f.url); d.files.splice(i, 1); refreshExtra(); },
      }, icon('x'))))) : null);
}

function composer() {
  const ta = h('textarea', { class: 'input', rows: '1', placeholder: composerPlaceholder(), 'aria-label': 'メッセージ' });
  // 下の入力欄に移ったら、長押しで直してる途中の文も終わる（変えてたら保存）
  ta.addEventListener('focus', () => { if (state.editing) finishInlineEdit(); });
  ta.value = state.draft.text;
  ta.addEventListener('input', () => { state.draft.text = ta.value; autoGrow(ta); updateSendState(); });
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); send(); }
  });
  const file = h('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true });
  file.addEventListener('change', () => { addFiles(file.files); file.value = ''; });
  const idle = !state.draft.text.trim() && !state.draft.files.length;
  const el = h('div', { class: 'composer' },
    buildTargetNote(),
    buildChips(),
    buildComposerExtra(),
    h('div', { class: 'crow' },
      h('button', { class: 'iconbtn', 'aria-label': '画像を付ける', onclick: () => file.click() }, icon('image')),
      h('button', { class: 'iconbtn', 'aria-label': '記録の日時を変える', onclick: openWhenSheet }, icon('clock')),
      ta,
      h('button', { class: `iconbtn sendbtn${idle ? ' idle' : ''}${state.sending ? ' busy' : ''}`, 'aria-label': '送信', onclick: send }, icon('send'))),
    file);
  requestAnimationFrame(() => autoGrow(ta));
  return el;
}

// ---------------------------------------------------------
// 画面：起動中・最初の設定・ログイン
// ---------------------------------------------------------
function bootMain() {
  return h('main', { class: 'main center' }, h('div', { class: 'empty' }, '読み込み中…'));
}

function authHead(title, hint) {
  return h('div', { class: 'auth-head' },
    h('div', { class: 'logo' }, h('img', { src: 'icons/icon-192.png', alt: '' })),
    h('span', { class: 'auth-brand' }, 'Tradememo'),
    h('h1', { class: 'auth-title' }, title),
    h('p', { class: 'hint' }, hint));
}

function setupMain() {
  const url = h('input', { class: 'sinput', type: 'url', placeholder: 'https://xxxx.supabase.co', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' });
  const key = h('textarea', { class: 'sinput', rows: '3', placeholder: 'sb_publishable_… か eyJ…', autocapitalize: 'off', spellcheck: 'false' });
  url.value = localStorage.getItem(LS.url) || '';
  const save = () => {
    const u = url.value.trim().replace(/\/+$/, '');
    const k = key.value.trim();
    if (!/^https:\/\/[^\s]+$/.test(u)) { toast('Project URL は https:// から始まるやつを入れてな'); return; }
    if (!k) { toast('キーを入れてな'); return; }
    localStorage.setItem(LS.url, u);
    localStorage.setItem(LS.key, k);
    connect(u, k);
    go('login');
  };
  return h('main', { class: 'main center' },
    h('div', { class: 'auth' },
      authHead('最初の設定', 'Supabase のプロジェクト画面の上にある「Connect」を押すと出てくる、Project URL と Publishable key を貼ってな。最初の1回だけでいい。'),
      h('div', { class: 'auth-card' },
        h('label', { class: 'field' }, h('span', {}, 'PROJECT URL'), url),
        h('label', { class: 'field' }, h('span', {}, 'PUBLISHABLE KEY'), key),
        h('button', { class: 'btn', onclick: save }, '保存して次へ'))));
}

function loginMain() {
  const email = h('input', { class: 'sinput', type: 'email', name: 'email', autocomplete: 'username', placeholder: 'メールアドレス', autocapitalize: 'off' });
  const pw = h('input', { class: 'sinput', type: 'password', name: 'password', autocomplete: 'current-password', placeholder: 'パスワード' });
  const btn = h('button', { class: 'btn', type: 'submit' }, 'ログイン');
  const form = h('form', { class: 'auth-card' },
    h('label', { class: 'field' }, h('span', {}, 'メールアドレス'), email),
    h('label', { class: 'field' }, h('span', {}, 'パスワード'), pw),
    btn);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!email.value || !pw.value) { toast('メールとパスワードを入れてな'); return; }
    btn.disabled = true;
    btn.textContent = 'ログイン中…';
    const { data, error } = await sb.auth.signInWithPassword({ email: email.value.trim(), password: pw.value });
    btn.disabled = false;
    btn.textContent = 'ログイン';
    if (error) { toast(`ログインできんかった：${error.message}`); return; }
    try {
      await afterLogin(data.user);
    } catch (err) {
      fail(err, '読み込みに失敗');
    }
  });
  return h('main', { class: 'main center' },
    h('div', { class: 'auth' },
      authHead('ログイン', 'Supabase で作ったアカウントでログインしてな。'),
      form,
      h('button', { class: 'sbtn muted', style: 'margin-top:14px;font-size:13px', onclick: resetConnection }, '接続設定をやり直す')));
}

// ---------------------------------------------------------
// 画面：一覧型・区切り型（共通の上のバー）
// ---------------------------------------------------------
function viewSeg() {
  const b = (v, label) => h('button', {
    class: state.view === v ? 'on' : '',
    'aria-pressed': String(state.view === v),
    onclick: () => setView(v),
  }, label);
  return h('div', { class: 'seg', role: 'group', 'aria-label': '表示の切り替え' },
    b('home', 'ホーム'), b('list', '一覧'), b('single', '区切り'));
}

// ホームには上のバーを出さない（画面の上の端のすき間だけ空ける）
function safeTop() {
  return h('div', { class: 'safe-top' });
}

// ---------------------------------------------------------
// 画面の下の操作バー（片手で届くように、押すところは下にまとめる）
// ---------------------------------------------------------
function homeDock() {
  return h('nav', { class: 'dock', 'aria-label': '操作' },
    viewSeg(),
    h('span', { class: 'dock-space' }),
    h('button', { class: 'iconbtn', 'aria-label': '更新', onclick: refreshCurrent }, icon('refresh')),
    h('button', { class: 'iconbtn', 'aria-label': '設定', onclick: () => go('settings') }, icon('gear')));
}

function backDock(right) {
  return h('nav', { class: 'dock', 'aria-label': '操作' },
    h('button', { class: 'dockbtn', onclick: back }, icon('back'), '戻る'),
    h('span', { class: 'dock-space' }),
    right || null);
}

function talkDock() {
  return backDock(h('button', {
    class: 'iconbtn',
    'aria-label': 'メニュー',
    onclick: () => openTradeMenu(tradesById.get(state.talkTradeId)),
  }, icon('more')));
}

function settingsDock() {
  return backDock(null);
}

function dayHead(v) {
  const d = new Date(v);
  const wd = d.getDay();
  const now = new Date();
  const y = d.getFullYear() !== now.getFullYear() ? `${d.getFullYear()}年` : '';
  const today = dayKey(v) === dayKey(now);
  return h('div', { class: 'dayhead' },
    h('span', { class: 'dnum' }, String(d.getDate())),
    h('span', { class: 'dmeta' },
      h('span', {}, `${y}${d.getMonth() + 1}月`),
      h('span', { class: `dwd${wdClass(wd)}` }, `${WD[wd]}曜日${today ? '・今日' : ''}`)));
}

function tradeCard(t) {
  let thumb = null;
  if (t.cover) {
    const img = h('img', { alt: '' });
    img.dataset.path = t.cover;
    thumb = h('div', { class: 'tcard-thumb' }, img);
  }
  const badges = tradeBadges(t);
  return h('button', { class: 'tcard', onclick: () => go('talk', { tradeId: t.id }) },
    h('div', { class: 'tcard-main' },
      h('div', { class: 'tcard-head' },
        h('span', { class: `tcard-sym${t.symbol ? '' : ' none'}` }, t.symbol || '銘柄なし'),
        t.direction ? h('span', { class: 'tcard-dir' }, dirLabel(t.direction)) : null,
        h('span', { class: 'tcard-time' }, fmtTime(t.last_message_at))),
      badges.length ? h('div', { class: 'badges' }, badges) : null,
      h('p', { class: 'tcard-preview' }, t.preview || 'まだ何も書いてない')),
    thumb);
}

function listMain() {
  const main = h('main', { class: 'main' });
  if (!state.loaded.list) {
    main.append(h('div', { class: 'empty' }, '読み込み中…'));
    return main;
  }
  if (!state.trades.length) {
    main.append(h('div', { class: 'empty' },
      h('span', { class: 'serif' }, 'はじめのトレード'),
      '右下の「新しいトレード」から、', h('br'), '最初の記録を書いてみよう。'));
    return main;
  }
  let lastDay = '';
  let section = null;
  for (const t of state.trades) {
    const k = dayKey(t.last_message_at);
    if (k !== lastDay) {
      section = h('section', { class: 'day' }, dayHead(t.last_message_at));
      main.append(section);
      lastDay = k;
    }
    section.append(tradeCard(t));
  }
  if (state.tradesHasMore) {
    main.append(h('button', {
      class: 'morebtn',
      onclick: async () => {
        try { await loadTrades(false); refreshMain('keep'); } catch (e) { fail(e, '読み込みに失敗'); }
      },
    }, 'もっと見る'));
  }
  main.append(h('div', { style: 'height:96px' }));
  return main;
}

// ---------------------------------------------------------
// 画面：ホーム（カレンダー）
// 書いた日に印が付く。日付をタップすると、区切りでその日のトレードに飛ぶ。
// ---------------------------------------------------------
function moveMonth(delta) {
  const d = delta == null ? new Date() : new Date(state.cal.y, state.cal.m + delta, 1);
  setMonth(d.getFullYear(), d.getMonth());
}

function jumpToDay(date) {
  const start = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  state.jump = { key: dayKey(start), start };
  state.view = 'single';
  state.appendTo = null;
  go('single');
}

function sumR(list) {
  const rs = list.map((t) => t.rr).filter((v) => v != null).map(Number);
  return rs.length ? rs.reduce((a, b) => a + b, 0) : null;
}

function homeMain() {
  const main = h('main', { class: 'main' });
  const { y, m, days, loaded } = state.cal;
  const today = new Date();
  const now = new Date(today.getFullYear(), today.getMonth(), 1);
  const isThis = y === now.getFullYear() && m === now.getMonth();

  const head = h('div', { class: 'cal-head' },
    h('button', { class: 'iconbtn', 'aria-label': '前の月', onclick: () => moveMonth(-1) }, icon('left')),
    h('button', {
      class: 'cal-title',
      'aria-label': '年と月を選ぶ',
      onclick: () => openMonthPicker(),
    }, h('span', { class: 'y' }, `${y}`), h('span', { class: 'mo' }, `${m + 1}月`), icon('down')),
    h('button', { class: 'iconbtn', 'aria-label': '次の月', onclick: () => moveMonth(1) }, icon('right')));

  const week = h('div', { class: 'cal-week' },
    ...WD.map((w, i) => h('span', { class: wdClass(i).trim() }, w)));

  const grid = h('div', { class: 'cal-grid' });
  const first = new Date(y, m, 1).getDay();
  const nDays = new Date(y, m + 1, 0).getDate();
  for (let i = 0; i < first; i++) grid.append(h('span', { class: 'cday out' }));
  for (let d = 1; d <= nDays; d++) {
    const date = new Date(y, m, d);
    const list = days.get(dayKey(date)) || [];
    const isToday = date.toDateString() === today.toDateString();
    const cls = `cday${wdClass(date.getDay())}${isToday ? ' today' : ''}${list.length ? ' has' : ''}`;
    const kids = [h('span', { class: 'n' }, String(d))];
    if (list.length) {
      const dots = h('span', { class: 'dots' },
        ...list.slice(0, 4).map((t) => h('i', { class: t.result || '' })));
      if (list.length > 4) dots.append(h('b', {}, `+${list.length - 4}`));
      kids.push(dots);
      const r = sumR(list);
      if (r != null) kids.push(h('span', { class: `r ${r > 0 ? 'plus' : r < 0 ? 'minus' : ''}` }, fmtRR(r)));
    }
    grid.append(list.length
      ? h('button', { class: cls, 'aria-label': `${m + 1}月${d}日 トレード${list.length}件`, onclick: () => jumpToDay(date) }, ...kids)
      : h('span', { class: cls }, ...kids));
  }

  const all = state.cal.list || [];
  const win = all.filter((t) => t.result === 'win').length;
  const loss = all.filter((t) => t.result === 'loss').length;
  const be = all.filter((t) => t.result === 'be').length;
  const kept = all.filter((t) => t.rule_kept === true).length;
  const broke = all.filter((t) => t.rule_kept === false).length;
  const r = sumR(all);
  const pct = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : '--');
  const stat = (v, k, cls = '') => h('div', { class: 'stat' }, h('div', { class: `v ${cls}` }, v), h('div', { class: 'k' }, k));
  const sum = h('section', { class: 'cal-sum', 'aria-label': `${m + 1}月のまとめ` },
    stat(loaded ? String(all.length) : '…', 'トレード'),
    stat(loaded ? pct(win, win + loss) : '…', '勝率'),
    stat(loaded ? (r == null ? '--' : fmtRR(r)) : '…', '合計R', r == null ? '' : r > 0 ? 'plus' : r < 0 ? 'minus' : ''),
    stat(loaded ? pct(kept, kept + broke) : '…', 'ルール'));
  const sub = h('p', { class: 'cal-sub' }, loaded && all.length
    ? `勝ち ${win} ・ 負け ${loss} ・ 建値 ${be}`
    : loaded ? 'この月はまだ記録なし' : '読み込み中…');

  // 横にスワイプで、前の月・次の月
  let sx = 0;
  let sy = 0;
  grid.addEventListener('touchstart', (e) => { sx = e.touches[0].clientX; sy = e.touches[0].clientY; }, { passive: true });
  grid.addEventListener('touchend', (e) => {
    const dx = e.changedTouches[0].clientX - sx;
    const dy = e.changedTouches[0].clientY - sy;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) moveMonth(dx < 0 ? 1 : -1);
  }, { passive: true });
  const back = isThis ? null : h('div', { class: 'cal-today' },
    h('button', { class: 'chip-btn', onclick: () => moveMonth(null) }, '今月に戻る'));

  main.append(h('div', { class: 'cal' }, head, back, week, grid, sum, sub,
    h('p', { class: 'cal-hint' }, '書いた日をタップすると、その日のトレードに飛ぶ')));
  main.append(h('div', { style: 'height:96px' }));
  return main;
}

// 年と月を選ぶ（‹ 2026年 › と、1月〜12月。記録がある月には件数）
async function loadYearCounts(y) {
  const { data, error } = await sb.from('trades').select('started_at')
    .gte('started_at', new Date(y, 0, 1).toISOString())
    .lt('started_at', new Date(y + 1, 0, 1).toISOString());
  if (error) throw error;
  const counts = new Array(12).fill(0);
  for (const r of data || []) counts[new Date(r.started_at).getMonth()]++;
  return counts;
}

function openMonthPicker() {
  let year = state.cal.y;
  const now = new Date();
  const body = h('div', { class: 'mp' });
  const draw = (counts) => {
    const grid = h('div', { class: 'mp-grid' });
    for (let i = 0; i < 12; i++) {
      const cur = year === state.cal.y && i === state.cal.m;
      const isNow = year === now.getFullYear() && i === now.getMonth();
      const n = counts ? counts[i] : 0;
      grid.append(h('button', {
        class: `mp-m${cur ? ' cur' : ''}${isNow ? ' now' : ''}${n ? ' has' : ''}`,
        onclick: () => { closeSheet(); setMonth(year, i); },
      }, h('span', { class: 'mo' }, `${i + 1}月`), h('span', { class: 'cnt' }, n ? `${n}件` : '')));
    }
    body.replaceChildren(
      h('div', { class: 'mp-year' },
        h('button', { class: 'iconbtn', 'aria-label': '前の年', onclick: () => { year--; load(); } }, icon('left')),
        h('span', { class: 'yy' }, `${year}`, h('small', {}, '年')),
        h('button', { class: 'iconbtn', 'aria-label': '次の年', onclick: () => { year++; load(); } }, icon('right'))),
      grid,
      h('button', { class: 'sbtn', onclick: () => { closeSheet(); setMonth(now.getFullYear(), now.getMonth()); } }, '今月に戻る'));
  };
  const load = () => {
    const want = year;
    draw(null);
    loadYearCounts(want).then((c) => { if (year === want) draw(c); }, () => {});
  };
  openSheet(h('div', { class: 'sheet' }, body));
  load();
}

function setMonth(y, m) {
  state.cal = { y, m, days: new Map(), loaded: false };
  refreshMain('keep');
  loadCalendar().then(() => { if (state.screen === 'home') refreshMain('keep'); }, (e) => fail(e, '読み込みに失敗'));
}

function homeFab() {
  return h('button', {
    class: 'fab',
    onclick: () => {
      setView('single').then(() => $app.querySelector('.composer textarea')?.focus());
    },
  }, icon('pen'), '書く');
}

function listFab() {
  return h('button', {
    class: 'fab',
    onclick: async () => {
      try {
        const t = await createTrade();
        go('talk', { tradeId: t.id });
      } catch (e) {
        fail(e, '作成に失敗');
      }
    },
  }, icon('plus'), '新しいトレード');
}

function singleMain() {
  const main = h('main', { class: 'main chat' });
  if (!state.loaded.single) {
    main.append(h('div', { class: 'empty' }, '読み込み中…'));
    return main;
  }
  if (state.singleHasMore) {
    main.append(h('button', {
      class: 'morebtn',
      onclick: async () => {
        try { await loadSingle(false); refreshMain('prepend'); } catch (e) { fail(e, '読み込みに失敗'); }
      },
    }, '前のトレードを読み込む'));
  }
  if (!state.singleTrades.length) {
    main.append(h('div', { class: 'empty' },
      h('span', { class: 'serif' }, 'はじめのトレード'),
      '下の入力欄から送ると、', h('br'), 'それが1つのトレードになる。'));
    return main;
  }
  const at = appendTarget();
  for (const t of state.singleTrades) {
    main.append(sessionHead(t, { link: true }));
    const msgs = messagesByTrade.get(t.id) || [];
    if (!msgs.length) main.append(h('p', { class: 'hint', style: 'text-align:center;margin-top:18px' }, 'まだ何もない'));
    // カードをタップすると、そのトレードに追記（追記中でなければ、送ると新しいトレードになる）
    main.append(...renderEntries(msgs, dayKey(t.started_at || t.created_at), { tid: t.id, sel: at === t }));
    if (at === t) {
      main.append(h('div', { class: 'append-row' },
        h('span', { class: 'append on', dataset: { append: t.id } }, icon('pen'), 'ここに追記中')));
    }
  }
  main.append(h('div', { style: 'height:12px' }));
  // 箱をタップ → そのトレードに追記。何もないところをタップ → 追記をやめる
  // （文字を直してる途中なら、そのタップは「直すのを終わる」だけにする）
  let wasEditing = false;
  main.addEventListener('pointerdown', () => { wasEditing = !!state.editing; }, true);
  watchInlineOutside(main);
  main.addEventListener('click', (e) => {
    if (e.target.closest('button, a, input, textarea')) return;
    if (wasEditing || state.editing) { wasEditing = false; return; }
    const box = e.target.closest('.tbox.tappable');
    if (box) {
      setAppendTo(box.dataset.tid);
    } else if (state.appendTo) {
      setAppendTo(null);
    }
  });
  return main;
}

// ---------------------------------------------------------
// 画面：トレード1つのトーク
// ---------------------------------------------------------
function talkTop() {
  const t = tradesById.get(state.talkTradeId);
  const d = t ? new Date(t.started_at || t.created_at) : null;
  return h('header', { class: 'topbar center' },
    h('span'),
    h('div', { class: 'ttl' },
      h('div', { class: 'ttl-main' }, t?.symbol || 'トレード', t?.direction ? h('span', { class: 'ttl-dir' }, dirLabel(t.direction)) : null),
      d ? h('div', { class: 'ttl-sub' }, `${d.getMonth() + 1}月${d.getDate()}日 ${WD[d.getDay()]}曜日`) : null),
    h('span'));
}

function talkMain() {
  const main = h('main', { class: 'main chat' });
  const t = tradesById.get(state.talkTradeId);
  const msgs = messagesByTrade.get(state.talkTradeId);
  if (t) main.append(sessionHead(t));
  if (!msgs) main.append(h('div', { class: 'empty' }, '読み込み中…'));
  else if (!msgs.length) {
    main.append(h('div', { class: 'empty', style: 'padding-top:40px' },
      'このトレードのことを書こう。', h('br'), '写真も何枚でも付けられる。'));
  } else {
    main.append(...renderEntries(msgs, t ? dayKey(t.started_at || t.created_at) : null));
  }
  main.append(h('div', { style: 'height:12px' }));
  watchInlineOutside(main);
  return main;
}

// ---------------------------------------------------------
// 画面：設定
// ---------------------------------------------------------
function settingsTop() {
  return h('header', { class: 'topbar center' },
    h('span'),
    h('div', { class: 'ttl' }, h('div', { class: 'ttl-main' }, '設定')),
    h('span'));
}

function listEditor(title, arr, example) {
  const input = h('input', { class: 'sinput', placeholder: `追加する（例：${example}）`, enterkeyhint: 'done' });
  const add = async () => {
    const v = input.value.trim().replace(/^#/, '');
    if (!v || arr.includes(v)) return;
    arr.push(v);
    await saveSettings();
    refreshMain('keep');
  };
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } });
  return [
    h('div', { class: 'group-label' }, title),
    h('section', { class: 'card' },
      arr.length
        ? h('div', { class: 'tagwrap' }, arr.map((v, i) => h('span', { class: 'cpill static' }, v,
          h('button', {
            class: 'chipx',
            'aria-label': `${v}を削除`,
            onclick: async () => { arr.splice(i, 1); await saveSettings(); refreshMain('keep'); },
          }, icon('x')))))
        : h('p', { class: 'hint', style: 'margin-top:0' }, 'まだない'),
      h('div', { class: 'addrow' }, input, h('button', { class: 'btn small', onclick: add }, '追加'))),
  ];
}

function settingsMain() {
  return h('main', { class: 'main' },
    listEditor('根拠タグ', state.settings.tags, 'FVG'),
    listEditor('銘柄', state.settings.symbols, 'NQ'),
    h('div', { class: 'group-label' }, 'アカウント'),
    h('section', { class: 'card' },
      h('p', { class: 'kv' }, state.user?.email || ''),
      h('p', { class: 'kv small' }, 'ID（受け取りの設定で使う）'),
      h('p', { class: 'kv mono' }, state.user?.id || ''),
      h('button', {
        class: 'btn ghost',
        style: 'margin-bottom:10px',
        onclick: async () => {
          try { await navigator.clipboard.writeText(state.user?.id || ''); toast('IDをコピーした'); } catch { toast('コピーできんかった'); }
        },
      }, 'IDをコピー'),
      h('button', { class: 'btn ghost', onclick: logout }, 'ログアウト')),
    h('div', { class: 'group-label' }, '接続先'),
    h('section', { class: 'card' },
      h('p', { class: 'kv small' }, localStorage.getItem(LS.url) || ''),
      h('button', { class: 'btn danger', onclick: resetConnection }, '接続設定をやり直す')),
    h('p', { class: 'ver' }, `Tradememo  v${APP_VERSION}`));
}

// ---------------------------------------------------------
// ログイン・接続
// ---------------------------------------------------------
function connect(url, key) {
  sb = createClient(url, key, { auth: { persistSession: true, autoRefreshToken: true } });
  sb.auth.onAuthStateChange((event) => {
    if (event === 'SIGNED_OUT' && state.user) {
      state.user = null;
      go('login');
    }
  });
}

async function afterLogin(user) {
  state.user = user;
  $toast.classList.remove('show');
  await loadSettings();
  go(state.view);
  // 受け取った画像があれば、裏で WebP に直しておく
  convertInbox().then((changed) => { if (changed) refreshCurrent(); });
}

async function logout() {
  const ok = await confirmSheet('ログアウトする？', 'ログアウト');
  if (!ok) return;
  await sb.auth.signOut();
  state.user = null;
  tradesById.clear();
  messagesByTrade.clear();
  state.trades = [];
  state.singleTrades = [];
  state.loaded = { list: false, single: false };
  go('login');
}

async function resetConnection() {
  const ok = await confirmSheet('接続設定（Project URL とキー）を消して、最初からやり直す？', 'やり直す');
  if (!ok) return;
  try { if (sb) await sb.auth.signOut(); } catch { /* 何もしない */ }
  localStorage.removeItem(LS.url);
  localStorage.removeItem(LS.key);
  location.reload();
}

// ---------------------------------------------------------
// 起動
// ---------------------------------------------------------
function registerSW() {
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('./sw.js').catch((e) => console.warn('SW', e));
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && state.user && !state.sending && !$layer.firstChild) {
    refreshCurrent();
    convertInbox().then((changed) => { if (changed) refreshCurrent(); });
  }
});

async function boot() {
  registerSW();
  render();
  const url = localStorage.getItem(LS.url);
  const key = localStorage.getItem(LS.key);
  if (!url || !key) { go('setup'); return; }
  try {
    connect(url, key);
    const { data } = await sb.auth.getSession();
    if (!data.session) { go('login'); return; }
    await afterLogin(data.session.user);
  } catch (e) {
    fail(e, '起動に失敗');
    go('login');
  }
}

boot();
