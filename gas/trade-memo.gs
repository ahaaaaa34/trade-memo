/**
 * Tradememo：受け取り＆バックアップ（Google Apps Script）
 *
 * ① 受け取り（ウェブアプリ）
 *    iPad の「ショートカット」から届いた画像と文字を、Supabase に「新しいトレード」として保存する。
 *    画像は いったん「ユーザーID/inbox/」に置いておき、アプリを開いたときに、アプリが WebP に直して正しい場所へ移す。
 *
 * ② バックアップ（毎日1回、自動）
 *    Google ドライブの「トレードメモ バックアップ」フォルダに、
 *    ・トレードと記録の全部（日付ごとの JSON。30日分残す）
 *    ・画像（新しいものだけ足していく）
 *    を保存する。
 *
 * ── スクリプト プロパティ（左の歯車「プロジェクトの設定」→ いちばん下）に入れるもの ──
 *   SUPABASE_URL         https://xxxx.supabase.co（アプリの設定画面の「接続先」と同じ）
 *   SUPABASE_SECRET_KEY  sb_secret_ から始まるキー（Supabase の API Keys の Secret keys）
 *                        ※ このキーは、ここ以外（アプリ・チャット・ショートカット）には絶対に貼らない
 *   USER_ID              アプリの設定画面の「ID（受け取りの設定で使う）」
 *   TOKEN                合言葉。makeToken を1回実行すると自動で入る
 *
 * ── 最初にやること ──
 *   1. makeToken を実行 → ログに出た合言葉をショートカットに貼る
 *   2. setupBackup を実行 → 毎日朝4時ごろの自動バックアップが始まる（その場で1回目もやる）
 *   3. 「デプロイ」→「新しいデプロイ」→ ウェブアプリ（実行するユーザー：自分／アクセス：全員）
 */

const BUCKET = 'trade-images';
const BACKUP_FOLDER = 'トレードメモ バックアップ';
const KEEP_DAYS = 30;

// =========================================================
// 設定
// =========================================================
function config() {
  const p = PropertiesService.getScriptProperties();
  const c = {
    base: String(p.getProperty('SUPABASE_URL') || '').trim().replace(/\/+$/, ''),
    key: String(p.getProperty('SUPABASE_SECRET_KEY') || '').trim(),
    uid: String(p.getProperty('USER_ID') || '').trim(),
    token: String(p.getProperty('TOKEN') || '').trim(),
  };
  // Supabase の秘密のキー。画像の置き場（Storage）は Authorization も見るから、両方に付ける
  c.headers = { apikey: c.key, Authorization: 'Bearer ' + c.key };
  return c;
}

/** 合言葉を作る（最初に1回だけ実行。ログに出た合言葉をショートカットに貼る） */
function makeToken() {
  const token = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
  PropertiesService.getScriptProperties().setProperty('TOKEN', token);
  Logger.log('合言葉（ショートカットの token に貼る）: ' + token);
}

// =========================================================
// ① 受け取り
// =========================================================

/** ブラウザで URL を開いたときの確認用 */
function doGet() {
  return reply(true, '受け取り役は動いてる');
}

/**
 * ショートカットから届く JSON：
 *   token  … 合言葉
 *   text   … 文字（空でもOK）
 *   images … 画像の Base64 を「,」でつないだもの（配列でもOK）
 */
function doPost(e) {
  const c = config();
  if (!c.base || !c.key || !c.uid || !c.token) return reply(false, '設定が足りへん（スクリプト プロパティを確認してな）');

  let body;
  try {
    body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (err) {
    return reply(false, '送られてきた形がおかしい');
  }
  if (String(body.token || '').trim() !== c.token) return reply(false, '合言葉がちがう');

  const text = String(body.text || '').trim();
  const list = Array.isArray(body.images) ? body.images : String(body.images || '').split(',');
  const images = list.map((s) => String(s).replace(/^data:[^,]*,/, '').replace(/\s+/g, '')).filter(Boolean);
  if (!images.length && !text) return reply(false, '画像も文字も空やった');

  const uploaded = [];
  const cleanup = () => {
    for (const path of uploaded) {
      UrlFetchApp.fetch(c.base + '/storage/v1/object/' + BUCKET + '/' + path, { method: 'delete', headers: c.headers, muteHttpExceptions: true });
    }
  };

  try {
    // 1) 画像を inbox に置く
    for (const b64 of images) {
      const bytes = Utilities.base64Decode(b64);
      const type = sniff(bytes);
      if (!type) {
        cleanup();
        return reply(false, 'JPEG か PNG に変換してから送ってな');
      }
      const ext = type === 'image/png' ? 'png' : type === 'image/webp' ? 'webp' : 'jpg';
      const path = c.uid + '/inbox/' + Utilities.getUuid() + '.' + ext;
      const r = UrlFetchApp.fetch(c.base + '/storage/v1/object/' + BUCKET + '/' + path, {
        method: 'post',
        contentType: type,
        payload: bytes,
        headers: c.headers,
        muteHttpExceptions: true,
      });
      if (r.getResponseCode() >= 300) {
        cleanup();
        return reply(false, '画像の保存に失敗：' + r.getContentText());
      }
      uploaded.push(path);
    }

    // 2) 新しいトレードを作る
    const tradeId = Utilities.getUuid();
    let r = insert(c, 'trades', { id: tradeId, user_id: c.uid });
    if (r.getResponseCode() >= 300) {
      cleanup();
      return reply(false, 'トレードの作成に失敗：' + r.getContentText());
    }

    // 3) 記録（画像＋文字）を入れる
    r = insert(c, 'messages', {
      id: Utilities.getUuid(),
      trade_id: tradeId,
      user_id: c.uid,
      body: text,
      images: uploaded,
      sent_at: new Date().toISOString(),
    });
    if (r.getResponseCode() >= 300) {
      UrlFetchApp.fetch(c.base + '/rest/v1/trades?id=eq.' + tradeId, { method: 'delete', headers: c.headers, muteHttpExceptions: true });
      cleanup();
      return reply(false, '記録の保存に失敗：' + r.getContentText());
    }
    return reply(true, 'Tradememoに送った（画像 ' + uploaded.length + '枚）');
  } catch (err) {
    cleanup();
    return reply(false, '失敗：' + err);
  }
}

function insert(c, table, row) {
  return UrlFetchApp.fetch(c.base + '/rest/v1/' + table, {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify(row),
    headers: Object.assign({ Prefer: 'return=minimal' }, c.headers),
    muteHttpExceptions: true,
  });
}

/** 画像の種類を、ファイルの最初の数バイトで見分ける */
function sniff(bytes) {
  const b = (i) => (bytes[i] + 256) % 256;
  if (bytes.length > 3 && b(0) === 0xff && b(1) === 0xd8) return 'image/jpeg';
  if (bytes.length > 8 && b(0) === 0x89 && b(1) === 0x50 && b(2) === 0x4e && b(3) === 0x47) return 'image/png';
  if (bytes.length > 12 && b(0) === 0x52 && b(1) === 0x49 && b(2) === 0x46 && b(3) === 0x46 &&
      b(8) === 0x57 && b(9) === 0x45 && b(10) === 0x42 && b(11) === 0x50) return 'image/webp';
  return null;
}

function reply(ok, message) {
  return ContentService.createTextOutput(JSON.stringify({ ok, message }))
    .setMimeType(ContentService.MimeType.JSON);
}

// =========================================================
// ② バックアップ
// =========================================================

/** 毎日の自動バックアップを始める（何回実行しても1つだけになる）。その場で1回目もやる */
function setupBackup() {
  for (const t of ScriptApp.getProjectTriggers()) {
    if (t.getHandlerFunction() === 'backup') ScriptApp.deleteTrigger(t);
  }
  ScriptApp.newTrigger('backup').timeBased().everyDays(1).atHour(4).create();
  backup();
}

function backup() {
  const started = Date.now();
  const c = config();
  if (!c.base || !c.key || !c.uid) throw new Error('設定が足りへん（スクリプト プロパティを確認してな）');

  const root = folder(BACKUP_FOLDER, DriveApp.getRootFolder());
  const imgDir = folder('画像', root);

  // 1) トレードと記録を全部、日付ごとの JSON に
  const trades = fetchAll(c, 'trades', 'select=*&user_id=eq.' + c.uid + '&order=created_at.asc');
  const messages = fetchAll(c, 'messages', 'select=*&user_id=eq.' + c.uid + '&order=sent_at.asc');
  const settings = fetchAll(c, 'user_settings', 'select=*&user_id=eq.' + c.uid);
  const tz = Session.getScriptTimeZone();
  const name = 'trade-memo-' + Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd') + '.json';
  const same = root.getFilesByName(name);
  while (same.hasNext()) same.next().setTrashed(true);
  root.createFile(name, JSON.stringify({ exported_at: new Date().toISOString(), trades, messages, settings }, null, 1), 'application/json');

  // 古い JSON は消す（KEEP_DAYS 日分だけ残す）
  const limit = Utilities.formatDate(new Date(Date.now() - KEEP_DAYS * 86400000), tz, 'yyyy-MM-dd');
  const all = root.getFiles();
  while (all.hasNext()) {
    const f = all.next();
    const m = f.getName().match(/^trade-memo-(\d{4}-\d{2}-\d{2})\.json$/);
    if (m && m[1] < limit) f.setTrashed(true);
  }

  // 2) 画像（前回より後に増えた・変わった記録の分だけ。もうあるものは飛ばす）
  const props = PropertiesService.getScriptProperties();
  const since = new Date(props.getProperty('BACKUP_SINCE') || 0).getTime();
  const startedIso = new Date(started).toISOString();
  let copied = 0;
  for (const msg of messages) {
    if (new Date(msg.updated_at || msg.created_at).getTime() < since) continue;
    for (const p of msg.images || []) {
      if (p.indexOf('/inbox/') >= 0) continue; // アプリが WebP に直したあとで保存する
      const fname = p.replace(/\//g, '_');
      if (imgDir.getFilesByName(fname).hasNext()) continue;
      const r = UrlFetchApp.fetch(c.base + '/storage/v1/object/authenticated/' + BUCKET + '/' + p, {
        headers: c.headers,
        muteHttpExceptions: true,
      });
      if (r.getResponseCode() !== 200) continue;
      imgDir.createFile(r.getBlob().setName(fname));
      copied++;
      // 時間切れ（6分）になる前にやめる。続きは次の回にやる
      if (Date.now() - started > 5 * 60 * 1000) {
        Logger.log('途中まで：画像 ' + copied + '枚（続きは次の回）');
        return;
      }
    }
  }
  props.setProperty('BACKUP_SINCE', startedIso);
  Logger.log('バックアップ完了：トレード ' + trades.length + '件・記録 ' + messages.length + '件・新しい画像 ' + copied + '枚');
}

/** 1000件ずつ全部とってくる */
function fetchAll(c, table, query) {
  const out = [];
  for (let offset = 0; ; offset += 1000) {
    const r = UrlFetchApp.fetch(c.base + '/rest/v1/' + table + '?' + query + '&limit=1000&offset=' + offset, {
      headers: c.headers,
      muteHttpExceptions: true,
    });
    if (r.getResponseCode() !== 200) throw new Error(table + ' の読み込みに失敗：' + r.getContentText());
    const rows = JSON.parse(r.getContentText());
    out.push(...rows);
    if (rows.length < 1000) return out;
  }
}

/** parent の中の name フォルダ（なければ作る） */
function folder(name, parent) {
  const it = parent.getFoldersByName(name);
  return it.hasNext() ? it.next() : parent.createFolder(name);
}
