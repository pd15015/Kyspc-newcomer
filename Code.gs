/**
 * KYSPC 새가족 — Google Sheets + Google Drive + Apps Script 웹앱
 *
 * 시트
 *  - Newcomers : id | visit_date | week_label | status | name_ko | name_en | dob | gender | baptized |
 *                prev_church | email | address | phone_home | phone_mobile | family_info | referrer |
 *                memo | note | photo_url | card_url | created_at | updated_at | visible
 *  - Config    : key | value  (title, subtitle, admin_pin, hide_private_public, openai_configured)
 *
 * 드라이브 폴더: KYSPC_새가족사진 (환영 기념사진 · 환영카드 원본 스캔)
 * OpenAI API 키: Script Properties 의 OPENAI_API_KEY (시트·프론트엔드에 저장하지 않는다)
 *
 * API (GET · POST 모두 지원, GET 에 callback=함수명 을 주면 JSONP)
 *  - ?api=list[&pin=<PIN>]                 → 공개 목록(연락처·생년월일·메모·카드 원본 숨김). 관리자 PIN 이면 전체.
 *  - ?api=admin_list&pin=<PIN>             → 전체 필드 + 숨김 포함
 *  - ?api=save   (POST JSON, pin)          → 새가족 추가/수정 + 사진 업로드(photo_b64, card_b64)
 *  - ?api=delete (POST JSON, pin)          → visible=FALSE (소프트 삭제)
 *  - ?api=set_visible (POST JSON, pin)     → visible TRUE/FALSE
 *  - ?api=ocr    (POST JSON, pin, card_b64) → OpenAI Vision(gpt-4o-mini)으로 환영카드 읽기
 *  - ?api=set_openai_key (POST JSON, pin)  → Script Properties 에 키 저장 (다시 돌려주지 않음)
 *  - ?api=set_config (POST JSON, pin)      → title, subtitle, hide_private_public
 */

var TZ = 'America/New_York';
var NEWCOMERS_SHEET = 'Newcomers';
var CONFIG_SHEET = 'Config';
var PHOTO_FOLDER_NAME = 'KYSPC_새가족사진';

var HEADERS = [
  'id', 'visit_date', 'week_label', 'status', 'name_ko', 'name_en', 'dob', 'gender', 'baptized',
  'prev_church', 'email', 'address', 'phone_home', 'phone_mobile', 'family_info', 'referrer',
  'memo', 'note', 'photo_url', 'card_url', 'created_at', 'updated_at', 'visible'
];
var CONFIG_HEADERS = ['key', 'value'];

var DEFAULT_ADMIN_PIN = 'ADMIN_PIN_HERE';   // 실제 PIN 은 시트 Config.admin_pin (배포본 시트에 설정됨)
var DEFAULT_CONFIG = {
  title: 'KYSPC 새가족',
  subtitle: '주님 안에서 한 가족이 되신 것을 환영합니다',
  hide_private_public: 'TRUE'
};

var MAX_TITLE = 60;
var MAX_SUBTITLE = 120;
var MAX_NAME = 40;
var MAX_TEXT = 200;
var MAX_MEMO = 1000;
var MAX_FAMILY = 12;

/* ─────────────────────────  웹앱 진입점  ───────────────────────── */

function doGet(e) {
  return respond_(e, true);
}

function doPost(e) {
  return respond_(e, false);
}

function respond_(e, isGet) {
  var params = {};
  var p = (e && e.parameter) ? e.parameter : {};
  for (var k in p) {
    if (p[k] !== '' && p[k] !== null && p[k] !== undefined) params[k] = p[k];
  }
  if (!isGet && e && e.postData && e.postData.contents) {
    var body = null;
    try { body = JSON.parse(e.postData.contents); } catch (err) { body = null; }
    if (body && typeof body === 'object') {
      for (var b in body) params[b] = body[b];
    }
  }

  var out;
  try {
    out = route_(params);
  } catch (err) {
    out = { ok: false, error: '서버 오류: ' + errText_(err) };
  }

  var json = JSON.stringify(out);
  var cb = String(params.callback || '').trim();
  if (cb && /^[A-Za-z_$][A-Za-z0-9_$.]*$/.test(cb)) {
    return ContentService.createTextOutput(cb + '(' + json + ');')
      .setMimeType(ContentService.MimeType.JAVASCRIPT);
  }
  return ContentService.createTextOutput(json)
    .setMimeType(ContentService.MimeType.JSON);
}

function route_(params) {
  var api = String(params.api || params.action || 'list').trim().toLowerCase();
  if (!api || api === 'list') return list_(params);
  if (api === 'admin_list' || api === 'adminlist') return adminList_(params);
  if (api === 'save') return save_(params);
  if (api === 'delete') return delete_(params);
  if (api === 'set_visible' || api === 'setvisible') return setVisible_(params);
  if (api === 'ocr') return ocr_(params);
  if (api === 'set_openai_key' || api === 'setopenaikey') return setOpenAiKey_(params);
  if (api === 'set_config' || api === 'setconfig') return setConfig_(params);
  return { ok: false, error: '알 수 없는 요청입니다: ' + api };
}

/* ─────────────────────────  목록  ───────────────────────── */

function list_(params) {
  return listPayload_(isAdminPin_(params));
}

function adminList_(params) {
  if (!isAdminPin_(params)) return { ok: false, error: '관리자 PIN이 맞지 않습니다.' };
  return listPayload_(true);
}

function listPayload_(admin) {
  var conf = readConfig_();
  var sheet = getNewcomersSheet_();
  var rows = readNewcomers_(sheet);

  var items = [];
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    if (!admin && !r.visible) continue;
    items.push(admin ? adminItem_(r) : publicItem_(r, !conf.hidePrivatePublic));
  }

  items.sort(function (a, b) {
    if (a.visit_date !== b.visit_date) return a.visit_date < b.visit_date ? 1 : -1;
    if (a.created_at !== b.created_at) return a.created_at < b.created_at ? 1 : -1;
    return a.id < b.id ? -1 : (a.id > b.id ? 1 : 0);
  });

  // 주별 요약 (최신 주가 앞)
  var weekMap = {};
  var weeks = [];
  for (var j = 0; j < items.length; j++) {
    var it = items[j];
    var w = it.visit_date || '';
    if (!weekMap[w]) {
      weekMap[w] = { visit_date: w, week_label: it.week_label || weekLabel_(w), count: 0 };
      weeks.push(weekMap[w]);
    }
    weekMap[w].count++;
  }

  var payload = {
    ok: true,
    admin: !!admin,
    config: {
      title: conf.title,
      subtitle: conf.subtitle,
      hide_private_public: conf.hidePrivatePublic ? 'TRUE' : 'FALSE'
    },
    newcomers: items,
    weeks: weeks,
    serverTime: Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm:ss')
  };

  if (admin) {
    payload.meta = {
      openaiConfigured: isOpenAiConfigured_(),
      folderUrl: getPhotoFolderUrl_(),
      sheetUrl: SpreadsheetApp.getActiveSpreadsheet().getUrl()
    };
  }
  return payload;
}

/** 공개 응답: 기본(hide_private_public=TRUE)은 환영카드의 공개 정보만.
 *  withPrivate=true(관리자가 hide_private_public=FALSE 로 설정)이면 연락처·생년월일 등 전체 필드를 내려준다. */
function publicItem_(r, withPrivate) {
  if (withPrivate) return adminItem_(r);
  return {
    id: r.id,
    visit_date: r.visit_date,
    week_label: r.week_label,
    status: r.status,
    name_ko: r.name_ko,
    name_en: r.name_en,
    gender: r.gender,
    baptized: r.baptized,
    prev_church: r.prev_church,
    referrer: r.referrer,
    photo_url: r.photo_url,
    family_names_only: familyNamesOnly_(r.family)
  };
}

/** 관리자 응답: 전체 필드 */
function adminItem_(r) {
  return {
    id: r.id,
    visit_date: r.visit_date,
    week_label: r.week_label,
    status: r.status,
    name_ko: r.name_ko,
    name_en: r.name_en,
    dob: r.dob,
    gender: r.gender,
    baptized: r.baptized,
    prev_church: r.prev_church,
    email: r.email,
    address: r.address,
    phone_home: r.phone_home,
    phone_mobile: r.phone_mobile,
    family_info: r.family_info,
    family_json: r.family,
    referrer: r.referrer,
    memo: r.memo,
    note: r.note,
    photo_url: r.photo_url,
    card_url: r.card_url,
    created_at: r.created_at,
    updated_at: r.updated_at,
    visible: r.visible
  };
}

function familyNamesOnly_(family) {
  var out = [];
  if (!family || !family.length) return out;
  for (var i = 0; i < family.length; i++) {
    var f = family[i];
    if (!f) continue;
    var name = String(f.name || '').trim();
    var rel = String(f.relation || '').trim();
    if (!name && !rel) continue;
    out.push({ relation: rel, name: name });
  }
  return out;
}

/* ─────────────────────────  새가족 추가 / 수정  ───────────────────────── */

function save_(params) {
  if (!isAdminPin_(params)) return { ok: false, error: '관리자 PIN이 필요합니다.' };

  var lock = LockService.getScriptLock();
  try {
    if (!lock.tryLock(15000)) return { ok: false, error: '요청이 몰리고 있습니다. 잠시 후 다시 시도해 주세요.' };
  } catch (err) {
    return { ok: false, error: '잠시 후 다시 시도해 주세요.' };
  }

  try {
    var sheet = getNewcomersSheet_();
    var rows = readNewcomers_(sheet);
    var id = String(firstParam_(params, ['id', 'ID', 'Id']) || '').trim();
    var target = null;
    if (id) {
      for (var i = 0; i < rows.length; i++) {
        if (rows[i].id === id) { target = rows[i]; break; }
      }
      if (!target) return { ok: false, error: '수정할 새가족 기록을 찾을 수 없습니다.' };
    }
    var base = target || null;

    var visitDate = normDate_(pick_(params, ['visit_date', 'visitDate', 'visitDateYmd'], base ? base.visit_date : ''));
    if (!visitDate || !/^\d{4}-\d{2}-\d{2}$/.test(visitDate)) {
      return { ok: false, error: '방문일자를 올바르게 입력해 주세요 (예: 2026-11-08).' };
    }

    var nameKo = cleanText_(pick_(params, ['name_ko', 'nameKo', 'name'], base ? base.name_ko : ''), MAX_NAME);
    if (!nameKo) return { ok: false, error: '한글 이름을 적어 주세요.' };

    var statusRaw = cleanText_(pick_(params, ['status'], base ? base.status : '등록'), 10);
    var status = /방문/.test(statusRaw) ? '방문' : '등록';

    var genderRaw = cleanText_(pick_(params, ['gender'], base ? base.gender : ''), 10);
    var gender = '';
    if (/남|male|^m$/i.test(genderRaw)) gender = '남';
    else if (/여|female|^f$/i.test(genderRaw)) gender = '여';

    var baptizedRaw = cleanText_(pick_(params, ['baptized'], base ? base.baptized : ''), 10);
    var baptized = '';
    if (/아니오|아니|no|^x$/i.test(baptizedRaw)) baptized = '아니오';
    else if (/예|네|yes|^o$/i.test(baptizedRaw)) baptized = '예';

    var dob = normDate_(pick_(params, ['dob', 'birth', 'birthday'], base ? base.dob : ''));
    if (dob && !/^\d{4}-\d{2}-\d{2}$/.test(dob)) dob = '';

    var email = cleanText_(pick_(params, ['email'], base ? base.email : ''), 120);
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return { ok: false, error: '이메일 형식이 올바르지 않습니다: ' + email };
    }

    var rec = {
      id: base ? base.id : newId_('N'),
      visit_date: visitDate,
      week_label: weekLabel_(visitDate),
      status: status,
      name_ko: nameKo,
      name_en: cleanText_(pick_(params, ['name_en', 'nameEn'], base ? base.name_en : ''), MAX_NAME),
      dob: dob,
      gender: gender,
      baptized: baptized,
      prev_church: cleanText_(pick_(params, ['prev_church', 'prevChurch'], base ? base.prev_church : ''), 80),
      email: email,
      address: cleanText_(pick_(params, ['address'], base ? base.address : ''), MAX_TEXT),
      phone_home: normPhone_(pick_(params, ['phone_home', 'phoneHome'], base ? base.phone_home : '')),
      phone_mobile: normPhone_(pick_(params, ['phone_mobile', 'phoneMobile'], base ? base.phone_mobile : '')),
      family: null,
      family_info: '',
      referrer: cleanText_(pick_(params, ['referrer'], base ? base.referrer : ''), 80),
      memo: cleanText_(pick_(params, ['memo'], base ? base.memo : ''), MAX_MEMO),
      note: cleanText_(pick_(params, ['note'], base ? base.note : ''), MAX_MEMO),
      photo_url: base ? base.photo_url : '',
      card_url: base ? base.card_url : '',
      created_at: base ? base.created_at : nowStr_(),
      updated_at: nowStr_(),
      visible: base ? base.visible : true
    };

    // 가족 (관계 / 이름 / 생년월일)
    if (hasParam_(params, ['family_json', 'familyJson', 'family'])) {
      var fam = parseFamily_(firstParam_(params, ['family_json', 'familyJson', 'family']));
      rec.family = fam;
      rec.family_info = JSON.stringify(fam);
    } else {
      rec.family = base ? base.family : [];
      rec.family_info = base ? base.family_info : '[]';
    }

    if (hasParam_(params, ['visible', 'Visible'])) {
      rec.visible = toBool_(firstParam_(params, ['visible', 'Visible']), true);
    }

    // 사진 업로드 (base64 data URL 또는 순수 base64)
    var stamp = Utilities.formatDate(new Date(), TZ, 'yyyyMMddHHmmss');
    var safeName = nameKo.replace(/[\\\/:*?"<>|#%&\s]+/g, '_');
    var photoB64 = firstParam_(params, ['photo_b64', 'photoB64']);
    if (photoB64) {
      var up1 = uploadImage_(photoB64, visitDate + '_' + safeName + '_photo_' + stamp);
      if (!up1.ok) return { ok: false, error: up1.error };
      rec.photo_url = up1.url;
    }
    var cardB64 = firstParam_(params, ['card_b64', 'cardB64']);
    if (cardB64) {
      var up2 = uploadImage_(cardB64, visitDate + '_' + safeName + '_card_' + stamp);
      if (!up2.ok) return { ok: false, error: up2.error };
      rec.card_url = up2.url;
    }

    var values = rowValues_(rec);

    if (base) {
      sheet.getRange(base.rowIndex, 1, 1, HEADERS.length).setValues([values]);
      rec.rowIndex = base.rowIndex;
    } else {
      var nextRow = sheet.getLastRow() + 1;
      sheet.getRange(nextRow, 1, 1, HEADERS.length).setValues([values]);
      rec.rowIndex = nextRow;
      rows.push(rec);
    }

    var payload = listPayload_(true);
    return { ok: true, id: rec.id, item: adminItem_(rec), admin: payload };
  } finally {
    try { lock.releaseLock(); } catch (e2) {}
  }
}

function rowValues_(r) {
  return [
    r.id, r.visit_date, r.week_label, r.status, r.name_ko, r.name_en, r.dob, r.gender, r.baptized,
    r.prev_church, r.email, r.address, r.phone_home, r.phone_mobile, r.family_info, r.referrer,
    r.memo, r.note, r.photo_url, r.card_url, r.created_at, r.updated_at, r.visible ? 'TRUE' : 'FALSE'
  ];
}

/* ─────────────────────────  숨김 / 삭제  ───────────────────────── */

function delete_(params) {
  if (!isAdminPin_(params)) return { ok: false, error: '관리자 PIN이 필요합니다.' };
  var res = applyVisible_(params, false);
  if (res.ok) res.deleted = true;
  return res;
}

function setVisible_(params) {
  if (!isAdminPin_(params)) return { ok: false, error: '관리자 PIN이 필요합니다.' };
  var v = toBool_(firstParam_(params, ['visible', 'Visible']), true);
  return applyVisible_(params, v);
}

function applyVisible_(params, visible) {
  var id = String(firstParam_(params, ['id', 'ID', 'Id']) || '').trim();
  if (!id) return { ok: false, error: '대상 새가족을 지정해 주세요.' };

  var lock = LockService.getScriptLock();
  try {
    if (!lock.tryLock(15000)) return { ok: false, error: '요청이 몰리고 있습니다. 잠시 후 다시 시도해 주세요.' };
  } catch (err) {
    return { ok: false, error: '잠시 후 다시 시도해 주세요.' };
  }

  try {
    var sheet = getNewcomersSheet_();
    var rows = readNewcomers_(sheet);
    var target = null;
    for (var i = 0; i < rows.length; i++) {
      if (rows[i].id === id) { target = rows[i]; break; }
    }
    if (!target) return { ok: false, error: '새가족 기록을 찾을 수 없습니다.' };

    var visibleCol = HEADERS.indexOf('visible') + 1;
    var updatedCol = HEADERS.indexOf('updated_at') + 1;
    sheet.getRange(target.rowIndex, visibleCol).setValue(visible ? 'TRUE' : 'FALSE');
    sheet.getRange(target.rowIndex, updatedCol).setValue(nowStr_());
    target.visible = visible;
    target.updated_at = nowStr_();

    var payload = listPayload_(true);
    return { ok: true, id: id, visible: visible, admin: payload };
  } finally {
    try { lock.releaseLock(); } catch (e2) {}
  }
}

/* ─────────────────────────  OpenAI OCR  ───────────────────────── */

var OCR_PROMPT = [
  '너는 한국 교회의 「새가족 환영카드」 손글씨 양식을 읽는 OCR 도우미다.',
  '사진에 적힌 내용을 정확히 읽어서 아래 형식의 JSON 객체 하나만 답한다.',
  '',
  '규칙:',
  '- 보이지 않거나 비어 있는 칸은 빈 문자열 "" 로 둔다. 추측해서 채우지 않는다.',
  '- visit_date: 방문일자. "2026년 11월 8일" → "2026-11-08"',
  '- status: 등록 / 방문 중 동그라미·체크·동그랗게 표시된 쪽. 등록에 표시면 "등록", 방문에 표시면 "방문".',
  '- name_ko: 한글 이름(성 포함). name_en: 영문 이름. 없으면 "".',
  '- dob: 생년월일 "YYYY-MM-DD".',
  '- gender: 남 / 여 중 체크된 쪽 ("남" 또는 "여").',
  '- baptized: 세례여부. 예 / 아니오 중 체크된 쪽 ("예" 또는 "아니오"). 체크가 없으면 "".',
  '- prev_church: 전 소속교회 (직분이 함께 적혀 있으면 함께 적는다).',
  '- email: 이메일 주소. address: 주소. phone_home: 집 전화. phone_mobile: 핸드폰.',
  '- family: 「가족 및 생년월일」 표의 각 행 → [{"relation":"관계","name":"이름","dob":"생년월일(또는 빈값)"}]. 없으면 [].',
  '- referrer: 인도자. memo: 메모사항. note: 참고사항.',
  '',
  '답 형식:',
  '{"visit_date":"","status":"","name_ko":"","name_en":"","dob":"","gender":"","baptized":"","prev_church":"","email":"","address":"","phone_home":"","phone_mobile":"","family":[],"referrer":"","memo":"","note":""}'
].join('\n');

function ocr_(params) {
  if (!isAdminPin_(params)) return { ok: false, error: '관리자 PIN이 필요합니다.' };

  var key = getOpenAiKey_();
  if (!key) {
    return {
      ok: false,
      code: 'no_openai_key',
      error: 'OpenAI API 키가 아직 설정되지 않았습니다. 관리자 → 설정 → 「OpenAI API 키」에 입력해 주세요.'
    };
  }

  var raw = firstParam_(params, ['card_b64', 'cardB64', 'image_b64', 'image']);
  var decoded = decodeImage_(raw);
  if (!decoded.ok) return { ok: false, error: '환영카드 사진을 읽지 못했습니다: ' + decoded.error };

  var body = {
    model: 'gpt-4o-mini',
    temperature: 0,
    max_tokens: 1200,
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: OCR_PROMPT },
      {
        role: 'user',
        content: [
          { type: 'text', text: '이 새가족 환영카드 사진을 읽어서 지정한 JSON 형식으로만 답해 주세요.' },
          { type: 'image_url', image_url: { url: decoded.dataUrl, detail: 'high' } }
        ]
      }
    ]
  };

  var resp;
  try {
    resp = UrlFetchApp.fetch('https://api.openai.com/v1/chat/completions', {
      method: 'post',
      contentType: 'application/json',
      headers: { Authorization: 'Bearer ' + key },
      payload: JSON.stringify(body),
      muteHttpExceptions: true
    });
  } catch (err) {
    return { ok: false, error: 'OpenAI 연결 실패: ' + errText_(err) };
  }

  var code = resp.getResponseCode();
  var text = resp.getContentText();
  if (code !== 200) {
    var msg = text;
    try {
      var errJson = JSON.parse(text);
      if (errJson && errJson.error && errJson.error.message) msg = errJson.error.message;
    } catch (e1) {}
    var hint = '';
    if (code === 401) hint = ' (API 키가 올바르지 않거나 만료되었습니다)';
    else if (code === 429) hint = ' (요청 한도·잔액을 확인해 주세요)';
    return { ok: false, code: 'openai_' + code, error: 'OpenAI 오류(' + code + ') ' + msg + hint };
  }

  var parsed = null;
  try {
    var data = JSON.parse(text);
    var content = data.choices[0].message.content;
    parsed = JSON.parse(content);
  } catch (e2) {
    return { ok: false, error: 'AI 응답을 해석하지 못했습니다. 다시 시도해 주세요.' };
  }

  return { ok: true, fields: normalizeOcr_(parsed), model: 'gpt-4o-mini' };
}

function normalizeOcr_(o) {
  o = o || {};
  var out = {
    visit_date: normDate_(o.visit_date || o.visitDate || ''),
    status: /방문/.test(String(o.status || '')) ? '방문' : '등록',
    name_ko: String(o.name_ko || o.nameKo || '').replace(/\s+/g, ' ').trim(),
    name_en: String(o.name_en || o.nameEn || '').replace(/\s+/g, ' ').trim(),
    dob: normDate_(o.dob || ''),
    gender: '',
    baptized: '',
    prev_church: String(o.prev_church || o.prevChurch || '').trim(),
    email: String(o.email || '').trim(),
    address: String(o.address || '').trim(),
    phone_home: String(o.phone_home || o.phoneHome || '').trim(),
    phone_mobile: String(o.phone_mobile || o.phoneMobile || '').trim(),
    family: [],
    referrer: String(o.referrer || '').trim(),
    memo: String(o.memo || '').trim(),
    note: String(o.note || '').trim()
  };
  if (/남/.test(String(o.gender || ''))) out.gender = '남';
  else if (/여/.test(String(o.gender || ''))) out.gender = '여';
  if (/아니/.test(String(o.baptized || ''))) out.baptized = '아니오';
  else if (/^예|네|yes/i.test(String(o.baptized || '').trim())) out.baptized = '예';

  if (out.visit_date && !/^\d{4}-\d{2}-\d{2}$/.test(out.visit_date)) out.visit_date = '';
  if (out.dob && !/^\d{4}-\d{2}-\d{2}$/.test(out.dob)) out.dob = '';

  out.family = parseFamily_(o.family);
  return out;
}

function setOpenAiKey_(params) {
  if (!isAdminPin_(params)) return { ok: false, error: '관리자 PIN이 필요합니다.' };
  var key = String(firstParam_(params, ['key', 'api_key', 'apiKey', 'openai_key', 'openaiKey']) || '').trim();
  if (!key) return { ok: false, error: 'OpenAI API 키를 입력해 주세요.' };
  if (!/^sk-[A-Za-z0-9_\-]{16,}$/.test(key)) return { ok: false, error: 'OpenAI API 키 형식이 아닙니다 (sk- 로 시작).' };

  PropertiesService.getScriptProperties().setProperty('OPENAI_API_KEY', key);
  setConfigValue_(getConfigSheet_(), 'openai_configured', 'TRUE');
  return { ok: true, openaiConfigured: true };
}

function getOpenAiKey_() {
  var key = '';
  try { key = PropertiesService.getScriptProperties().getProperty('OPENAI_API_KEY') || ''; } catch (e) {}
  return String(key).trim();
}

function isOpenAiConfigured_() {
  return !!getOpenAiKey_();
}

/* ─────────────────────────  설정(Config)  ───────────────────────── */

function setConfig_(params) {
  if (!isAdminPin_(params)) return { ok: false, error: '관리자 PIN이 필요합니다.' };

  var lock = LockService.getScriptLock();
  try {
    if (!lock.tryLock(15000)) return { ok: false, error: '요청이 몰리고 있습니다. 잠시 후 다시 시도해 주세요.' };
  } catch (err) {
    return { ok: false, error: '잠시 후 다시 시도해 주세요.' };
  }

  try {
    var sheet = getConfigSheet_();
    var conf = readConfig_();

    if (hasParam_(params, ['title'])) {
      var title = cleanText_(firstParam_(params, ['title']), MAX_TITLE);
      if (!title) return { ok: false, error: '앱 제목을 입력해 주세요.' };
      conf.title = title;
      setConfigValue_(sheet, 'title', title);
    }
    if (hasParam_(params, ['subtitle'])) {
      var subtitle = cleanText_(firstParam_(params, ['subtitle']), MAX_SUBTITLE);
      if (!subtitle) subtitle = DEFAULT_CONFIG.subtitle;
      conf.subtitle = subtitle;
      setConfigValue_(sheet, 'subtitle', subtitle);
    }
    if (hasParam_(params, ['hide_private_public', 'hidePrivatePublic'])) {
      var hide = toBool_(firstParam_(params, ['hide_private_public', 'hidePrivatePublic']), true);
      conf.hidePrivatePublic = hide;
      setConfigValue_(sheet, 'hide_private_public', hide ? 'TRUE' : 'FALSE');
    }

    var payload = listPayload_(true);
    return { ok: true, config: payload.config, admin: payload };
  } finally {
    try { lock.releaseLock(); } catch (e2) {}
  }
}

function readConfig_() {
  var ss = getSs_();
  var sheet = getOrCreateSheet_(ss, CONFIG_SHEET, CONFIG_HEADERS, false);
  var map = {};
  var last = sheet.getLastRow();
  if (last > 1) {
    var rows = sheet.getRange(2, 1, last - 1, 2).getValues();
    for (var i = 0; i < rows.length; i++) {
      var key = String(rows[i][0] || '').trim();
      if (!key) continue;
      map[key] = rows[i][1];
    }
  }

  var conf = {};
  var keys = ['title', 'subtitle'];
  for (var k = 0; k < keys.length; k++) {
    var name = keys[k];
    var v = cleanText_(map[name], name === 'title' ? MAX_TITLE : MAX_SUBTITLE);
    if (!v) {
      v = DEFAULT_CONFIG[name];
      setConfigValue_(sheet, name, v);
    }
    conf[name] = v;
  }

  var pin = String(map['admin_pin'] === undefined || map['admin_pin'] === null ? '' : map['admin_pin']).trim();
  if (!pin) {
    pin = DEFAULT_ADMIN_PIN;
    setConfigValue_(sheet, 'admin_pin', pin);
  }
  conf.adminPin = pin;

  var hideRaw = String(map['hide_private_public'] === undefined || map['hide_private_public'] === null ? '' : map['hide_private_public']).trim();
  if (!hideRaw) {
    hideRaw = DEFAULT_CONFIG.hide_private_public;
    setConfigValue_(sheet, 'hide_private_public', hideRaw);
  }
  conf.hidePrivatePublic = toBool_(hideRaw, true);

  return conf;
}

function readAdminPin_() {
  var ss = getSs_();
  var sheet = getOrCreateSheet_(ss, CONFIG_SHEET, CONFIG_HEADERS, false);
  var last = sheet.getLastRow();
  if (last > 1) {
    var rows = sheet.getRange(2, 1, last - 1, 2).getValues();
    for (var i = 0; i < rows.length; i++) {
      if (String(rows[i][0] || '').trim() === 'admin_pin') {
        var v = String(rows[i][1] || '').trim();
        if (v) return v;
      }
    }
  }
  return DEFAULT_ADMIN_PIN;
}

function isAdminPin_(params) {
  var pin = String(firstParam_(params, ['pin', 'PIN']) || '').trim();
  return !!pin && pin === readAdminPin_();
}

function setConfigValue_(sheet, key, value) {
  var last = sheet.getLastRow();
  if (last > 1) {
    var keys = sheet.getRange(2, 1, last - 1, 1).getValues();
    for (var i = 0; i < keys.length; i++) {
      if (String(keys[i][0] || '').trim() === key) {
        sheet.getRange(i + 2, 2).setNumberFormat('@').setValue(value);
        return;
      }
    }
  }
  sheet.getRange(sheet.getLastRow() + 1, 1, 1, 2).setNumberFormat('@').setValues([[key, value]]);
}

/* ─────────────────────────  드라이브 사진  ───────────────────────── */

function getPhotoFolder_() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('PHOTO_FOLDER_ID');
  if (id) {
    try {
      var f = DriveApp.getFolderById(id);
      if (f && !f.isTrashed()) return f;
    } catch (e) {}
  }
  var it = DriveApp.getFoldersByName(PHOTO_FOLDER_NAME);
  var folder = it.hasNext() ? it.next() : DriveApp.createFolder(PHOTO_FOLDER_NAME);
  try { folder.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW); } catch (e2) {}
  props.setProperty('PHOTO_FOLDER_ID', folder.getId());
  return folder;
}

function getPhotoFolderUrl_() {
  try { return getPhotoFolder_().getUrl(); } catch (e) { return ''; }
}

function uploadImage_(raw, nameBase) {
  var decoded = decodeImage_(raw);
  if (!decoded.ok) return { ok: false, error: '사진을 읽지 못했습니다: ' + decoded.error };
  try {
    var folder = getPhotoFolder_();
    var blob = Utilities.newBlob(decoded.bytes, decoded.mime, nameBase + '.' + decoded.ext);
    var file = folder.createFile(blob);
    try { file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW); } catch (e) {}
    return { ok: true, id: file.getId(), url: photoUrlFor_(file.getId()) };
  } catch (err) {
    return { ok: false, error: '드라이브 업로드 실패: ' + errText_(err) };
  }
}

function photoUrlFor_(fileId) {
  return 'https://lh3.googleusercontent.com/d/' + fileId + '=w1600';
}

/** data:image/jpeg;base64,... 또는 순수 base64 → { bytes, mime, ext, dataUrl } */
function decodeImage_(raw) {
  if (raw === undefined || raw === null || raw === '') return { ok: false, error: '사진 데이터가 없습니다.' };
  var s = String(raw).trim();
  var mime = 'image/jpeg';
  var ext = 'jpg';
  var m = /^data:([^;,]+);base64,/i.exec(s);
  if (m) {
    mime = m[1].toLowerCase();
    s = s.slice(m[0].length);
  }
  s = s.replace(/\s+/g, '');
  if (!s) return { ok: false, error: '사진 데이터가 비어 있습니다.' };
  if (s.length > 12 * 1024 * 1024) return { ok: false, error: '사진이 너무 큽니다(8MB 이하로 줄여 주세요).' };
  var bytes;
  try {
    bytes = Utilities.base64Decode(s);
  } catch (err) {
    return { ok: false, error: 'base64 형식이 아닙니다.' };
  }
  if (!bytes || !bytes.length) return { ok: false, error: '사진 데이터가 비어 있습니다.' };
  if (mime === 'image/png') ext = 'png';
  else if (mime === 'image/webp') ext = 'webp';
  else if (mime === 'image/gif') ext = 'gif';
  else if (mime !== 'image/jpeg' && mime !== 'image/jpg') { mime = 'image/jpeg'; ext = 'jpg'; }
  return {
    ok: true,
    bytes: bytes,
    mime: mime,
    ext: ext,
    dataUrl: 'data:' + mime + ';base64,' + Utilities.base64Encode(bytes)
  };
}

/* ─────────────────────────  시트  ───────────────────────── */

function getSs_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw new Error('스프레드시트에 연결된 스크립트가 아닙니다.');
  return ss;
}

function getOrCreateSheet_(ss, name, headers, first) {
  var sheet = ss.getSheetByName(name);
  if (!sheet) {
    var all = ss.getSheets();
    var blank = null;
    for (var i = 0; i < all.length; i++) {
      var s = all[i];
      if (s.getName() === 'Sheet1' && s.getLastRow() === 0 && s.getLastColumn() <= 1) { blank = s; break; }
    }
    if (first && blank) {
      blank.setName(name);
      sheet = blank;
    } else {
      sheet = ss.insertSheet(name);
    }
  }

  if (headers && headers.length) {
    var same = true;
    if (sheet.getLastRow() === 0) {
      same = false;
    } else {
      var cur = sheet.getRange(1, 1, 1, headers.length).getValues()[0];
      for (var j = 0; j < headers.length; j++) {
        if (String(cur[j] || '').trim() !== headers[j]) { same = false; break; }
      }
    }
    if (!same) sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    if (sheet.getFrozenRows() < 1) sheet.setFrozenRows(1);
    sheet.getRange(1, 1, 1, headers.length).setFontWeight('bold');
  }
  return sheet;
}

function getConfigSheet_() {
  var ss = getSs_();
  var sheet = getOrCreateSheet_(ss, CONFIG_SHEET, CONFIG_HEADERS, false);
  var maxRows = sheet.getMaxRows();
  if (maxRows > 1) sheet.getRange(2, 1, maxRows - 1, 2).setNumberFormat('@');
  sheet.setColumnWidth(1, 180);
  sheet.setColumnWidth(2, 520);
  return sheet;
}

function getNewcomersSheet_() {
  var ss = getSs_();
  var sheet = getOrCreateSheet_(ss, NEWCOMERS_SHEET, HEADERS, true);
  var maxRows = sheet.getMaxRows();
  if (maxRows > 1) {
    sheet.getRange(2, 1, maxRows - 1, HEADERS.length).setNumberFormat('@');
  }
  var widths = [110, 92, 150, 60, 90, 120, 92, 56, 64, 120, 170, 200, 110, 120, 240, 100, 200, 200, 230, 230, 140, 140, 70];
  for (var c = 0; c < widths.length; c++) sheet.setColumnWidth(c + 1, widths[c]);
  return sheet;
}

function readNewcomers_(sheet) {
  var out = [];
  var last = sheet.getLastRow();
  if (last < 2) return out;
  var values = sheet.getRange(2, 1, last - 1, HEADERS.length).getValues();
  for (var i = 0; i < values.length; i++) {
    var row = values[i];
    var id = String(row[0] || '').trim();
    if (!id) continue;
    var familyRaw = String(row[14] || '').trim();
    out.push({
      rowIndex: i + 2,
      id: id,
      visit_date: normDate_(row[1]),
      week_label: String(row[2] || '').trim(),
      status: String(row[3] || '등록').trim() === '방문' ? '방문' : '등록',
      name_ko: String(row[4] || '').trim(),
      name_en: String(row[5] || '').trim(),
      dob: normDate_(row[6]),
      gender: String(row[7] || '').trim(),
      baptized: String(row[8] || '').trim(),
      prev_church: String(row[9] || '').trim(),
      email: String(row[10] || '').trim(),
      address: String(row[11] || '').trim(),
      phone_home: cellText_(row[12]),
      phone_mobile: cellText_(row[13]),
      family_info: familyRaw,
      family: parseFamily_(familyRaw),
      referrer: String(row[15] || '').trim(),
      memo: String(row[16] || '').trim(),
      note: String(row[17] || '').trim(),
      photo_url: String(row[18] || '').trim(),
      card_url: String(row[19] || '').trim(),
      created_at: cellTime_(row[20]),
      updated_at: cellTime_(row[21]),
      visible: toBool_(row[22], true)
    });
  }
  return out;
}

function cellText_(v) {
  if (v === undefined || v === null) return '';
  if (Object.prototype.toString.call(v) === '[object Date]' && !isNaN(v.getTime())) {
    return Utilities.formatDate(v, TZ, 'yyyy-MM-dd');
  }
  if (typeof v === 'number') {
    var s = String(v);
    if (/^\d{10}$/.test(s)) return s.replace(/^(\d{3})(\d{3})(\d{4})$/, '$1-$2-$3');
    return s;
  }
  return String(v).trim();
}

function cellTime_(v) {
  if (v === undefined || v === null) return '';
  if (Object.prototype.toString.call(v) === '[object Date]' && !isNaN(v.getTime())) {
    return Utilities.formatDate(v, TZ, 'yyyy-MM-dd HH:mm:ss');
  }
  return String(v).trim();
}

/* ─────────────────────────  가족 파싱  ───────────────────────── */

function parseFamily_(raw) {
  var out = [];
  if (raw === undefined || raw === null || raw === '') return out;
  var list = [];
  if (Object.prototype.toString.call(raw) === '[object Array]') {
    list = raw;
  } else {
    var s = String(raw).trim();
    if (!s) return out;
    if (s.charAt(0) === '[') {
      try {
        var arr = JSON.parse(s);
        if (Object.prototype.toString.call(arr) === '[object Array]') list = arr;
      } catch (e) { list = []; }
    } else {
      // 줄 단위: 관계|이름|생년월일
      var lines = s.split(/[\n;]+/);
      for (var i = 0; i < lines.length; i++) {
        var line = String(lines[i]).trim();
        if (!line) continue;
        var seg = line.split('|');
        list.push({ relation: seg[0], name: seg[1], dob: seg[2] });
      }
    }
  }
  for (var j = 0; j < list.length && out.length < MAX_FAMILY; j++) {
    var it = list[j];
    if (!it) continue;
    var rel, name, dob;
    if (typeof it === 'string') {
      var parts = it.split('|');
      rel = parts[0]; name = parts[1]; dob = parts[2];
    } else {
      rel = it.relation; name = it.name; dob = it.dob;
    }
    rel = String(rel === undefined || rel === null ? '' : rel).trim().slice(0, 20);
    name = String(name === undefined || name === null ? '' : name).trim().slice(0, 40);
    dob = normDate_(dob);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dob)) dob = '';
    if (!rel && !name) continue;
    out.push({ relation: rel, name: name, dob: dob });
  }
  return out;
}

/* ─────────────────────────  작은 도우미  ───────────────────────── */

function hasParam_(params, keys) {
  for (var i = 0; i < keys.length; i++) {
    if (params[keys[i]] !== undefined && params[keys[i]] !== null) return true;
  }
  return false;
}

function firstParam_(params, keys) {
  for (var i = 0; i < keys.length; i++) {
    var k = keys[i];
    if (params[k] !== undefined && params[k] !== null && params[k] !== '') return params[k];
  }
  return '';
}

function pick_(params, keys, fallback) {
  for (var i = 0; i < keys.length; i++) {
    var k = keys[i];
    if (params[k] !== undefined && params[k] !== null) return params[k];
  }
  return fallback === undefined || fallback === null ? '' : fallback;
}

function cleanText_(v, max) {
  var s = String(v === undefined || v === null ? '' : v).replace(/\s+/g, ' ').trim();
  if (max && s.length > max) s = s.slice(0, max);
  return s;
}

function normPhone_(v) {
  return String(v === undefined || v === null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, 40);
}

function toBool_(v, fallback) {
  if (v === true || v === false) return v;
  var s = String(v === undefined || v === null ? '' : v).trim().toUpperCase();
  if (s === 'TRUE' || s === 'T' || s === '1' || s === 'YES' || s === 'Y' || s === 'ON') return true;
  if (s === 'FALSE' || s === 'F' || s === '0' || s === 'NO' || s === 'N' || s === 'OFF') return false;
  return fallback;
}

function normDate_(v) {
  if (v === undefined || v === null) return '';
  if (Object.prototype.toString.call(v) === '[object Date]' && !isNaN(v.getTime())) {
    return Utilities.formatDate(v, TZ, 'yyyy-MM-dd');
  }
  var s = String(v).trim();
  if (!s) return '';
  var m = s.match(/(\d{4})\s*[-/.년]\s*(\d{1,2})\s*[-/.월]\s*(\d{1,2})/);
  if (m) {
    var mm = ('0' + m[2]).slice(-2);
    var dd = ('0' + m[3]).slice(-2);
    return m[1] + '-' + mm + '-' + dd;
  }
  return s.slice(0, 10);
}

function weekLabel_(dateStr) {
  var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || ''));
  if (!m) return '';
  var d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0);
  var days = ['주일', '월요일', '화요일', '수요일', '목요일', '금요일', '토요일'];
  return d.getFullYear() + '년 ' + (d.getMonth() + 1) + '월 ' + d.getDate() + '일 ' + days[d.getDay()];
}

function nowStr_() {
  return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm:ss');
}

function newId_(prefix) {
  return prefix + Utilities.getUuid().replace(/-/g, '').slice(0, 10);
}

function errText_(err) {
  if (!err) return '알 수 없는 오류';
  return String(err.message || err);
}

/* ─────────────────────────  관리용  ───────────────────────── */

/** 에디터에서 직접 실행: 탭·헤더·기본 설정·사진 폴더를 준비하고 요약을 로그에 남긴다. */
function setup() {
  var ss = getSs_();
  var conf = readConfig_();
  var newcomersSheet = getNewcomersSheet_();
  var folder = getPhotoFolder_();

  var info = {
    spreadsheet: ss.getUrl(),
    spreadsheetId: ss.getId(),
    config: conf,
    folder: folder.getName(),
    folderUrl: folder.getUrl(),
    folderId: folder.getId(),
    newcomers: readNewcomers_(newcomersSheet).length,
    openaiConfigured: isOpenAiConfigured_()
  };
  Logger.log(JSON.stringify(info, null, 2));
  return info;
}
