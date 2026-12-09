// Google Apps Script for Code Playground: email verification + sign-up sheet + Special users.
//
// WHERE IS THE SHEET?  Create a Google Sheet (sheets.google.com), open Extensions > Apps Script and paste this file there.
// Verified sign-ups are written to a tab called "Signups" of THAT sheet (in the Google Drive of the account that created it).
// Refused attempts are listed in a tab called "Rejected".
//
// Columns: Signed up at | Name | Email | Method | School | Status | Mobile | Special
// A row is added ONLY after the person has typed the 6-digit code that was emailed to them (Method = "email (verified)").
// "Special": put 1 here (or tick the box in the app's Administrator dashboard > Users) to make that user a "special" user.
//
// SETUP (do these once, in this order):
//  1. Set ADMIN_KEY below to a long secret that only you know, and ADMIN_EMAIL to the administrator's own email address. Save.
//  2. Choose the function  authorize_  in the toolbar and press Run. Google asks for permission: it needs to read/write this sheet and
//     to SEND EMAIL AS YOU (that is how the verification codes are sent). Click Advanced > Go to project > Allow.
//  3. Deploy > New deployment > Web app > Execute as: Me, Who has access: Anyone. Copy the URL (ends with /exec).
//  4. In the app: sign in as the administrator > dashboard > "Users & sign-up sheet" > paste the URL > Test connection > Save changes.
// After you edit this script later: Deploy > Manage deployments > Edit > New version.
//
// Free Gmail accounts can send about 100 emails a day (Google Workspace: about 1500), so that is the daily sign-up limit.

const SHEET_NAME = 'Signups';
const KEY = 'pyplay';                  // must match SHEET_KEY in index.html
const ADMIN_EMAIL = '';                // the administrator's email address. Password-reset codes are ONLY ever sent to this address. Needed to reset / change the administrator password by email.
const ADMIN_KEY = '';                  // CHOOSE a long secret (20+ random characters). Needed by the dashboard to list users / set Special.
const MAIL_NAME = 'Code Playground';   // the sender name people see
const POW_BITS = 16;                   // must be <= POW_BITS in index.html (the page uses 16)
const CODE_TTL = 600;                  // a code is valid for 10 minutes (seconds)
const MAX_TRIES = 5;                   // wrong codes allowed per code
const MAX_SENDS_PER_EMAIL_HOUR = 4;    // codes that may be requested for one email address per hour
const MAX_ADMIN_CODES_PER_HOUR = 3;    // password-reset codes that may be requested per hour (whole app)
const MAX_MAIL_PER_HOUR = 40;          // codes sent per hour for the whole app
const MAX_STATUS_PER_MINUTE = 120;     // lookups (exists / special) allowed per minute (whole app)
const MAX_ROWS = 5000;                 // stop adding rows after this many signups
const MAX_BODY = 4000;
const MAX_AGE_MS = 15 * 60 * 1000;     // a request is only valid for 15 minutes
const VERSION = 5;
const STATUSES = ['Teacher', 'Student', 'Assistant Professor', 'Professor'];   // ("Others: ..." is also accepted)
const HEADERS = ['Signed up at', 'Name', 'Email', 'Method', 'School', 'Status', 'Mobile', 'Special', 'Inbox'];
const INBOX_MAX_CODE = 45000;          // a Google Sheet cell holds at most 50,000 characters
const INBOX_KEEP = 50;                 // submissions kept per user
const INBOX_DAYS = 60;                 // and for how many days
const MAX_INBOX_BODY = 130000;
const BLOCKED_DOMAINS = ['mailinator.com','guerrillamail.com','10minutemail.com','tempmail.com','yopmail.com','trashmail.com','sharklasers.com','getnada.com','dispostable.com','maildrop.cc'];

// Run this once from the editor (see SETUP step 2) so Google asks you to allow sending email.
function authorize_() {
  SpreadsheetApp.getActiveSpreadsheet();
  Logger.log('Emails you can still send today: ' + MailApp.getRemainingDailyQuota());
}

// ---- lookups: ping (connection test) and status (is this email registered / special?) ----
function doGet(e) {
  const p = (e && e.parameter) || {};
  if (p.key !== KEY) return json_({ ok: false, error: 'bad request' });
  if (p.action === 'ping') {
    let mail = -1;
    try { mail = MailApp.getRemainingDailyQuota(); } catch (x) {}
    const sh = sheet_();
    return json_({ ok: true, ver: VERSION, sheet: SHEET_NAME, rows: Math.max(0, sh.getLastRow() - 1), mail: mail, admin: !!ADMIN_KEY, adminEmail: !!ADMIN_EMAIL });
  }
  if (p.action === 'adminconsume') {       // called by the app's server: is this reset token valid? (single use)
    const cache0 = CacheService.getScriptCache();
    const ck = 'ak' + Math.floor(Date.now() / 60000), cn = Number(cache0.get(ck) || 0);
    if (cn >= 30) return json_({ ok: false, error: 'busy' });
    cache0.put(ck, String(cn + 1), 120);
    const tok = String(p.token || '');
    if (tok.length < 40) return json_({ ok: false });
    const tk = 'rt:' + hashCode_(tok, 'rt', 'admin');
    if (!cache0.get(tk)) return json_({ ok: false });
    cache0.remove(tk);
    return json_({ ok: true });
  }
  if (p.action !== 'status') return json_({ ok: false, error: 'bad request' });
  const email = clean_(p.email).toLowerCase();
  if (!email || email.length > 100) return json_({ ok: false, error: 'bad email' });
  const cache = CacheService.getScriptCache();
  const k = 's' + Math.floor(Date.now() / 60000), n = Number(cache.get(k) || 0);
  if (n >= MAX_STATUS_PER_MINUTE) return json_({ ok: false, error: 'busy' });
  cache.put(k, String(n + 1), 120);
  const sh = sheet_();
  const row = findRow_(sh, email);
  if (!row) return json_({ ok: true, exists: false, special: 0 });
  return json_({ ok: true, exists: !isPlaceholder_(sh, row), special: isSpecial_(sh.getRange(row, 8).getValue()) ? 1 : 0, inbox: isSpecial_(sh.getRange(row, 9).getValue()) ? 1 : 0 });
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const raw = (e && e.postData && e.postData.contents) || '';
    if (raw.length > MAX_INBOX_BODY) return json_({ ok: false, error: 'Request too big.' });
    let d;
    try { d = JSON.parse(raw); } catch (x) { return json_({ ok: false, error: 'Bad request.' }); }
    if (d.key !== KEY) return json_({ ok: false, error: 'Bad key.' });
    if (!/^inbox_/.test(String(d.action || '')) && raw.length > MAX_BODY) return json_({ ok: false, error: 'Request too big.' });
    if (d.action === 'sendcode') return json_(sendCode_(d));
    if (d.action === 'verify') return json_(verify_(d));
    if (d.action === 'adminsendcode') return json_(adminSend_(d));
    if (d.action === 'adminverify') return json_(adminVerify_(d));
    if (/^inbox_(status|submit|mine|subget|pubget)$/.test(String(d.action || ''))) return json_(inboxUser_(d));
    if (d.action) return admin_(d);
    return json_({ ok: false, error: 'Sign-ups now need email verification. Please update the app.' });
  } finally {
    lock.releaseLock();
  }
}

// ---- step 1: email a 6-digit code ----
function sendCode_(d) {
  const email = clean_(d.email).toLowerCase();
  const now = Date.now();
  // freshness + proof-of-work (makes bulk requests expensive) + one-time use
  const ts = Number(d.ts);
  if (!isFinite(ts) || Math.abs(now - ts) > MAX_AGE_MS) return no_('stale', 'Your device clock looks wrong or the request is too old. Please try again.', email);
  const nonce = String(d.nonce === undefined ? '' : d.nonce);
  if (!/^\d{1,12}$/.test(nonce)) return no_('bad nonce', 'Request refused.', email);
  const digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(d.email).toLowerCase() + '|' + ts + '|' + nonce);
  if (zeroBits_(digest) < POW_BITS) return no_('weak proof', 'Request refused.', email);
  const cache = CacheService.getScriptCache();
  const rk = 'n:' + email + ':' + ts + ':' + nonce;
  if (cache.get(rk)) return no_('replay', 'Request refused.', email);
  cache.put(rk, '1', 21600);
  if (!/^[^\s@<>"',;]{1,64}@[a-z0-9.-]{1,190}\.[a-z]{2,24}$/.test(email) || email.length > 100) return no_('bad email', 'Enter a valid email address.', email);
  if (BLOCKED_DOMAINS.indexOf(email.split('@')[1]) !== -1) return no_('blocked domain', 'Temporary email services are not accepted. Please use your own email address.', email);

  let profile = null;
  if (d.profile) {
    profile = checkProfile_(d.profile);
    if (typeof profile === 'string') return no_(profile, 'Please check the details you entered (' + profile + ').', email);
  }
  const sh = sheet_();
  const have = findRow_(sh, email);
  if (d.kind === 'signup' && have && !isPlaceholder_(sh, have)) return { ok: false, code: 'exists', error: 'This email is already registered.' };

  const hk = 'sh' + Math.floor(now / 3600000), nh = Number(cache.get(hk) || 0);
  const ek = 'se:' + email + ':' + Math.floor(now / 3600000), ne = Number(cache.get(ek) || 0);
  if (nh >= MAX_MAIL_PER_HOUR) return no_('mail rate limit', 'Too many verification emails are being requested right now. Please try again in a little while.', email);
  if (ne >= MAX_SENDS_PER_EMAIL_HOUR) return no_('email rate limit', 'Too many codes were requested for this email. Please wait an hour and try again.', email);
  let quota = 0;
  try { quota = MailApp.getRemainingDailyQuota(); } catch (x) { return { ok: false, code: 'auth', error: 'The email service is not authorized yet. The administrator must run the authorize_ function in the Apps Script once.' }; }
  if (quota < 1) return { ok: false, code: 'quota', error: 'The daily email limit has been reached. Please try again tomorrow.' };

  const code = String(100000 + (parseInt(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, Utilities.getUuid() + now).slice(0, 4).map(function (b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }).join(''), 16) % 900000));
  const salt = Utilities.getUuid();
  cache.put('vc:' + email, JSON.stringify({ h: hashCode_(code, salt, email), s: salt, n: 0, p: profile }), CODE_TTL);
  cache.put(hk, String(nh + 1), 7200);
  cache.put(ek, String(ne + 1), 7200);
  MailApp.sendEmail(email, 'Your ' + MAIL_NAME + ' verification code: ' + code,
    'Your verification code is: ' + code + '\n\nIt is valid for ' + Math.round(CODE_TTL / 60) + ' minutes.\n\n' +
    'If you did not try to create or use an account, you can ignore this email.\n\n' + MAIL_NAME, { name: MAIL_NAME, noReply: true });
  return { ok: true, ttl: CODE_TTL };
}

// ---- administrator password: a 6-digit code is emailed ONLY to ADMIN_EMAIL; the right code gives a one-time reset token ----
function adminSend_(d) {
  if (!ADMIN_EMAIL) return { ok: false, code: 'noadmin', error: 'The administrator email is not set up. In the Apps Script set ADMIN_EMAIL, then Deploy > Manage deployments > Edit > New version.' };
  const now = Date.now(), ts = Number(d.ts);
  if (!isFinite(ts) || Math.abs(now - ts) > MAX_AGE_MS) return no_('admin stale', 'Your device clock looks wrong or the request is too old. Please try again.', 'admin');
  const nonce = String(d.nonce === undefined ? '' : d.nonce);
  if (!/^\d{1,12}$/.test(nonce)) return no_('admin bad nonce', 'Request refused.', 'admin');
  if (zeroBits_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, 'admin|' + ts + '|' + nonce)) < POW_BITS) return no_('admin weak proof', 'Request refused.', 'admin');
  const cache = CacheService.getScriptCache();
  const rk = 'n:admin:' + ts + ':' + nonce;
  if (cache.get(rk)) return no_('admin replay', 'Request refused.', 'admin');
  cache.put(rk, '1', 21600);
  const hk = 'ah' + Math.floor(now / 3600000), nh = Number(cache.get(hk) || 0);
  if (nh >= MAX_ADMIN_CODES_PER_HOUR) return { ok: false, code: 'rate', error: 'Too many code requests. Please wait an hour and try again.' };
  let quota = 0;
  try { quota = MailApp.getRemainingDailyQuota(); } catch (x) { return { ok: false, code: 'auth', error: 'The email service is not authorized yet. Run the authorize_ function in the Apps Script once.' }; }
  if (quota < 1) return { ok: false, code: 'quota', error: 'The daily email limit has been reached. Please try again tomorrow.' };
  const code = String(100000 + (parseInt(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, Utilities.getUuid() + now).slice(0, 4).map(function (b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }).join(''), 16) % 900000));
  const salt = Utilities.getUuid();
  cache.put('ac', JSON.stringify({ h: hashCode_(code, salt, 'admin'), s: salt, n: 0 }), CODE_TTL);
  cache.put(hk, String(nh + 1), 7200);
  MailApp.sendEmail(ADMIN_EMAIL, 'Administrator password code: ' + code,
    'Someone asked to reset or change the administrator password of ' + MAIL_NAME + '.\n\nThe code is: ' + code + '\n\nIt is valid for ' + Math.round(CODE_TTL / 60) + ' minutes.\n\n' +
    'If this was not you, ignore this email: without the code nothing changes (and consider changing the sheet admin key).\n\n' + MAIL_NAME, { name: MAIL_NAME, noReply: true });
  return { ok: true, ttl: CODE_TTL, to: mask_(ADMIN_EMAIL) };
}
function adminVerify_(d) {
  const code = String(d.code || '');
  if (!/^\d{6}$/.test(code)) return { ok: false, code: 'format', error: 'Enter the 6-digit code from the email.' };
  const cache = CacheService.getScriptCache();
  const raw = cache.get('ac');
  if (!raw) return { ok: false, code: 'expired', error: 'This code has expired or was not requested. Request a new one.' };
  const rec = JSON.parse(raw);
  if (hashCode_(code, rec.s, 'admin') !== rec.h) {
    rec.n++;
    if (rec.n >= MAX_TRIES) { cache.remove('ac'); return { ok: false, code: 'locked', error: 'Too many wrong attempts. Request a new code.' }; }
    cache.put('ac', JSON.stringify(rec), CODE_TTL);
    return { ok: false, code: 'wrong', left: MAX_TRIES - rec.n, error: 'Wrong code. ' + (MAX_TRIES - rec.n) + ' attempt(s) left.' };
  }
  cache.remove('ac');
  const token = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
  cache.put('rt:' + hashCode_(token, 'rt', 'admin'), '1', CODE_TTL);     // valid for 10 minutes, usable once
  return { ok: true, token: token };
}
function mask_(e) {
  const a = String(e).split('@'), dom = (a[1] || '').split('.');
  return a[0].slice(0, 2) + '***@' + dom[0].slice(0, 2) + '***.' + dom.slice(1).join('.');
}

// ---- step 2: check the code; only then the sign-up row is written ----
function verify_(d) {
  const email = clean_(d.email).toLowerCase();
  const code = String(d.code || '');
  if (!/^\d{6}$/.test(code)) return { ok: false, code: 'format', error: 'Enter the 6-digit code from the email.' };
  const cache = CacheService.getScriptCache();
  const raw = cache.get('vc:' + email);
  if (!raw) return { ok: false, code: 'expired', error: 'This code has expired or was not requested. Press "Resend code" to get a new one.' };
  const rec = JSON.parse(raw);
  if (rec.n >= MAX_TRIES) { cache.remove('vc:' + email); return { ok: false, code: 'locked', error: 'Too many wrong attempts. Press "Resend code" to get a new code.' }; }
  if (hashCode_(code, rec.s, email) !== rec.h) {
    rec.n++;
    if (rec.n >= MAX_TRIES) { cache.remove('vc:' + email); return { ok: false, code: 'locked', error: 'Too many wrong attempts. Press "Resend code" to get a new code.' }; }
    cache.put('vc:' + email, JSON.stringify(rec), CODE_TTL);
    return { ok: false, code: 'wrong', left: MAX_TRIES - rec.n, error: 'Wrong code. ' + (MAX_TRIES - rec.n) + ' attempt(s) left.' };
  }
  cache.remove('vc:' + email);
  const sh = sheet_();
  const row = findRow_(sh, email);
  if (row && isPlaceholder_(sh, row)) {
    // the administrator had already marked this email (e.g. as Special) before the person signed up: fill in the details, keep the Special value
    if (rec.p) sh.getRange(row, 1, 1, 7).setValues([[new Date(), rec.p.name, email, 'email (verified)', rec.p.school, rec.p.status, rec.p.mobile]]);
  } else if (row) sh.getRange(row, 4).setValue('email (verified)');
  else if (rec.p) {
    if (sh.getLastRow() >= MAX_ROWS + 1) return { ok: false, code: 'full', error: 'The sign-up sheet is full. Please tell the administrator.' };
    sh.appendRow([new Date(), rec.p.name, email, 'email (verified)', rec.p.school, rec.p.status, rec.p.mobile, '']);
  }
  return { ok: true };
}

function checkProfile_(p) {
  const name = clean_(p.name), school = clean_(p.school), status = clean_(p.status), mobileRaw = String(p.mobile || '').trim().slice(0, 30);
  const bad_ = /[<>{}\[\]\\|`]/, url_ = /(https?:|www\.)/i;
  if (!name || name.length > 60 || bad_.test(name) || url_.test(name) || /[a-z0-9-]+\.(com|net|org|ru|xyz|top|info|biz|io|me|co|cn|tk|ml)\b/i.test(name)) return 'name';
  if (!school || school.length > 100 || bad_.test(school) || url_.test(school)) return 'school';
  if (!(STATUSES.indexOf(status) !== -1 || /^Others: .{1,60}$/.test(status)) || bad_.test(status) || url_.test(status)) return 'status';
  if (mobileRaw && (!/^\+?[0-9 ()-]{7,20}$/.test(mobileRaw) || mobileRaw.replace(/\D/g, '').length < 7)) return 'mobile';
  return { name: name, school: school, status: status, mobile: clean_(mobileRaw) };
}

// ---- administrator actions (need ADMIN_KEY): list users, set / clear Special ----
function admin_(d) {
  const cache = CacheService.getScriptCache();
  const fk = 'af' + Math.floor(Date.now() / 3600000), fails = Number(cache.get(fk) || 0);
  if (!ADMIN_KEY) return json_({ ok: false, error: 'The dashboard is disabled: set ADMIN_KEY in the Apps Script first.' });
  if (fails >= 10) return json_({ ok: false, error: 'Too many wrong admin keys. Try again in an hour.' });
  if (String(d.adminKey || '') !== ADMIN_KEY) { cache.put(fk, String(fails + 1), 3700); return json_({ ok: false, error: 'Wrong sheet admin key.' }); }
  const sh = sheet_();
  if (d.action === 'list') {
    const n = sh.getLastRow() - 1;
    const vals = n > 0 ? sh.getRange(2, 1, n, 9).getValues() : [];
    return json_({ ok: true, rows: vals.map(function (r) {
      return { at: r[0] instanceof Date ? r[0].toISOString() : String(r[0]), name: String(r[1]), email: String(r[2]), method: String(r[3]), school: String(r[4]), status: String(r[5]), mobile: String(r[6]), special: isSpecial_(r[7]) ? 1 : 0, inbox: isSpecial_(r[8]) ? 1 : 0 };
    }) });
  }
  if (d.action === 'setSpecial') {
    // Records Special (1) or Normal (empty) in column H. Works for any valid email: if the person has not signed up yet, a placeholder row is added.
    const email = clean_(d.email).toLowerCase();
    if (!isEmail_(email)) return json_({ ok: false, error: 'That is not a valid email address.' });
    const err = setFlag_(sh, email, 8, Number(d.value) === 1);
    return json_(err ? { ok: false, error: err } : { ok: true });
  }
  if (/^inbox_/.test(String(d.action || ''))) return json_(inboxAdmin_(d, sh));
  return json_({ ok: false, error: 'unknown action' });
}

function sheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName(SHEET_NAME) || ss.insertSheet(SHEET_NAME);
  if (sh.getLastRow() === 0) sh.appendRow(HEADERS);
  else {
    if (sh.getRange(1, 5).getValue() === '') sh.getRange(1, 5, 1, 4).setValues([HEADERS.slice(4, 8)]);
    if (sh.getRange(1, 8).getValue() === '') sh.getRange(1, 8).setValue('Special');
    if (sh.getRange(1, 9).getValue() === '') sh.getRange(1, 9).setValue('Inbox');
  }
  return sh;
}
function findRow_(sh, email) {
  const n = sh.getLastRow() - 1;
  if (n < 1) return 0;
  const col = sh.getRange(2, 3, n, 1).getValues();
  for (let i = 0; i < col.length; i++) if (String(col[i][0]).toLowerCase() === email) return i + 2;
  return 0;
}
function isEmail_(e) { return /^[^\s@<>"',;]{1,64}@[a-z0-9.-]{1,190}\.[a-z]{2,24}$/.test(e) && e.length <= 100; }
// column 8 = Special, column 9 = Inbox (may submit code and receive code from the administrator). A row added only to hold a flag is a "placeholder".
function setFlag_(sh, email, col, on) {
  const row = findRow_(sh, email);
  if (on) {
    if (row) sh.getRange(row, col).setValue(1);
    else {
      if (sh.getLastRow() >= MAX_ROWS + 1) return 'The sign-up sheet is full.';
      sh.appendRow([new Date(), '', email, 'added by administrator', '', '', '', col === 8 ? 1 : '', col === 9 ? 1 : '']);
    }
  } else if (row) {
    sh.getRange(row, col).setValue('');
    if (isPlaceholder_(sh, row) && String(sh.getRange(row, 8).getValue()).trim() === '' && String(sh.getRange(row, 9).getValue()).trim() === '') sh.deleteRow(row);
  }
  return '';
}
function isSpecial_(v) { return String(v).trim() === '1'; }
function isPlaceholder_(sh, row) { return String(sh.getRange(row, 4).getValue()) === 'added by administrator'; }

function hashCode_(code, salt, email) {
  const b = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, salt + ':' + email + ':' + code);
  return b.map(function (x) { return ('0' + (x & 0xff).toString(16)).slice(-2); }).join('');
}
function zeroBits_(bytes) {
  let z = 0;
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i] & 0xff;
    if (b === 0) { z += 8; continue; }
    z += Math.clz32(b) - 24;
    break;
  }
  return z;
}

// Refused attempts are listed (up to 500) in a "Rejected" tab so you can see what was blocked and why
function no_(why, message, email) {
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sh = ss.getSheetByName('Rejected') || ss.insertSheet('Rejected');
    if (sh.getLastRow() === 0) sh.appendRow(['Time', 'Reason', 'Email']);
    if (sh.getLastRow() < 501) sh.appendRow([new Date(), why, email]);
  } catch (x) {}
  return { ok: false, code: 'refused', error: message };
}

function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

// Stops text like =IMPORTXML(...) typed as a name from running as a spreadsheet formula
function clean_(v) {
  v = String(v || '').trim().slice(0, 100);
  return /^[=+\-@]/.test(v) ? "'" + v : v;
}

// ===================== Submit & inbox (Google Sheet method) =====================
// Tabs: "Submissions" (id | time | email | name | tool | note | review | reviewed | code) and "Published" (id | time | to | tool | title | code).
function tab_(name, headers) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName(name) || ss.insertSheet(name);
  if (sh.getLastRow() === 0) sh.appendRow(headers);
  return sh;
}
function subs_() { return tab_('Submissions', ['id', 'time', 'email', 'name', 'tool', 'note', 'review', 'reviewed', 'code']); }
function pubs_() { return tab_('Published', ['id', 'time', 'to', 'tool', 'title', 'code']); }
function addRow_(sh, vals) {      // plain-text cells, so code that starts with = or + is never run as a formula
  const r = sh.getLastRow() + 1;
  const rg = sh.getRange(r, 1, 1, vals.length);
  rg.setNumberFormat('@');
  rg.setValues([vals]);
}
function cutText_(v, n) { return String(v || '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').slice(0, n); }
function inboxEnabled_(email) {
  const main = sheet_();
  const row = findRow_(main, email);
  return !!row && isSpecial_(main.getRange(row, 9).getValue());
}
function inboxPrune_(email) {
  const sh = subs_(), n = sh.getLastRow() - 1;
  if (n >= 1) {
    const v = sh.getRange(2, 1, n, 3).getValues();       // id, time, email
    const cut = Date.now() - INBOX_DAYS * 86400000, kill = {}, mine = [];
    for (let i = 0; i < v.length; i++) {
      if (Number(v[i][1]) < cut) kill[i + 2] = 1;
      else if (email && String(v[i][2]) === email) mine.push({ row: i + 2, at: Number(v[i][1]) });
    }
    mine.sort(function (a, b) { return b.at - a.at; });
    for (let j = INBOX_KEEP; j < mine.length; j++) kill[mine[j].row] = 1;
    Object.keys(kill).map(Number).sort(function (a, b) { return b - a; }).forEach(function (r) { sh.deleteRow(r); });
  }
  const ps = pubs_(), pn = ps.getLastRow() - 1;
  if (pn >= 1) {
    const pv = ps.getRange(2, 1, pn, 2).getValues(), cut2 = Date.now() - INBOX_DAYS * 86400000;
    for (let k = pv.length - 1; k >= 0; k--) if (Number(pv[k][1]) < cut2) ps.deleteRow(k + 2);
  }
}
function addressed_(to, email, enabled) {
  if (String(to) === 'all') return enabled;
  return String(to).split(',').indexOf(email) !== -1;
}
function inboxUser_(d) {
  const email = clean_(d.email).toLowerCase();
  if (!isEmail_(email)) return { ok: false, error: 'Bad email address.' };
  const cache = CacheService.getScriptCache();
  const k = 'ib' + Math.floor(Date.now() / 60000), cn = Number(cache.get(k) || 0);
  if (cn >= 300) return { ok: false, error: 'The service is busy. Please try again in a minute.' };
  cache.put(k, String(cn + 1), 120);
  const enabled = inboxEnabled_(email);
  if (d.action === 'inbox_status') return { ok: true, enabled: enabled };
  if (!enabled) return { ok: false, code: 'notenabled', error: 'Submitting is not enabled for your account.' };
  const op = String(d.action).slice(6);
  if (op === 'submit') {
    const tool = d.tool, code = String(d.code || '');
    if (tool !== 'python' && tool !== 'sql') return { ok: false, error: 'Unknown editor.' };
    if (!code.trim()) return { ok: false, error: 'The editor is empty, so there is nothing to submit.' };
    if (code.length > INBOX_MAX_CODE) return { ok: false, error: 'That is too long to submit (limit ' + INBOX_MAX_CODE + ' characters).' };
    const hk = 'ih:' + email + ':' + Math.floor(Date.now() / 3600000), nh = Number(cache.get(hk) || 0);
    if (cache.get('il:' + email)) return { ok: false, error: 'Please wait a few seconds before submitting again.' };
    if (nh >= 60) return { ok: false, error: 'Too many submissions this hour. Please try again later.' };
    cache.put('il:' + email, '1', 5); cache.put(hk, String(nh + 1), 7200);
    const id = Utilities.getUuid().replace(/-/g, '').slice(0, 16);
    addRow_(subs_(), [id, Date.now(), email, cutText_(d.name, 60) || email, tool, cutText_(d.note, 200), '', 0, code]);
    inboxPrune_(email);
    return { ok: true, id: id };
  }
  inboxPrune_(null);
  if (op === 'mine') {
    const sh = subs_(), n = sh.getLastRow() - 1, out = [];
    if (n >= 1) {
      const v = sh.getRange(2, 1, n, 8).getValues();
      for (let i = v.length - 1; i >= 0; i--) if (String(v[i][2]) === email) out.push({ id: String(v[i][0]), at: Number(v[i][1]), tool: String(v[i][4]), note: String(v[i][5]), review: String(v[i][6]), reviewed: Number(v[i][7]) ? 1 : 0 });
    }
    out.sort(function (a, b) { return b.at - a.at; });
    const ps = pubs_(), pn = ps.getLastRow() - 1, inbox = [];
    if (pn >= 1) {
      const pv = ps.getRange(2, 1, pn, 5).getValues();
      for (let j = 0; j < pv.length; j++) if (addressed_(pv[j][2], email, enabled)) inbox.push({ id: String(pv[j][0]), at: Number(pv[j][1]), tool: String(pv[j][3]), title: String(pv[j][4]) });
    }
    inbox.sort(function (a, b) { return b.at - a.at; });
    return { ok: true, submissions: out, inbox: inbox.slice(0, 300) };
  }
  const id = String(d.id || '');
  if (op === 'subget') {
    const sh = subs_(), n = sh.getLastRow() - 1;
    if (n >= 1) { const v = sh.getRange(2, 1, n, 9).getValues(); for (let i = 0; i < v.length; i++) if (String(v[i][0]) === id && String(v[i][2]) === email) return { ok: true, tool: String(v[i][4]), code: String(v[i][8]) }; }
    return { ok: false, error: 'Not found.' };
  }
  if (op === 'pubget') {
    const ps = pubs_(), pn = ps.getLastRow() - 1;
    if (pn >= 1) { const pv = ps.getRange(2, 1, pn, 6).getValues(); for (let j = 0; j < pv.length; j++) if (String(pv[j][0]) === id && addressed_(pv[j][2], email, enabled)) return { ok: true, tool: String(pv[j][3]), title: String(pv[j][4]), code: String(pv[j][5]) }; }
    return { ok: false, error: 'Not found.' };
  }
  return { ok: false, error: 'unknown' };
}
function inboxAdmin_(d, main) {       // the sheet admin key has already been checked
  const op = String(d.action).slice(6);
  inboxPrune_(null);
  const sh = subs_(), n = sh.getLastRow() - 1;
  const findSub = function (id) { if (n >= 1) { const v = sh.getRange(2, 1, n, 1).getValues(); for (let i = 0; i < v.length; i++) if (String(v[i][0]) === id) return i + 2; } return 0; };
  if (op === 'list') {
    const rows = [];
    if (n >= 1) {
      const v = sh.getRange(2, 1, n, 9).getValues();
      for (let i = v.length - 1; i >= 0 && rows.length < 500; i--) rows.push({ id: String(v[i][0]), at: Number(v[i][1]), email: String(v[i][2]), name: String(v[i][3]), tool: String(v[i][4]), note: String(v[i][5]), review: String(v[i][6]), reviewed: Number(v[i][7]) ? 1 : 0, len: String(v[i][8]).length });
    }
    return { ok: true, rows: rows };
  }
  if (op === 'get') {
    const r = findSub(String(d.id || ''));
    if (!r) return { ok: false, error: 'Not found.' };
    const v = sh.getRange(r, 1, 1, 9).getValues()[0];
    return { ok: true, id: String(v[0]), at: Number(v[1]), email: String(v[2]), name: String(v[3]), tool: String(v[4]), note: String(v[5]), review: String(v[6]), reviewed: Number(v[7]) ? 1 : 0, code: String(v[8]) };
  }
  if (op === 'review') {
    const r = findSub(String(d.id || ''));
    if (!r) return { ok: false, error: 'Not found.' };
    const rg = sh.getRange(r, 7, 1, 2); rg.setNumberFormat('@'); rg.setValues([[cutText_(d.review, 1000), d.reviewed ? 1 : 0]]);
    return { ok: true };
  }
  if (op === 'delete') {
    const r = findSub(String(d.id || ''));
    if (r) sh.deleteRow(r);
    return { ok: true };
  }
  if (op === 'users') {
    const mn = main.getLastRow() - 1, list = [];
    if (mn >= 1) { const v = main.getRange(2, 3, mn, 7).getValues(); for (let i = 0; i < v.length; i++) if (isSpecial_(v[i][6])) list.push(String(v[i][0]).toLowerCase()); }
    return { ok: true, users: list.sort() };
  }
  if (op === 'setuser') {
    const email = clean_(d.email).toLowerCase();
    if (!isEmail_(email)) return { ok: false, error: 'That is not a valid email address.' };
    const err = setFlag_(main, email, 9, !!d.on);
    return err ? { ok: false, error: err } : { ok: true };
  }
  if (op === 'publish') {
    const tool = d.tool, code = String(d.code || ''), to = d.to || {};
    if ((tool !== 'python' && tool !== 'sql') || !code.trim()) return { ok: false, error: 'There is nothing to publish.' };
    if (code.length > INBOX_MAX_CODE) return { ok: false, error: 'That is too long (limit ' + INBOX_MAX_CODE + ' characters).' };
    let dest, count;
    if (to.mode === 'all') {
      dest = 'all'; count = 0;
      const mn = main.getLastRow() - 1;
      if (mn >= 1) { const v = main.getRange(2, 9, mn, 1).getValues(); for (let i = 0; i < v.length; i++) if (isSpecial_(v[i][0])) count++; }
    } else {
      const seen = {}, em = [];
      (to.emails || []).slice(0, 500).forEach(function (x) { const e = clean_(x).toLowerCase(); if (isEmail_(e) && !seen[e]) { seen[e] = 1; em.push(e); } });
      if (!em.length) return { ok: false, error: 'Choose at least one recipient.' };
      dest = em.join(','); count = em.length;
    }
    addRow_(pubs_(), [Utilities.getUuid().replace(/-/g, '').slice(0, 16), Date.now(), dest, tool, cutText_(d.title, 100), code]);
    return { ok: true, count: count };
  }
  return { ok: false, error: 'unknown action' };
}
