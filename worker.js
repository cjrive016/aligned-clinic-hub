/**
 * ALIGNED CLINIC HUB — Cloudflare Worker (single file)
 * ----------------------------------------------------
 * Needs:  a D1 database binding named  DB
 *         a Cron Trigger that runs every 30 minutes
 * Tables are created automatically on first visit.
 * Email (Resend API key) is set from inside the app: Admin > Emails.
 */

// ===================================================================
// Cloudflare Worker runtime shims — give the clinic logic the same
// small set of services it used on Google Apps Script, backed by D1.
// ===================================================================

/* ---------- SHA-256 (sync, pure JS) ---------- */
function sha256Bytes_(str) {
  const msg = new TextEncoder().encode(str);
  const K = [0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2];
  const H = [0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19];
  const l = msg.length, nBlocks = ((l + 9 + 63) >> 6);
  const buf = new Uint8Array(nBlocks * 64); buf.set(msg); buf[l] = 0x80;
  const bits = l * 8, dv = new DataView(buf.buffer);
  dv.setUint32(buf.length - 4, bits >>> 0); dv.setUint32(buf.length - 8, Math.floor(bits / 0x100000000));
  const W = new Uint32Array(64);
  for (let b = 0; b < nBlocks; b++) {
    for (let t = 0; t < 16; t++) W[t] = dv.getUint32(b * 64 + t * 4);
    for (let t = 16; t < 64; t++) {
      const s0 = ((W[t-15]>>>7)|(W[t-15]<<25)) ^ ((W[t-15]>>>18)|(W[t-15]<<14)) ^ (W[t-15]>>>3);
      const s1 = ((W[t-2]>>>17)|(W[t-2]<<15)) ^ ((W[t-2]>>>19)|(W[t-2]<<13)) ^ (W[t-2]>>>10);
      W[t] = (W[t-16] + s0 + W[t-7] + s1) >>> 0;
    }
    let [a,b2,c,d,e,f,g,h] = H;
    for (let t = 0; t < 64; t++) {
      const S1 = ((e>>>6)|(e<<26)) ^ ((e>>>11)|(e<<21)) ^ ((e>>>25)|(e<<7));
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[t] + W[t]) >>> 0;
      const S0 = ((a>>>2)|(a<<30)) ^ ((a>>>13)|(a<<19)) ^ ((a>>>22)|(a<<10));
      const mj = (a & b2) ^ (a & c) ^ (b2 & c);
      const t2 = (S0 + mj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b2; b2 = a; a = (t1 + t2) >>> 0;
    }
    H[0]=(H[0]+a)>>>0; H[1]=(H[1]+b2)>>>0; H[2]=(H[2]+c)>>>0; H[3]=(H[3]+d)>>>0;
    H[4]=(H[4]+e)>>>0; H[5]=(H[5]+f)>>>0; H[6]=(H[6]+g)>>>0; H[7]=(H[7]+h)>>>0;
  }
  const out = [];
  H.forEach(x => out.push((x>>>24)&255, (x>>>16)&255, (x>>>8)&255, x&255));
  return out;
}

/* ---------- per-request state ---------- */
const REQ = { kv: {}, kvDirty: {}, tables: {}, ops: [], outbox: [], origin: '' };

const Utilities = {
  DigestAlgorithm: { SHA_256: 'sha256' },
  Charset: { UTF_8: 'utf8' },
  computeDigest: (alg, s) => sha256Bytes_(String(s)),
  base64Encode: bytes => { let s = ''; bytes.forEach(b => { s += String.fromCharCode(b & 255); }); return btoa(s); },
  getUuid: () => crypto.randomUUID(),
  formatDate(d, tz, f) {
    const p = {};
    new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false, weekday: 'short' })
      .formatToParts(d).forEach(x => { p[x.type] = x.value; });
    const hr = Number(p.hour) % 24;
    const wd = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 }[p.weekday];
    if (f === 'yyyy-MM-dd') return p.year + '-' + p.month + '-' + p.day;
    if (f === 'u') return String(wd);
    if (f === 'H') return String(hr);
    if (f === 'm') return String(Number(p.minute));
    if (f === 'EEE MMM d, yyyy h:mm a') {
      const mon = new Intl.DateTimeFormat('en-US', { timeZone: tz, month: 'short' }).format(d);
      return p.weekday + ' ' + mon + ' ' + Number(p.day) + ', ' + p.year + ' ' + (hr % 12 || 12) + ':' + p.minute + ' ' + (hr < 12 ? 'AM' : 'PM');
    }
    throw new Error('Unsupported date format ' + f);
  }
};

const Session = { getScriptTimeZone: () => 'America/Chicago' };

const PropertiesService = {
  getScriptProperties: () => ({
    getProperty: k => (Object.prototype.hasOwnProperty.call(REQ.kv, k) ? REQ.kv[k] : null),
    setProperty: (k, v) => { REQ.kv[k] = String(v); REQ.kvDirty[k] = true; },
    deleteProperty: k => { delete REQ.kv[k]; REQ.kvDirty[k] = true; },
    getProperties: () => Object.assign({}, REQ.kv)
  })
};

const CacheService = {
  getScriptCache: () => ({
    get: k => {
      const raw = REQ.kv['cache_' + k];
      if (!raw) return null;
      try { const o = JSON.parse(raw); if (o.exp < Date.now()) return null; return o.v; } catch (e) { return null; }
    },
    put: (k, v, secs) => { REQ.kv['cache_' + k] = JSON.stringify({ v: String(v), exp: Date.now() + (secs || 600) * 1000 }); REQ.kvDirty['cache_' + k] = true; },
    remove: k => { delete REQ.kv['cache_' + k]; REQ.kvDirty['cache_' + k] = true; }
  })
};

const LockService = { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) };

const MailApp = {
  sendEmail: m => { REQ.outbox.push(m); },
  getRemainingDailyQuota: () => 100
};

const ScriptApp = { getService: () => ({ getUrl: () => REQ.origin }) };

var CONFIG = {
  APP_NAME: 'Aligned Clinic Hub',
  /** >>> EDIT ME: default address for alerts (can also be changed in Admin) */
  NOTIFY_EMAIL: 'jacob@alignedhealthmurray.com',
  /** >>> EDIT ME: code needed once to create the first admin account */
  SETUP_CODE: 'aligned-setup-2026',
  /** token of the old Aligned Inventory app (used only for the one-time import) */
  OLD_INVENTORY_TOKEN: 'aligned-health-clinic-2026',
  /** >>> EDIT ME: who supplies can be assigned to. "Clinic" is the house account. */
  PEOPLE: ['Clinic', 'Sarah', 'Erica'],
  HOUSE: 'Clinic',
  SESSION_DAYS: 14,
  QC_RETENTION_DAYS: 730 // 2 years
};

var DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
var DAY_NAMES = { Mon: 'Monday', Tue: 'Tuesday', Wed: 'Wednesday', Thu: 'Thursday', Fri: 'Friday' };

/** >>> EDIT ME: starting cleaning schedule — [person, task] pairs for each day.
 *  The person is matched to an account by username or first name. */
var SCHEDULE_VERSION = 4;
/** >>> EDIT ME: first day cleaning sign-offs and emails count. Change it in Admin. */
var CLEANING_START = '2026-10-20';
var SETTINGS_VERSION = 3;
var DEFAULT_SCHEDULE = {
  Mon: [['Dianne', 'Sweep'], ['Jerry', 'Restrooms'], ['Team', 'Trash']],
  Tue: [['Megan', 'Sweep'], ['Shayla', 'Restrooms'], ['Team', 'Trash']],
  Wed: [['Dianne', 'Sweep & Mop'], ['Megan', 'Restrooms'], ['Team', 'Trash']],
  Thu: [['Jerry', 'Sweep & Mop'], ['Shayla', 'Restrooms'], ['Team', 'Trash']],
  Fri: [['Megan', 'Sweep'], ['Jerry', 'Restrooms'], ['Team', 'Trash']]
};
var CLEANING_RULE = 'Sweeping: if you see a spot, mop it up. Don\'t leave it for mop days (Wed & Thu). ' +
  'Trash is a team job: both people on that day are responsible. Jobs swap every other week so everyone gets a turn. ' +
  'If you leave early, you still must do your task. Tasks can be done with or without patients here. ' +
  'Do NOT push it off until the next day: new day = new task. ' +
  'Press "I did this" when you finish your task. ' +
  'If a task is missed it carries over to your next work day until it is done. If someone covers your task, you take their next turn at that task.';

var DEFAULT_QC_TESTS = [
  'Strep A', 'Influenza A/B', 'COVID-19', 'Flu/COVID combo', 'RSV',
  'Urine pregnancy (hCG)', 'Urinalysis dipstick', 'Glucose meter', 'Hemoglobin A1c', 'Mono'
];

/* ---------- tables (one sheet tab each) ---------- */
var TABLES = {
  Users:    ['username', 'name', 'email', 'role', 'salt', 'hash', 'active', 'createdAt'],
  Items:    ['id', 'name', 'category', 'owner', 'qty', 'price', 'reorderAt', 'notes', 'paid', 'paidDate', 'createdAt'],
  Orders:   ['id', 'itemId', 'name', 'qty', 'price', 'assignTo', 'by', 'note', 'status', 'requestedAt', 'orderedAt', 'receivedAt', 'supplier', 'askedQty'],
  Quotes:   ['id', 'item', 'supplier', 'price', 'packQty', 'notes', 'updatedBy', 'updatedAt', 'byUser'],
  Cleaning: ['id', 'date', 'day', 'task', 'assigned', 'assignedName', 'doneBy', 'doneByName', 'doneAt', 'offAssignment', 'late', 'comment', 'kind'],
  Pricing:  ['id', 'grp', 'sort', 'code', 'dose', 'doseMg', 'volMl', 'units', 'price', 'vial', 'updatedBy', 'updatedAt'],
  Meds:     ['id', 'name', 'ndc', 'ndc11', 'lot', 'expiration', 'qty', 'location', 'notes', 'addedBy', 'addedAt', 'updatedBy', 'updatedAt'],
  Swaps:    ['id', 'date', 'task', 'fromName', 'toName', 'coverId', 'origDate', 'createdAt'],
  Notes:    ['id', 'wall', 'text', 'color', 'fromUser', 'fromName', 'createdAt', 'seenAt', 'done', 'doneAt', 'doneBy', 'groupId', 'walls', 'deleted', 'deletedAt', 'deletedBy', 'editedAt', 'authorFlag', 'urgent', 'ackAt', 'remindedAt', 'firstSeenAt', 'hiddenFor'],
  NoteComments: ['id', 'noteKey', 'text', 'byUser', 'byName', 'at', 'kind', 'img'],
  Events:   ['id', 'date', 'endDate', 'kind', 'title', 'time', 'notes', 'byUser', 'byName', 'createdAt', 'updatedAt'],
  LabLinks: ['id', 'title', 'url', 'description', 'addedBy', 'addedAt', 'updatedBy', 'updatedAt'],
  Contacts: ['id', 'name', 'category', 'contact', 'phone', 'fax', 'email', 'address', 'website', 'notes', 'addedBy', 'addedAt', 'updatedBy', 'updatedAt'],
  QC:       ['id', 'loggedAt', 'test', 'lot', 'expiration', 'reason', 'posControl', 'negControl', 'result', 'byName', 'by', 'notes', 'voided', 'voidReason', 'voidedBy']
};
var KEYS = { Users: 'username' };
var NUM_FIELDS = { qty: 1, price: 1, reorderAt: 1, askedQty: 1 };
var BOOL_FIELDS = { paid: 1, active: 1, offAssignment: 1, late: 1, voided: 1, done: 1, deleted: 1, authorFlag: 1, urgent: 1 };
var DATE_ONLY = { date: 1, expiration: 1 };

/* =====================================================================
   PUBLIC ENTRY POINTS (callable from the page)
   Every other function ends with "_" so the page cannot call it.
   ===================================================================== */

function appStatus() {
  return guard_(function () {
    return { needsSetup: rows_('Users').length === 0, appName: CONFIG.APP_NAME };
  });
}

function setupAdmin(code, form) {
  return guard_(function () {
    return withLock_(function () {
      if (rows_('Users').length) throw userErr_('Setup is already done. Please sign in.');
      if (String(code || '').trim() !== CONFIG.SETUP_CODE) throw userErr_('That setup code is not correct.');
      var u = createUser_(form || {}, 'admin');
      return { token: newSession_(u.username) };
    });
  });
}

function login(username, password) {
  return guard_(function () {
    var un = String(username || '').trim().toLowerCase();
    var cache = CacheService.getScriptCache();
    var ck = 'fail_' + un;
    var fails = Number(cache.get(ck) || 0);
    if (fails >= 5) throw userErr_('Too many tries. Wait 10 minutes and try again.');
    var u = findUser_(un);
    if (!u || !u.active || hash_(u.salt, String(password || '')) !== u.hash) {
      cache.put(ck, String(fails + 1), 600);
      throw userErr_('Username or password is not correct.');
    }
    cache.remove(ck);
    pruneSessions_();
    return { token: newSession_(u.username) };
  });
}

function logout(token) {
  return guard_(function () {
    if (token) PropertiesService.getScriptProperties().deleteProperty('sess_' + token);
    return true;
  });
}

function api(token, action, payload) {
  return guard_(function () {
    var me = sessionUser_(token);
    var h = ACTIONS[action];
    if (!h) throw userErr_('Unknown action.');
    if (h.admin && me.role !== 'admin') throw userErr_('Only an admin can do that.');
    var run = function () { return h.fn(me, payload || {}); };
    return h.write ? withLock_(run) : run();
  });
}

/** Runs every 30 minutes once "automatic emails" is turned on in Admin. */
function hourlyTick() {
  var s = settings_();
  try { urgentReminders_(); } catch (e) { console.warn('Urgent reminder failed: ' + e); }   // every day, any time
  var now = new Date();
  var tz = tz_();
  var dow = Number(Utilities.formatDate(now, tz, 'u')); // 1 = Monday … 7 = Sunday
  if (dow > 5) return;
  var hour = Number(Utilities.formatDate(now, tz, 'H')) + Number(Utilities.formatDate(now, tz, 'm')) / 60;
  var today = ymd_(now);
  var dayKey = DAYS[dow - 1];
  if (s.closedDates.indexOf(today) >= 0) return;
  if (s.startDate && today < s.startDate) return;
  var props = PropertiesService.getScriptProperties();
  if (hour >= s.morningHour && hour < s.checkHour && props.getProperty('sent_morning') !== today) {
    props.setProperty('sent_morning', today);
    try { sendMorning_(s, dayKey, today); } catch (e) { console.warn('Morning email failed: ' + e); }
  }
  if (hour >= s.checkHour && props.getProperty('sent_check') !== today) {
    props.setProperty('sent_check', today);
    try { sendMissed_(s, dayKey, today); } catch (e) { console.warn('Missed email failed: ' + e); }
  }
}

/* =====================================================================
   ACTIONS
   ===================================================================== */

var ACTIONS = {
  bootstrap:        { fn: a_bootstrap_ },
  changePassword:   { fn: a_changePassword_, write: true },

  cleanDone:        { fn: a_cleanDone_, write: true },
  cleanUndo:        { fn: a_cleanUndo_, write: true },
  cleanSwap:        { fn: a_cleanSwap_, write: true, admin: true },
  cleanMonth:       { fn: a_cleanMonth_ },

  itemSave:         { fn: a_itemSave_, write: true },
  itemQty:          { fn: a_itemQty_, write: true },
  itemDelete:       { fn: a_itemDelete_, write: true, admin: true },
  itemPaid:         { fn: a_itemPaid_, write: true, admin: true },
  orderFlagItem:    { fn: a_orderFlagItem_, write: true },
  orderRequest:     { fn: a_orderRequest_, write: true },
  orderCost:        { fn: a_orderCost_, write: true, admin: true },
  orderOrdered:     { fn: a_orderOrdered_, write: true, admin: true },
  quoteSave:        { fn: a_quoteSave_, write: true },
  quoteDelete:      { fn: a_quoteDelete_, write: true },
  orderReceived:    { fn: a_orderReceived_, write: true },
  orderRemove:      { fn: a_orderRemove_, write: true, admin: true },

  qcAdd:            { fn: a_qcAdd_, write: true },
  qcVoid:           { fn: a_qcVoid_, write: true, admin: true },
  qcDelete:         { fn: a_qcDelete_, write: true, admin: true },

  medSave:          { fn: a_medSave_, write: true },
  contactSave:      { fn: a_contactSave_, write: true },
  labLinkSave:      { fn: a_labLinkSave_, write: true },
  labLinkDelete:    { fn: a_labLinkDelete_, write: true },
  contactDelete:    { fn: a_contactDelete_, write: true },
  noteAdd:          { fn: a_noteAdd_, write: true },
  noteDone:         { fn: a_noteDone_, write: true },
  noteDelete:       { fn: a_noteDelete_, write: true },
  noteSeen:         { fn: a_noteSeen_, write: true },
  noteRead:         { fn: a_noteRead_, write: true },
  noteAck:          { fn: a_noteAck_, write: true },
  noteEdit:         { fn: a_noteEdit_, write: true },
  noteAddPeople:    { fn: a_noteAddPeople_, write: true },
  noteComment:      { fn: a_noteComment_, write: true },
  eventSave:        { fn: a_eventSave_, write: true },
  calColor:         { fn: a_calColor_, write: true, admin: true },
  eventDelete:      { fn: a_eventDelete_, write: true },
  notePurge:        { fn: a_notePurge_, write: true, admin: true },
  medDelete:        { fn: a_medDelete_, write: true, admin: true },
  priceSave:        { fn: a_priceSave_, write: true, admin: true },
  priceDelete:      { fn: a_priceDelete_, write: true, admin: true },
  priceNoteSave:    { fn: a_priceNoteSave_, write: true, admin: true },

  userAdd:          { fn: a_userAdd_, write: true, admin: true },
  userUpdate:       { fn: a_userUpdate_, write: true, admin: true },
  userResetPw:      { fn: a_userResetPw_, write: true, admin: true },
  userDelete:       { fn: a_userDelete_, write: true, admin: true },
  settingsSave:     { fn: a_settingsSave_, write: true, admin: true },
  dayClosed:        { fn: a_dayClosed_, write: true, admin: true },
  triggersInstall:  { fn: a_triggersInstall_, write: true, admin: true },
  testEmail:        { fn: a_testEmail_, admin: true },
  importOld:        { fn: a_importOld_, write: true, admin: true }
};

/* ---------- bootstrap ---------- */
function a_bootstrap_(me) {
  var s = settings_();
  var isAdmin = me.role === 'admin';
  var week = weekInfo_();
  var out = {
    me: pubUser_(me, true),
    today: week.today,
    todayKey: week.todayKey,
    weekDates: week.dates,
    schedule: s.schedule,
    weekSchedule: weekSchedule_(s, week),
    rotateWeekly: s.rotateWeekly !== false,
    closedDates: s.closedDates,
    qcTests: s.qcTests,
    people: CONFIG.PEOPLE,
    house: CONFIG.HOUSE,
    users: rows_('Users').filter(function (u) { return u.active; }).map(function (u) { return pubUser_(u, isAdmin); }),
    cleaning: cleaningBetween_(week.dates.Mon, week.dates.Fri),
    carryOver: carryOver_(s, week.today),
    items: clean_(rows_('Items')),
    orders: clean_(rows_('Orders')),
    quotes: clean_(rows_('Quotes')),
    qc: clean_(rows_('QC')),
    meds: clean_(rows_('Meds')),
    contacts: (contactsSeed_(), clean_(rows_('Contacts'))),
    labLinks: (labLinksSeed_(), clean_(rows_('LabLinks'))),
    events: clean_(rows_('Events')),
    calLog: calLog_().items,
    calColors: calColors_(),
    pricing: pricing_(),
    notes: notesList_(me).notes,
    noteComments: notesList_(me).noteComments,
    noteReads: noteReads_(me),
    qcRetentionDays: CONFIG.QC_RETENTION_DAYS,
    cleaningRule: CLEANING_RULE,
    startDate: s.startDate || '',
    settings: null,
    admin: null
  };
  if (isAdmin) {
    out.settings = { notifyEmail: s.notifyEmail, morningHour: s.morningHour, checkHour: s.checkHour, startDate: s.startDate };
    out.admin = adminInfo_();
  }
  return out;
}

function a_changePassword_(me, p) {
  if (hash_(me.salt, String(p.current || '')) !== me.hash) throw userErr_('Your current password is not correct.');
  var next = String(p.next || '');
  if (next.length < 6) throw userErr_('New password must be at least 6 characters.');
  var salt = uid_() + uid_();
  update_('Users', me.username, { salt: salt, hash: hash_(salt, next) });
  return true;
}

/* =====================================================================
   CLEANING
   ===================================================================== */

function cleaningBetween_(from, to) {
  return clean_(rows_('Cleaning').filter(function (r) { return r.date >= from && r.date <= to; }));
}

function a_cleanDone_(me, p) {
  var s = settings_();
  var week = weekInfo_();
  var day, date;
  if (p.date) {
    date = String(p.date);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw userErr_('Bad date.');
    day = dayKeyOf_(date);
    if (!day) throw userErr_('Pick a weekday.');
    if (date < addDaysYmd_(week.today, -CARRY_LOOKBACK_DAYS)) throw userErr_('That day is too far back to sign off.');
  } else {
    day = String(p.day || '');
    date = week.dates[day];
  }
  if (!date) throw userErr_('Pick a weekday.');
  if (date > week.today) throw userErr_("You can't sign off a day that hasn't happened yet.");
  if (s.startDate && date < s.startDate) throw userErr_('Cleaning sign-offs start ' + prettyDate_(s.startDate) + '.');
  var task = String(p.task || '');
  var dd = dayFor_(s, day, date);
  if (dd.tasks.indexOf(task) < 0) throw userErr_('That task is no longer on the schedule. Refresh the page.');
  var existing = signoffs_(date, task);
  if (existing.length >= SIGNOFFS_NEEDED) throw userErr_('Already signed off by ' + existing.map(function (r) { return r.doneByName; }).join(' and ') + '.');
  if (existing.some(function (r) { return r.doneBy === me.username; })) throw userErr_('You already signed off this task.');
  var second = existing.length > 0;

  var labels = assigneesOf_(dd, task);
  var mine = labels.some(function (l) { var u = personUser_(l); return u && u.username === me.username; });
  var off = !second && labels.length > 0 && !mine;
  var comment = String(p.comment || '').trim();
  if (off && comment.length < 3) throw userErr_('Please add a comment telling Jacob why you are doing this task.');
  var assigned = labels.map(function (l) { var u = personUser_(l); return u ? u.username : l; }).join(',');
  var assignedName = labels.length ? labels.map(displayName_).join(' + ') : 'No one';
  var late = date < week.today;
  var recId = uid_();

  insert_('Cleaning', {
    id: recId, date: date, day: day, task: task,
    assigned: assigned, assignedName: assignedName,
    doneBy: me.username, doneByName: me.name, doneAt: nowIso_(),
    offAssignment: off, late: late, comment: comment, kind: second ? 'check' : 'done'
  });

  var payback = null;
  if (off && labels.length === 1 && !isTeamLabel_(dd.who[task])) {
    payback = makePayback_(s, me, task, labels[0], date, recId, week.today);
  }
  var payLine = payback
    ? '\n\nPay-back: ' + payback.toName + ' will do ' + me.name + "'s " + task + ' on ' + DAY_NAMES[dayKeyOf_(payback.date)] + ' ' + prettyDate_(payback.date) + '.'
    : '';
  if (payback) {
    var owedU = personUser_(labels[0]);
    if (owedU && owedU.email) {
      try {
        sendMail_(owedU.email, 'Cleaning: you owe ' + me.name + ' a ' + task + ' turn',
          'Hi ' + owedU.name + ',\n\n' + me.name + ' did your ' + task + ' task from ' + DAY_NAMES[day] + ' ' + prettyDate_(date) + '.\n\n' +
          'To make it even, you are now on ' + task + ' on ' + DAY_NAMES[dayKeyOf_(payback.date)] + ' ' + prettyDate_(payback.date) + ' (' + me.name + "'s turn).\n\nThank you!");
      } catch (e) { console.warn('Pay-back email failed: ' + e); }
    }
  }
  if (off) {
    try {
      sendMail_(s.notifyEmail,
        'Cleaning: ' + me.name + ' did ' + assignedName + "'s task (" + DAY_NAMES[day] + ')',
        me.name + ' signed off a cleaning task that is assigned to ' + assignedName + '.\n\n' +
        'Task: ' + task + '\n' +
        'Scheduled day: ' + DAY_NAMES[day] + ' ' + prettyDate_(date) + (late ? '  (done late)' : '') + '\n' +
        'Assigned to: ' + assignedName + '\n' +
        'Done by: ' + me.name + '\n' +
        'Signed off: ' + prettyNow_() + '\n\n' +
        'Their reason:\n"' + comment + '"' + payLine);
    } catch (e) { console.warn('Off-day email failed: ' + e); }
  }
  return cleanState_(s, week, payback ? { payback: payback } : null);
}

function cleanState_(s, week, extra) {
  var o = { cleaning: cleaningBetween_(week.dates.Mon, week.dates.Fri), weekSchedule: weekSchedule_(s, week), carryOver: carryOver_(s, week.today) };
  if (extra) Object.keys(extra).forEach(function (k) { o[k] = extra[k]; });
  return o;
}

/** How many different people must sign off each cleaning task. */
var SIGNOFFS_NEEDED = 1;
function signoffs_(date, task) {
  return rows_('Cleaning').filter(function (r) { return r.date === date && r.task === task; })
    .sort(function (a, b) { return a.doneAt < b.doneAt ? -1 : 1; });
}

function a_cleanUndo_(me, p) {
  var week = weekInfo_();
  var rec = find_('Cleaning', p.id);
  if (!rec) throw userErr_('That sign-off was already removed.');
  var allowed = me.role === 'admin' || (rec.doneBy === me.username && ymd_(new Date(rec.doneAt)) === week.today);
  if (!allowed) throw userErr_('Only an admin can undo this sign-off.');
  remove_('Cleaning', rec.id);
  rows_('Swaps').filter(function (w) { return w.coverId === rec.id; }).forEach(function (w) { remove_('Swaps', w.id); });
  return cleanState_(settings_(), week);
}

function a_cleanMonth_(me, p) {
  var m = String(p.month || '');
  if (!/^\d{4}-\d{2}$/.test(m)) throw userErr_('Pick a month.');
  var list = rows_('Cleaning').filter(function (r) { return String(r.date).slice(0, 7) === m; });
  list.sort(function (a, b) { return a.date < b.date ? 1 : a.date > b.date ? -1 : (a.doneAt < b.doneAt ? 1 : -1); });
  return { month: m, rows: clean_(list) };
}

function sendMorning_(s, dayKey, date) {
  var d = dayFor_(s, dayKey, date);
  var carry = carryOver_(s, date);
  if (!d.tasks.length && !carry.length) return;
  var byUser = {};
  var add = function (l, text) {
    var u = personUser_(l);
    if (!u || !u.email) return;
    if (!byUser[u.username]) byUser[u.username] = { u: u, tasks: [] };
    byUser[u.username].tasks.push(text);
  };
  d.tasks.forEach(function (t) {
    var team = isTeamLabel_((d.who || {})[t]);
    var sw = d.swaps[t];
    assigneesOf_(d, t).forEach(function (l) {
      add(l, t + (team ? ' (team job, shared with your partner)' : '') + (sw ? ' (' + sw.fromName + "'s turn: they covered your " + t + ' on ' + prettyDate_(sw.origDate) + ')' : ''));
    });
  });
  carry.forEach(function (c) {
    var dd = dayFor_(s, c.day, c.date);
    assigneesOf_(dd, c.task).forEach(function (l) {
      add(l, c.task + ': MISSED on ' + DAY_NAMES[c.day] + ' ' + prettyDate_(c.date) + ', carried over to today' + (c.recs.length ? ' (needs a 2nd sign-off)' : ''));
    });
  });
  var team = teamNames_(d);
  Object.keys(byUser).forEach(function (k) {
    var e = byUser[k];
    var partners = team.filter(function (n) { var pu = personUser_(n); return !(pu && pu.username === e.u.username); });
    try {
      sendMail_(e.u.email,
        'Your cleaning task for ' + DAY_NAMES[dayKey] + ' (' + prettyDate_(date) + ')',
        'Good morning ' + e.u.name + ',\n\nYou are on cleaning today' + (partners.length ? ' with ' + partners.join(' and ') : '') + '. ' +
        'Please press "I did this" in the Clinic Hub when you finish:\n\n' +
        e.tasks.map(function (t) { return '  • ' + t; }).join('\n') +
        '\n\nReminder: ' + CLEANING_RULE + '\n\nThank you!');
    } catch (err) { console.warn('Morning email to ' + e.u.username + ' failed: ' + err); }
  });
}

/** Distinct people on a day, in task order ("Dianne", "Jerry"). */
function teamNames_(d) {
  var seen = {}, out = [];
  dayPeople_(d).forEach(function (n) {
    var u = personUser_(n);
    var disp = u ? u.name : n;
    if (seen[disp.toLowerCase()]) return;
    seen[disp.toLowerCase()] = true; out.push(disp);
  });
  return out;
}
/** Everyone on cleaning that day: the people on the schedule, plus anyone swapped in to cover a task.
 *  Someone whose task was given to another person still shares the Team jobs (like Trash). */
function dayPeople_(d) {
  var out = [], seen = {};
  var add = function (x) { x = str_(x); if (!x || isTeamLabel_(x)) return; var u = personUser_(x); var k = (u ? u.username : x).toLowerCase(); if (seen[k]) return; seen[k] = 1; out.push(x); };
  (d.tasks || []).forEach(function (t) { add((d.rawWho || {})[t]); });
  (d.tasks || []).forEach(function (t) { add((d.who || {})[t]); });
  return out;
}

/** Admin: put someone else on a task for one day (or put it back to the schedule). */
function a_cleanSwap_(me, p) {
  var s = settings_(), week = weekInfo_();
  var date = String(p.date || ''), task = String(p.task || '');
  var key = dayKeyOf_(date);
  if (!key) throw userErr_('Pick a weekday.');
  var dd = dayFor_(s, key, date, true);
  if (dd.tasks.indexOf(task) < 0) throw userErr_('That task is not on the schedule that day.');
  if (isTeamLabel_(dd.who[task])) throw userErr_('Team jobs are shared by everyone that day, so they cannot be swapped.');
  rows_('Swaps').filter(function (w) { return w.date === date && w.task === task; }).forEach(function (w) { remove_('Swaps', w.id); });
  var to = str_(p.toName);
  if (to) {
    var u = personUser_(to);
    var toName = u ? u.name : to;
    var orig = dd.who[task] || '';
    if (orig && personUser_(orig) && u && personUser_(orig).username === u.username) return cleanState_(s, week);   // same person = back to schedule
    insert_('Swaps', { id: uid_(), date: date, task: task, fromName: orig ? displayName_(orig) : '', toName: toName, coverId: 'manual', origDate: '', createdAt: nowIso_() });
  }
  return cleanState_(s, week);
}

function sendMissed_(s, dayKey, date) {
  var d = dayFor_(s, dayKey, date);
  var older = carryOver_(s, date);
  if (!d.tasks.length && !older.length) return;
  var signed = {};
  rows_('Cleaning').forEach(function (r) { if (r.date === date) (signed[r.task] = signed[r.task] || []).push(r.doneByName); });
  var missing = d.tasks.filter(function (t) { return (signed[t] || []).length < SIGNOFFS_NEEDED; });
  if (!missing.length && !older.length) return;
  var whoOf = function (t) {
    var l = assigneesOf_(d, t);
    return l.length ? l.map(displayName_).join(' + ') : 'No one assigned';
  };
  sendMail_(s.notifyEmail,
    'Cleaning NOT done: ' + missing.length + ' task' + (missing.length === 1 ? '' : 's') + ' (' + DAY_NAMES[dayKey] + ')' + (older.length ? ' + ' + older.length + ' carried over' : ''),
    'These cleaning tasks were not signed off today (' + DAY_NAMES[dayKey] + ' ' + prettyDate_(date) + ').\n\n' +
    missing.map(function (t) {
      var by = signed[t] || [];
      return '  • ' + t + ' — ' + whoOf(t) + (by.length ? '  (only signed off by ' + by.join(', ') + ' — needs a second sign-off)' : '  (not signed off)');
    }).join('\n') +
    '\n\n' + (d.tasks.length - missing.length) + ' of ' + d.tasks.length + ' tasks were completed.' +
    '\n\nMissed tasks carry over to the next work day for the same person until they are signed off.' +
    (older.length ? '\n\nStill not done from earlier days:\n' + older.map(function (c) {
      return '  • ' + c.task + ' (' + DAY_NAMES[c.day] + ' ' + prettyDate_(c.date) + ') — ' + (c.people.join(' + ') || 'No one assigned') +
        (c.recs.length ? '  (only signed off by ' + c.recs.map(function (r) { return r.doneByName; }).join(', ') + ')' : '');
    }).join('\n') : ''));
}

/* =====================================================================
   SUPPLIES (same rules as the original Aligned Inventory app)
   ===================================================================== */

function supplies_() {
  return { items: clean_(rows_('Items')), orders: clean_(rows_('Orders')), quotes: clean_(rows_('Quotes')) };
}

/* ---------- price comparison: what each supplier charges for an item ---------- */
function a_quoteSave_(me, p) {
  var item = str_(p.item).slice(0, 120), supplier = str_(p.supplier).slice(0, 80);
  if (!item) throw userErr_('Which item is this price for?');
  if (!supplier) throw userErr_('Where is this price from? (e.g. Amazon, McKesson, Henry Schein)');
  var price = parseFloat(String(p.price == null ? '' : p.price).replace(/[$,\s]/g, ''));
  if (!isFinite(price) || price < 0) throw userErr_('Enter the price, like 24.99.');
  var pack = parseInt(p.packQty, 10); if (!isFinite(pack) || pack < 1) pack = 1;
  var data = { item: item, supplier: supplier, price: String(round2_(price)), packQty: String(pack), notes: str_(p.notes).slice(0, 300),
               updatedBy: me.name, updatedAt: nowIso_() };
  var rec = p.id ? find_('Quotes', p.id) : null;
  if (!rec) {   // same item + supplier → update that price instead of adding a duplicate
    rec = rows_('Quotes').filter(function (q) { return q.item.toLowerCase() === item.toLowerCase() && q.supplier.toLowerCase() === supplier.toLowerCase(); })[0] || null;
  }
  if (rec) {
    if (!quoteCanEdit_(me, rec)) throw userErr_((rec.updatedBy || 'Someone') + ' already saved a price from ' + rec.supplier + ' for this item. Only they or an admin can change it.');
    update_('Quotes', rec.id, data);
  } else { data.id = uid_(); data.byUser = me.username; insert_('Quotes', data); }
  return supplies_();
}
/** Admins can change any price; staff can change prices they added. */
function quoteCanEdit_(me, q) { return me.role === 'admin' || (!!q.byUser && q.byUser === me.username); }
function a_quoteDelete_(me, p) {
  var q = find_('Quotes', p.id);
  if (q) {
    if (!quoteCanEdit_(me, q)) throw userErr_('Only the person who added this price (or an admin) can delete it.');
    remove_('Quotes', q.id);
  }
  return supplies_();
}

function owner_(v) { return CONFIG.PEOPLE.indexOf(v) >= 0 ? v : CONFIG.HOUSE; }

function a_itemSave_(me, p) {
  var name = str_(p.name);
  if (!name) throw userErr_('Please enter an item name.');
  var rec = {
    name: name,
    category: str_(p.category) || 'General',
    owner: owner_(p.owner),
    qty: Math.max(0, parseInt(p.qty, 10) || 0),
    price: Math.max(0, round2_(parseFloat(p.price) || 0)),
    reorderAt: (p.reorderAt === '' || p.reorderAt === null || p.reorderAt === undefined) ? null : Math.max(0, parseInt(p.reorderAt, 10) || 0),
    notes: str_(p.notes)
  };
  if (p.id) {
    if (!find_('Items', p.id)) throw userErr_('That item was deleted. Refresh the page.');
    update_('Items', p.id, rec);
  } else {
    rec.id = uid_(); rec.paid = false; rec.paidDate = ''; rec.createdAt = nowIso_();
    insert_('Items', rec);
  }
  autoFlag_();
  return supplies_();
}

function a_itemQty_(me, p) {
  var it = find_('Items', p.id);
  if (!it) throw userErr_('That item was deleted. Refresh the page.');
  update_('Items', it.id, { qty: Math.max(0, (it.qty || 0) + (parseInt(p.delta, 10) || 0)) });
  autoFlag_();
  return supplies_();
}

function a_itemDelete_(me, p) {
  var it = find_('Items', p.id);
  if (it) {
    remove_('Items', it.id);
    rows_('Orders').filter(function (o) { return o.itemId === it.id && o.status !== 'received'; })
      .forEach(function (o) { remove_('Orders', o.id); });
  }
  return supplies_();
}

function a_itemPaid_(me, p) {
  var it = find_('Items', p.id);
  if (!it) throw userErr_('That item was deleted. Refresh the page.');
  var paid = !!p.paid;
  update_('Items', it.id, { paid: paid, paidDate: paid ? nowIso_() : '' });
  return supplies_();
}

function openOrderFor_(itemId, name, assignTo) {
  var lname = String(name || '').toLowerCase();
  return rows_('Orders').filter(function (o) {
    if (o.status === 'received') return false;
    // the same item can be on order for different people (e.g. one for Sarah, one for Erica)
    if (assignTo !== undefined && String(o.assignTo || '') !== String(assignTo || '')) return false;
    if (itemId) return o.itemId === itemId;
    return String(o.name).toLowerCase() === lname;
  })[0] || null;
}

function newOrder_(o) {
  var rec = {
    id: uid_(), itemId: o.itemId || '', name: o.name, qty: Math.max(1, parseInt(o.qty, 10) || 1),
    price: null, assignTo: o.assignTo || CONFIG.HOUSE, by: o.by || '', note: o.note || '',
    status: 'needs', requestedAt: nowIso_(), orderedAt: '', receivedAt: ''
  };
  insert_('Orders', rec);
  return rec;
}

function a_orderFlagItem_(me, p) {
  var it = find_('Items', p.id);
  if (!it) throw userErr_('That item was deleted. Refresh the page.');
  if (openOrderFor_(it.id, '', it.owner)) throw userErr_('"' + it.name + '" is already in the order queue for ' + (it.owner || CONFIG.HOUSE) + '.');
  var o = newOrder_({ itemId: it.id, name: it.name, qty: p.qty, by: me.name, note: str_(p.note), assignTo: it.owner });
  notifyOrders_([o]);
  return supplies_();
}

function a_orderRequest_(me, p) {
  var raw = str_(p.name);
  if (!raw) throw userErr_('Please enter an item name.');
  var assignTo = String(p.assignTo || '');
  if (CONFIG.PEOPLE.indexOf(assignTo) < 0 && assignTo !== 'Split') throw userErr_('Please pick who this is for (Clinic, Sarah, Erica, or Split).');
  var match = rows_('Items').filter(function (i) { return i.name.toLowerCase() === raw.toLowerCase(); })[0];
  var itemId = match ? match.id : '';
  var name = match ? match.name : raw;
  if (openOrderFor_(itemId, name, assignTo)) throw userErr_('"' + name + '" is already in the order queue for ' + assignTo + '. Change the amount on that order instead.');
  var o = newOrder_({ itemId: itemId, name: name, qty: p.qty, by: me.name, note: str_(p.note), assignTo: assignTo });
  notifyOrders_([o]);
  return supplies_();
}

function a_orderCost_(me, p) {
  var o = find_('Orders', p.id);
  if (!o) throw userErr_('That order was removed. Refresh the page.');
  var price = null;
  if (String(p.price === null || p.price === undefined ? '' : p.price).trim() !== '') {
    price = parseFloat(p.price);
    if (!isFinite(price) || price < 0) throw userErr_('Please enter a valid cost (0 or more).');
    price = round2_(price);
  }
  var patch = { price: price };
  setOrderQty_(o, p.qty, patch);
  update_('Orders', o.id, patch);
  if (o.itemId && price !== null && find_('Items', o.itemId)) update_('Items', o.itemId, { price: price });
  return supplies_();
}

function a_orderOrdered_(me, p) {
  var o = find_('Orders', p.id);
  if (!o) throw userErr_('That order was removed. Refresh the page.');
  var patch = { status: 'ordered', orderedAt: nowIso_() };
  if (p.supplier !== undefined) patch.supplier = str_(p.supplier).slice(0, 80);
  setOrderQty_(o, p.qty, patch);
  if (p.price !== undefined && String(p.price).trim() !== '') {
    var pr = parseFloat(p.price);
    if (isFinite(pr) && pr >= 0) {
      patch.price = round2_(pr);
      if (o.itemId && find_('Items', o.itemId)) update_('Items', o.itemId, { price: patch.price });
    }
  }
  update_('Orders', o.id, patch);
  return supplies_();
}

/** Change how many were ordered; remembers how many were asked for the first time it changes. */
function setOrderQty_(o, qty, patch) {
  if (qty === undefined || qty === null || String(qty).trim() === '') return;
  var n = parseInt(qty, 10);
  if (!isFinite(n) || n < 1) throw userErr_('How many must be 1 or more.');
  if (n > 100000) throw userErr_('That amount is too big.');
  if (n === o.qty) return;
  if (o.askedQty === null || o.askedQty === undefined) patch.askedQty = o.qty;
  patch.qty = n;
}

function a_orderReceived_(me, p) {
  var o = find_('Orders', p.id);
  if (!o) throw userErr_('That order was removed. Refresh the page.');
  var add = Math.max(0, parseInt(p.addQty, 10) || 0);
  var it = o.itemId ? find_('Items', o.itemId) : null;
  if (it) {
    var patch = { qty: (it.qty || 0) + add };
    if (o.price !== null && (!it.price || Number(it.price) === 0)) patch.price = o.price;
    update_('Items', it.id, patch);
  } else if (add > 0) {
    addReceivedInventory_(o.name, add, o.assignTo, o.note, o.price);
  }
  var now = nowIso_();
  update_('Orders', o.id, { status: 'received', receivedAt: now, orderedAt: o.orderedAt || now });
  return supplies_();
}

function addReceivedInventory_(name, qty, assignTo, notes, unitPrice) {
  var price = Math.max(0, Number(unitPrice) || 0);
  var base = { name: name, category: 'General', price: price, reorderAt: null, paid: false, paidDate: '', createdAt: nowIso_() };
  if (assignTo === 'Split') {
    var qSarah = Math.floor(qty / 2), qErica = qty - qSarah;
    if (qSarah > 0) insert_('Items', merge_(base, { id: uid_(), owner: 'Sarah', qty: qSarah, notes: notes || 'Split 50/50 order' }));
    if (qErica > 0) insert_('Items', merge_(base, { id: uid_(), owner: 'Erica', qty: qErica, notes: notes || 'Split 50/50 order' }));
    return;
  }
  insert_('Items', merge_(base, { id: uid_(), owner: owner_(assignTo), qty: qty, notes: notes || '' }));
}

function a_orderRemove_(me, p) {
  if (find_('Orders', p.id)) remove_('Orders', p.id);
  return supplies_();
}

/** If qty drops to/below the reorder point, add it to the queue automatically. */
function autoFlag_() {
  var orders = rows_('Orders');
  var created = [];
  rows_('Items').forEach(function (it) {
    if (it.reorderAt === null || it.qty > it.reorderAt) return;
    var open = orders.some(function (o) { return o.itemId === it.id && o.status !== 'received'; });
    if (open) return;
    created.push(newOrder_({
      itemId: it.id, name: it.name, qty: Math.max(1, (it.reorderAt || 0) + 1 - it.qty),
      by: 'Auto (low stock)', note: 'Qty fell to ' + it.qty, assignTo: it.owner
    }));
  });
  if (created.length) notifyOrders_(created);
}

function assignLabel_(a) {
  if (a === 'Split') return 'Split 50/50 (Sarah & Erica)';
  return a || CONFIG.HOUSE;
}

function notifyOrders_(list) {
  if (!list.length) return;
  var lines = list.map(function (o) {
    return '- ' + o.name + ' x ' + o.qty +
      '\n  For: ' + assignLabel_(o.assignTo) +
      '\n  Requested by: ' + (o.by || '(unknown)') +
      (o.note ? '\n  Note: ' + o.note : '') +
      '\n  Date: ' + prettyNow_();
  });
  try {
    sendMail_(settings_().notifyEmail,
      list.length === 1 ? 'Aligned Inventory - 1 item needs to be ordered'
                        : 'Aligned Inventory - ' + list.length + ' items need to be ordered',
      'Something was flagged for ordering.\n\n' + lines.join('\n\n') +
      '\n\nOpen Supplies > Ordering to mark it ordered / received.');
  } catch (e) { console.warn('Order email failed: ' + e); }
}

/* =====================================================================
   NDC / LOT LIST
   ===================================================================== */

/** 10-digit NDC (4-4-2, 5-3-2 or 5-4-1) → 11-digit billing NDC (5-4-2). Needs the dashes to know where the zero goes. */
function ndc11Of_(ndc) {
  var m = String(ndc || '').match(/^(\d{4,5})-(\d{3,4})-(\d{1,2})$/);
  if (!m) return '';
  var a = m[1], b = m[2], c = m[3];
  if (a.length + b.length + c.length !== 10) return '';
  return ('00000' + a).slice(-5) + '-' + ('0000' + b).slice(-4) + '-' + ('00' + c).slice(-2);
}
/* =====================================================================
   DIRECTORY — phone, fax, email for offices, pharmacies, labs, vendors…
   Anyone can add or edit. Whoever added an entry (or an admin) can delete it.
   ===================================================================== */
/** Jacob's starting directory list (loaded once; after that staff edit it on the Directory tab). [section, name, phone] */
var DEFAULT_DIRECTORY = [["Physician offices and specialty clinics","Bariatric Solutions","270-762-1547"],["Physician offices and specialty clinics","Clinical Psychology","270-762-1570"],["Physician offices and specialty clinics","Murray Cardiology Associates","270-762-1560"],["Physician offices and specialty clinics","Murray ENT","270-762-1567"],["Physician offices and specialty clinics","Murray Medical Associates","270-753-0704"],["Physician offices and specialty clinics","Murray Neurology","270-762-1566"],["Physician offices and specialty clinics","Murray Orthopaedics","270-761-5756"],["Physician offices and specialty clinics","Murray Pediatrics","270-759-9223"],["Physician offices and specialty clinics","Murray Psychiatric Associates","270-761-0043"],["Physician offices and specialty clinics","Murray Pulmonology","270-762-1539"],["Physician offices and specialty clinics","Murray Urology","270-762-1512"],["Physician offices and specialty clinics","Regional Cancer Center","270-762-1597"],["Physician offices and specialty clinics","West KY Gastroenterology","270-759-4000"],["Physician offices and specialty clinics","West KY Surgical","270-753-2444"],["Physician offices and specialty clinics","Women's Health of Murray","270-762-1562"],["Physician offices and specialty clinics","Occupational Medicine","270-762-1526"],["Physician offices and specialty clinics","Palliative Medicine","270-978-1312"],["Physician offices and specialty clinics","Hospice","270-767-3670"],["Physician offices and specialty clinics","Sleep Disorders Center","270-767-0286"],["Physician offices and specialty clinics","Medical Arts Pharmacy","270-753-4900"],["Scheduling, referrals and medical records","Centralized Scheduling","270-762-1919"],["Scheduling, referrals and medical records","Medical Records Requests","270-762-1182"],["Scheduling, referrals and medical records","Health Information Management Director","270-762-1181"],["Scheduling, referrals and medical records","HIM Supervisor / Legal","270-762-1184"],["Scheduling, referrals and medical records","HIM Technician","270-762-1191"],["Scheduling, referrals and medical records","Coding Manager","270-762-1151"],["Scheduling, referrals and medical records","Acute Inpatient Rehab Referral Line","270-762-1429"],["Scheduling, referrals and medical records","Outpatient Rehab Appointments","270-762-1854"],["Scheduling, referrals and medical records","Behavioral Health Referral Line","270-762-1220 / 1221"],["Scheduling, referrals and medical records","Patient Access Director","270-762-1211"],["Scheduling, referrals and medical records","Patient Access Coordinator","270-752-2188"],["Scheduling, referrals and medical records","Patient Access Liaison","270-752-2142"],["Scheduling, referrals and medical records","Admitting / Bed Placement","270-752-2188"],["Scheduling, referrals and medical records","Outpatient Registration","270-752-2187 / 2189"],["Scheduling, referrals and medical records","Financial Counselor","270-752-2186"],["Scheduling, referrals and medical records","Insurance Verification – Sandy Craig","270-762-1925"],["Scheduling, referrals and medical records","Insurance Verification – Kaylen Shafer","270-762-1927"],["Scheduling, referrals and medical records","Insurance Verification – Jeanette Riley","270-762-1924"],["Radiology and diagnostic imaging","Radiology Front Desk","270-752-2170 / 2172"],["Radiology and diagnostic imaging","Radiology Director","270-752-2179"],["Radiology and diagnostic imaging","Radiology Assistant Director","270-752-2168"],["Radiology and diagnostic imaging","X-Ray","270-752-2177"],["Radiology and diagnostic imaging","CT Scan","270-752-2162"],["Radiology and diagnostic imaging","Mammography","270-752-2137 / 2138"],["Radiology and diagnostic imaging","Mammography Coordinator","270-752-2171"],["Radiology and diagnostic imaging","MRI","270-752-2160"],["Radiology and diagnostic imaging","Nuclear Medicine","270-752-2165"],["Radiology and diagnostic imaging","Radiology Nurses","270-752-2169"],["Radiology and diagnostic imaging","Special Procedures / Biopsies","270-752-2169"],["Radiology and diagnostic imaging","Ultrasound","270-752-2192"],["Laboratory","Main Laboratory","270-762-1912"],["Laboratory","Laboratory Director","270-762-1117"],["Laboratory","Laboratory Clerical Office","270-762-1118"],["Laboratory","Outpatient Laboratory","270-762-1504"],["Laboratory","Outpatient Lab Registration","270-762-1503 / 1592"],["Laboratory","Blood Bank","270-762-1915"],["Laboratory","Chemistry","270-762-1121"],["Laboratory","Hematology","270-762-1122"],["Laboratory","Microbiology","270-762-1120"],["Laboratory","Pathology / Histology","270-752-2270"],["Laboratory","Histology Office","270-752-2271"],["Cardiopulmonary","Cardiopulmonary Director","270-752-2123"],["Cardiopulmonary","Scheduling","270-762-1919"],["Cardiopulmonary","Cardiopulmonary Front Desk","270-752-2120"],["Cardiopulmonary","Cardio, PFT, EEG, Vascular","270-752-2120"],["Cardiopulmonary","Echocardiogram Lead Technician","270-752-2129"],["Cardiopulmonary","Cardiopulmonary Special Procedures","270-752-2134"],["Cardiopulmonary","Cardiac Cath Lab","270-752-2269"],["Cardiopulmonary","Cath Lab Coordinator","270-752-2292"],["Cardiopulmonary","Respiratory Care Coordinator","270-752-2125"],["Cardiopulmonary","Cardiac/Pulmonary Rehab","270-762-1531"],["Cardiopulmonary","Sleep Lab Coordinator","270-762-1579"],["Emergency department","Emergency Services Director","270-752-2180"],["Emergency department","ER Nurse Manager","270-752-2108"],["Emergency department","ER Nurse Station","270-752-2155"],["Emergency department","ER Registration","270-752-2185"],["Emergency department","ER Waiting Room","270-752-2115"],["Emergency department","Ambulance Service","270-762-1152"],["Emergency department","Ambulance Director","270-762-1750"],["Emergency department","EMS Transfers","270-978-6192"],["Hospital nursing units","Nursing Supervisor","270-762-1244 / 1246"],["Hospital nursing units","Chief Nursing Officer","270-762-1243"],["Hospital nursing units","Staffing Coordinator","270-762-1245"],["Hospital nursing units","Medical/Surgical Director","270-752-2580"],["Hospital nursing units","5th Floor South Nurse Station","270-752-2500"],["Hospital nursing units","5th Floor North Nurse Station","270-752-2550"],["Hospital nursing units","5th Floor Waiting Room","270-752-2531"],["Hospital nursing units","Surgical Unit Director","270-752-2480"],["Hospital nursing units","4th Floor South Nurse Station","270-752-2400"],["Hospital nursing units","4th Floor North Nurse Station","270-752-2450"],["Hospital nursing units","4th Floor Waiting Room","270-752-2431"],["Hospital nursing units","Critical & Progressive Care Director","270-752-2180"],["Hospital nursing units","CCU/PCU Nurse Manager","270-752-2380"],["Hospital nursing units","Critical Care Unit (CCU)","270-752-2300"],["Hospital nursing units","Progressive Care Unit (PCU)","270-752-2350"],["Hospital nursing units","CCU/PCU Waiting Room","270-752-2326"],["Hospital nursing units","Labor & Delivery","270-762-1350"],["Hospital nursing units","Lactation Consultant","270-762-1940"],["Hospital nursing units","Nursery","270-762-1370"],["Hospital nursing units","Postpartum","270-762-1340"],["Surgery, endoscopy and pain management","Perioperative Services Director","270-752-2280"],["Surgery, endoscopy and pain management","Perioperative Services Manager","270-752-2284"],["Surgery, endoscopy and pain management","Anesthesia Office","270-752-2287"],["Surgery, endoscopy and pain management","Operating Room Control Desk","270-752-2200"],["Surgery, endoscopy and pain management","OR Educator / Technology","270-752-2202"],["Surgery, endoscopy and pain management","Operating Room Doctor's Lounge","270-752-2212"],["Surgery, endoscopy and pain management","PACU","270-752-2220 / 2224"],["Surgery, endoscopy and pain management","Surgery Scheduling","270-762-1919"],["Surgery, endoscopy and pain management","Sterile Supply","270-752-2207 / 2208"],["Surgery, endoscopy and pain management","Surgical Supply Coordinator","270-752-2209"],["Surgery, endoscopy and pain management","Outpatient Surgery Coordinator","270-752-2250"],["Surgery, endoscopy and pain management","Pre-Admission Testing","270-752-2215"],["Surgery, endoscopy and pain management","Pre-Admission Nurse Line","270-752-2259, 270-752-2260, 270-752-2261, 270-752-2256, 270-752-2257"],["Surgery, endoscopy and pain management","Outpatient Surgery Waiting Area","270-752-2298"],["Surgery, endoscopy and pain management","Endoscopy Main Number","270-762-1167"],["Surgery, endoscopy and pain management","Endoscopy Registration","270-762-1347"],["Surgery, endoscopy and pain management","Pre-Endoscopy Area","270-762-1345"],["Surgery, endoscopy and pain management","Endoscopy Waiting Room","270-762-1743"],["Surgery, endoscopy and pain management","Pain Management","270-762-1240"],["Rehabilitation and physical therapy","Rehabilitation Services Director","270-762-1830"],["Rehabilitation and physical therapy","Acute Rehab Nurse Station","270-762-1430 / 1431"],["Rehabilitation and physical therapy","Acute Rehab Program Director","270-762-1440"],["Rehabilitation and physical therapy","Acute Rehab Nurse Manager","270-762-1420"],["Rehabilitation and physical therapy","Acute Rehab Discharge Planner","270-762-1447"],["Rehabilitation and physical therapy","Inpatient Speech Therapy","270-762-1445"],["Rehabilitation and physical therapy","Inpatient OT/PT","270-762-1422"],["Rehabilitation and physical therapy","Multipurpose Gym","270-762-1427"],["Rehabilitation and physical therapy","Inpatient Physical Therapy","270-762-1772"],["Rehabilitation and physical therapy","Outpatient Rehab Appointments","270-762-1854"],["Rehabilitation and physical therapy","Outpatient Rehab Registration","270-762-1806"],["Rehabilitation and physical therapy","Outpatient Physical Therapy","270-762-1850"],["Rehabilitation and physical therapy","Therapy Work Station","270-762-1855"],["Rehabilitation and physical therapy","Outpatient Occupational Therapy","270-762-1851"],["Rehabilitation and physical therapy","Outpatient Speech Therapy","270-762-1819"],["Regional Cancer Center","Main Number","270-762-1597"],["Regional Cancer Center","Executive Director","270-762-1553"],["Regional Cancer Center","Infusion Therapy","270-752-2569"],["Regional Cancer Center","Medical Oncology Nurse","270-767-3146"],["Regional Cancer Center","Nurse Navigator","270-762-1568"],["Regional Cancer Center","Radiation Therapists","270-762-1484"],["Regional Cancer Center","Radiation Therapy Nurse","270-762-1480"],["Regional Cancer Center","Cancer Program Coordinator","270-762-1166"],["Geriatric Behavioral Health","Director","270-762-1227"],["Geriatric Behavioral Health","Assistant Director","270-762-1210"],["Geriatric Behavioral Health","Director of Social Services","270-762-1225"],["Geriatric Behavioral Health","Community Education Manager","270-762-1220"],["Geriatric Behavioral Health","Utilization Review RN","270-762-1226"],["Geriatric Behavioral Health","Sarah Hood, PMHNP","270-762-1229"],["Geriatric Behavioral Health","Program Secretary","270-762-1220"],["Geriatric Behavioral Health","Referral Line","270-762-1220 / 1221"],["Geriatric Behavioral Health","Nurse Station","270-762-1221 / 1222"],["Hospital administration","CEO – Reba Celsor","270-762-1101"],["Hospital administration","COO – John Wilson","270-762-1103"],["Hospital administration","CFO – Valerie Bryant","270-762-1104"],["Hospital administration","CNO – Jeff Eye","270-762-1243"],["Hospital administration","Executive Assistant – Chanda Meeks","270-762-1102"],["Hospital administration","Physician Enterprise – Terri Grogan","270-762-1588"],["Hospital administration","Corporate Compliance – Kim Shelton","270-762-1181"],["Hospital administration","Fraud and Abuse Hotline","800-270-0576"],["Hospital administration","Decision Support","270-762-1589"],["Hospital administration","Foundation / Development","270-762-1291"],["Physician office managers","Bariatrics – Amy Dodd","Ext. 1517"],["Physician office managers","Clinical Psychology – Bethany Aldridge","Ext. 1570"],["Physician office managers","Cardiology – Ashley Coles","Ext. 3152"],["Physician office managers","ENT – Lacy Cleaver","Ext. 1567"],["Physician office managers","Murray Medical Associates – Gina Hill","Ext. 4094"],["Physician office managers","Neurology – Kevin Carter","Ext. 1608"],["Physician office managers","Orthopaedics – Chris Kemmerzell","Ext. 4152"],["Physician office managers","Pediatrics – Jodi McBride","Ext. 1530"],["Physician office managers","Psychiatry – Teresa Langston","Ext. 4000"],["Physician office managers","Pulmonology – Kevin Carter","Ext. 1608"],["Physician office managers","Urology – Melissa Dodd","Ext. 1554"],["Physician office managers","Gastroenterology – Chris Kemmerzell","Ext. 4245"],["Physician office managers","West KY Surgical – Amy Dodd","Ext. 1517"],["Physician office managers","Women's Health – Felicia Usher","Ext. 3029"],["Business office, billing and coding","Revenue Cycle Director – Earla Combs","270-762-1281"],["Business office, billing and coding","Financial Systems – Christina Rogers","270-762-1289"],["Business office, billing and coding","Vendor Coordinator – Rachel Haugh","270-762-1269"],["Business office, billing and coding","Contract Management / Reimbursement","270-762-1294"],["Business office, billing and coding","Account Resolution Specialist III","270-762-1283"],["Business office, billing and coding","Darla Warren","270-762-1284"],["Business office, billing and coding","Emily Briley","270-762-1266"],["Business office, billing and coding","Caleb Burke","270-762-1288"],["Business office, billing and coding","Teresa Gilson","270-762-1272"],["Business office, billing and coding","Cassie Campbell","270-762-1264"],["Business office, billing and coding","Cashier / Customer Service","270-762-1295"],["Business office, billing and coding","Director of Physician Billing","270-762-1321"],["Business office, billing and coding","Athena Billing – Katarina Wade","270-762-1740"],["Business office, billing and coding","Medical Billing / Collector","270-767-3171"],["Business office, billing and coding","Coder – Gina Kinsey","270-762-1318"],["Business office, billing and coding","Coder – Brenda Emigh","270-762-1781"],["Business office, billing and coding","Coder – Anita McCoy","270-762-1785"],["Business office, billing and coding","Coder – Brandon McKinney","270-762-1796"],["Business office, billing and coding","Coder – Amber Hendon","270-762-1792"],["Business office, billing and coding","Coder – Shannon Thomas","270-762-1333"],["Business office, billing and coding","Coder – Laura Grever","270-762-1183"],["Business office, billing and coding","Coder – Amberly Chambers","270-762-1188"],["Business office, billing and coding","Coder – Robert Crouch","270-762-1165"],["Business office, billing and coding","Scanning / Filing – Renee Garland","270-762-1140"],["Business office, billing and coding","Scanning / Filing – Erica Clark","270-762-1190"],["Human resources and employee health","Human Resources Main Number","270-762-1901"],["Human resources and employee health","Jamie Kelly","270-762-1903"],["Human resources and employee health","Stephanie Jackson","270-762-1902"],["Human resources and employee health","Workers Compensation / Safety","270-762-1160"],["Human resources and employee health","Employee Health","270-762-1742"],["Human resources and employee health","Infection Control","270-762-1207"],["Information technology","IT Help Desk","270-762-1777"],["Information technology","Director of IT Applications","270-762-1862"],["Information technology","Decision Support Analyst","270-762-1273"],["Information technology","Clinical Informatics","270-762-1860"],["Information technology","Clinical System Analyst","270-762-1161"],["Information technology","Clinical Lab Analyst","270-762-1162"],["Information technology","Nurse Informaticist","270-762-1873"],["Information technology","Clinical Systems – LaShae Nall","270-762-1865"],["Information technology","Clinical Systems – Carrie Clymer","270-762-1866"],["Information technology","Director of Technology","270-762-1976"],["Information technology","System Administrator","270-762-1870"],["Information technology","Network / Telecom Administrator","270-762-1173"],["Information technology","IT Project Manager","270-762-1871"],["Information technology","Andrew Pilgrim","270-762-1872"],["Information technology","Justin Barnes","270-762-1964"],["Information technology","Jay Barkley","270-762-1171"],["Information technology","Landon Paley","270-762-1869"],["Nutrition services","Nutrition Director","270-762-1533"],["Nutrition services","Nutrition Manager","270-762-1112"],["Nutrition services","Nutrition Coordinator","270-762-1113"],["Nutrition services","Diet Office / Room Service","270-762-1111"],["Nutrition services","Storeroom","270-762-1114"],["Nutrition services","Clinical Nutrition Manager","270-762-1558"],["Nutrition services","Outpatient / Acute Care Dietitian","270-762-1778"],["Nutrition services","Diabetes Educator","270-762-1538"],["Nutrition services","Bariatric Dietitian","270-762-1619"],["Case management and discharge planning","Case Management Director","270-762-1936"],["Case management and discharge planning","Utilization Management Director","270-762-1477"],["Case management and discharge planning","Case Management Team Lead","270-762-1208"],["Case management and discharge planning","Social Services Team Lead","270-762-1216"],["Case management and discharge planning","Denial Management Specialist","270-762-1212"],["Case management and discharge planning","CCU/PCU Case Manager","270-762-1217"],["Case management and discharge planning","CCU/PCU Discharge Planner","270-762-1108"],["Case management and discharge planning","4 South Case Manager","270-762-1469"],["Case management and discharge planning","5 South Discharge Planner – Julie Sholar","270-762-1213"],["Case management and discharge planning","5 South Discharge Planner – Shelley Hadley","270-762-1241"],["Case management and discharge planning","Social Worker – Sydney Ladd","270-762-1231"],["Other hospital departments","Hospital Pharmacy","270-762-1397"],["Other hospital departments","Hospital Pharmacy Director","270-762-1394"],["Other hospital departments","North Tower Information Desk","270-762-1299"],["Other hospital departments","South Tower Information Desk","270-752-2112"],["Other hospital departments","Security","270-752-2111"],["Other hospital departments","Security Coordinator","270-752-2135"],["Other hospital departments","Lost and Found","270-762-1126"],["Other hospital departments","Guest Relations","270-762-1457"],["Other hospital departments","Gift Shop","270-762-1522"],["Other hospital departments","Medical Staff Resources","270-762-1935"],["Other hospital departments","Materials Management","270-762-1130"],["Other hospital departments","Materials Management Director","270-762-1129"],["Other hospital departments","Storeroom Coordinator","270-762-1144"],["Other hospital departments","Print Shop","270-762-1158"],["Other hospital departments","Receiving Clerk","270-762-1131"],["Other hospital departments","Linen Coordinator","270-762-1276"],["Other hospital departments","Environmental Services Director","270-762-1125"],["Other hospital departments","Environmental Services Assistant","270-762-1126"],["Other hospital departments","Maintenance Director","270-762-1133"],["Other hospital departments","Maintenance Office","270-762-1134"],["Other hospital departments","Biomedical Engineering","270-762-1132"],["Other hospital departments","Biomedical Engineering Technician","270-762-1179"],["Other hospital departments","Pastoral Care","270-762-1274"],["Other hospital departments","Staff Chaplain","270-762-1209"],["Other hospital departments","Chapel","270-762-1455"],["Other hospital departments","Quality Management","270-762-1390"],["Other hospital departments","Quality Management Data Analysis","270-762-1228"],["Other hospital departments","Quality Management Assistant","270-762-1201"],["Other hospital departments","Regulatory Coordinator","270-762-1297"],["Other hospital departments","Marketing Director","270-762-1381"],["Other hospital departments","Marketing Manager","270-762-1382"],["Other hospital departments","Community Relations","270-762-1957"],["Other hospital departments","Educational Services Front Desk","270-762-1520"],["Other hospital departments","Clinical Educator – Lori Callihan","270-762-1548"],["Other hospital departments","Clinical Educator – Mary Linn","270-762-1576"],["Other hospital departments","Learning Center / Computer Lab","270-762-1194 / 1195"],["Center for Health & Wellness","Main Number","270-762-1348"],["Center for Health & Wellness","Director","270-762-1830"],["Center for Health & Wellness","Office Supervisor","270-762-1836"],["Center for Health & Wellness","Wellness Dietitian","270-762-1834"],["Center for Health & Wellness","Wellness Works Coordinator","270-762-1832"],["Center for Health & Wellness","Fitness Supervisor","270-762-1831"],["Center for Health & Wellness","Fitness Floor","270-762-1843"],["Independent physician offices","Michael Adams – Family Medicine","270-759-9200"],["Independent physician offices","Richard Blalock – Internal Medicine","270-759-9200"],["Independent physician offices","Michael Bobo – Oral Surgery","270-759-4063"],["Independent physician offices","David Bryson – Ophthalmology","270-753-3131"],["Independent physician offices","Daniel Butler – Family Medicine","270-759-9200"],["Independent physician offices","Emily Gupton – Family Medicine","270-759-9200"],["Independent physician offices","Joyce Hughes – Family Medicine","270-759-9200"],["Independent physician offices","David Outland – Dermatology","270-759-4500"],["Independent physician offices","Monte Rommelman – Physiatry","270-443-9352"],["Independent physician offices","John Sallee – Psychiatry","270-761-0043"],["Independent physician offices","Jacques Youssef – Nephrology","270-538-5880"],["Independent physician offices","Myra Irvin – Internal Medicine","270-238-2015"]];
/* =====================================================================
   LAB LINKS — test menus and lab websites providers can click to look things up.
   Anyone can add or edit. Whoever added a link (or an admin) can delete it.
   ===================================================================== */
function labLinksSeed_() {
  var props = PropertiesService.getScriptProperties();
  if (props.getProperty('lablinks_seeded')) return;
  var at = nowIso_();
  if (!rows_('LabLinks').length) insert_('LabLinks', { id: uid_(), title: 'Opus Pathology — Test Menu', url: 'https://opuspathology.com/test-menu.html',
    description: 'Look up a test: what it is called, what to collect, tube type, and how to send it.', addedBy: 'Jacob', addedAt: at, updatedBy: 'Jacob', updatedAt: at });
  props.setProperty('lablinks_seeded', at);
}
function cleanUrl_(u) {
  u = str_(u);
  if (u && !/^https?:\/\//i.test(u)) u = 'https://' + u;
  if (!/^https?:\/\/[^\s\/]+\.[^\s]+$/i.test(u)) throw userErr_('That link does not look right. Paste the whole web address, e.g. https://opuspathology.com/test-menu.html');
  return u.slice(0, 500);
}
function a_labLinkSave_(me, p) {
  var title = str_(p.title).slice(0, 120);
  if (!title) throw userErr_('Give the link a name, e.g. "Opus Pathology — Test Menu".');
  var rec = { title: title, url: cleanUrl_(p.url), description: str_(p.description).slice(0, 500), updatedBy: me.name, updatedAt: nowIso_() };
  if (p.id) {
    if (!find_('LabLinks', p.id)) throw userErr_('That link was deleted. Refresh the page.');
    update_('LabLinks', p.id, rec);
  } else {
    rec.id = uid_(); rec.addedBy = me.name; rec.addedAt = nowIso_();
    insert_('LabLinks', rec);
  }
  return { labLinks: clean_(rows_('LabLinks')) };
}
function a_labLinkDelete_(me, p) {
  var x = find_('LabLinks', p.id);
  if (!x) return { labLinks: clean_(rows_('LabLinks')) };
  if (me.role !== 'admin' && x.addedBy !== me.name) throw userErr_('Only the person who added this link, or an admin, can delete it. You can still edit it.');
  remove_('LabLinks', x.id);
  return { labLinks: clean_(rows_('LabLinks')) };
}

function contactsSeed_() {
  var props = PropertiesService.getScriptProperties();
  if (props.getProperty('dir_seeded')) return;
  var have = {};
  rows_('Contacts').forEach(function (x) { have[(x.category + '|' + x.name).toLowerCase()] = true; });
  var at = nowIso_(), list = [];
  DEFAULT_DIRECTORY.forEach(function (r) {
    if (have[(r[0] + '|' + r[1]).toLowerCase()]) return;
    list.push({ id: uid_(), name: r[1], category: r[0], contact: '', phone: r[2], fax: '', email: '', address: '', website: '', notes: '',
                addedBy: 'Jacob', addedAt: at, updatedBy: 'Jacob', updatedAt: at });
  });
  insertMany_('Contacts', list);
  props.setProperty('dir_seeded', at);
}

function a_contactSave_(me, p) {
  var name = str_(p.name).slice(0, 120);
  if (!name) throw userErr_('Please enter a name for this contact.');
  var f = function (k, n) { return str_(p[k]).slice(0, n || 200); };
  var rec = { name: name, category: f('category', 60), contact: f('contact', 120), phone: f('phone', 120), fax: f('fax', 120),
              email: f('email', 200), address: f('address', 300), website: f('website', 300), notes: f('notes', 1000),
              updatedBy: me.name, updatedAt: nowIso_() };
  if (rec.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(rec.email)) throw userErr_('That email address does not look right.');
  if (!rec.phone && !rec.fax && !rec.email && !rec.address && !rec.website) throw userErr_('Add at least a phone, fax, email, address or website.');
  if (p.id) {
    if (!find_('Contacts', p.id)) throw userErr_('That entry was deleted. Refresh the page.');
    update_('Contacts', p.id, rec);
  } else {
    var dup = rows_('Contacts').filter(function (x) { return x.name.toLowerCase() === name.toLowerCase() && (x.category || '').toLowerCase() === rec.category.toLowerCase(); })[0];
    if (dup) throw userErr_('"' + name + '" is already in the directory. Edit that entry instead.');
    rec.id = uid_(); rec.addedBy = me.name; rec.addedAt = nowIso_();
    insert_('Contacts', rec);
  }
  return { contacts: clean_(rows_('Contacts')) };
}
function a_contactDelete_(me, p) {
  var x = find_('Contacts', p.id);
  if (!x) return { contacts: clean_(rows_('Contacts')) };
  if (me.role !== 'admin' && x.addedBy !== me.name) throw userErr_('Only the person who added this entry, or an admin, can delete it. You can still edit it.');
  remove_('Contacts', x.id);
  return { contacts: clean_(rows_('Contacts')) };
}

function a_medSave_(me, p) {
  var name = str_(p.name), ndc = str_(p.ndc), ndc11 = str_(p.ndc11), lot = str_(p.lot), exp = str_(p.expiration);
  var digits = function (v) { return v.replace(/\D/g, '').length; };
  if (!name) throw userErr_('Please enter the medication name.');
  if (ndc && digits(ndc) === 11 && !ndc11) { ndc11 = ndc; ndc = ''; }   // an 11-digit number typed in the 10-digit box
  if (!ndc && !ndc11) throw userErr_('Please enter the NDC (10-digit, 11-digit, or both).');
  if (ndc && (!/^[0-9-]+$/.test(ndc) || digits(ndc) !== 10)) throw userErr_('The 10-digit NDC should be 10 numbers, like 0409-4888-02.');
  if (ndc11 && (!/^[0-9-]+$/.test(ndc11) || digits(ndc11) !== 11)) throw userErr_('The 11-digit NDC should be 11 numbers, like 00409-4888-02.');
  if (!ndc11 && ndc) ndc11 = ndc11Of_(ndc);
  if (!lot) throw userErr_('Please enter the lot number.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(exp)) throw userErr_('Please pick the expiration date.');
  var qty = (p.qty === '' || p.qty === null || p.qty === undefined) ? null : Math.max(0, parseInt(p.qty, 10) || 0);
  var rec = { name: name, ndc: ndc, ndc11: ndc11, lot: lot, expiration: exp, qty: qty, location: str_(p.location), notes: str_(p.notes),
              updatedBy: me.name, updatedAt: nowIso_() };
  if (p.id) {
    if (!find_('Meds', p.id)) throw userErr_('That entry was deleted. Refresh the page.');
    update_('Meds', p.id, rec);
  } else {
    var dup = rows_('Meds').filter(function (m) { return ((ndc && m.ndc === ndc) || (ndc11 && m.ndc11 === ndc11)) && m.lot.toLowerCase() === lot.toLowerCase(); })[0];
    if (dup) throw userErr_('That NDC and lot is already on the list. Edit the existing entry instead.');
    rec.id = uid_(); rec.addedBy = me.name; rec.addedAt = nowIso_();
    insert_('Meds', rec);
  }
  return { meds: clean_(rows_('Meds')) };
}

/* =====================================================================
   GLP PRICING — everyone can view; only admins can change it
   ===================================================================== */
var DEFAULT_PRICING = [
  ['Semaglutide 1 mg/mL', 'SEMA1', '0.25 mg', '0.22', '0.22', '22', '100', '1 mL'],
  ['Semaglutide 1 mg/mL', 'SEMA2', '0.5 mg', '0.44', '0.44', '44', '129', '2 mL'],
  ['Semaglutide 4 mg/mL', 'SEMA3', '0.75 mg', '0.88', '0.22', '22', '160', '1 mL'],
  ['Semaglutide 4 mg/mL', 'SEMA4', '1 mg', '1.5', '0.38', '38', '180', '2 mL'],
  ['Semaglutide 4 mg/mL', 'SEMA5', '2 mg', '2.15', '0.54', '54', '200', '3 mL'],
  ['Semaglutide 4 mg/mL', 'SEMA6', '2.5 mg', '2.67', '0.67', '67', '200', '3 mL'],
  ['Tirzepatide 10 mg/mL', 'TIRZE1', '2.5 mg', '2.2', '0.22', '22', '180', '1 mL'],
  ['Tirzepatide 10 mg/mL', 'TIRZE2', '5 mg', '4.4', '0.44', '44', '210', '2 mL'],
  ['Tirzepatide 30 mg/mL', 'TIRZE3', '7.5 mg', '6.6', '0.22', '22', '250', '1 mL'],
  ['Tirzepatide 30 mg/mL', 'TIRZE4', '10 mg', '8.8', '0.29', '29', '290', '1.5 mL'],
  ['Tirzepatide 30 mg/mL', 'TIRZE5', '12.5 mg', '11', '0.37', '37', '290', '1.5 mL'],
  ['Tirzepatide 30 mg/mL', 'TIRZE6', '15 mg', '13.2', '0.44', '44', '290', '2 mL'],
  ['Tirzepatide 30 mg/mL', 'TIRZE7', '—', '16.6*', '0.55', '55', '340', '3 mL']
];
var DEFAULT_PRICING_NOTE = "* TIRZE7: weekly dose per Lexington's clinic sheet for the 3 mL vial. 55 units of 30 mg/mL delivers 16.5 mg. " +
  'This is above the 15 mg maximum commercial tirzepatide dose and requires provider approval.\n' +
  'Prices per 4-week vial · Updated October 2026 · Clinic pricing';
function pricing_() {
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty('pricing_seeded')) {
    props.setProperty('pricing_seeded', '1');
    if (!rows_('Pricing').length) {
      DEFAULT_PRICING.forEach(function (r, i) {
        insert_('Pricing', { id: uid_(), grp: r[0], sort: String(i + 1), code: r[1], dose: r[2], doseMg: r[3], volMl: r[4], units: r[5], price: r[6], vial: r[7], updatedBy: '', updatedAt: '' });
      });
      props.setProperty('pricing_note', DEFAULT_PRICING_NOTE);
    }
  }
  var rows = clean_(rows_('Pricing')).sort(function (a, b) { return Number(a.sort) - Number(b.sort); });
  return { rows: rows, note: props.getProperty('pricing_note') || '' };
}
function a_priceSave_(me, p) {
  var f = function (k, max) { return str_(p[k]).slice(0, max || 60); };
  var grp = f('grp', 80), code = f('code', 30);
  if (!grp) throw userErr_('Enter the medication / concentration (for example "Semaglutide 1 mg/mL").');
  if (!code) throw userErr_('Enter the procedure code.');
  var price = f('price').replace(/[$,\s]/g, '');
  if (price && !/^\d+(\.\d{1,2})?$/.test(price)) throw userErr_('Price should be a number, like 180 or 180.50.');
  var data = { grp: grp, code: code, dose: f('dose'), doseMg: f('doseMg'), volMl: f('volMl'), units: f('units'), price: price, vial: f('vial'),
               updatedBy: me.name, updatedAt: nowIso_() };
  var rec = p.id ? find_('Pricing', p.id) : null;
  if (rec) update_('Pricing', rec.id, data);
  else {
    var inGroup = rows_('Pricing').filter(function (r) { return r.grp === grp; });
    var pool = inGroup.length ? inGroup : rows_('Pricing');
    var max = 0;
    pool.forEach(function (r) { max = Math.max(max, Number(r.sort) || 0); });
    // new row goes at the end of its group; shift later rows down
    rows_('Pricing').forEach(function (r) { if ((Number(r.sort) || 0) > max) update_('Pricing', r.id, { sort: String(Number(r.sort) + 1) }); });
    data.id = uid_(); data.sort = String(max + 1);
    insert_('Pricing', data);
  }
  return { pricing: pricing_() };
}
function a_priceDelete_(me, p) {
  if (find_('Pricing', p.id)) remove_('Pricing', p.id);
  return { pricing: pricing_() };
}
function a_priceNoteSave_(me, p) {
  PropertiesService.getScriptProperties().setProperty('pricing_note', String(p.note || '').slice(0, 2000));
  return { pricing: pricing_() };
}

function a_medDelete_(me, p) {
  if (find_('Meds', p.id)) remove_('Meds', p.id);
  return { meds: clean_(rows_('Meds')) };
}

/* =====================================================================
   STICKY NOTES
   - You only see notes on YOUR wall and notes YOU wrote (on anyone's wall).
     Admins can see every note on every wall.
   - Nobody can change or remove text someone already wrote. "Edit" only
     ADDS to the writer's own note; the original text always stays.
   - A note posted to several walls is one note (copies share a groupId).
   - Anyone who can see a note can comment on it; the writer can edit it.
   - Completing or deleting a note moves it to the archive. Archived notes
     are read-only for staff. Only admins see the whole archive and can
     restore or permanently remove archived notes.
   ===================================================================== */
var NOTE_COLORS = ['yellow', 'pink', 'blue', 'green', 'nyellow', 'npink', 'ngreen', 'norange', 'nblue', 'npurple', 'nred', 'nlime'];
function noteKey_(n) { return n.groupId || n.id; }
function noteGroup_(n) {
  if (!n.groupId) return [n];
  return rows_('Notes').filter(function (x) { return x.groupId === n.groupId; });
}
function noteArchived_(n) { return !!(n.done || n.deleted); }
function canSeeNote_(me, n) {
  if (n.fromUser === me.username) return true;
  if (noteGroup_(n).some(function (x) { return x.wall === me.username; })) return true;
  return me.role === 'admin';
}
function notesList_(me) {
  var list = rows_('Notes').filter(function (n) { return canSeeNote_(me, n); });
  var keys = {};
  list.forEach(function (n) { keys[noteKey_(n)] = true; });
  var comments = rows_('NoteComments').filter(function (c) { return keys[c.noteKey]; });
  return { notes: clean_(list), noteComments: clean_(comments) };
}
function noteOut_(me) { var o = notesList_(me); return { notes: o.notes, noteComments: o.noteComments, noteReads: noteReads_(me) }; }
/** When I last opened each note's comments: { noteKey: iso, _since: iso }. Comments from others after that count as new. */
function noteReads_(me) {
  var props = PropertiesService.getScriptProperties(), k = 'cread_' + me.username, m = null;
  try { m = JSON.parse(props.getProperty(k) || 'null'); } catch (e) { m = null; }
  if (!m || typeof m !== 'object') { m = { _since: nowIso_() }; props.setProperty(k, JSON.stringify(m)); }   // start fresh: old comments aren't "new"
  return m;
}
function a_noteRead_(me, p) {
  var n = mustSeeNote_(me, p.id);
  var m = noteReads_(me), key = noteKey_(n);
  m[key] = nowIso_();
  // forget notes that are gone or finished for me, so this stays small
  var live = {};
  rows_('Notes').forEach(function (x) { if (canSeeNote_(me, x)) live[noteKey_(x)] = true; });
  Object.keys(m).forEach(function (kk) { if (kk !== '_since' && !live[kk]) delete m[kk]; });
  PropertiesService.getScriptProperties().setProperty('cread_' + me.username, JSON.stringify(m));
  return { noteReads: m };
}
function mustSeeNote_(me, id) {
  var n = find_('Notes', id);
  if (!n || !canSeeNote_(me, n)) throw userErr_('That note was removed. Refresh the page.');
  return n;
}
/** A shared note is only locked once it is archived on EVERY wall it was posted to. */
function noteLocked_(me, n) {
  if (noteGroup_(n).every(noteArchived_)) throw userErr_('This note is in the archive. Only an admin can change archived notes.');
}
/** Which copies an action applies to: 'mine' = just the copy on my wall; 'all' = every wall. */
function noteTargets_(me, n, scope, verb) {
  var group = noteGroup_(n).filter(function (x) { return !noteArchived_(x); });
  if (scope === 'all') {
    var isWriter = me.role === 'admin' || n.fromUser === me.username;
    // anyone on the note can mark it done for everyone; only the writer (or an admin) can delete it for everyone
    if (verb === 'delete' ? !isWriter : !(isWriter || noteGroup_(n).some(function (x) { return x.wall === me.username; })))
      throw userErr_(verb === 'delete' ? 'Only the person who wrote this note (or an admin) can delete it for everyone. You can take it off your own wall.' : 'Only people on this note can ' + verb + ' it.');
    return group;
  }
  var mine = group.filter(function (x) { return x.wall === me.username; });
  if (mine.length) return mine;
  // not on my wall: the writer (or an admin) acts on the whole note
  if (me.role === 'admin' || n.fromUser === me.username) return group;
  throw userErr_('This note is not on your wall.');
}
function noteNotify_(me, n, subject, body) {
  var to = {};
  noteGroup_(n).forEach(function (x) { to[x.wall] = true; });
  to[n.fromUser] = true;
  delete to[me.username];
  Object.keys(to).forEach(function (un) {
    var u = findUser_(un);
    if (!u || !u.active || !u.email) return;
    try { sendMail_(u.email, subject, 'Hi ' + u.name + ',\n\n' + body + '\n\nOpen the Sticky Notes tab in the Clinic Hub to see it.'); }
    catch (e) { console.warn('Note email failed: ' + e); }
  });
}

/** Bring more people onto an existing note: it goes on their wall and they share the same comments. */
function a_noteAddPeople_(me, p) {
  var n = mustSeeNote_(me, p.id);
  noteLocked_(me, n);
  var group = noteGroup_(n);
  if (!(me.role === 'admin' || n.fromUser === me.username || group.some(function (x) { return x.wall === me.username; })))
    throw userErr_('Only people on this note can add someone.');
  var have = {}; group.forEach(function (x) { have[x.wall] = true; });
  var add = [];
  (Array.isArray(p.walls) ? p.walls : []).forEach(function (w) {
    var u = findUser_(String(w || '').toLowerCase());
    if (u && u.active && !have[u.username]) { have[u.username] = true; add.push(u); }
  });
  if (!add.length) throw userErr_('Pick someone who is not already on this note.');
  // a single note becomes a group; keep its id as the group id so existing comments stay attached
  var gid = n.groupId || n.id;
  var walls = Object.keys(have);
  group.forEach(function (x) { update_('Notes', x.id, { groupId: gid, walls: walls.join(',') }); });
  var now = nowIso_();
  add.forEach(function (u) {
    insert_('Notes', { id: uid_(), wall: u.username, text: n.text, color: n.color, fromUser: n.fromUser, fromName: n.fromName,
      createdAt: n.createdAt, seenAt: '', done: false, doneAt: '', doneBy: '', groupId: gid, walls: walls.join(','),
      deleted: false, deletedAt: '', deletedBy: '', editedAt: n.editedAt || '', urgent: !!n.urgent, ackAt: '', remindedAt: '' });
    if (u.email) {
      try {
        sendMail_(u.email, me.name + ' added you to a sticky note',
          'Hi ' + u.name + ',\n\n' + me.name + ' added you to a sticky note from ' + n.fromName + ' in the Clinic Hub:\n\n"' + n.text + '"\n\n' +
          'You can see the whole comment conversation and reply. Open the Sticky Notes tab to see it.');
      } catch (e) { console.warn('Note email failed: ' + e); }
    }
  });
  return noteOut_(me);
}

function a_noteAdd_(me, p) {
  var text = str_(p.text).slice(0, 1000);
  if (!text) throw userErr_('Write something on the sticky note.');
  var names = Array.isArray(p.walls) ? p.walls : [p.wall];
  var owners = [], seen = {};
  names.forEach(function (w) {
    var u = findUser_(String(w || '').toLowerCase());
    if (u && u.active && !seen[u.username]) { seen[u.username] = true; owners.push(u); }
  });
  if (!owners.length) throw userErr_('Pick at least one wall to post it on.');
  var color = NOTE_COLORS.indexOf(p.color) >= 0 ? p.color : 'yellow';
  var urgent = !!p.urgent;
  var groupId = owners.length > 1 ? uid_() : '';
  var wallList = owners.map(function (u) { return u.username; }).join(',');
  var now = nowIso_();
  owners.forEach(function (owner) {
    insert_('Notes', { id: uid_(), wall: owner.username, text: text, color: color, fromUser: me.username, fromName: me.name,
      createdAt: now, seenAt: owner.username === me.username ? now : '', done: false, doneAt: '', doneBy: '',
      groupId: groupId, walls: groupId ? wallList : '', deleted: false, deletedAt: '', deletedBy: '', editedAt: '', authorFlag: false,
      urgent: urgent, ackAt: (urgent && owner.username === me.username) ? now : '', remindedAt: '' });
    if (owner.username !== me.username && owner.email) {
      var others = owners.filter(function (o) { return o.username !== owner.username; }).map(function (o) { return o.name; });
      try {
        sendMail_(owner.email, (urgent ? '🚨 URGENT sticky note from ' : 'New sticky note from ') + me.name,
          'Hi ' + owner.name + ',\n\n' + (urgent ? 'THIS IS MARKED URGENT. Please look at it as soon as you can.\n\n' : '') + me.name + ' left a sticky note on your wall in the Clinic Hub' +
          (others.length ? ' (also posted to ' + others.join(', ') + ')' : '') + ':\n\n"' + text + '"\n\n' +
          'Open the Sticky Notes tab to see it, comment on it, or mark it done.');
      } catch (e) { console.warn('Note email failed: ' + e); }
    }
  });
  return noteOut_(me);
}

function a_noteEdit_(me, p) {
  var n = mustSeeNote_(me, p.id);
  noteLocked_(me, n);
  if (n.fromUser !== me.username) throw userErr_('Only the person who wrote this note can add to it. You can add a comment instead.');
  var text = str_(p.text).slice(0, 1000);
  if (!text) throw userErr_('Write what you want to add.');
  var now = nowIso_();
  insert_('NoteComments', { id: uid_(), noteKey: noteKey_(n), text: text, byUser: me.username, byName: me.name, at: now, kind: 'addition' });
  noteGroup_(n).forEach(function (x) {
    update_('Notes', x.id, { editedAt: now, seenAt: x.wall === me.username ? x.seenAt : '', firstSeenAt: x.firstSeenAt || x.seenAt || '' });
  });
  noteNotify_(me, n, me.name + ' added to a sticky note',
    me.name + ' added to their sticky note.\n\nOriginal: "' + n.text + '"\n\nAdded: "' + text + '"');
  return noteOut_(me);
}

function a_noteComment_(me, p) {
  var n = mustSeeNote_(me, p.id);
  noteLocked_(me, n);
  var text = str_(p.text).slice(0, 500);
  var img = /^[a-f0-9]{32}$/.test(String(p.img || '')) ? String(p.img) : '';
  if (!text && !img) throw userErr_('Write a comment or add a picture first.');
  insert_('NoteComments', { id: uid_(), noteKey: noteKey_(n), text: text, byUser: me.username, byName: me.name, at: nowIso_(), kind: 'comment', img: img });
  // flag it as new again for the other walls
  noteGroup_(n).forEach(function (x) { if (x.wall !== me.username) update_('Notes', x.id, { seenAt: '', firstSeenAt: x.firstSeenAt || x.seenAt || '' }); });
  // and for the person who wrote the note (when it isn't on their own wall)
  var group = noteGroup_(n);
  var authorOnWall = group.some(function (x) { return x.wall === n.fromUser; });
  var flagAuthor = n.fromUser !== me.username && !authorOnWall;
  group.forEach(function (x) { update_('Notes', x.id, { authorFlag: flagAuthor }); });
  noteNotify_(me, n, me.name + ' commented on a sticky note',
    me.name + ' commented on the sticky note:\n\n"' + n.text + '"\n\nComment: ' + (text ? '"' + text + '"' : '') + (img ? (text ? ' ' : '') + '[sent a picture — open the hub to see it]' : ''));
  return noteOut_(me);
}

function noteCanClose_(me, n) {
  return me.role === 'admin' || n.fromUser === me.username || noteGroup_(n).some(function (x) { return x.wall === me.username; });
}
function a_noteDone_(me, p) {
  var n = mustSeeNote_(me, p.id);
  if (p.done === false) {
    if (me.role !== 'admin') throw userErr_('Only an admin can reopen a note from the archive.');
    noteGroup_(n).forEach(function (x) { update_('Notes', x.id, { done: false, doneAt: '', doneBy: '', deleted: false, deletedAt: '', deletedBy: '' }); });
    return noteOut_(me);
  }
  // Done only ever finishes MY part: my copy comes off my wall, and if I wrote it, it leaves my
  // "Notes I left" list. Everyone else keeps it until they press Done themselves.
  var at = nowIso_();
  var group = noteGroup_(n);
  var mineOpen = group.filter(function (x) { return x.wall === me.username && !noteArchived_(x); });
  var isWriter = n.fromUser === me.username;
  if (!mineOpen.length && !isWriter) {
    if (me.role === 'admin') noteLocked_(me, n);
    throw userErr_('This note is not on your wall.');
  }
  mineOpen.forEach(function (x) { update_('Notes', x.id, { done: true, doneAt: at, doneBy: me.name }); });
  if (isWriter) {
    group.forEach(function (x) {
      var h = String(x.hiddenFor || '').split(',').filter(String);
      if (h.indexOf(me.username) < 0) { h.push(me.username); update_('Notes', x.id, { hiddenFor: h.join(',') }); }
    });
  }
  return noteOut_(me);
}
function a_noteDelete_(me, p) {
  var n = find_('Notes', p.id);
  if (!n) return noteOut_(me);
  if (!canSeeNote_(me, n)) throw userErr_('That note was removed. Refresh the page.');
  noteLocked_(me, n);
  var at = nowIso_();
  noteTargets_(me, n, p.scope, 'delete').forEach(function (x) { update_('Notes', x.id, { deleted: true, deletedAt: at, deletedBy: me.name }); });
  return noteOut_(me);
}
/** Admin only: permanently remove an archived note and its comments. */
function a_notePurge_(me, p) {
  var n = find_('Notes', p.id);
  if (n) {
    if (!noteGroup_(n).every(noteArchived_)) throw userErr_('This note is still open on someone\'s wall. It can only be removed once it is done or deleted for everyone.');
    var key = noteKey_(n);
    noteGroup_(n).forEach(function (x) { remove_('Notes', x.id); });
    rows_('NoteComments').filter(function (c) { return c.noteKey === key; }).forEach(function (c) { remove_('NoteComments', c.id); });
  }
  return noteOut_(me);
}
/** "Got it" on an urgent note: stops the popup and the reminder email. */
function a_noteAck_(me, p) {
  var now = nowIso_();
  var ids = Array.isArray(p.ids) ? p.ids : [];
  rows_('Notes').forEach(function (n) {
    if (n.wall === me.username && n.urgent && !n.ackAt && (!ids.length || ids.indexOf(n.id) >= 0)) update_('Notes', n.id, { ackAt: now, seenAt: n.seenAt || now, firstSeenAt: n.firstSeenAt || now });
  });
  return noteOut_(me);
}
/** 30+ minutes and still no "Got it" on an urgent note → one reminder email to them, and a heads-up to the writer. */
function urgentReminders_() {
  var cutoff = new Date(Date.now() - 30 * 60000).toISOString();
  rows_('Notes').forEach(function (n) {
    if (!n.urgent || n.ackAt || n.remindedAt || n.done || n.deleted || String(n.createdAt) > cutoff) return;
    update_('Notes', n.id, { remindedAt: nowIso_() });
    var u = findUser_(n.wall), from = findUser_(n.fromUser);
    if (u && u.active && u.email) {
      try { sendMail_(u.email, '🚨 REMINDER: urgent sticky note from ' + n.fromName,
        'Hi ' + u.name + ',\n\n' + n.fromName + ' left you an URGENT sticky note and it has not been looked at yet:\n\n"' + n.text + '"\n\n' +
        'Please open the Sticky Notes tab in the Clinic Hub and press "Got it".'); } catch (e) { console.warn(e); }
    }
    if (from && from.email && from.username !== n.wall) {
      try { sendMail_(from.email, 'Heads up: ' + (u ? u.name : n.wall) + ' has not seen your urgent note yet',
        'Hi ' + from.name + ',\n\n' + (u ? u.name : n.wall) + ' has not opened your urgent sticky note yet (sent ' + n.createdAt.slice(11, 16) + ' UTC):\n\n"' + n.text + '"\n\n' +
        'They were sent a reminder. You may want to find them in person.'); } catch (e) { console.warn(e); }
    }
  });
}

function a_noteSeen_(me, p) {
  var now = nowIso_();
  if (p && p.view === 'sent') {
    rows_('Notes').forEach(function (n) { if (n.fromUser === me.username && n.authorFlag) update_('Notes', n.id, { authorFlag: false }); });
    return noteOut_(me);
  }
  rows_('Notes').forEach(function (n) { if (n.wall === me.username && !n.seenAt) update_('Notes', n.id, { seenAt: now, firstSeenAt: n.firstSeenAt || now }); });
  return noteOut_(me);
}

/* =====================================================================
   CALENDAR
   - Anyone can add days off, drug rep lunches, meetings, etc.
   - Only the person who added an entry (or an admin) can change or delete it.
   ===================================================================== */
var EVENT_KINDS = ['off', 'rep', 'meeting', 'other'];
function eventsOut_() { return { events: clean_(rows_('Events')), calLog: calLog_().items }; }
/* "What changed this month" — starts fresh every month, nothing is kept */
function calMonthNow_() { return Utilities.formatDate(new Date(), tz_(), 'yyyy-MM-dd').slice(0, 7); }
function calLog_() {
  var props = PropertiesService.getScriptProperties(), m = calMonthNow_(), log;
  try { log = JSON.parse(props.getProperty('cal_log') || 'null'); } catch (e) { log = null; }
  if (!log || log.month !== m) { log = { month: m, items: [] }; props.setProperty('cal_log', JSON.stringify(log)); }
  return log;
}
function calLogAdd_(me, action, ev) {
  var log = calLog_();
  log.items.unshift({ at: nowIso_(), by: me.name, byUser: me.username, action: action, kind: ev.kind, date: ev.date, endDate: ev.endDate || '',
                      title: ev.title || '', owner: ev.byName || me.name });
  log.items = log.items.slice(0, 300);
  PropertiesService.getScriptProperties().setProperty('cal_log', JSON.stringify(log));
}
/* each person's calendar color — only admins can set them */
var CAL_COLORS = ['ngreen', 'nblue', 'npink', 'norange', 'npurple', 'nyellow', 'nred', 'nlime', 'green', 'blue', 'pink', 'yellow'];
function calColors_() {
  try { return JSON.parse(PropertiesService.getScriptProperties().getProperty('cal_colors') || '{}') || {}; } catch (e) { return {}; }
}
function a_calColor_(me, p) {
  var who = String(p.user || me.username).toLowerCase();
  if (!findUser_(who)) throw userErr_('That account was not found.');
  if (CAL_COLORS.indexOf(p.color) < 0) throw userErr_('Pick one of the colors.');
  var map = calColors_(); map[who] = p.color;
  PropertiesService.getScriptProperties().setProperty('cal_colors', JSON.stringify(map));
  return { calColors: map };
}
function isYmd_(s) { return /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')); }
/** Staff can't put anything on the calendar 3 days or less ahead (e.g. on the 20th, the 23rd is too soon). Admins can. */
var CAL_MIN_NOTICE_DAYS = 4;
var CAL_SHORT_NOTICE = 'This is short notice. Anything 3 days out or less must be asked off in person — it can\'t be added to the calendar.';
function daysFromToday_(ymd) {
  var t = ymd_(new Date()), a = ymd.split('-'), b = t.split('-');
  return Math.round((Date.UTC(+a[0], a[1] - 1, +a[2]) - Date.UTC(+b[0], b[1] - 1, +b[2])) / 864e5);
}
function a_eventSave_(me, p) {
  var kind = EVENT_KINDS.indexOf(p.kind) >= 0 ? p.kind : 'other';
  var date = str_(p.date), endDate = str_(p.endDate);
  if (!isYmd_(date)) throw userErr_('Pick a date.');
  if (endDate && !isYmd_(endDate)) endDate = '';
  if (endDate && endDate < date) throw userErr_('The "through" date is before the start date.');
  if (endDate === date) endDate = '';
  var title = str_(p.title).slice(0, 120);
  if (!title && kind !== 'off') throw userErr_(kind === 'rep' ? 'Enter the rep or company name.' : 'Enter what it is.');
  var fields = { date: date, endDate: endDate, kind: kind, title: title, time: str_(p.time).slice(0, 40), notes: str_(p.notes).slice(0, 500), updatedAt: nowIso_() };
  var old = p.id ? find_('Events', p.id) : null;
  if (me.role !== 'admin' && (!old || old.date !== date) && daysFromToday_(date) < CAL_MIN_NOTICE_DAYS) throw userErr_(CAL_SHORT_NOTICE);
  if (p.id) {
    var ev = find_('Events', p.id);
    if (!ev) throw userErr_('That calendar entry was removed. Refresh the page.');
    if (ev.byUser !== me.username && me.role !== 'admin') throw userErr_('Only ' + ev.byName + ' (or an admin) can change this entry.');
    update_('Events', ev.id, fields);
    calLogAdd_(me, 'changed', merge_(ev, fields));
  } else {
    fields.id = uid_(); fields.byUser = me.username; fields.byName = me.name; fields.createdAt = nowIso_();
    insert_('Events', fields);
    calLogAdd_(me, 'added', fields);
  }
  return eventsOut_();
}
function a_eventDelete_(me, p) {
  var ev = find_('Events', p.id);
  if (!ev) return eventsOut_();
  if (ev.byUser !== me.username && me.role !== 'admin') throw userErr_('Only ' + ev.byName + ' (or an admin) can delete this entry.');
  remove_('Events', ev.id);
  calLogAdd_(me, 'deleted', ev);
  return eventsOut_();
}

/* =====================================================================
   CLIA QC LOG
   ===================================================================== */

function a_qcAdd_(me, p) {
  var test = str_(p.test), lot = str_(p.lot);
  if (!test) throw userErr_('Please enter the test / kit name.');
  if (!lot) throw userErr_('Please enter the lot number.');
  var ok = ['Pass', 'Fail', 'N/A'];
  var pos = ok.indexOf(p.posControl) >= 0 ? p.posControl : '';
  var neg = ok.indexOf(p.negControl) >= 0 ? p.negControl : '';
  if (!pos || !neg) throw userErr_('Pick a result for both the positive and negative control.');
  var result = (pos === 'Fail' || neg === 'Fail') ? 'Fail' : 'Pass';
  var rec = {
    id: uid_(), loggedAt: nowIso_(), test: test, lot: lot, expiration: str_(p.expiration),
    reason: str_(p.reason) || 'New box opened', posControl: pos, negControl: neg, result: result,
    byName: me.name, by: me.username, notes: str_(p.notes), voided: false, voidReason: '', voidedBy: ''
  };
  insert_('QC', rec);
  if (result === 'Fail') {
    try {
      sendMail_(settings_().notifyEmail, 'QC FAILED: ' + test + ' (lot ' + lot + ')',
        'A QC check was logged as FAILED. Do not report patient results on this lot until it is resolved.\n\n' +
        'Test: ' + test + '\nLot: ' + lot + '\nExpiration: ' + (rec.expiration || '—') +
        '\nPositive control: ' + pos + '\nNegative control: ' + neg +
        '\nReason: ' + rec.reason + '\nBy: ' + me.name + '\nWhen: ' + prettyNow_() +
        (rec.notes ? '\nNotes: ' + rec.notes : ''));
    } catch (e) { console.warn('QC email failed: ' + e); }
  }
  return { qc: clean_(rows_('QC')) };
}

function a_qcVoid_(me, p) {
  var r = find_('QC', p.id);
  if (!r) throw userErr_('Entry not found.');
  var reason = str_(p.reason);
  if (reason.length < 3) throw userErr_('Please give a reason for voiding this entry.');
  update_('QC', r.id, { voided: true, voidReason: reason, voidedBy: me.name + ' · ' + prettyNow_() });
  return { qc: clean_(rows_('QC')) };
}

function a_qcDelete_(me, p) {
  var r = find_('QC', p.id);
  if (!r) throw userErr_('Entry not found.');
  var ageDays = (Date.now() - new Date(r.loggedAt).getTime()) / 864e5;
  if (ageDays < CONFIG.QC_RETENTION_DAYS) throw userErr_('QC records must be kept at least 2 years. You can void it instead.');
  remove_('QC', r.id);
  return { qc: clean_(rows_('QC')) };
}

/* =====================================================================
   ADMIN
   ===================================================================== */

function a_userAdd_(me, p) {
  var u = createUser_(p, null);
  var emailed = false;
  if (u && u.email) {
    try {
      var url = appUrl_();
      sendMail_(u.email, 'Your Aligned Clinic Hub account',
        'Hi ' + u.name + ',\n\n' + me.name + ' set up your Aligned Clinic Hub account.\n\n' +
        'Website: ' + (url || '(ask Jacob for the link)') + '\n' +
        'Username: ' + u.username + '\n' +
        'Password: ' + me.name + ' will give you your temporary password.\n\n' +
        'After you sign in, click the "Password" button at the top to change your password. ' +
        'Bookmark the website or add it to your phone\'s home screen.\n\n' +
        'Cleaning rule: ' + CLEANING_RULE + '\n\nThank you!');
      emailed = true;
    } catch (e) { console.warn('Welcome email failed: ' + e); }
  }
  return { users: allUsersAdmin_(), emailed: emailed };
}

function a_userUpdate_(me, p) {
  var u = findUser_(String(p.username || '').toLowerCase());
  if (!u) throw userErr_('Account not found.');
  var role = p.role === 'admin' ? 'admin' : 'staff';
  if (u.role === 'admin' && role !== 'admin' && adminCount_() <= 1) throw userErr_('You need at least one admin.');
  update_('Users', u.username, { name: str_(p.name) || u.name, email: str_(p.email), role: role });
  return { users: allUsersAdmin_() };
}

function a_userResetPw_(me, p) {
  var u = findUser_(String(p.username || '').toLowerCase());
  if (!u) throw userErr_('Account not found.');
  var pw = String(p.password || '');
  if (pw.length < 6) throw userErr_('Password must be at least 6 characters.');
  var salt = uid_() + uid_();
  update_('Users', u.username, { salt: salt, hash: hash_(salt, pw) });
  return { users: allUsersAdmin_() };
}

function a_userDelete_(me, p) {
  var u = findUser_(String(p.username || '').toLowerCase());
  if (!u) throw userErr_('Account not found.');
  if (u.username === me.username) throw userErr_("You can't delete your own account.");
  if (u.role === 'admin' && adminCount_() <= 1) throw userErr_('You need at least one admin.');
  remove_('Users', u.username);
  return { users: allUsersAdmin_(), schedule: settings_().schedule };
}

function a_settingsSave_(me, p) {
  var s = settings_();
  if (p.notifyEmail !== undefined) {
    var em = str_(p.notifyEmail);
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(em)) throw userErr_('Please enter a valid alert email.');
    s.notifyEmail = em;
  }
  if (p.morningHour !== undefined || p.checkHour !== undefined) {
    var mh = Math.round(parseFloat(p.morningHour) * 2) / 2, ch = Math.round(parseFloat(p.checkHour) * 2) / 2;
    if (!(mh >= 0 && mh <= 23 && ch >= 0 && ch <= 23 && mh < ch)) throw userErr_('The reminder time must be before the "not done" check time.');
    s.morningHour = mh; s.checkHour = ch;
  }
  if (p.schedule) {
    DAYS.forEach(function (d) {
      var src = p.schedule[d] || {};
      var srcWho = (src.who && typeof src.who === 'object') ? src.who : {};
      var seen = {};
      var tasks = (Array.isArray(src.tasks) ? src.tasks : []).map(str_).filter(function (t) {
        if (!t || seen[t.toLowerCase()]) return false; seen[t.toLowerCase()] = true; return true;
      }).slice(0, 50);
      var who = {};
      tasks.forEach(function (t) { var n = str_(srcWho[t]).slice(0, 40); if (n) who[t] = n; });
      s.schedule[d] = { tasks: tasks, who: who };
    });
  }
  if (p.rotateWeekly !== undefined) s.rotateWeekly = !!p.rotateWeekly;
  if (p.startDate !== undefined) {
    var sd = String(p.startDate || '');
    if (sd && !/^\d{4}-\d{2}-\d{2}$/.test(sd)) throw userErr_('Pick a valid start date.');
    s.startDate = sd;
  }
  if (p.qcTests) {
    s.qcTests = (Array.isArray(p.qcTests) ? p.qcTests : []).map(str_).filter(Boolean).slice(0, 60);
  }
  saveSettings_(s);
  return {
    schedule: s.schedule, weekSchedule: weekSchedule_(s, weekInfo_()), rotateWeekly: s.rotateWeekly !== false, qcTests: s.qcTests,
    settings: { notifyEmail: s.notifyEmail, morningHour: s.morningHour, checkHour: s.checkHour, startDate: s.startDate }, startDate: s.startDate
  };
}

function a_dayClosed_(me, p) {
  var s = settings_();
  var date = String(p.date || weekInfo_().today);
  s.closedDates = s.closedDates.filter(function (d) { return d !== date; });
  if (p.closed) s.closedDates.push(date);
  saveSettings_(s);
  return { closedDates: s.closedDates };
}

function a_testEmail_(me) {
  var s = settings_();
  sendMail_(s.notifyEmail, 'Clinic Hub test email', 'This is a test from the Aligned Clinic Hub. Emails are working.');
  return { sentTo: s.notifyEmail, quotaLeft: MailApp.getRemainingDailyQuota() };
}

/** One-time import from the old Aligned Inventory Apps Script app (link or pasted JSON). */
function a_importOld_(me, p) {
  var data;
  if (str_(p.json)) {
    try { data = JSON.parse(p.json); } catch (e) { throw userErr_('That text is not valid JSON.'); }
    if (data && data.data) data = data.data;
  } else {
    var url = str_(p.url).split('?')[0];
    if (!/^https:\/\/script\.google\.com\/(a\/[^\/]+\/)?macros\/s\/[\w-]+\/exec$/.test(url)) {
      throw userErr_('Paste the old app link. It starts with https://script.google.com/macros/s/ and ends with /exec');
    }
    var res = UrlFetchApp.fetch(url + '?api=load&token=' + encodeURIComponent(CONFIG.OLD_INVENTORY_TOKEN),
      { muteHttpExceptions: true, followRedirects: true });
    var body;
    try { body = JSON.parse(res.getContentText()); } catch (e) { throw userErr_('Could not read the old app. Check the link.'); }
    if (!body.ok) throw userErr_('The old app said: ' + (body.error || 'error'));
    data = body.data;
  }
  if (!data || !Array.isArray(data.items)) throw userErr_('That does not look like Aligned Inventory data.');
  if (rows_('Items').length && !p.force) throw userErr_('Supplies already has items. Tick "Import anyway" to add on top.');

  var idMap = {};
  var items = data.items.map(function (i) {
    var id = uid_(); idMap[String(i.id)] = id;
    return {
      id: id, name: str_(i.name) || 'Item', category: str_(i.category) || 'General', owner: owner_(i.owner),
      qty: Math.max(0, parseInt(i.qty, 10) || 0), price: round2_(Number(i.price) || 0),
      reorderAt: (i.reorderAt === null || i.reorderAt === undefined || i.reorderAt === '') ? null : Number(i.reorderAt),
      notes: str_(i.notes), paid: !!i.paid, paidDate: toIso_(i.paidDate), createdAt: nowIso_()
    };
  });

  var byId = {};
  (data.orders || []).forEach(function (o) { if (o && o.id != null) byId[String(o.id)] = o; });
  (data.orderHistory || []).forEach(function (h) {
    if (!h || h.id == null) return;
    var cur = byId[String(h.id)];
    if (cur) {
      if (!cur.orderedDate) cur.orderedDate = h.orderedDate;
      if (!cur.receivedDate) cur.receivedDate = h.receivedDate;
      if (cur.price == null) cur.price = h.price;
    } else {
      byId[String(h.id)] = {
        id: h.id, itemId: null, name: h.name, qty: h.qty, price: h.price, assignTo: h.assignTo,
        by: h.by, note: h.note, date: h.requestedDate, orderedDate: h.orderedDate,
        receivedDate: h.receivedDate, status: h.status
      };
    }
  });
  var orders = Object.keys(byId).map(function (k) {
    var o = byId[k];
    var st = ['needs', 'ordered', 'received'].indexOf(o.status) >= 0 ? o.status : 'needs';
    return {
      id: uid_(), itemId: (o.itemId != null && idMap[String(o.itemId)]) || '', name: str_(o.name) || 'Item',
      qty: Math.max(1, parseInt(o.qty, 10) || 1),
      price: (o.price === null || o.price === undefined || o.price === '') ? null : round2_(Number(o.price)),
      assignTo: (o.assignTo === 'Split' ? 'Split' : owner_(o.assignTo)), by: str_(o.by), note: str_(o.note),
      status: st, requestedAt: toIso_(o.date), orderedAt: toIso_(o.orderedDate), receivedAt: toIso_(o.receivedDate)
    };
  });

  insertMany_('Items', items);
  insertMany_('Orders', orders);
  var out = supplies_();
  out.imported = { items: items.length, orders: orders.length };
  return out;
}

/* =====================================================================
   ACCOUNTS / SESSIONS
   ===================================================================== */

function createUser_(f, roleOverride) {
  var username = String(f.username || '').trim().toLowerCase();
  if (!/^[a-z0-9._-]{2,30}$/.test(username)) throw userErr_('Username: 2–30 letters or numbers, no spaces.');
  if (findUser_(username)) throw userErr_('That username is already taken.');
  var pw = String(f.password || '');
  if (pw.length < 6) throw userErr_('Password must be at least 6 characters.');
  var email = str_(f.email);
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw userErr_('That email does not look right.');
  var salt = uid_() + uid_();
  var u = {
    username: username, name: str_(f.name) || username, email: email,
    role: roleOverride || (f.role === 'admin' ? 'admin' : 'staff'),
    salt: salt, hash: hash_(salt, pw), active: true, createdAt: nowIso_()
  };
  insert_('Users', u);
  return u;
}

function findUser_(username) { return find_('Users', String(username || '').toLowerCase()); }
/** Match a schedule name ("Dianne") to an active account: username, full name, or first name. */
function personUser_(label) {
  var k = String(label || '').trim().toLowerCase();
  if (!k) return null;
  var users = rows_('Users').filter(function (u) { return u.active; });
  var nm = function (u) { return String(u.name || '').trim().toLowerCase(); };
  return users.filter(function (u) { return u.username === k; })[0] ||
    users.filter(function (u) { return nm(u) === k; })[0] ||
    users.filter(function (u) { return nm(u).split(/\s+/)[0] === k; })[0] || null;
}
function isTeamLabel_(n) { return /^(team|both)$/i.test(String(n || '').trim()); }
/** Monday-to-Monday weeks between the cleaning start and this date. */
function weekIndex_(s, date) {
  var base = s.startDate || CLEANING_START;
  var mon = function (ymd) { var d = new Date(ymd + 'T12:00:00Z'); var dow = (d.getUTCDay() + 6) % 7; return d.getTime() - dow * 864e5; };
  return Math.round((mon(date) - mon(base)) / (7 * 864e5));
}
/** The schedule for a given day/date, with jobs swapped on alternate weeks. */
function dayFor_(s, dayKey, date, raw) {
  var base = s.schedule[dayKey] || { tasks: [], who: {} };
  var who = {}; Object.keys(base.who || {}).forEach(function (k) { who[k] = base.who[k]; });
  var odd = ((weekIndex_(s, date) % 2) + 2) % 2 === 1;
  if (s.rotateWeekly !== false && odd) {
    var ts = base.tasks.filter(function (t) { return who[t] && !isTeamLabel_(who[t]); });
    var names = ts.map(function (t) { return who[t]; });
    if (names.length > 1) ts.forEach(function (t, i) { who[t] = names[(i + 1) % names.length]; });
  }
  var swaps = {}, rawWho = {};
  Object.keys(who).forEach(function (k) { rawWho[k] = who[k]; });
  if (!raw) {
    rows_('Swaps').forEach(function (w) {
      if (w.date !== date || base.tasks.indexOf(w.task) < 0) return;
      who[w.task] = w.toName;
      swaps[w.task] = { fromName: w.fromName, toName: w.toName, origDate: w.origDate, kind: w.coverId === 'manual' ? 'manual' : 'payback' };
    });
  }
  return { tasks: base.tasks.slice(), who: who, rawWho: rawWho, weekB: odd, swaps: swaps };
}
function addDaysYmd_(ymd, n) {
  var d = new Date(ymd + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
/** 'Mon'…'Fri' for a yyyy-mm-dd date, or null on weekends. */
function dayKeyOf_(ymd) {
  var dow = (new Date(ymd + 'T12:00:00Z').getUTCDay() + 6) % 7;
  return dow < 5 ? DAYS[dow] : null;
}
/** Past cleaning tasks (before `today`) that never got both sign-offs. They carry over until done. */
var CARRY_LOOKBACK_DAYS = 42;
function carryOver_(s, today) {
  var out = [];
  var from = addDaysYmd_(today, -CARRY_LOOKBACK_DAYS);
  if (s.startDate && from < s.startDate) from = s.startDate;
  for (var d = from; d < today; d = addDaysYmd_(d, 1)) {
    var key = dayKeyOf_(d);
    if (!key || s.closedDates.indexOf(d) >= 0) continue;
    var dd = dayFor_(s, key, d);
    dd.tasks.forEach(function (t) {
      var recs = signoffs_(d, t);
      if (recs.length >= SIGNOFFS_NEEDED) return;
      var labels = assigneesOf_(dd, t);
      out.push({ date: d, day: key, task: t, who: dd.who[t] || '', team: isTeamLabel_(dd.who[t]),
                 people: labels.map(displayName_), users: labels.map(function (l) { var u = personUser_(l); return u ? u.username : ''; }),
                 recs: clean_(recs) });
    });
  }
  return out;
}
/**
 * Pay-back: when someone covers a task that was another person's, the person they covered for
 * takes the coverer's next turn at that same task.
 */
function makePayback_(s, me, task, owedLabel, origDate, coverId, today) {
  for (var i = 1; i <= 70; i++) {
    var d = addDaysYmd_(today, i);
    var key = dayKeyOf_(d);
    if (!key || s.closedDates.indexOf(d) >= 0) continue;
    var dd = dayFor_(s, key, d);
    if (dd.tasks.indexOf(task) < 0 || dd.swaps[task]) continue;
    var lbl = dd.who[task];
    if (!lbl || isTeamLabel_(lbl)) continue;
    var u = personUser_(lbl);
    if (!u || u.username !== me.username) continue;
    var sw = { id: uid_(), date: d, task: task, fromName: me.name, toName: displayName_(owedLabel), coverId: coverId, origDate: origDate, createdAt: nowIso_() };
    insert_('Swaps', sw);
    return sw;
  }
  return null;
}
function weekSchedule_(s, week) {
  var o = {}; DAYS.forEach(function (d) { o[d] = dayFor_(s, d, week.dates[d]); }); return o;
}
/** People labels responsible for a task ("Team" = everyone else on that day). */
function assigneesOf_(d, task) {
  var n = str_((d.who || {})[task]);
  if (!n) return [];
  if (!isTeamLabel_(n)) return [n];
  return dayPeople_(d);
}
function displayName_(label) { var u = personUser_(label); return u ? u.name : label; }
function defaultSchedule_() {
  var o = {};
  DAYS.forEach(function (d) {
    var who = {};
    var list = DEFAULT_SCHEDULE[d] || [];
    list.forEach(function (p) { who[p[1]] = p[0]; });
    o[d] = { tasks: list.map(function (p) { return p[1]; }), who: who };
  });
  return o;
}
function adminCount_() { return rows_('Users').filter(function (u) { return u.role === 'admin'; }).length; }
function allUsersAdmin_() { return rows_('Users').map(function (u) { return pubUser_(u, true); }); }
function pubUser_(u, withEmail) {
  var o = { username: u.username, name: u.name, role: u.role };
  if (withEmail) o.email = u.email;
  return o;
}

function hash_(salt, pw) {
  var v = salt + '|' + pw;
  for (var i = 0; i < 300; i++) {
    v = Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, v + salt, Utilities.Charset.UTF_8));
  }
  return v;
}

function newSession_(username) {
  var token = uid_() + uid_() + uid_();
  PropertiesService.getScriptProperties().setProperty('sess_' + token,
    JSON.stringify({ u: username, exp: Date.now() + CONFIG.SESSION_DAYS * 864e5 }));
  return token;
}

function sessionUser_(token) {
  if (!token || !/^[a-f0-9]{20,}$/.test(String(token))) throw authErr_();
  var props = PropertiesService.getScriptProperties();
  var raw = props.getProperty('sess_' + token);
  if (!raw) throw authErr_();
  var s;
  try { s = JSON.parse(raw); } catch (e) { throw authErr_(); }
  if (!s || s.exp < Date.now()) { props.deleteProperty('sess_' + token); throw authErr_(); }
  var u = findUser_(s.u);
  if (!u || !u.active) throw authErr_();
  return u;
}

function pruneSessions_() {
  var props = PropertiesService.getScriptProperties();
  var all = props.getProperties();
  var now = Date.now();
  Object.keys(all).forEach(function (k) {
    if (k.indexOf('sess_') !== 0) return;
    try { if (JSON.parse(all[k]).exp < now) props.deleteProperty(k); } catch (e) { props.deleteProperty(k); }
  });
}

/* =====================================================================
   SETTINGS
   ===================================================================== */

function defaultSettings_() {
  return {
    notifyEmail: CONFIG.NOTIFY_EMAIL, morningHour: 8.5, checkHour: 17, startDate: CLEANING_START, settingsVersion: SETTINGS_VERSION,
    schedule: defaultSchedule_(), scheduleVersion: SCHEDULE_VERSION,
    closedDates: [], qcTests: DEFAULT_QC_TESTS.slice()
  };
}

function settings_() {
  var s = defaultSettings_();
  var raw = PropertiesService.getScriptProperties().getProperty('settings_v1');
  var stored = {};
  if (raw) {
    try { stored = JSON.parse(raw) || {}; Object.keys(stored).forEach(function (k) { s[k] = stored[k]; }); } catch (e) { stored = {}; }
  }
  if (!(stored.settingsVersion >= SETTINGS_VERSION)) {
    s.morningHour = 8.5; s.checkHour = 17; s.startDate = CLEANING_START; s.settingsVersion = SETTINGS_VERSION;
  }
  if (!stored.schedule || !(stored.scheduleVersion >= SCHEDULE_VERSION)) {
    s.schedule = defaultSchedule_();
    s.scheduleVersion = SCHEDULE_VERSION;
  }
  DAYS.forEach(function (d) {
    if (!s.schedule[d]) s.schedule[d] = { tasks: [], who: {} };
    if (!Array.isArray(s.schedule[d].tasks)) s.schedule[d].tasks = [];
    if (!s.schedule[d].who || typeof s.schedule[d].who !== 'object') s.schedule[d].who = {};
  });
  if (!Array.isArray(s.closedDates)) s.closedDates = [];
  if (!Array.isArray(s.qcTests)) s.qcTests = DEFAULT_QC_TESTS.slice();
  return s;
}

function saveSettings_(s) {
  s.closedDates = (s.closedDates || []).slice(-60);
  PropertiesService.getScriptProperties().setProperty('settings_v1', JSON.stringify(s));
}

/* =====================================================================
   SMALL HELPERS
   ===================================================================== */

function guard_(fn) {
  try {
    return { ok: true, data: fn() };
  } catch (e) {
    if (!e.userMsg) console.error(e && e.stack ? e.stack : e);
    return { ok: false, error: e.code || 'error', message: e.userMsg || ('Something went wrong: ' + (e && e.message ? e.message : e)) };
  }
}
function userErr_(msg) { var e = new Error(msg); e.userMsg = msg; return e; }
function authErr_() { var e = userErr_('Please sign in again.'); e.code = 'auth'; return e; }

function withLock_(fn) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) throw userErr_('The system is busy. Please try again.');
  try { return fn(); } finally { lock.releaseLock(); }
}

function sendMail_(to, subject, body) {
  if (!to) return;
  var url = appUrl_();
  MailApp.sendEmail({
    to: to, subject: subject, name: CONFIG.APP_NAME,
    body: body + '\n\n— ' + CONFIG.APP_NAME + ' (automatic message)' + (url ? '\n' + url : '')
  });
}

function appUrl_() { try { return ScriptApp.getService().getUrl() || ''; } catch (e) { return ''; } }
function tz_() { return Session.getScriptTimeZone() || 'America/Chicago'; }
function ymd_(d) { return Utilities.formatDate(d, tz_(), 'yyyy-MM-dd'); }
function nowIso_() { return new Date().toISOString(); }
function prettyNow_() { return Utilities.formatDate(new Date(), tz_(), 'EEE MMM d, yyyy h:mm a'); }
function prettyDate_(ymd) {
  var p = String(ymd).split('-');
  return Number(p[1]) + '/' + Number(p[2]) + '/' + p[0];
}
function uid_() { return Utilities.getUuid().replace(/-/g, '').slice(0, 12); }
function str_(v) { return v === null || v === undefined ? '' : String(v).trim().slice(0, 500); }
function round2_(n) { return Math.round(n * 100) / 100; }
function merge_(a, b) { var o = {}, k; for (k in a) o[k] = a[k]; for (k in b) o[k] = b[k]; return o; }
function toIso_(s) {
  if (!s) return '';
  var d = new Date(s);
  if (isNaN(d.getTime())) return '';
  if (!/T\d/.test(String(s))) d.setHours(12, 0, 0, 0);
  return d.toISOString();
}

function weekInfo_() {
  var now = new Date();
  var tz = tz_();
  var dow = Number(Utilities.formatDate(now, tz, 'u'));
  var dates = {};
  for (var i = 0; i < 5; i++) {
    dates[DAYS[i]] = Utilities.formatDate(new Date(now.getTime() + (i - (dow - 1)) * 864e5), tz, 'yyyy-MM-dd');
  }
  return { today: ymd_(now), todayKey: dow <= 5 ? DAYS[dow - 1] : null, dates: dates };
}

/* =====================================================================
   DATA STORE — Cloudflare D1. All tables are loaded at the start of a
   request, the clinic logic works on them in memory, and every change
   is written back in one batch at the end.
   ===================================================================== */

function rows_(name) {
  if (!REQ.tables[name]) REQ.tables[name] = [];
  return REQ.tables[name];
}

function keyOf_(name) { return KEYS[name] || 'id'; }

function find_(name, id) {
  if (id === null || id === undefined || id === '') return null;
  const key = keyOf_(name);
  return rows_(name).filter(function (r) { return r[key] === String(id); })[0] || null;
}

function insertMany_(name, list) {
  if (!list.length) return;
  const cols = TABLES[name];
  list.forEach(function (o) {
    const enc = cols.map(function (c) { return toCell_(c, o[c]); });
    const dec = {};
    cols.forEach(function (c, j) { dec[c] = fromCell_(c, enc[j]); });
    rows_(name).push(dec);
    REQ.ops.push({ sql: 'INSERT OR REPLACE INTO "' + name + '" (' + cols.map(q_).join(',') + ') VALUES (' + cols.map(function () { return '?'; }).join(',') + ')', args: enc });
  });
}

function insert_(name, obj) { insertMany_(name, [obj]); }

function update_(name, id, patch) {
  const r = find_(name, id);
  if (!r) return;
  const cols = TABLES[name];
  const key = keyOf_(name);
  Object.keys(patch).forEach(function (k) { r[k] = fromCell_(k, toCell_(k, patch[k])); });
  const setCols = cols.filter(function (c) { return c !== key; });
  REQ.ops.push({ sql: 'UPDATE "' + name + '" SET ' + setCols.map(function (c) { return q_(c) + '=?'; }).join(',') + ' WHERE ' + q_(key) + '=?',
    args: setCols.map(function (c) { return toCell_(c, r[c]); }).concat([r[key]]) });
}

function remove_(name, id) {
  const r = find_(name, id);
  if (!r) return;
  const key = keyOf_(name);
  const list = rows_(name);
  list.splice(list.indexOf(r), 1);
  REQ.ops.push({ sql: 'DELETE FROM "' + name + '" WHERE ' + q_(key) + '=?', args: [r[key]] });
}

function q_(c) { return '"' + c + '"'; }

function fromCell_(c, v) {
  if (NUM_FIELDS[c]) return (v === '' || v === null || v === undefined) ? null : Number(v);
  if (BOOL_FIELDS[c]) return v === true || String(v).toUpperCase() === 'TRUE';
  return v === null || v === undefined ? '' : String(v);
}

function toCell_(c, v) {
  if (NUM_FIELDS[c]) return (v === null || v === undefined || v === '' || !isFinite(Number(v))) ? '' : String(v);
  if (BOOL_FIELDS[c]) return v ? 'TRUE' : '';
  return v === null || v === undefined ? '' : String(v);
}

function clean_(list) {
  return list.map(function (r) { const o = {}; for (const k in r) o[k] = r[k]; return o; });
}

/* ---------- load / save around each request ---------- */
let schemaReady = false;

async function ensureSchema_(env) {
  if (schemaReady) return;
  const stmts = Object.keys(TABLES).map(function (name) {
    const key = keyOf_(name);
    return env.DB.prepare('CREATE TABLE IF NOT EXISTS "' + name + '" (' +
      TABLES[name].map(function (c) { return q_(c) + ' TEXT' + (c === key ? ' PRIMARY KEY' : ''); }).join(', ') + ')');
  });
  stmts.push(env.DB.prepare('CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT)'));
  stmts.push(env.DB.prepare('CREATE TABLE IF NOT EXISTS EmailLog (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT, too TEXT, subject TEXT, status TEXT)'));
  await env.DB.batch(stmts);
  // add any columns introduced by later versions
  for (const name of Object.keys(TABLES)) {
    const info = await env.DB.prepare('PRAGMA table_info("' + name + '")').all();
    const have = {};
    (info.results || []).forEach(function (r) { have[r.name] = true; });
    for (const c of TABLES[name]) {
      if (!have[c]) await env.DB.prepare('ALTER TABLE "' + name + '" ADD COLUMN ' + q_(c) + ' TEXT').run();
    }
  }
  schemaReady = true;
}

async function loadAll_(env, origin) {
  await ensureSchema_(env);
  REQ.kv = {}; REQ.kvDirty = {}; REQ.tables = {}; REQ.ops = []; REQ.outbox = []; REQ.origin = origin || '';
  const names = Object.keys(TABLES);
  const res = await env.DB.batch(names.map(function (n) { return env.DB.prepare('SELECT * FROM "' + n + '" ORDER BY rowid'); })
    .concat([env.DB.prepare('SELECT k, v FROM kv'), env.DB.prepare('SELECT at, too, subject, status FROM EmailLog ORDER BY id DESC LIMIT 40')]));
  REQ.emailLog = (res[names.length + 1].results || []).map(function (r) { return { at: r.at, to: r.too, subject: r.subject, status: r.status }; });
  names.forEach(function (n, i) {
    REQ.tables[n] = (res[i].results || []).map(function (row) {
      const o = {};
      TABLES[n].forEach(function (c) { o[c] = fromCell_(c, row[c]); });
      return o;
    });
  });
  (res[names.length].results || []).forEach(function (r) { REQ.kv[r.k] = r.v; });
}

async function saveAll_(env) {
  const stmts = REQ.ops.map(function (op) { const s = env.DB.prepare(op.sql); return s.bind.apply(s, op.args); });
  Object.keys(REQ.kvDirty).forEach(function (k) {
    if (Object.prototype.hasOwnProperty.call(REQ.kv, k)) stmts.push(env.DB.prepare('INSERT OR REPLACE INTO kv (k, v) VALUES (?, ?)').bind(k, REQ.kv[k]));
    else stmts.push(env.DB.prepare('DELETE FROM kv WHERE k = ?').bind(k));
  });
  if (stmts.length) await env.DB.batch(stmts);
  REQ.ops = []; REQ.kvDirty = {};
}

/* =====================================================================
   CLOUDFLARE-ONLY ADDITIONS: email via Resend, cron, backup, entry point
   ===================================================================== */

const UrlFetchApp = { fetch: function () { throw userErr_('Import link could not be fetched.'); } };

function emailCfg_() {
  try { return JSON.parse(PropertiesService.getScriptProperties().getProperty('email_cfg') || '{}'); } catch (e) { return {}; }
}

function adminInfo_() {
  const last = PropertiesService.getScriptProperties().getProperty('last_tick');
  const cfg = emailCfg_();
  return {
    triggerOn: !!last && (Date.now() - Number(last)) < 2 * 3600 * 1000,
    lastTick: last ? new Date(Number(last)).toISOString() : '',
    emailOn: !!(cfg.apiKey || (cfg.relayUrl && cfg.relayKey)),
    emailFrom: cfg.from || '',
    emailKeyHint: cfg.apiKey ? '••••' + cfg.apiKey.slice(-4) : '',
    appUrl: appUrl_(),
    emailLog: REQ.emailLog || []
  };
}

function triggerOn_() { return adminInfo_().triggerOn; }

function a_triggersInstall_() { return { triggerOn: triggerOn_() }; }

function a_emailCfgSave_(me, p) {
  const cfg = emailCfg_();
  const key = str_(p.apiKey);
  if (key) {
    if (!/^re_[A-Za-z0-9_]{10,}$/.test(key)) throw userErr_('That does not look like a Resend API key (it starts with re_).');
    cfg.apiKey = key;
  }
  if (p.clearKey) delete cfg.apiKey;
  if (p.from !== undefined) {
    const from = str_(p.from);
    if (from && !/@[^@\s]+\.[^@\s]+>?$/.test(from)) throw userErr_('The "from" address should look like: Clinic Hub <hub@alignedhealthmurray.com>');
    cfg.from = from;
  }
  PropertiesService.getScriptProperties().setProperty('email_cfg', JSON.stringify(cfg));
  return { admin: adminInfo_() };
}

function a_adminInfo_() { return { admin: adminInfo_() }; }

function a_exportAll_() {
  const out = { exportedAt: nowIso_(), settings: settings_(), tables: {} };
  Object.keys(TABLES).forEach(function (n) {
    out.tables[n] = clean_(rows_(n)).map(function (r) { if (n === 'Users') { delete r.salt; delete r.hash; } return r; });
  });
  return out;
}

ACTIONS.emailCfgSave = { fn: a_emailCfgSave_, write: true, admin: true };
ACTIONS.adminInfo = { fn: a_adminInfo_, admin: true };
ACTIONS.exportAll = { fn: a_exportAll_, admin: true };

const PUBLIC_FNS = { appStatus: appStatus, setupAdmin: setupAdmin, login: login, logout: logout, api: api };

/* ---------- one request at a time per worker instance ---------- */
let chain = Promise.resolve();
function serial_(fn) {
  const p = chain.then(fn, fn);
  chain = p.catch(function () {});
  return p;
}

async function runLocked_(env, origin, work) {
  return serial_(async function () {
    await loadAll_(env, origin);
    if (origin && REQ.kv.app_url !== origin) PropertiesService.getScriptProperties().setProperty('app_url', origin);
    const result = work();
    await saveAll_(env);
    return { result: result, mail: REQ.outbox.slice(), cfg: emailCfg_() };
  });
}

async function sendMailBatch_(env, mail, cfg) {
  for (const m of mail) {
    let status = 'not sent: email is not set up yet (Admin > Emails)';
    if (cfg.relayUrl && cfg.relayKey) {
      // Send through Jacob's Google account (Apps Script web app)
      try {
        const res = await fetch(cfg.relayUrl, { method: 'POST', redirect: 'follow', headers: { 'Content-Type': 'text/plain' },
          body: JSON.stringify({ key: cfg.relayKey, to: m.to, subject: m.subject, body: m.body }) });
        const t = await res.text();
        let j = null; try { j = JSON.parse(t); } catch (e) {}
        status = j && j.ok ? 'sent' : 'failed: ' + (j && j.error ? j.error : t).slice(0, 180);
      } catch (e) { status = 'failed: ' + String(e).slice(0, 180); }
    } else if (cfg.apiKey) {
      try {
        const res = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: { 'Authorization': 'Bearer ' + cfg.apiKey, 'Content-Type': 'application/json' },
          body: JSON.stringify({ from: cfg.from || 'Aligned Clinic Hub <onboarding@resend.dev>', to: [m.to], subject: m.subject, text: m.body })
        });
        if (res.ok) status = 'sent';
        else { const t = await res.text(); status = 'failed: ' + t.slice(0, 180); }
      } catch (e) { status = 'failed: ' + String(e).slice(0, 180); }
    }
    try {
      await env.DB.prepare('INSERT INTO EmailLog (at, too, subject, status) VALUES (?, ?, ?, ?)').bind(new Date().toISOString(), m.to, m.subject, status).run();
    } catch (e) { console.warn('email log failed', e); }
  }
}

async function fetchOld_(url) {
  url = String(url || '').trim().split('?')[0];
  if (!/^https:\/\/script\.google\.com\/(a\/[^\/]+\/)?macros\/s\/[\w-]+\/exec$/.test(url)) {
    throw new Error('Paste the old app link. It starts with https://script.google.com/macros/s/ and ends with /exec');
  }
  const res = await fetch(url + '?api=load&token=' + encodeURIComponent(CONFIG.OLD_INVENTORY_TOKEN), { redirect: 'follow' });
  let body;
  try { body = JSON.parse(await res.text()); } catch (e) { throw new Error('Could not read the old app. Check the link.'); }
  if (!body.ok) throw new Error('The old app said: ' + (body.error || 'error'));
  return JSON.stringify(body.data);
}

function json_(obj, status) {
  return new Response(JSON.stringify(obj), { status: status || 200, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
}


/* ---------- pictures in sticky-note comments: stored in their own table, read only when someone opens one ---------- */
const MAX_FILE = 6 * 1024 * 1024;
async function fileAuth_(env, token, needAdmin) {
  if (!token || !/^[a-f0-9]{20,}$/.test(String(token))) return null;
  const s = await env.DB.prepare('SELECT v FROM kv WHERE k = ?').bind('sess_' + token).first();
  if (!s) return null;
  let sess; try { sess = JSON.parse(s.v); } catch (e) { return null; }
  if (!sess || sess.exp < Date.now()) return null;
  const u = await env.DB.prepare('SELECT username, role, active FROM Users WHERE username = ?').bind(sess.u).first();
  if (!u || !/^(true|1)$/i.test(String(u.active))) return null;
  if (needAdmin && u.role !== 'admin') return null;
  return u;
}
async function fileTable_(env) {
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS NoteFiles (fileId TEXT NOT NULL, idx INTEGER NOT NULL, type TEXT, data TEXT, PRIMARY KEY (fileId, idx))').run();
}
async function handleFile_(request, env, path) {
  let body; try { body = await request.json(); } catch (e) { return json_({ ok: false, message: 'Bad request' }, 400); }
  const fileId = String(body.fileId || '');
  if (!/^[a-f0-9]{16,64}$/.test(fileId)) return json_({ ok: false, message: 'Bad file id' }, 400);
  const u = await fileAuth_(env, body.t, path === '/file/del');
  if (!u) return json_({ ok: false, message: 'Please sign in again.', auth: true }, 401);
  await fileTable_(env);
  if (path === '/file/put') {
    const data = String(body.data || '').replace(/^data:[^,]*,/, '');
    if (!data || !/^[A-Za-z0-9+/=]+$/.test(data)) return json_({ ok: false, message: 'The file could not be read.' }, 400);
    if (data.length * 0.75 > MAX_FILE) return json_({ ok: false, message: 'That picture is too big (6 MB max).' }, 400);
    const type = /^image\/(jpeg|png|webp|gif)$/.test(body.type) ? body.type : '';
    if (!type) return json_({ ok: false, message: 'Only pictures can be attached.' }, 400);
    const exists = await env.DB.prepare('SELECT 1 FROM NoteFiles WHERE fileId = ? LIMIT 1').bind(fileId).first();
    if (exists) return json_({ ok: false, message: 'Please try again.' }, 409);   // never overwrite someone else's picture
    const size = 800000, stmts = [];
    for (let i = 0, n = 0; i < data.length; i += size, n++) stmts.push(env.DB.prepare('INSERT INTO NoteFiles (fileId, idx, type, data) VALUES (?, ?, ?, ?)').bind(fileId, n, type, data.slice(i, i + size)));
    await env.DB.batch(stmts);
    return json_({ ok: true });
  }
  if (path === '/file/get') {
    const rs = await env.DB.prepare('SELECT type, data FROM NoteFiles WHERE fileId = ? ORDER BY idx').bind(fileId).all();
    if (!rs.results || !rs.results.length) return json_({ ok: false, message: 'That file was not found.' }, 404);
    const bin = atob(rs.results.map(r => r.data).join(''));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Response(bytes, { headers: { 'content-type': rs.results[0].type || 'application/octet-stream', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
  }
  if (path === '/file/del') {
    await env.DB.prepare('DELETE FROM NoteFiles WHERE fileId = ?').bind(fileId).run();
    return json_({ ok: true });
  }
  return json_({ ok: false, message: 'Not found' }, 404);
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (!env.DB) return new Response('Setup needed: add a D1 database binding named DB to this worker.', { status: 500 });

    if (request.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      return new Response(PAGE_HTML, { headers: {
        'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store',
        'x-frame-options': 'DENY', 'referrer-policy': 'same-origin', 'x-content-type-options': 'nosniff'
      } });
    }

    if (url.pathname === '/api' && request.method === 'POST') {
      let body;
      try { body = await request.json(); } catch (e) { return json_({ ok: false, message: 'Bad request' }, 400); }
      const fn = body && body.fn;
      const args = Array.isArray(body && body.args) ? body.args : [];
      if (!Object.prototype.hasOwnProperty.call(PUBLIC_FNS, fn)) return json_({ ok: false, message: 'Unknown call' }, 400);
      if (fn === 'api' && args[1] === 'importOld' && args[2] && args[2].url && !args[2].json) {
        try { args[2].json = await fetchOld_(args[2].url); } catch (e) { return json_({ ok: false, message: e.message }); }
      }
      try {
        const out = await runLocked_(env, url.origin, function () { return PUBLIC_FNS[fn].apply(null, args); });
        if (out.mail.length) ctx.waitUntil(sendMailBatch_(env, out.mail, out.cfg));
        return json_(out.result);
      } catch (e) {
        console.error(e && e.stack ? e.stack : e);
        return json_({ ok: false, message: 'Something went wrong on the server. Please try again.' }, 500);
      }
    }

    if (request.method === 'POST' && /^\/file\/(put|get|del)$/.test(url.pathname)) {
      try { return await handleFile_(request, env, url.pathname); }
      catch (e) { console.error(e && e.stack ? e.stack : e); return json_({ ok: false, message: 'Could not handle the picture. Please try again.' }, 500); }
    }
    if (url.pathname === '/favicon.ico') return new Response(null, { status: 204 });
    return new Response('Not found', { status: 404 });
  },

  async scheduled(event, env, ctx) {
    const out = await runLocked_(env, env.APP_URL || '', function () {
      PropertiesService.getScriptProperties().setProperty('last_tick', String(Date.now()));
      if (!REQ.origin) REQ.origin = REQ.kv.app_url || '';
      hourlyTick();
    });
    if (out.mail.length) ctx.waitUntil(sendMailBatch_(env, out.mail, out.cfg));
  }
};


const PAGE_HTML = "<!DOCTYPE html>\n<html lang=\"en\">\n<head>\n<meta charset=\"UTF-8\">\n<meta name=\"viewport\" content=\"width=device-width, initial-scale=1.0\">\n<title>Aligned Clinic Hub</title>\n<style>\n  /* ============================================================\n     ALIGNED CLINIC HUB \u2014 THEME (edit colors here)\n     ============================================================ */\n  :root{\n    --ink:#1B2430; --ink-soft:#5A6573; --ink-faint:#8A94A1;\n    --paper:#F2F6FA; --surface:#FFFFFF; --line:#DCE6EF; --line-strong:#C6D5E3;\n    --brand:#2E7AB8; --brand-dark:#1F5E93; --brand-soft:#E7F2FB; --brand-light:#8ECFF2;\n    --good:#2E7D4F; --good-soft:#E5F4EB;\n    --flag:#C43D3D; --flag-soft:#FBEAEA;\n    --warn:#B07A28; --warn-soft:#FBF1DE;\n    --sarah:#7C4A78; --sarah-soft:#F3EAF2;\n    --erica:#B07A28; --erica-soft:#F7EFDF;\n    --clinic:#2E7AB8; --clinic-soft:#E7F2FB;\n    --radius:12px;\n    --shadow:0 1px 2px rgba(27,36,48,.05), 0 6px 18px rgba(46,122,184,.07);\n  }\n  *{ box-sizing:border-box; margin:0; padding:0; }\n  html,body{ min-height:100%; }\n  body{ font-family:\"Segoe UI\",\"Avenir Next\",system-ui,-apple-system,sans-serif; background:var(--paper); color:var(--ink); font-size:15px; line-height:1.45; -webkit-font-smoothing:antialiased; }\n  .hidden{ display:none !important; }\n  button{ font-family:inherit; }\n\n  /* ---------- auth ---------- */\n  .auth{ min-height:100vh; display:flex; align-items:center; justify-content:center; padding:24px 16px;\n    background: radial-gradient(1200px 500px at 50% -10%, #DCEEFB 0%, var(--paper) 60%); }\n  .authcard{ width:100%; max-width:400px; background:var(--surface); border:1px solid var(--line); border-radius:18px; box-shadow:var(--shadow); padding:30px 28px; }\n  .authcard .logo{ height:46px; display:block; margin:0 auto 8px; }\n  .authcard h1{ text-align:center; font-size:22px; margin-bottom:2px; }\n  .authcard .lead{ text-align:center; color:var(--ink-soft); font-size:13.5px; margin-bottom:22px; }\n  .authcard .field{ margin-bottom:14px; }\n  .authcard .btn{ width:100%; padding:12px; font-size:15px; }\n  .err{ color:var(--flag); font-size:13px; font-weight:600; min-height:18px; margin-top:10px; text-align:center; }\n\n  /* ---------- header ---------- */\n  header{ background:var(--surface); border-bottom:1px solid var(--line); position:sticky; top:0; z-index:20; }\n  .bar{ max-width:1120px; margin:0 auto; padding:12px 20px 0; display:flex; align-items:center; justify-content:space-between; gap:12px; flex-wrap:wrap; }\n  .brand{ display:flex; align-items:center; gap:12px; min-width:0; }\n  .brand img{ height:40px; width:auto; display:block; }\n  .brand .sub{ font-size:10.5px; color:var(--brand); letter-spacing:.8px; text-transform:uppercase; font-weight:700; }\n  .brand h1{ font-size:18px; font-weight:700; letter-spacing:.1px; line-height:1.15; }\n  .who{ display:flex; align-items:center; gap:8px; flex-wrap:wrap; }\n  .avatar{ width:32px; height:32px; border-radius:50%; background:var(--brand-soft); color:var(--brand-dark); font-weight:800; display:flex; align-items:center; justify-content:center; font-size:13px; }\n  .who .nm{ font-weight:700; font-size:13.5px; line-height:1.1; }\n  .who .rl{ font-size:11.5px; color:var(--ink-soft); }\n  nav{ max-width:1260px; margin:0 auto; padding:8px 20px 0; display:flex; gap:2px; overflow-x:auto; scrollbar-width:none; }\n  nav::-webkit-scrollbar{ display:none; }\n  nav button{ appearance:none; border:0; background:transparent; cursor:pointer; color:var(--ink-soft); font-weight:600; font-size:14px; padding:11px 11px 13px; border-bottom:3px solid transparent; white-space:nowrap; display:flex; align-items:center; gap:7px; }\n  nav button svg{ width:16px; height:16px; }\n  @media (min-width:900px){ nav{ flex-wrap:wrap; justify-content:center; } }   /* never hide a tab off the edge on a computer */\n  nav button:hover{ color:var(--brand); }\n  nav button.active{ color:var(--brand); border-bottom-color:var(--brand); }\n  .badge{ display:inline-block; min-width:20px; padding:1px 7px; background:var(--flag); color:#fff; border-radius:999px; font-size:12px; font-weight:800; text-align:center; line-height:1.5; }\n  .badge.soft{ background:var(--brand-soft); color:var(--brand-dark); }\n  .badge.zero{ display:none; }\n  .notebar{ display:flex; gap:10px; align-items:center; flex-wrap:wrap; background:var(--flag); color:#fff; border-radius:var(--radius); padding:11px 16px; margin-bottom:16px; font-weight:700; cursor:pointer; }\n  .notebar .btn{ margin-left:auto; }\n  .wallhead{ display:flex; gap:12px; align-items:center; flex-wrap:wrap; margin-bottom:14px; }\n  .wallhead select{ max-width:260px; }\n  .notegrid{ display:grid; grid-template-columns:repeat(auto-fill,minmax(210px,1fr)); gap:16px; align-items:start; }\n  .sticky{ position:relative; border-radius:4px 4px 12px 4px; padding:16px 14px 12px; min-height:150px; box-shadow:0 6px 14px rgba(30,40,60,.13); display:flex; flex-direction:column; gap:8px; transform:rotate(-.6deg); }\n  .sticky:nth-child(2n){ transform:rotate(.7deg); }\n  .sticky.yellow{ background:#FFF4A8; } .sticky.pink{ background:#FFD6E3; } .sticky.blue{ background:#D3EAFF; } .sticky.green{ background:#D6F5D6; }\n  .sticky.nyellow{ background:#FAFF00; } .sticky.npink{ background:#FF5CC8; } .sticky.ngreen{ background:#39FF88; } .sticky.norange{ background:#FF9F1C; }\n  .sticky.nblue{ background:#2EE6FF; } .sticky.npurple{ background:#C77DFF; } .sticky.nred{ background:#FF4D6D; } .sticky.nlime{ background:#C6FF1A; }\n  .sticky.npink .ntext, .sticky.npurple .ntext, .sticky.nred .ntext{ color:#1a1a1a; font-weight:550; }\n  .sticky.npink .nmeta, .sticky.npurple .nmeta, .sticky.nred .nmeta{ color:#222; }\n  .colorpick{ flex-wrap:wrap; }\n  .sticky .ntext{ white-space:pre-wrap; word-break:break-word; font-size:15px; color:#2a2a2a; flex:1; }\n  .sticky .nmeta{ font-size:12px; color:#555; }\n  .sticky .nact{ display:flex; gap:6px; flex-wrap:wrap; }\n  .sticky .nact button{ font-size:12px; padding:4px 9px; border-radius:7px; border:1px solid rgba(0,0,0,.15); background:rgba(255,255,255,.65); cursor:pointer; font-weight:650; }\n  .lablist{ display:flex; flex-direction:column; gap:10px; margin-top:14px; }\n  .labcard{ display:flex; align-items:center; gap:14px; background:var(--surface); border:1px solid var(--line); border-radius:12px; padding:14px 16px; }\n  .labcard .lic{ flex:0 0 42px; height:42px; border-radius:10px; background:var(--brand-soft); color:var(--brand-dark); display:grid; place-items:center; }\n  .labcard .lic svg{ width:22px; height:22px; }\n  .labcard .lmain{ flex:1; min-width:0; }\n  .labcard .lmain a.lt{ font-size:17px; font-weight:700; color:var(--brand-dark); text-decoration:none; }\n  .labcard .lmain a.lt:hover{ text-decoration:underline; }\n  .labcard .lurl{ font-size:12px; color:var(--ink-faint); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }\n  .labcard .ldesc{ font-size:14px; color:var(--ink-soft); margin-top:3px; }\n  .labcard .lbtns{ display:flex; gap:6px; flex-shrink:0; align-items:center; }\n  @media (max-width:640px){ .labcard{ flex-wrap:wrap; } .labcard .lbtns{ width:100%; } }\n  .dirsearch input{ font-size:16px; padding:12px 14px; border-radius:12px; }\n  .dirchips{ display:flex; flex-wrap:wrap; gap:6px; margin:12px 0 16px; }\n  .dirchips button{ border:1px solid var(--line-strong); background:var(--surface); color:var(--ink-soft); border-radius:999px; padding:5px 12px; font-size:13px; font-weight:600; cursor:pointer; }\n  .dirchips button.on{ background:var(--brand); border-color:var(--brand); color:#fff; }\n  .dirchips button .n{ opacity:.7; font-weight:500; margin-left:4px; }\n  .dirgrid{ display:grid; grid-template-columns:repeat(auto-fill,minmax(290px,1fr)); gap:12px; }\n  .dircard{ background:var(--surface); border:1px solid var(--line); border-radius:12px; padding:14px 16px; display:flex; flex-direction:column; gap:6px; }\n  .dircard h3{ margin:0; font-size:16px; }\n  .dircard .dcat{ display:inline-block; font-size:11px; font-weight:700; letter-spacing:.3px; text-transform:uppercase; color:var(--brand-dark); background:var(--brand-soft); border-radius:6px; padding:2px 7px; margin-left:6px; vertical-align:2px; }\n  .dircard .drow{ display:grid; grid-template-columns:62px 1fr; gap:8px; font-size:14px; align-items:baseline; }\n  .dircard .drow .k{ color:var(--ink-faint); font-size:12px; font-weight:700; text-transform:uppercase; letter-spacing:.3px; }\n  .dircard .drow a{ color:var(--brand-dark); text-decoration:none; font-variant-numeric:tabular-nums; }\n  .dircard .drow a:hover{ text-decoration:underline; }\n  .dircard .drow .cp{ border:0; background:none; color:var(--ink-faint); cursor:pointer; font-size:12px; padding:0 4px; }\n  .dircard .dnotes{ font-size:13px; color:var(--ink-soft); white-space:pre-wrap; border-top:1px dashed var(--line); padding-top:6px; }\n  .dircard .dfoot{ display:flex; justify-content:space-between; align-items:center; gap:8px; margin-top:auto; padding-top:6px; font-size:12px; color:var(--ink-faint); }\n  .dircard .dfoot > span:last-child{ display:flex; gap:6px; flex-shrink:0; }\n  .dircard mark{ background:#FFF1A8; color:inherit; border-radius:3px; padding:0 1px; }\n  .sticky .cmtflag{ position:absolute; top:-9px; left:10px; background:#E02424; color:#fff; font-size:11px; font-weight:800; padding:2px 8px; border-radius:999px; letter-spacing:.3px; box-shadow:0 1px 3px rgba(0,0,0,.25); cursor:pointer; }\n  .sticky .nact .cmtnew{ display:inline-block; min-width:18px; padding:0 5px; margin-left:4px; border-radius:999px; background:#E02424; color:#fff; font-size:11px; font-weight:800; line-height:18px; text-align:center; }\n  .sticky .newflag{ position:absolute; top:-9px; right:10px; background:var(--flag); color:#fff; font-size:11px; font-weight:800; padding:2px 8px; border-radius:999px; letter-spacing:.4px; }\n  .sticky.isdone{ opacity:.8; transform:none; }\n  .sticky.isdel{ opacity:.7; transform:none; filter:grayscale(.5); }\n  .sticky.isdel .ntext{ text-decoration:line-through; }\n  .sticky .wst{ font-size:11px; font-weight:700; padding:0 5px; border-radius:6px; background:rgba(255,255,255,.7); white-space:nowrap; }\n  .sticky .wst.seen{ color:#fff; background:#1E7BD8; } .sticky .wst.unseen{ color:#8A5A12; }\n  .sticky .wst.ok{ color:var(--good); } .sticky .wst.del{ color:var(--flag); }\n  .scopebtns{ display:flex; flex-direction:column; gap:8px; margin-top:6px; }\n  .sticky .nadd{ font-size:14px; color:#2a2a2a; border-left:3px solid rgba(0,0,0,.25); padding-left:7px; white-space:pre-wrap; word-break:break-word; }\n  .sticky .nadd small{ display:block; font-size:11px; color:#777; font-style:italic; }\n  .sticky .ncomments{ border-top:1px dashed rgba(0,0,0,.18); padding-top:6px; display:flex; flex-direction:column; gap:5px; }\n  .sticky .ncomment{ font-size:12.5px; color:#333; background:rgba(255,255,255,.55); border-radius:6px; padding:5px 7px; white-space:pre-wrap; word-break:break-word; }\n  .sticky .ncomment small{ color:#666; }\n  .sticky .nstatus{ font-size:12px; font-weight:700; border-radius:6px; padding:4px 7px; background:rgba(255,255,255,.7); }\n  .sticky .nstatus.del{ color:var(--flag); } .sticky .nstatus.ok{ color:var(--good); }\n  .colorpick{ display:flex; gap:8px; }\n  .urgentchk{ display:inline-flex !important; align-items:center; gap:8px; font-size:14px !important; font-weight:800 !important; color:var(--flag) !important; text-transform:none !important; letter-spacing:normal !important; cursor:pointer; margin-top:22px; }\n  .urgentchk input{ width:18px; height:18px; margin:0; }\n  .sticky.urgent{ outline:4px solid #E02424; outline-offset:2px; animation:urgpulse 1.4s ease-in-out infinite; }\n  @keyframes urgpulse{ 0%,100%{ box-shadow:0 0 0 0 rgba(224,36,36,.55); } 50%{ box-shadow:0 0 0 10px rgba(224,36,36,0); } }\n  .sticky .urgenttag{ background:#E02424; color:#fff; font-weight:900; font-size:12px; letter-spacing:.5px; border-radius:6px; padding:3px 8px; align-self:flex-start; }\n  .urgentbg{ background:rgba(140,10,10,.55) !important; }\n  .urgentmodal{ border:4px solid #E02424; max-width:520px; }\n  .urgenthead{ background:#E02424; color:#fff; font-weight:900; font-size:18px; margin:-22px -22px 14px; padding:14px 18px; border-radius:12px 12px 0 0; animation:urgflash 1s steps(2) infinite; }\n  @keyframes urgflash{ 50%{ background:#9B1111; } }\n  .urgentnote{ background:#FFF1F1; border:1px solid #F3B4B4; border-radius:10px; padding:10px 12px; margin-bottom:10px; }\n  .urgentnote .ntext{ white-space:pre-wrap; word-break:break-word; font-size:16px; font-weight:600; }\n  .urgentnote .nmeta{ font-size:12.5px; color:var(--ink-soft); margin-top:4px; }\n  .urgentperm{ display:flex !important; gap:8px; align-items:center; font-size:13px !important; text-transform:none !important; letter-spacing:normal !important; font-weight:600 !important; color:var(--ink) !important; }\n  .urgentperm input{ width:auto; margin:0; }\n  .pricegrp{ margin-bottom:18px; }\n  .pricegrp h3{ margin:0 0 8px; font-size:16px; display:flex; align-items:center; gap:10px; flex-wrap:wrap; }\n  .pricegrp table{ min-width:640px; }\n  .pricegrp td.code{ font-weight:800; letter-spacing:.3px; }\n  .pricegrp td.price{ font-weight:800; color:var(--good); font-size:15px; }\n  .pricegrp td.num, .pricegrp th.num{ text-align:right; font-variant-numeric:tabular-nums; }\n  .pricegrp td.act{ white-space:nowrap; text-align:right; }\n  .pricenote{ white-space:pre-wrap; font-size:13px; color:var(--ink-soft); background:var(--surface); border:1px solid var(--line); border-radius:var(--radius); padding:12px 14px; }\n  .pricenote:empty{ display:none; }\n  .wallpick{ display:flex; flex-wrap:wrap; gap:6px; }\n  .wallpick label{ display:inline-flex; align-items:center; gap:6px; margin:0; padding:6px 11px; border:1px solid var(--line, #D8E0E8); border-radius:999px; font-size:13.5px; font-weight:600; cursor:pointer; background:#fff; text-transform:none; letter-spacing:normal; white-space:nowrap; color:var(--ink); }\n  .wallpick label.on{ background:var(--brand-soft); border-color:var(--brand-dark); color:var(--brand-dark); }\n  .wallpick input{ margin:0; }\n  .wallpick .allbtn{ border:none; background:none; color:var(--brand-dark); font-weight:700; font-size:13px; cursor:pointer; padding:6px 4px; }\n  .sticky .nalso{ font-size:12px; color:#555; margin-top:4px; }\n  .colorpick button{ width:30px; height:30px; border-radius:7px; border:2px solid transparent; cursor:pointer; }\n  .colorpick button.on{ border-color:var(--ink); }\n  .walltabs{ display:flex; gap:6px; flex-wrap:wrap; }\n  .walltop{ margin-bottom:16px; }\n  .walltabs button{ border:1px solid var(--line); background:#fff; border-radius:999px; padding:5px 12px; font-weight:650; cursor:pointer; font-size:13.5px; }\n  .walltabs button.on{ background:var(--brand); color:#fff; border-color:var(--brand); }\n  .walltabs .cnt{ margin-left:6px; font-size:11.5px; padding:0 6px; border-radius:999px; background:rgba(0,0,0,.08); }\n\n  /* ---------- layout ---------- */\n  main{ max-width:1120px; margin:0 auto; padding:22px 20px 70px; }\n  .tab{ display:none; } .tab.active{ display:block; }\n  h2{ font-size:16.5px; font-weight:700; }\n  .card{ background:var(--surface); border:1px solid var(--line); border-radius:var(--radius); box-shadow:var(--shadow); padding:18px 20px; margin-bottom:18px; }\n  .cardhead{ display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap; margin-bottom:14px; }\n  .muted{ color:var(--ink-soft); font-size:13px; }\n  .orderwrap{ display:block; }\n  .orderwrap > .card{ margin-bottom:16px; }\n  @media (max-width:860px){ .orderwrap{ grid-template-columns:1fr; } }\n  .savedhint{ font-size:12.5px; margin:-4px 0 10px; }\n  .savedlist{ max-height:340px; overflow-y:auto; display:flex; flex-direction:column; gap:4px; margin:0 -6px; padding:0 6px; }\n  .saveditem{ appearance:none; text-align:left; border:1px solid transparent; background:transparent; border-radius:8px; padding:7px 9px; cursor:pointer; font:inherit; color:var(--ink); }\n  .saveditem:hover{ background:var(--paper); }\n  .saveditem .sn{ font-weight:650; font-size:14px; display:block; }\n  .saveditem .sm{ font-size:11.5px; color:var(--ink-soft); }\n  .saveditem mark{ background:#FFE58A; color:inherit; border-radius:3px; padding:0 1px; }\n  .saveditem.match{ background:var(--brand-soft); }\n  .saveditem.hl{ background:var(--brand-soft); border-color:var(--brand); box-shadow:0 0 0 2px rgba(46,122,184,.15); }\n  .saveditem.hl .sn::after{ content:'  \u21b5 Enter'; font-size:11px; font-weight:700; color:var(--brand); }\n  .section-title{ display:flex; align-items:center; justify-content:space-between; gap:10px; margin:24px 0 10px; flex-wrap:wrap; }\n\n  /* ---------- forms ---------- */\n  .formgrid{ display:grid; grid-template-columns:repeat(auto-fit,minmax(160px,1fr)); gap:12px; }\n  .span2{ grid-column:span 2; } .full{ grid-column:1 / -1; }\n  @media (max-width:520px){ .span2{ grid-column:1 / -1; } }\n  label{ display:block; font-size:11.5px; font-weight:700; color:var(--ink-soft); letter-spacing:.5px; text-transform:uppercase; margin-bottom:5px; }\n  input, select, textarea{ width:100%; padding:10px 11px; border:1px solid var(--line-strong); border-radius:9px; font:inherit; font-size:14.5px; color:var(--ink); background:#fff; }\n  textarea{ resize:vertical; min-height:80px; }\n  input:focus, select:focus, textarea:focus{ outline:2px solid var(--brand); outline-offset:0; border-color:var(--brand); }\n  .formactions{ margin-top:14px; display:flex; gap:10px; align-items:center; flex-wrap:wrap; }\n  .check{ display:flex; align-items:center; gap:8px; font-size:13.5px; text-transform:none; letter-spacing:0; font-weight:600; color:var(--ink); }\n  .check input{ width:auto; }\n\n  .btn{ appearance:none; cursor:pointer; border:1px solid transparent; border-radius:9px; font-weight:650; font-size:13.5px; padding:9px 15px; line-height:1.2; display:inline-flex; align-items:center; justify-content:center; gap:6px; white-space:nowrap; }\n  .btn:focus-visible{ outline:2px solid var(--ink); outline-offset:2px; }\n  .btn:disabled{ opacity:.55; cursor:default; }\n  .btn-primary{ background:var(--brand); color:#fff; } .btn-primary:hover{ background:var(--brand-dark); }\n  .btn-good{ background:var(--good); color:#fff; } .btn-good:hover{ filter:brightness(1.08); }\n  .btn-flag{ background:var(--flag); color:#fff; } .btn-flag:hover{ filter:brightness(1.06); }\n  .btn-quiet{ background:var(--brand-soft); color:var(--brand-dark); } .btn-quiet:hover{ background:#D6E9F7; }\n  .btn-white{ background:#fff; border-color:var(--line-strong); color:var(--ink); } .btn-white:hover{ background:#F7FAFC; }\n  .btn-link{ background:none; border:0; color:var(--brand); padding:4px 2px; text-decoration:underline; font-weight:600; }\n  .btn-sm{ padding:6px 10px; font-size:12.5px; border-radius:8px; }\n  .btn-lg{ padding:12px 20px; font-size:15px; }\n\n  /* ---------- tables ---------- */\n  .toolbar{ display:flex; gap:10px; flex-wrap:wrap; align-items:center; margin-bottom:12px; }\n  .toolbar input[type=search]{ max-width:260px; }\n  .toolbar select, .toolbar input[type=month]{ width:auto; max-width:220px; }\n  .tablewrap{ overflow-x:auto; border:1px solid var(--line); border-radius:var(--radius); background:var(--surface); box-shadow:var(--shadow); }\n  table{ width:100%; border-collapse:collapse; min-width:720px; }\n  .section-title .toolbar{ justify-content:flex-end; }\n  td.nowrap{ white-space:nowrap; }\n  thead th{ text-align:left; font-size:11px; letter-spacing:.6px; text-transform:uppercase; color:var(--ink-soft); background:#F6F9FC; padding:10px 12px; border-bottom:1px solid var(--line); white-space:nowrap; }\n  tbody td{ padding:11px 12px; border-bottom:1px solid var(--line); vertical-align:middle; font-size:14px; }\n  tbody tr:last-child td{ border-bottom:0; }\n  tbody tr:hover{ background:#F8FBFD; }\n  td.num, th.num{ text-align:right; font-variant-numeric:tabular-nums; }\n  td.empty{ text-align:center; color:var(--ink-soft); padding:28px; }\n  tr.flagged{ background:var(--flag-soft); } tr.flagged:hover{ background:#F7DFDF; }\n  tr.flagged td:first-child{ box-shadow:inset 4px 0 0 var(--flag); }\n  tr.expiredrow, tr.expiredrow:hover{ background:#FFF59D; }\n  tr.expiredrow td:first-child{ box-shadow:inset 5px 0 0 #F5C400; }\n  tr.voided td{ color:var(--ink-faint); } tr.voided td.strike{ text-decoration:line-through; }\n  .sub2{ font-size:12px; color:var(--ink-soft); margin-top:2px; }\n  .rowactions{ display:flex; gap:6px; flex-wrap:wrap; }\n\n  .chip{ display:inline-block; padding:2px 10px; border-radius:999px; font-size:12px; font-weight:700; white-space:nowrap; }\n  .chip.Clinic{ background:var(--clinic-soft); color:var(--clinic); }\n  .chip.Sarah{ background:var(--sarah-soft); color:var(--sarah); }\n  .chip.Erica{ background:var(--erica-soft); color:var(--erica); }\n  .chip.gray{ background:#EEF2F6; color:var(--ink-soft); }\n  .tag{ display:inline-block; border-radius:6px; font-size:10.5px; font-weight:800; letter-spacing:.5px; padding:2px 7px; text-transform:uppercase; vertical-align:middle; }\n  .tag.red{ background:var(--flag); color:#fff; } .tag.amber{ background:var(--warn-soft); color:#8A5A12; }\n  .tag.green{ background:var(--good-soft); color:var(--good); } .tag.blue{ background:var(--brand-soft); color:var(--brand-dark); }\n  .tag.gray{ background:#EEF2F6; color:var(--ink-soft); }\n  .paidtag{ color:var(--good); font-weight:700; font-size:12.5px; } .owedtag{ color:var(--flag); font-weight:700; font-size:12.5px; }\n\n  /* ---------- cleaning ---------- */\n  .hero{ display:grid; grid-template-columns:1fr auto; gap:16px; align-items:center; background:linear-gradient(135deg,#2E7AB8 0%,#3E93D1 100%); color:#fff; border-radius:16px; padding:22px 24px; margin-bottom:18px; box-shadow:0 8px 24px rgba(46,122,184,.25); }\n  .hero .eyebrow{ font-size:12px; letter-spacing:.8px; text-transform:uppercase; opacity:.85; font-weight:700; }\n  .hero h2{ font-size:24px; margin:2px 0 6px; color:#fff; }\n  .hero .assign{ font-size:14.5px; opacity:.95; }\n  .hero .assign strong{ font-weight:800; }\n  .ring{ width:92px; height:92px; position:relative; }\n  .ring svg{ width:92px; height:92px; transform:rotate(-90deg); }\n  .ring .lbl{ position:absolute; inset:0; display:flex; flex-direction:column; align-items:center; justify-content:center; font-weight:800; font-size:20px; line-height:1; }\n  .ring .lbl small{ font-size:11px; font-weight:600; opacity:.85; margin-top:3px; }\n  .hero .heroactions{ grid-column:1 / -1; display:flex; gap:8px; flex-wrap:wrap; }\n  .hero .btn-white{ background:rgba(255,255,255,.16); border-color:rgba(255,255,255,.35); color:#fff; }\n  .hero .btn-white:hover{ background:rgba(255,255,255,.26); }\n\n  .daychips{ display:grid; grid-template-columns:repeat(5,1fr); gap:8px; margin-bottom:14px; }\n  .daychip{ appearance:none; cursor:pointer; text-align:left; background:var(--surface); border:1px solid var(--line); border-radius:12px; padding:10px 12px; box-shadow:var(--shadow); position:relative; }\n  .daychip .d{ font-weight:800; font-size:14px; }\n  .daychip .dt{ font-size:12px; color:var(--ink-soft); }\n  .daychip .st{ font-size:12px; margin-top:4px; font-weight:700; color:var(--ink-soft); }\n  .daychip.sel{ border-color:var(--brand); box-shadow:0 0 0 2px var(--brand) inset, var(--shadow); }\n  .daychip.today .d::after{ content:\"Today\"; margin-left:6px; font-size:10px; background:var(--brand); color:#fff; border-radius:5px; padding:1px 5px; vertical-align:2px; }\n  .daychip.missed .st{ color:var(--flag); } .daychip.complete .st{ color:var(--good); }\n  @media (max-width:640px){ .daychip{ padding:8px; } .daychip .dt{ display:none; } .daychip.today .d::after{ display:none; } .daychip.today{ border-color:var(--brand); } }\n\n  .tasks{ list-style:none; }\n  .task{ display:grid; grid-template-columns:34px 1fr auto; gap:12px; align-items:center; padding:13px 2px; border-bottom:1px solid var(--line); }\n  .task:last-child{ border-bottom:0; }\n  .tick{ width:30px; height:30px; border-radius:50%; border:2px solid var(--line-strong); display:flex; align-items:center; justify-content:center; color:#fff; }\n  .task.done .tick{ background:var(--good); border-color:var(--good); }\n  .task.missed .tick{ border-color:var(--flag); }\n  .carryhead{ display:flex; align-items:center; gap:8px; margin:4px 0 6px; font-weight:800; color:var(--flag); font-size:14px; }\n  .task.carry{ background:#FFF6F5; border-radius:10px; padding-left:8px; padding-right:8px; }\n  .swapbtn{ padding:0 4px !important; font-size:12px !important; vertical-align:1px; }\n  .swaptag{ display:inline-block; font-size:11.5px; font-weight:700; background:var(--warn-soft); color:#8A5A12; border-radius:999px; padding:2px 8px; margin-left:6px; vertical-align:2px; }\n  .task.half .tick{ background:var(--warn-soft); border-color:var(--warn); color:var(--warn); font-weight:800; font-size:12px; display:flex; align-items:center; justify-content:center; }\n  .task .tname{ font-weight:650; font-size:15px; }\n  .task.done .tname{ color:var(--ink-soft); }\n  .task .tmeta{ font-size:12.5px; color:var(--ink-soft); margin-top:2px; }\n  .task .quote{ font-size:12.5px; color:var(--ink); background:#F6F9FC; border-left:3px solid var(--warn); padding:6px 9px; border-radius:6px; margin-top:6px; }\n  @media (max-width:520px){ .task{ grid-template-columns:30px 1fr; } .task .tact{ grid-column:2; } }\n\n  /* ---------- supplies ---------- */\n  .subnav{ display:flex; gap:6px; flex-wrap:wrap; margin-bottom:16px; }\n  .subnav button{ appearance:none; cursor:pointer; border:1px solid var(--line); background:var(--surface); color:var(--ink-soft); font-weight:650; font-size:13.5px; padding:8px 14px; border-radius:999px; display:flex; align-items:center; gap:6px; }\n  .subnav button.active{ background:var(--brand); border-color:var(--brand); color:#fff; }\n  .subnav button.active .badge{ background:#fff; color:var(--flag); }\n  .alertbar{ display:flex; align-items:center; gap:10px; background:var(--flag-soft); border:1px solid #EFC9C9; color:#8C2B2B; border-radius:var(--radius); padding:12px 16px; margin-bottom:16px; font-weight:650; flex-wrap:wrap; }\n  .alertbar .btn{ margin-left:auto; }\n  .infobar{ display:flex; align-items:center; gap:10px; background:var(--brand-soft); border:1px solid #C9E0F2; color:var(--brand-dark); border-radius:var(--radius); padding:11px 15px; margin-bottom:16px; font-size:13.5px; font-weight:600; flex-wrap:wrap; }\n  .order-item{ border:1px solid #EFC9C9; border-left:6px solid var(--flag); background:var(--surface); border-radius:var(--radius); box-shadow:var(--shadow); padding:14px 16px; margin-bottom:10px; display:grid; grid-template-columns:1fr auto; gap:8px 14px; align-items:center; }\n  .order-item.ordered{ border-color:#E8DDC3; border-left-color:var(--warn); }\n  .oi-title{ font-weight:700; font-size:15.5px; display:flex; align-items:center; gap:8px; flex-wrap:wrap; }\n  .oi-meta{ font-size:12.5px; color:var(--ink-soft); margin-top:3px; }\n  .oi-best{ color:var(--good); }\n  .pqtools{ display:flex; gap:10px; align-items:center; flex-wrap:wrap; margin-bottom:10px; }\n  .pqtools input#pqSearch{ max-width:280px; }\n  .pqonly{ display:inline-flex; align-items:center; gap:6px; margin:0; font-size:13.5px; text-transform:none; letter-spacing:normal; font-weight:600; color:var(--ink); }\n  .pqonly input{ margin:0; width:auto; }\n  .pqtable{ min-width:560px; } .pqtable td.num, .pqtable th.num{ text-align:right; } .pqtable td.act{ text-align:right; white-space:nowrap; }\n  .pqbest{ font-weight:800; color:var(--good); }\n  .plcard{ background:var(--surface); border:1px solid var(--line); border-radius:var(--radius); box-shadow:var(--shadow); padding:12px 14px; margin-bottom:12px; }\n  .plhead{ display:flex; align-items:center; gap:12px; flex-wrap:wrap; margin-bottom:8px; }\n  .plhead h3{ margin:0; font-size:16px; } .plhead .btn{ margin-left:auto; }\n  .plcard .tablewrap{ box-shadow:none; }\n  .pltable{ min-width:640px; } .pltable td.num, .pltable th.num{ text-align:right; font-variant-numeric:tabular-nums; }\n  .pltable td.act{ text-align:right; white-space:nowrap; }\n  .pltable tr.plbest{ background:#EEF9F1; } .pltable tr.plbest td:first-child{ box-shadow:inset 4px 0 0 var(--good); }\n  .pltable .plprice{ font-weight:800; }\n  .pltable .plnotes{ max-width:220px; word-break:break-word; font-size:13px; }\n  .pltable .plwhen{ font-size:12.5px; white-space:nowrap; }\n  .pqmodal{ max-width:520px; }\n  .pqhead{ display:flex; align-items:flex-start; gap:10px; margin-bottom:10px; } .pqhead h3{ flex:1; margin:0; }\n  .pqhead .cx{ border:none; background:none; font-size:22px; line-height:1; cursor:pointer; color:var(--ink-soft); padding:2px 6px; }\n  .pqrows{ display:flex; flex-direction:column; gap:8px; margin-bottom:14px; }\n  .pqrow{ border:1px solid var(--line); border-radius:10px; padding:10px 12px; }\n  .pqrow.best{ border-color:var(--good); background:#EEF9F1; }\n  .pqmain{ display:flex; justify-content:space-between; gap:10px; align-items:baseline; flex-wrap:wrap; }\n  .pqprice{ font-weight:800; font-size:15px; }\n  .pqnote{ font-size:13px; color:var(--ink); margin-top:3px; word-break:break-word; }\n  .pqmeta{ font-size:12px; color:var(--ink-soft); margin-top:3px; }\n  .pqform{ border-top:1px solid var(--line); padding-top:12px; }\n  .pqformtitle{ font-weight:800; margin-bottom:8px; }\n  @media (max-width:640px){ .order-item{ grid-template-columns:1fr; } }\n  .emptymsg{ color:var(--ink-soft); padding:26px; text-align:center; background:var(--surface); border:1px dashed var(--line-strong); border-radius:var(--radius); }\n  .moneygrid{ display:grid; grid-template-columns:repeat(auto-fit,minmax(160px,1fr)); gap:12px; margin-top:14px; }\n  .moneycard{ background:var(--paper); border:1px solid var(--line); border-radius:10px; padding:12px 14px; }\n  .moneycard .lbl{ font-size:11px; font-weight:700; letter-spacing:.4px; text-transform:uppercase; color:var(--ink-soft); }\n  .moneycard .amt{ font-size:22px; font-weight:800; margin-top:4px; font-variant-numeric:tabular-nums; }\n  .moneycard .hint{ font-size:12px; color:var(--ink-soft); margin-top:2px; }\n  .moneycard.good .amt{ color:var(--good); } .moneycard.bad .amt{ color:var(--flag); }\n  .balgrid{ display:grid; grid-template-columns:repeat(auto-fit,minmax(240px,1fr)); gap:14px; margin-bottom:18px; }\n  .balcard{ background:var(--surface); border:1px solid var(--line); border-radius:var(--radius); box-shadow:var(--shadow); padding:16px 18px; border-top:5px solid var(--line); }\n  .balcard.Sarah{ border-top-color:var(--sarah); } .balcard.Erica{ border-top-color:var(--erica); } .balcard.Clinic{ border-top-color:var(--clinic); }\n  .balcard .who2{ font-weight:800; font-size:15px; margin-bottom:6px; }\n  .balcard .big{ font-size:26px; font-weight:800; font-variant-numeric:tabular-nums; }\n  .qtyctl{ display:inline-flex; align-items:center; gap:6px; }\n  .qtyctl strong{ min-width:22px; text-align:center; display:inline-block; }\n\n  /* ---------- QC ---------- */\n  .result{ font-weight:800; font-size:12.5px; }\n  .result.Pass{ color:var(--good); } .result.Fail{ color:var(--flag); } .result.NA{ color:var(--ink-soft); }\n  .seg{ display:inline-flex; border:1px solid var(--line-strong); border-radius:9px; overflow:hidden; width:100%; }\n  .seg button{ flex:1; appearance:none; border:0; background:#fff; padding:10px 6px; font-weight:700; font-size:13.5px; cursor:pointer; color:var(--ink-soft); border-right:1px solid var(--line-strong); }\n  .seg button:last-child{ border-right:0; }\n  .seg button.on.Pass{ background:var(--good); color:#fff; } .seg button.on.Fail{ background:var(--flag); color:#fff; } .seg button.on.NA{ background:#6B7684; color:#fff; }\n\n  /* ---------- calendar ---------- */\n  .calhead{ display:flex; align-items:center; gap:10px; flex-wrap:wrap; margin-bottom:14px; }\n  .calhead h2{ font-size:20px; min-width:170px; }\n  .calhead .navbtn{ width:34px; height:34px; padding:0; font-size:18px; }\n  .callegend{ display:flex; gap:12px; flex-wrap:wrap; font-size:12.5px; color:var(--ink-soft); margin-bottom:10px; }\n  .callegend span{ display:inline-flex; align-items:center; gap:5px; }\n  .callegend i{ width:12px; height:12px; border-radius:3px; display:inline-block; border:1px solid rgba(0,0,0,.25); }\n  .callegend .me{ font-weight:800; color:var(--ink); }\n  .callegend .ccpick{ cursor:pointer; border-radius:6px; padding:1px 5px; } .callegend .ccpick:hover{ background:var(--brand-soft); }\n  .calmine{ display:flex; align-items:center; gap:6px; flex-wrap:wrap; font-size:12.5px; color:var(--ink-soft); margin:-4px 0 10px; }\n  .calmine button{ width:20px; height:20px; border-radius:5px; border:2px solid transparent; cursor:pointer; padding:0; }\n  .calmine button.on{ border-color:var(--ink); }\n  .calgrid{ display:grid; grid-template-columns:repeat(7,minmax(0,1fr)); background:var(--line); gap:1px; border:1px solid var(--line); border-radius:var(--radius); overflow:hidden; }\n  .caldow{ background:var(--paper); text-align:center; font-size:11.5px; font-weight:800; letter-spacing:.6px; color:var(--ink-soft); padding:7px 0; text-transform:uppercase; }\n  .calday{ background:var(--surface); min-height:104px; padding:5px 5px 6px; display:flex; flex-direction:column; gap:3px; cursor:pointer; min-width:0; }\n  .calday:hover{ background:#FAFCFE; }\n  .calday.other{ background:#F7F9FB; } .calday.other .dn{ color:var(--ink-faint); }\n  .calday.weekend{ background:#FBFCFD; }\n  .calday .dn{ font-size:12.5px; font-weight:700; color:var(--ink-soft); align-self:flex-start; min-width:22px; height:22px; line-height:22px; text-align:center; border-radius:999px; }\n  .calday.today .dn{ background:var(--brand); color:#fff; }\n  .evchip{ font-size:11.5px; font-weight:650; padding:2px 6px; border-radius:5px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; border-left:3px solid; cursor:pointer; }\n  .ev-off{ background:#FBEAEA; border-color:#C43D3D; color:#8A2626; }\n  .ev-rep{ background:#E5F4EB; border-color:#2E7D4F; color:#1E5A37; }\n  .ev-meeting{ background:#E7F2FB; border-color:#2E7AB8; color:#1F5E93; }\n  .ev-other{ background:#F3EAF2; border-color:#7C4A78; color:#5C3459; }\n  .legend-off{ background:#C43D3D; } .legend-rep{ background:#2E7D4F; } .legend-meeting{ background:#2E7AB8; } .legend-other{ background:#7C4A78; }\n  .agenda{ margin-top:18px; }\n  .agadded{ font-size:12px; color:var(--ink-soft); }\n  .calwrap{ display:grid; grid-template-columns:minmax(0,1fr) 270px; gap:14px; align-items:start; }\n  @media (max-width:900px){ .calwrap{ grid-template-columns:1fr; } }\n  .calside{ border:1px solid var(--line); border-radius:var(--radius); padding:10px 12px; background:#FBFCFE; max-height:640px; overflow:auto; }\n  .calsidehead{ font-weight:800; margin-bottom:4px; display:flex; align-items:center; gap:6px; }\n  .calsidecnt{ background:var(--flag); color:#fff; border-radius:999px; font-size:11px; padding:0 7px; line-height:18px; }\n  .calsidecnt:empty{ display:none; }\n  .reddot{ display:inline-block; width:9px; height:9px; border-radius:50%; background:#E02424; vertical-align:0; }\n  .calday.changed{ position:relative; }\n  .calday.changed::after{ content:''; position:absolute; top:6px; right:6px; width:10px; height:10px; border-radius:50%; background:#E02424; box-shadow:0 0 0 2px #fff; }\n  .calchg{ border-left:3px solid var(--good); padding:6px 8px; margin-bottom:6px; background:#fff; border-radius:0 8px 8px 0; font-size:13px; cursor:pointer; }\n  .calchg.changed{ border-left-color:#E0A100; } .calchg.deleted{ border-left-color:var(--flag); }\n  .calchg.deleted .calchgwhat{ text-decoration:line-through; }\n  .calchgmeta{ font-size:11.5px; color:var(--ink-soft); margin-top:2px; }\n  .agrow{ display:grid; grid-template-columns:92px minmax(0,1fr) auto; gap:12px; align-items:center; padding:11px 2px; border-bottom:1px solid var(--line); }\n  .agrow:last-child{ border-bottom:0; }\n  .agrow .agd{ font-weight:700; font-size:13.5px; } .agrow .agd small{ display:block; color:var(--ink-soft); font-weight:500; font-size:12px; }\n  .agrow .agt{ min-width:0; } .agrow .agt .evchip{ display:inline-block; max-width:100%; font-size:13px; }\n  .agrow .agm{ font-size:12px; color:var(--ink-soft); margin-top:3px; white-space:pre-wrap; word-break:break-word; }\n  .agrow .aga{ display:flex; gap:6px; }\n  @media (max-width:640px){\n    .calday{ min-height:58px; padding:3px; }\n    .calday .evchip{ font-size:0; padding:0; height:6px; border-left:0; border-radius:3px; }\n    .calday .evchip.ev-off{ background:#C43D3D; } .calday .evchip.ev-rep{ background:#2E7D4F; } .calday .evchip.ev-meeting{ background:#2E7AB8; } .calday .evchip.ev-other{ background:#7C4A78; }\n    .agrow{ grid-template-columns:70px minmax(0,1fr); } .agrow .aga{ grid-column:2; }\n  }\n  /* ---------- admin ---------- */\n  .weekgrid{ display:grid; grid-template-columns:repeat(auto-fit,minmax(190px,1fr)); gap:12px; }\n  .daycard{ border:1px solid var(--line); border-radius:10px; padding:12px; background:#FBFDFE; }\n  .daycard h3{ font-size:14.5px; margin-bottom:8px; }\n  .daycard textarea{ min-height:150px; font-size:13.5px; }\n  .rulebar{ display:flex; gap:12px; align-items:flex-start; background:var(--warn-soft); border:1px solid #EBD3A6; border-left:5px solid var(--warn); color:#5E4310; border-radius:var(--radius); padding:12px 16px; margin-bottom:16px; font-size:14px; line-height:1.45; }\n  .rulebar .ico{ font-size:20px; line-height:1; }\n  .rulebar strong{ color:#4A3409; }\n  .whotag{ display:inline-block; font-size:12px; font-weight:700; background:var(--brand-soft); color:var(--brand-dark); border-radius:999px; padding:2px 9px; margin-left:6px; vertical-align:2px; }\n  .whotag.me{ background:var(--good); color:#fff; }\n  .srow{ display:grid; grid-template-columns:1fr 1.3fr auto; gap:6px; margin-bottom:6px; align-items:center; }\n  .srow input{ font-size:13.5px; padding:7px 8px; min-width:0; }\n  .srow .x{ border:none; background:none; color:var(--ink-soft); font-size:18px; cursor:pointer; padding:0 4px; }\n  .srow .x:hover{ color:var(--flag); }\n  #schedEditor{ grid-template-columns:repeat(auto-fill,minmax(300px,1fr)); }\n  .shead{ display:grid; grid-template-columns:1fr 1.3fr auto; gap:6px; font-size:11.5px; font-weight:700; text-transform:uppercase; letter-spacing:.4px; color:var(--ink-soft); margin-bottom:4px; }\n  .pill{ display:inline-flex; align-items:center; gap:6px; font-weight:700; font-size:13px; padding:4px 10px; border-radius:999px; }\n  .pill.on{ background:var(--good-soft); color:var(--good); } .pill.off{ background:var(--flag-soft); color:var(--flag); }\n  .pill .dot{ width:8px; height:8px; border-radius:50%; background:currentColor; }\n  .admingrid{ display:grid; grid-template-columns:repeat(auto-fit,minmax(320px,1fr)); gap:18px; }\n  .admingrid .card{ margin-bottom:0; }\n\n  /* ---------- modal + toast ---------- */\n  .modal-bg{ position:fixed; inset:0; background:rgba(20,30,42,.45); display:flex; align-items:center; justify-content:center; padding:16px; z-index:50; }\n  .modal{ background:#fff; border-radius:16px; width:100%; max-width:460px; box-shadow:0 20px 60px rgba(0,0,0,.25); padding:22px; max-height:90vh; overflow:auto; }\n  .modal h3{ font-size:18px; margin-bottom:6px; }\n  .modal .msg{ color:var(--ink-soft); font-size:14px; margin-bottom:14px; white-space:pre-line; }\n  .modal .field{ margin-bottom:12px; }\n  .modal .acts{ display:flex; justify-content:flex-end; gap:8px; margin-top:16px; }\n  .chatmodal{ max-width:480px; padding:0; display:flex; flex-direction:column; height:min(640px, 88vh); overflow:hidden; }\n  .chathead{ padding:14px 16px; border-bottom:1px solid var(--line); display:flex; gap:10px; align-items:flex-start; }\n  .chathead .cnote{ flex:1; font-size:14px; white-space:pre-wrap; word-break:break-word; max-height:96px; overflow:auto; border-radius:8px; padding:8px 10px; }\n  .chathead .cx{ border:none; background:none; font-size:22px; line-height:1; cursor:pointer; color:var(--ink-soft); padding:2px 6px; }\n  .chatlog{ flex:1; overflow:auto; padding:14px 16px; display:flex; flex-direction:column; gap:8px; background:#F6F8FB; }\n  .chatmsg{ max-width:80%; align-self:flex-start; background:#fff; border:1px solid var(--line); border-radius:14px 14px 14px 4px; padding:8px 11px; font-size:14px; white-space:pre-wrap; word-break:break-word; }\n  .chatmsg.mine{ align-self:flex-end; background:var(--brand); color:#fff; border-color:var(--brand); border-radius:14px 14px 4px 14px; }\n  .chatmsg small{ display:block; font-size:11px; opacity:.75; margin-top:3px; }\n  .chatmsg.mine small{ text-align:right; }\n  .chatimg{ display:block; max-width:100%; max-height:260px; border-radius:10px; margin:2px 0 6px; cursor:zoom-in; background:#e9eef4; min-height:40px; }\n  .chatmsg.haspic{ padding:6px; }\n  .chatcam{ padding:6px 10px !important; font-size:18px; line-height:1; }\n  .chatpicprev{ display:flex; align-items:center; gap:10px; padding:8px 12px; border-top:1px solid var(--line); background:#F6F8FB; font-size:13px; }\n  .chatpicprev img{ height:54px; max-width:90px; object-fit:cover; border-radius:8px; border:1px solid var(--line); }\n  .chatempty{ margin:auto; color:var(--ink-soft); font-size:14px; text-align:center; }\n  .chatin{ display:flex; gap:8px; padding:10px 12px; border-top:1px solid var(--line); background:#fff; }\n  .chatin textarea{ flex:1; resize:none; min-height:42px; max-height:110px; }\n  .chatlocked{ padding:12px 16px; border-top:1px solid var(--line); font-size:13px; color:var(--ink-soft); text-align:center; }\n  .toast{ position:fixed; left:50%; bottom:22px; transform:translateX(-50%) translateY(20px); background:#1B2430; color:#fff; padding:11px 18px; border-radius:10px; font-weight:600; font-size:14px; box-shadow:0 10px 30px rgba(0,0,0,.25); opacity:0; pointer-events:none; transition:all .2s ease; z-index:60; max-width:calc(100% - 32px); }\n  .toast.show{ opacity:1; transform:translateX(-50%) translateY(0); }\n  .toast.bad{ background:var(--flag); }\n  .loading{ position:fixed; top:0; left:0; height:3px; background:var(--brand); z-index:70; width:0; transition:width .3s ease; }\n  .loading.on{ width:70%; transition:width 4s cubic-bezier(.1,.7,.2,1); }\n\n  @media (max-width:640px){\n    .bar{ padding:10px 14px 0; } nav{ padding:4px 8px 0; } main{ padding:16px 14px 60px; }\n    .brand img{ height:32px; } .brand h1{ font-size:16px; }\n    .who .rl, .who .nm{ display:none; }\n    .hero{ padding:18px; } .hero h2{ font-size:20px; } .ring, .ring svg{ width:76px; height:76px; }\n    nav button{ padding:10px 12px 12px; font-size:14px; }\n  }\n  @media (prefers-reduced-motion: reduce){ *{ transition:none !important; animation:none !important; } }\n</style>\n<script>\n/* talk to the Cloudflare worker the same way the page talked to Apps Script */\nwindow.google = { script: { get run() {\n  let ok = () => {}, bad = () => {};\n  const p = new Proxy({}, { get(_, k) {\n    if (k === 'withSuccessHandler') return f => { ok = f; return p; };\n    if (k === 'withFailureHandler') return f => { bad = f; return p; };\n    return (...args) => fetch('/api', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fn: k, args }) })\n      .then(r => r.json()).then(ok, bad);\n  } });\n  return p;\n} } };\n</script>\n</head>\n<body>\n<div class=\"loading\" id=\"loading\"></div>\n\n<!-- ======================= SIGN IN ======================= -->\n<div id=\"screen-auth\" class=\"auth hidden\">\n  <div class=\"authcard\">\n    <img class=\"logo\" src=\"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAARgAAABgCAYAAADGiG2UAAAEt0lEQVR4nO3dWascRRjG8ScaI2oUjbiAQUVBjPKIMe4XRlBBwbglaIzLlZ9AL/wE3voFvFMvXZJ4UOIeCIqiKLx6J3qlBkTQKC4RjZT2QAg5p2umu7przvx/cOAwU91Vc5aHqu6qagkAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABAJ2tUgWc/O3Skr3M9ufmMKj4TAOkEfggASiFgABRDwAAohoABUAwBA6CYteVOjT7YvkjSN5l3/P6WtDEiDvZU96OSXmgp9mlEXNuxnickPVe6HgyPHkz90j957q33EyU9VLg9QDYCpn6PTFl+V6F2AFMjYCpme4ukTVMedr3tSws1CZgKAVO3x2Y8jl4MqkDAVMp2up6yc8bDCRhUgYCp1x2Szpvx2MttX9Nze4CpETDzOzz6qOV9ejEYHQFTIdunSbp3hSJ/SFpqOc1O2/x+MSr+AOv0gKQUMsv5XFK0nOMCSVt7bhcwFQKm3sl1K3lb0gFJbfvoMEzCqAiYytg+X9JtLcWWIuJHSZ+0lNtue12PzQOGW4vU5050femrTSPujJd6HekW9XK+l/Rx8/1uSdetUPYsSXdJ2tNzG4H5Wuz40v6vO59jx9ZLtADDo70RMQnRFBzPZCw1IGAwCoZIFbF9haTNLcVSr+U/EfGlpK9ayt9t+/R+WghMh4CZr7kvv0h695jX2nonp0i6v2O7gPkeIi0622sy7vq8ERGHj9OjearluHTe51XGFtvVXYtDHejB1OMWSRfmDo+O8oGkH1qOu932uR3aBsyEgJmf4dFfkl4/9sWI+EfSay3HshEVRkHAVMD2yWnOSkux9yPi52Xey7lLxKQ7DI6AqcM2SWfOMDyaeEvSby3H32h7VdzHx/wgYOZjeHRkpV5KRPwu6c2MeujFYFAEzMhsb5B0Z8aO+t926OFMEDAYFLepx5eeArCuh/BYah5bstIyg022r46ItBq7L4eb5QtdrJd0dk/tQUUImPnYd7c1YNLiR9sHMrZoSL2YPgMmBnouEuYQATOi5qLrTRlFv7DdV7UP2376qPVMQDFcg6l7YWMJG5tJfUBxBMx8PVStL1zsxSAImJHYvkHSZSNVv8P2SSPVjQVCwCzW8GhiQ7MRFbAYF3lXyWZRWWyvreAh9WmYtHfkNmCVW1vDtpJ9br054laX00gT684ZuQ3bbK+PiF9HbgdWMYZI9Q6PDko6tdkwatqvxzPOn859Xw+fBah/iLQomu0r78kourtZYzRLHWnd0p+S0irttrtYL85SB5CDHszwtje9jDavzlpBRByS9E5G0bQR1dhDNaxiBEydSwN+kvRex3pezuzBPtixHmBZBMyAbKfHud6aUTQ9WC3tYNfFnmbxYxsm3aEYAmZYuzJ/5q90rah58uP+jKI32764a33A8RAw9Q2P0s50+3qqLzeo6MWgCAJmIP5/OXTOkuh9EdG2/WWudKE4Z44RAYMiCJi6ei+9DI8mIuI7SR9mFL3S9lV91QtMVDHrdQFn8gILgR4MgGIIGADFEDAAiiFgABRDwAAohoABUAwBAwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAKibfwGpTtV6dkaZCAAAAABJRU5ErkJggg==\" alt=\"Aligned Health\">\n    <h1>Clinic Hub</h1>\n    <p class=\"lead\" id=\"authLead\">Sign in to continue</p>\n\n    <form id=\"loginForm\" autocomplete=\"on\">\n      <div class=\"field\"><label for=\"l-user\">Username</label><input id=\"l-user\" autocomplete=\"username\" autocapitalize=\"none\" required></div>\n      <div class=\"field\"><label for=\"l-pass\">Password</label><input id=\"l-pass\" type=\"password\" autocomplete=\"current-password\" required></div>\n      <button class=\"btn btn-primary\" type=\"submit\" id=\"loginBtn\">Sign in</button>\n      <div class=\"err\" id=\"loginErr\"></div>\n    </form>\n\n    <form id=\"setupForm\" class=\"hidden\" autocomplete=\"off\">\n      <div class=\"field\"><label for=\"s-code\">Setup code</label><input id=\"s-code\" required></div>\n      <div class=\"field\"><label for=\"s-name\">Your name</label><input id=\"s-name\" required placeholder=\"Jacob\"></div>\n      <div class=\"field\"><label for=\"s-user\">Username</label><input id=\"s-user\" required autocapitalize=\"none\" placeholder=\"jacob\"></div>\n      <div class=\"field\"><label for=\"s-email\">Email</label><input id=\"s-email\" type=\"email\" value=\"jacob@alignedhealthmurray.com\"></div>\n      <div class=\"field\"><label for=\"s-pass\">Password (6+ characters)</label><input id=\"s-pass\" type=\"password\" required autocomplete=\"new-password\"></div>\n      <button class=\"btn btn-primary\" type=\"submit\" id=\"setupBtn\">Create admin account</button>\n      <div class=\"err\" id=\"setupErr\"></div>\n    </form>\n  </div>\n</div>\n\n<!-- ======================= APP ======================= -->\n<div id=\"screen-app\" class=\"hidden\">\n<header>\n  <div class=\"bar\">\n    <div class=\"brand\">\n      <img src=\"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAARgAAABgCAYAAADGiG2UAAAEt0lEQVR4nO3dWascRRjG8ScaI2oUjbiAQUVBjPKIMe4XRlBBwbglaIzLlZ9AL/wE3voFvFMvXZJ4UOIeCIqiKLx6J3qlBkTQKC4RjZT2QAg5p2umu7przvx/cOAwU91Vc5aHqu6qagkAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABAJ2tUgWc/O3Skr3M9ufmMKj4TAOkEfggASiFgABRDwAAohoABUAwBA6CYteVOjT7YvkjSN5l3/P6WtDEiDvZU96OSXmgp9mlEXNuxnickPVe6HgyPHkz90j957q33EyU9VLg9QDYCpn6PTFl+V6F2AFMjYCpme4ukTVMedr3tSws1CZgKAVO3x2Y8jl4MqkDAVMp2up6yc8bDCRhUgYCp1x2Szpvx2MttX9Nze4CpETDzOzz6qOV9ejEYHQFTIdunSbp3hSJ/SFpqOc1O2/x+MSr+AOv0gKQUMsv5XFK0nOMCSVt7bhcwFQKm3sl1K3lb0gFJbfvoMEzCqAiYytg+X9JtLcWWIuJHSZ+0lNtue12PzQOGW4vU5050femrTSPujJd6HekW9XK+l/Rx8/1uSdetUPYsSXdJ2tNzG4H5Wuz40v6vO59jx9ZLtADDo70RMQnRFBzPZCw1IGAwCoZIFbF9haTNLcVSr+U/EfGlpK9ayt9t+/R+WghMh4CZr7kvv0h695jX2nonp0i6v2O7gPkeIi0622sy7vq8ERGHj9OjearluHTe51XGFtvVXYtDHejB1OMWSRfmDo+O8oGkH1qOu932uR3aBsyEgJmf4dFfkl4/9sWI+EfSay3HshEVRkHAVMD2yWnOSkux9yPi52Xey7lLxKQ7DI6AqcM2SWfOMDyaeEvSby3H32h7VdzHx/wgYOZjeHRkpV5KRPwu6c2MeujFYFAEzMhsb5B0Z8aO+t926OFMEDAYFLepx5eeArCuh/BYah5bstIyg022r46ItBq7L4eb5QtdrJd0dk/tQUUImPnYd7c1YNLiR9sHMrZoSL2YPgMmBnouEuYQATOi5qLrTRlFv7DdV7UP2376qPVMQDFcg6l7YWMJG5tJfUBxBMx8PVStL1zsxSAImJHYvkHSZSNVv8P2SSPVjQVCwCzW8GhiQ7MRFbAYF3lXyWZRWWyvreAh9WmYtHfkNmCVW1vDtpJ9br054laX00gT684ZuQ3bbK+PiF9HbgdWMYZI9Q6PDko6tdkwatqvxzPOn859Xw+fBah/iLQomu0r78kourtZYzRLHWnd0p+S0irttrtYL85SB5CDHszwtje9jDavzlpBRByS9E5G0bQR1dhDNaxiBEydSwN+kvRex3pezuzBPtixHmBZBMyAbKfHud6aUTQ9WC3tYNfFnmbxYxsm3aEYAmZYuzJ/5q90rah58uP+jKI32764a33A8RAw9Q2P0s50+3qqLzeo6MWgCAJmIP5/OXTOkuh9EdG2/WWudKE4Z44RAYMiCJi6ei+9DI8mIuI7SR9mFL3S9lV91QtMVDHrdQFn8gILgR4MgGIIGADFEDAAiiFgABRDwAAohoABUAwBAwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAKibfwGpTtV6dkaZCAAAAABJRU5ErkJggg==\" alt=\"Aligned Health\">\n      <div><div class=\"sub\">Aligned Health</div><h1>Clinic Hub</h1></div>\n    </div>\n    <div class=\"who\">\n      <div class=\"avatar\" id=\"meAvatar\">?</div>\n      <div><div class=\"nm\" id=\"meName\"></div><div class=\"rl\" id=\"meRole\"></div></div>\n      <button class=\"btn btn-white btn-sm\" onclick=\"changeMyPassword()\">Password</button>\n      <button class=\"btn btn-white btn-sm\" onclick=\"signOut()\">Sign out</button>\n    </div>\n  </div>\n  <nav id=\"mainnav\">\n    <button data-tab=\"cleaning\" class=\"active\" onclick=\"showTab('cleaning')\">\n      <svg viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M9 11l3 3L22 4\"/><path d=\"M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11\"/></svg>\n      Cleaning <span class=\"badge soft zero\" id=\"cleanBadge\">0</span></button>\n    <button data-tab=\"supplies\" onclick=\"showTab('supplies')\">\n      <svg viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z\"/><path d=\"M3.27 6.96L12 12.01l8.73-5.05M12 22.08V12\"/></svg>\n      Supplies <span class=\"badge zero\" id=\"supBadge\">0</span></button>\n    <button data-tab=\"qc\" onclick=\"showTab('qc')\">\n      <svg viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M9 2v6L4 18a2 2 0 0 0 1.8 3h12.4A2 2 0 0 0 20 18L15 8V2\"/><path d=\"M8 2h8M7 14h10\"/></svg>\n      CLIA QC</button>\n    <button data-tab=\"meds\" onclick=\"showTab('meds')\">\n      <svg viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M10.5 20.5 3.5 13.5a4.95 4.95 0 0 1 7-7l7 7a4.95 4.95 0 0 1-7 7z\"/><path d=\"m8.5 8.5 7 7\"/></svg>\n      NDC / Lot <span class=\"badge zero\" id=\"medBadge\">0</span></button>\n    <button data-tab=\"calendar\" onclick=\"showTab('calendar')\">\n      <svg viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><rect x=\"3\" y=\"4\" width=\"18\" height=\"18\" rx=\"2\"/><path d=\"M16 2v4M8 2v4M3 10h18\"/></svg>\n      Calendar</button>\n    <button data-tab=\"pricing\" onclick=\"showTab('pricing')\">\n      <svg viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z\"/><circle cx=\"7\" cy=\"7\" r=\"1.5\"/></svg>\n      GLP Pricing</button>\n    <button data-tab=\"lablinks\" onclick=\"showTab('lablinks')\">\n      <svg viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71\"/><path d=\"M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71\"/></svg>\n      Lab Links</button>\n    <button data-tab=\"directory\" onclick=\"showTab('directory')\">\n      <svg viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M4 19.5V4.5A2.5 2.5 0 0 1 6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5z\"/><path d=\"M4 19.5A2.5 2.5 0 0 1 6.5 17H20\"/><circle cx=\"12\" cy=\"8.5\" r=\"2.2\"/><path d=\"M8.5 14c.6-1.6 2-2.4 3.5-2.4s2.9.8 3.5 2.4\"/></svg>\n      Directory</button>\n    <button data-tab=\"notes\" onclick=\"showTab('notes')\">\n      <svg viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M15.5 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V8.5L15.5 3z\"/><path d=\"M15 3v6h6\"/></svg>\n      Sticky Notes <span class=\"badge zero\" id=\"noteBadge\">0</span></button>\n    <button data-tab=\"admin\" id=\"adminNavBtn\" class=\"hidden\" onclick=\"showTab('admin')\">\n      <svg viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><circle cx=\"12\" cy=\"12\" r=\"3\"/><path d=\"M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.6 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.6a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z\"/></svg>\n      Admin</button>\n  </nav>\n</header>\n\n<main>\n  <!-- ================= CLEANING ================= -->\n  <div class=\"notebar hidden\" id=\"noteBar\" onclick=\"openNewNotes()\"><span>\ud83d\udccc <span id=\"noteBarText\"></span></span><button class=\"btn btn-white btn-sm\">Open</button></div>\n  <section id=\"tab-cleaning\" class=\"tab active\">\n    <div class=\"hero\" id=\"cleanHero\"></div>\n    <div class=\"rulebar\" id=\"cleanRule\"></div>\n    <div class=\"daychips\" id=\"dayChips\"></div>\n    <div class=\"card\" id=\"cleanList\"></div>\n\n    <div class=\"section-title\">\n      <h2>Cleaning history</h2>\n      <div class=\"toolbar\" style=\"margin:0\">\n        <input type=\"month\" id=\"histMonth\" onchange=\"loadHistory()\">\n        <button class=\"btn btn-white btn-sm\" onclick=\"exportHistoryCSV()\">Export CSV</button>\n      </div>\n    </div>\n    <div class=\"tablewrap\">\n      <table>\n        <thead><tr><th>Date</th><th>Task</th><th>Assigned</th><th>Done by</th><th>Time</th><th>Note</th></tr></thead>\n        <tbody id=\"histBody\"><tr><td colspan=\"6\" class=\"empty\">Loading\u2026</td></tr></tbody>\n      </table>\n    </div>\n  </section>\n\n  <!-- ================= SUPPLIES ================= -->\n  <section id=\"tab-supplies\" class=\"tab\">\n    <div class=\"subnav\" id=\"supnav\">\n      <button data-sub=\"inventory\" class=\"active\" onclick=\"showSub('inventory')\">Inventory</button>\n      <button data-sub=\"ordering\" onclick=\"showSub('ordering')\">Ordering <span class=\"badge zero\" id=\"orderBadge\">0</span></button>\n      <button data-sub=\"prices\" onclick=\"showSub('prices')\">Price list</button>\n      <button data-sub=\"monthly\" onclick=\"showSub('monthly')\">Ordered by month</button>\n      <button data-sub=\"balances\" onclick=\"showSub('balances')\">Balances</button>\n    </div>\n\n    <!-- inventory -->\n    <div class=\"sub\" id=\"sub-inventory\">\n      <div class=\"alertbar hidden\" id=\"orderAlert\">\n        <span>\u26a0 <span id=\"orderAlertText\"></span></span>\n        <button class=\"btn btn-flag btn-sm\" onclick=\"showSub('ordering')\">Go to Ordering</button>\n      </div>\n      <div class=\"card\">\n        <div class=\"cardhead\"><h2 id=\"itemFormTitle\">Add inventory item</h2></div>\n        <div class=\"formgrid\">\n          <div class=\"span2\"><label for=\"f-name\">Item name</label><input id=\"f-name\" placeholder=\"e.g. Nitrile gloves (M), box of 100\"></div>\n          <div><label for=\"f-category\">Category</label><input id=\"f-category\" list=\"catlist\" placeholder=\"Supplies\"><datalist id=\"catlist\"></datalist></div>\n          <div><label for=\"f-owner\">For / Assigned to</label><select id=\"f-owner\" class=\"ownerSelect\"></select></div>\n          <div><label for=\"f-qty\">Qty on hand</label><input id=\"f-qty\" type=\"number\" min=\"0\" step=\"1\" value=\"1\"></div>\n          <div><label for=\"f-price\">Unit price ($)</label><input id=\"f-price\" type=\"number\" min=\"0\" step=\"0.01\" placeholder=\"0.00\"></div>\n          <div><label for=\"f-reorder\">Reorder at qty (optional)</label><input id=\"f-reorder\" type=\"number\" min=\"0\" step=\"1\" placeholder=\"e.g. 2\"></div>\n          <div class=\"full\"><label for=\"f-notes\">Notes (optional)</label><input id=\"f-notes\" placeholder=\"Vendor, size, link, etc.\"></div>\n        </div>\n        <div class=\"formactions\">\n          <button class=\"btn btn-primary\" onclick=\"submitItem()\" id=\"itemFormBtn\">Add item</button>\n          <button class=\"btn btn-link hidden\" id=\"itemFormCancel\" onclick=\"cancelEdit()\">Cancel edit</button>\n        </div>\n      </div>\n      <div class=\"toolbar\">\n        <input type=\"search\" id=\"searchBox\" placeholder=\"Search items\u2026\" oninput=\"renderInventory()\">\n        <select id=\"filterOwner\" onchange=\"renderInventory()\"></select>\n        <select id=\"filterCat\" onchange=\"renderInventory()\"><option value=\"\">All categories</option></select>\n        <span style=\"flex:1\"></span>\n        <button class=\"btn btn-white btn-sm\" onclick=\"exportInventoryCSV()\">Export CSV</button>\n      </div>\n      <div class=\"tablewrap\">\n        <table>\n          <thead><tr><th>Item</th><th>Category</th><th>For</th><th class=\"num\">Qty</th><th class=\"num\">Unit $</th><th class=\"num\">Total $</th><th>Paid</th><th>Actions</th></tr></thead>\n          <tbody id=\"invBody\"></tbody>\n        </table>\n      </div>\n    </div>\n\n    <!-- ordering -->\n    <div class=\"sub hidden\" id=\"sub-ordering\">\n      <div class=\"orderwrap\">\n      <div class=\"card\">\n        <div class=\"cardhead\"><h2>Request an order</h2><span class=\"muted\">Jacob gets an email as soon as you submit.</span></div>\n        <div class=\"formgrid\">\n          <div class=\"span2\"><label for=\"o-item\">Item (pick existing or type a new one)</label><input id=\"o-item\" placeholder=\"Type an item, or pick one you ordered before\" list=\"itemlist\" autocomplete=\"off\" oninput=\"renderSaved()\" onkeydown=\"savedKey(event)\"><datalist id=\"itemlist\"></datalist></div>\n          <div><label for=\"o-qty\">Qty needed</label><input id=\"o-qty\" type=\"number\" min=\"1\" step=\"1\" value=\"1\" onkeydown=\"if(event.key==='Enter')submitOrder()\"></div>\n          <div><label for=\"o-assign\">Provider / Assign to *</label>\n            <select id=\"o-assign\"><option value=\"\">Select\u2026</option></select></div>\n          <div class=\"full\"><label for=\"o-note\">Note (optional)</label><input id=\"o-note\" placeholder=\"Brand, size, urgency\u2026\" onkeydown=\"if(event.key==='Enter')submitOrder()\"></div>\n        </div>\n        <div class=\"formactions\">\n          <button class=\"btn btn-flag\" onclick=\"submitOrder()\" id=\"orderBtn\">Submit order</button>\n          <span class=\"muted\" id=\"orderByHint\"></span>\n        </div>\n      </div>\n      </div>\n      <div class=\"section-title\"><h2>Order queue</h2></div>\n      <div id=\"orderList\"></div>\n    </div>\n\n    <!-- price list -->\n    <div class=\"sub hidden\" id=\"sub-prices\">\n      <div class=\"card\" id=\"plForm\">\n        <div class=\"cardhead\"><h2>Add a price</h2><span class=\"muted\">Put in the item, where it's from, and how much. Saving the same item + place again updates that price.</span></div>\n        <div class=\"formgrid\">\n          <div class=\"span2\"><label for=\"pl-item\">Item</label><input id=\"pl-item\" list=\"plItemList\" placeholder=\"e.g. Nitrile gloves, medium\" autocomplete=\"off\"><datalist id=\"plItemList\"></datalist></div>\n          <div class=\"span2\"><label for=\"pl-sup\">Where from</label><input id=\"pl-sup\" list=\"plSupList\" placeholder=\"e.g. Amazon, McKesson, Henry Schein\" autocomplete=\"off\"><datalist id=\"plSupList\"></datalist></div>\n          <div><label for=\"pl-price\">Price ($)</label><input id=\"pl-price\" inputmode=\"decimal\" placeholder=\"24.99\" onkeydown=\"if(event.key==='Enter') plSave()\"></div>\n          <div><label for=\"pl-pack\">How many for that price</label><input id=\"pl-pack\" type=\"number\" min=\"1\" step=\"1\" value=\"1\" title=\"e.g. 100 if the price is for a box of 100\" onkeydown=\"if(event.key==='Enter') plSave()\"></div>\n          <div class=\"span2\"><label for=\"pl-notes\">Notes or link (optional)</label><input id=\"pl-notes\" placeholder=\"Item #, link, shipping, size\u2026\" onkeydown=\"if(event.key==='Enter') plSave()\"></div>\n        </div>\n        <div class=\"formactions\"><button class=\"btn btn-primary\" id=\"plSaveBtn\" onclick=\"plSave()\">Save price</button></div>\n      </div>\n      <div class=\"section-title\"><h2>Price list</h2><span class=\"muted\" id=\"plCount\"></span></div>\n      <div class=\"pqtools\">\n        <input id=\"pqSearch\" placeholder=\"Search items or places\u2026\" oninput=\"renderPriceList()\">\n        <label class=\"pqonly\"><input type=\"checkbox\" id=\"pqOnly\" checked onchange=\"renderPriceList()\"> Only items with prices</label>\n      </div>\n      <div id=\"priceList\"></div>\n    </div>\n\n    <!-- monthly -->\n    <div class=\"sub hidden\" id=\"sub-monthly\">\n      <div class=\"card\">\n        <div class=\"cardhead\">\n          <h2>Ordered by month</h2>\n          <div class=\"toolbar\" style=\"margin:0\">\n            <select id=\"monthPick\" onchange=\"renderMonthly()\"></select>\n            <button class=\"btn btn-white btn-sm\" onclick=\"exportMonthCSV()\">Export month CSV</button>\n          </div>\n        </div>\n        <p class=\"muted\">Every order is saved here by the month it was marked <strong>Ordered</strong>. Pick any past month to look back.</p>\n        <div class=\"moneygrid\" id=\"monthMoney\"></div>\n        <div id=\"monthSummary\" class=\"muted\" style=\"margin-top:12px\"></div>\n      </div>\n      <div class=\"tablewrap\">\n        <table>\n          <thead><tr><th>Ordered</th><th>Item</th><th class=\"num\">Qty</th><th>For</th><th>Requested by</th><th class=\"num\">Unit $</th><th class=\"num\">Total $</th><th>Status</th></tr></thead>\n          <tbody id=\"monthBody\"></tbody>\n        </table>\n      </div>\n    </div>\n\n    <!-- balances -->\n    <div class=\"sub hidden\" id=\"sub-balances\">\n      <div class=\"balgrid\" id=\"balCards\"></div>\n      <div class=\"section-title\"><h2>Unpaid items by person</h2></div>\n      <div class=\"tablewrap\">\n        <table>\n          <thead><tr><th>For</th><th>Item</th><th class=\"num\">Qty</th><th class=\"num\">Unit $</th><th class=\"num\">Owes $</th><th></th></tr></thead>\n          <tbody id=\"balBody\"></tbody>\n        </table>\n      </div>\n    </div>\n  </section>\n\n  <!-- ================= CLIA QC ================= -->\n  <section id=\"tab-qc\" class=\"tab\">\n    <div class=\"card\">\n      <div class=\"cardhead\"><h2>Log a QC check</h2><span class=\"muted\">Records are kept at least 2 years and can't be deleted.</span></div>\n      <div class=\"formgrid\">\n        <div class=\"span2\"><label for=\"q-test\">Test / kit</label><input id=\"q-test\" list=\"qctestlist\" placeholder=\"e.g. Strep A\"><datalist id=\"qctestlist\"></datalist></div>\n        <div><label for=\"q-lot\">Lot #</label><input id=\"q-lot\" placeholder=\"Lot number\"></div>\n        <div><label for=\"q-exp\">Expiration</label><input id=\"q-exp\" type=\"date\"></div>\n        <div class=\"span2\"><label for=\"q-reason\">Reason</label>\n          <select id=\"q-reason\">\n            <option>New box opened</option>\n            <option>New lot / shipment received</option>\n            <option>Monthly QC</option>\n            <option>New staff / operator</option>\n            <option>Troubleshooting / repeat</option>\n            <option>Other</option>\n          </select></div>\n        <div><label>Positive control</label><div class=\"seg\" data-qc=\"pos\"></div></div>\n        <div><label>Negative control</label><div class=\"seg\" data-qc=\"neg\"></div></div>\n        <div class=\"full\"><label for=\"q-notes\">Notes (optional)</label><input id=\"q-notes\" placeholder=\"Anything unusual, corrective action, etc.\"></div>\n      </div>\n      <div class=\"formactions\">\n        <button class=\"btn btn-primary\" onclick=\"submitQC()\" id=\"qcBtn\">Save QC entry</button>\n        <span class=\"muted\" id=\"qcByHint\"></span>\n      </div>\n    </div>\n\n    <div class=\"section-title\">\n      <h2>QC log</h2>\n      <div class=\"toolbar\" style=\"margin:0\">\n        <input type=\"search\" id=\"qcSearch\" placeholder=\"Search test or lot\u2026\" oninput=\"renderQC()\">\n        <select id=\"qcMonth\" onchange=\"renderQC()\"></select>\n        <button class=\"btn btn-white btn-sm\" onclick=\"exportQCCSV()\">Export CSV</button>\n      </div>\n    </div>\n    <div class=\"tablewrap\">\n      <table>\n        <thead><tr><th>Date / time</th><th>Test</th><th>Lot</th><th>Exp.</th><th>Reason</th><th>Pos</th><th>Neg</th><th>Result</th><th>By</th><th>Notes</th><th></th></tr></thead>\n        <tbody id=\"qcBody\"></tbody>\n      </table>\n    </div>\n  </section>\n\n  <!-- ================= NDC / LOT ================= -->\n  <section id=\"tab-meds\" class=\"tab\">\n    <div class=\"alertbar hidden\" id=\"medAlert\"><span>\u26a0 <span id=\"medAlertText\"></span></span>\n      <button class=\"btn btn-flag btn-sm\" onclick=\"setMedFilter('soon')\">Show them</button></div>\n    <div class=\"card\">\n      <div class=\"cardhead\"><h2 id=\"medFormTitle\">Add a medication</h2><span class=\"muted\">Medication, NDC, lot number, and expiration date</span></div>\n      <div class=\"formgrid\">\n        <div class=\"span2\"><label for=\"m-name\">Medication</label><input id=\"m-name\" list=\"medNameList\" placeholder=\"e.g. Ceftriaxone 1 g vial\"><datalist id=\"medNameList\"></datalist></div>\n        <div><label for=\"m-ndc\">NDC (10-digit)</label><input id=\"m-ndc\" inputmode=\"numeric\" placeholder=\"0409-4888-02\" oninput=\"autoNdc11()\"></div>\n        <div><label for=\"m-ndc11\">NDC (11-digit / billing)</label><input id=\"m-ndc11\" inputmode=\"numeric\" placeholder=\"00409-4888-02\" oninput=\"this.dataset.auto=''\"></div>\n        <div><label for=\"m-lot\">Lot #</label><input id=\"m-lot\" placeholder=\"Lot number\"></div>\n        <div><label for=\"m-exp\">Expiration</label><input id=\"m-exp\" type=\"date\"></div>\n        <div><label for=\"m-qty\">Qty on hand (optional)</label><input id=\"m-qty\" type=\"number\" min=\"0\" step=\"1\" placeholder=\"\u2014\"></div>\n        <div><label for=\"m-loc\">Location (optional)</label><input id=\"m-loc\" list=\"medLocList\" placeholder=\"Med fridge, cabinet B\u2026\"><datalist id=\"medLocList\"></datalist></div>\n        <div class=\"full\"><label for=\"m-notes\">Notes (optional)</label><input id=\"m-notes\" placeholder=\"Manufacturer, concentration, multi-dose opened date\u2026\"></div>\n      </div>\n      <div class=\"formactions\">\n        <button class=\"btn btn-primary\" onclick=\"submitMed()\" id=\"medBtn\">Add to list</button>\n        <button class=\"btn btn-link hidden\" id=\"medCancel\" onclick=\"cancelMedEdit()\">Cancel edit</button>\n      </div>\n    </div>\n\n    <div class=\"section-title\">\n      <h2>NDC / Lot list</h2>\n      <div class=\"toolbar\" style=\"margin:0\">\n        <input type=\"search\" id=\"medSearch\" placeholder=\"Search name, NDC or lot\u2026\" oninput=\"renderMeds()\">\n        <select id=\"medFilter\" onchange=\"renderMeds()\">\n          <option value=\"\">All</option>\n          <option value=\"soon\">Expired or expiring in 60 days</option>\n          <option value=\"expired\">Expired only</option>\n        </select>\n        <button class=\"btn btn-white btn-sm\" onclick=\"exportMedsCSV()\">Export CSV</button>\n      </div>\n    </div>\n    <div class=\"tablewrap\">\n      <table>\n        <thead><tr><th>Medication</th><th>NDC (10 / 11)</th><th>Lot</th><th>Expiration</th><th>Status</th><th class=\"num\">Qty</th><th>Location</th><th>Added</th><th></th></tr></thead>\n        <tbody id=\"medBody\"></tbody>\n      </table>\n    </div>\n  </section>\n\n  <!-- ================= CALENDAR ================= -->\n  <section id=\"tab-calendar\" class=\"tab\">\n    <div class=\"card\">\n      <div class=\"calhead\">\n        <button class=\"btn btn-white navbtn\" onclick=\"calMove(-1)\" aria-label=\"Previous month\">\u2039</button>\n        <h2 id=\"calTitle\"></h2>\n        <button class=\"btn btn-white navbtn\" onclick=\"calMove(1)\" aria-label=\"Next month\">\u203a</button>\n        <button class=\"btn btn-white btn-sm\" onclick=\"calMove(0)\">Today</button>\n        <span style=\"flex:1\"></span>\n        <button class=\"btn btn-primary\" onclick=\"calAdd()\">+ Add to calendar</button>\n      </div>\n      <div class=\"callegend\" id=\"calLegend\"></div>\n      <div class=\"calmine\" id=\"calMine\"></div>\n      <div class=\"calwrap\">\n        <div class=\"calgrid\" id=\"calGrid\"></div>\n        <aside class=\"calside\"><div class=\"calsidehead\">Changes this month <span class=\"calsidecnt\" id=\"calLogCnt\"></span></div>\n          <div class=\"muted\" style=\"font-size:12px;margin-bottom:8px\">Days with a <span class=\"reddot\"></span> had something added, changed or removed. This list starts fresh each month.</div>\n          <div id=\"calLog\"></div></aside>\n      </div>\n    </div>\n    <div class=\"card agenda\">\n      <div class=\"cardhead\"><h2 id=\"agTitle\">This month</h2></div>\n      <div id=\"calAgenda\"></div>\n    </div>\n  </section>\n\n  <!-- ================= ADMIN ================= -->\n  <section id=\"tab-pricing\" class=\"tab\">\n    <div class=\"cardhead\" style=\"margin-bottom:12px\"><div><h2 style=\"margin:0\">GLP-1 Dosing + Units + Pricing</h2>\n      <div class=\"muted\" id=\"priceSub\">Clinic pricing</div></div>\n      <div id=\"priceAdminBtns\"></div></div>\n    <div id=\"priceGroups\"></div>\n    <div class=\"pricenote\" id=\"priceNote\"></div>\n  </section>\n\n  <section id=\"tab-lablinks\" class=\"tab\">\n    <div class=\"section-title\" style=\"margin-top:0\">\n      <h2>Lab Links</h2>\n      <div class=\"toolbar\" style=\"margin:0\"><button class=\"btn btn-primary btn-sm\" onclick=\"labLinkForm()\">+ Add link</button></div>\n    </div>\n    <div class=\"muted\" style=\"margin:-4px 0 12px\">Test menus and lab websites. Click a link to open it in a new tab and look up what you need.</div>\n    <div class=\"dirsearch\"><input type=\"search\" id=\"labSearch\" placeholder=\"Search links\u2026\" oninput=\"renderLabLinks()\" autocomplete=\"off\"></div>\n    <div class=\"lablist\" id=\"labList\"></div>\n  </section>\n\n  <section id=\"tab-directory\" class=\"tab\">\n    <div class=\"section-title\" style=\"margin-top:0\">\n      <h2>Directory</h2>\n      <div class=\"toolbar\" style=\"margin:0\">\n        <button class=\"btn btn-primary btn-sm\" onclick=\"contactForm()\">+ Add contact</button>\n        <button class=\"btn btn-white btn-sm\" onclick=\"exportContactsCSV()\">Export CSV</button>\n      </div>\n    </div>\n    <div class=\"dirsearch\">\n      <input type=\"search\" id=\"dirSearch\" placeholder=\"Search name, phone, fax, email, notes\u2026\" oninput=\"renderDirectory()\" autocomplete=\"off\">\n    </div>\n    <div class=\"dirchips\" id=\"dirChips\"></div>\n    <div class=\"dirgrid\" id=\"dirGrid\"></div>\n  </section>\n\n  <section id=\"tab-notes\" class=\"tab\">\n    <div class=\"walltabs walltop\" id=\"wallTabs\"></div>\n    <div class=\"card\">\n      <div class=\"cardhead\"><h2>Post a sticky note</h2><span class=\"muted\">The person gets an email and a red flag when they sign in</span></div>\n      <div class=\"formgrid\">\n        <div class=\"span2\"><label for=\"n-text\">Note</label><textarea id=\"n-text\" rows=\"3\" maxlength=\"1000\" placeholder=\"e.g. Can you order more exam table paper?\"></textarea></div>\n        <div class=\"span2\"><label>Put it on whose wall? <span class=\"muted\" style=\"font-weight:400\">\u2014 pick one or more</span></label><div class=\"wallpick\" id=\"n-walls\"></div></div>\n        <div><label>Color</label><div class=\"colorpick\" id=\"n-colors\"></div></div>\n        <div><label class=\"urgentchk\"><input type=\"checkbox\" id=\"n-urgent\"> \ud83d\udea8 Mark as URGENT</label><div class=\"muted\" style=\"font-size:12px;margin-top:4px\">They get a pop-up and alarm sound when they open the hub, and a reminder email if they haven't seen it in 30 minutes.</div></div>\n      </div>\n      <div class=\"formactions\"><button class=\"btn btn-primary\" id=\"noteBtn\" onclick=\"addNote()\">Post note</button></div>\n    </div>\n    <div class=\"wallhead\"><h2 id=\"wallTitle\" style=\"margin:0\">My wall</h2></div>\n    <div class=\"muted\" id=\"wallHint\" style=\"margin:-6px 0 14px\"></div>\n    <div id=\"noteSearchWrap\" class=\"hidden\" style=\"margin:-4px 0 14px\">\n      <input type=\"search\" id=\"noteSearch\" list=\"noteSearchPeople\" autocomplete=\"off\" placeholder=\"Search by person (e.g. Erica) or words in the note or comments\u2026\" oninput=\"renderNotes()\" style=\"font-size:15px;padding:10px 12px\">\n      <datalist id=\"noteSearchPeople\"></datalist>\n      <div class=\"muted\" id=\"noteSearchInfo\" style=\"margin-top:6px;font-size:13px\"></div>\n    </div>\n    <div class=\"notegrid\" id=\"noteGrid\"></div>\n    <div id=\"sentWrap\">\n      <div class=\"wallhead\" style=\"margin-top:26px\"><h2 style=\"margin:0\">Notes I left for others</h2></div>\n      <div class=\"muted\" style=\"margin:-6px 0 14px\">These stay here until you press Done, even after the other person finishes. Each person's \u2714 Done shows on the note.</div>\n      <div class=\"notegrid\" id=\"sentGrid\"></div>\n    </div>\n  </section>\n\n  <section id=\"tab-admin\" class=\"tab\">\n    <div class=\"card\">\n      <div class=\"cardhead\"><h2>Accounts</h2><span class=\"muted\">Only people with an account can open the hub.</span></div>\n      <div class=\"tablewrap\" style=\"box-shadow:none;margin-bottom:16px\">\n        <table>\n          <thead><tr><th>Name</th><th>Username</th><th>Email</th><th>Role</th><th></th></tr></thead>\n          <tbody id=\"usersBody\"></tbody>\n        </table>\n      </div>\n      <h3 style=\"font-size:14.5px;margin-bottom:10px\">Add an account</h3>\n      <div class=\"formgrid\">\n        <div><label for=\"u-name\">Name</label><input id=\"u-name\" placeholder=\"Erica\"></div>\n        <div><label for=\"u-user\">Username</label><input id=\"u-user\" autocapitalize=\"none\" placeholder=\"erica\"></div>\n        <div class=\"span2\"><label for=\"u-email\">Email (for daily cleaning emails)</label><input id=\"u-email\" type=\"email\" placeholder=\"name@alignedhealthmurray.com\"></div>\n        <div><label for=\"u-role\">Role</label><select id=\"u-role\"><option value=\"staff\">Staff</option><option value=\"admin\">Admin</option></select></div>\n        <div><label for=\"u-pass\">Temporary password</label><input id=\"u-pass\" placeholder=\"6+ characters\" autocomplete=\"new-password\"></div>\n      </div>\n      <div class=\"formactions\"><button class=\"btn btn-primary\" onclick=\"addUser()\">Add account</button></div>\n    </div>\n\n    <div class=\"card\">\n      <div class=\"cardhead\">\n        <h2>Cleaning schedule</h2>\n        <button class=\"btn btn-primary\" onclick=\"saveSchedule()\">Save schedule</button>\n      </div>\n      <p class=\"muted\" style=\"margin-bottom:8px\">This is the <strong>Week A</strong> schedule. Put a person next to each task. Names match staff accounts by first name or username (e.g. \"Dianne\"). Type <strong>Team</strong> for a job both people that day share (like Trash). Each person gets an email that morning with their tasks. Only admins can change this.</p>\n      <label style=\"display:flex;gap:8px;align-items:center;margin-bottom:12px;font-weight:600;text-transform:none;letter-spacing:0;font-size:14px\"><input type=\"checkbox\" id=\"rotateWeekly\" style=\"width:auto\"> Swap jobs every other week (Week B) so everyone gets a turn</label>\n      <div class=\"weekgrid\" id=\"schedEditor\"></div>\n    </div>\n\n    <div class=\"admingrid\">\n      <div class=\"card\">\n        <div class=\"cardhead\"><h2>Emails</h2><span id=\"trigPill\"></span></div>\n        <div class=\"formgrid\">\n          <div class=\"full\"><label for=\"set-email\">Send alerts to</label><input id=\"set-email\" type=\"email\"></div>\n          <div><label for=\"set-morning\">Morning reminder</label><select id=\"set-morning\" class=\"hourSelect\"></select></div>\n          <div><label for=\"set-check\">\"Not done\" check</label><select id=\"set-check\" class=\"hourSelect\"></select></div>\n          <div><label for=\"set-start\">Cleaning starts on</label><input id=\"set-start\" type=\"date\"></div>\n        </div>\n        <div class=\"formactions\"><button class=\"btn btn-primary\" onclick=\"saveEmailSettings()\">Save</button>\n          <button class=\"btn btn-white\" onclick=\"testEmail()\">Send test email</button></div>\n        <p class=\"muted\" style=\"margin-top:12px\">You get an email when: an order is requested \u00b7 someone does a task on a day they're not assigned (with their reason) \u00b7 tasks aren't done by the check time \u00b7 a QC check fails.</p>\n      </div>\n\n      <div class=\"card\">\n        <div class=\"cardhead\"><h2>Email sending</h2><span id=\"emailPill\"></span></div>\n        <p class=\"muted\" style=\"margin-bottom:12px\">Emails go out through <strong>Resend</strong> (free). Make an account at resend.com, create an API key, and paste it here. Until then, every alert is still saved in the log below.</p>\n        <div class=\"formgrid\">\n          <div class=\"full\"><label for=\"em-key\">Resend API key</label><input id=\"em-key\" autocomplete=\"off\" placeholder=\"re_\u2026\"></div>\n          <div class=\"full\"><label for=\"em-from\">From address (after you verify your domain in Resend)</label><input id=\"em-from\" placeholder=\"Clinic Hub &lt;hub@alignedhealthmurray.com&gt;\"></div>\n        </div>\n        <div class=\"formactions\"><button class=\"btn btn-primary\" onclick=\"saveEmailCfg()\">Save email setup</button></div>\n        <h3 style=\"font-size:14px;margin:16px 0 8px\">Recent emails</h3>\n        <div id=\"emailLog\" class=\"muted\"></div>\n      </div>\n\n      <div class=\"card\">\n        <div class=\"cardhead\"><h2>CLIA QC test list</h2><button class=\"btn btn-primary btn-sm\" onclick=\"saveQcTests()\">Save</button></div>\n        <label for=\"set-qctests\">Tests shown in the QC dropdown (one per line)</label>\n        <textarea id=\"set-qctests\" style=\"min-height:170px\"></textarea>\n      </div>\n\n      <div class=\"card\">\n        <div class=\"cardhead\"><h2>Import from old Aligned Inventory</h2></div>\n        <p class=\"muted\" style=\"margin-bottom:10px\">Do this once. Paste the link from your \u201cAligned Inventory\u201d Chrome bookmark.</p>\n        <label for=\"imp-url\">Old app link</label>\n        <input id=\"imp-url\" placeholder=\"https://script.google.com/macros/s/\u2026/exec\">\n        <details style=\"margin-top:10px\"><summary class=\"muted\" style=\"cursor:pointer\">Or paste exported JSON instead</summary>\n          <textarea id=\"imp-json\" style=\"margin-top:8px\" placeholder='{\"items\":[\u2026],\"orders\":[\u2026]}'></textarea>\n        </details>\n        <label class=\"check\" style=\"margin-top:10px\"><input type=\"checkbox\" id=\"imp-force\"> Import anyway (adds on top of current items)</label>\n        <div class=\"formactions\"><button class=\"btn btn-primary\" onclick=\"importOld()\">Import</button></div>\n      </div>\n\n      <div class=\"card\">\n        <div class=\"cardhead\"><h2>Backup</h2></div>\n        <p class=\"muted\" style=\"margin-bottom:12px\">Everything is stored in your Cloudflare account. Download a full copy any time for your records.</p>\n        <div class=\"formactions\" style=\"margin-top:0\"><button class=\"btn btn-white\" onclick=\"downloadBackup()\">Download full backup</button></div>\n      </div>\n    </div>\n  </section>\n</main>\n</div>\n\n<!-- modal + toast -->\n<div id=\"modalRoot\"></div>\n<div class=\"toast\" id=\"toast\"></div>\n\n<script>\n/* ============================================================\n   ALIGNED CLINIC HUB \u2014 PAGE LOGIC\n   ============================================================ */\nconst $ = id => document.getElementById(id);\nconst DAYS = ['Mon','Tue','Wed','Thu','Fri'];\nconst DAY_NAMES = {Mon:'Monday',Tue:'Tuesday',Wed:'Wednesday',Thu:'Thursday',Fri:'Friday'};\nconst money = n => '$' + (Number(n)||0).toFixed(2);\nconst esc = s => String(s ?? '').replace(/[&<>\"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','\"':'&quot;',\"'\":'&#39;'}[c]));\n\nlet TOKEN = null;\nlet D = null;                  // everything from the server\nconst ui = { tab:'cleaning', sub:'inventory', day:null, editingId:null, qcPos:'', qcNeg:'', history:[] };\n\n/* ---------- token storage (per browser) ---------- */\nfunction loadToken(){ try { return localStorage.getItem('hub_token'); } catch(e){ return null; } }\nfunction saveToken(t){ try { t ? localStorage.setItem('hub_token', t) : localStorage.removeItem('hub_token'); } catch(e){} }\nfunction loadPref(k, d){ try { return localStorage.getItem('hub_'+k) || d; } catch(e){ return d; } }\nfunction savePref(k, v){ try { localStorage.setItem('hub_'+k, v); } catch(e){} }\n\n/* ---------- server calls ---------- */\nlet busy = 0;\nfunction setBusy(delta){\n  busy = Math.max(0, busy + delta);\n  const el = $('loading');\n  if(busy){ el.classList.add('on'); } else { el.classList.remove('on'); el.style.width='100%'; setTimeout(()=>{ el.style.width=''; }, 250); }\n}\nfunction run(fn, ...args){\n  return new Promise((resolve, reject) => {\n    setBusy(1);\n    google.script.run\n      .withSuccessHandler(r => { setBusy(-1); if(r && r.ok) resolve(r.data); else reject(Object.assign(new Error((r && r.message) || 'Something went wrong.'), { code: r && r.error })); })\n      .withFailureHandler(e => { setBusy(-1); reject(new Error('Could not reach the server. Check your internet and try again.')); })\n      [fn](...args);\n  });\n}\nasync function call(action, payload){\n  try {\n    return await run('api', TOKEN, action, payload || {});\n  } catch(e){\n    if(e.code === 'auth'){ saveToken(null); TOKEN = null; showAuth(); toast('Please sign in again.', true); }\n    throw e;\n  }\n}\nasync function act(action, payload, okMsg){\n  try {\n    const res = await call(action, payload);\n    if(okMsg) toast(okMsg);\n    return res;\n  } catch(e){\n    if(e.code !== 'auth') toast(e.message, true);\n    return null;\n  }\n}\n\n/* ---------- toast + modal ---------- */\nlet toastTimer;\nfunction toast(msg, bad){\n  const t = $('toast'); t.textContent = msg; t.classList.toggle('bad', !!bad); t.classList.add('show');\n  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), bad ? 5000 : 2600);\n}\nlet modalOpen = false;\nfunction ask(opts){\n  return new Promise(resolve => {\n    modalOpen = true;\n    const fields = opts.fields || [];\n    const root = $('modalRoot');\n    root.innerHTML = '<div class=\"modal-bg\"><div class=\"modal\" role=\"dialog\" aria-modal=\"true\">'\n      + '<h3>' + esc(opts.title || '') + '</h3>'\n      + (opts.message ? '<div class=\"msg\">' + esc(opts.message) + '</div>' : '')\n      + fields.map((f,i) => '<div class=\"field\"><label for=\"mf'+i+'\">'+esc(f.label)+'</label>'\n          + (f.type === 'textarea'\n              ? '<textarea id=\"mf'+i+'\" placeholder=\"'+esc(f.placeholder||'')+'\">'+esc(f.value||'')+'</textarea>'\n              : f.type === 'select'\n                ? '<select id=\"mf'+i+'\">' + f.options.map(o => '<option value=\"'+esc(o.value)+'\"'+(o.value===f.value?' selected':'')+'>'+esc(o.label)+'</option>').join('') + '</select>'\n                : '<input id=\"mf'+i+'\" type=\"'+(f.type||'text')+'\" value=\"'+esc(f.value ?? '')+'\" placeholder=\"'+esc(f.placeholder||'')+'\"'+(f.type==='number'?' step=\"'+(f.step||'1')+'\" min=\"0\"':'')+'>')\n          + '</div>').join('')\n      + '<div class=\"err\" id=\"modalErr\" style=\"text-align:left\"></div>'\n      + '<div class=\"acts\">'\n      + (opts.noCancel ? '' : '<button class=\"btn btn-white\" id=\"mCancel\">Cancel</button>')\n      + '<button class=\"btn '+(opts.danger ? 'btn-flag' : 'btn-primary')+'\" id=\"mOk\">'+esc(opts.okText || 'OK')+'</button>'\n      + '</div></div></div>';\n    const close = val => { root.innerHTML = ''; modalOpen = false; resolve(val); };\n    const ok = () => {\n      const out = {};\n      for(let i=0;i<fields.length;i++){\n        const v = $('mf'+i).value.trim();\n        if(fields[i].required && v.length < (fields[i].min || 1)){\n          $('modalErr').textContent = fields[i].requiredMsg || ('Please fill in: ' + fields[i].label);\n          $('mf'+i).focus(); return;\n        }\n        out[fields[i].id] = v;\n      }\n      close(out);\n    };\n    $('mOk').onclick = ok;\n    if($('mCancel')) $('mCancel').onclick = () => close(null);\n    root.querySelector('.modal-bg').addEventListener('click', e => { if(e.target.classList.contains('modal-bg') && !opts.noCancel) close(null); });\n    root.querySelector('.modal').addEventListener('keydown', e => {\n      if(e.key === 'Escape' && !opts.noCancel) close(null);\n      if(e.key === 'Enter' && e.target.tagName === 'INPUT') { e.preventDefault(); ok(); }\n    });\n    setTimeout(() => { const f = $('mf0') || $('mOk'); f && f.focus(); }, 30);\n  });\n}\nconst confirmBox = (title, message, okText, danger) => ask({ title, message, okText: okText || 'OK', danger }).then(r => r !== null);\n\n/* ---------- dates ---------- */\nconst parseYmd = s => { const [y,m,d] = String(s).split('-').map(Number); return new Date(y, m-1, d, 12); };\nconst fmtTime = iso => iso ? new Date(iso).toLocaleTimeString([], {hour:'numeric', minute:'2-digit'}) : '';\nconst fmtDate = iso => iso ? new Date(iso).toLocaleDateString([], {month:'short', day:'numeric', year:'numeric'}) : '';\nconst fmtDateTime = iso => iso ? fmtDate(iso) + ' ' + fmtTime(iso) : '';\nconst fmtYmd = s => s ? parseYmd(s).toLocaleDateString([], {month:'short', day:'numeric'}) : '';\nconst fmtYmdLong = s => s ? parseYmd(s).toLocaleDateString([], {weekday:'long', month:'long', day:'numeric'}) : '';\nconst monthKey = iso => { if(!iso) return ''; const d = new Date(iso); return isNaN(d) ? '' : d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0'); };\nconst monthLabel = k => { if(!/^\\d{4}-\\d{2}$/.test(k||'')) return k||''; const [y,m] = k.split('-').map(Number); return new Date(y, m-1, 1).toLocaleString([], {month:'long', year:'numeric'}); };\nconst thisMonth = () => monthKey(new Date().toISOString());\n\n/* =========================================================\n   AUTH\n   ========================================================= */\nfunction showAuth(){ $('screen-app').classList.add('hidden'); $('screen-auth').classList.remove('hidden'); }\nfunction showApp(){ $('screen-auth').classList.add('hidden'); $('screen-app').classList.remove('hidden'); }\n\n$('loginForm').addEventListener('submit', async e => {\n  e.preventDefault();\n  $('loginErr').textContent = ''; $('loginBtn').disabled = true;\n  try {\n    const r = await run('login', $('l-user').value, $('l-pass').value);\n    TOKEN = r.token; saveToken(TOKEN); $('l-pass').value = '';\n    await boot();\n  } catch(err){ $('loginErr').textContent = err.message; }\n  $('loginBtn').disabled = false;\n});\n\n$('setupForm').addEventListener('submit', async e => {\n  e.preventDefault();\n  $('setupErr').textContent = ''; $('setupBtn').disabled = true;\n  try {\n    const r = await run('setupAdmin', $('s-code').value, { name:$('s-name').value, username:$('s-user').value, email:$('s-email').value, password:$('s-pass').value });\n    TOKEN = r.token; saveToken(TOKEN);\n    await boot();\n    toast('Welcome! Add your staff in the Admin tab.');\n    showTab('admin');\n  } catch(err){ $('setupErr').textContent = err.message; }\n  $('setupBtn').disabled = false;\n});\n\nasync function signOut(){\n  const t = TOKEN; TOKEN = null; saveToken(null); D = null; $('toast').classList.remove('show'); setTabBadge(0);\n  try { await run('logout', t); } catch(e){}\n  $('loginForm').classList.remove('hidden'); $('setupForm').classList.add('hidden');\n  $('authLead').textContent = 'Sign in to continue';\n  showAuth();\n}\n\nasync function changeMyPassword(){\n  const r = await ask({ title:'Change your password', okText:'Change password', fields:[\n    { id:'current', label:'Current password', type:'password', required:true },\n    { id:'next', label:'New password (6+ characters)', type:'password', required:true, min:6, requiredMsg:'New password must be at least 6 characters.' }\n  ]});\n  if(!r) return;\n  await act('changePassword', r, 'Password changed.');\n}\n\n/* =========================================================\n   BOOT + REFRESH\n   ========================================================= */\nasync function start(){\n  TOKEN = loadToken();\n  if(TOKEN){\n    try { await boot(); return; } catch(e){ /* fall through to sign in */ }\n  }\n  try {\n    const st = await run('appStatus');\n    if(st.needsSetup){\n      $('loginForm').classList.add('hidden'); $('setupForm').classList.remove('hidden');\n      $('authLead').textContent = 'First-time setup \u2014 create the admin account';\n    }\n  } catch(e){ $('loginErr').textContent = e.message; }\n  showAuth();\n}\n\nasync function boot(){\n  D = await call('bootstrap');\n  showApp();\n  const me = D.me;\n  $('meName').textContent = me.name;\n  $('meRole').textContent = me.role === 'admin' ? 'Admin' : 'Staff';\n  $('meAvatar').textContent = (me.name || '?').trim().charAt(0).toUpperCase();\n  $('adminNavBtn').classList.toggle('hidden', me.role !== 'admin');\n  $('orderByHint').textContent = 'Requested by: ' + me.name;\n  $('qcByHint').textContent = 'Logged by: ' + me.name + ' \u00b7 time stamped automatically';\n  if(!ui.day) ui.day = D.todayKey || 'Fri';\n  setupStaticSelects();\n  if(!$('histMonth').value) $('histMonth').value = thisMonth();\n  renderAll();\n  if(me.role === 'admin') renderAdmin();\n  loadHistory();\n  const lastTab = loadPref('tab', 'cleaning');\n  showTab(lastTab === 'admin' && me.role !== 'admin' ? 'cleaning' : lastTab, true);\n  showSub(loadPref('sub', 'inventory'));\n}\n\nlet lastRefresh = 0;\nasync function refresh(){\n  if(!TOKEN || !D || modalOpen || ui.editingId || medEditingId) return;\n  // keep the tab's red number current even when you're on another tab, just less often\n  if(document.hidden && Date.now() - lastRefresh < 110000) return;\n  lastRefresh = Date.now();\n  if(document.activeElement && document.activeElement.id === 'n-text') return;\n  try {\n    const fresh = await run('api', TOKEN, 'bootstrap', {});\n    const keepAdmin = D.settings;\n    D = fresh; if(!D.settings) D.settings = keepAdmin;\n    renderAll();\n  } catch(e){ if(e.code === 'auth'){ saveToken(null); TOKEN = null; showAuth(); } }\n}\nsetInterval(refresh, 45000);\ndocument.addEventListener('visibilitychange', () => { if(!document.hidden) refresh(); });\n\nfunction renderAll(){\n  renderCleaning();\n  renderSupplies();\n  renderQC();\n  renderMeds();\n  renderDirectory();\n  renderLabLinks();\n  renderCalendar();\n  renderPricing();\n  renderNotes();\n}\n\n/* =========================================================\n   STICKY NOTES\n   ========================================================= */\nconst NOTE_COLORS = { yellow:'#FFF4A8', pink:'#FFD6E3', blue:'#D3EAFF', green:'#D6F5D6', nyellow:'#FAFF00', npink:'#FF5CC8', ngreen:'#39FF88', norange:'#FF9F1C', nblue:'#2EE6FF', npurple:'#C77DFF', nred:'#FF4D6D', nlime:'#C6FF1A' };\nlet noteColor = loadPref('noteColor', 'yellow'); // remembers the last color you picked\nif(!NOTE_COLORS[noteColor]) noteColor = 'yellow';\nconst noteArchived = n => !!(n.done || n.deleted);\nconst noteKey = n => n.groupId || n.id;\n/** \"9:42 AM\" today, otherwise \"Nov 2\" */\nfunction seenWhen(iso){ const d = new Date(iso); if(isNaN(d)) return ''; return d.toDateString() === new Date().toDateString() ? d.toLocaleTimeString([], { hour:'numeric', minute:'2-digit' }) : d.toLocaleDateString([], { month:'short', day:'numeric' }); }\nconst noteWalls = n => n.walls ? String(n.walls).split(',') : [n.wall];\nfunction myOpenNotes(){ return (D.notes || []).filter(n => n.wall === D.me.username && !noteArchived(n)); }\nfunction myNewNotes(){ return (D.notes || []).filter(n => n.wall === D.me.username && !noteArchived(n) && !n.seenAt); }\n/** replies on notes I left on someone else's wall */\nfunction myNewReplies(){ return dedupe((D.notes || []).filter(n => n.fromUser === D.me.username && n.authorFlag && !noteArchived(n))); }\nfunction pickWall(v){ if(v === 'sent') v = 'mine'; ui.noteView = v; renderNotes(); if(ui.tab === 'notes'){ if(v === 'mine'){ markNotesSeen(); markRepliesSeen(); } } }\nfunction openNewNotes(){ showTab('notes'); pickWall('mine'); }\nlet replyTimer = null;\nfunction markRepliesSeen(){\n  if(!myNewReplies().length) return;\n  clearTimeout(replyTimer);\n  replyTimer = setTimeout(async () => { try { const r = await call('noteSeen', { view:'sent' }); if(r){ applyNotes(r); } } catch(e){} }, 4000);\n}\nlet seenTimer = null;\nfunction markNotesSeen(){\n  if(!myNewNotes().length) return;\n  clearTimeout(seenTimer);\n  seenTimer = setTimeout(async () => { try { const r = await call('noteSeen', {}); if(r){ applyNotes(r); } } catch(e){} }, 4000);\n}\nfunction applyNotes(r){ if(!r) return; D.notes = r.notes; D.noteComments = r.noteComments || []; if(r.noteReads) D.noteReads = r.noteReads; if(ui.tab === 'notes') renderNotes(); else renderNotesBadges(); }\nfunction renderNotesBadges(){\n  // open notes on your wall keep counting until they are marked Done (just looking doesn't clear them)\n  // only notes other people left on YOUR wall count; notes you left for others never add to the number\n  const open = myOpenNotes().length, fresh = myNewNotes().length, total = open;\n  $('noteBadge').textContent = total; $('noteBadge').classList.toggle('zero', total === 0);\n  $('noteBar').classList.toggle('hidden', total === 0 || ui.tab === 'notes');\n  const parts = [];\n  if(open) parts.push(open + ' open sticky note' + (open === 1 ? '' : 's') + ' on your wall' + (fresh ? ' (' + fresh + ' new)' : '') + ' to finish');\n  $('noteBarText').textContent = 'You have ' + parts.join(' and ');\n  updateTabBadge();\n}\n/* ---------- red number on the browser tab ---------- */\nfunction myOpenTaskCount(){\n  if(!D || !D.me) return 0;\n  const me = D.me.username;\n  let n = 0;\n  const day = D.todayKey;\n  if(day && !(D.closedDates || []).includes(D.today) && !(D.startDate && D.today < D.startDate)){\n    (sched(day).tasks || []).forEach(t => {\n      const recs = cleanRecs(D.today, t);\n      if(isMyTask(day, t) && recs.length < SIGNOFFS_NEEDED && !recs.some(r => r.doneBy === me)) n++;\n    });\n  }\n  (D.carryOver || []).forEach(c => { if((c.users || []).includes(me) && !c.recs.some(r => r.doneBy === me)) n++; });\n  return n;\n}\nlet tabIconBase = null, tabBadgeLast = -1;\nfunction setTabBadge(count){\n  document.title = (count ? '(' + count + ') ' : '') + 'Aligned Clinic Hub';\n  if(count === tabBadgeLast) return;\n  tabBadgeLast = count;\n  try { if(navigator.setAppBadge) (count ? navigator.setAppBadge(count) : navigator.clearAppBadge()).catch(() => {}); } catch(e){}\n  const c = document.createElement('canvas'); c.width = c.height = 64;\n  const g = c.getContext('2d');\n  // clinic icon: blue rounded square with a white cross\n  g.fillStyle = '#2E7CC4'; g.beginPath(); g.roundRect ? g.roundRect(2, 2, 60, 60, 14) : g.rect(2, 2, 60, 60); g.fill();\n  g.fillStyle = '#fff'; g.fillRect(25, 12, 14, 40); g.fillRect(12, 25, 40, 14);\n  if(count){\n    const txt = count > 99 ? '99+' : String(count);\n    const r = txt.length > 1 ? 20 : 17;\n    g.fillStyle = '#E02424'; g.beginPath(); g.arc(64 - r, r, r, 0, Math.PI * 2); g.fill();\n    g.lineWidth = 3; g.strokeStyle = '#fff'; g.stroke();\n    g.fillStyle = '#fff'; g.font = 'bold ' + (txt.length > 2 ? 18 : txt.length > 1 ? 24 : 28) + 'px Arial, sans-serif';\n    g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(txt, 64 - r, r + 2);\n  }\n  let link = document.querySelector('link[rel=\"icon\"]');\n  if(!link){ link = document.createElement('link'); link.rel = 'icon'; document.head.appendChild(link); }\n  link.type = 'image/png'; link.href = c.toDataURL('image/png');\n}\nfunction updateTabBadge(){\n  if(!D || !TOKEN){ setTabBadge(0); return; }\n  setTabBadge(myOpenTaskCount() + myOpenNotes().length);\n  if(myUrgent().length) document.title = '\ud83d\udea8 ' + document.title;\n  setTimeout(checkUrgent, 300);\n}\n/* ---------- URGENT sticky notes: popup + sound + desktop alert until \"Got it\" ---------- */\nfunction myUrgent(){ return (D && D.notes || []).filter(n => n.wall === D.me.username && n.urgent && !n.ackAt && !noteArchived(n)); }\nfunction urgentBeep(){\n  try {\n    const ctx = new (window.AudioContext || window.webkitAudioContext)();\n    [0, 0.28, 0.56].forEach(t => { const o = ctx.createOscillator(), g = ctx.createGain(); o.type = 'square'; o.frequency.value = 880;\n      g.gain.setValueAtTime(0.0001, ctx.currentTime + t); g.gain.exponentialRampToValueAtTime(0.25, ctx.currentTime + t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + t + 0.2);\n      o.connect(g); g.connect(ctx.destination); o.start(ctx.currentTime + t); o.stop(ctx.currentTime + t + 0.22); });\n  } catch(e){}\n}\nfunction checkUrgent(){\n  if(!D || !TOKEN) return;\n  const list = myUrgent();\n  if(!list.length || modalOpen) return;\n  ui.urgentAlerted = ui.urgentAlerted || {};\n  const fresh = list.filter(n => !ui.urgentAlerted[n.id]);\n  if(fresh.length){\n    fresh.forEach(n => ui.urgentAlerted[n.id] = 1);\n    urgentBeep();\n    try { if(document.hidden && 'Notification' in window && Notification.permission === 'granted')\n      new Notification('\ud83d\udea8 Urgent sticky note from ' + fresh[0].fromName, { body: fresh[0].text.slice(0, 140), tag: 'urgent-' + fresh[0].id }); } catch(e){}\n  }\n  showUrgentModal(list);\n}\nfunction showUrgentModal(list){\n  modalOpen = true; ui.urgentOpen = true;\n  const askPerm = ('Notification' in window) && Notification.permission === 'default';\n  $('modalRoot').innerHTML = '<div class=\"modal-bg urgentbg\"><div class=\"modal urgentmodal\" role=\"alertdialog\" aria-modal=\"true\">'\n    + '<div class=\"urgenthead\">\ud83d\udea8 URGENT sticky note' + (list.length > 1 ? 's (' + list.length + ')' : '') + '</div>'\n    + list.map(n => '<div class=\"urgentnote\"><div class=\"ntext\">' + esc(n.text) + '</div><div class=\"nmeta\">From <strong>' + esc(n.fromName) + '</strong> \u00b7 ' + esc(fmtDateTime(n.createdAt)) + '</div></div>').join('')\n    + (askPerm ? '<label class=\"urgentperm\"><input type=\"checkbox\" id=\"urgPerm\" checked> Also alert me on this computer when the hub is in the background</label>' : '')\n    + '<div class=\"acts\"><button class=\"btn btn-white\" id=\"urgOpen\">Open my wall</button><button class=\"btn btn-flag\" id=\"urgOk\">Got it</button></div></div></div>';\n  const ack = async go => {\n    if($('urgPerm') && $('urgPerm').checked){ try { Notification.requestPermission(); } catch(e){} }\n    $('modalRoot').innerHTML = ''; modalOpen = false; ui.urgentOpen = false;\n    const r = await call('noteAck', { ids: list.map(n => n.id) }).catch(() => null);\n    if(r) applyNotes(r);\n    if(go){ showTab('notes'); pickWall('mine'); }\n  };\n  $('urgOk').onclick = () => ack(false); $('urgOpen').onclick = () => ack(true);\n}\n\n/** one card per note, even if it was posted to several walls */\nfunction dedupe(list){ const seen = {}; return list.filter(n => { const k = noteKey(n); if(seen[k]) return false; seen[k] = 1; return true; }); }\nfunction renderNotes(){\n  if(!D) return;\n  const me = D.me.username, admin = D.me.role === 'admin';\n  const users = (D.users || []).slice().sort((a,b) => a.username === me ? -1 : b.username === me ? 1 : a.name.localeCompare(b.name));\n  const notes = D.notes || [];\n  if(!['mine','all','archive'].includes(ui.noteView) || (ui.noteView === 'all' && !admin)) ui.noteView = 'mine';\n  const mineList = notes.filter(n => n.wall === me && !noteArchived(n));\n  // notes I left for others stay on my list until *I* press Done \u2014 even after they finish their part\n  const hiddenForMe = n => String(n.hiddenFor || '').split(',').includes(me);\n  const myOpenCopy = n => notes.some(x => noteKey(x) === noteKey(n) && x.wall === me && !noteArchived(x));\n  const allDeleted = n => notes.filter(x => noteKey(x) === noteKey(n)).every(x => x.deleted);\n  const sentKeys = {};\n  const sentList = dedupe(notes.filter(n => n.fromUser === me && noteWalls(n).some(w => w !== me) && !hiddenForMe(n) && !myOpenCopy(n) && !allDeleted(n))\n    .sort((a,b) => (unreadComments(b) ? 1 : 0) - (unreadComments(a) ? 1 : 0) || noteArchived(a) - noteArchived(b)));\n  sentList.forEach(n => { sentKeys[noteKey(n)] = 1; });\n  // archive: copies I took off my own wall, plus notes that are finished on every wall\n  const allClosed = n => notes.filter(x => noteKey(x) === noteKey(n)).every(noteArchived);\n  const archList = dedupe(notes.filter(n => noteArchived(n) && !sentKeys[noteKey(n)] && (n.wall === me || allClosed(n)))\n    .sort((a,b) => (a.wall === me ? 0 : 1) - (b.wall === me ? 0 : 1)));\n  const allOpen = notes.filter(n => !noteArchived(n));\n  if(ui.allWall && !users.find(u => u.username === ui.allWall)) ui.allWall = '';\n  const allList = ui.allWall ? allOpen.filter(n => n.wall === ui.allWall) : dedupe(allOpen);\n  const newCount = myNewNotes().length;\n  const tab = (v, label, cnt, red) => '<button class=\"' + (ui.noteView === v ? 'on' : '') + '\" onclick=\"pickWall(\\'' + v + '\\')\">' + label + (cnt ? '<span class=\"cnt\"' + (red ? ' style=\"background:var(--flag);color:#fff\"' : '') + '>' + cnt + '</span>' : '') + '</button>';\n  const replyCount = myNewReplies().length;\n  $('wallTabs').innerHTML = tab('mine', 'My notes', newCount || mineList.length, !!newCount)\n    + (admin ? tab('all', 'All walls (admin)', dedupe(allOpen).length) : '') + tab('archive', 'Archive', 0);\n  $('wallTitle').textContent = ui.noteView === 'mine' ? 'My wall' : ui.noteView === 'all' ? 'All walls' : 'Archive';\n  $('wallHint').innerHTML = ui.noteView === 'all'\n    ? 'Every open note on every wall. Show: <select onchange=\"ui.allWall=this.value; renderNotes()\" style=\"display:inline-block;width:auto;padding:4px 8px\">'\n      + '<option value=\"\">Everyone</option>' + users.map(u => '<option value=\"' + esc(u.username) + '\"' + (ui.allWall === u.username ? ' selected' : '') + '>' + esc(u.name) + '\\'s wall</option>').join('') + '</select>'\n    : esc(ui.noteView === 'mine' ? 'Only you, whoever wrote each note, and admins can see these.'\n    : ui.noteView === 'sent' ? 'Notes you posted on other people\\'s walls. You can add to them or comment.'\n    : admin ? 'Completed and deleted notes from everyone. Only admins can reopen or permanently remove them.'\n            : 'Completed and deleted notes you were part of. These can\\'t be changed. Ask an admin if something needs to be reopened.');\n  // post form\n  if(!ui.noteWalls) ui.noteWalls = []; // nobody (not even you) is picked until you choose\n  ui.noteWalls = ui.noteWalls.filter(w => users.find(u => u.username === w));\n  $('n-walls').innerHTML = users.map(u => { const on = ui.noteWalls.includes(u.username);\n      return '<label class=\"' + (on ? 'on' : '') + '\"><input type=\"checkbox\" ' + (on ? 'checked' : '') + ' onchange=\"toggleNoteWall(\\'' + esc(u.username) + '\\', this.checked)\">' + (u.username === me ? 'Me' : esc(u.name)) + '</label>'; }).join('')\n    + '<button type=\"button\" class=\"allbtn\" onclick=\"allNoteWalls()\">' + (ui.noteWalls.length === users.length ? 'Clear' : 'Everyone') + '</button>';\n  $('n-colors').innerHTML = Object.keys(NOTE_COLORS).map(c => '<button type=\"button\" title=\"' + (c[0] === 'n' ? 'Neon ' + c.slice(1) : c) + '\" class=\"' + (c === noteColor ? 'on' : '') + '\" style=\"background:' + NOTE_COLORS[c] + '\" onclick=\"noteColor=\\'' + c + '\\'; savePref(\\'noteColor\\', noteColor); renderNotes()\"></button>').join('');\n  // cards\n  const nameOf = u => u === me ? 'You' : userName(u);\n  const comments = D.noteComments || [];\n  const card = (n, section) => {\n    // in \"Notes I left\" a note stays open for me until I press Done, even if everyone else finished\n    const arch = section === 'sent' ? false : noteArchived(n);\n    const canClose = !arch && (admin || n.fromUser === me || noteWalls(n).includes(me));\n    const all = comments.filter(c => c.noteKey === noteKey(n)).sort((a,b) => a.at < b.at ? -1 : 1);\n    const adds = all.filter(c => c.kind === 'addition'), cs = all.filter(c => c.kind !== 'addition');\n    const isNew = !arch && ((section !== 'sent' && ui.noteView === 'mine' && n.wall === me && !n.seenAt) || (section === 'sent' && n.fromUser === me && n.authorFlag));\n    const newLabel = cs.some(c => c.byUser !== me) ? 'NEW REPLY' : 'NEW';\n    const unread = unreadComments(n);\n    const id = esc(n.id);\n    let acts = '';\n    if(!arch){\n      const mineCopy = copyOn(n, me), canDone = n.fromUser === me || !!(mineCopy && !noteArchived(mineCopy));\n      acts = (canDone ? '<button onclick=\"noteDone(\\'' + id + '\\', true)\">\u2713 Done</button>' : '')\n      if(section === 'sent' && allClosed(n)) acts = '<button onclick=\"noteDone(\\'' + id + '\\', true)\">\u2713 Done \u2014 clear it off my list</button>';\n      else acts = acts\n        + (n.fromUser === me ? '<button onclick=\"noteEdit(\\'' + id + '\\')\">\u270e Add to note</button>' : '')\n        + '<button onclick=\"noteAddPeople(\\'' + id + '\\')\">\ud83d\udc65 Add person</button>'\n        + (canClose ? '<button onclick=\"noteDelete(\\'' + id + '\\')\">Delete</button>' : '');\n    } else if(admin){\n      acts = '<button onclick=\"noteDone(\\'' + id + '\\', false)\">\u21ba Reopen</button><button onclick=\"notePurge(\\'' + id + '\\')\">Remove forever</button>';\n    }\n    return '<div class=\"sticky ' + esc(n.color || 'yellow') + (n.deleted ? ' isdel' : n.done ? ' isdone' : '') + (n.urgent && !arch ? ' urgent' : '') + '\">'\n      + (n.urgent ? '<div class=\"urgenttag\">\ud83d\udea8 URGENT' + (n.wall === me && !n.ackAt && !arch ? ' \u2014 not acknowledged' : '') + '</div>' : '')\n      + (unread ? '<span class=\"cmtflag\" onclick=\"openChat(\\'' + id + '\\')\" title=\"Open the new comments\">\ud83d\udcac ' + unread + ' new comment' + (unread === 1 ? '' : 's') + '</span>' : '')\n      + (isNew && !unread ? '<span class=\"newflag\">' + newLabel + '</span>' : '')\n      + (arch ? '<div class=\"nstatus ' + (n.deleted ? 'del' : 'ok') + '\">' + (n.deleted ? '\ud83d\uddd1 Deleted by ' + esc(n.deletedBy) + ' \u00b7 ' + esc(fmtDateTime(n.deletedAt)) : '\u2713 Completed by ' + esc(n.doneBy) + ' \u00b7 ' + esc(fmtDateTime(n.doneAt))) + '</div>' : '')\n      + '<div class=\"ntext\">' + esc(n.text) + '</div>'\n      + adds.map(c => '<div class=\"nadd\">+ ' + esc(c.text) + '<small>added ' + esc(fmtDateTime(c.at)) + '</small></div>').join('')\n      + '<div class=\"nmeta\">From <strong>' + esc(n.fromUser === me ? 'You' : n.fromName) + '</strong> \u2192 ' + noteWalls(n).map(w => { const c = copyOn(n, w);\n          return esc(nameOf(w)) + (c && c.done ? ' <span class=\"wst ok\" title=\"Done\">\u2714 Done</span>' : c && c.deleted ? ' <span class=\"wst del\" title=\"Took it off their wall\">removed</span>'\n            : w === n.fromUser ? '' : c && c.seenAt ? ' <span class=\"wst seen\" title=\"Seen ' + esc(fmtDateTime(c.seenAt)) + '\">\u2713 Seen ' + esc(seenWhen(c.seenAt)) + '</span>'\n            : c && c.firstSeenAt ? ' <span class=\"wst seen\" title=\"Saw the note ' + esc(fmtDateTime(c.firstSeenAt)) + ', has not looked since the latest comment\">\u2713 Seen \u00b7 new reply unread</span>'\n            : ' <span class=\"wst unseen\" title=\"Has not opened it yet\">not seen yet</span>'); }).join(', ') + '<br>' + esc(fmtDateTime(n.createdAt)) + '</div>'\n      + '<div class=\"nact\"><button onclick=\"openChat(\\'' + id + '\\')\">\ud83d\udcac Comments' + (cs.length ? ' (' + cs.length + ')' : '') + (unread ? '<span class=\"cmtnew\">' + unread + ' new</span>' : '') + '</button>' + acts + '</div>'\n      + '</div>';\n  };\n  let list = ui.noteView === 'mine' ? mineList : ui.noteView === 'all' ? allList : archList;\n  // admin search: every note a person is part of (on their wall, wrote it, commented, finished it), open AND finished\n  const showSearch = admin && (ui.noteView === 'all' || ui.noteView === 'archive');\n  $('noteSearchWrap').classList.toggle('hidden', !showSearch);\n  const sq = showSearch ? ($('noteSearch').value || '').trim().toLowerCase() : '';\n  if(showSearch) $('noteSearchPeople').innerHTML = users.map(u => '<option value=\"' + esc(u.name) + '\">').join('');\n  if(sq){\n    const words = sq.split(/\\s+/);\n    const hay = n => {\n      const grp = notes.filter(x => noteKey(x) === noteKey(n));\n      const cs = (D.noteComments || []).filter(c => c.noteKey === noteKey(n));\n      return [n.text, n.fromName, userName(n.fromUser)]\n        .concat(grp.map(x => userName(x.wall)), grp.map(x => x.doneBy || ''), cs.map(c => c.byName + ' ' + c.text))\n        .join(' ').toLowerCase();\n    };\n    const pool = ui.noteView === 'archive' ? archList : dedupe(notes.slice().sort((a,b) => noteArchived(a) - noteArchived(b)));   // show a copy that's still open when there is one\n    list = dedupe(pool.filter(n => words.every(w => hay(n).includes(w))));\n    const openN = list.filter(n => !allClosed(n)).length;\n    $('noteSearchInfo').textContent = list.length + ' note' + (list.length === 1 ? '' : 's') + ' found' + (ui.noteView === 'all' ? ' \u2014 ' + openN + ' still open, ' + (list.length - openN) + ' finished (open ones first)' : '') + '.';\n  } else if(showSearch) $('noteSearchInfo').textContent = '';\n  list = list.slice().sort((a,b) => {\n    const ka = ui.noteView === 'archive' ? (a.deletedAt || a.doneAt) : a.createdAt, kb = ui.noteView === 'archive' ? (b.deletedAt || b.doneAt) : b.createdAt;\n    if(sq && allClosed(a) !== allClosed(b)) return allClosed(a) ? 1 : -1;   // search: open notes first\n    if(ui.noteView !== 'archive' && !!a.urgent !== !!b.urgent) return a.urgent ? -1 : 1;   // urgent first\n    if(ui.noteView !== 'archive' && !!unreadComments(a) !== !!unreadComments(b)) return unreadComments(a) ? -1 : 1;   // then new comments\n    return ka < kb ? 1 : -1; });\n  $('noteGrid').innerHTML = list.length ? list.map(n => card(n)).join('')\n    : '<div class=\"emptymsg\">' + (ui.noteView === 'mine' ? 'No sticky notes on your wall.' : ui.noteView === 'all' ? 'No open notes.' : 'Nothing in the archive yet.') + '</div>';\n  const showSent = ui.noteView === 'mine';\n  $('sentWrap').classList.toggle('hidden', !showSent);\n  if(showSent){\n    $('sentGrid').innerHTML = sentList.length ? sentList.map(n => card(n, 'sent')).join('') : '<div class=\"emptymsg\">You haven\\'t left any notes for anyone.</div>';\n  }\n  renderNotesBadges();\n}\nasync function addNote(){\n  const text = $('n-text').value.trim();\n  if(!text){ toast('Write something on the sticky note.', true); return; }\n  const walls = (ui.noteWalls || []).slice();\n  if(!walls.length){ toast('Pick at least one wall.', true); return; }\n  const others = walls.filter(w => w !== D.me.username).map(userName);\n  const urgent = $('n-urgent').checked;\n  const res = await act('noteAdd', { text, walls, color: noteColor, urgent }, (urgent ? '\ud83d\udea8 Urgent note posted. ' : 'Note posted. ') + (others.length ? others.join(', ') + (others.length === 1 ? ' was' : ' were') + ' emailed.' : ''));\n  if(res){ $('n-text').value = ''; $('n-urgent').checked = false; ui.noteView = 'mine'; applyNotes(res); }\n}\nfunction toggleNoteWall(w, on){\n  ui.noteWalls = (ui.noteWalls || []).filter(x => x !== w);\n  if(on) ui.noteWalls.push(w);\n  renderNotes();\n}\nfunction allNoteWalls(){\n  const all = (D.users || []).map(u => u.username);\n  ui.noteWalls = (ui.noteWalls || []).length === all.length ? [] : all;\n  renderNotes();\n}\nasync function noteAddPeople(id){\n  const n = findNote(id); if(!n) return;\n  const on = noteWalls(n);\n  const others = (D.users || []).filter(u => !on.includes(u.username)).sort((a,b) => a.name.localeCompare(b.name));\n  if(!others.length){ toast('Everyone is already on this note.'); return; }\n  modalOpen = true;\n  $('modalRoot').innerHTML = '<div class=\"modal-bg\" onclick=\"if(event.target===this) closeAddPeople()\"><div class=\"modal\" role=\"dialog\" aria-modal=\"true\">'\n    + '<h3>Add someone to this note</h3>'\n    + '<div class=\"msg\">Already on it: ' + esc(on.map(w => w === D.me.username ? 'You' : userName(w)).join(', ')) + '.\\nThey get the note on their wall, an email, and can see and reply to all the comments.</div>'\n    + '<div class=\"wallpick\" id=\"apList\">' + others.map(u => '<label><input type=\"checkbox\" value=\"' + esc(u.username) + '\" onchange=\"this.parentNode.classList.toggle(\\'on\\', this.checked)\">' + esc(u.name) + '</label>').join('') + '</div>'\n    + '<div class=\"acts\"><button class=\"btn btn-white\" onclick=\"closeAddPeople()\">Cancel</button><button class=\"btn btn-primary\" id=\"apOk\">Add</button></div>'\n    + '</div></div>';\n  $('apOk').onclick = async () => {\n    const walls = [...document.querySelectorAll('#apList input:checked')].map(i => i.value);\n    if(!walls.length){ toast('Pick at least one person.', true); return; }\n    $('apOk').disabled = true;\n    const res = await act('noteAddPeople', { id, walls }, 'Added ' + walls.map(userName).join(', ') + ' \u2014 they were emailed.');\n    closeAddPeople();\n    applyNotes(res);\n  };\n}\nfunction closeAddPeople(){ $('modalRoot').innerHTML = ''; modalOpen = false; }\nfunction findNote(id){ return (D.notes || []).find(n => n.id === id); }\nasync function noteEdit(id){\n  const n = findNote(id); if(!n) return;\n  const r = await ask({ title:'Add to your note', message:'Your original note stays exactly as written. What you add here shows underneath it, with the time. Everyone on the note gets an email.\\n\\nOriginal: \"' + n.text.slice(0, 200) + (n.text.length > 200 ? '\u2026' : '') + '\"', okText:'Add',\n    fields:[{ id:'text', label:'Add', type:'textarea', placeholder:'e.g. Also need the large size', required:true }] });\n  if(!r) return;\n  applyNotes(await act('noteEdit', { id, text: r.text }, 'Added to your note.'));\n}\n/* ---------- comments chat box ---------- */\nlet chatTimer = null;\nfunction noteComment(id){ openChat(id); }\n/** comments from other people since I last opened this note's comments */\nfunction unreadComments(n){\n  const r = D.noteReads || {}, me = D.me.username;\n  const since = [r[noteKey(n)] || '', r._since || ''].sort().pop();\n  if(!since) return 0;\n  return (D.noteComments || []).filter(c => c.noteKey === noteKey(n) && c.kind !== 'addition' && c.byUser !== me && c.at > since).length;\n}\nfunction markChatRead(id){\n  const n = findNote(id); if(!n) return;\n  D.noteReads = D.noteReads || {}; D.noteReads[noteKey(n)] = new Date().toISOString();\n  call('noteRead', { id }).then(r => { if(r && r.noteReads) D.noteReads = r.noteReads; if(ui.tab === 'notes' && !ui.chatId) renderNotes(); }).catch(() => {});\n}\nfunction openChat(id){\n  const n = findNote(id); if(!n) return;\n  if(unreadComments(n)) markChatRead(id);\n  ui.chatId = id; modalOpen = true;\n  const arch = noteArchived(n);\n  $('modalRoot').innerHTML = '<div class=\"modal-bg\" onclick=\"if(event.target===this) closeChat()\"><div class=\"modal chatmodal\" role=\"dialog\" aria-modal=\"true\">'\n    + '<div class=\"chathead\"><div class=\"cnote sticky ' + esc(n.color || 'yellow') + '\" style=\"transform:none;min-height:0;box-shadow:none\">' + esc(n.text) + '</div><button class=\"cx\" onclick=\"closeChat()\" aria-label=\"Close\">\u00d7</button></div>'\n    + '<div class=\"chatlog\" id=\"chatLog\"></div>'\n    + (arch ? '<div class=\"chatlocked\">This note is in the archive, so comments are read-only.</div>'\n      : '<div id=\"chatPic\"></div><div class=\"chatin\"><button class=\"btn btn-white chatcam\" title=\"Add a picture\" onclick=\"$(\\'chatFile\\').click()\">\ud83d\udcf7</button><input type=\"file\" id=\"chatFile\" accept=\"image/*\" class=\"hidden\" onchange=\"chatPickFile(this)\">'\n        + '<textarea id=\"chatText\" rows=\"1\" placeholder=\"Type a message, or paste a picture\u2026\" onpaste=\"chatPaste(event)\" onkeydown=\"if(event.key===\\'Enter\\' && !event.shiftKey){ event.preventDefault(); sendChat(); }\"></textarea><button class=\"btn btn-primary\" id=\"chatSend\" onclick=\"sendChat()\">Send</button></div>')\n    + '</div></div>';\n  renderChat();\n  if(!arch) setTimeout(() => { const t = $('chatText'); if(t) t.focus(); }, 50);\n  clearInterval(chatTimer);\n  chatTimer = setInterval(async () => {   // pick up replies while the chat is open\n    if(!ui.chatId || document.hidden) return;\n    try { const fresh = await run('api', TOKEN, 'bootstrap', {}); D.notes = fresh.notes; D.noteComments = fresh.noteComments || []; if(fresh.noteReads) D.noteReads = fresh.noteReads;\n      const cn = findNote(ui.chatId); if(cn && unreadComments(cn)) markChatRead(ui.chatId); renderChat(); } catch(e){}\n  }, 15000);\n}\nfunction renderChat(){\n  const log = $('chatLog'); if(!log || !ui.chatId) return;\n  const n = findNote(ui.chatId); if(!n){ closeChat(); return; }\n  const me = D.me.username;\n  const cs = (D.noteComments || []).filter(c => c.noteKey === noteKey(n) && c.kind !== 'addition').sort((a,b) => a.at < b.at ? -1 : 1);\n  const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 40;\n  log.innerHTML = cs.length ? cs.map(c => '<div class=\"chatmsg' + (c.byUser === me ? ' mine' : '') + (c.img ? ' haspic' : '') + '\">'\n      + (c.img ? '<img class=\"chatimg\" data-fid=\"' + esc(c.img) + '\" alt=\"Picture\" onclick=\"openPic(this.dataset.fid)\">' : '') + esc(c.text)\n      + '<small>' + esc(c.byUser === me ? 'You' : c.byName) + ' \u00b7 ' + esc(fmtDateTime(c.at)) + '</small></div>').join('')\n    : '<div class=\"chatempty\">No comments yet.<br>Everyone on this note gets an email when you write one.</div>';\n  if(atBottom || !log.dataset.ready){ log.scrollTop = log.scrollHeight; log.dataset.ready = '1'; }\n  loadChatPics(atBottom || !log.dataset.seen);\n  log.dataset.seen = '1';\n}\n/* ---------- pictures in comments ---------- */\nui.picCache = ui.picCache || {};\nasync function picUrl(fid){\n  if(ui.picCache[fid]) return ui.picCache[fid];\n  const r = await fetch('/file/get', { method:'POST', headers:{ 'content-type':'application/json' }, body: JSON.stringify({ t: TOKEN, fileId: fid }) });\n  if(!r.ok) throw new Error('Picture not found');\n  return (ui.picCache[fid] = URL.createObjectURL(await r.blob()));\n}\nfunction loadChatPics(stick){\n  document.querySelectorAll('#chatLog img.chatimg:not([src])').forEach(async im => {\n    try { im.src = await picUrl(im.dataset.fid); im.onload = () => { const log = $('chatLog'); if(stick && log) log.scrollTop = log.scrollHeight; }; }\n    catch(e){ im.replaceWith(Object.assign(document.createElement('div'), { className:'muted', textContent:'(picture unavailable)' })); }\n  });\n}\nasync function openPic(fid){\n  try { const u = await picUrl(fid); const w = window.open(u, '_blank'); if(!w) location.href = u; } catch(e){ toast('Could not open the picture.', true); }\n}\nasync function chatSetPic(file){\n  if(!file || !/^image\\//.test(file.type)){ toast('Only pictures can be added.', true); return; }\n  try {\n    const p = /gif/.test(file.type) ? { data: await fileToDataUrl(file), type: file.type } : await shrinkImage(file);\n    ui.chatPic = p;\n    $('chatPic').innerHTML = '<div class=\"chatpicprev\"><img src=\"' + p.data + '\" alt=\"\"><span>Picture ready to send</span><button class=\"btn btn-link btn-sm\" onclick=\"chatClearPic()\">Remove</button></div>';\n    $('chatText').focus();\n  } catch(e){ toast(e.message, true); }\n}\nfunction chatClearPic(){ ui.chatPic = null; if($('chatPic')) $('chatPic').innerHTML = ''; }\nfunction chatPickFile(inp){ const f = inp.files && inp.files[0]; inp.value = ''; if(f) chatSetPic(f); }\nfunction chatPaste(e){\n  const items = (e.clipboardData && e.clipboardData.items) || [];\n  for(const it of items){ if(it.kind === 'file' && /^image\\//.test(it.type)){ e.preventDefault(); chatSetPic(it.getAsFile()); return; } }\n}\nfunction newFileId(){ const a = new Uint8Array(16); crypto.getRandomValues(a); return [...a].map(b => b.toString(16).padStart(2, '0')).join(''); }\nfunction fileToDataUrl(f){ return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(new Error('Could not read the picture.')); r.readAsDataURL(f); }); }\nasync function shrinkImage(f){\n  const url = await fileToDataUrl(f);\n  const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('That picture could not be opened.')); i.src = url; });\n  const max = 1800, sc = Math.min(1, max / Math.max(img.width, img.height));\n  const c = document.createElement('canvas'); c.width = Math.round(img.width * sc); c.height = Math.round(img.height * sc);\n  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);\n  return { data: c.toDataURL('image/jpeg', 0.85), type: 'image/jpeg' };\n}\nasync function sendChat(){\n  const t = $('chatText'); if(!t) return;\n  const text = t.value.trim(), pic = ui.chatPic;\n  if(!text && !pic) return;\n  $('chatSend').disabled = true;\n  let img = '';\n  if(pic){\n    $('chatSend').textContent = 'Sending\u2026';\n    try {\n      img = newFileId();\n      const up = await fetch('/file/put', { method:'POST', headers:{ 'content-type':'application/json' }, body: JSON.stringify({ t: TOKEN, fileId: img, type: pic.type, data: pic.data }) });\n      const uj = await up.json().catch(() => ({}));\n      if(!up.ok || !uj.ok) throw new Error(uj.message || 'The picture did not upload.');\n    } catch(e){ toast(e.message, true); if($('chatSend')){ $('chatSend').disabled = false; $('chatSend').textContent = 'Send'; } return; }\n  }\n  const res = await act('noteComment', { id: ui.chatId, text, img }, 'Sent.');\n  if($('chatSend')){ $('chatSend').disabled = false; $('chatSend').textContent = 'Send'; }\n  if(res){\n    t.value = ''; t.focus(); chatClearPic();\n    D.notes = res.notes; D.noteComments = res.noteComments || []; if(res.noteReads) D.noteReads = res.noteReads;\n    renderNotes(); renderChat();\n    const log = $('chatLog'); if(log) log.scrollTop = log.scrollHeight;\n  }\n}\ndocument.addEventListener('keydown', e => { if(e.key === 'Escape' && ui.chatId) closeChat(); });\nfunction closeChat(){\n  clearInterval(chatTimer); chatTimer = null; ui.chatId = null; ui.chatPic = null;\n  $('modalRoot').innerHTML = ''; modalOpen = false;\n  if(D) renderNotes();\n}\n/** the copy of a shared note that sits on a given person's wall */\nfunction copyOn(n, wall){ return (D.notes || []).find(x => noteKey(x) === noteKey(n) && x.wall === wall); }\nfunction openCopies(n){ return (D.notes || []).filter(x => noteKey(x) === noteKey(n) && !noteArchived(x)); }\n/** shared note \u2192 ask \"just me\" or \"everyone\" */\nfunction scopeBox(title, verbMine, verbAll, danger, scopeMsg){\n  return new Promise(resolve => {\n    modalOpen = true;\n    const close = v => { $('modalRoot').innerHTML = ''; modalOpen = false; resolve(v); };\n    $('modalRoot').innerHTML = '<div class=\"modal-bg\"><div class=\"modal\" role=\"dialog\" aria-modal=\"true\"><h3>' + esc(title) + '</h3>'\n      + '<div class=\"msg\">' + esc(scopeMsg || 'This note is on more than one wall. Only an admin can reopen it from the archive.') + '</div>'\n      + '<div class=\"scopebtns\"><button class=\"btn btn-primary\" id=\"scMine\">' + esc(verbMine) + '</button>'\n      + '<button class=\"btn ' + (danger ? 'btn-flag' : 'btn-white') + '\" id=\"scAll\">' + esc(verbAll) + '</button>'\n      + '<button class=\"btn btn-link\" id=\"scCancel\">Cancel</button></div></div></div>';\n    $('scMine').onclick = () => close('mine'); $('scAll').onclick = () => close('all'); $('scCancel').onclick = () => close(null);\n  });\n}\nasync function noteDone(id, done){\n  if(!done){ applyNotes(await act('noteDone', { id, done }, 'Reopened.')); return; }\n  const n = findNote(id); if(!n) return;\n  // Done only ever takes it off YOUR wall (or your \"Notes I left\" list). Everyone else presses Done themselves.\n  const me = D.me.username, mine = copyOn(n, me), onMine = !!(mine && !noteArchived(mine));\n  const others = openCopies(n).filter(x => x.wall !== me).map(x => userName(x.wall).split(' ')[0]);\n  const othersTxt = others.length ? others.join(', ').replace(/, ([^,]*)$/, ' and $1') : '';\n  applyNotes(await act('noteDone', { id: onMine ? mine.id : id, done: true, scope: 'mine' },\n    others.length ? 'Done \u2713 \u2014 still on ' + othersTxt + '\\'s wall until they press Done.' : 'Done \u2713 \u2014 moved to the archive.'));\n}\nasync function noteDelete(id){\n  const n = findNote(id); if(!n) return;\n  const me = D.me.username, shared = openCopies(n).length > 1, mine = copyOn(n, me), onMine = !!(mine && !noteArchived(mine));\n  const canAll = isAdmin() || n.fromUser === me;\n  let scope = onMine ? 'mine' : 'all';\n  if(shared && onMine && canAll){\n    scope = await scopeBox('Delete this sticky note?', 'Take it off my wall only', 'Delete it for everyone', true);\n    if(!scope) return;\n  } else if(!await confirmBox('Delete this sticky note?', shared && onMine ? 'It comes off YOUR wall only. Everyone else keeps it. It stays in your archive.' : shared ? 'It comes off every wall it is still on and is kept in the archive.' : 'It is kept in the archive. Only an admin can reopen it.', 'Delete', true)) return;\n  const mid = scope === 'mine' && mine ? mine.id : id;\n  applyNotes(await act('noteDelete', { id: mid, scope }, scope === 'mine' && shared ? 'Taken off your wall. Everyone else still has it.' : 'Note deleted \u2014 kept in the archive.'));\n}\nasync function notePurge(id){\n  if(!await confirmBox('Remove forever?', 'This permanently erases the note and its comments from the archive. This cannot be undone.', 'Remove forever', true)) return;\n  applyNotes(await act('notePurge', { id }, 'Removed from the archive.'));\n}\n\n/* ---------- calendar ---------- */\nconst EV_KINDS = { off:'Day off', rep:'Drug rep lunch', meeting:'Meeting', other:'Other' };\nconst pad2 = n => String(n).padStart(2, '0');\nconst ymdOf = d => d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());\nfunction calMonth(){ if(!ui.calMonth) ui.calMonth = (D.today || ymdOf(new Date())).slice(0, 7); return ui.calMonth; }\nfunction calMove(n){\n  if(n === 0) ui.calMonth = (D.today || ymdOf(new Date())).slice(0, 7);\n  else { const [y, m] = calMonth().split('-').map(Number); const d = new Date(y, m - 1 + n, 1, 12); ui.calMonth = d.getFullYear() + '-' + pad2(d.getMonth() + 1); }\n  renderCalendar();\n}\nconst evEnd = e => e.endDate || e.date;\nconst evLabel = e => (EV_ICON[e.kind] ? EV_ICON[e.kind] + ' ' : '') + (e.kind === 'off' ? (e.byName + ' off' + (e.title ? ' \u2014 ' + e.title : ''))\n  : e.kind === 'rep' ? (e.title || 'Rep lunch') : e.title);\n/* ---------- one color per person (Jacob = neon green by default) ---------- */\nconst CAL_COLORS = ['ngreen','nblue','npink','norange','npurple','nyellow','nred','nlime','green','blue','pink','yellow'];\nconst EV_ICON = { off:'\ud83c\udf34', rep:'\ud83c\udf7d', meeting:'\ud83d\udc65', other:'\ud83d\udccc' };\nfunction personColors(){\n  const set = Object.assign({}, D.calColors || {});\n  if(!set.jacob) set.jacob = 'ngreen';   // Jacob: neon green\n  const erica = (D.users || []).find(u => u.username === 'erica' || /^erica\\b/i.test(u.name || ''));\n  if(erica && !set[erica.username]) set[erica.username] = 'npink';   // Erica: neon pink\n  const used = new Set(Object.values(set));\n  const names = [...new Set((D.users || []).map(u => u.username).concat((D.events || []).map(e => e.byUser)))].filter(Boolean).sort();\n  const free = CAL_COLORS.filter(c => !used.has(c));\n  names.forEach(u => { if(!set[u]) set[u] = free.length ? free.shift() : CAL_COLORS[names.indexOf(u) % CAL_COLORS.length]; });\n  return set;\n}\nfunction evStyle(e){ const c = NOTE_COLORS[personColors()[e.byUser]] || '#E5E9EF'; return 'background:' + c + ';border-color:rgba(0,0,0,.35);color:#1a1a1a'; }\nasync function setCalColor(user, color){\n  const res = await act('calColor', { user, color }, userName(user) + '\\'s calendar color is saved.');\n  if(res){ D.calColors = res.calColors; renderCalendar(); }\n}\nasync function pickCalColor(user){\n  if(D.me.role !== 'admin') return;\n  const cur = personColors()[user];\n  modalOpen = true;\n  $('modalRoot').innerHTML = '<div class=\"modal-bg\" onclick=\"if(event.target===this){ $(\\'modalRoot\\').innerHTML=\\'\\'; modalOpen=false; }\"><div class=\"modal\" role=\"dialog\" aria-modal=\"true\">'\n    + '<h3>Calendar color for ' + esc(user === D.me.username ? 'you' : userName(user)) + '</h3>'\n    + '<div class=\"calmine\" style=\"margin:10px 0 4px\">' + CAL_COLORS.map(c => '<button type=\"button\" title=\"' + (c[0] === 'n' ? 'Neon ' + c.slice(1) : c) + '\" class=\"' + (cur === c ? 'on' : '') + '\" style=\"width:34px;height:34px;background:' + NOTE_COLORS[c] + '\" data-c=\"' + c + '\"></button>').join('') + '</div>'\n    + '<div class=\"acts\"><button class=\"btn btn-white\" id=\"ccCancel\">Cancel</button></div></div></div>';\n  $('ccCancel').onclick = () => { $('modalRoot').innerHTML = ''; modalOpen = false; };\n  document.querySelectorAll('#modalRoot .calmine button').forEach(b => b.onclick = async () => { $('modalRoot').innerHTML = ''; modalOpen = false; await setCalColor(user, b.dataset.c); });\n}\nfunction addDaysStr(ymd, n){ const d = new Date(ymd + 'T12:00:00'); d.setDate(d.getDate() + n); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }\nfunction renderCalLog(){\n  const log = D.calLog || [];\n  $('calLogCnt').textContent = log.length || '';\n  const verb = { added:'added', changed:'changed', deleted:'removed' };\n  ui.calLogDates = log.map(c => c.date);\n  $('calLog').innerHTML = log.length ? log.map((c, i) => {\n      const what = (EV_ICON[c.kind] ? EV_ICON[c.kind] + ' ' : '') + (c.kind === 'off' ? c.owner + ' off' + (c.title ? ' \u2014 ' + c.title : '') : (c.title || 'entry'));\n      const when = new Date(c.date + 'T12:00:00').toLocaleDateString([], { weekday:'short', month:'short', day:'numeric' }) + (c.endDate && c.endDate !== c.date ? ' \u2013 ' + new Date(c.endDate + 'T12:00:00').toLocaleDateString([], { month:'short', day:'numeric' }) : '');\n      return '<div class=\"calchg ' + esc(c.action) + '\" onclick=\"ui.calMonth = ui.calLogDates[' + i + '].slice(0, 7); renderCalendar()\">'\n        + '<div><strong>' + esc(c.byUser === D.me.username ? 'You' : c.by) + '</strong> ' + esc(verb[c.action] || c.action) + ' <span class=\"calchgwhat\">' + esc(what) + '</span></div>'\n        + '<div class=\"calchgmeta\">For ' + esc(when) + ' \u00b7 ' + esc(fmtDateTime(c.at)) + '</div></div>';\n    }).join('')\n    : '<div class=\"muted\" style=\"font-size:13px\">Nothing has changed on the calendar yet this month.</div>';\n}\n/** \"Added by Jerry on Nov 12, 2026, 12:30 PM \u00b7 edited Nov 13\" */\nfunction addedLine(e){\n  const who = e.byUser === D.me.username ? 'you' : (e.byName || 'someone');\n  const at = e.createdAt ? ' on ' + fmtDateTime(e.createdAt) : '';\n  const edited = e.updatedAt && e.createdAt && (new Date(e.updatedAt) - new Date(e.createdAt)) > 60000\n    ? ' \u00b7 edited ' + new Date(e.updatedAt).toLocaleDateString([], { month:'short', day:'numeric' }) : '';\n  return 'Added by ' + who + at + edited;\n}\nconst canEditEv = e => D.me.role === 'admin' || e.byUser === D.me.username;\nfunction evOn(ymd){\n  return (D.events || []).filter(e => e.date <= ymd && evEnd(e) >= ymd)\n    .sort((a,b) => (a.kind === 'off' ? 0 : 1) - (b.kind === 'off' ? 0 : 1) || String(a.time).localeCompare(String(b.time)) || a.createdAt.localeCompare(b.createdAt));\n}\nfunction renderCalendar(){\n  if(!D || !$('calGrid')) return;\n  const [y, m] = calMonth().split('-').map(Number);\n  const first = new Date(y, m - 1, 1, 12);\n  $('calTitle').textContent = first.toLocaleDateString([], { month:'long', year:'numeric' });\n  // red marks + \"Changes this month\" side panel\n  const changedDays = {};\n  (D.calLog || []).forEach(c => { const end = c.endDate && c.endDate > c.date ? c.endDate : c.date; for(let d = c.date; d <= end; d = addDaysStr(d, 1)) changedDays[d] = 1; });\n  renderCalLog();\n  // legend: everyone's color + pick your own\n  const pc = personColors(), me = D.me.username;\n  const people = (D.users || []).slice().sort((a,b) => a.username === me ? -1 : b.username === me ? 1 : a.name.localeCompare(b.name));\n  const admin = D.me.role === 'admin';\n  $('calLegend').innerHTML = people.map(u => '<span' + (u.username === me ? ' class=\"me\"' : '') + (admin ? ' class=\"ccpick\" title=\"Change color\" onclick=\"pickCalColor(\\'' + esc(u.username) + '\\')\"' : '') + '><i style=\"background:' + (NOTE_COLORS[pc[u.username]] || '#ddd') + '\"></i>' + esc(u.username === me ? 'You' : u.name) + '</span>').join('')\n    + '<span class=\"muted\">\u00b7 \ud83c\udf34 day off \u00b7 \ud83c\udf7d rep lunch \u00b7 \ud83d\udc65 meeting \u00b7 \ud83d\udccc other</span>';\n  $('calMine').innerHTML = (admin ? '<span>Admin: tap a name above to change that person\\'s color.</span> ' : '')\n    + '<span class=\"muted\">Tap a day to add something. You can only change or delete what you added.</span>';\n  const start = new Date(first); start.setDate(1 - first.getDay());\n  const today = D.today || ymdOf(new Date());\n  let html = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].map(d => '<div class=\"caldow\">' + d + '</div>').join('');\n  const weeks = Math.ceil((first.getDay() + new Date(y, m, 0).getDate()) / 7);\n  for(let i = 0; i < weeks * 7; i++){\n    const d = new Date(start); d.setDate(start.getDate() + i);\n    const ymd = ymdOf(d), other = d.getMonth() !== m - 1, wk = d.getDay() === 0 || d.getDay() === 6;\n    html += '<div class=\"calday' + (other ? ' other' : '') + (wk ? ' weekend' : '') + (ymd === today ? ' today' : '') + (changedDays[ymd] ? ' changed' : '') + '\" onclick=\"calAdd(\\'' + ymd + '\\')\"' + (changedDays[ymd] ? ' title=\"Changed this month\"' : '') + '>'\n      + '<span class=\"dn\">' + d.getDate() + '</span>'\n      + evOn(ymd).map(e => '<div class=\"evchip\" style=\"' + evStyle(e) + '\" title=\"' + esc(evLabel(e) + (e.time ? ' \u00b7 ' + e.time : '') + '\\n' + addedLine(e)) + '\" onclick=\"event.stopPropagation(); calOpen(\\'' + esc(e.id) + '\\')\">' + esc((e.time && e.kind !== 'off' ? e.time + ' ' : '') + evLabel(e)) + '</div>').join('')\n      + '</div>';\n  }\n  $('calGrid').innerHTML = html;\n  // agenda for the month\n  const mStart = calMonth() + '-01', mEnd = calMonth() + '-' + pad2(new Date(y, m, 0).getDate());\n  const list = (D.events || []).filter(e => e.date <= mEnd && evEnd(e) >= mStart).sort((a,b) => a.date.localeCompare(b.date) || String(a.time).localeCompare(String(b.time)));\n  $('agTitle').textContent = 'In ' + first.toLocaleDateString([], { month:'long' });\n  $('calAgenda').innerHTML = list.length ? list.map(e => '<div class=\"agrow\">'\n      + '<div class=\"agd\">' + esc(fmtYmd(e.date)) + (e.endDate ? '<small>through ' + esc(fmtYmd(e.endDate)) + '</small>' : '') + (e.time ? '<small>' + esc(e.time) + '</small>' : '') + '</div>'\n      + '<div class=\"agt\"><span class=\"evchip\" style=\"' + evStyle(e) + '\">' + esc(evLabel(e)) + '</span>'\n      + '<div class=\"agm\">' + (e.notes ? esc(e.notes) + '\\n' : '') + '<span class=\"agadded\">' + esc(addedLine(e)) + '</span></div></div>'\n      + '<div class=\"aga\">' + (canEditEv(e) ? '<button class=\"btn btn-white btn-sm\" onclick=\"calEdit(\\'' + esc(e.id) + '\\')\">Edit</button><button class=\"btn btn-white btn-sm\" onclick=\"calDelete(\\'' + esc(e.id) + '\\')\">Delete</button>' : '') + '</div>'\n      + '</div>').join('')\n    : '<div class=\"emptymsg\">Nothing on the calendar this month yet.</div>';\n}\nfunction calForm(e, date){\n  return [\n    { id:'kind', label:'What is it?', type:'select', value: e ? e.kind : 'off', options: Object.keys(EV_KINDS).map(k => ({ value:k, label:EV_KINDS[k] })) },\n    { id:'date', label:'Date', type:'date', value: e ? e.date : (date || D.today), required:true },\n    { id:'endDate', label:'Through (optional \u2014 for more than one day)', type:'date', value: e ? e.endDate : '' },\n    { id:'time', label:'Time (optional)', value: e ? e.time : '', placeholder:'e.g. 12:00 PM' },\n    { id:'title', label:'Details \u2014 rep / company, or what it is (optional for days off)', value: e ? e.title : '', placeholder:'e.g. Pfizer \u2014 lunch for 6' },\n    { id:'notes', label:'Notes (optional)', type:'textarea', value: e ? e.notes : '', placeholder:'e.g. Bringing Mexican food, needs the break room' }\n  ];\n}\n/* Staff can't add anything 3 days out or less (on the 20th, the 23rd is too soon). Admins can. */\nconst CAL_MIN_NOTICE_DAYS = 4;\nfunction calTooSoon(ymd){ return !isAdmin() && Math.round((parseYmd(ymd) - parseYmd(D.today)) / 864e5) < CAL_MIN_NOTICE_DAYS; }\nfunction calEarliest(){ const d = parseYmd(D.today); d.setDate(d.getDate() + CAL_MIN_NOTICE_DAYS); return ymdOf(d); }\nasync function calShortNotice(ymd){\n  await ask({ title:'Short notice \u2014 please ask in person', okText:'OK', noCancel:true,\n    message: parseYmd(ymd).toLocaleDateString([], { weekday:'long', month:'long', day:'numeric' }) + ' is 3 days out or less, so it can\\'t be added to the calendar.\\n\\nThis is short notice: you must ask off in person.\\n\\nThe soonest date you can add is ' + parseYmd(calEarliest()).toLocaleDateString([], { weekday:'long', month:'long', day:'numeric' }) + '.',\n    fields: [] });\n}\nasync function calAdd(date){\n  if(date && calTooSoon(date)){ await calShortNotice(date); return; }\n  const r = await ask({ title:'Add to calendar', message:'Days off show with your name. Only you (or an admin) can change or delete it later.' + (isAdmin() ? '' : '\\nAnything 3 days out or less must be asked off in person.'), okText:'Add', fields: calForm(null, date || (isAdmin() ? '' : calEarliest())) });\n  if(!r) return;\n  if(calTooSoon(r.date)){ await calShortNotice(r.date); return; }\n  const res = await act('eventSave', r, 'Added to the calendar.');\n  if(res){ D.events = res.events; if(res.calLog) D.calLog = res.calLog; if(r.date) ui.calMonth = r.date.slice(0, 7); renderCalendar(); }\n}\nasync function calEdit(id){\n  const e = (D.events || []).find(x => x.id === id); if(!e || !canEditEv(e)) return;\n  const r = await ask({ title:'Edit calendar entry', okText:'Save', message: addedLine(e), fields: calForm(e) });\n  if(!r) return;\n  if(r.date !== e.date && calTooSoon(r.date)){ await calShortNotice(r.date); return; }\n  r.id = id;\n  const res = await act('eventSave', r, 'Saved.');\n  if(res){ D.events = res.events; if(res.calLog) D.calLog = res.calLog; renderCalendar(); }\n}\nasync function calDelete(id){\n  const e = (D.events || []).find(x => x.id === id); if(!e || !canEditEv(e)) return;\n  if(!await confirmBox('Delete this?', evLabel(e) + ' \u2014 ' + fmtYmd(e.date) + (e.endDate ? ' through ' + fmtYmd(e.endDate) : ''), 'Delete', true)) return;\n  const res = await act('eventDelete', { id }, 'Deleted.');\n  if(res){ D.events = res.events; if(res.calLog) D.calLog = res.calLog; renderCalendar(); }\n}\nasync function calOpen(id){\n  const e = (D.events || []).find(x => x.id === id); if(!e) return;\n  if(canEditEv(e)) return calEdit(id);\n  await ask({ title: EV_KINDS[e.kind] || 'Calendar', okText:'Close', noCancel:false,\n    message: evLabel(e) + '\\n' + fmtYmd(e.date) + (e.endDate ? ' through ' + fmtYmd(e.endDate) : '') + (e.time ? ' \u00b7 ' + e.time : '')\n      + (e.notes ? '\\n\\n' + e.notes : '') + '\\n\\n' + addedLine(e) + '. Only they (or an admin) can change it.' });\n}\n/* =========================================================\n   GLP PRICING (view for everyone, edit for admins)\n   ========================================================= */\nfunction renderPricing(){\n  if(!D) return;\n  const P = D.pricing || { rows: [], note: '' };\n  const admin = D.me.role === 'admin';\n  const groups = [];\n  P.rows.forEach(r => { let g = groups.find(x => x.name === r.grp); if(!g){ g = { name: r.grp, rows: [] }; groups.push(g); } g.rows.push(r); });\n  const last = P.rows.filter(r => r.updatedAt).sort((a,b) => a.updatedAt < b.updatedAt ? 1 : -1)[0];\n  $('priceSub').textContent = 'Prices per 4-week vial \u00b7 ' + (admin ? 'You can edit this (admin)' : 'View only. Ask an admin to change pricing')\n    + (last ? ' \u00b7 Last changed ' + fmtDateTime(last.updatedAt) + ' by ' + last.updatedBy : '');\n  $('priceAdminBtns').innerHTML = admin ? '<button class=\"btn btn-primary btn-sm\" onclick=\"priceEdit(null, \\'\\', true)\">+ New medication group</button> <button class=\"btn btn-white btn-sm\" onclick=\"priceNoteEdit()\">Edit footnote</button>' : '';\n  const money = v => v === '' || v == null ? '\u2014' : '$' + (Number(v) % 1 ? Number(v).toFixed(2) : Number(v));\n  ui.priceGroups = groups.map(g => g.name);\n  $('priceGroups').innerHTML = groups.length ? groups.map((g, gi) => '<div class=\"pricegrp\"><h3>' + esc(g.name)\n      + (admin ? '<button class=\"btn btn-link btn-sm\" onclick=\"priceEdit(null, ui.priceGroups[' + gi + '])\">+ Add row</button>' : '') + '</h3>'\n      + '<div class=\"tablewrap\"><table><thead><tr><th>Code</th><th>Commercial dose</th><th class=\"num\">Units</th><th class=\"num\">Price</th><th class=\"num\">Dose (mg)</th><th class=\"num\">Vol. (mL)</th><th>Vial size</th>' + (admin ? '<th></th>' : '') + '</tr></thead><tbody>'\n      + g.rows.map(r => '<tr><td class=\"code\">' + esc(r.code) + '</td><td>' + esc(r.dose || '\u2014') + '</td><td class=\"num\">' + esc(r.units || '\u2014') + '</td><td class=\"num price\">' + esc(money(r.price)) + '</td><td class=\"num\">' + esc(r.doseMg || '\u2014') + '</td><td class=\"num\">' + esc(r.volMl || '\u2014') + '</td><td>' + esc(r.vial || '\u2014') + '</td>'\n        + (admin ? '<td class=\"act\"><button class=\"btn btn-link btn-sm\" onclick=\"priceEdit(\\'' + esc(r.id) + '\\')\">Edit</button><button class=\"btn btn-link btn-sm\" style=\"color:var(--flag)\" onclick=\"priceDelete(\\'' + esc(r.id) + '\\')\">Delete</button></td>' : '') + '</tr>').join('')\n      + '</tbody></table></div></div>').join('')\n    : '<div class=\"emptymsg\">No pricing yet.' + (admin ? ' Click \"+ New medication group\" to add some.' : '') + '</div>';\n  $('priceNote').textContent = P.note || '';\n}\nasync function priceEdit(id, grp, isNew){\n  const r = id ? (D.pricing.rows || []).find(x => x.id === id) : null;\n  const v = k => r ? (r[k] || '') : '';\n  const res = await ask({ title: r ? 'Edit ' + r.code : isNew ? 'New medication group' : 'Add a row to ' + grp, okText: 'Save',\n    fields: [\n      { id:'grp', label:'Medication / concentration', value: r ? r.grp : (grp || ''), placeholder:'e.g. Semaglutide 1 mg/mL', required:true },\n      { id:'code', label:'Procedure code', value: v('code'), placeholder:'e.g. SEMA1', required:true },\n      { id:'dose', label:'Commercial dose', value: v('dose'), placeholder:'e.g. 0.25 mg' },\n      { id:'doseMg', label:'Dose (mg)', value: v('doseMg') },\n      { id:'volMl', label:'Vol. (mL)', value: v('volMl') },\n      { id:'units', label:'Units', value: v('units') },\n      { id:'price', label:'Price ($)', value: v('price'), placeholder:'e.g. 180' },\n      { id:'vial', label:'Vial size', value: v('vial'), placeholder:'e.g. 1 mL' }\n    ] });\n  if(!res) return;\n  const out = await act('priceSave', Object.assign({ id: id || '' }, res), 'Pricing saved.');\n  if(out){ D.pricing = out.pricing; renderPricing(); }\n}\nasync function priceDelete(id){\n  const r = (D.pricing.rows || []).find(x => x.id === id); if(!r) return;\n  if(!await confirmBox('Delete ' + r.code + '?', 'This removes the ' + r.code + ' row (' + (r.dose || '') + ', $' + r.price + ') from GLP pricing for everyone.', 'Delete', true)) return;\n  const out = await act('priceDelete', { id }, 'Row deleted.');\n  if(out){ D.pricing = out.pricing; renderPricing(); }\n}\nasync function priceNoteEdit(){\n  const res = await ask({ title:'Edit footnote', okText:'Save', fields:[{ id:'note', label:'Shown under the pricing tables', type:'textarea', value:(D.pricing && D.pricing.note) || '' }] });\n  if(!res) return;\n  const out = await act('priceNoteSave', { note: res.note }, 'Footnote saved.');\n  if(out){ D.pricing = out.pricing; renderPricing(); }\n}\n\n/* =========================================================\n   PRICE COMPARISON \u2014 what each supplier charges for an item\n   ========================================================= */\nconst qKey = s => String(s || '').trim().toLowerCase();\nconst unitPrice = q => Number(q.price) / Math.max(1, Number(q.packQty) || 1);\nfunction quotesFor(name){ return (D.quotes || []).filter(q => qKey(q.item) === qKey(name)).sort((a,b) => unitPrice(a) - unitPrice(b)); }\nfunction priceLabel(q){\n  const pack = Number(q.packQty) || 1;\n  return money(Number(q.price)) + (pack > 1 ? ' for ' + pack + ' (' + money(unitPrice(q)) + ' each)' : '');\n}\nfunction cheapestLine(name){\n  const qs = quotesFor(name); if(!qs.length) return '';\n  return '\ud83d\udcb2 Cheapest: <strong>' + esc(priceLabel(qs[0])) + '</strong> at <strong>' + esc(qs[0].supplier) + '</strong>'\n    + (qs.length > 1 ? ' \u00b7 ' + qs.length + ' prices compared' : ' \u00b7 only 1 price saved');\n}\nfunction allPriceItems(){\n  const names = {};\n  (D.items || []).forEach(i => { names[qKey(i.name)] = names[qKey(i.name)] || i.name; });\n  (D.orders || []).forEach(o => { names[qKey(o.name)] = names[qKey(o.name)] || o.name; });\n  (D.quotes || []).forEach(q => { names[qKey(q.item)] = names[qKey(q.item)] || q.item; });\n  return Object.values(names).sort((a,b) => a.localeCompare(b));\n}\nfunction canEditQ(q){ return isAdmin() || (!!q.byUser && q.byUser === D.me.username); }\nfunction lastOrderOf(name){\n  return (D.orders || []).filter(o => qKey(o.name) === qKey(name) && o.orderedAt).sort((a,b) => a.orderedAt < b.orderedAt ? 1 : -1)[0];\n}\nfunction renderPriceList(){\n  if(!$('priceList')) return;\n  // entry form suggestions\n  $('plItemList').innerHTML = allPriceItems().map(n => '<option value=\"' + esc(n) + '\">').join('');\n  $('plSupList').innerHTML = supplierNames().map(n => '<option value=\"' + esc(n) + '\">').join('');\n  const q = ($('pqSearch').value || '').trim().toLowerCase();\n  const onlyPriced = $('pqOnly').checked;\n  let names = allPriceItems().filter(n => !q || n.toLowerCase().includes(q) || quotesFor(n).some(x => x.supplier.toLowerCase().includes(q)));\n  if(onlyPriced) names = names.filter(n => quotesFor(n).length);\n  // items with prices first, then the rest\n  names.sort((a,b) => (quotesFor(b).length ? 1 : 0) - (quotesFor(a).length ? 1 : 0) || a.localeCompare(b));\n  ui.pqNames = names;\n  const priced = allPriceItems().filter(n => quotesFor(n).length).length;\n  $('plCount').textContent = priced + ' item' + (priced === 1 ? '' : 's') + ' with prices \u00b7 ' + (D.quotes || []).length + ' price' + ((D.quotes || []).length === 1 ? '' : 's') + ' saved';\n  $('priceList').innerHTML = names.length ? names.map((n, i) => {\n      const qs = quotesFor(n), best = qs[0], lo = lastOrderOf(n);\n      const rows = qs.map((x, j) => {\n        const diff = (unitPrice(x) - unitPrice(best)) * Math.max(1, Number(x.packQty) || 1);\n        return '<tr class=\"' + (j === 0 ? 'plbest' : '') + '\"><td><strong>' + esc(x.supplier) + '</strong>' + (j === 0 && qs.length > 1 ? ' <span class=\"tag green\">Cheapest</span>' : j > 0 && diff > 0.004 ? ' <span class=\"tag gray\">+' + esc(money(diff)) + '</span>' : '') + '</td>'\n          + '<td class=\"num plprice\">' + esc(money(Number(x.price))) + '</td>'\n          + '<td class=\"num\">' + esc(String(Number(x.packQty) || 1)) + '</td>'\n          + '<td class=\"num\">' + esc(money(unitPrice(x))) + '</td>'\n          + '<td class=\"plnotes\">' + (x.notes ? linkify(x.notes) : '<span class=\"muted\">\u2014</span>') + '</td>'\n          + '<td class=\"plwhen\">' + esc(fmtDate(x.updatedAt)) + (x.updatedBy ? '<br><span class=\"muted\">' + esc(x.updatedBy) + '</span>' : '') + '</td>'\n          + '<td class=\"act\">' + (canEditQ(x) ? '<button class=\"btn btn-link btn-sm\" onclick=\"plEdit(\\'' + esc(x.id) + '\\')\">Edit</button><button class=\"btn btn-link btn-sm\" style=\"color:var(--flag)\" onclick=\"plDelete(\\'' + esc(x.id) + '\\')\">Delete</button>' : '') + '</td></tr>';\n      }).join('');\n      return '<div class=\"plcard\"><div class=\"plhead\"><h3>' + esc(n) + '</h3>'\n        + (lo ? '<span class=\"muted\">Last ordered ' + esc(fmtDate(lo.orderedAt)) + (lo.supplier ? ' from <strong>' + esc(lo.supplier) + '</strong>' : '') + (lo.price != null ? ' at ' + esc(money(lo.price)) + ' each' : '') + '</span>' : '')\n        + '<button class=\"btn btn-white btn-sm\" onclick=\"plAddFor(ui.pqNames[' + i + '])\">+ Add price</button></div>'\n        + (qs.length ? '<div class=\"tablewrap\"><table class=\"pltable\"><thead><tr><th>Where</th><th class=\"num\">Price</th><th class=\"num\">How many</th><th class=\"num\">Each</th><th>Notes / link</th><th>Updated</th><th></th></tr></thead><tbody>' + rows + '</tbody></table></div>'\n          : '<div class=\"muted\" style=\"font-size:13px;padding:4px 2px\">No prices saved yet.</div>')\n        + '</div>';\n    }).join('')\n    : '<div class=\"emptymsg\">' + (q ? 'Nothing matches \"' + esc(q) + '\".' : 'No prices saved yet. Add the first one above.') + '</div>';\n}\nfunction plAddFor(name){\n  $('pl-item').value = name; $('pl-sup').value = ''; $('pl-price').value = ''; $('pl-pack').value = '1'; $('pl-notes').value = '';\n  $('plForm').scrollIntoView({ behavior:'smooth', block:'start' });\n  setTimeout(() => $('pl-sup').focus(), 300);\n}\nasync function plSave(){\n  const data = { item: $('pl-item').value.trim(), supplier: $('pl-sup').value.trim(), price: $('pl-price').value.trim(), packQty: $('pl-pack').value, notes: $('pl-notes').value.trim() };\n  if(!data.item){ toast('What item is this price for?', true); $('pl-item').focus(); return; }\n  if(!data.supplier){ toast('Where is this price from?', true); $('pl-sup').focus(); return; }\n  if(!data.price){ toast('Enter the price.', true); $('pl-price').focus(); return; }\n  const btn = $('plSaveBtn'); btn.disabled = true;\n  const res = await act('quoteSave', data, 'Price saved.');\n  btn.disabled = false;\n  if(res){\n    Object.assign(D, res);\n    $('pl-sup').value = ''; $('pl-price').value = ''; $('pl-pack').value = '1'; $('pl-notes').value = '';\n    $('pqSearch').value = '';\n    renderSupplies(); $('pl-sup').focus();\n  }\n}\nasync function plEdit(id){\n  const q = (D.quotes || []).find(x => x.id === id); if(!q) return;\n  const r = await ask({ title:'Edit price \u2014 ' + q.item, okText:'Save', fields:[\n    { id:'supplier', label:'Where from', value:q.supplier, required:true },\n    { id:'price', label:'Price ($)', value:q.price, required:true },\n    { id:'packQty', label:'How many for that price', type:'number', value:q.packQty || '1' },\n    { id:'notes', label:'Notes or link (optional)', value:q.notes || '' } ] });\n  if(!r) return;\n  const res = await act('quoteSave', Object.assign({ id, item: q.item }, r), 'Price updated.');\n  if(res){ Object.assign(D, res); renderSupplies(); }\n}\nasync function plDelete(id){\n  const q = (D.quotes || []).find(x => x.id === id); if(!q) return;\n  if(!await confirmBox('Delete this price?', q.item + ' \u2014 ' + q.supplier + ': ' + priceLabel(q), 'Delete', true)) return;\n  const res = await act('quoteDelete', { id }, 'Price deleted.');\n  if(res){ Object.assign(D, res); renderSupplies(); }\n}\nfunction supplierNames(){ return [...new Set((D.quotes || []).map(q => q.supplier).filter(Boolean))].sort((a,b) => a.localeCompare(b)); }\nfunction openPrices(name){\n  ui.pqItem = name; modalOpen = true;\n  $('modalRoot').innerHTML = '<div class=\"modal-bg\" onclick=\"if(event.target===this) closePrices()\"><div class=\"modal pqmodal\" role=\"dialog\" aria-modal=\"true\">'\n    + '<div class=\"pqhead\"><h3 id=\"pqTitle\"></h3><button class=\"cx\" onclick=\"closePrices()\" aria-label=\"Close\">\u00d7</button></div>'\n    + '<div id=\"pqBody\"></div></div></div>';\n  renderPrices();\n}\nfunction renderPrices(){\n  if(!$('pqBody') || !ui.pqItem) return;\n  const name = ui.pqItem, qs = quotesFor(name);\n  $('pqTitle').textContent = 'Prices \u2014 ' + name;\n  const best = qs[0] ? unitPrice(qs[0]) : 0;\n  let html = qs.length ? '<div class=\"pqrows\">' + qs.map((q, i) => {\n      const diff = unitPrice(q) - best;\n      return '<div class=\"pqrow' + (i === 0 ? ' best' : '') + '\"><div class=\"pqmain\"><div><strong>' + esc(q.supplier) + '</strong>' + (i === 0 ? ' <span class=\"tag green\">Cheapest</span>' : diff > 0 ? ' <span class=\"tag gray\">+' + esc(money(diff * Math.max(1, Number(q.packQty) || 1))) + '</span>' : '') + '</div>'\n        + '<div class=\"pqprice\">' + esc(priceLabel(q)) + '</div></div>'\n        + (q.notes ? '<div class=\"pqnote\">' + linkify(q.notes) + '</div>' : '')\n        + '<div class=\"pqmeta\">Updated ' + esc(fmtDate(q.updatedAt)) + (q.updatedBy ? ' by ' + esc(q.updatedBy) : '')\n        + (canEditQ(q) ? ' \u00b7 <button class=\"btn btn-link btn-sm\" onclick=\"editQuote(\\'' + esc(q.id) + '\\')\">Edit</button><button class=\"btn btn-link btn-sm\" style=\"color:var(--flag)\" onclick=\"deleteQuote(\\'' + esc(q.id) + '\\')\">Delete</button>' : '') + '</div></div>';\n    }).join('') + '</div>'\n    : '<div class=\"emptymsg\" style=\"margin:6px 0 12px\">No prices saved for this item yet.</div>';\n  {\n    html += '<div class=\"pqform\"><div class=\"pqformtitle\">Add a price</div>'\n      + '<div class=\"formgrid\"><div class=\"span2\"><label for=\"pq-sup\">Where from</label><input id=\"pq-sup\" list=\"pqSupList\" placeholder=\"e.g. Amazon, McKesson, Henry Schein\"><datalist id=\"pqSupList\">' + supplierNames().map(s => '<option value=\"' + esc(s) + '\">').join('') + '</datalist></div>'\n      + '<div><label for=\"pq-price\">Price ($)</label><input id=\"pq-price\" inputmode=\"decimal\" placeholder=\"24.99\"></div>'\n      + '<div><label for=\"pq-pack\">How many for that price</label><input id=\"pq-pack\" type=\"number\" min=\"1\" step=\"1\" value=\"1\" title=\"e.g. 100 if the price is for a box of 100\"></div>'\n      + '<div class=\"full\"><label for=\"pq-notes\">Notes or link (optional)</label><input id=\"pq-notes\" placeholder=\"Item #, link, shipping, size\u2026\" onkeydown=\"if(event.key===\\'Enter\\') saveQuote()\"></div></div>'\n      + '<div class=\"formactions\"><button class=\"btn btn-primary\" onclick=\"saveQuote()\">Save price</button><span class=\"muted\">Same place again updates its price.</span></div></div>';\n  }\n  $('pqBody').innerHTML = html;\n}\nfunction linkify(t){ return esc(t).replace(/(https?:\\/\\/[^\\s<]+)/g, '<a href=\"$1\" target=\"_blank\" rel=\"noopener\">link</a>'); }\nasync function saveQuote(){\n  const data = { item: ui.pqItem, supplier: $('pq-sup').value, price: $('pq-price').value, packQty: $('pq-pack').value, notes: $('pq-notes').value };\n  if(!data.supplier.trim()){ toast('Where is this price from?', true); $('pq-sup').focus(); return; }\n  if(!data.price.trim()){ toast('Enter the price.', true); $('pq-price').focus(); return; }\n  const res = await act('quoteSave', data, 'Price saved.');\n  if(res){ Object.assign(D, res); renderSupplies(); renderPrices(); }\n}\nasync function editQuote(id){\n  const q = (D.quotes || []).find(x => x.id === id); if(!q) return;\n  const item = ui.pqItem;\n  closePrices(true);\n  const r = await ask({ title:'Edit price \u2014 ' + q.supplier, okText:'Save', fields:[\n    { id:'supplier', label:'Where from', value:q.supplier, required:true },\n    { id:'price', label:'Price ($)', value:q.price, required:true },\n    { id:'packQty', label:'How many for that price', type:'number', value:q.packQty || '1' },\n    { id:'notes', label:'Notes or link (optional)', value:q.notes || '' } ] });\n  if(r){ const res = await act('quoteSave', Object.assign({ id, item: q.item }, r), 'Price updated.'); if(res){ Object.assign(D, res); renderSupplies(); } }\n  openPrices(item);\n}\nasync function deleteQuote(id){\n  const q = (D.quotes || []).find(x => x.id === id); if(!q) return;\n  const item = ui.pqItem;\n  closePrices(true);\n  if(await confirmBox('Delete this price?', q.supplier + ': ' + priceLabel(q), 'Delete', true)){\n    const res = await act('quoteDelete', { id }, 'Price deleted.'); if(res){ Object.assign(D, res); renderSupplies(); }\n  }\n  openPrices(item);\n}\nfunction closePrices(keep){\n  $('modalRoot').innerHTML = ''; modalOpen = false;\n  if(!keep) ui.pqItem = null;\n}\nasync function addPriceForNew(){\n  const r = await ask({ title:'Add a price', okText:'Next', fields:[{ id:'item', label:'Item', placeholder:'e.g. Nitrile gloves, medium', required:true }] });\n  if(r) openPrices(allPriceItems().find(n => qKey(n) === qKey(r.item)) || r.item);\n}\ndocument.addEventListener('keydown', e => { if(e.key === 'Escape' && ui.pqItem && $('pqBody')) closePrices(); });\n\nfunction showTab(name, silent){\n  ui.tab = name; savePref('tab', name);\n  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.id === 'tab-' + name));\n  document.querySelectorAll('#mainnav button').forEach(b => b.classList.toggle('active', b.dataset.tab === name));\n  if(name === 'admin' && !silent && D && D.me.role === 'admin') renderAdmin();\n  if(D && name === 'notes'){ renderNotes(); if((ui.noteView || 'mine') === 'mine'){ markNotesSeen(); markRepliesSeen(); } }\n  if(D) renderNotesBadges();\n  if(!silent) window.scrollTo({ top:0 });\n}\nfunction showSub(name){\n  ui.sub = name; savePref('sub', name);\n  document.querySelectorAll('#tab-supplies .sub').forEach(s => s.classList.toggle('hidden', s.id !== 'sub-' + name));\n  document.querySelectorAll('#supnav button').forEach(b => b.classList.toggle('active', b.dataset.sub === name));\n}\n\nfunction userName(username){\n  if(!username) return '';\n  const u = (D.users || []).find(x => x.username === username);\n  return u ? u.name : username;\n}\n\n/* schedule names (\"Dianne\") -> account, matched by username, full name or first name */\nfunction personUser(label){\n  const k = String(label || '').trim().toLowerCase();\n  if(!k) return null;\n  const us = D.users || [];\n  const nm = u => String(u.name || '').trim().toLowerCase();\n  return us.find(u => u.username === k) || us.find(u => nm(u) === k) || us.find(u => nm(u).split(/\\s+/)[0] === k) || null;\n}\nconst isTeamLabel = n => /^(team|both)$/i.test(String(n || '').trim());\nfunction sched(day){ return ((D.weekSchedule || D.schedule) || {})[day] || { tasks:[], who:{} }; }\nfunction whoOf(day, task){ return String((sched(day).who || {})[task] || '').trim(); }\nfunction personName(label){ const u = personUser(label); return u ? u.name : label; }\n/* people labels responsible for a task; \"Team\" = everyone else on that day */\nfunction assigneesOf(day, task){\n  const n = whoOf(day, task); if(!n) return [];\n  if(!isTeamLabel(n)) return [n];\n  return dayPeople(day);\n}\n/* everyone on cleaning that day: scheduled people plus anyone swapped in (someone swapped off a task still shares Team jobs) */\nfunction dayPeople(day){\n  const d = sched(day), seen = {}, out = [];\n  const add = x => { x = String(x || '').trim(); if(!x || isTeamLabel(x)) return; const u = personUser(x); const k = (u ? u.username : x).toLowerCase(); if(seen[k]) return; seen[k] = 1; out.push(x); };\n  (d.tasks || []).forEach(t => add((d.rawWho || {})[t]));\n  (d.tasks || []).forEach(t => add((d.who || {})[t]));\n  return out;\n}\nfunction isMine(label){ const u = personUser(label); return !!(u && u.username === D.me.username); }\nfunction isMyTask(day, task){ return assigneesOf(day, task).some(isMine); }\nfunction teamOf(day){\n  const seen = {}; const out = [];\n  dayPeople(day).forEach(n => { const disp = personName(n); if(seen[disp.toLowerCase()]) return; seen[disp.toLowerCase()] = 1; out.push(disp); });\n  return out;\n}\n\nfunction setupStaticSelects(){\n  const people = D.people;\n  const ownerOpts = people.map(p => '<option value=\"'+esc(p)+'\">'+esc(p === D.house ? p + ' (Aligned)' : p)+'</option>').join('');\n  document.querySelectorAll('.ownerSelect').forEach(s => { const v = s.value; s.innerHTML = ownerOpts; if(v) s.value = v; });\n  const fo = $('filterOwner'), fv = fo.value;\n  fo.innerHTML = '<option value=\"\">All owners</option>' + people.map(p => '<option>'+esc(p)+'</option>').join(''); fo.value = fv;\n  const oa = $('o-assign'), ov = oa.value;\n  oa.innerHTML = '<option value=\"\">Select provider\u2026</option>' + people.map(p => '<option value=\"'+esc(p)+'\">'+esc(p === D.house ? p + ' (Aligned)' : p)+'</option>').join('')\n    + (people.includes('Sarah') && people.includes('Erica') ? '<option value=\"Split\">Split 50/50 (Sarah &amp; Erica)</option>' : '');\n  oa.value = ov;\n  renderSeg('pos'); renderSeg('neg');\n}\n\n/* =========================================================\n   CLEANING\n   ========================================================= */\nconst SIGNOFFS_NEEDED = 1;\nfunction cleanRecs(date, task){ return D.cleaning.filter(r => r.date === date && r.task === task).sort((a,b) => a.doneAt < b.doneAt ? -1 : 1); }\nfunction cleanFor(date, task){ return cleanRecs(date, task).length >= SIGNOFFS_NEEDED; }\nfunction myCarry(){ return (D.carryOver || []).filter(c => (c.users || []).includes(D.me.username)); }\nfunction dayStats(day){\n  const date = D.weekDates[day];\n  const tasks = sched(day).tasks || [];\n  const done = tasks.filter(t => cleanFor(date, t)).length;\n  const notYet = !!D.startDate && date < D.startDate;\n  return { date, tasks, done, total: tasks.length, past: !notYet && date < D.today, future: notYet || date > D.today, notYet, isToday: date === D.today };\n}\n\nfunction renderCleaning(){\n  const me = D.me;\n  $('cleanRule').innerHTML = '<span class=\"ico\">\u26a0\ufe0f</span><div><strong>Cleaning rule:</strong> ' + esc(D.cleaningRule || '') + '</div>';\n  const todayKey = D.todayKey;\n\n  /* hero */\n  const hero = $('cleanHero');\n  if(todayKey){\n    const s = dayStats(todayKey);\n    const team = teamOf(todayKey);\n    const myTasks = s.tasks.filter(t => isMyTask(todayKey, t));\n    const closed = D.closedDates.includes(D.today);\n    const pct = s.total ? s.done / s.total : 0;\n    const C = 2 * Math.PI * 40;\n    hero.innerHTML = '<div>'\n      + '<div class=\"eyebrow\">Today \u00b7 ' + esc(fmtYmdLong(D.today)) + '</div>'\n      + '<h2>' + (s.notYet ? 'Cleaning starts ' + esc(fmtYmdLong(D.startDate)) : closed ? 'Clinic marked closed today' : !s.total ? 'No cleaning tasks set for today' : s.done === s.total ? 'All cleaning done \u2713' : (s.total - s.done) + ' task' + (s.total - s.done === 1 ? '' : 's') + ' left today') + '</h2>'\n      + ((D.carryOver || []).length ? '<div class=\"assign\"><strong>+ ' + D.carryOver.length + ' carried over</strong> from earlier days (see below)</div>' : '')\n      + '<div class=\"assign\">' + (team.length ? 'Today\\'s team: <strong>' + esc(team.join(' + ')) + '</strong>' : 'No one is assigned today.')\n      + (myTasks.length ? '<br>Your task: <strong>' + esc(myTasks.join(', ')) + '</strong>' : '') + '</div>'\n      + '</div>'\n      + '<div class=\"ring\"><svg viewBox=\"0 0 92 92\"><circle cx=\"46\" cy=\"46\" r=\"40\" fill=\"none\" stroke=\"rgba(255,255,255,.25)\" stroke-width=\"9\"/>'\n      + '<circle cx=\"46\" cy=\"46\" r=\"40\" fill=\"none\" stroke=\"#fff\" stroke-width=\"9\" stroke-linecap=\"round\" stroke-dasharray=\"'+C+'\" stroke-dashoffset=\"'+(C*(1-pct))+'\"/></svg>'\n      + '<div class=\"lbl\">' + s.done + '/' + s.total + '<small>done</small></div></div>'\n      + (me.role === 'admin' ? '<div class=\"heroactions\"><button class=\"btn btn-white btn-sm\" onclick=\"toggleClosed()\">' + (closed ? 'Undo \"closed today\"' : 'Mark clinic closed today (no emails)') + '</button></div>' : '');\n    const left = (closed || s.notYet) ? 0 : (s.total - s.done) + (D.carryOver || []).length;\n    $('cleanBadge').textContent = left;\n    $('cleanBadge').classList.toggle('zero', left === 0);\n  } else {\n    hero.innerHTML = '<div><div class=\"eyebrow\">' + esc(fmtYmdLong(D.today)) + '</div><h2>Enjoy the weekend</h2><div class=\"assign\">Cleaning sign-offs run Monday through Friday.'\n      + ((D.carryOver || []).length ? '<br><strong>' + D.carryOver.length + ' task' + (D.carryOver.length === 1 ? '' : 's') + ' carried over</strong> to Monday.' : '') + '</div></div><div></div>';\n    $('cleanBadge').classList.add('zero');\n  }\n\n  /* day chips */\n  $('dayChips').innerHTML = DAYS.map(day => {\n    const s = dayStats(day);\n    const missed = s.past && s.done < s.total;\n    const complete = s.total && s.done === s.total;\n    const cls = ['daychip', day === ui.day ? 'sel' : '', s.isToday ? 'today' : '', missed ? 'missed' : '', complete ? 'complete' : ''].join(' ');\n    const st = !s.total ? '\u2014' : complete ? '\u2713 ' + s.done + '/' + s.total : missed ? s.done + '/' + s.total + ' \u00b7 missed' : s.done + '/' + s.total;\n    return '<button class=\"'+cls+'\" onclick=\"pickDay(\\''+day+'\\')\"><div class=\"d\">'+day+'</div><div class=\"dt\">'+esc(fmtYmd(s.date))+'</div><div class=\"st\">'+st+'</div></button>';\n  }).join('');\n\n  /* task list for selected day */\n  const day = ui.day;\n  const s = dayStats(day);\n  const team = teamOf(day);\n  const closed = D.closedDates.includes(s.date);\n  const whoTag = t => { const n = whoOf(day, t); if(!n) return ''; const mine = isMyTask(day, t);\n    const txt = isTeamLabel(n) ? 'Team: ' + assigneesOf(day, t).map(personName).join(' + ') : personName(n);\n    const sw = (sched(day).swaps || {})[t];\n    return '<span class=\"whotag' + (mine ? ' me' : '') + '\">' + (mine && !isTeamLabel(n) ? 'You' : esc(txt)) + '</span>'\n      + (sw ? '<span class=\"swaptag\">in for ' + esc(sw.fromName || 'someone') + (sw.kind === 'payback' && sw.origDate ? ' \u00b7 pay-back for ' + esc(fmtYmd(sw.origDate)) : '') + '</span>' : '')\n      + (D.me.role === 'admin' && !isTeamLabel(n) && !s.notYet ? '<button class=\"btn btn-link btn-sm swapbtn\" onclick=\"swapTask(\\'' + day + '\\',' + sched(day).tasks.indexOf(t) + ')\">Change</button>' : ''); };\n  let html = '<div class=\"cardhead\"><div><h2>' + DAY_NAMES[day] + ' \u00b7 ' + esc(fmtYmd(s.date)) + '</h2>'\n    + '<div class=\"muted\">' + (team.length ? 'Buddy team: <strong>' + esc(team.join(' + ')) + '</strong>' : 'No one assigned') + (D.rotateWeekly ? ' \u00b7 ' + (sched(day).weekB ? 'Week B (jobs swapped)' : 'Week A') : '') + (closed ? ' \u00b7 <span class=\"tag gray\">Closed</span>' : '') + '</div></div>'\n    + (s.total ? '<span class=\"tag ' + (s.done === s.total ? 'green' : s.past ? 'red' : 'blue') + '\">' + s.done + ' of ' + s.total + ' done</span>' : '') + '</div>';\n  const canUndo = rec => me.role === 'admin' || (rec.doneBy === me.username && new Date(rec.doneAt).toDateString() === new Date().toDateString());\n  const signLine = (rec, i) => '<div class=\"tmeta\">' + (i === 0 ? 'Done by ' : 'Confirmed by ') + '<strong>' + esc(rec.doneByName) + '</strong> \u00b7 ' + esc(fmtDateTime(rec.doneAt))\n      + (rec.offAssignment ? ' <span class=\"tag amber\">Covered for ' + esc(rec.assignedName) + '</span>' : '')\n      + (rec.late ? ' <span class=\"tag gray\">Late</span>' : '')\n      + (canUndo(rec) ? ' <button class=\"btn btn-link btn-sm\" style=\"padding:0 4px\" onclick=\"undoTask(\\''+esc(rec.id)+'\\')\">Undo</button>' : '') + '</div>'\n      + (rec.comment ? '<div class=\"quote\">\u201c' + esc(rec.comment) + '\u201d</div>' : '');\n  /* carried-over tasks show on today (or on any day over the weekend) */\n  const carry = D.carryOver || [];\n  if(carry.length && (day === D.todayKey || !D.todayKey)){\n    html += '<div class=\"carryhead\">\u23e9 Carried over \u2014 not finished on their day</div><ul class=\"tasks\">' + carry.map((c, ci) => {\n      const iSigned = c.recs.some(r => r.doneBy === me.username);\n      const mine = (c.users || []).includes(me.username);\n      const who = c.team ? 'Team: ' + c.people.join(' + ') : (c.people.join(' + ') || 'No one');\n      return '<li class=\"task carry' + (c.recs.length ? ' half' : ' missed') + '\"><div class=\"tick\">' + (c.recs.length ? '1/2' : '') + '</div>'\n        + '<div><div class=\"tname\">' + esc(c.task) + '<span class=\"whotag' + (mine ? ' me' : '') + '\">' + (mine && !c.team ? 'You' : esc(who)) + '</span></div>'\n        + '<div class=\"tmeta\"><span class=\"tag red\">Missed ' + esc(c.day) + ' ' + esc(fmtYmd(c.date)) + '</span></div>'\n        + c.recs.map(signLine).join('')\n        + (c.recs.length ? '<div class=\"tmeta\"><span class=\"tag amber\">Needs a 2nd sign-off</span></div>' : '') + '</div>'\n        + '<div class=\"tact\">' + (iSigned ? '<span class=\"muted\" style=\"font-size:13px\">Waiting for someone else</span>'\n            : '<button class=\"btn btn-good\" onclick=\"doCarry(' + ci + ')\">' + (c.recs.length ? 'Confirm it\\'s done' : 'I did this') + '</button>') + '</div></li>';\n    }).join('') + '</ul>';\n  }\n  if(carry.length && (day === D.todayKey || !D.todayKey)) html += '<div class=\"carryhead\" style=\"color:var(--ink);margin-top:14px\">' + DAY_NAMES[day] + '\\'s tasks</div>';\n  if(!s.total){\n    html += '<div class=\"emptymsg\">No tasks set for ' + DAY_NAMES[day] + ' yet.' + (me.role === 'admin' ? ' Add them in Admin \u2192 Cleaning schedule.' : '') + '</div>';\n  } else {\n    html += '<ul class=\"tasks\">' + s.tasks.map((t, i) => {\n      const recs = cleanRecs(s.date, t);\n      if(recs.length >= SIGNOFFS_NEEDED){\n        return '<li class=\"task done\"><div class=\"tick\"><svg width=\"16\" height=\"16\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"#fff\" stroke-width=\"3.2\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M20 6L9 17l-5-5\"/></svg></div>'\n          + '<div><div class=\"tname\">' + esc(t) + whoTag(t) + '</div>' + recs.map(signLine).join('') + '</div>'\n          + '<div class=\"tact\"></div></li>';\n      }\n      if(recs.length){\n        const iSigned = recs.some(r => r.doneBy === me.username);\n        return '<li class=\"task half' + (s.past ? ' missed' : '') + '\"><div class=\"tick\">1/2</div>'\n          + '<div><div class=\"tname\">' + esc(t) + whoTag(t) + '</div>' + recs.map(signLine).join('')\n          + '<div class=\"tmeta\"><span class=\"tag amber\">Needs a 2nd sign-off</span></div></div>'\n          + '<div class=\"tact\">' + (iSigned ? '<span class=\"muted\" style=\"font-size:13px\">Waiting for someone else</span>'\n              : '<button class=\"btn btn-good\" onclick=\"doTask(\\''+day+'\\','+i+')\">Confirm it\\'s done</button>') + '</div></li>';\n      }\n      if(s.future){\n        return '<li class=\"task\"><div class=\"tick\"></div><div><div class=\"tname\">' + esc(t) + whoTag(t) + '</div><div class=\"tmeta\">' + (s.notYet ? 'Cleaning starts ' + esc(fmtYmdLong(D.startDate)) : 'Upcoming') + '</div></div><div class=\"tact\"></div></li>';\n      }\n      return '<li class=\"task' + (s.past ? ' missed' : '') + '\"><div class=\"tick\"></div>'\n        + '<div><div class=\"tname\">' + esc(t) + whoTag(t) + '</div><div class=\"tmeta\">' + (s.past ? '<span class=\"tag red\">Not done</span>' : 'Not done yet') + '</div></div>'\n        + '<div class=\"tact\"><button class=\"btn btn-good\" onclick=\"doTask(\\''+day+'\\','+i+')\">' + (s.past ? 'I did this (late)' : 'I did this') + '</button></div></li>';\n    }).join('') + '</ul>';\n  }\n  $('cleanList').innerHTML = html;\n  updateTabBadge();\n}\n\nasync function swapTask(day, idx){\n  const task = sched(day).tasks[idx]; if(task === undefined) return;\n  const date = D.weekDates[day];\n  const raw = (sched(day).rawWho || {})[task] || '', cur = whoOf(day, task), sw = (sched(day).swaps || {})[task];\n  const names = [...new Set((D.users || []).filter(u => u.role !== 'admin' || personUser(raw) === u).map(u => u.name).concat(dayPeople(day).map(personName)))].sort((a,b) => a.localeCompare(b));\n  const r = await ask({ title: 'Who is doing ' + task + ' on ' + DAY_NAMES[day] + '?',\n    message: 'Scheduled: ' + (raw ? personName(raw) : 'no one') + (sw ? '\\nRight now: ' + personName(cur) + ' (in for ' + (sw.fromName || 'someone') + ')' : '')\n      + '\\n\\nThis changes ' + DAY_NAMES[day] + ' ' + fmtYmd(date) + ' only. The new person shows on the list and gets the reminder email. Team jobs (like Trash) still include everyone working that day.',\n    okText: 'Save', fields: [{ id:'to', label:'Person', type:'select', value: personName(cur), options: names.map(n => ({ value:n, label: n + (raw && n === personName(raw) ? ' (scheduled)' : '') })) }] });\n  if(!r) return;\n  const toName = r.to === personName(raw) ? '' : r.to;\n  applyClean(await act('cleanSwap', { date, task, toName }, toName ? toName + ' is now on ' + task + ' for ' + DAY_NAMES[day] + '.' : task + ' is back to the schedule.'));\n}\nfunction pickDay(day){ ui.day = day; renderCleaning(); }\n\nfunction applyClean(res){\n  if(!res) return;\n  D.cleaning = res.cleaning;\n  if(res.weekSchedule) D.weekSchedule = res.weekSchedule;\n  if(res.carryOver) D.carryOver = res.carryOver;\n  renderCleaning(); loadHistory();\n}\nasync function doTask(day, idx){\n  const task = sched(day).tasks[idx];\n  if(task === undefined) return;\n  const people = assigneesOf(day, task);\n  const team = isTeamLabel(whoOf(day, task));\n  await signOff({ day, date: D.weekDates[day], task, people: people.map(personName), mine: isMyTask(day, task), team, recs: cleanRecs(D.weekDates[day], task) });\n}\nasync function doCarry(i){\n  const c = (D.carryOver || [])[i];\n  if(!c) return;\n  await signOff({ day: c.day, date: c.date, task: c.task, people: c.people, mine: (c.users || []).includes(D.me.username), team: c.team, recs: c.recs, carry: true });\n}\nasync function signOff(o){\n  const { day, date, task, people } = o;\n  let comment = '';\n  const first = o.recs[0];\n  if(first){\n    if(!await confirmBox('Confirm \"' + task + '\" is done?', first.doneByName + ' signed this off. Check it is really done, then confirm. Every task needs two people to sign off.', 'Yes, it is done')) return;\n    applyClean(await act('cleanDone', { date, task, comment: '' }, 'Confirmed \u2713 \u2014 task complete.'));\n    return;\n  }\n  if(people.length && !o.mine){\n    const nm = people.join(' + ');\n    const r = await ask({\n      title: 'This is ' + nm + \"'s task\",\n      message: '\"' + task + '\" on ' + DAY_NAMES[day] + ' ' + fmtYmd(date) + ' is assigned to ' + nm + '.\\nTell Jacob why you are doing it instead. He will get an email with your note.'\n        + (!o.team && people.length === 1 ? '\\n\\nPay-back: ' + nm + ' will take your next turn at \"' + task + '\".' : ''),\n      okText: 'Sign off & send note',\n      fields: [{ id:'comment', label:'Why are you doing this task?', type:'textarea', required:true, min:3, placeholder:'e.g. Erica is out sick today', requiredMsg:'A comment is required when it is not your assigned day.' }]\n    });\n    if(!r) return;\n    comment = r.comment;\n  }\n  const res = await act('cleanDone', { date, task, comment }, (comment ? 'Signed off \u2014 Jacob was emailed your note.' : 'Signed off \u2713'));\n  applyClean(res);\n  if(res && res.payback) toast(res.payback.toName + ' will do your ' + task + ' on ' + DAY_NAMES[dayOfYmd(res.payback.date)] + ' ' + fmtYmd(res.payback.date) + '.');\n}\nfunction dayOfYmd(ymd){ return ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][new Date(ymd + 'T12:00:00').getDay()]; }\n\nasync function undoTask(id){\n  if(!await confirmBox('Undo sign-off?', 'This removes the time stamp for this task.', 'Undo', true)) return;\n  applyClean(await act('cleanUndo', { id }, 'Sign-off removed.'));\n}\n\nasync function toggleClosed(){\n  const closed = D.closedDates.includes(D.today);\n  const res = await act('dayClosed', { date: D.today, closed: !closed }, closed ? 'Today is back on.' : 'Marked closed \u2014 no reminder or \"not done\" email today.');\n  if(res){ D.closedDates = res.closedDates; renderCleaning(); }\n}\n\nasync function loadHistory(){\n  const m = $('histMonth').value || thisMonth();\n  try {\n    const res = await call('cleanMonth', { month: m });\n    ui.history = res.rows;\n    $('histBody').innerHTML = res.rows.length ? res.rows.map(r =>\n      '<tr><td>' + esc(fmtYmd(r.date)) + ' <span class=\"muted\">' + esc(r.day) + '</span></td>'\n      + '<td><strong>' + esc(r.task) + '</strong></td>'\n      + '<td>' + esc(r.assignedName || '\u2014') + '</td>'\n      + '<td>' + esc(r.doneByName) + (r.kind === 'check' ? ' <span class=\"tag blue\">2nd sign-off</span>' : '') + (r.offAssignment ? ' <span class=\"tag amber\">Covered</span>' : '') + (r.late ? ' <span class=\"tag gray\">Late</span>' : '') + '</td>'\n      + '<td>' + esc(fmtDateTime(r.doneAt)) + '</td>'\n      + '<td>' + (r.comment ? '<span class=\"sub2\">\u201c' + esc(r.comment) + '\u201d</span>' : '') + '</td></tr>'\n    ).join('') : '<tr><td colspan=\"6\" class=\"empty\">No sign-offs in ' + esc(monthLabel(m)) + '.</td></tr>';\n  } catch(e){\n    if(e.code !== 'auth') $('histBody').innerHTML = '<tr><td colspan=\"6\" class=\"empty\">' + esc(e.message) + '</td></tr>';\n  }\n}\n\nfunction exportHistoryCSV(){\n  const rows = [['Date','Day','Task','Assigned','Signed off by','Sign-off','Signed at','Off-assignment','Late','Comment']];\n  ui.history.forEach(r => rows.push([r.date, r.day, r.task, r.assignedName, r.doneByName, r.kind === 'check' ? '2nd (confirm)' : '1st', fmtDateTime(r.doneAt), r.offAssignment ? 'Yes' : '', r.late ? 'Yes' : '', r.comment]));\n  downloadCSV(rows, 'cleaning-' + ($('histMonth').value || thisMonth()) + '.csv');\n}\n\n/* =========================================================\n   SUPPLIES\n   ========================================================= */\nconst isAdmin = () => D && D.me.role === 'admin';\nconst needsOrders = () => D.orders.filter(o => o.status === 'needs');\nconst queueOrders = () => D.orders.filter(o => o.status !== 'received').sort((a,b) => (a.status === b.status ? (a.requestedAt < b.requestedAt ? 1 : -1) : a.status === 'needs' ? -1 : 1));\nfunction assignLabel(a){ if(a === 'Split') return 'Split 50/50'; return a || D.house; }\nfunction whoChip(a){\n  if(a === 'Split') return '<span class=\"chip Sarah\">Sarah</span> <span class=\"chip Erica\">Erica</span> <span class=\"sub2\" style=\"display:inline\">50/50</span>';\n  const p = D.people.includes(a) ? a : D.house;\n  return '<span class=\"chip ' + esc(p) + '\">' + esc(p) + '</span>';\n}\n\nfunction renderSupplies(){\n  renderDatalists();\n  renderInventory();\n  renderOrders();\n  renderSaved();\n  renderPriceList();\n  renderMonthly();\n  renderBalances();\n}\n\nfunction renderDatalists(){\n  const cats = [...new Set(D.items.map(i => i.category).filter(Boolean))].sort();\n  $('catlist').innerHTML = cats.map(c => '<option value=\"'+esc(c)+'\">').join('');\n  const fc = $('filterCat'), cur = fc.value;\n  fc.innerHTML = '<option value=\"\">All categories</option>' + cats.map(c => '<option'+(c===cur?' selected':'')+'>'+esc(c)+'</option>').join('');\n  $('itemlist').innerHTML = [...new Set(D.items.map(i => i.name).concat((D.orders || []).map(o => o.name)))].sort((a,b) => a.localeCompare(b)).map(n => '<option value=\"'+esc(n)+'\">').join('');\n}\n\nfunction submitItem(){\n  const name = $('f-name').value.trim();\n  if(!name){ toast('Please enter an item name.', true); $('f-name').focus(); return; }\n  const payload = { id: ui.editingId || '', name, category: $('f-category').value, owner: $('f-owner').value,\n    qty: $('f-qty').value, price: $('f-price').value, reorderAt: $('f-reorder').value, notes: $('f-notes').value };\n  $('itemFormBtn').disabled = true;\n  act('itemSave', payload, ui.editingId ? 'Item saved.' : 'Item added.').then(res => {\n    $('itemFormBtn').disabled = false;\n    if(!res) return;\n    Object.assign(D, res); cancelEdit(); renderSupplies();\n  });\n}\nfunction clearItemForm(){\n  ['f-name','f-category','f-price','f-reorder','f-notes'].forEach(id => $(id).value = '');\n  $('f-qty').value = 1; $('f-owner').value = D.house;\n}\nfunction editItem(id){\n  const it = D.items.find(i => i.id === id); if(!it) return;\n  ui.editingId = id;\n  $('f-name').value = it.name; $('f-category').value = it.category; $('f-owner').value = it.owner;\n  $('f-qty').value = it.qty; $('f-price').value = it.price; $('f-reorder').value = it.reorderAt ?? ''; $('f-notes').value = it.notes || '';\n  $('itemFormTitle').textContent = 'Edit item \u2014 ' + it.name;\n  $('itemFormBtn').textContent = 'Save changes';\n  $('itemFormCancel').classList.remove('hidden');\n  window.scrollTo({ top:0, behavior:'smooth' });\n}\nfunction cancelEdit(){\n  ui.editingId = null; clearItemForm();\n  $('itemFormTitle').textContent = 'Add inventory item';\n  $('itemFormBtn').textContent = 'Add item';\n  $('itemFormCancel').classList.add('hidden');\n}\nasync function deleteItem(id){\n  const it = D.items.find(i => i.id === id); if(!it) return;\n  if(!await confirmBox('Delete item?', 'Delete \"' + it.name + '\" from inventory?', 'Delete', true)) return;\n  const res = await act('itemDelete', { id }, 'Item deleted.');\n  if(res){ Object.assign(D, res); renderSupplies(); }\n}\nasync function adjustQty(id, delta){\n  const it = D.items.find(i => i.id === id); if(!it) return;\n  it.qty = Math.max(0, it.qty + delta); renderInventory();       // instant feel\n  const res = await act('itemQty', { id, delta });\n  if(res){ Object.assign(D, res); renderSupplies(); }\n}\nasync function togglePaid(id){\n  const it = D.items.find(i => i.id === id); if(!it) return;\n  const res = await act('itemPaid', { id, paid: !it.paid }, it.paid ? 'Marked unpaid.' : 'Marked paid.');\n  if(res){ Object.assign(D, res); renderSupplies(); }\n}\nasync function flagItem(id){\n  const it = D.items.find(i => i.id === id); if(!it) return;\n  if(D.orders.some(o => o.itemId === id && o.status !== 'received')){ toast('\"' + it.name + '\" is already in the order queue.', true); showSub('ordering'); return; }\n  const r = await ask({ title:'Order \"' + it.name + '\"', message:'Jacob will get an email right away.', okText:'Flag for ordering',\n    fields:[{ id:'qty', label:'How many need to be ordered?', type:'number', value:'1', required:true }, { id:'note', label:'Note (optional)', placeholder:'Brand, size, urgency\u2026' }] });\n  if(!r) return;\n  const res = await act('orderFlagItem', { id, qty: r.qty, note: r.note }, 'Flagged \u2014 Jacob was emailed.');\n  if(res){ Object.assign(D, res); renderSupplies(); showSub('ordering'); }\n}\n\nfunction renderInventory(){\n  const q = ($('searchBox').value || '').toLowerCase();\n  const fo = $('filterOwner').value, fc = $('filterCat').value;\n  const flagged = new Set(needsOrders().map(o => o.itemId).filter(Boolean));\n  const admin = isAdmin();\n  const rows = D.items\n    .filter(i => !q || i.name.toLowerCase().includes(q) || (i.notes||'').toLowerCase().includes(q))\n    .filter(i => !fo || i.owner === fo)\n    .filter(i => !fc || i.category === fc)\n    .sort((a,b) => (flagged.has(b.id) - flagged.has(a.id)) || a.name.localeCompare(b.name))\n    .map(i => {\n      const f = flagged.has(i.id);\n      const total = (i.qty||0) * (i.price||0);\n      const paidCell = i.owner === D.house ? '<span class=\"muted\">\u2014</span>'\n        : i.paid ? '<span class=\"paidtag\">\u2713 Paid</span>' + (admin ? ' <button class=\"btn btn-white btn-sm\" onclick=\"togglePaid(\\''+i.id+'\\')\">Undo</button>' : '')\n        : '<span class=\"owedtag\">Owes ' + money(total) + '</span>' + (admin ? ' <button class=\"btn btn-white btn-sm\" onclick=\"togglePaid(\\''+i.id+'\\')\">Mark paid</button>' : '');\n      const low = i.reorderAt !== null && i.reorderAt !== undefined;\n      return '<tr class=\"' + (f ? 'flagged' : '') + '\">'\n        + '<td><strong>' + esc(i.name) + '</strong>' + (f ? ' <span class=\"tag red\">Order</span>' : '')\n        + (i.notes ? '<div class=\"sub2\">' + esc(i.notes) + '</div>' : '') + (low ? '<div class=\"sub2\">Reorder at ' + i.reorderAt + '</div>' : '') + '</td>'\n        + '<td>' + esc(i.category) + '</td>'\n        + '<td>' + whoChip(i.owner) + '</td>'\n        + '<td class=\"num\"><span class=\"qtyctl\"><button class=\"btn btn-white btn-sm\" onclick=\"adjustQty(\\''+i.id+'\\',-1)\" aria-label=\"decrease\">\u2212</button><strong>' + i.qty + '</strong><button class=\"btn btn-white btn-sm\" onclick=\"adjustQty(\\''+i.id+'\\',1)\" aria-label=\"increase\">+</button></span></td>'\n        + '<td class=\"num\">' + money(i.price) + '</td>'\n        + '<td class=\"num\"><strong>' + money(total) + '</strong></td>'\n        + '<td>' + paidCell + '</td>'\n        + '<td><div class=\"rowactions\">'\n        + '<button class=\"btn btn-quiet btn-sm\" onclick=\"editItem(\\''+i.id+'\\')\">Edit</button>'\n        + '<button class=\"btn btn-flag btn-sm\" onclick=\"flagItem(\\''+i.id+'\\')\">\ud83d\udea9 Order</button>'\n        + (admin ? '<button class=\"btn btn-white btn-sm\" onclick=\"deleteItem(\\''+i.id+'\\')\">Delete</button>' : '')\n        + '</div></td></tr>';\n    });\n  $('invBody').innerHTML = rows.join('') || '<tr><td colspan=\"8\" class=\"empty\">' + (D.items.length ? 'No items match.' : 'No items yet \u2014 add your first one above' + (isAdmin() ? ', or import from the old app in Admin.' : '.')) + '</td></tr>';\n}\n\n/* ---------- saved items (ordering) ---------- */\nlet savedHl = 0, savedShown = [];\nfunction savedItems(){\n  const map = {};\n  const add = (name, info) => { const n = String(name || '').trim(); if(!n) return; const k = n.toLowerCase();\n    const cur = map[k]; if(!cur) map[k] = { name: n, last: null, count: 0 }; if(info){ const m = map[k]; m.count++; if(!m.last || (info.requestedAt || '') > (m.last.requestedAt || '')) m.last = info; } };\n  (D.orders || []).forEach(o => add(o.name, o));\n  (D.items || []).forEach(i => add(i.name, null));\n  return Object.values(map);\n}\nfunction renderSaved(){\n  if(!D || !$('savedList')) return;\n  const q = $('o-item').value.trim().toLowerCase();\n  const all = savedItems();\n  all.sort((a,b) => (b.last ? b.last.requestedAt : '') < (a.last ? a.last.requestedAt : '') ? -1 : (b.last ? b.last.requestedAt : '') > (a.last ? a.last.requestedAt : '') ? 1 : a.name.localeCompare(b.name));\n  let list = all;\n  if(q){\n    const words = q.split(/\\s+/).filter(Boolean);\n    list = all.filter(s => words.every(w => s.name.toLowerCase().includes(w)));\n    list.sort((a,b) => (b.name.toLowerCase().startsWith(q) ? 1 : 0) - (a.name.toLowerCase().startsWith(q) ? 1 : 0));\n  }\n  savedShown = list;\n  if(savedHl >= list.length) savedHl = 0;\n  $('savedCount').textContent = all.length ? (q ? list.length + ' of ' + all.length : all.length + ' saved') : '';\n  const mark = name => { if(!q) return esc(name); const words = q.split(/\\s+/).filter(Boolean).map(w => w.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\\\$&'));\n    return esc(name).replace(new RegExp('(' + words.map(w => esc(w)).join('|') + ')', 'gi'), '<mark>$1</mark>'); };\n  $('savedList').innerHTML = list.length ? list.map((s, i) => '<button type=\"button\" class=\"saveditem' + (q ? ' match' : '') + (q && i === savedHl ? ' hl' : '') + '\" onmousedown=\"event.preventDefault()\" onclick=\"pickSaved(' + i + ')\">'\n      + '<span class=\"sn\">' + mark(s.name) + '</span>'\n      + (s.last ? '<span class=\"sm\">Last: ' + esc(assignLabel(s.last.assignTo)) + ' \u00b7 qty ' + esc(s.last.qty ?? '') + ' \u00b7 ' + esc(fmtDate(s.last.requestedAt)) + '</span>' : '<span class=\"sm\">In inventory</span>')\n      + '</button>').join('')\n    : '<div class=\"muted\" style=\"padding:10px 4px;font-size:13px\">' + (q ? 'No saved item matches. Press Enter to order \"' + esc($('o-item').value.trim()) + '\" as a new item \u2014 it gets saved here.' : 'Nothing saved yet. Items show up here after the first order.') + '</div>';\n  const hl = $('savedList').querySelector('.hl'); if(hl) hl.scrollIntoView({ block:'nearest' });\n}\nfunction savedKey(e){\n  const q = $('o-item').value.trim();\n  if(e.key === 'ArrowDown' && q && savedShown.length){ e.preventDefault(); savedHl = (savedHl + 1) % savedShown.length; renderSaved(); return; }\n  if(e.key === 'ArrowUp' && q && savedShown.length){ e.preventDefault(); savedHl = (savedHl - 1 + savedShown.length) % savedShown.length; renderSaved(); return; }\n  if(e.key === 'Escape'){ $('o-item').value = ''; savedHl = 0; renderSaved(); return; }\n  if(e.key !== 'Enter') { if(e.key.length === 1 || e.key === 'Backspace') savedHl = 0; return; }\n  e.preventDefault();\n  if(q && savedShown.length){ pickSaved(savedHl); return; }\n  submitOrder();\n}\nfunction pickSaved(i){\n  const s = savedShown[i]; if(!s) return;\n  $('o-item').value = s.name;\n  if(s.last){\n    if(!$('o-assign').value && s.last.assignTo && [...$('o-assign').options].some(o => o.value === s.last.assignTo)) $('o-assign').value = s.last.assignTo;\n    if(!$('o-note').value && s.last.note) $('o-note').value = s.last.note;\n  }\n  savedHl = 0; renderSaved();\n  const qty = $('o-qty'); qty.focus(); qty.select();\n  toast('\"' + s.name + '\" added \u2014 set the qty and press Enter to submit.');\n}\n\nfunction submitOrder(){\n  const name = $('o-item').value.trim(), assignTo = $('o-assign').value;\n  if(!name){ toast('Please enter an item name.', true); $('o-item').focus(); return; }\n  if(!assignTo){ toast('Please pick a provider (Clinic, Sarah, Erica, or Split).', true); $('o-assign').focus(); return; }\n  $('orderBtn').disabled = true;\n  act('orderRequest', { name, qty: $('o-qty').value, assignTo, note: $('o-note').value }, 'Order submitted \u2014 Jacob was emailed.').then(res => {\n    $('orderBtn').disabled = false;\n    if(!res) return;\n    Object.assign(D, res);\n    $('o-item').value = ''; $('o-qty').value = 1; $('o-note').value = ''; $('o-assign').value = '';\n    renderSupplies(); $('o-item').focus();\n  });\n}\n\nasync function editOrderCost(id){\n  const o = D.orders.find(x => x.id === id); if(!o) return;\n  const r = await ask({ title:'Edit order \u2014 ' + o.name, message:'Change how many were ordered and the cost. Leave cost blank if you don\\'t know it yet.' + askedNote(o), okText:'Save',\n    fields:[{ id:'qty', label:'How many ordered', type:'number', step:'1', value: String(o.qty), required:true },\n            { id:'price', label:'Cost each ($)', type:'number', step:'0.01', value: o.price ?? '' }] });\n  if(!r) return;\n  const res = await act('orderCost', { id, qty: r.qty, price: r.price }, 'Order updated.');\n  if(res){ Object.assign(D, res); renderSupplies(); }\n}\nasync function markOrdered(id){\n  const o = D.orders.find(x => x.id === id); if(!o) return;\n  const qs = quotesFor(o.name), best = qs[0];\n  const r = await ask({ title:'Mark \"' + o.name + '\" ordered', okText:'Mark ordered',\n    message: qs.length ? 'Saved prices (cheapest first):\\n' + qs.map(q => '\u2022 ' + q.supplier + ': ' + priceLabel(q)).join('\\n') : 'No prices saved for this item yet. Add where you ordered it from so you can compare next time.',\n    fields:[{ id:'qty', label:'How many you ordered (they asked for ' + o.qty + ')', type:'number', step:'1', value: String(o.qty), required:true },\n            { id:'supplier', label:'Ordered from', value: o.supplier || (best ? best.supplier : ''), placeholder:'e.g. Amazon' },\n            { id:'price', label:'Cost each ($) \u2014 for each one you ordered (box, case, etc.)', type:'number', step:'0.01', value: o.price ?? (best ? Number(best.price) : '') }] });\n  if(!r) return;\n  const res = await act('orderOrdered', { id, qty: r.qty, supplier: r.supplier, price: r.price }, 'Marked ordered.');\n  if(res){ Object.assign(D, res); renderSupplies(); }\n}\nasync function markReceived(id){\n  const o = D.orders.find(x => x.id === id); if(!o) return;\n  const it = o.itemId ? D.items.find(i => i.id === o.itemId) : null;\n  const r = await ask({ title:'Received \"' + o.name + '\"', okText:'Mark received',\n    message: it ? 'How many should be added to stock? (currently ' + it.qty + ')' : 'This item isn\\'t in inventory yet \u2014 it will be added' + (o.assignTo === 'Split' ? ', split between Sarah and Erica.' : '.'),\n    fields:[{ id:'addQty', label:'Add to inventory', type:'number', value: String(o.qty), required:true }] });\n  if(!r) return;\n  const res = await act('orderReceived', { id, addQty: r.addQty }, 'Received \u2014 stock updated.');\n  if(res){ Object.assign(D, res); renderSupplies(); }\n}\nasync function removeOrder(id){\n  const o = D.orders.find(x => x.id === id); if(!o) return;\n  if(!await confirmBox('Remove from queue?', 'Remove \"' + o.name + '\" from the order queue? It will not be saved in the monthly archive.', 'Remove', true)) return;\n  const res = await act('orderRemove', { id }, 'Removed.');\n  if(res){ Object.assign(D, res); renderSupplies(); }\n}\n\nfunction askedNote(o){ return (o.askedQty !== null && o.askedQty !== undefined && o.askedQty !== o.qty) ? '\\n(They asked for ' + o.askedQty + '.)' : ''; }\nfunction renderOrders(){\n  const open = queueOrders(), needs = needsOrders().length, admin = isAdmin();\n  $('orderList').innerHTML = open.length ? open.map(o => {\n    const pill = o.status === 'ordered' ? '<span class=\"tag amber\">Ordered</span>' : '<span class=\"tag red\">Needs order</span>';\n    const cost = (o.price === null || o.price === undefined) ? 'Cost: not set yet' : 'Cost: ' + money(o.price) + ' each \u00b7 Total ' + money(o.price * o.qty);\n    return '<div class=\"order-item ' + (o.status === 'ordered' ? 'ordered' : '') + '\"><div>'\n      + '<div class=\"oi-title\">' + esc(o.name) + ' \u00d7 ' + o.qty + (o.askedQty !== null && o.askedQty !== undefined && o.askedQty !== o.qty ? ' <span class=\"muted\" style=\"font-weight:400;font-size:12px\">(asked for ' + o.askedQty + ')</span>' : '') + ' ' + pill + '</div>'\n      + '<div class=\"oi-meta\">For: ' + whoChip(o.assignTo) + '</div>'\n      + '<div class=\"oi-meta\">' + cost + (o.supplier ? ' \u00b7 From <strong>' + esc(o.supplier) + '</strong>' : '') + '</div>'\n      + (cheapestLine(o.name) ? '<div class=\"oi-meta oi-best\">' + cheapestLine(o.name) + '</div>' : '')\n      + '<div class=\"oi-meta\">' + (o.by ? 'Requested by ' + esc(o.by) + ' \u00b7 ' : '') + esc(fmtDate(o.requestedAt))\n      + (o.status === 'ordered' && o.orderedAt ? ' \u00b7 Ordered ' + esc(fmtDate(o.orderedAt)) : '') + (o.note ? ' \u00b7 ' + esc(o.note) : '') + '</div>'\n      + '</div><div class=\"rowactions\">'\n      + '<button class=\"btn btn-white btn-sm\" onclick=\"openPrices(D.orders.find(x => x.id === \\''+o.id+'\\').name)\">Compare prices</button>'\n      + (admin ? '<button class=\"btn btn-white btn-sm\" onclick=\"editOrderCost(\\''+o.id+'\\')\">Edit amount / cost</button>' : '')\n      + (admin && o.status === 'needs' ? '<button class=\"btn btn-quiet btn-sm\" onclick=\"markOrdered(\\''+o.id+'\\')\">Mark ordered</button>' : '')\n      + '<button class=\"btn btn-primary btn-sm\" onclick=\"markReceived(\\''+o.id+'\\')\">Received</button>'\n      + (admin ? '<button class=\"btn btn-white btn-sm\" onclick=\"removeOrder(\\''+o.id+'\\')\">Remove</button>' : '')\n      + '</div></div>';\n  }).join('') : '<div class=\"emptymsg\">Nothing in the queue. Requests show up here and Jacob gets an email.</div>';\n\n  [$('orderBadge'), $('supBadge')].forEach(b => { b.textContent = needs; b.classList.toggle('zero', needs === 0); });\n  $('orderAlert').classList.toggle('hidden', needs === 0);\n  $('orderAlertText').textContent = needs === 1 ? '1 item needs to be ordered.' : needs + ' items need to be ordered.';\n}\n\nfunction monthlyRows(key){\n  return D.orders.filter(o => o.orderedAt && monthKey(o.orderedAt) === key && o.status !== 'needs')\n    .sort((a,b) => a.orderedAt < b.orderedAt ? 1 : -1);\n}\nfunction splitShare(assignTo, total){\n  if(total === null) return { clinic:0, providers:0 };\n  if(!assignTo || assignTo === D.house) return { clinic: total, providers: 0 };\n  return { clinic: 0, providers: total };\n}\nconst lineTotal = o => (o.price === null || o.price === undefined) ? null : o.price * o.qty;\n\nfunction renderMonthly(){\n  const pick = $('monthPick');\n  const keys = new Set(D.orders.filter(o => o.orderedAt).map(o => monthKey(o.orderedAt)).filter(Boolean));\n  keys.add(thisMonth());\n  D.items.forEach(i => { if(i.paid && i.paidDate) keys.add(monthKey(i.paidDate)); });\n  const sorted = [...keys].sort().reverse();\n  const prev = pick.value && keys.has(pick.value) ? pick.value : thisMonth();\n  pick.innerHTML = sorted.map(k => '<option value=\"'+esc(k)+'\"'+(k===prev?' selected':'')+'>'+esc(monthLabel(k))+'</option>').join('');\n  const key = pick.value || thisMonth();\n  const rows = monthlyRows(key);\n  let spent = 0, clinic = 0, providers = 0, missing = 0;\n  rows.forEach(o => { const t = lineTotal(o); if(t === null){ missing++; return; } spent += t; const p = splitShare(o.assignTo, t); clinic += p.clinic; providers += p.providers; });\n  const collected = D.items.filter(i => i.owner !== D.house && i.paid && monthKey(i.paidDate) === key).reduce((s,i) => s + i.qty*i.price, 0);\n  const owed = D.items.filter(i => i.owner !== D.house && !i.paid).reduce((s,i) => s + i.qty*i.price, 0);\n  const bottom = collected - clinic;\n  $('monthMoney').innerHTML =\n      '<div class=\"moneycard\"><div class=\"lbl\">Spent on orders</div><div class=\"amt\">'+money(spent)+'</div><div class=\"hint\">'+rows.length+' ordered</div></div>'\n    + '<div class=\"moneycard\"><div class=\"lbl\">Clinic expense</div><div class=\"amt\">'+money(clinic)+'</div><div class=\"hint\">Assigned to Clinic</div></div>'\n    + '<div class=\"moneycard\"><div class=\"lbl\">Billed to providers</div><div class=\"amt\">'+money(providers)+'</div><div class=\"hint\">Sarah / Erica / Split</div></div>'\n    + '<div class=\"moneycard good\"><div class=\"lbl\">Collected</div><div class=\"amt\">'+money(collected)+'</div><div class=\"hint\">Marked paid this month</div></div>'\n    + '<div class=\"moneycard '+(bottom >= 0 ? 'good' : 'bad')+'\"><div class=\"lbl\">Clinic bottom line</div><div class=\"amt\">'+money(bottom)+'</div><div class=\"hint\">Collected \u2212 clinic expense</div></div>'\n    + '<div class=\"moneycard\"><div class=\"lbl\">Still owed now</div><div class=\"amt\">'+money(owed)+'</div><div class=\"hint\">All unpaid balances</div></div>';\n  $('monthSummary').textContent = rows.length\n    ? monthLabel(key) + ': ' + rows.length + (rows.length === 1 ? ' order' : ' orders') + (missing ? ' \u00b7 ' + missing + ' missing a unit cost (use Edit cost on Ordering)' : '')\n    : 'Nothing marked ordered in ' + monthLabel(key) + '.';\n  $('monthBody').innerHTML = rows.length ? rows.map(o => {\n    const t = lineTotal(o);\n    return '<tr><td>' + esc(fmtDate(o.orderedAt)) + '</td>'\n      + '<td><strong>' + esc(o.name) + '</strong>' + (o.note ? '<div class=\"sub2\">' + esc(o.note) + '</div>' : '') + '</td>'\n      + '<td class=\"num\">' + o.qty + '</td><td>' + whoChip(o.assignTo) + '</td><td>' + esc(o.by || '\u2014') + '</td>'\n      + '<td class=\"num\">' + (o.price === null || o.price === undefined ? '\u2014' : money(o.price)) + '</td>'\n      + '<td class=\"num\">' + (t === null ? '\u2014' : '<strong>' + money(t) + '</strong>') + '</td>'\n      + '<td>' + (o.status === 'received' ? '<span class=\"tag green\">Received ' + esc(fmtDate(o.receivedAt)) + '</span>' : '<span class=\"tag amber\">Ordered</span>') + '</td></tr>';\n  }).join('') : '<tr><td colspan=\"8\" class=\"empty\">No orders logged for this month.</td></tr>';\n}\n\nfunction renderBalances(){\n  const admin = isAdmin();\n  const cards = D.people.filter(p => p !== D.house).map(p => {\n    const theirs = D.items.filter(i => i.owner === p);\n    const total = theirs.reduce((s,i) => s + i.qty*i.price, 0);\n    const owed = theirs.filter(i => !i.paid).reduce((s,i) => s + i.qty*i.price, 0);\n    return '<div class=\"balcard ' + esc(p) + '\"><div class=\"who2\">' + esc(p) + '</div>'\n      + '<div class=\"big\" style=\"color:' + (owed > 0 ? 'var(--flag)' : 'var(--good)') + '\">' + money(owed) + '</div>'\n      + '<div class=\"muted\">owed now \u00b7 ' + money(total) + ' total assigned (' + theirs.length + ' items)</div></div>';\n  });\n  const clinicTotal = D.items.filter(i => i.owner === D.house).reduce((s,i) => s + i.qty*i.price, 0);\n  cards.push('<div class=\"balcard Clinic\"><div class=\"who2\">Clinic (Aligned)</div><div class=\"big\">' + money(clinicTotal) + '</div><div class=\"muted\">inventory value on hand \u2014 house account</div></div>');\n  $('balCards').innerHTML = cards.join('');\n  const unpaid = D.items.filter(i => i.owner !== D.house && !i.paid);\n  $('balBody').innerHTML = unpaid.length ? unpaid.map(i =>\n    '<tr><td>' + whoChip(i.owner) + '</td><td>' + esc(i.name) + '</td><td class=\"num\">' + i.qty + '</td><td class=\"num\">' + money(i.price) + '</td>'\n    + '<td class=\"num\"><strong class=\"owedtag\">' + money(i.qty*i.price) + '</strong></td>'\n    + '<td>' + (admin ? '<button class=\"btn btn-primary btn-sm\" onclick=\"togglePaid(\\''+i.id+'\\')\">Mark paid</button>' : '') + '</td></tr>'\n  ).join('') : '<tr><td colspan=\"6\" class=\"empty\">All settled \u2014 nobody owes anything right now.</td></tr>';\n}\n\nfunction exportInventoryCSV(){\n  const rows = [['Item','Category','For','Qty','Unit Price','Total','Paid','Reorder at','Notes']];\n  D.items.forEach(i => rows.push([i.name, i.category, i.owner, i.qty, (i.price||0).toFixed(2), (i.qty*i.price).toFixed(2), i.owner === D.house ? '' : (i.paid ? 'Yes' : 'No'), i.reorderAt ?? '', i.notes]));\n  downloadCSV(rows, 'aligned-inventory.csv');\n}\nfunction exportMonthCSV(){\n  const key = $('monthPick').value || thisMonth();\n  const rows = [['Ordered date','Item','Qty','For','Requested by','Unit price','Total','Status','Received','Note','Requested date']];\n  monthlyRows(key).forEach(o => { const t = lineTotal(o); rows.push([fmtDate(o.orderedAt), o.name, o.qty, assignLabel(o.assignTo), o.by, o.price ?? '', t ?? '', o.status, fmtDate(o.receivedAt), o.note, fmtDate(o.requestedAt)]); });\n  downloadCSV(rows, 'aligned-orders-' + key + '.csv');\n}\n\n/* =========================================================\n   CLIA QC\n   ========================================================= */\nfunction renderSeg(which){\n  const el = document.querySelector('.seg[data-qc=\"'+which+'\"]');\n  const val = which === 'pos' ? ui.qcPos : ui.qcNeg;\n  el.innerHTML = ['Pass','Fail','N/A'].map(v => '<button type=\"button\" class=\"' + (v === 'N/A' ? 'NA' : v) + (val === v ? ' on' : '') + '\" onclick=\"setSeg(\\''+which+'\\',\\''+v+'\\')\">' + v + '</button>').join('');\n}\nfunction setSeg(which, v){ if(which === 'pos') ui.qcPos = v; else ui.qcNeg = v; renderSeg(which); }\n\nasync function submitQC(){\n  const test = $('q-test').value.trim(), lot = $('q-lot').value.trim(), exp = $('q-exp').value;\n  if(!test){ toast('Please enter the test / kit.', true); $('q-test').focus(); return; }\n  if(!lot){ toast('Please enter the lot number.', true); $('q-lot').focus(); return; }\n  if(!ui.qcPos || !ui.qcNeg){ toast('Pick Pass / Fail for both controls.', true); return; }\n  if(exp && exp < D.today && !await confirmBox('This kit is expired', 'The expiration date (' + exp + ') has passed. Save the entry anyway?', 'Save anyway', true)) return;\n  const fail = ui.qcPos === 'Fail' || ui.qcNeg === 'Fail';\n  $('qcBtn').disabled = true;\n  const res = await act('qcAdd', { test, lot, expiration: exp, reason: $('q-reason').value, posControl: ui.qcPos, negControl: ui.qcNeg, notes: $('q-notes').value },\n    fail ? 'Saved as FAILED \u2014 Jacob was emailed.' : 'QC entry saved \u2713');\n  $('qcBtn').disabled = false;\n  if(!res) return;\n  D.qc = res.qc;\n  $('q-lot').value = ''; $('q-exp').value = ''; $('q-notes').value = ''; ui.qcPos = ''; ui.qcNeg = ''; renderSeg('pos'); renderSeg('neg');\n  renderQC();\n}\n\nfunction qcFiltered(){\n  const q = ($('qcSearch').value || '').toLowerCase();\n  const m = $('qcMonth').value;\n  return D.qc.filter(r => (!q || r.test.toLowerCase().includes(q) || r.lot.toLowerCase().includes(q)) && (!m || monthKey(r.loggedAt) === m))\n    .sort((a,b) => a.loggedAt < b.loggedAt ? 1 : -1);\n}\n\nfunction renderQC(){\n  const tests = [...new Set([...(D.qcTests || []), ...D.qc.map(r => r.test)])];\n  $('qctestlist').innerHTML = tests.map(t => '<option value=\"'+esc(t)+'\">').join('');\n  const sel = $('qcMonth'), cur = sel.value;\n  const months = [...new Set(D.qc.map(r => monthKey(r.loggedAt)).filter(Boolean))].sort().reverse();\n  sel.innerHTML = '<option value=\"\">All months</option>' + months.map(k => '<option value=\"'+k+'\"'+(k===cur?' selected':'')+'>'+esc(monthLabel(k))+'</option>').join('');\n  const admin = isAdmin();\n  const rows = qcFiltered();\n  const res = v => '<span class=\"result ' + (v === 'N/A' ? 'NA' : v) + '\">' + esc(v) + '</span>';\n  $('qcBody').innerHTML = rows.length ? rows.map(r => {\n    const old = (Date.now() - new Date(r.loggedAt).getTime()) / 864e5 >= D.qcRetentionDays;\n    return '<tr class=\"' + (r.voided ? 'voided' : '') + '\">'\n      + '<td class=\"strike\">' + esc(fmtDateTime(r.loggedAt)) + '</td>'\n      + '<td class=\"strike\"><strong>' + esc(r.test) + '</strong></td>'\n      + '<td class=\"strike\">' + esc(r.lot) + '</td>'\n      + '<td class=\"strike\">' + esc(r.expiration ? fmtYmd(r.expiration) + ' ' + r.expiration.slice(0,4) : '\u2014') + '</td>'\n      + '<td class=\"strike\">' + esc(r.reason) + '</td>'\n      + '<td>' + res(r.posControl) + '</td><td>' + res(r.negControl) + '</td>'\n      + '<td>' + (r.voided ? '<span class=\"tag gray\">Voided</span>' : r.result === 'Fail' ? '<span class=\"tag red\">Fail</span>' : '<span class=\"tag green\">Pass</span>') + '</td>'\n      + '<td>' + esc(r.byName) + '</td>'\n      + '<td>' + (r.notes ? '<span class=\"sub2\">' + esc(r.notes) + '</span>' : '') + (r.voided ? '<div class=\"sub2\">Voided: ' + esc(r.voidReason) + ' (' + esc(r.voidedBy) + ')</div>' : '') + '</td>'\n      + '<td>' + (admin && !r.voided ? '<button class=\"btn btn-link btn-sm\" onclick=\"voidQC(\\''+r.id+'\\')\">Void</button>' : '') + (admin && old ? '<button class=\"btn btn-link btn-sm\" onclick=\"deleteQC(\\''+r.id+'\\')\">Delete</button>' : '') + '</td></tr>';\n  }).join('') : '<tr><td colspan=\"11\" class=\"empty\">No QC entries' + (D.qc.length ? ' match.' : ' yet.') + '</td></tr>';\n}\n\nasync function voidQC(id){\n  const r = await ask({ title:'Void QC entry', message:'Voided entries stay in the log (crossed out) for inspection records.', okText:'Void entry', danger:true,\n    fields:[{ id:'reason', label:'Reason', required:true, min:3, placeholder:'e.g. Entered wrong lot number' }] });\n  if(!r) return;\n  const res = await act('qcVoid', { id, reason: r.reason }, 'Entry voided.');\n  if(res){ D.qc = res.qc; renderQC(); }\n}\nasync function deleteQC(id){\n  if(!await confirmBox('Delete QC entry?', 'This entry is over 2 years old. Delete it permanently?', 'Delete', true)) return;\n  const res = await act('qcDelete', { id }, 'Deleted.');\n  if(res){ D.qc = res.qc; renderQC(); }\n}\nfunction exportQCCSV(){\n  const rows = [['Date/time','Test','Lot','Expiration','Reason','Positive control','Negative control','Result','Performed by','Notes','Voided','Void reason']];\n  qcFiltered().forEach(r => rows.push([fmtDateTime(r.loggedAt), r.test, r.lot, r.expiration, r.reason, r.posControl, r.negControl, r.result, r.byName, r.notes, r.voided ? 'Yes' : '', r.voidReason]));\n  downloadCSV(rows, 'clia-qc-log' + ($('qcMonth').value ? '-' + $('qcMonth').value : '') + '.csv');\n}\n\n/* =========================================================\n   LAB LINKS\n   ========================================================= */\nconst LINK_SVG = '<svg viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M9 3h6\"/><path d=\"M10 3v6.5L4.6 18.4A1.7 1.7 0 0 0 6 21h12a1.7 1.7 0 0 0 1.4-2.6L14 9.5V3\"/><path d=\"M7.5 15h9\"/></svg>';\nfunction renderLabLinks(){\n  const list = (D.labLinks || []).slice().sort((a,b) => a.title.localeCompare(b.title));\n  const q = ($('labSearch').value || '').trim().toLowerCase();\n  const rows = list.filter(l => !q || q.split(/\\s+/).every(w => (l.title + ' ' + l.description + ' ' + l.url).toLowerCase().includes(w)));\n  const admin = isAdmin(), me = D.me.name;\n  $('labList').innerHTML = rows.length ? rows.map(l => '<div class=\"labcard\"><div class=\"lic\">' + LINK_SVG + '</div><div class=\"lmain\">'\n      + '<a class=\"lt\" href=\"' + esc(l.url) + '\" target=\"_blank\" rel=\"noopener\">' + hl(l.title, q) + ' \u2197</a>'\n      + '<div class=\"lurl\">' + esc(l.url) + '</div>'\n      + (l.description ? '<div class=\"ldesc\">' + hl(l.description, q) + '</div>' : '') + '</div>'\n      + '<div class=\"lbtns\"><a class=\"btn btn-primary btn-sm\" href=\"' + esc(l.url) + '\" target=\"_blank\" rel=\"noopener\">Open</a>'\n      + '<button class=\"btn btn-quiet btn-sm\" onclick=\"labLinkForm(\\'' + l.id + '\\')\">Edit</button>'\n      + (admin || l.addedBy === me ? '<button class=\"btn btn-white btn-sm\" onclick=\"labLinkDelete(\\'' + l.id + '\\')\">Delete</button>' : '')\n      + '</div></div>').join('')\n    : '<div class=\"emptymsg\">' + (list.length ? 'No links match \"' + esc(q) + '\".' : 'No lab links yet \u2014 press \u201c+ Add link\u201d.') + '</div>';\n}\nasync function labLinkForm(id){\n  const l = id ? (D.labLinks || []).find(x => x.id === id) : {};\n  if(id && !l) return;\n  const r = await ask({ title: id ? 'Edit link' : 'Add a lab link', okText: id ? 'Save' : 'Add link',\n    fields:[\n      { id:'title', label:'Name', value: l.title || '', required:true, placeholder:'e.g. Opus Pathology \u2014 Test Menu' },\n      { id:'url', label:'Link (web address)', value: l.url || '', required:true, placeholder:'https://\u2026' },\n      { id:'description', label:'What is it for? (optional)', type:'textarea', value: l.description || '', placeholder:'e.g. Look up tube type and specimen requirements' }\n    ] });\n  if(!r) return;\n  const res = await act('labLinkSave', Object.assign({ id: id || '' }, r), id ? 'Saved.' : 'Link added.');\n  if(res){ D.labLinks = res.labLinks; renderLabLinks(); }\n}\nasync function labLinkDelete(id){\n  const l = (D.labLinks || []).find(x => x.id === id); if(!l) return;\n  if(!await confirmBox('Delete ' + l.title + '?', 'This takes the link off the Lab Links page for everyone.', 'Delete', true)) return;\n  const res = await act('labLinkDelete', { id }, 'Deleted.');\n  if(res){ D.labLinks = res.labLinks; renderLabLinks(); }\n}\n/* =========================================================\n   DIRECTORY \u2014 anyone can add or edit; search everything\n   ========================================================= */\nconst DIR_CATS = ['Pharmacy','Lab','Hospital','Specialist','Imaging','Insurance','Vendor / Supplier','Other'];\nfunction dirCategories(){ return [...new Set(DIR_CATS.concat((D.contacts || []).map(c => c.category).filter(Boolean)))]; }\nfunction hl(text, q){\n  const s = esc(text || ''); if(!q) return s;\n  const words = q.split(/\\s+/).filter(w => w.length > 1).map(w => w.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\\\$&'));\n  return words.length ? s.replace(new RegExp('(' + words.join('|') + ')', 'gi'), '<mark>$1</mark>') : s;\n}\nfunction renderDirectory(){\n  const list = D.contacts || [];\n  const raw = ($('dirSearch').value || '').trim().toLowerCase();\n  const digits = raw.replace(/\\D/g, '');\n  const words = raw.split(/\\s+/).filter(Boolean);\n  const cat = ui.dirCat || '';\n  const hay = c => [c.name, c.category, c.contact, c.phone, c.fax, c.email, c.address, c.website, c.notes].join(' ').toLowerCase();\n  const nums = c => [c.phone, c.fax].join(' ').replace(/\\D/g, '');\n  const match = c => !raw || words.every(w => hay(c).includes(w)) || (digits.length >= 3 && nums(c).includes(digits));\n  const inCat = list.filter(match);\n  const counts = {}; inCat.forEach(c => { const k = c.category || 'Other'; counts[k] = (counts[k] || 0) + 1; });\n  const used = Object.keys(counts).sort((a,b) => a.localeCompare(b));\n  if(cat && !used.includes(cat)) ui.dirCat = '';\n  $('dirChips').innerHTML = list.length ? '<button class=\"' + (!ui.dirCat ? 'on' : '') + '\" onclick=\"ui.dirCat=\\'\\'; renderDirectory()\">All<span class=\"n\">' + inCat.length + '</span></button>'\n    + used.map(k => '<button class=\"' + (ui.dirCat === k ? 'on' : '') + '\" onclick=\"ui.dirCat=' + esc(JSON.stringify(k)) + '; renderDirectory()\">' + esc(k) + '<span class=\"n\">' + counts[k] + '</span></button>').join('') : '';\n  const rows = inCat.filter(c => !ui.dirCat || (c.category || 'Other') === ui.dirCat).sort((a,b) => a.name.localeCompare(b.name));\n  const me = D.me.name, admin = isAdmin();\n  // \"270-762-1220 / 1221, 270-\u2026\" \u2192 each number clickable (dials the first one of a \"/\" pair); \"Ext. 1517\" stays plain text\n  const tel = v => String(v).split(/,\\s*/).map(part => {\n    const d = part.split('/')[0].replace(/[^\\d+]/g, '');\n    return d.replace(/\\D/g, '').length >= 10 ? '<a href=\"tel:' + esc(d) + '\">' + hl(part, raw) + '</a>' : hl(part, raw);\n  }).join(', ');\n  const row = (k, v, html, copy) => v ? '<div class=\"drow\"><span class=\"k\">' + k + '</span><span>' + html + (copy ? '<button class=\"cp\" title=\"Copy\" onclick=\"copyText(' + esc(JSON.stringify(v)) + ')\">\u29c9</button>' : '') + '</span></div>' : '';\n  $('dirGrid').innerHTML = rows.length ? rows.map(c => '<div class=\"dircard\">'\n      + '<h3>' + hl(c.name, raw) + (c.category ? '<span class=\"dcat\">' + esc(c.category) + '</span>' : '') + '</h3>'\n      + row('Contact', c.contact, hl(c.contact, raw))\n      + row('Phone', c.phone, tel(c.phone), true)\n      + row('Fax', c.fax, '<span style=\"font-variant-numeric:tabular-nums\">' + hl(c.fax, raw) + '</span>', true)\n      + row('Email', c.email, '<a href=\"mailto:' + esc(c.email) + '\">' + hl(c.email, raw) + '</a>', true)\n      + row('Address', c.address, hl(c.address, raw))\n      + row('Website', c.website, '<a href=\"' + esc(/^https?:\\/\\//i.test(c.website) ? c.website : 'https://' + c.website) + '\" target=\"_blank\" rel=\"noopener\">' + hl(c.website, raw) + '</a>')\n      + (c.notes ? '<div class=\"dnotes\">' + hl(c.notes, raw) + '</div>' : '')\n      + '<div class=\"dfoot\"><span>' + esc(c.updatedBy ? 'Updated by ' + c.updatedBy + ' \u00b7 ' + fmtDate(c.updatedAt) : '') + '</span><span>'\n      + '<button class=\"btn btn-quiet btn-sm\" onclick=\"contactForm(\\'' + c.id + '\\')\">Edit</button>'\n      + (admin || c.addedBy === me ? '<button class=\"btn btn-white btn-sm\" onclick=\"contactDelete(\\'' + c.id + '\\')\">Delete</button>' : '')\n      + '</span></div></div>').join('')\n    : '<div class=\"emptymsg\">' + (list.length ? 'Nothing matches \"' + esc(raw) + '\".' : 'The directory is empty \u2014 press \u201c+ Add contact\u201d to add the first one.') + '</div>';\n}\nfunction copyText(v){ try { navigator.clipboard.writeText(v); toast('Copied ' + v); } catch(e){ toast(v); } }\nasync function contactForm(id){\n  const c = id ? (D.contacts || []).find(x => x.id === id) : {};\n  if(id && !c) return;\n  const r = await ask({ title: id ? 'Edit \u2014 ' + c.name : 'Add to the directory', okText: id ? 'Save changes' : 'Add contact',\n    fields:[\n      { id:'name', label:'Name (office, pharmacy, company, person)', value: c.name || '', required:true, placeholder:'e.g. Murray-Calloway Lab' },\n      { id:'category', label:'Type', type:'select', value: c.category || '', options: [{ value:'', label:'\u2014 pick one \u2014' }].concat(dirCategories().map(k => ({ value:k, label:k }))) },\n      { id:'contact', label:'Contact person (optional)', value: c.contact || '', placeholder:'e.g. Amy at the front desk' },\n      { id:'phone', label:'Phone', value: c.phone || '', placeholder:'(270) 555-1234' },\n      { id:'fax', label:'Fax', value: c.fax || '', placeholder:'(270) 555-1235' },\n      { id:'email', label:'Email (optional)', value: c.email || '' },\n      { id:'address', label:'Address (optional)', value: c.address || '' },\n      { id:'website', label:'Website / portal (optional)', value: c.website || '' },\n      { id:'notes', label:'Notes (optional)', type:'textarea', value: c.notes || '', placeholder:'Hours, account #, who to ask for, best way to send referrals\u2026' }\n    ] });\n  if(!r) return;\n  if(!r.phone && !r.fax && !r.email && !r.address && !r.website){ toast('Add at least a phone, fax, email, address or website.', true); return contactForm(id); }\n  const res = await act('contactSave', Object.assign({ id: id || '' }, r), id ? 'Saved.' : 'Added to the directory.');\n  if(res){ D.contacts = res.contacts; renderDirectory(); }\n}\nasync function contactDelete(id){\n  const c = (D.contacts || []).find(x => x.id === id); if(!c) return;\n  if(!await confirmBox('Delete ' + c.name + '?', 'This takes it out of the directory for everyone.', 'Delete', true)) return;\n  const res = await act('contactDelete', { id }, 'Deleted.');\n  if(res){ D.contacts = res.contacts; renderDirectory(); }\n}\nfunction exportContactsCSV(){\n  const rows = [['Name','Type','Contact','Phone','Fax','Email','Address','Website','Notes']];\n  (D.contacts || []).slice().sort((a,b) => a.name.localeCompare(b.name)).forEach(c => rows.push([c.name, c.category, c.contact, c.phone, c.fax, c.email, c.address, c.website, c.notes]));\n  downloadCSV(rows, 'aligned-directory.csv');\n}\n/* =========================================================\n   NDC / LOT\n   ========================================================= */\nlet medEditingId = null;\nfunction daysUntil(ymd){ return Math.round((parseYmd(ymd) - parseYmd(D.today)) / 864e5); }\nfunction medStatus(m){\n  const d = daysUntil(m.expiration);\n  if (d < 0) return { cls:'red', label:'Expired', rank:0, d };\n  if (d <= 30) return { cls:'red', label: d === 0 ? 'Expires today' : 'Expires in ' + d + ' day' + (d === 1 ? '' : 's'), rank:1, d };\n  if (d <= 60) return { cls:'amber', label:'Expires in ' + d + ' days', rank:2, d };\n  return { cls:'green', label:'OK', rank:3, d };\n}\nfunction setMedFilter(v){ $('medFilter').value = v; renderMeds(); }\nfunction renderMeds(){\n  const meds = D.meds || [];\n  $('medNameList').innerHTML = [...new Set(meds.map(m => m.name))].map(n => '<option value=\"'+esc(n)+'\">').join('');\n  $('medLocList').innerHTML = [...new Set(meds.map(m => m.location).filter(Boolean))].map(n => '<option value=\"'+esc(n)+'\">').join('');\n  const soon = meds.filter(m => medStatus(m).d <= 60);\n  const expired = meds.filter(m => medStatus(m).d < 0).length;\n  const urgent = meds.filter(m => medStatus(m).d <= 30).length;\n  $('medBadge').textContent = urgent; $('medBadge').classList.toggle('zero', urgent === 0);\n  $('medAlert').classList.toggle('hidden', soon.length === 0);\n  $('medAlertText').textContent = (expired ? expired + ' expired' : '') + (expired && soon.length - expired ? ' \u00b7 ' : '') + (soon.length - expired ? (soon.length - expired) + ' expiring within 60 days' : '');\n  const q = ($('medSearch').value || '').toLowerCase().replace(/-/g, '');\n  const f = $('medFilter').value;\n  const admin = isAdmin();\n  const rows = meds\n    .filter(m => !q || (m.name + ' ' + m.ndc + ' ' + (m.ndc11 || '') + ' ' + m.lot).toLowerCase().replace(/-/g, '').includes(q))\n    .filter(m => !f || (f === 'expired' ? medStatus(m).d < 0 : medStatus(m).d <= 60))\n    .sort((a, b) => a.expiration < b.expiration ? -1 : a.expiration > b.expiration ? 1 : a.name.localeCompare(b.name));\n  $('medBody').innerHTML = rows.length ? rows.map(m => {\n    const st = medStatus(m);\n    return '<tr class=\"' + (st.d < 0 ? 'expiredrow' : '') + '\">'\n      + '<td><strong>' + esc(m.name) + '</strong>' + (m.notes ? '<div class=\"sub2\">' + esc(m.notes) + '</div>' : '') + '</td>'\n      + '<td class=\"nowrap\" style=\"font-variant-numeric:tabular-nums\">' + (m.ndc ? esc(m.ndc) : '<span class=\"muted\">\u2014</span>') + '<div class=\"sub2\">11: ' + ((m.ndc11 || ndc11Of(m.ndc)) ? esc(m.ndc11 || ndc11Of(m.ndc)) : '\u2014') + '</div></td>'\n      + '<td>' + esc(m.lot) + '</td>'\n      + '<td class=\"nowrap\">' + esc(parseYmd(m.expiration).toLocaleDateString([], {month:'short', day:'numeric', year:'numeric'})) + '</td>'\n      + '<td class=\"nowrap\"><span class=\"tag ' + st.cls + '\">' + esc(st.label) + '</span></td>'\n      + '<td class=\"num\">' + (m.qty === null || m.qty === undefined ? '\u2014' : m.qty) + '</td>'\n      + '<td>' + esc(m.location || '\u2014') + '</td>'\n      + '<td><span class=\"sub2\">' + esc(m.addedBy || '') + '<br>' + esc(fmtDate(m.addedAt)) + '</span></td>'\n      + '<td><div class=\"rowactions\"><button class=\"btn btn-quiet btn-sm\" onclick=\"editMed(\\''+m.id+'\\')\">Edit</button>'\n      + (admin ? '<button class=\"btn btn-white btn-sm\" onclick=\"deleteMed(\\''+m.id+'\\')\">Delete</button>' : '') + '</div></td></tr>';\n  }).join('') : '<tr><td colspan=\"9\" class=\"empty\">' + (meds.length ? 'Nothing matches.' : 'No medications listed yet \u2014 add the first one above.') + '</td></tr>';\n}\nfunction clearMedForm(){ ['m-name','m-ndc','m-ndc11','m-lot','m-exp','m-qty','m-loc','m-notes'].forEach(id => $(id).value = ''); $('m-ndc11').dataset.auto = ''; }\n/* 10-digit NDC with dashes (4-4-2, 5-3-2, 5-4-1) \u2192 11-digit 5-4-2 by adding the missing leading zero */\nfunction ndc11Of(ndc){\n  const m = String(ndc || '').trim().match(/^(\\d{4,5})-(\\d{3,4})-(\\d{1,2})$/);\n  if(!m || (m[1] + m[2] + m[3]).length !== 10) return '';\n  return m[1].padStart(5, '0') + '-' + m[2].padStart(4, '0') + '-' + m[3].padStart(2, '0');\n}\nfunction autoNdc11(){\n  const f = $('m-ndc11');\n  if(f.value && !f.dataset.auto) return;   // don't overwrite what someone typed\n  const v = ndc11Of($('m-ndc').value);\n  f.value = v; f.dataset.auto = v ? '1' : '';\n}\nfunction cancelMedEdit(){ medEditingId = null; clearMedForm(); $('medFormTitle').textContent = 'Add a medication'; $('medBtn').textContent = 'Add to list'; $('medCancel').classList.add('hidden'); }\nfunction editMed(id){\n  const m = (D.meds || []).find(x => x.id === id); if(!m) return;\n  medEditingId = id;\n  $('m-name').value = m.name; $('m-ndc').value = m.ndc; $('m-ndc11').value = m.ndc11 || ''; $('m-ndc11').dataset.auto = ''; $('m-lot').value = m.lot; $('m-exp').value = m.expiration;\n  $('m-qty').value = m.qty ?? ''; $('m-loc').value = m.location || ''; $('m-notes').value = m.notes || '';\n  $('medFormTitle').textContent = 'Edit \u2014 ' + m.name; $('medBtn').textContent = 'Save changes'; $('medCancel').classList.remove('hidden');\n  window.scrollTo({ top:0, behavior:'smooth' });\n}\nasync function submitMed(){\n  const p = { id: medEditingId || '', name: $('m-name').value.trim(), ndc: $('m-ndc').value.trim(), ndc11: $('m-ndc11').value.trim(), lot: $('m-lot').value.trim(),\n    expiration: $('m-exp').value, qty: $('m-qty').value, location: $('m-loc').value, notes: $('m-notes').value };\n  if(!p.name){ toast('Please enter the medication name.', true); $('m-name').focus(); return; }\n  if(!p.ndc && !p.ndc11){ toast('Please enter the NDC (10-digit, 11-digit, or both).', true); $('m-ndc').focus(); return; }\n  if(!p.lot){ toast('Please enter the lot number.', true); $('m-lot').focus(); return; }\n  if(!p.expiration){ toast('Please pick the expiration date.', true); $('m-exp').focus(); return; }\n  const digits = p.ndc.replace(/\\D/g, '').length;\n  if((digits < 10 || digits > 11) && !await confirmBox('Check the NDC', 'NDCs are usually 10 or 11 digits. This one has ' + digits + '. Save anyway?', 'Save anyway')) return;\n  if(p.expiration < D.today && !medEditingId && !await confirmBox('Already expired', 'That expiration date has passed. Add it anyway?', 'Add anyway', true)) return;\n  $('medBtn').disabled = true;\n  const res = await act('medSave', p, medEditingId ? 'Saved.' : 'Added to the list.');\n  $('medBtn').disabled = false;\n  if(!res) return;\n  D.meds = res.meds; cancelMedEdit(); renderMeds();\n}\nasync function deleteMed(id){\n  const m = (D.meds || []).find(x => x.id === id); if(!m) return;\n  if(!await confirmBox('Remove from list?', m.name + ' \u2014 lot ' + m.lot + '. Remove it from the NDC / Lot list?', 'Remove', true)) return;\n  const res = await act('medDelete', { id }, 'Removed.');\n  if(res){ D.meds = res.meds; renderMeds(); }\n}\nfunction exportMedsCSV(){\n  const rows = [['Medication','NDC (10-digit)','NDC (11-digit)','Lot','Expiration','Status','Qty','Location','Notes','Added by','Added on','Last updated by','Last updated']];\n  (D.meds || []).slice().sort((a,b) => a.expiration < b.expiration ? -1 : 1).forEach(m => rows.push([m.name, m.ndc, m.ndc11 || '', m.lot, m.expiration, medStatus(m).label, m.qty ?? '', m.location, m.notes, m.addedBy, fmtDate(m.addedAt), m.updatedBy, fmtDateTime(m.updatedAt)]));\n  downloadCSV(rows, 'ndc-lot-list.csv');\n}\n\n/* =========================================================\n   ADMIN\n   ========================================================= */\nfunction hourLabel(h){ h = Number(h); const am = h < 12; const hh = Math.floor(h) % 12 || 12; return hh + (h % 1 ? ':30 ' : ':00 ') + (am ? 'AM' : 'PM'); }\n\nfunction renderAdmin(){\n  if(!isAdmin()) return;\n  renderUsers();\n  renderScheduleEditor();\n  const s = D.settings || {};\n  $('set-email').value = s.notifyEmail || '';\n  document.querySelectorAll('.hourSelect').forEach(sel => {\n    sel.innerHTML = Array.from({length:34}, (_,i) => 5 + i / 2).map(h => '<option value=\"'+h+'\">'+hourLabel(h)+'</option>').join('');\n  });\n  $('set-morning').value = String(s.morningHour ?? 8.5);\n  if($('set-start')) $('set-start').value = s.startDate || '';\n  $('set-check').value = String(s.checkHour ?? 17);\n  $('set-qctests').value = (D.qcTests || []).join('\\n');\n  renderTrigger();\n  renderEmailCfg();\n}\nfunction renderTrigger(){\n  const a = D.admin || {};\n  const on = a.triggerOn;\n  $('trigPill').innerHTML = '<span class=\"pill ' + (on ? 'on' : 'off') + '\"><span class=\"dot\"></span>' + (on ? 'Daily checks running' : 'Daily checks not running yet') + '</span>';\n}\nfunction renderEmailCfg(){\n  const a = D.admin || {};\n  $('emailPill').innerHTML = '<span class=\"pill ' + (a.emailOn ? 'on' : 'off') + '\"><span class=\"dot\"></span>' + (a.emailOn ? 'Connected ' + esc(a.emailKeyHint || '') : 'Not set up') + '</span>';\n  $('em-key').value = '';\n  $('em-key').placeholder = a.emailOn ? 'Saved (' + (a.emailKeyHint || '') + ') \u2014 paste a new key to replace' : 're_\u2026';\n  $('em-from').value = a.emailFrom || '';\n  const log = a.emailLog || [];\n  const tag = st => st === 'sent' ? '<span class=\"tag green\">Sent</span>' : /^failed/.test(st) ? '<span class=\"tag red\" title=\"' + esc(st) + '\">Failed</span>' : '<span class=\"tag gray\" title=\"' + esc(st) + '\">Not sent</span>';\n  $('emailLog').innerHTML = log.length ? log.slice(0, 15).map(m => '<div style=\"padding:8px 0;border-bottom:1px solid var(--line)\"><div style=\"display:flex;justify-content:space-between;gap:8px;align-items:flex-start\"><strong style=\"color:var(--ink);font-size:13px\">' + esc(m.subject) + '</strong>' + tag(m.status) + '</div>'\n    + '<div class=\"sub2\">' + esc(m.to) + ' \u00b7 ' + esc(fmtDateTime(m.at)) + '</div></div>').join('') : 'No emails yet.';\n}\nasync function saveEmailCfg(){\n  const res = await act('emailCfgSave', { apiKey: $('em-key').value, from: $('em-from').value }, 'Email setup saved.');\n  if(res){ D.admin = res.admin; renderEmailCfg(); }\n}\nasync function refreshAdminInfo(){\n  const res = await act('adminInfo', {});\n  if(res){ D.admin = res.admin; renderTrigger(); renderEmailCfg(); }\n}\nasync function downloadBackup(){\n  const res = await act('exportAll', {});\n  if(!res) return;\n  const blob = new Blob([JSON.stringify(res, null, 2)], { type:'application/json' });\n  const a = document.createElement('a');\n  a.href = URL.createObjectURL(blob); a.download = 'clinic-hub-backup-' + new Date().toISOString().slice(0,10) + '.json';\n  document.body.appendChild(a); a.click(); a.remove();\n  setTimeout(() => URL.revokeObjectURL(a.href), 1500);\n}\n\nfunction renderUsers(){\n  const me = D.me.username;\n  $('usersBody').innerHTML = D.users.map(u =>\n    '<tr><td><strong>' + esc(u.name) + '</strong>' + (u.username === me ? ' <span class=\"tag blue\">You</span>' : '') + '</td>'\n    + '<td>' + esc(u.username) + '</td><td>' + esc(u.email || '\u2014') + '</td>'\n    + '<td>' + (u.role === 'admin' ? '<span class=\"tag blue\">Admin</span>' : '<span class=\"tag gray\">Staff</span>') + '</td>'\n    + '<td><div class=\"rowactions\"><button class=\"btn btn-quiet btn-sm\" onclick=\"editUser(\\''+esc(u.username)+'\\')\">Edit</button>'\n    + '<button class=\"btn btn-white btn-sm\" onclick=\"resetPw(\\''+esc(u.username)+'\\')\">Reset password</button>'\n    + (u.username !== me ? '<button class=\"btn btn-white btn-sm\" onclick=\"deleteUser(\\''+esc(u.username)+'\\')\">Delete</button>' : '')\n    + '</div></td></tr>').join('');\n}\nasync function addUser(){\n  const payload = { name:$('u-name').value, username:$('u-user').value, email:$('u-email').value, role:$('u-role').value, password:$('u-pass').value };\n  const res = await act('userAdd', payload, payload.email ? 'Account added. They were emailed the link and username. Give them their temporary password.' : 'Account added. Give them the link, their username and temporary password.');\n  if(!res) return;\n  D.users = res.users; ['u-name','u-user','u-email','u-pass'].forEach(id => $(id).value = ''); $('u-role').value = 'staff';\n  renderUsers(); renderScheduleEditor();\n}\nasync function editUser(username){\n  const u = D.users.find(x => x.username === username); if(!u) return;\n  const r = await ask({ title:'Edit ' + u.name, okText:'Save', fields:[\n    { id:'name', label:'Name', value:u.name, required:true },\n    { id:'email', label:'Email', type:'email', value:u.email || '' },\n    { id:'role', label:'Role', type:'select', value:u.role, options:[{value:'staff',label:'Staff'},{value:'admin',label:'Admin'}] }\n  ]});\n  if(!r) return;\n  const res = await act('userUpdate', Object.assign({ username }, r), 'Saved.');\n  if(res){ D.users = res.users; renderUsers(); renderScheduleEditor(); renderCleaning(); }\n}\nasync function resetPw(username){\n  const r = await ask({ title:'Reset password for ' + userName(username), okText:'Set password',\n    fields:[{ id:'password', label:'New temporary password (6+ characters)', required:true, min:6, requiredMsg:'Password must be at least 6 characters.' }] });\n  if(!r) return;\n  await act('userResetPw', { username, password: r.password }, 'Password reset.');\n}\nasync function deleteUser(username){\n  if(!await confirmBox('Delete account?', userName(username) + ' will no longer be able to sign in. Their past sign-offs and QC entries stay in the records.', 'Delete account', true)) return;\n  const res = await act('userDelete', { username }, 'Account deleted.');\n  if(res){ D.users = res.users; renderUsers(); renderScheduleEditor(); renderCleaning(); }\n}\n\nfunction renderScheduleEditor(){\n  const names = {}; (D.users || []).forEach(u => { names[u.name] = 1; });\n  DAYS.forEach(d => { const w = (D.schedule[d] || {}).who || {}; Object.values(w).forEach(n => { if(n) names[n] = 1; }); });\n  names['Team'] = 1;\n  const dl = '<datalist id=\"schedPeople\">' + Object.keys(names).sort().map(n => '<option value=\"'+esc(n)+'\">').join('') + '</datalist>';\n  if($('rotateWeekly')) $('rotateWeekly').checked = D.rotateWeekly !== false;\n  $('schedEditor').innerHTML = dl + DAYS.map(d => {\n    const day = D.schedule[d] || { tasks:[], who:{} };\n    const rows = day.tasks.length ? day.tasks.map(t => [ (day.who || {})[t] || '', t ]) : [['','']];\n    return '<div class=\"daycard\"><h3>' + DAY_NAMES[d] + '</h3>'\n      + '<div class=\"shead\"><span>Person</span><span>Task</span><span></span></div>'\n      + '<div id=\"sr-'+d+'\">' + rows.map(r => schedRowHtml(r[0], r[1])).join('') + '</div>'\n      + '<button class=\"btn btn-link btn-sm\" onclick=\"addSchedRow(\\''+d+'\\')\">+ Add task</button></div>';\n  }).join('');\n}\nfunction schedRowHtml(person, task){\n  return '<div class=\"srow\"><input list=\"schedPeople\" placeholder=\"Name\" value=\"'+esc(person)+'\" aria-label=\"Person\">'\n    + '<input placeholder=\"Task (e.g. Sweep)\" value=\"'+esc(task)+'\" aria-label=\"Task\">'\n    + '<button class=\"x\" title=\"Remove\" onclick=\"this.parentNode.remove()\">\u00d7</button></div>';\n}\nfunction addSchedRow(d){ $('sr-'+d).insertAdjacentHTML('beforeend', schedRowHtml('', '')); }\nasync function saveSchedule(){\n  const schedule = {};\n  for(const d of DAYS){\n    const tasks = [], who = {}, seen = {};\n    for(const row of $('sr-'+d).querySelectorAll('.srow')){\n      const [pi, ti] = row.querySelectorAll('input');\n      const person = pi.value.trim(), task = ti.value.trim();\n      if(!task){ if(person){ toast('Add a task for ' + person + ' on ' + DAY_NAMES[d] + '.', true); return; } continue; }\n      if(seen[task.toLowerCase()]){ toast('\"' + task + '\" is listed twice on ' + DAY_NAMES[d] + '. Make each task name different (e.g. \"Sweep \u2013 front\").', true); return; }\n      seen[task.toLowerCase()] = 1; tasks.push(task); if(person) who[task] = person;\n    }\n    schedule[d] = { tasks, who };\n  }\n  const res = await act('settingsSave', { schedule, rotateWeekly: $('rotateWeekly') ? $('rotateWeekly').checked : true }, 'Schedule saved.');\n  if(res){ D.schedule = res.schedule; D.weekSchedule = res.weekSchedule; D.rotateWeekly = res.rotateWeekly; renderScheduleEditor(); renderCleaning(); }\n}\nasync function saveEmailSettings(){\n  const res = await act('settingsSave', { notifyEmail: $('set-email').value, morningHour: $('set-morning').value, checkHour: $('set-check').value, startDate: $('set-start') ? $('set-start').value : undefined }, 'Email settings saved.');\n  if(res){ D.settings = res.settings; D.startDate = res.startDate || ''; renderCleaning(); }\n}\nasync function saveQcTests(){\n  const res = await act('settingsSave', { qcTests: $('set-qctests').value.split('\\n').map(s => s.trim()).filter(Boolean) }, 'QC test list saved.');\n  if(res){ D.qcTests = res.qcTests; renderQC(); }\n}\nasync function testEmail(){\n  const res = await act('testEmail', {});\n  if(res){ toast('Test email queued for ' + res.sentTo + '.'); setTimeout(refreshAdminInfo, 2500); }\n}\nasync function importOld(){\n  const url = $('imp-url').value.trim(), json = $('imp-json').value.trim();\n  if(!url && !json){ toast('Paste the old app link first.', true); return; }\n  const res = await act('importOld', { url, json, force: $('imp-force').checked });\n  if(!res) return;\n  D.items = res.items; D.orders = res.orders; renderSupplies();\n  toast('Imported ' + res.imported.items + ' items and ' + res.imported.orders + ' orders.');\n  $('imp-url').value = ''; $('imp-json').value = '';\n}\n\n/* ---------- CSV helper ---------- */\nfunction downloadCSV(rows, filename){\n  const csv = rows.map(r => r.map(c => { const s = String(c ?? ''); return /[\",\\n]/.test(s) ? '\"' + s.replace(/\"/g,'\"\"') + '\"' : s; }).join(',')).join('\\n');\n  const blob = new Blob(['\ufeff' + csv], { type:'text/csv;charset=utf-8' });\n  const a = document.createElement('a');\n  a.href = URL.createObjectURL(blob); a.download = filename;\n  document.body.appendChild(a); a.click(); a.remove();\n  setTimeout(() => URL.revokeObjectURL(a.href), 1500);\n}\n\nstart();\n</script>\n</body>\n</html>\n";
