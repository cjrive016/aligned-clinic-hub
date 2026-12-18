/**
 * ALIGNED CLINIC HUB — Google Apps Script backend
 * =================================================
 * Tabs: Cleaning sign-off · Supplies (inventory & ordering) · CLIA QC log · Admin
 *
 * HOW TO PUT IT ONLINE (one time)
 *  1. script.google.com > New project. Name it "Aligned Clinic Hub".
 *  2. Replace Code.gs with this file. Add an HTML file named "Index" and paste Index.html.
 *     (Optional) Project Settings > show appsscript.json > paste the included appsscript.json.
 *  3. Deploy > New deployment > type: Web app
 *        Execute as: Me      Who has access: Anyone
 *     Approve the Google permission screens (email, sheets, triggers).
 *  4. Open the web-app link. Enter the SETUP_CODE below and create your admin account.
 *  5. Admin tab > "Turn on automatic emails".
 *
 * All data is saved in a Google Sheet ("Aligned Clinic Hub — Data") in your Drive.
 * Things you may want to change are marked  >>> EDIT ME
 */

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

function doGet() {
  return HtmlService.createHtmlOutputFromFile('Index')
    .setTitle(CONFIG.APP_NAME)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.DEFAULT);
}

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

/** Run this once from the editor if Google asks you to authorize. Safe to run any time. */
function authorize() {
  db_();
  MailApp.getRemainingDailyQuota();
  ScriptApp.getProjectTriggers();
  return 'ok';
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
    out.admin = { triggerOn: triggerOn_(), dbUrl: db_().getUrl(), appUrl: appUrl_() };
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

function a_triggersInstall_() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'hourlyTick') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('hourlyTick').timeBased().everyMinutes(30).create();
  return { triggerOn: triggerOn_() };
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

function triggerOn_() {
  return ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'hourlyTick'; });
}

/* =====================================================================
   DATA STORE — a Google Sheet, one tab per table, everything stored as text
   ===================================================================== */

var _ss = null, _sheets = {}, _rows = {};

function db_() {
  if (_ss) return _ss;
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('db_id');
  if (id) { try { _ss = SpreadsheetApp.openById(id); } catch (e) { _ss = null; } }
  if (!_ss) {
    _ss = SpreadsheetApp.create(CONFIG.APP_NAME + ' — Data');
    props.setProperty('db_id', _ss.getId());
  }
  return _ss;
}

function sheet_(name) {
  if (_sheets[name]) return _sheets[name];
  var ss = db_();
  var cols = TABLES[name];
  var sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.getRange(1, 1, sh.getMaxRows(), Math.max(cols.length, 26)).setNumberFormat('@');
    sh.getRange(1, 1, 1, cols.length).setValues([cols]).setFontWeight('bold');
    sh.setFrozenRows(1);
    var def = ss.getSheetByName('Sheet1');
    if (def && ss.getSheets().length > 1 && def.getLastRow() === 0) ss.deleteSheet(def);
  }
  _sheets[name] = sh;
  return sh;
}

function fromCell_(c, v) {
  if (v instanceof Date) v = DATE_ONLY[c] ? ymd_(v) : v.toISOString();
  if (NUM_FIELDS[c]) return (v === '' || v === null) ? null : Number(v);
  if (BOOL_FIELDS[c]) return v === true || String(v).toUpperCase() === 'TRUE';
  return v === null || v === undefined ? '' : String(v);
}

function toCell_(c, v) {
  if (NUM_FIELDS[c]) return (v === null || v === undefined || v === '' || !isFinite(Number(v))) ? '' : String(v);
  if (BOOL_FIELDS[c]) return v ? 'TRUE' : '';
  return v === null || v === undefined ? '' : String(v);
}

function rows_(name) {
  if (_rows[name]) return _rows[name];
  var sh = sheet_(name);
  var cols = TABLES[name];
  var key = KEYS[name] || 'id';
  var last = sh.getLastRow();
  var out = [];
  if (last >= 2) {
    var vals = sh.getRange(2, 1, last - 1, cols.length).getValues();
    for (var i = 0; i < vals.length; i++) {
      var o = { _row: i + 2 };
      for (var j = 0; j < cols.length; j++) o[cols[j]] = fromCell_(cols[j], vals[i][j]);
      if (o[key] !== '') out.push(o);
    }
  }
  _rows[name] = out;
  return out;
}

function find_(name, id) {
  var key = KEYS[name] || 'id';
  if (id === null || id === undefined || id === '') return null;
  return rows_(name).filter(function (r) { return r[key] === String(id); })[0] || null;
}

function insert_(name, obj) {
  insertMany_(name, [obj]);
}

function insertMany_(name, list) {
  if (!list.length) return;
  var cols = TABLES[name];
  var sh = sheet_(name);
  var start = sh.getLastRow() + 1;
  if (sh.getMaxRows() < start + list.length) sh.insertRowsAfter(sh.getMaxRows(), list.length + 10);
  sh.getRange(start, 1, list.length, cols.length).setNumberFormat('@')
    .setValues(list.map(function (o) { return cols.map(function (c) { return toCell_(c, o[c]); }); }));
  delete _rows[name];
}

function update_(name, id, patch) {
  var r = find_(name, id);
  if (!r) return;
  var cols = TABLES[name];
  var merged = merge_(r, patch);
  sheet_(name).getRange(r._row, 1, 1, cols.length).setValues([cols.map(function (c) { return toCell_(c, merged[c]); })]);
  delete _rows[name];
}

function remove_(name, id) {
  var r = find_(name, id);
  if (!r) return;
  sheet_(name).deleteRow(r._row);
  delete _rows[name];
}

function clean_(list) {
  return list.map(function (r) { var o = {}; for (var k in r) if (k !== '_row') o[k] = r[k]; return o; });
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
