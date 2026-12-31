/**
 * Flamingo Stock Manager — Embroidery Account Backend (v4.0)
 *
 * Features:
 *   - Embroidery IN Entry: Date, Party Name (auto-added to Party_Master), Party Chalan No,
 *     Flamingo Chalan No, Design No, Unit (PCS / MTR), Qty, Remark
 *   - Embroidery OUT Entry: Linked to exact IN Entry (`InEntryID`) with STRICT over-OUT block
 *     (server-side LockService check: cannot OUT more than available balance!)
 *   - Partial OUT support (e.g. 100 PCS IN -> 40 OUT -> 60 PCS remains pending in dropdown)
 *   - Party-Wise & Design-Wise Stock summary tabs (PCS & MTR kept cleanly separated!)
 *   - Users & Permissions + Login (Name + Mobile + PIN) preserved with fast CacheService
 *
 * Tabs:
 *   1. IN_Entry         (ID | Date | Party Name | Party Chalan No | Flamingo Chalan No | Design No | Unit | Qty | Remark | Created At | Created By)
 *   2. OUT_Entry        (ID | Date | InEntryID | Party Name | Party Chalan No | Flamingo Chalan No | Design No | Unit | Qty | Remark | Created At | Created By)
 *   3. Party_Master     (Party Name | Created At | Created By)
 *   4. Stock_PartyWise  (Party Name | Unit | Total IN | Total OUT | Balance | Status | Last Updated)
 *   5. Stock_DesignWise (Design No | Unit | Total IN | Total OUT | Balance | Status | Last Updated)
 *   6. Users
 *   7. Sessions
 */

const APP_VERSION = '4.0';
const SESSION_DAYS = 3650; // Stay logged in until manual Logout or Admin disables/resets user
const SCHEMA_CACHE_KEY = 'flm_schema_ready_v4';
const PARTIES_CACHE_KEY = 'flm_parties_v4';
const AUTH_CACHE_TTL = 300; // 5 minutes fast cache for verified sessions

const DEFAULT_OWNER = {
  username: '8866622853',
  name: 'Kush',
  pin: '8866',
};

const SHEET_NAMES = {
  IN: 'IN_Entry',
  OUT: 'OUT_Entry',
  PARTIES: 'Party_Master',
  STOCK_PARTY: 'Stock_PartyWise',
  STOCK_DESIGN: 'Stock_DesignWise',
  USERS: 'Users',
  SESSIONS: 'Sessions',
};

const IN_HEADERS = [
  'ID',
  'Date',
  'Party Name',
  'Party Chalan No',
  'Flamingo Chalan No',
  'Design No',
  'Unit',
  'Qty',
  'Remark',
  'Created At',
  'Created By',
];

const OUT_HEADERS = [
  'ID',
  'Date',
  'InEntryID',
  'Party Name',
  'Party Chalan No',
  'Flamingo Chalan No',
  'Design No',
  'Unit',
  'Qty',
  'Remark',
  'Created At',
  'Created By',
];

const PARTY_HEADERS = [
  'Party Name',
  'Created At',
  'Created By',
];

const STOCK_PARTY_HEADERS = [
  'Party Name',
  'Unit',
  'Total IN',
  'Total OUT',
  'Pending Balance',
  'Status',
  'Last Updated',
];

const STOCK_DESIGN_HEADERS = [
  'Design No',
  'Unit',
  'Total IN',
  'Total OUT',
  'Pending Balance',
  'Status',
  'Last Updated',
];

const USER_HEADERS = [
  'Username',
  'Name',
  'Role',
  'Salt',
  'PinHash',
  'Active',
  'CanViewDashboard',
  'CanAddIn',
  'CanAddOut',
  'CanViewHistory',
  'CanEdit',
  'CanDelete',
  'CanExport',
  'CreatedAt',
  'UpdatedAt',
];

const SESSION_HEADERS = [
  'TokenHash',
  'Username',
  'CreatedAt',
  'ExpiresAt',
];

const ALLOWED_UNITS = ['PCS', 'MTR'];

/**
 * Run once manually from Apps Script editor to create/format all tabs.
 */
function setupSheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  ensureAllSheets_(ss, true);
  rebuildStockSheets_(ss);
  return {
    ok: true,
    version: APP_VERSION,
    message: 'All tabs ready: IN_Entry, OUT_Entry, Party_Master, Stock_PartyWise, Stock_DesignWise, Users, Sessions',
  };
}

/**
 * Emergency helper: resets Owner PIN to DEFAULT_OWNER.pin (or edit value below).
 */
function resetOwnerPin() {
  const RESET_PIN_VALUE = DEFAULT_OWNER.pin;
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ensureSheet_(ss, SHEET_NAMES.USERS, USER_HEADERS, '#450a0a');
  const rows = readDataRows_(sheet, USER_HEADERS.length);
  for (let i = 0; i < rows.length; i++) {
    if (String(rows[i][2]).toUpperCase() === 'OWNER') {
      const salt = Utilities.getUuid();
      const hash = hashPin_(salt, RESET_PIN_VALUE);
      const rowNum = i + 2;
      sheet.getRange(rowNum, 4, 1, 3).setValues([[salt, hash, true]]);
      sheet.getRange(rowNum, 15).setValue(new Date().toISOString());
      revokeUserSessions_(ss, String(rows[i][0]));
      return { ok: true, message: 'Owner PIN reset for ' + rows[i][0] };
    }
  }
  ensureDefaultOwner_(ss);
  return { ok: true, message: 'Default Owner created: ' + DEFAULT_OWNER.username };
}

/**
 * Auto-refresh stock summary tabs when edited manually inside Google Sheets.
 */
function onEdit(e) {
  try {
    if (!e || !e.range) return;
    const sheetName = e.range.getSheet().getName();
    if (sheetName === SHEET_NAMES.IN || sheetName === SHEET_NAMES.OUT) {
      rebuildStockSheets_(e.source || SpreadsheetApp.getActiveSpreadsheet());
    }
  } catch (err) {
    console.error('onEdit error:', err);
  }
}

/* ==================== HTTP Handlers ==================== */

function doGet(e) {
  try {
    const params = (e && e.parameter) || {};
    const action = String(params.action || 'getAll').trim();

    if (action === 'ping') {
      return jsonResponse_({
        ok: true,
        service: 'Flamingo Stock API',
        version: APP_VERSION,
        timestamp: new Date().toISOString(),
      });
    }

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    ensureAllSheets_(ss, false);

    if (action === 'authStatus') {
      return jsonResponse_({
        ok: true,
        version: APP_VERSION,
        needsSetup: countUsers_(ss) === 0,
      });
    }

    if (action === 'getAll') {
      const auth = requireAuth_(ss, params.token);
      if (!auth.ok) return jsonResponse_(auth);
      return jsonResponse_({
        ok: true,
        version: APP_VERSION,
        user: sanitizeUser_(auth.user),
        data: readDataForUser_(ss, auth.user),
      });
    }

    return jsonResponse_({ ok: false, error: 'Unsupported action: ' + action });
  } catch (err) {
    return jsonResponse_({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(12000);
  } catch (_) {
    return jsonResponse_({ ok: false, error: 'Server is busy. Please try again in a second.' });
  }

  try {
    const raw = e && e.postData && e.postData.contents ? e.postData.contents : '{}';
    const body = JSON.parse(raw);
    const action = String(body.action || '').trim();
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    ensureAllSheets_(ss, false);

    // Public auth actions
    if (action === 'authStatus') {
      return jsonResponse_({ ok: true, version: APP_VERSION, needsSetup: countUsers_(ss) === 0 });
    }
    if (action === 'setupOwner') {
      return jsonResponse_(handleSetupOwner_(ss, body));
    }
    if (action === 'login') {
      return jsonResponse_(handleLogin_(ss, body));
    }
    if (action === 'logout') {
      revokeToken_(ss, body.token);
      return jsonResponse_({ ok: true });
    }

    // Authenticated actions
    const auth = requireAuth_(ss, body.token);
    if (!auth.ok) return jsonResponse_(auth);
    const user = auth.user;

    switch (action) {
      case 'me':
      case 'getAll':
        return jsonResponse_({
          ok: true,
          version: APP_VERSION,
          user: sanitizeUser_(user),
          data: readDataForUser_(ss, user),
        });

      case 'addIn': {
        if (!hasPerm_(user, 'canAddIn')) return forbidden_('You do not have permission to add IN entries.');
        const res = addInEntry_(ss, body.entry || body, user);
        const data = readDataForUser_(ss, user);
        rebuildStockSheetsFromData_(ss, data._rawIn, data._rawOut);
        stripInternal_(data);
        return jsonResponse_({ ok: true, version: APP_VERSION, result: res, user: sanitizeUser_(user), data: data });
      }

      case 'addOut': {
        if (!hasPerm_(user, 'canAddOut')) return forbidden_('You do not have permission to add OUT entries.');
        const res = addOutEntry_(ss, body.entry || body, user);
        const data = readDataForUser_(ss, user);
        rebuildStockSheetsFromData_(ss, data._rawIn, data._rawOut);
        stripInternal_(data);
        return jsonResponse_({ ok: true, version: APP_VERSION, result: res, user: sanitizeUser_(user), data: data });
      }

      case 'updateIn': {
        if (!hasPerm_(user, 'canEdit')) return forbidden_('You do not have permission to edit entries.');
        const res = updateInEntry_(ss, body.entry || body, user);
        const data = readDataForUser_(ss, user);
        rebuildStockSheetsFromData_(ss, data._rawIn, data._rawOut);
        stripInternal_(data);
        return jsonResponse_({ ok: true, version: APP_VERSION, result: res, user: sanitizeUser_(user), data: data });
      }

      case 'updateOut': {
        if (!hasPerm_(user, 'canEdit')) return forbidden_('You do not have permission to edit entries.');
        const res = updateOutEntry_(ss, body.entry || body, user);
        const data = readDataForUser_(ss, user);
        rebuildStockSheetsFromData_(ss, data._rawIn, data._rawOut);
        stripInternal_(data);
        return jsonResponse_({ ok: true, version: APP_VERSION, result: res, user: sanitizeUser_(user), data: data });
      }

      case 'deleteIn': {
        if (!hasPerm_(user, 'canDelete')) return forbidden_('You do not have permission to delete entries.');
        const res = deleteInEntry_(ss, body.id);
        const data = readDataForUser_(ss, user);
        rebuildStockSheetsFromData_(ss, data._rawIn, data._rawOut);
        stripInternal_(data);
        return jsonResponse_({ ok: true, version: APP_VERSION, result: res, user: sanitizeUser_(user), data: data });
      }

      case 'deleteOut': {
        if (!hasPerm_(user, 'canDelete')) return forbidden_('You do not have permission to delete entries.');
        const res = deleteEntryById_(ss, SHEET_NAMES.OUT, body.id);
        const data = readDataForUser_(ss, user);
        rebuildStockSheetsFromData_(ss, data._rawIn, data._rawOut);
        stripInternal_(data);
        return jsonResponse_({ ok: true, version: APP_VERSION, result: res, user: sanitizeUser_(user), data: data });
      }

      case 'changeOwnPin':
        return jsonResponse_(handleChangeOwnPin_(ss, user, body));

      // Owner-only: Party Master CRUD
      case 'addParty': {
        if (user.role !== 'OWNER') return forbidden_('Only the Main Admin can manage parties.');
        const list = addParty_(ss, body.name, user);
        return jsonResponse_({ ok: true, parties: list });
      }

      case 'deleteParty': {
        if (user.role !== 'OWNER') return forbidden_('Only the Main Admin can manage parties.');
        const list = deleteParty_(ss, body.name);
        return jsonResponse_({ ok: true, parties: list });
      }

      // Owner-only: Users & Permissions
      case 'listUsers':
        if (user.role !== 'OWNER') return forbidden_('Only the Main Admin can manage users.');
        return jsonResponse_({ ok: true, users: listUsers_(ss).map(sanitizeUser_) });

      case 'saveUser': {
        if (user.role !== 'OWNER') return forbidden_('Only the Main Admin can manage users.');
        const saved = saveUser_(ss, body.user || body);
        return jsonResponse_({ ok: true, user: sanitizeUser_(saved), users: listUsers_(ss).map(sanitizeUser_) });
      }

      case 'deleteUser':
        if (user.role !== 'OWNER') return forbidden_('Only the Main Admin can delete users.');
        deleteUser_(ss, body.username);
        return jsonResponse_({ ok: true, users: listUsers_(ss).map(sanitizeUser_) });

      case 'rebuildStock': {
        if (user.role !== 'OWNER') return forbidden_('Only the Main Admin can rebuild stock.');
        rebuildStockSheets_(ss);
        return jsonResponse_({ ok: true, user: sanitizeUser_(user), data: readDataForUser_(ss, user) });
      }

      default:
        return jsonResponse_({ ok: false, error: 'Unknown action: ' + action });
    }
  } catch (err) {
    return jsonResponse_({ ok: false, error: String(err && err.message ? err.message : err) });
  } finally {
    lock.releaseLock();
  }
}

/* ==================== Party Master Helpers ==================== */

function readParties_(ss) {
  const cache = CacheService.getScriptCache();
  const cached = cache.get(PARTIES_CACHE_KEY);
  if (cached) {
    try { return JSON.parse(cached); } catch (_) {}
  }
  const sheet = ss.getSheetByName(SHEET_NAMES.PARTIES);
  if (!sheet || sheet.getLastRow() < 2) return [];
  const rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, 1).getValues();
  const seen = {};
  const list = [];
  for (let i = 0; i < rows.length; i++) {
    const p = String(unescapeText_(rows[i][0]) || '').trim().replace(/\s+/g, ' ');
    const key = p.toLowerCase();
    if (p && !seen[key]) {
      seen[key] = true;
      list.push(p);
    }
  }
  list.sort(naturalSort_);
  try { cache.put(PARTIES_CACHE_KEY, JSON.stringify(list), AUTH_CACHE_TTL); } catch (_) {}
  return list;
}

/**
 * Finds canonical party name in Party_Master (case-insensitive) or auto-adds it!
 */
function ensurePartyInMaster_(ss, nameRaw, user) {
  const name = String(nameRaw || '').trim().replace(/\s+/g, ' ');
  if (!name) throw new Error('Party Name is required.');
  const existing = readParties_(ss);
  for (let i = 0; i < existing.length; i++) {
    if (existing[i].toLowerCase() === name.toLowerCase()) {
      return existing[i];
    }
  }
  const sheet = ss.getSheetByName(SHEET_NAMES.PARTIES) || ensureSheet_(ss, SHEET_NAMES.PARTIES, PARTY_HEADERS, '#7f1d1d');
  const row = sheet.getLastRow() + 1;
  sheet.getRange(row, 1, 1, PARTY_HEADERS.length).setValues([[
    safeText_(name),
    new Date().toISOString(),
    safeText_(user ? (user.name || user.username) : ''),
  ]]);
  CacheService.getScriptCache().remove(PARTIES_CACHE_KEY);
  return name;
}

function addParty_(ss, nameRaw, user) {
  const name = String(nameRaw || '').trim().replace(/\s+/g, ' ');
  if (!name) throw new Error('Party Name is required.');
  const existing = readParties_(ss);
  const dup = existing.some(function (p) { return p.toLowerCase() === name.toLowerCase(); });
  if (dup) throw new Error('Party "' + name + '" already exists.');
  ensurePartyInMaster_(ss, name, user);
  return readParties_(ss);
}

function deleteParty_(ss, nameRaw) {
  const target = String(nameRaw || '').trim().toLowerCase();
  if (!target) throw new Error('Party Name is required.');
  const inRows = readDataRows_(ss.getSheetByName(SHEET_NAMES.IN), IN_HEADERS.length);
  const usedIn = inRows.some(function (r) {
    return String(unescapeText_(r[2]) || '').trim().toLowerCase() === target;
  });
  if (usedIn) {
    throw new Error('Cannot delete party: IN entries exist for this party.');
  }
  const sheet = ss.getSheetByName(SHEET_NAMES.PARTIES);
  if (!sheet || sheet.getLastRow() < 2) throw new Error('Party not found.');
  const vals = sheet.getRange(2, 1, sheet.getLastRow() - 1, 1).getValues();
  for (let i = vals.length - 1; i >= 0; i--) {
    if (String(unescapeText_(vals[i][0])).trim().toLowerCase() === target) {
      sheet.deleteRow(i + 2);
      CacheService.getScriptCache().remove(PARTIES_CACHE_KEY);
      return readParties_(ss);
    }
  }
  throw new Error('Party not found.');
}

/* ==================== Auth & User Management (with Fast Cache) ==================== */

function handleSetupOwner_(ss, body) {
  if (countUsers_(ss) > 0) {
    return { ok: false, error: 'Main Admin is already set up. Please login.' };
  }
  const name = String(body.name || '').trim();
  const username = normalizeUsername_(body.username);
  const pin = String(body.pin || '').trim();

  if (!name) return { ok: false, error: 'Name is required.' };
  if (!username || username.length < 3) return { ok: false, error: 'Mobile number must be at least 3 characters.' };
  if (pin.length < 4) return { ok: false, error: 'PIN must be at least 4 characters.' };

  const sheet = ensureSheet_(ss, SHEET_NAMES.USERS, USER_HEADERS, '#450a0a');
  const salt = Utilities.getUuid();
  const hash = hashPin_(salt, pin);
  const now = new Date().toISOString();
  const row = sheet.getLastRow() + 1;
  sheet.getRange(row, 1, 1, USER_HEADERS.length).setValues([[
    safeText_(username), safeText_(name), 'OWNER', salt, hash, true,
    true, true, true, true, true, true, true, now, now,
  ]]);

  const user = findUserByUsername_(ss, username);
  const token = createSession_(ss, username);
  return { ok: true, version: APP_VERSION, token: token, user: sanitizeUser_(user), data: readDataForUser_(ss, user) };
}

function handleLogin_(ss, body) {
  const username = normalizeUsername_(body.username);
  const pin = String(body.pin || '').trim();
  if (!username || !pin) return { ok: false, error: 'Please enter Mobile Number and PIN.' };

  const cache = CacheService.getScriptCache();
  const failKey = 'login_fail_' + username;
  const fails = Number(cache.get(failKey) || '0');
  if (fails >= 5) {
    return { ok: false, error: 'Too many wrong attempts. Please wait 5 minutes and try again.' };
  }

  const user = findUserByUsername_(ss, username);
  if (!user) {
    cache.put(failKey, String(fails + 1), 300);
    return { ok: false, error: 'Invalid mobile number or PIN.' };
  }
  if (!user.active) {
    return { ok: false, error: 'Your account is disabled. Please contact the Admin.' };
  }
  if (!constantTimeEquals_(hashPin_(user.salt, pin), user.pinHash)) {
    cache.put(failKey, String(fails + 1), 300);
    return { ok: false, error: 'Invalid mobile number or PIN.' };
  }

  cache.remove(failKey);
  const token = createSession_(ss, user.username);
  cacheAuthUser_(token, user);
  return { ok: true, version: APP_VERSION, token: token, user: sanitizeUser_(user), data: readDataForUser_(ss, user) };
}

function handleChangeOwnPin_(ss, user, body) {
  const currentPin = String(body.currentPin || '').trim();
  const newPin = String(body.newPin || '').trim();
  if (newPin.length < 4) return { ok: false, error: 'New PIN must be at least 4 characters.' };
  const fresh = findUserByUsername_(ss, user.username);
  if (!fresh) return { ok: false, error: 'User not found.' };
  if (!constantTimeEquals_(hashPin_(fresh.salt, currentPin), fresh.pinHash)) {
    return { ok: false, error: 'Current PIN is incorrect.' };
  }

  const sheet = ss.getSheetByName(SHEET_NAMES.USERS);
  const newSalt = Utilities.getUuid();
  const newHash = hashPin_(newSalt, newPin);
  sheet.getRange(fresh._row, 4, 1, 2).setValues([[newSalt, newHash]]);
  sheet.getRange(fresh._row, 15).setValue(new Date().toISOString());

  revokeUserSessions_(ss, fresh.username);
  const newToken = createSession_(ss, fresh.username);
  const refreshed = findUserByUsername_(ss, fresh.username);
  cacheAuthUser_(newToken, refreshed);
  return { ok: true, token: newToken, message: 'PIN updated successfully.' };
}

function cacheAuthUser_(token, user) {
  try {
    const cache = CacheService.getScriptCache();
    cache.put('tok_' + sha256Hex_(token).slice(0, 32), JSON.stringify(sanitizeUser_(user)), AUTH_CACHE_TTL);
  } catch (_) {}
}

function clearUserCache_(username) {
  try {
    const cache = CacheService.getScriptCache();
    cache.put('u_ver_' + normalizeUsername_(username), String(Date.now()), 21600);
  } catch (_) {}
}

function requireAuth_(ss, token) {
  const cleanToken = String(token || '').trim();
  if (!cleanToken) return { ok: false, authError: true, error: 'Please login first.' };

  const tokenHash = sha256Hex_(cleanToken);
  const cache = CacheService.getScriptCache();
  const tokCacheKey = 'tok_' + tokenHash.slice(0, 32);
  const cachedStr = cache.get(tokCacheKey);
  if (cachedStr) {
    try {
      const cu = JSON.parse(cachedStr);
      const cachedAt = Number(cache.get('tok_ts_' + tokenHash.slice(0, 32)) || '0');
      const invalidatedAt = Number(cache.get('u_ver_' + normalizeUsername_(cu.username)) || '0');
      if (cu && cu.username && cu.active && cachedAt >= invalidatedAt) {
        return { ok: true, user: cu };
      }
      cache.remove(tokCacheKey);
    } catch (_) {}
  }

  const sheet = ss.getSheetByName(SHEET_NAMES.SESSIONS) || ensureSheet_(ss, SHEET_NAMES.SESSIONS, SESSION_HEADERS, '#6b1d1d');
  const rows = readDataRows_(sheet, SESSION_HEADERS.length);
  const nowMs = Date.now();

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (String(r[0]) === tokenHash) {
      const expiresMs = new Date(r[3]).getTime();
      if (!isFinite(expiresMs) || expiresMs < nowMs) {
        sheet.deleteRow(i + 2);
        return { ok: false, authError: true, error: 'Session expired. Please login again.' };
      }
      const user = findUserByUsername_(ss, String(r[1]));
      if (!user || !user.active) {
        sheet.deleteRow(i + 2);
        return { ok: false, authError: true, error: 'Account disabled or removed. Please contact Admin.' };
      }
      try {
        cache.put(tokCacheKey, JSON.stringify(sanitizeUser_(user)), AUTH_CACHE_TTL);
        cache.put('tok_ts_' + tokenHash.slice(0, 32), String(Date.now()), AUTH_CACHE_TTL);
      } catch (_) {}
      return { ok: true, user: user };
    }
  }
  return { ok: false, authError: true, error: 'Session invalid. Please login again.' };
}

function createSession_(ss, username) {
  const sheet = ss.getSheetByName(SHEET_NAMES.SESSIONS) || ensureSheet_(ss, SHEET_NAMES.SESSIONS, SESSION_HEADERS, '#6b1d1d');
  const token = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
  const tokenHash = sha256Hex_(token);
  const now = new Date();
  const expires = new Date(now.getTime() + SESSION_DAYS * 24 * 60 * 60 * 1000);
  const row = sheet.getLastRow() + 1;
  sheet.getRange(row, 1, 1, SESSION_HEADERS.length).setValues([[
    tokenHash, safeText_(username), now.toISOString(), expires.toISOString(),
  ]]);
  try {
    CacheService.getScriptCache().put('tok_ts_' + tokenHash.slice(0, 32), String(Date.now()), AUTH_CACHE_TTL);
  } catch (_) {}
  return token;
}

function revokeToken_(ss, token) {
  const cleanToken = String(token || '').trim();
  if (!cleanToken) return;
  const tokenHash = sha256Hex_(cleanToken);
  try { CacheService.getScriptCache().remove('tok_' + tokenHash.slice(0, 32)); } catch (_) {}
  const sheet = ss.getSheetByName(SHEET_NAMES.SESSIONS);
  if (!sheet || sheet.getLastRow() < 2) return;
  const rows = readDataRows_(sheet, SESSION_HEADERS.length);
  for (let i = rows.length - 1; i >= 0; i--) {
    if (String(rows[i][0]) === tokenHash) sheet.deleteRow(i + 2);
  }
}

function revokeUserSessions_(ss, username) {
  const target = normalizeUsername_(username);
  clearUserCache_(target);
  const sheet = ss.getSheetByName(SHEET_NAMES.SESSIONS);
  if (!sheet || sheet.getLastRow() < 2) return;
  const rows = readDataRows_(sheet, SESSION_HEADERS.length);
  for (let i = rows.length - 1; i >= 0; i--) {
    if (normalizeUsername_(rows[i][1]) === target) sheet.deleteRow(i + 2);
  }
}

function countUsers_(ss) {
  const sheet = ss.getSheetByName(SHEET_NAMES.USERS);
  if (!sheet || sheet.getLastRow() < 2) return 0;
  const vals = sheet.getRange(2, 1, sheet.getLastRow() - 1, 1).getValues();
  let c = 0;
  for (let i = 0; i < vals.length; i++) if (String(vals[i][0]).trim()) c++;
  return c;
}

function listUsers_(ss) {
  const sheet = ss.getSheetByName(SHEET_NAMES.USERS) || ensureSheet_(ss, SHEET_NAMES.USERS, USER_HEADERS, '#450a0a');
  const rows = readDataRows_(sheet, USER_HEADERS.length);
  const list = [];
  for (let i = 0; i < rows.length; i++) {
    if (String(rows[i][0] || '').trim()) list.push(rowToUser_(rows[i], i + 2));
  }
  return list;
}

function findUserByUsername_(ss, username) {
  const target = normalizeUsername_(username);
  const users = listUsers_(ss);
  for (let i = 0; i < users.length; i++) if (users[i].username === target) return users[i];
  return null;
}

function rowToUser_(r, rowNum) {
  const role = String(r[2] || 'USER').toUpperCase() === 'OWNER' ? 'OWNER' : 'USER';
  const isOwner = role === 'OWNER';
  return {
    _row: rowNum,
    username: normalizeUsername_(unescapeText_(r[0])),
    name: unescapeText_(r[1]),
    role: role,
    salt: String(r[3] || ''),
    pinHash: String(r[4] || ''),
    active: isOwner ? true : toBool_(r[5]),
    perms: {
      canViewDashboard: isOwner ? true : toBool_(r[6]),
      canAddIn: isOwner ? true : toBool_(r[7]),
      canAddOut: isOwner ? true : toBool_(r[8]),
      canViewHistory: isOwner ? true : toBool_(r[9]),
      canEdit: isOwner ? true : toBool_(r[10]),
      canDelete: isOwner ? true : toBool_(r[11]),
      canExport: isOwner ? true : toBool_(r[12]),
    },
    createdAt: r[13] ? String(r[13]) : '',
    updatedAt: r[14] ? String(r[14]) : '',
  };
}

function sanitizeUser_(u) {
  return {
    username: u.username,
    name: u.name,
    role: u.role,
    active: u.active,
    perms: u.perms,
    createdAt: u.createdAt,
    updatedAt: u.updatedAt,
  };
}

function saveUser_(ss, input) {
  const username = normalizeUsername_(input.username);
  const name = String(input.name || '').trim();
  const pin = String(input.pin || '').trim();
  const p = input.perms || {};

  if (!username || username.length < 3) throw new Error('Mobile number must be at least 3 characters.');
  if (!name) throw new Error('User name is required.');

  const existing = findUserByUsername_(ss, username);
  const sheet = ss.getSheetByName(SHEET_NAMES.USERS) || ensureSheet_(ss, SHEET_NAMES.USERS, USER_HEADERS, '#450a0a');
  const now = new Date().toISOString();

  if (existing) {
    if (existing.role === 'OWNER') {
      throw new Error('Cannot modify Main Admin from user list. Use Change My PIN instead.');
    }
    let salt = existing.salt;
    let hash = existing.pinHash;
    let pinChanged = false;
    if (pin) {
      if (pin.length < 4) throw new Error('PIN must be at least 4 characters.');
      salt = Utilities.getUuid();
      hash = hashPin_(salt, pin);
      pinChanged = true;
    }
    const active = input.active !== false;
    sheet.getRange(existing._row, 1, 1, USER_HEADERS.length).setValues([[
      safeText_(username), safeText_(name), 'USER', salt, hash, active,
      Boolean(p.canViewDashboard), Boolean(p.canAddIn), Boolean(p.canAddOut),
      Boolean(p.canViewHistory), Boolean(p.canEdit), Boolean(p.canDelete),
      Boolean(p.canExport), existing.createdAt || now, now,
    ]]);
    clearUserCache_(username);
    if (!active || pinChanged) revokeUserSessions_(ss, username);
    return findUserByUsername_(ss, username);
  }

  if (!pin || pin.length < 4) throw new Error('PIN must be at least 4 characters for a new user.');
  const salt = Utilities.getUuid();
  const hash = hashPin_(salt, pin);
  const row = sheet.getLastRow() + 1;
  sheet.getRange(row, 1, 1, USER_HEADERS.length).setValues([[
    safeText_(username), safeText_(name), 'USER', salt, hash, input.active !== false,
    Boolean(p.canViewDashboard), Boolean(p.canAddIn), Boolean(p.canAddOut),
    Boolean(p.canViewHistory), Boolean(p.canEdit), Boolean(p.canDelete),
    Boolean(p.canExport), now, now,
  ]]);
  return findUserByUsername_(ss, username);
}

function deleteUser_(ss, usernameRaw) {
  const username = normalizeUsername_(usernameRaw);
  const existing = findUserByUsername_(ss, username);
  if (!existing) throw new Error('User not found.');
  if (existing.role === 'OWNER') throw new Error('Main Admin account cannot be deleted.');
  ss.getSheetByName(SHEET_NAMES.USERS).deleteRow(existing._row);
  revokeUserSessions_(ss, username);
}

function hasPerm_(user, permKey) {
  if (!user) return false;
  if (user.role === 'OWNER') return true;
  return Boolean(user.perms && user.perms[permKey]);
}

function forbidden_(msg) {
  return { ok: false, forbidden: true, error: msg || 'Permission denied.' };
}

/* ==================== Fast CRUD Helpers ==================== */

function addInEntry_(ss, input, user) {
  const entry = validateInEntry_(ss, input, user);
  const sheet = ss.getSheetByName(SHEET_NAMES.IN);
  const id = generateId_('IN');
  const createdAt = new Date().toISOString();
  const createdBy = user ? (user.name || user.username) : '';

  const row = sheet.getLastRow() + 1;
  sheet.getRange(row, 1, 1, IN_HEADERS.length).setValues([[
    id,
    entry.date,
    safeText_(entry.partyName),
    safeText_(entry.partyChalanNo),
    safeText_(entry.flamingoChalanNo),
    safeText_(entry.designNo),
    entry.unit,
    entry.qty,
    safeText_(entry.remark),
    createdAt,
    safeText_(createdBy),
  ]]);
  return { id: id, partyName: entry.partyName, createdAt: createdAt };
}

function addOutEntry_(ss, input, user) {
  const entry = validateOutEntry_(ss, input, '');
  const sheet = ss.getSheetByName(SHEET_NAMES.OUT);
  const id = generateId_('OUT');
  const createdAt = new Date().toISOString();
  const createdBy = user ? (user.name || user.username) : '';

  const row = sheet.getLastRow() + 1;
  sheet.getRange(row, 1, 1, OUT_HEADERS.length).setValues([[
    id,
    entry.date,
    safeText_(entry.inEntryId),
    safeText_(entry.partyName),
    safeText_(entry.partyChalanNo),
    safeText_(entry.flamingoChalanNo),
    safeText_(entry.designNo),
    entry.unit,
    entry.qty,
    safeText_(entry.remark),
    createdAt,
    safeText_(createdBy),
  ]]);
  return { id: id, createdAt: createdAt };
}

function updateInEntry_(ss, input, user) {
  const id = String(input.id || '').trim();
  if (!id) throw new Error('Entry ID is required for update.');
  const sheet = ss.getSheetByName(SHEET_NAMES.IN);
  const rowIndex = findRowById_(sheet, id);
  if (rowIndex === -1) throw new Error('IN entry not found: ' + id);

  const entry = validateInEntry_(ss, input, user);

  // Protect linked OUT entries: cannot shrink IN qty below already OUT qty or switch unit if OUT exists
  const outSheet = ss.getSheetByName(SHEET_NAMES.OUT);
  const outRows = readDataRows_(outSheet, OUT_HEADERS.length);
  let linkedOutQty = 0;
  const linkedOutRowNums = [];
  for (let i = 0; i < outRows.length; i++) {
    if (String(outRows[i][2] || '').trim() === id) {
      linkedOutQty += Number(outRows[i][8]) || 0;
      linkedOutRowNums.push(i + 2);
    }
  }
  linkedOutQty = round2_(linkedOutQty);

  const currentRow = sheet.getRange(rowIndex, 1, 1, IN_HEADERS.length).getValues()[0];
  const oldUnit = String(currentRow[6] || '').toUpperCase();
  if (linkedOutRowNums.length > 0 && oldUnit !== entry.unit) {
    throw new Error('Cannot change Unit because OUT entries already exist for this chalan/design.');
  }
  if (entry.qty < linkedOutQty) {
    throw new Error('Cannot reduce IN Qty below already OUT Qty (' + linkedOutQty + ' ' + entry.unit + ').');
  }

  sheet.getRange(rowIndex, 1, 1, IN_HEADERS.length).setValues([[
    id,
    entry.date,
    safeText_(entry.partyName),
    safeText_(entry.partyChalanNo),
    safeText_(entry.flamingoChalanNo),
    safeText_(entry.designNo),
    entry.unit,
    entry.qty,
    safeText_(entry.remark),
    currentRow[9] || new Date().toISOString(),
    currentRow[10] || safeText_(user ? (user.name || user.username) : ''),
  ]]);

  // Keep denormalized Party/Chalan/Design on linked OUT rows in sync
  if (linkedOutRowNums.length > 0) {
    linkedOutRowNums.forEach(function (rNum) {
      outSheet.getRange(rNum, 4, 1, 5).setValues([[
        safeText_(entry.partyName),
        safeText_(entry.partyChalanNo),
        safeText_(entry.flamingoChalanNo),
        safeText_(entry.designNo),
        entry.unit,
      ]]);
    });
  }

  return { id: id, updated: true };
}

function updateOutEntry_(ss, input, user) {
  const id = String(input.id || '').trim();
  if (!id) throw new Error('Entry ID is required for update.');
  const sheet = ss.getSheetByName(SHEET_NAMES.OUT);
  const rowIndex = findRowById_(sheet, id);
  if (rowIndex === -1) throw new Error('OUT entry not found: ' + id);

  const existing = sheet.getRange(rowIndex, 1, 1, OUT_HEADERS.length).getValues()[0];
  const mergedInput = {
    id: id,
    date: input.date,
    inEntryId: input.inEntryId || existing[2],
    qty: input.qty,
    remark: input.remark,
  };
  const entry = validateOutEntry_(ss, mergedInput, id);

  sheet.getRange(rowIndex, 1, 1, OUT_HEADERS.length).setValues([[
    id,
    entry.date,
    safeText_(entry.inEntryId),
    safeText_(entry.partyName),
    safeText_(entry.partyChalanNo),
    safeText_(entry.flamingoChalanNo),
    safeText_(entry.designNo),
    entry.unit,
    entry.qty,
    safeText_(entry.remark),
    existing[10] || new Date().toISOString(),
    existing[11] || safeText_(user ? (user.name || user.username) : ''),
  ]]);
  return { id: id, updated: true };
}

function deleteInEntry_(ss, id) {
  const cleanId = String(id || '').trim();
  if (!cleanId) throw new Error('Entry ID is required to delete.');
  const outRows = readDataRows_(ss.getSheetByName(SHEET_NAMES.OUT), OUT_HEADERS.length);
  let linkedCount = 0;
  for (let i = 0; i < outRows.length; i++) {
    if (String(outRows[i][2] || '').trim() === cleanId) linkedCount++;
  }
  if (linkedCount > 0) {
    throw new Error('Cannot delete IN entry: ' + linkedCount + ' OUT entr' + (linkedCount === 1 ? 'y' : 'ies') + ' linked to it. Delete OUT entries first.');
  }
  return deleteEntryById_(ss, SHEET_NAMES.IN, cleanId);
}

function deleteEntryById_(ss, sheetName, id) {
  const cleanId = String(id || '').trim();
  if (!cleanId) throw new Error('Entry ID is required to delete.');
  const sheet = ss.getSheetByName(sheetName);
  const rowIndex = findRowById_(sheet, cleanId);
  if (rowIndex === -1) throw new Error('Entry not found: ' + cleanId);
  sheet.deleteRow(rowIndex);
  return { id: cleanId, deleted: true };
}

/* ==================== Validation ==================== */

function validateInEntry_(ss, input, user) {
  const date = normalizeDateString_(input.date);
  const partyRaw = String(input.partyName || '').trim().replace(/\s+/g, ' ');
  const partyChalanNo = String(input.partyChalanNo || '').trim();
  const flamingoChalanNo = String(input.flamingoChalanNo || '').trim();
  const designNo = normalizeCode_(input.designNo);
  const unit = String(input.unit || '').trim().toUpperCase();
  const qty = Number(input.qty);
  const remark = String(input.remark || '').trim();

  if (!date) throw new Error('Date is required.');
  if (!partyRaw) throw new Error('Party Name is required.');
  if (!partyChalanNo) throw new Error('Party Chalan Number is required.');
  if (!flamingoChalanNo) throw new Error('Flamingo Chalan Number is required.');
  if (!designNo) throw new Error('Design No is required.');
  if (ALLOWED_UNITS.indexOf(unit) === -1) throw new Error('Unit must be PCS or MTR.');
  if (!isFinite(qty) || qty <= 0) throw new Error('Quantity must be greater than 0.');

  // Automatically add new party to Party_Master (case-insensitive canonical match)
  const partyName = ensurePartyInMaster_(ss, partyRaw, user);

  return {
    date: date,
    partyName: partyName,
    partyChalanNo: partyChalanNo,
    flamingoChalanNo: flamingoChalanNo,
    designNo: designNo,
    unit: unit,
    qty: round2_(qty),
    remark: remark,
  };
}

function validateOutEntry_(ss, input, excludeOutId) {
  const date = normalizeDateString_(input.date);
  const inEntryId = String(input.inEntryId || '').trim();
  const qty = round2_(Number(input.qty));
  const remark = String(input.remark || '').trim();

  if (!date) throw new Error('Date is required.');
  if (!inEntryId) throw new Error('Please select a pending Party / Chalan / Design.');
  if (!isFinite(qty) || qty <= 0) throw new Error('OUT Quantity must be greater than 0.');

  // Load authoritative IN entry
  const inSheet = ss.getSheetByName(SHEET_NAMES.IN);
  const inRows = readDataRows_(inSheet, IN_HEADERS.length);
  let matchedIn = null;
  for (let i = 0; i < inRows.length; i++) {
    if (String(inRows[i][0] || '').trim() === inEntryId) {
      matchedIn = {
        id: String(inRows[i][0]).trim(),
        partyName: unescapeText_(inRows[i][2]),
        partyChalanNo: unescapeText_(inRows[i][3]),
        flamingoChalanNo: unescapeText_(inRows[i][4]),
        designNo: normalizeCode_(unescapeText_(inRows[i][5])),
        unit: String(inRows[i][6] || '').trim().toUpperCase(),
        qty: round2_(Number(inRows[i][7]) || 0),
      };
      break;
    }
  }
  if (!matchedIn) {
    throw new Error('Selected IN entry not found. Please refresh and try again.');
  }

  // Sum existing OUT qty for this exact IN entry (excluding current OUT entry when editing)
  const outRows = readDataRows_(ss.getSheetByName(SHEET_NAMES.OUT), OUT_HEADERS.length);
  let alreadyOut = 0;
  for (let i = 0; i < outRows.length; i++) {
    const rowOutId = String(outRows[i][0] || '').trim();
    if (excludeOutId && rowOutId === excludeOutId) continue;
    if (String(outRows[i][2] || '').trim() === inEntryId) {
      alreadyOut += Number(outRows[i][8]) || 0;
    }
  }
  alreadyOut = round2_(alreadyOut);
  const available = round2_(matchedIn.qty - alreadyOut);

  // STRICT server-side Over-OUT Block!
  if (qty > available + 0.0001) {
    throw new Error(
      'OUT NOT ALLOWED! Available balance is ' + available + ' ' + matchedIn.unit +
      ', you entered ' + qty + ' ' + matchedIn.unit + '.'
    );
  }

  return {
    date: date,
    inEntryId: matchedIn.id,
    partyName: matchedIn.partyName,
    partyChalanNo: matchedIn.partyChalanNo,
    flamingoChalanNo: matchedIn.flamingoChalanNo,
    designNo: matchedIn.designNo,
    unit: matchedIn.unit,
    qty: qty,
    remark: remark,
  };
}

/* ==================== Sheet Reading & Stock Calculation ==================== */

function readDataForUser_(ss, user) {
  const full = readAllData_(ss);
  const canSeeFull = hasPerm_(user, 'canViewDashboard') || hasPerm_(user, 'canViewHistory') || hasPerm_(user, 'canEdit') || hasPerm_(user, 'canDelete');
  const canSeeStock = hasPerm_(user, 'canViewDashboard') || hasPerm_(user, 'canAddIn') || hasPerm_(user, 'canAddOut');

  return {
    inEntries: canSeeFull ? full.inEntries : full.inEntries.slice(-10),
    outEntries: canSeeFull ? full.outEntries : full.outEntries.slice(-10),
    pendingItems: canSeeStock ? full.pendingItems : [],
    stockPartyWise: canSeeStock ? full.stockPartyWise : [],
    stockDesignWise: canSeeStock ? full.stockDesignWise : [],
    parties: full.parties,
    suggestions: full.suggestions,
    sheetName: user.role === 'OWNER' ? full.sheetName : '',
    sheetUrl: user.role === 'OWNER' ? full.sheetUrl : '',
    syncedAt: full.syncedAt,
    _rawIn: full.inEntries,
    _rawOut: full.outEntries,
  };
}

function stripInternal_(data) {
  if (!data) return;
  delete data._rawIn;
  delete data._rawOut;
}

function readAllData_(ss) {
  const tz = ss.getSpreadsheetTimeZone() || 'Asia/Kolkata';
  const inRows = readDataRows_(ss.getSheetByName(SHEET_NAMES.IN), IN_HEADERS.length);
  const outRows = readDataRows_(ss.getSheetByName(SHEET_NAMES.OUT), OUT_HEADERS.length);
  const parties = readParties_(ss);

  const inEntries = [];
  const outEntries = [];
  const outByInId = {};
  const partySet = {};
  const designSet = {};
  const partyChalanSet = {};
  const flamingoChalanSet = {};

  parties.forEach(function (p) { if (p) partySet[p] = true; });

  for (let i = 0; i < outRows.length; i++) {
    const r = outRows[i];
    if (!r[0] && !r[2] && !r[3]) continue;
    const inId = String(r[2] || '').trim();
    const qty = round2_(Number(r[8]) || 0);
    if (inId) {
      outByInId[inId] = round2_((outByInId[inId] || 0) + qty);
    }
    const partyName = unescapeText_(r[3]);
    const partyChalanNo = unescapeText_(r[4]);
    const flamingoChalanNo = unescapeText_(r[5]);
    const designNo = normalizeCode_(unescapeText_(r[6]));
    const unit = String(r[7] || 'PCS').trim().toUpperCase();
    outEntries.push({
      id: String(r[0] || ('OUT-ROW-' + (i + 2))),
      date: formatDateValue_(r[1], tz),
      inEntryId: inId,
      partyName: partyName,
      partyChalanNo: partyChalanNo,
      flamingoChalanNo: flamingoChalanNo,
      designNo: designNo,
      unit: unit,
      qty: qty,
      remark: r[9] ? unescapeText_(r[9]) : '',
      createdAt: r[10] ? String(r[10]) : '',
      createdBy: r[11] ? unescapeText_(r[11]) : '',
    });
  }

  for (let i = 0; i < inRows.length; i++) {
    const r = inRows[i];
    if (!r[0] && !r[2] && !r[5]) continue;
    const id = String(r[0] || ('IN-ROW-' + (i + 2)));
    const partyName = unescapeText_(r[2]);
    const partyChalanNo = unescapeText_(r[3]);
    const flamingoChalanNo = unescapeText_(r[4]);
    const designNo = normalizeCode_(unescapeText_(r[5]));
    const unit = String(r[6] || 'PCS').trim().toUpperCase();
    const qty = round2_(Number(r[7]) || 0);
    const outQty = round2_(outByInId[id] || 0);
    const balanceQty = round2_(qty - outQty);

    if (partyName) partySet[partyName] = true;
    if (designNo) designSet[designNo] = true;
    if (partyChalanNo) partyChalanSet[partyChalanNo] = true;
    if (flamingoChalanNo) flamingoChalanSet[flamingoChalanNo] = true;

    inEntries.push({
      id: id,
      date: formatDateValue_(r[1], tz),
      partyName: partyName,
      partyChalanNo: partyChalanNo,
      flamingoChalanNo: flamingoChalanNo,
      designNo: designNo,
      unit: unit,
      qty: qty,
      outQty: outQty,
      balanceQty: balanceQty,
      remark: r[8] ? unescapeText_(r[8]) : '',
      createdAt: r[9] ? String(r[9]) : '',
      createdBy: r[10] ? unescapeText_(r[10]) : '',
    });
  }

  const pendingItems = inEntries
    .filter(function (e) { return e.balanceQty > 0.0001; })
    .slice()
    .sort(function (a, b) {
      const pCmp = naturalSort_(a.partyName, b.partyName);
      if (pCmp !== 0) return pCmp;
      const dCmp = String(a.date).localeCompare(String(b.date));
      if (dCmp !== 0) return dCmp;
      return naturalSort_(a.flamingoChalanNo, b.flamingoChalanNo);
    });

  return {
    inEntries: inEntries,
    outEntries: outEntries,
    pendingItems: pendingItems,
    stockPartyWise: computePartyWiseStock_(inEntries, outEntries),
    stockDesignWise: computeDesignWiseStock_(inEntries, outEntries),
    parties: Object.keys(partySet).sort(naturalSort_),
    suggestions: {
      parties: Object.keys(partySet).sort(naturalSort_),
      designs: Object.keys(designSet).sort(naturalSort_),
      partyChalans: Object.keys(partyChalanSet).sort(naturalSort_),
      flamingoChalans: Object.keys(flamingoChalanSet).sort(naturalSort_),
    },
    sheetName: ss.getName(),
    sheetUrl: ss.getUrl(),
    syncedAt: new Date().toISOString(),
  };
}

function computePartyWiseStock_(inEntries, outEntries) {
  const map = {};
  inEntries.forEach(function (e) {
    const p = String(e.partyName || '').trim();
    const u = String(e.unit || 'PCS').toUpperCase();
    if (!p) return;
    const key = p.toLowerCase() + '||' + u;
    if (!map[key]) {
      map[key] = { partyName: p, unit: u, totalIn: 0, totalOut: 0, balance: 0, pendingChalans: 0 };
    }
    map[key].totalIn += Number(e.qty) || 0;
    if ((Number(e.balanceQty) || 0) > 0.0001) map[key].pendingChalans += 1;
  });
  outEntries.forEach(function (e) {
    const p = String(e.partyName || '').trim();
    const u = String(e.unit || 'PCS').toUpperCase();
    if (!p) return;
    const key = p.toLowerCase() + '||' + u;
    if (!map[key]) {
      map[key] = { partyName: p, unit: u, totalIn: 0, totalOut: 0, balance: 0, pendingChalans: 0 };
    }
    map[key].totalOut += Number(e.qty) || 0;
  });
  return Object.keys(map).map(function (k) {
    const item = map[k];
    const tIn = round2_(item.totalIn);
    const tOut = round2_(item.totalOut);
    return {
      partyName: item.partyName,
      unit: item.unit,
      totalIn: tIn,
      totalOut: tOut,
      balance: round2_(tIn - tOut),
      pendingChalans: item.pendingChalans,
    };
  }).sort(function (a, b) {
    const pCmp = naturalSort_(a.partyName, b.partyName);
    return pCmp !== 0 ? pCmp : naturalSort_(a.unit, b.unit);
  });
}

function computeDesignWiseStock_(inEntries, outEntries) {
  const map = {};
  inEntries.forEach(function (e) {
    const d = normalizeCode_(e.designNo);
    const u = String(e.unit || 'PCS').toUpperCase();
    if (!d) return;
    const key = d + '||' + u;
    if (!map[key]) {
      map[key] = { designNo: d, unit: u, totalIn: 0, totalOut: 0, balance: 0, pendingChalans: 0 };
    }
    map[key].totalIn += Number(e.qty) || 0;
    if ((Number(e.balanceQty) || 0) > 0.0001) map[key].pendingChalans += 1;
  });
  outEntries.forEach(function (e) {
    const d = normalizeCode_(e.designNo);
    const u = String(e.unit || 'PCS').toUpperCase();
    if (!d) return;
    const key = d + '||' + u;
    if (!map[key]) {
      map[key] = { designNo: d, unit: u, totalIn: 0, totalOut: 0, balance: 0, pendingChalans: 0 };
    }
    map[key].totalOut += Number(e.qty) || 0;
  });
  return Object.keys(map).map(function (k) {
    const item = map[k];
    const tIn = round2_(item.totalIn);
    const tOut = round2_(item.totalOut);
    return {
      designNo: item.designNo,
      unit: item.unit,
      totalIn: tIn,
      totalOut: tOut,
      balance: round2_(tIn - tOut),
      pendingChalans: item.pendingChalans,
    };
  }).sort(function (a, b) {
    const dCmp = naturalSort_(a.designNo, b.designNo);
    return dCmp !== 0 ? dCmp : naturalSort_(a.unit, b.unit);
  });
}

function rebuildStockSheets_(ss) {
  const full = readAllData_(ss);
  rebuildStockSheetsFromData_(ss, full.inEntries, full.outEntries);
}

function rebuildStockSheetsFromData_(ss, inEntries, outEntries) {
  const tz = ss.getSpreadsheetTimeZone() || 'Asia/Kolkata';
  const nowStr = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd HH:mm');

  const partySheet = ss.getSheetByName(SHEET_NAMES.STOCK_PARTY) || ensureSheet_(ss, SHEET_NAMES.STOCK_PARTY, STOCK_PARTY_HEADERS, '#7f1d1d');
  const partyRows = computePartyWiseStock_(inEntries, outEntries).map(function (i) {
    const status = i.balance < 0 ? 'NEGATIVE' : (i.balance === 0 ? 'COMPLETED' : 'PENDING');
    return [safeText_(i.partyName), i.unit, i.totalIn, i.totalOut, i.balance, status, nowStr];
  });
  writeSummaryRows_(partySheet, partyRows, 7);

  const designSheet = ss.getSheetByName(SHEET_NAMES.STOCK_DESIGN) || ensureSheet_(ss, SHEET_NAMES.STOCK_DESIGN, STOCK_DESIGN_HEADERS, '#991b1b');
  const designRows = computeDesignWiseStock_(inEntries, outEntries).map(function (i) {
    const status = i.balance < 0 ? 'NEGATIVE' : (i.balance === 0 ? 'COMPLETED' : 'PENDING');
    return [safeText_(i.designNo), i.unit, i.totalIn, i.totalOut, i.balance, status, nowStr];
  });
  writeSummaryRows_(designSheet, designRows, 7);
}

function writeSummaryRows_(sheet, rows, colCount) {
  const lastRow = sheet.getLastRow();
  if (lastRow > 1) {
    sheet.getRange(2, 1, lastRow - 1, colCount).clearContent();
  }
  if (rows.length > 0) {
    sheet.getRange(2, 1, rows.length, colCount).setValues(rows);
  }
}

/* ==================== Sheet & Crypto Utilities ==================== */

function ensureAllSheets_(ss, force) {
  const cache = CacheService.getScriptCache();
  if (!force && cache.get(SCHEMA_CACHE_KEY) === '1') return;

  ensureSheet_(ss, SHEET_NAMES.IN, IN_HEADERS, '#b91c1c', [
    { col: 2, fmt: 'yyyy-mm-dd' }, { col: 4, fmt: '@' }, { col: 5, fmt: '@' }, { col: 6, fmt: '@' }, { col: 8, fmt: '0.##' },
  ]);
  ensureSheet_(ss, SHEET_NAMES.OUT, OUT_HEADERS, '#991b1b', [
    { col: 2, fmt: 'yyyy-mm-dd' }, { col: 5, fmt: '@' }, { col: 6, fmt: '@' }, { col: 7, fmt: '@' }, { col: 9, fmt: '0.##' },
  ]);
  ensureSheet_(ss, SHEET_NAMES.PARTIES, PARTY_HEADERS, '#7f1d1d', [{ col: 1, fmt: '@' }]);
  ensureSheet_(ss, SHEET_NAMES.STOCK_PARTY, STOCK_PARTY_HEADERS, '#7f1d1d', [
    { col: 1, fmt: '@' }, { col: 3, fmt: '0.##' }, { col: 4, fmt: '0.##' }, { col: 5, fmt: '0.##' },
  ]);
  ensureSheet_(ss, SHEET_NAMES.STOCK_DESIGN, STOCK_DESIGN_HEADERS, '#991b1b', [
    { col: 1, fmt: '@' }, { col: 3, fmt: '0.##' }, { col: 4, fmt: '0.##' }, { col: 5, fmt: '0.##' },
  ]);
  ensureSheet_(ss, SHEET_NAMES.USERS, USER_HEADERS, '#450a0a', [{ col: 1, fmt: '@' }]);
  ensureSheet_(ss, SHEET_NAMES.SESSIONS, SESSION_HEADERS, '#6b1d1d');
  ensureDefaultOwner_(ss);

  try { cache.put(SCHEMA_CACHE_KEY, '1', 21600); } catch (_) {}
}

function ensureDefaultOwner_(ss) {
  if (countUsers_(ss) > 0) return;
  const sheet = ss.getSheetByName(SHEET_NAMES.USERS);
  const salt = Utilities.getUuid();
  const hash = hashPin_(salt, DEFAULT_OWNER.pin);
  const now = new Date().toISOString();
  sheet.getRange(sheet.getLastRow() + 1, 1, 1, USER_HEADERS.length).setValues([[
    safeText_(DEFAULT_OWNER.username),
    safeText_(DEFAULT_OWNER.name),
    'OWNER',
    salt,
    hash,
    true,
    true, true, true, true, true, true, true,
    now, now,
  ]]);
}

function ensureSheet_(ss, name, headers, headerColor, formats) {
  let sheet = ss.getSheetByName(name);
  if (!sheet) sheet = ss.insertSheet(name);
  const currentCols = sheet.getMaxColumns();
  if (currentCols < headers.length) {
    sheet.insertColumnsAfter(currentCols, headers.length - currentCols);
  }
  const firstRow = sheet.getRange(1, 1, 1, headers.length).getValues()[0];
  const isEmpty = firstRow.every(function (v) { return String(v).trim() === ''; });
  if (isEmpty) {
    sheet.getRange(1, 1, 1, headers.length).setValues([headers])
      .setFontWeight('bold')
      .setFontColor('#ffffff')
      .setBackground(headerColor)
      .setVerticalAlignment('middle');
    sheet.setRowHeight(1, 30);
    sheet.setFrozenRows(1);
    if (Array.isArray(formats)) {
      const maxR = Math.max(2, sheet.getMaxRows() - 1);
      formats.forEach(function (f) {
        sheet.getRange(2, f.col, maxR, 1).setNumberFormat(f.fmt);
      });
    }
  } else {
    for (let i = 0; i < headers.length; i++) {
      if (String(firstRow[i]).trim() === '') {
        sheet.getRange(1, i + 1)
          .setValue(headers[i])
          .setFontWeight('bold')
          .setFontColor('#ffffff')
          .setBackground(headerColor);
      }
    }
  }
  return sheet;
}

function readDataRows_(sheet, colCount) {
  if (!sheet) return [];
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];
  const availCols = Math.min(colCount, sheet.getLastColumn() || colCount);
  const rows = sheet.getRange(2, 1, lastRow - 1, availCols).getValues();
  if (availCols < colCount) {
    return rows.map(function (r) {
      while (r.length < colCount) r.push('');
      return r;
    });
  }
  return rows;
}

function findRowById_(sheet, id) {
  if (!sheet) return -1;
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return -1;
  const ids = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
  for (let i = 0; i < ids.length; i++) {
    if (String(ids[i][0]).trim() === id) return i + 2;
  }
  return -1;
}

function hashPin_(salt, pin) {
  return sha256Hex_(String(salt) + ':' + String(pin));
}

function sha256Hex_(str) {
  const bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(str), Utilities.Charset.UTF_8);
  return bytes.map(function (b) {
    const v = b < 0 ? b + 256 : b;
    return (v < 16 ? '0' : '') + v.toString(16);
  }).join('');
}

function constantTimeEquals_(a, b) {
  const sa = String(a || '');
  const sb = String(b || '');
  if (sa.length !== sb.length) return false;
  let diff = 0;
  for (let i = 0; i < sa.length; i++) diff |= sa.charCodeAt(i) ^ sb.charCodeAt(i);
  return diff === 0;
}

function normalizeUsername_(val) {
  return String(val == null ? '' : val).trim().toLowerCase().replace(/\s+/g, '');
}

function normalizeCode_(val) {
  return String(val || '').trim().toUpperCase().replace(/\s+/g, ' ');
}

function naturalSort_(a, b) {
  return String(a || '').localeCompare(String(b || ''), undefined, { numeric: true, sensitivity: 'base' });
}

function toBool_(val) {
  if (val === true) return true;
  if (typeof val === 'string') return val.toLowerCase() === 'true' || val === '1' || val.toLowerCase() === 'yes';
  return Boolean(val);
}

function generateId_(prefix) {
  return prefix + '-' + Date.now().toString(36).toUpperCase() + '-' + Math.random().toString(36).substring(2, 6).toUpperCase();
}

function normalizeDateString_(val) {
  const str = String(val || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return str;
  const d = new Date(str);
  if (isNaN(d.getTime())) return '';
  return Utilities.formatDate(d, 'Asia/Kolkata', 'yyyy-MM-dd');
}

function formatDateValue_(val, tz) {
  if (!val) return '';
  if (val instanceof Date && !isNaN(val.getTime())) return Utilities.formatDate(val, tz, 'yyyy-MM-dd');
  const str = String(val).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(str)) return str.slice(0, 10);
  return str;
}

function safeText_(val) {
  const str = String(val == null ? '' : val).trim();
  return /^[=+\-@\t\r]/.test(str) ? "'" + str : str;
}

function unescapeText_(val) {
  const str = String(val == null ? '' : val).trim();
  return str.startsWith("'") ? str.slice(1) : str;
}

function round2_(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function jsonResponse_(payload) {
  return ContentService.createTextOutput(JSON.stringify(payload)).setMimeType(ContentService.MimeType.JSON);
}
