/**
 * トレードメモ：受け取り役（Google Apps Script のウェブアプリ）
 *
 * iPad の「ショートカット」から届いた画像と文字を、Supabase に
 * 「新しいトレード」として保存する。画像は いったん「ユーザーID/inbox/」に置いておき、
 * アプリを開いたときに、アプリが WebP に直して正しい場所へ移す。
 *
 * ── スクリプト プロパティ（左の歯車「プロジェクトの設定」→ いちばん下）に入れるもの ──
 *   SUPABASE_URL         https://xxxx.supabase.co（アプリの設定画面の「接続先」と同じ）
 *   SUPABASE_SECRET_KEY  sb_secret_ から始まるキー（Supabase の API Keys の Secret keys）
 *                        ※ このキーは、ここ以外（アプリ・チャット・ショートカット）には絶対に貼らない
 *   USER_ID              アプリの設定画面の「ID（受け取りの設定で使う）」
 *   TOKEN                合言葉。makeToken を1回実行すると自動で入る
 */

const BUCKET = 'trade-images';

/** 合言葉を作る（最初に1回だけ実行。ログに出た合言葉をショートカットに貼る） */
function makeToken() {
  const token = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
  PropertiesService.getScriptProperties().setProperty('TOKEN', token);
  Logger.log('合言葉（ショートカットの token に貼る）: ' + token);
}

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
  const p = PropertiesService.getScriptProperties();
  const base = String(p.getProperty('SUPABASE_URL') || '').trim().replace(/\/+$/, '');
  const key = String(p.getProperty('SUPABASE_SECRET_KEY') || '').trim();
  const uid = String(p.getProperty('USER_ID') || '').trim();
  const token = String(p.getProperty('TOKEN') || '').trim();
  if (!base || !key || !uid || !token) return reply(false, '設定が足りへん（スクリプト プロパティを確認してな）');

  let body;
  try {
    body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (err) {
    return reply(false, '送られてきた形がおかしい');
  }
  if (String(body.token || '').trim() !== token) return reply(false, '合言葉がちがう');

  const text = String(body.text || '').trim();
  const list = Array.isArray(body.images) ? body.images : String(body.images || '').split(',');
  const images = list.map((s) => String(s).replace(/^data:[^,]*,/, '').replace(/\s+/g, '')).filter(Boolean);
  if (!images.length && !text) return reply(false, '画像も文字も空やった');

  // Supabase の秘密のキーは apikey ヘッダーだけに付ける
  const headers = { apikey: key };
  const uploaded = [];
  const cleanup = () => {
    for (const path of uploaded) {
      UrlFetchApp.fetch(base + '/storage/v1/object/' + BUCKET + '/' + path, { method: 'delete', headers, muteHttpExceptions: true });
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
      const path = uid + '/inbox/' + Utilities.getUuid() + '.' + ext;
      const r = UrlFetchApp.fetch(base + '/storage/v1/object/' + BUCKET + '/' + path, {
        method: 'post',
        contentType: type,
        payload: bytes,
        headers,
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
    let r = rest(base, headers, 'trades', { id: tradeId, user_id: uid });
    if (r.getResponseCode() >= 300) {
      cleanup();
      return reply(false, 'トレードの作成に失敗：' + r.getContentText());
    }

    // 3) 記録（画像＋文字）を入れる
    r = rest(base, headers, 'messages', {
      id: Utilities.getUuid(),
      trade_id: tradeId,
      user_id: uid,
      body: text,
      images: uploaded,
      sent_at: new Date().toISOString(),
    });
    if (r.getResponseCode() >= 300) {
      UrlFetchApp.fetch(base + '/rest/v1/trades?id=eq.' + tradeId, { method: 'delete', headers, muteHttpExceptions: true });
      cleanup();
      return reply(false, '記録の保存に失敗：' + r.getContentText());
    }
    return reply(true, 'トレードメモに送った（画像 ' + uploaded.length + '枚）');
  } catch (err) {
    cleanup();
    return reply(false, '失敗：' + err);
  }
}

function rest(base, headers, table, row) {
  return UrlFetchApp.fetch(base + '/rest/v1/' + table, {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify(row),
    headers: Object.assign({ Prefer: 'return=minimal' }, headers),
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
