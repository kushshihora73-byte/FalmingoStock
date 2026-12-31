(function () {
  'use strict';

  const CONFIG = window.FLAMINGO_CONFIG || window.FALMINGO_CONFIG || {};
  const SHEET_URL = String(CONFIG.SHEET_WEB_APP_URL || '').trim();

  const STORAGE_KEYS = {
    TOKEN: 'flamingo_stock_token_v4',
    USER: 'flamingo_stock_user_v4',
    DATA: 'flamingo_stock_data_v4',
  };

  const PERM_LABELS = [
    ['canAddIn', 'IN'],
    ['canAddOut', 'OUT'],
    ['canViewDashboard', 'Stock'],
    ['canViewHistory', 'History'],
    ['canEdit', 'Edit'],
    ['canDelete', 'Delete'],
    ['canExport', 'CSV'],
  ];

  const state = {
    token: localStorage.getItem(STORAGE_KEYS.TOKEN) || '',
    user: null,
    users: [],
    activeTab: 'in',
    historyTab: 'in',
    stockMode: 'party', // 'party' | 'design'
    stockUnitFilter: 'all', // 'all' | 'PCS' | 'MTR'
    stockStatusFilter: 'all', // 'all' | 'pending' | 'done'
    stockPartyFilter: '',
    stockDesignFilter: '',
    stockSearch: '',
    historySearch: '',
    inEntries: [],
    outEntries: [],
    pendingItems: [],
    stockPartyWise: [],
    stockDesignWise: [],
    parties: [],
    suggestions: { parties: [], designs: [], partyChalans: [], flamingoChalans: [] },
    sheetWebUrl: '',
    syncedAt: null,
    modalContext: null, // { mode: 'party'|'design', key: '...' }
    editingUsername: null,
    editingOutOrigQty: 0,
    editingOutOrigInId: '',
    pickerOpen: false,
    pickerSearch: '',
    deferredInstallPrompt: null,
    pendingSaves: 0,
    saveChain: Promise.resolve(),
  };

  /* ==================== Init ==================== */

  document.addEventListener('DOMContentLoaded', init);

  function init() {
    if (CONFIG.APP_TITLE) {
      el('authTitle').textContent = CONFIG.APP_TITLE;
      el('appTitle').textContent = CONFIG.APP_TITLE;
      document.title = CONFIG.APP_TITLE;
    }
    setDefaultDates();
    setInUnit('PCS');
    bindEvents();
    registerPwa();
    if (navigator.storage && typeof navigator.storage.persist === 'function') {
      navigator.storage.persist().catch(function () {});
    }
    bootstrapAuth();
  }

  function registerPwa() {
    if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
      navigator.serviceWorker.register('./sw.js').catch(function () {});
    }
    window.addEventListener('beforeinstallprompt', function (e) {
      e.preventDefault();
      state.deferredInstallPrompt = e;
      el('installBanner').hidden = false;
    });
    window.addEventListener('appinstalled', function () {
      state.deferredInstallPrompt = null;
      el('installBanner').hidden = true;
      showToast('App installed!', 'success');
    });
  }

  function setDefaultDates() {
    const today = getLocalToday();
    if (!el('inDate').value) el('inDate').value = today;
    if (!el('outDate').value) el('outDate').value = today;
  }

  function setInUnit(unit) {
    const u = String(unit || 'PCS').toUpperCase() === 'MTR' ? 'MTR' : 'PCS';
    el('inUnit').value = u;
    el('inQtyUnitBadge').textContent = u;
    document.querySelectorAll('#inUnitToggle .unit-btn').forEach(function (btn) {
      btn.classList.toggle('active', btn.dataset.unit === u);
    });
    updateInLiveSummary();
  }

  /* ==================== Auth & API ==================== */

  async function bootstrapAuth() {
    el('authError').hidden = true;
    if (!SHEET_URL) {
      showAuthScreen();
      showAuthError('Google Sheet Web App URL is not configured yet in config.js.');
      return;
    }

    const savedToken = localStorage.getItem(STORAGE_KEYS.TOKEN) || '';
    const savedUser = readJsonStorage(STORAGE_KEYS.USER);
    if (savedToken && savedUser && savedUser.username) {
      const cachedData = readJsonStorage(STORAGE_KEYS.DATA);
      state.token = savedToken;
      state.user = savedUser;
      enterApp(savedToken, savedUser, cachedData || null);
      refreshData(false);
      return;
    }
    showAuthScreen();
  }

  function showAuthScreen() {
    el('appShell').hidden = true;
    el('authScreen').hidden = false;
    el('loginForm').hidden = false;
  }

  function showAuthError(msg) {
    el('authError').textContent = msg;
    el('authError').hidden = false;
  }

  function clearSession() {
    state.token = '';
    state.user = null;
    state.users = [];
    state.inEntries = [];
    state.outEntries = [];
    state.pendingItems = [];
    state.stockPartyWise = [];
    state.stockDesignWise = [];
    state.parties = [];
    state.suggestions = { parties: [], designs: [], partyChalans: [], flamingoChalans: [] };
    state.sheetWebUrl = '';
    state.syncedAt = null;
    const link = el('openSheetLink');
    if (link) {
      link.removeAttribute('href');
      link.hidden = true;
    }
    localStorage.removeItem(STORAGE_KEYS.TOKEN);
    localStorage.removeItem(STORAGE_KEYS.USER);
    localStorage.removeItem(STORAGE_KEYS.DATA);
  }

  function enterApp(token, user, data) {
    state.token = token;
    state.user = user;
    localStorage.setItem(STORAGE_KEYS.TOKEN, token);
    localStorage.setItem(STORAGE_KEYS.USER, JSON.stringify(user));

    if (data) applyServerData(data);

    el('authScreen').hidden = true;
    el('appShell').hidden = false;

    applyPermissionsUI();
    switchTab(getFirstAllowedTab());
    renderAll();

    if (isOwner()) loadUsersList(false);
  }

  async function handleLoginSubmit(e) {
    e.preventDefault();
    el('authError').hidden = true;
    const name = el('loginName').value.trim();
    const username = el('loginUsername').value.trim().replace(/\s+/g, '');
    const pin = el('loginPin').value.trim();
    if (!name || !username || !pin) {
      showAuthError('Please enter Name, Mobile Number, and PIN.');
      return;
    }

    const btn = el('loginSubmitBtn');
    btn.disabled = true;
    btn.textContent = 'Checking...';
    try {
      const res = await apiPost({ action: 'login', name: name, username: username, pin: pin });
      if (!res.ok) throw new Error(res.error || 'Login failed.');
      el('loginPin').value = '';
      enterApp(res.token, res.user, res.data);
      showToast('Welcome, ' + (res.user.name || res.user.username) + '!', 'success');
    } catch (err) {
      showAuthError(err.message || 'Login failed.');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Login';
    }
  }

  async function handleLogout() {
    if (!confirm('Logout from Flamingo Stock?')) return;
    const token = state.token;
    clearSession();
    showAuthScreen();
    if (token && SHEET_URL) {
      apiPost({ action: 'logout', token: token }).catch(function () {});
    }
  }

  async function apiPost(payload) {
    const body = Object.assign({}, payload);
    if (CONFIG.API_KEY) body.apiKey = CONFIG.API_KEY;
    if (state.token && !body.token) body.token = state.token;

    const controller = new AbortController();
    const timer = setTimeout(function () { controller.abort(); }, 25000);
    try {
      const res = await fetch(SHEET_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(body),
        redirect: 'follow',
        signal: controller.signal,
      });
      const text = await res.text();
      let json;
      try {
        json = JSON.parse(text);
      } catch (_) {
        throw new Error('Invalid server response. Make sure Apps Script Web App is deployed as Anyone.');
      }
      if (json.unauthorized) {
        clearSession();
        showAuthScreen();
        showAuthError(json.error || 'Session expired. Please login again.');
      }
      return json;
    } catch (err) {
      if (err && err.name === 'AbortError') {
        throw new Error('Server took too long. Check internet and try again.');
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  function applyServerData(data) {
    state.inEntries = Array.isArray(data.inEntries) ? data.inEntries : [];
    state.outEntries = Array.isArray(data.outEntries) ? data.outEntries : [];
    state.parties = Array.isArray(data.parties) ? data.parties : [];
    state.suggestions = data.suggestions || { parties: [], designs: [], partyChalans: [], flamingoChalans: [] };
    if (data.sheetUrl) state.sheetWebUrl = data.sheetUrl;
    state.syncedAt = data.syncedAt || new Date().toISOString();

    recomputeLocalStock();
    persistDataCache();
  }

  function persistDataCache() {
    try {
      localStorage.setItem(STORAGE_KEYS.DATA, JSON.stringify({
        inEntries: state.inEntries,
        outEntries: state.outEntries,
        parties: state.parties,
        suggestions: state.suggestions,
        sheetUrl: state.sheetWebUrl,
        syncedAt: state.syncedAt,
      }));
    } catch (_) {}
  }

  function recomputeLocalStock() {
    const outByIn = {};
    const partySet = {};
    const designSet = {};
    const pChalanSet = {};
    const fChalanSet = {};

    (state.parties || []).forEach(function (p) { if (p) partySet[p] = true; });

    state.outEntries.forEach(function (e) {
      const inId = String(e.inEntryId || '').trim();
      if (inId) outByIn[inId] = round2((outByIn[inId] || 0) + (Number(e.qty) || 0));
      if (e.flamingoChalanNo) fChalanSet[e.flamingoChalanNo] = true;
    });

    state.inEntries.forEach(function (e) {
      const qty = round2(Number(e.qty) || 0);
      const outQty = round2(outByIn[e.id] || 0);
      e.qty = qty;
      e.outQty = outQty;
      e.balanceQty = round2(qty - outQty);
      if (e.partyName) partySet[e.partyName] = true;
      if (e.designNo) designSet[normalizeCode(e.designNo)] = true;
      if (e.partyChalanNo) pChalanSet[e.partyChalanNo] = true;
    });

    state.pendingItems = state.inEntries
      .filter(function (e) { return e.balanceQty > 0.0001; })
      .slice()
      .sort(function (a, b) {
        const pCmp = naturalSort(a.partyName, b.partyName);
        if (pCmp !== 0) return pCmp;
        const dCmp = String(a.date).localeCompare(String(b.date));
        if (dCmp !== 0) return dCmp;
        return naturalSort(a.partyChalanNo, b.partyChalanNo);
      });

    // Party-wise grouped by (partyName + unit)
    const pMap = {};
    state.inEntries.forEach(function (e) {
      const p = String(e.partyName || '').trim();
      const u = String(e.unit || 'PCS').toUpperCase();
      if (!p) return;
      const k = p.toLowerCase() + '||' + u;
      if (!pMap[k]) pMap[k] = { partyName: p, unit: u, totalIn: 0, totalOut: 0, balance: 0, pendingChalans: 0 };
      pMap[k].totalIn += Number(e.qty) || 0;
      if (e.balanceQty > 0.0001) pMap[k].pendingChalans += 1;
    });
    state.outEntries.forEach(function (e) {
      const p = String(e.partyName || '').trim();
      const u = String(e.unit || 'PCS').toUpperCase();
      if (!p) return;
      const k = p.toLowerCase() + '||' + u;
      if (!pMap[k]) pMap[k] = { partyName: p, unit: u, totalIn: 0, totalOut: 0, balance: 0, pendingChalans: 0 };
      pMap[k].totalOut += Number(e.qty) || 0;
    });
    state.stockPartyWise = Object.keys(pMap).map(function (k) {
      const i = pMap[k];
      const tIn = round2(i.totalIn);
      const tOut = round2(i.totalOut);
      return {
        partyName: i.partyName,
        unit: i.unit,
        totalIn: tIn,
        totalOut: tOut,
        balance: round2(tIn - tOut),
        pendingChalans: i.pendingChalans,
      };
    }).sort(function (a, b) {
      const c = naturalSort(a.partyName, b.partyName);
      return c !== 0 ? c : naturalSort(a.unit, b.unit);
    });

    // Design-wise grouped by (designNo + unit)
    const dMap = {};
    state.inEntries.forEach(function (e) {
      const d = normalizeCode(e.designNo);
      const u = String(e.unit || 'PCS').toUpperCase();
      if (!d) return;
      const k = d + '||' + u;
      if (!dMap[k]) dMap[k] = { designNo: d, unit: u, totalIn: 0, totalOut: 0, balance: 0, pendingChalans: 0 };
      dMap[k].totalIn += Number(e.qty) || 0;
      if (e.balanceQty > 0.0001) dMap[k].pendingChalans += 1;
    });
    state.outEntries.forEach(function (e) {
      const d = normalizeCode(e.designNo);
      const u = String(e.unit || 'PCS').toUpperCase();
      if (!d) return;
      const k = d + '||' + u;
      if (!dMap[k]) dMap[k] = { designNo: d, unit: u, totalIn: 0, totalOut: 0, balance: 0, pendingChalans: 0 };
      dMap[k].totalOut += Number(e.qty) || 0;
    });
    state.stockDesignWise = Object.keys(dMap).map(function (k) {
      const i = dMap[k];
      const tIn = round2(i.totalIn);
      const tOut = round2(i.totalOut);
      return {
        designNo: i.designNo,
        unit: i.unit,
        totalIn: tIn,
        totalOut: tOut,
        balance: round2(tIn - tOut),
        pendingChalans: i.pendingChalans,
      };
    }).sort(function (a, b) {
      const c = naturalSort(a.designNo, b.designNo);
      return c !== 0 ? c : naturalSort(a.unit, b.unit);
    });

    // Keep state.parties strictly as Party_Master (do NOT re-add deleted parties from old IN entries!)
    const cleanParties = [];
    const seenMaster = {};
    (state.parties || []).forEach(function (p) {
      const clean = String(p || '').trim();
      const k = clean.toLowerCase();
      if (clean && !seenMaster[k]) {
        seenMaster[k] = true;
        cleanParties.push(clean);
      }
    });
    cleanParties.sort(naturalSort);
    state.parties = cleanParties;
    state.suggestions = {
      parties: cleanParties,
      designs: Object.keys(designSet).sort(naturalSort),
      partyChalans: Object.keys(pChalanSet).sort(naturalSort),
      flamingoChalans: Object.keys(fChalanSet).sort(naturalSort),
    };
  }

  async function refreshData(showFeedback) {
    if (!state.token || !SHEET_URL) return;
    setSyncState('syncing', 'Syncing...');
    el('refreshBtn').classList.add('spinning');
    try {
      const res = await apiPost({ action: 'getAll' });
      if (!res.ok) throw new Error(res.error || 'Refresh failed.');
      if (res.user) {
        state.user = res.user;
        localStorage.setItem(STORAGE_KEYS.USER, JSON.stringify(res.user));
        applyPermissionsUI();
      }
      if (state.pendingSaves === 0) {
        applyServerData(res.data);
        renderAll();
      }
      setSyncState('live', 'Live');
      if (showFeedback) showToast('Data refreshed', 'success');
    } catch (err) {
      setSyncState('error', 'Offline');
      if (showFeedback) showToast(err.message || 'Refresh failed', 'error');
    } finally {
      el('refreshBtn').classList.remove('spinning');
    }
  }

  function enqueueBackgroundSave(payload, onFailRollback) {
    state.pendingSaves++;
    setSyncState('syncing', 'Saving...');
    state.saveChain = state.saveChain
      .then(async function () {
        const res = await apiPost(payload);
        if (!res.ok) throw new Error(res.error || 'Save failed.');
        if (state.pendingSaves <= 1 && res.data) {
          applyServerData(res.data);
          renderAll();
        }
      })
      .catch(function (err) {
        if (typeof onFailRollback === 'function') onFailRollback();
        setSyncState('error', 'Failed');
        showToast(err.message || 'Could not save to Google Sheet.', 'error');
      })
      .finally(function () {
        state.pendingSaves = Math.max(0, state.pendingSaves - 1);
        if (state.pendingSaves === 0 && el('syncPill').className.indexOf('error') === -1) {
          setSyncState('live', 'Live');
        }
      });
  }

  /* ==================== Permissions & Navigation ==================== */

  function isOwner() {
    return Boolean(state.user && state.user.role === 'OWNER');
  }

  function can(perm) {
    if (!state.user) return false;
    if (isOwner()) return true;
    return Boolean(state.user.perms && state.user.perms[perm]);
  }

  function getFirstAllowedTab() {
    const order = ['in', 'out', 'dashboard', 'history', 'admin'];
    const map = {
      in: 'canAddIn',
      out: 'canAddOut',
      dashboard: 'canViewDashboard',
      history: 'canViewHistory',
    };
    for (let i = 0; i < order.length; i++) {
      const tab = order[i];
      if (tab === 'admin' || can(map[tab])) return tab;
    }
    return 'admin';
  }

  function applyPermissionsUI() {
    const u = state.user;
    if (!u) return;
    el('userBadgeText').textContent = (u.name || u.username) + (isOwner() ? ' • Main Admin' : ' • Karigar');
    el('desktopAdminLabel').textContent = isOwner() ? 'Admin' : 'Account';
    el('mobileAdminLabel').textContent = isOwner() ? 'Admin' : 'Account';
    el('ownerUsersCard').hidden = !isOwner();
    el('ownerPartyCard').hidden = !isOwner();

    document.querySelectorAll('[data-perm]').forEach(function (node) {
      node.hidden = !can(node.dataset.perm);
    });

    el('dashboardExportGroup').hidden = !can('canExport');
    el('exportHistoryCsvBtn').hidden = !can('canExport');
    el('quickEntryHeader').hidden = !can('canAddOut');
    el('histInActHead').hidden = !(can('canEdit') || can('canDelete'));
    el('histOutActHead').hidden = !(can('canEdit') || can('canDelete'));

    el('accountCardTitle').textContent = isOwner() ? 'Main Admin Account' : 'My Account';
    el('accountCardSub').textContent = (u.name || u.username) + ' (' + u.username + ')';
    el('myPermsBox').innerHTML = renderPermChips(u);

    const link = el('openSheetLink');
    if (isOwner() && state.sheetWebUrl) {
      link.href = state.sheetWebUrl;
      link.hidden = false;
    } else {
      link.hidden = true;
    }
  }

  function switchTab(tab) {
    if (tab !== 'admin') {
      const permMap = { in: 'canAddIn', out: 'canAddOut', dashboard: 'canViewDashboard', history: 'canViewHistory' };
      if (!can(permMap[tab])) tab = getFirstAllowedTab();
    }
    state.activeTab = tab;

    document.querySelectorAll('.view').forEach(function (v) { v.classList.remove('active'); });
    const target = el('view-' + tab);
    if (target) target.classList.add('active');

    document.querySelectorAll('.mode-btn, .bnav-btn').forEach(function (btn) {
      btn.classList.toggle('active', btn.dataset.tab === tab);
    });

    if (tab === 'out') {
      populateOutPartyDropdown();
      renderPendingPickerList();
      validateOutQtyLive();
    }
    if (tab === 'admin' && isOwner()) {
      loadUsersList(false);
      renderPartyMaster();
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  /* ==================== Event Binding ==================== */

  function bindEvents() {
    el('loginForm').addEventListener('submit', handleLoginSubmit);
    el('refreshBtn').addEventListener('click', function () { refreshData(true); });
    el('headerLogoutBtn').addEventListener('click', handleLogout);
    el('logoutBtn').addEventListener('click', handleLogout);

    document.querySelectorAll('[data-toggle-pin]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        const input = el(btn.dataset.togglePin);
        input.type = input.type === 'password' ? 'text' : 'password';
      });
    });

    // Install PWA
    el('installAppBtn').addEventListener('click', async function () {
      if (!state.deferredInstallPrompt) return;
      state.deferredInstallPrompt.prompt();
      await state.deferredInstallPrompt.userChoice;
      state.deferredInstallPrompt = null;
      el('installBanner').hidden = true;
    });
    el('guideInstallBtn').addEventListener('click', function () { openModal('installModal'); });
    el('closeInstallModalBtn').addEventListener('click', function () { closeModal('installModal'); });
    el('closeInstallFooterBtn').addEventListener('click', function () { closeModal('installModal'); });

    // Navigation
    document.querySelectorAll('.mode-btn, .bnav-btn').forEach(function (btn) {
      btn.addEventListener('click', function () { switchTab(btn.dataset.tab); });
    });

    // IN Unit Toggle
    document.querySelectorAll('#inUnitToggle .unit-btn').forEach(function (btn) {
      btn.addEventListener('click', function () { setInUnit(btn.dataset.unit); });
    });

    // IN Form
    el('inForm').addEventListener('submit', handleInSubmit);
    el('inCancelEditBtn').addEventListener('click', resetInForm);
    ['inParty', 'inDesign', 'inQty'].forEach(function (id) {
      el(id).addEventListener('input', updateInLiveSummary);
    });

    // OUT Form & Custom Pending Picker
    el('outForm').addEventListener('submit', handleOutSubmit);
    el('outCancelEditBtn').addEventListener('click', resetOutForm);
    el('outParty').addEventListener('change', handleOutPartyChange);
    el('pendingPickerBtn').addEventListener('click', togglePendingPicker);
    el('pendingPickerSearch').addEventListener('input', function (e) {
      state.pickerSearch = e.target.value;
      renderPendingPickerList();
    });
    el('outQty').addEventListener('input', validateOutQtyLive);
    el('outFlamingoChalan').addEventListener('input', validateOutQtyLive);

    // Close pending picker when clicking outside
    document.addEventListener('click', function (e) {
      if (state.pickerOpen && !el('pendingPicker').contains(e.target)) {
        closePendingPicker();
      }
    });

    // Dashboard Modes & Filters
    document.querySelectorAll('#stockModeTabs .sub-tab').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.stockMode = btn.dataset.stockMode;
        document.querySelectorAll('#stockModeTabs .sub-tab').forEach(function (b) {
          b.classList.toggle('active', b === btn);
        });
        renderDashboard();
      });
    });

    el('stockSearchInput').addEventListener('input', function (e) {
      state.stockSearch = e.target.value;
      renderDashboard();
    });
    el('stockPartyFilter').addEventListener('change', function (e) {
      state.stockPartyFilter = e.target.value;
      renderDashboard();
    });
    el('stockDesignFilter').addEventListener('change', function (e) {
      state.stockDesignFilter = e.target.value;
      renderDashboard();
    });

    document.querySelectorAll('#stockUnitChips .chip').forEach(function (chip) {
      chip.addEventListener('click', function () {
        state.stockUnitFilter = chip.dataset.unitFilter;
        document.querySelectorAll('#stockUnitChips .chip').forEach(function (c) {
          c.classList.toggle('active', c === chip);
        });
        renderDashboard();
      });
    });

    document.querySelectorAll('#stockStatusChips .chip').forEach(function (chip) {
      chip.addEventListener('click', function () {
        state.stockStatusFilter = chip.dataset.statusFilter;
        document.querySelectorAll('#stockStatusChips .chip').forEach(function (c) {
          c.classList.toggle('active', c === chip);
        });
        renderDashboard();
      });
    });

    el('exportStockCsvBtn').addEventListener('click', exportStockCsv);
    el('printStockBtn').addEventListener('click', function () { window.print(); });

    // History
    document.querySelectorAll('[data-history]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.historyTab = btn.dataset.history;
        document.querySelectorAll('[data-history]').forEach(function (b) { b.classList.toggle('active', b === btn); });
        el('historyInWrap').hidden = state.historyTab !== 'in';
        el('historyOutWrap').hidden = state.historyTab !== 'out';
      });
    });
    el('historySearchInput').addEventListener('input', function (e) {
      state.historySearch = e.target.value;
      renderHistory();
    });
    el('exportHistoryCsvBtn').addEventListener('click', exportHistoryCsv);

    // Detail Modal
    el('closeDetailModalBtn').addEventListener('click', function () { closeModal('detailModal'); });
    el('closeDetailFooterBtn').addEventListener('click', function () { closeModal('detailModal'); });
    el('modalQuickInBtn').addEventListener('click', function () {
      const ctx = state.modalContext;
      closeModal('detailModal');
      switchTab('in');
      if (ctx && ctx.mode === 'party') el('inParty').value = ctx.key;
      if (ctx && ctx.mode === 'design') el('inDesign').value = ctx.key;
      updateInLiveSummary();
    });
    el('modalQuickOutBtn').addEventListener('click', function () {
      const ctx = state.modalContext;
      closeModal('detailModal');
      startQuickOut(ctx && ctx.mode === 'party' ? ctx.key : '', ctx && ctx.mode === 'design' ? ctx.key : '');
    });

    // Party Master (Owner)
    el('partyForm').addEventListener('submit', handleAddParty);

    // Users & Permissions Modal
    el('addUserBtn').addEventListener('click', function () { openUserModal(null); });
    el('closeUserModalBtn').addEventListener('click', function () { closeModal('userModal'); });
    el('cancelUserModalBtn').addEventListener('click', function () { closeModal('userModal'); });
    el('userForm').addEventListener('submit', handleSaveUser);

    // Change PIN Modal
    el('changePinBtn').addEventListener('click', function () {
      el('pinForm').reset();
      openModal('pinModal');
    });
    el('closePinModalBtn').addEventListener('click', function () { closeModal('pinModal'); });
    el('cancelPinModalBtn').addEventListener('click', function () { closeModal('pinModal'); });
    el('pinForm').addEventListener('submit', handleChangeOwnPin);

    // Backdrop close
    document.querySelectorAll('.modal-backdrop').forEach(function (bd) {
      bd.addEventListener('click', function (e) { if (e.target === bd) bd.classList.remove('open'); });
    });
  }

  /* ==================== IN Form Logic ==================== */

  function updateInLiveSummary() {
    const party = el('inParty').value.trim();
    const design = el('inDesign').value.trim();
    const unit = el('inUnit').value || 'PCS';
    const qty = Number(el('inQty').value) || 0;

    // Auto-master party hint
    const hint = el('inPartyHint');
    if (!party) {
      hint.textContent = 'Navu party name automatic Master ma add thase';
      hint.className = 'field-hint';
    } else {
      const exists = state.parties.some(function (p) { return p.toLowerCase() === party.toLowerCase(); });
      if (exists) {
        hint.textContent = 'Existing party selected';
        hint.className = 'field-hint ok';
      } else {
        hint.textContent = 'New party — automatic Party Master ma add thase!';
        hint.className = 'field-hint warn';
      }
    }

    const parts = [];
    if (party) parts.push('Party: <strong>' + escapeHtml(party) + '</strong>');
    if (design) parts.push('Design: <strong>' + escapeHtml(normalizeCode(design)) + '</strong>');
    if (qty > 0) parts.push('Qty: <strong>' + formatNum(qty) + ' ' + unit + '</strong>');
    el('inLiveSummary').innerHTML = parts.length ? parts.join(' &nbsp;•&nbsp; ') : '<span>Ready to save IN entry.</span>';
  }

  function resetInForm() {
    el('inEditId').value = '';
    el('inEditBadge').hidden = true;
    el('inCancelEditBtn').hidden = true;
    el('inSubmitBtn').textContent = 'Save IN Entry';
    el('inDate').value = getLocalToday();
    el('inParty').value = '';
    el('inPartyChalan').value = '';
    el('inDesign').value = '';
    el('inQty').value = '';
    el('inRemark').value = '';
    setInUnit('PCS');
    updateInLiveSummary();
  }

  function handleInSubmit(e) {
    e.preventDefault();
    const editId = el('inEditId').value.trim();
    const rawParty = el('inParty').value.trim().replace(/\s+/g, ' ');
    const canonicalParty = findCanonicalParty(rawParty) || rawParty;
    const entry = {
      id: editId || undefined,
      date: el('inDate').value,
      partyName: canonicalParty,
      partyChalanNo: el('inPartyChalan').value.trim(),
      flamingoChalanNo: '',
      designNo: normalizeCode(el('inDesign').value),
      unit: el('inUnit').value || 'PCS',
      qty: round2(Number(el('inQty').value)),
      remark: el('inRemark').value.trim(),
    };

    if (!entry.date || !entry.partyName || !entry.partyChalanNo || !entry.designNo || !(entry.qty > 0)) {
      showToast('Please fill all required fields cleanly.', 'warn');
      return;
    }

    // If editing, block shrinking below already OUT qty or switching unit if OUT exists
    if (editId) {
      const old = state.inEntries.find(function (x) { return x.id === editId; });
      if (old) {
        if ((old.outQty || 0) > 0 && old.unit !== entry.unit) {
          showToast('Unit cannot be changed because OUT entries already exist.', 'error');
          return;
        }
        if (entry.qty < (old.outQty || 0)) {
          showToast('IN Qty cannot be less than already OUT Qty (' + formatNum(old.outQty) + ' ' + old.unit + ').', 'error');
          return;
        }
      }
    }

    const prevSnapshot = JSON.stringify({ inEntries: state.inEntries, outEntries: state.outEntries, parties: state.parties });
    const tempId = editId || ('TMP-IN-' + Date.now());

    if (editId) {
      const idx = state.inEntries.findIndex(function (x) { return x.id === editId; });
      if (idx !== -1) {
        state.inEntries[idx] = Object.assign({}, state.inEntries[idx], entry);
      }
      state.outEntries.forEach(function (o) {
        if (o.inEntryId === editId) {
          o.partyName = entry.partyName;
          o.partyChalanNo = entry.partyChalanNo;
          o.designNo = entry.designNo;
          o.unit = entry.unit;
        }
      });
    } else {
      state.inEntries.push(Object.assign({}, entry, {
        id: tempId,
        outQty: 0,
        balanceQty: entry.qty,
        createdAt: new Date().toISOString(),
        createdBy: state.user ? (state.user.name || state.user.username) : '',
      }));
    }

    if (!state.parties.some(function (p) { return p.toLowerCase() === entry.partyName.toLowerCase(); })) {
      state.parties.push(entry.partyName);
    }

    recomputeLocalStock();
    persistDataCache();
    renderAll();

    // Clear EVERYTHING in the IN form after saving
    resetInForm();
    el('inParty').focus();
    showToast(editId ? 'IN updated!' : 'IN saved! (' + entry.qty + ' ' + entry.unit + ')', 'success');

    enqueueBackgroundSave(
      { action: editId ? 'updateIn' : 'addIn', entry: entry },
      function () {
        const snap = JSON.parse(prevSnapshot);
        state.inEntries = snap.inEntries;
        state.outEntries = snap.outEntries;
        state.parties = snap.parties;
        recomputeLocalStock();
        persistDataCache();
        renderAll();
      }
    );
  }

  /* ==================== OUT Form & Custom Pending Picker ==================== */

  function getPartiesWithPending(includeParty) {
    const counts = {};
    state.pendingItems.forEach(function (item) {
      const p = String(item.partyName || '').trim();
      if (!p) return;
      if (!counts[p]) counts[p] = { count: 0, pcs: 0, mtr: 0 };
      counts[p].count += 1;
      if (item.unit === 'MTR') counts[p].mtr = round2(counts[p].mtr + item.balanceQty);
      else counts[p].pcs = round2(counts[p].pcs + item.balanceQty);
    });
    if (includeParty && !counts[includeParty]) {
      counts[includeParty] = { count: 0, pcs: 0, mtr: 0 };
    }
    return Object.keys(counts).sort(naturalSort).map(function (name) {
      return { name: name, stats: counts[name] };
    });
  }

  function populateOutPartyDropdown() {
    const sel = el('outParty');
    const prev = sel.value;
    const editParty = el('outEditId').value ? (getSelectedInEntry() ? getSelectedInEntry().partyName : '') : '';
    const list = getPartiesWithPending(editParty || '');

    sel.innerHTML = '';
    const ph = document.createElement('option');
    ph.value = '';
    ph.textContent = list.length ? '-- Select Party --' : 'No pending stock available';
    sel.appendChild(ph);

    list.forEach(function (p) {
      const opt = document.createElement('option');
      opt.value = p.name;
      const bits = [];
      if (p.stats.pcs > 0) bits.push(formatNum(p.stats.pcs) + ' PCS');
      if (p.stats.mtr > 0) bits.push(formatNum(p.stats.mtr) + ' MTR');
      opt.textContent = p.name + (bits.length ? '  (' + bits.join(', ') + ' pending)' : '');
      sel.appendChild(opt);
    });

    if (prev && list.some(function (x) { return x.name === prev; })) {
      sel.value = prev;
    }

    el('outPartyHint').textContent = list.length
      ? list.length + ' part' + (list.length === 1 ? 'y' : 'ies') + ' ma pending mal chhe'
      : 'Koi pan party no pending mal nathi';
  }

  function getPickerCandidatesForParty(partyName) {
    if (!partyName) return [];
    const target = partyName.toLowerCase();
    const list = state.pendingItems.filter(function (item) {
      return String(item.partyName || '').toLowerCase() === target;
    }).slice();

    // During edit, ensure the currently linked IN entry is still selectable even if balance is 0
    if (el('outEditId').value && state.editingOutOrigInId) {
      const already = list.some(function (x) { return x.id === state.editingOutOrigInId; });
      if (!already) {
        const orig = state.inEntries.find(function (x) { return x.id === state.editingOutOrigInId; });
        if (orig && String(orig.partyName || '').toLowerCase() === target) {
          list.unshift(orig);
        }
      }
    }
    return list;
  }

  function handleOutPartyChange() {
    const party = el('outParty').value;
    clearSelectedPendingItem();
    closePendingPicker();

    if (!party) {
      el('pendingPickerBtn').disabled = true;
      el('pendingPickerLabel').textContent = 'First select a Party above';
      validateOutQtyLive();
      return;
    }

    const candidates = getPickerCandidatesForParty(party);
    el('pendingPickerBtn').disabled = candidates.length === 0;
    if (candidates.length === 1) {
      // Super karigar-friendly: auto-select if party only has 1 pending item!
      selectPendingItem(candidates[0]);
    } else {
      el('pendingPickerLabel').textContent = 'Tap to select (' + candidates.length + ' pending items)';
      renderPendingPickerList();
      openPendingPicker();
    }
  }

  function togglePendingPicker() {
    if (el('pendingPickerBtn').disabled) return;
    if (state.pickerOpen) closePendingPicker();
    else openPendingPicker();
  }

  function openPendingPicker() {
    state.pickerOpen = true;
    state.pickerSearch = '';
    el('pendingPickerSearch').value = '';
    el('pendingPickerMenu').hidden = false;
    el('pendingPickerBtn').classList.add('open');
    el('pendingPickerBtn').setAttribute('aria-expanded', 'true');
    renderPendingPickerList();
  }

  function closePendingPicker() {
    state.pickerOpen = false;
    el('pendingPickerMenu').hidden = true;
    el('pendingPickerBtn').classList.remove('open');
    el('pendingPickerBtn').setAttribute('aria-expanded', 'false');
  }

  function renderPendingPickerList() {
    const party = el('outParty').value;
    const container = el('pendingPickerList');
    const q = state.pickerSearch.trim().toLowerCase();
    const selectedId = el('outInEntryId').value;

    const candidates = getPickerCandidatesForParty(party).filter(function (item) {
      if (!q) return true;
      const hay = (item.designNo + ' ' + item.partyChalanNo + ' ' + item.flamingoChalanNo + ' ' + item.date + ' ' + item.unit).toLowerCase();
      return hay.indexOf(q) !== -1;
    });

    if (!candidates.length) {
      container.innerHTML = '<div class="picker-empty">No matching pending chalan / design found.</div>';
      return;
    }

    container.innerHTML = candidates.map(function (item) {
      const avail = getAvailableForInEntry(item);
      const isSel = item.id === selectedId;
      return '<button type="button" class="picker-option' + (isSel ? ' selected' : '') + '" data-pick-id="' + escapeAttr(item.id) + '">' +
        '<div class="picker-opt-main">' +
          '<div class="picker-opt-title">' +
            '<span class="picker-chalan-pill">Chalan: ' + escapeHtml(item.partyChalanNo) + '</span>' +
            unitTag(item.unit) +
          '</div>' +
          '<div class="picker-opt-meta">' +
            '<span>Design: <strong>' + escapeHtml(item.designNo) + '</strong></span>' +
            '<span>Date: ' + escapeHtml(item.date) + '</span>' +
          '</div>' +
        '</div>' +
        '<div class="picker-opt-qty">' +
          '<strong class="num">' + formatNum(avail) + '</strong>' +
          '<span>' + escapeHtml(item.unit) + ' left</span>' +
        '</div>' +
      '</button>';
    }).join('');

    container.querySelectorAll('[data-pick-id]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        const found = state.inEntries.find(function (x) { return x.id === btn.dataset.pickId; });
        if (found) selectPendingItem(found);
      });
    });
  }

  function selectPendingItem(item) {
    el('outInEntryId').value = item.id;
    const avail = getAvailableForInEntry(item);
    el('pendingPickerLabel').textContent =
      'Chalan ' + item.partyChalanNo + ' • Design ' + item.designNo + ' (' + formatNum(avail) + ' ' + item.unit + ' left)';
    closePendingPicker();

    el('outAutoPartyChalan').textContent = item.partyChalanNo;
    el('outAutoDesign').textContent = item.designNo;
    el('outAutoUnit').textContent = item.unit;
    el('outAutofillBox').hidden = false;

    el('outQtyUnitBadge').textContent = item.unit;
    el('outQty').disabled = false;
    el('outQty').max = String(avail);
    validateOutQtyLive();
    if (!el('outFlamingoChalan').value.trim()) {
      el('outFlamingoChalan').focus();
    } else {
      el('outQty').focus();
    }
  }

  function clearSelectedPendingItem() {
    el('outInEntryId').value = '';
    el('outAutofillBox').hidden = true;
    el('outQty').value = '';
    el('outQty').disabled = true;
    el('outQty').classList.remove('input-over-limit');
    el('outQtyUnitBadge').textContent = 'UNIT';
    el('outQtyUnitBadge').classList.remove('over-limit');
    el('outQtyHint').textContent = '';
    el('outQtyHint').className = 'field-hint';
    el('outBalanceBox').hidden = true;
    el('outBalanceBox').classList.remove('over-limit', 'ok-limit');
    el('outSubmitBtn').disabled = true;
  }

  function getSelectedInEntry() {
    const id = el('outInEntryId').value.trim();
    if (!id) return null;
    return state.inEntries.find(function (x) { return x.id === id; }) || null;
  }

  function getAvailableForInEntry(item) {
    if (!item) return 0;
    const base = Number(item.balanceQty) || 0;
    if (el('outEditId').value && item.id === state.editingOutOrigInId) {
      return round2(base + (Number(state.editingOutOrigQty) || 0));
    }
    return round2(base);
  }

  /**
   * STRICT Live Over-OUT Validation!
   * Example: If 100 PCS available and user enters 120 -> turns RED & blocks Save button!
   */
  function validateOutQtyLive() {
    const item = getSelectedInEntry();
    const qtyInput = el('outQty');
    const unitBadge = el('outQtyUnitBadge');
    const hint = el('outQtyHint');
    const box = el('outBalanceBox');
    const submitBtn = el('outSubmitBtn');

    qtyInput.classList.remove('input-over-limit');
    unitBadge.classList.remove('over-limit');
    box.classList.remove('over-limit', 'ok-limit');

    if (!item) {
      box.hidden = true;
      submitBtn.disabled = true;
      el('outLiveSummary').innerHTML = '<span>Select Party &amp; Chalan to dispatch stock.</span>';
      return { valid: false, reason: 'no_item' };
    }

    const avail = getAvailableForInEntry(item);
    const rawVal = qtyInput.value.trim();
    const outQty = round2(Number(rawVal));
    const after = round2(avail - (rawVal ? outQty : 0));

    box.hidden = false;
    el('outBalValue').textContent = formatNum(avail) + ' ' + item.unit;

    if (!rawVal) {
      el('outAfterLabel').textContent = 'After OUT';
      el('outAfterValue').textContent = formatNum(avail) + ' ' + item.unit;
      hint.textContent = 'Max allowed: ' + formatNum(avail) + ' ' + item.unit;
      hint.className = 'field-hint';
      submitBtn.disabled = true;
      el('outLiveSummary').innerHTML = '<span>Enter OUT quantity (max <strong>' + formatNum(avail) + ' ' + item.unit + '</strong>).</span>';
      return { valid: false, reason: 'empty' };
    }

    if (!isFinite(outQty) || outQty <= 0) {
      qtyInput.classList.add('input-over-limit');
      hint.textContent = 'Quantity must be greater than 0.';
      hint.className = 'field-hint danger';
      submitBtn.disabled = true;
      el('outAfterLabel').textContent = 'After OUT';
      el('outAfterValue').textContent = 'Invalid';
      return { valid: false, reason: 'invalid' };
    }

    if (outQty > avail + 0.0001) {
      // RED ALERT + HARD BLOCK!
      qtyInput.classList.add('input-over-limit');
      unitBadge.classList.add('over-limit');
      box.classList.add('over-limit');
      el('outAfterLabel').textContent = 'NOT ALLOWED!';
      el('outAfterValue').textContent = formatNum(after) + ' ' + item.unit;
      hint.textContent = 'Stock karta vadhare che! Max ' + formatNum(avail) + ' ' + item.unit + ' j out kari sako.';
      hint.className = 'field-hint danger';
      submitBtn.disabled = true;
      el('outLiveSummary').innerHTML = '<strong style="color:#dc2626;">Blocked: Available ' + formatNum(avail) + ' ' + item.unit + ', entered ' + formatNum(outQty) + ' ' + item.unit + '</strong>';
      return { valid: false, reason: 'over', available: avail, entered: outQty, unit: item.unit };
    }

    box.classList.add('ok-limit');
    el('outAfterLabel').textContent = after === 0 ? 'After OUT (COMPLETED)' : 'After OUT';
    el('outAfterValue').textContent = formatNum(after) + ' ' + item.unit;
    hint.textContent = after === 0
      ? 'Full stock dispatch! Pending list mathi hati jase.'
      : 'Remaining pending after OUT: ' + formatNum(after) + ' ' + item.unit;
    hint.className = 'field-hint ok';

    const flChalan = el('outFlamingoChalan').value.trim();
    if (!flChalan) {
      submitBtn.disabled = true;
      el('outLiveSummary').innerHTML = '<span>Enter <strong>Flamingo Chalan No</strong> to save OUT entry.</span>';
      return { valid: false, reason: 'missing_flamingo_chalan' };
    }

    submitBtn.disabled = false;
    el('outLiveSummary').innerHTML = '<span>Dispatching <strong>' + formatNum(outQty) + ' ' + item.unit + '</strong> (F.Ch <strong>' + escapeHtml(flChalan) + '</strong>)</span>';
    return { valid: true, available: avail, entered: outQty, after: after, unit: item.unit };
  }

  function resetOutForm() {
    el('outEditId').value = '';
    state.editingOutOrigQty = 0;
    state.editingOutOrigInId = '';
    state.pickerSearch = '';
    el('outEditBadge').hidden = true;
    el('outCancelEditBtn').hidden = true;
    el('outSubmitBtn').textContent = 'Save OUT Entry';
    el('outDate').value = getLocalToday();
    el('outParty').value = '';
    el('outFlamingoChalan').value = '';
    el('outRemark').value = '';
    el('pendingPickerSearch').value = '';
    clearSelectedPendingItem();
    closePendingPicker();
    el('pendingPickerBtn').disabled = true;
    el('pendingPickerLabel').textContent = 'First select a Party above';
    el('outLiveSummary').innerHTML = '<span>Select Party &amp; Chalan to dispatch stock.</span>';
    populateOutPartyDropdown();
  }

  function handleOutSubmit(e) {
    e.preventDefault();
    const check = validateOutQtyLive();
    if (!check.valid) {
      if (check.reason === 'over') {
        showToast('OUT Blocked! Max ' + formatNum(check.available) + ' ' + check.unit + ' available.', 'error');
      } else if (check.reason === 'missing_flamingo_chalan') {
        showToast('Please enter Flamingo Chalan Number.', 'warn');
        el('outFlamingoChalan').focus();
      } else {
        showToast('Please select Party, Chalan, and enter a valid Quantity.', 'warn');
      }
      return;
    }

    const editId = el('outEditId').value.trim();
    const item = getSelectedInEntry();
    const qty = round2(Number(el('outQty').value));
    const entry = {
      id: editId || undefined,
      date: el('outDate').value,
      inEntryId: item.id,
      partyName: item.partyName,
      partyChalanNo: item.partyChalanNo,
      flamingoChalanNo: el('outFlamingoChalan').value.trim(),
      designNo: item.designNo,
      unit: item.unit,
      qty: qty,
      remark: el('outRemark').value.trim(),
    };

    const prevSnapshot = JSON.stringify({ inEntries: state.inEntries, outEntries: state.outEntries });
    const tempId = editId || ('TMP-OUT-' + Date.now());

    if (editId) {
      const idx = state.outEntries.findIndex(function (x) { return x.id === editId; });
      if (idx !== -1) state.outEntries[idx] = Object.assign({}, state.outEntries[idx], entry);
    } else {
      state.outEntries.push(Object.assign({}, entry, {
        id: tempId,
        createdAt: new Date().toISOString(),
        createdBy: state.user ? (state.user.name || state.user.username) : '',
      }));
    }

    recomputeLocalStock();
    persistDataCache();
    renderAll();

    showToast(editId ? 'OUT updated!' : 'OUT saved! (' + formatNum(qty) + ' ' + entry.unit + ')', 'success');
    resetOutForm();

    enqueueBackgroundSave(
      { action: editId ? 'updateOut' : 'addOut', entry: entry },
      function () {
        const snap = JSON.parse(prevSnapshot);
        state.inEntries = snap.inEntries;
        state.outEntries = snap.outEntries;
        recomputeLocalStock();
        persistDataCache();
        renderAll();
      }
    );
  }

  function startQuickOut(partyName, designNo) {
    resetOutForm();
    switchTab('out');
    if (partyName) {
      el('outParty').value = partyName;
      handleOutPartyChange();
      if (designNo) {
        const match = getPickerCandidatesForParty(partyName).find(function (x) {
          return normalizeCode(x.designNo) === normalizeCode(designNo);
        });
        if (match) selectPendingItem(match);
      }
    } else if (designNo) {
      const match = state.pendingItems.find(function (x) {
        return normalizeCode(x.designNo) === normalizeCode(designNo);
      });
      if (match) {
        el('outParty').value = match.partyName;
        populateOutPartyDropdown();
        el('outParty').value = match.partyName;
        selectPendingItem(match);
      }
    }
  }

  /* ==================== Rendering ==================== */

  function renderAll() {
    renderSuggestionsAndFilters();
    renderDashboard();
    renderRecentTables();
    renderHistory();
    if (isOwner()) renderPartyMaster();
    if (state.activeTab === 'out') {
      populateOutPartyDropdown();
      renderPendingPickerList();
    }
  }

  function renderSuggestionsAndFilters() {
    fillDatalist('partySuggestions', state.suggestions.parties);
    fillDatalist('designSuggestions', state.suggestions.designs);
    fillDatalist('partyChalanSuggestions', state.suggestions.partyChalans);
    fillDatalist('flamingoChalanSuggestions', state.suggestions.flamingoChalans);

    // Dashboard Party filter includes both Party Master + any historical stock parties
    const filterPartySet = {};
    (state.parties || []).forEach(function (p) { if (p) filterPartySet[p] = true; });
    (state.stockPartyWise || []).forEach(function (r) { if (r.partyName) filterPartySet[r.partyName] = true; });
    fillSelect('stockPartyFilter', 'All Parties', Object.keys(filterPartySet).sort(naturalSort), state.stockPartyFilter);
    fillSelect('stockDesignFilter', 'All Designs', state.suggestions.designs, state.stockDesignFilter);
  }

  function fillDatalist(id, items) {
    const dl = el(id);
    if (!dl) return;
    dl.innerHTML = (items || []).map(function (v) { return '<option value="' + escapeAttr(v) + '"></option>'; }).join('');
  }

  function fillSelect(id, allLabel, items, current) {
    const sel = el(id);
    if (!sel) return;
    sel.innerHTML = '<option value="">' + escapeHtml(allLabel) + '</option>' +
      (items || []).map(function (v) {
        return '<option value="' + escapeAttr(v) + '">' + escapeHtml(v) + '</option>';
      }).join('');
    sel.value = (items || []).indexOf(current) !== -1 ? current : '';
  }

  function renderDashboard() {
    // KPI Totals (PCS and MTR strictly separated!)
    let inPcs = 0, outPcs = 0, inMtr = 0, outMtr = 0;
    const pendingPartySet = {};
    state.inEntries.forEach(function (e) {
      if (e.unit === 'MTR') inMtr += Number(e.qty) || 0;
      else inPcs += Number(e.qty) || 0;
      if (e.balanceQty > 0.0001 && e.partyName) pendingPartySet[e.partyName.toLowerCase()] = true;
    });
    state.outEntries.forEach(function (e) {
      if (e.unit === 'MTR') outMtr += Number(e.qty) || 0;
      else outPcs += Number(e.qty) || 0;
    });
    inPcs = round2(inPcs); outPcs = round2(outPcs);
    inMtr = round2(inMtr); outMtr = round2(outMtr);

    el('kpiPendingPcs').textContent = formatNum(round2(inPcs - outPcs));
    el('kpiPcsMeta').textContent = 'IN ' + formatNum(inPcs) + ' • OUT ' + formatNum(outPcs);
    el('kpiPendingMtr').textContent = formatNum(round2(inMtr - outMtr));
    el('kpiMtrMeta').textContent = 'IN ' + formatNum(inMtr) + ' • OUT ' + formatNum(outMtr);
    el('kpiPendingParties').textContent = String(Object.keys(pendingPartySet).length);
    el('kpiTotalPartiesMeta').textContent = state.parties.length + ' total parties';
    el('kpiOpenChalans').textContent = String(state.pendingItems.length);
    el('syncTimeText').textContent = state.syncedAt ? 'Synced ' + formatTime(state.syncedAt) : 'Ready';

    const isDesign = state.stockMode === 'design';
    el('stockCardTitle').textContent = isDesign ? 'Design-Wise Stock' : 'Party-Wise Stock';
    el('stockKeyHeader').textContent = isDesign ? 'Design No' : 'Party Name';

    // When Party or Design filter is active, compute filtered summary directly from IN/OUT entries
    const pFilter = state.stockPartyFilter.toLowerCase();
    const dFilter = normalizeCode(state.stockDesignFilter);
    const uFilter = state.stockUnitFilter;
    const sFilter = state.stockStatusFilter;
    const q = state.stockSearch.trim().toLowerCase();

    const filteredIn = state.inEntries.filter(function (e) {
      if (pFilter && String(e.partyName || '').toLowerCase() !== pFilter) return false;
      if (dFilter && normalizeCode(e.designNo) !== dFilter) return false;
      if (uFilter !== 'all' && e.unit !== uFilter) return false;
      if (q) {
        const hay = (e.partyName + ' ' + e.designNo + ' ' + e.partyChalanNo + ' ' + e.flamingoChalanNo + ' ' + e.remark).toLowerCase();
        if (hay.indexOf(q) === -1) return false;
      }
      return true;
    });
    const allowedInIds = {};
    filteredIn.forEach(function (e) { allowedInIds[e.id] = true; });
    const filteredOut = state.outEntries.filter(function (o) {
      if (pFilter || dFilter || q) {
        return Boolean(allowedInIds[o.inEntryId]);
      }
      if (uFilter !== 'all' && o.unit !== uFilter) return false;
      return true;
    });

    const gMap = {};
    filteredIn.forEach(function (e) {
      const keyName = isDesign ? normalizeCode(e.designNo) : String(e.partyName || '').trim();
      const k = keyName.toLowerCase() + '||' + e.unit;
      if (!gMap[k]) gMap[k] = { key: keyName, unit: e.unit, totalIn: 0, totalOut: 0, balance: 0 };
      gMap[k].totalIn += Number(e.qty) || 0;
    });
    filteredOut.forEach(function (o) {
      const keyName = isDesign ? normalizeCode(o.designNo) : String(o.partyName || '').trim();
      const k = keyName.toLowerCase() + '||' + o.unit;
      if (!gMap[k]) gMap[k] = { key: keyName, unit: o.unit, totalIn: 0, totalOut: 0, balance: 0 };
      gMap[k].totalOut += Number(o.qty) || 0;
    });

    const rows = Object.keys(gMap).map(function (k) {
      const i = gMap[k];
      const tIn = round2(i.totalIn);
      const tOut = round2(i.totalOut);
      return { key: i.key, unit: i.unit, totalIn: tIn, totalOut: tOut, balance: round2(tIn - tOut) };
    }).filter(function (r) {
      if (sFilter === 'pending' && !(r.balance > 0.0001)) return false;
      if (sFilter === 'done' && r.balance > 0.0001) return false;
      return true;
    }).sort(function (a, b) {
      const c = naturalSort(a.key, b.key);
      return c !== 0 ? c : naturalSort(a.unit, b.unit);
    });

    const tbody = el('stockTableBody');
    const tfoot = el('stockTableFoot');
    const showQuick = can('canAddOut');
    if (!rows.length) {
      tbody.innerHTML = '';
      tfoot.innerHTML = '';
      el('stockEmptyState').hidden = false;
      return;
    }
    el('stockEmptyState').hidden = true;

    const totals = { PCS: { in: 0, out: 0, bal: 0, any: false }, MTR: { in: 0, out: 0, bal: 0, any: false } };
    tbody.innerHTML = rows.map(function (r) {
      const t = totals[r.unit] || totals.PCS;
      t.any = true; t.in += r.totalIn; t.out += r.totalOut; t.bal += r.balance;

      const status = r.balance < 0
        ? '<span class="tag tag-danger">Negative</span>'
        : (r.balance === 0 ? '<span class="tag tag-neutral">Completed</span>' : '<span class="tag tag-ok">Pending</span>');
      const balCls = r.balance < 0 ? 'neg' : (r.balance === 0 ? 'zero' : 'pos');

      return '<tr>' +
        '<td><button type="button" class="color-link" data-detail-key="' + escapeAttr(r.key) + '">' + escapeHtml(r.key) + '</button></td>' +
        '<td>' + unitTag(r.unit) + '</td>' +
        '<td class="text-right num">' + formatNum(r.totalIn) + '</td>' +
        '<td class="text-right num">' + formatNum(r.totalOut) + '</td>' +
        '<td class="text-right num balance-val ' + balCls + '">' + formatNum(r.balance) + '</td>' +
        '<td>' + status + '</td>' +
        (showQuick ? '<td class="text-right no-print">' +
          (r.balance > 0 ? '<button type="button" class="btn btn-xs btn-out-soft" data-qout-key="' + escapeAttr(r.key) + '">+ OUT</button>' : '—') +
          '</td>' : '') +
      '</tr>';
    }).join('');

    const footRows = [];
    ['PCS', 'MTR'].forEach(function (u) {
      if (!totals[u].any) return;
      footRows.push(
        '<tr><td>TOTAL (' + u + ')</td><td>' + unitTag(u) + '</td>' +
        '<td class="text-right num">' + formatNum(round2(totals[u].in)) + '</td>' +
        '<td class="text-right num">' + formatNum(round2(totals[u].out)) + '</td>' +
        '<td class="text-right num">' + formatNum(round2(totals[u].bal)) + '</td>' +
        '<td colspan="' + (showQuick ? 2 : 1) + '"></td></tr>'
      );
    });
    tfoot.innerHTML = footRows.join('');

    tbody.querySelectorAll('[data-detail-key]').forEach(function (b) {
      b.addEventListener('click', function () {
        openDetailModal(state.stockMode, b.dataset.detailKey);
      });
    });
    tbody.querySelectorAll('[data-qout-key]').forEach(function (b) {
      b.addEventListener('click', function () {
        if (state.stockMode === 'party') startQuickOut(b.dataset.qoutKey, '');
        else startQuickOut('', b.dataset.qoutKey);
      });
    });
  }

  function renderRecentTables() {
    const rIn = state.inEntries.slice(-5).reverse();
    el('recentInEmpty').hidden = rIn.length > 0;
    el('recentInBody').innerHTML = rIn.map(function (e) {
      return '<tr>' +
        '<td class="num">' + escapeHtml(e.date) + '</td>' +
        '<td><strong>' + escapeHtml(e.partyName) + '</strong></td>' +
        '<td><strong>' + escapeHtml(e.partyChalanNo) + '</strong></td>' +
        '<td>' + escapeHtml(e.designNo) + '</td>' +
        '<td class="text-right num"><strong>' + formatNum(e.qty) + '</strong> ' + escapeHtml(e.unit) +
          '<div style="font-size:11px;color:' + (e.balanceQty > 0 ? 'var(--in)' : 'var(--text-muted)') + ';">' +
          (e.balanceQty > 0 ? formatNum(e.balanceQty) + ' left' : 'Completed') + '</div></td>' +
      '</tr>';
    }).join('');

    const rOut = state.outEntries.slice(-5).reverse();
    el('recentOutEmpty').hidden = rOut.length > 0;
    el('recentOutBody').innerHTML = rOut.map(function (e) {
      return '<tr>' +
        '<td class="num">' + escapeHtml(e.date) + '</td>' +
        '<td><strong>' + escapeHtml(e.partyName) + '</strong></td>' +
        '<td class="chalan-pair"><span>P: <strong>' + escapeHtml(e.partyChalanNo) + '</strong></span><span>F: <strong>' + escapeHtml(e.flamingoChalanNo) + '</strong></span></td>' +
        '<td><strong>' + escapeHtml(e.designNo) + '</strong></td>' +
        '<td class="text-right num"><strong>' + formatNum(e.qty) + '</strong> ' + escapeHtml(e.unit) + '</td>' +
      '</tr>';
    }).join('');
  }

  function renderHistory() {
    const q = state.historySearch.trim().toLowerCase();
    const canEdit = can('canEdit');
    const canDelete = can('canDelete');
    const showActs = canEdit || canDelete;

    const inList = state.inEntries.slice().reverse().filter(function (e) {
      if (!q) return true;
      return (e.date + ' ' + e.partyName + ' ' + e.partyChalanNo + ' ' + e.flamingoChalanNo + ' ' + e.designNo + ' ' + e.unit + ' ' + e.remark).toLowerCase().indexOf(q) !== -1;
    });
    const outList = state.outEntries.slice().reverse().filter(function (e) {
      if (!q) return true;
      return (e.date + ' ' + e.partyName + ' ' + e.partyChalanNo + ' ' + e.flamingoChalanNo + ' ' + e.designNo + ' ' + e.unit + ' ' + e.remark).toLowerCase().indexOf(q) !== -1;
    });

    el('histInCount').textContent = String(inList.length);
    el('histOutCount').textContent = String(outList.length);
    el('historyInEmpty').hidden = inList.length > 0;
    el('historyOutEmpty').hidden = outList.length > 0;

    el('historyInBody').innerHTML = inList.map(function (e) {
      const balCls = e.balanceQty > 0 ? 'pos' : 'zero';
      return '<tr>' +
        '<td class="num">' + escapeHtml(e.date) + '</td>' +
        '<td><strong>' + escapeHtml(e.partyName) + '</strong></td>' +
        '<td><strong>' + escapeHtml(e.partyChalanNo) + '</strong></td>' +
        '<td>' + escapeHtml(e.designNo) + '</td>' +
        '<td>' + unitTag(e.unit) + '</td>' +
        '<td class="text-right num">' + formatNum(e.qty) + '</td>' +
        '<td class="text-right num balance-val ' + balCls + '">' + formatNum(e.balanceQty) + '</td>' +
        '<td class="remark-cell">' + escapeHtml(e.remark || '') + '</td>' +
        '<td>' + escapeHtml(e.createdBy || '') + '</td>' +
        (showActs ? '<td class="text-right"><div class="row-actions">' +
          (canEdit ? '<button type="button" class="btn btn-xs btn-outline" data-edit-in="' + escapeAttr(e.id) + '">Edit</button>' : '') +
          (canDelete ? '<button type="button" class="btn btn-xs btn-danger-soft" data-del-in="' + escapeAttr(e.id) + '">Del</button>' : '') +
          '</div></td>' : '') +
      '</tr>';
    }).join('');

    el('historyOutBody').innerHTML = outList.map(function (e) {
      return '<tr>' +
        '<td class="num">' + escapeHtml(e.date) + '</td>' +
        '<td><strong>' + escapeHtml(e.partyName) + '</strong></td>' +
        '<td>' + escapeHtml(e.partyChalanNo) + '</td>' +
        '<td>' + escapeHtml(e.flamingoChalanNo) + '</td>' +
        '<td><strong>' + escapeHtml(e.designNo) + '</strong></td>' +
        '<td>' + unitTag(e.unit) + '</td>' +
        '<td class="text-right num"><strong>' + formatNum(e.qty) + '</strong></td>' +
        '<td class="remark-cell">' + escapeHtml(e.remark || '') + '</td>' +
        '<td>' + escapeHtml(e.createdBy || '') + '</td>' +
        (showActs ? '<td class="text-right"><div class="row-actions">' +
          (canEdit ? '<button type="button" class="btn btn-xs btn-outline" data-edit-out="' + escapeAttr(e.id) + '">Edit</button>' : '') +
          (canDelete ? '<button type="button" class="btn btn-xs btn-danger-soft" data-del-out="' + escapeAttr(e.id) + '">Del</button>' : '') +
          '</div></td>' : '') +
      '</tr>';
    }).join('');

    el('historyInBody').querySelectorAll('[data-edit-in]').forEach(function (b) {
      b.addEventListener('click', function () { startEditIn(b.dataset.editIn); });
    });
    el('historyInBody').querySelectorAll('[data-del-in]').forEach(function (b) {
      b.addEventListener('click', function () { deleteEntry('in', b.dataset.delIn); });
    });
    el('historyOutBody').querySelectorAll('[data-edit-out]').forEach(function (b) {
      b.addEventListener('click', function () { startEditOut(b.dataset.editOut); });
    });
    el('historyOutBody').querySelectorAll('[data-del-out]').forEach(function (b) {
      b.addEventListener('click', function () { deleteEntry('out', b.dataset.delOut); });
    });
  }

  function startEditIn(id) {
    const e = state.inEntries.find(function (x) { return x.id === id; });
    if (!e) return;
    el('inEditId').value = e.id;
    el('inDate').value = e.date;
    el('inParty').value = e.partyName;
    el('inPartyChalan').value = e.partyChalanNo;
    el('inDesign').value = e.designNo;
    setInUnit(e.unit);
    el('inQty').value = e.qty;
    el('inRemark').value = e.remark || '';
    el('inEditBadge').hidden = false;
    el('inCancelEditBtn').hidden = false;
    el('inSubmitBtn').textContent = 'Update IN Entry';
    updateInLiveSummary();
    switchTab('in');
  }

  function startEditOut(id) {
    const e = state.outEntries.find(function (x) { return x.id === id; });
    if (!e) return;
    const inItem = state.inEntries.find(function (x) { return x.id === e.inEntryId; });
    if (!inItem) {
      showToast('Linked IN entry not found.', 'error');
      return;
    }

    el('outEditId').value = e.id;
    state.editingOutOrigQty = Number(e.qty) || 0;
    state.editingOutOrigInId = e.inEntryId;
    el('outDate').value = e.date;
    el('outFlamingoChalan').value = e.flamingoChalanNo || '';
    el('outRemark').value = e.remark || '';
    el('outEditBadge').hidden = false;
    el('outCancelEditBtn').hidden = false;
    el('outSubmitBtn').textContent = 'Update OUT Entry';

    switchTab('out');
    el('outInEntryId').value = inItem.id;
    populateOutPartyDropdown();
    el('outParty').value = inItem.partyName;
    el('pendingPickerBtn').disabled = false;
    selectPendingItem(inItem);
    el('outQty').value = e.qty;
    validateOutQtyLive();
  }

  function deleteEntry(kind, id) {
    if (kind === 'in') {
      const linked = state.outEntries.filter(function (o) { return o.inEntryId === id; }).length;
      if (linked > 0) {
        showToast('Cannot delete IN entry: ' + linked + ' OUT entr' + (linked === 1 ? 'y' : 'ies') + ' linked. Delete OUT first.', 'error');
        return;
      }
    }
    if (!confirm('Delete this ' + kind.toUpperCase() + ' entry permanently?')) return;

    const prevSnapshot = JSON.stringify({ inEntries: state.inEntries, outEntries: state.outEntries });
    if (kind === 'in') state.inEntries = state.inEntries.filter(function (x) { return x.id !== id; });
    else state.outEntries = state.outEntries.filter(function (x) { return x.id !== id; });
    recomputeLocalStock();
    persistDataCache();
    renderAll();
    showToast('Entry deleted', 'success');

    enqueueBackgroundSave(
      { action: kind === 'in' ? 'deleteIn' : 'deleteOut', id: id },
      function () {
        const snap = JSON.parse(prevSnapshot);
        state.inEntries = snap.inEntries;
        state.outEntries = snap.outEntries;
        recomputeLocalStock();
        persistDataCache();
        renderAll();
      }
    );
  }

  function openDetailModal(mode, key) {
    state.modalContext = { mode: mode, key: key };
    const isDesign = mode === 'design';
    const matchFn = isDesign
      ? function (e) { return normalizeCode(e.designNo) === normalizeCode(key); }
      : function (e) { return String(e.partyName || '').toLowerCase() === String(key || '').toLowerCase(); };

    const ins = state.inEntries.filter(matchFn);
    const outs = state.outEntries.filter(matchFn);

    el('detailModalTitle').textContent = (isDesign ? 'Design ' : 'Party: ') + key;

    const inRows = ins.length
      ? ins.map(function (e) {
        return '<tr>' +
          '<td class="num">' + escapeHtml(e.date) + '</td>' +
          '<td>' + escapeHtml(isDesign ? e.partyName : e.designNo) + '</td>' +
          '<td><strong>' + escapeHtml(e.partyChalanNo) + '</strong></td>' +
          '<td class="text-right num">' + formatNum(e.qty) + ' ' + escapeHtml(e.unit) + '</td>' +
          '<td class="text-right num balance-val ' + (e.balanceQty > 0 ? 'pos' : 'zero') + '">' + formatNum(e.balanceQty) + '</td>' +
        '</tr>';
      }).join('')
      : '<tr><td colspan="5" style="text-align:center;color:var(--text-muted);">No IN entries</td></tr>';

    const outRows = outs.length
      ? outs.map(function (e) {
        return '<tr>' +
          '<td class="num">' + escapeHtml(e.date) + '</td>' +
          '<td>' + escapeHtml(isDesign ? e.partyName : e.designNo) + '</td>' +
          '<td class="chalan-pair"><span>P: ' + escapeHtml(e.partyChalanNo) + '</span><span>F: ' + escapeHtml(e.flamingoChalanNo) + '</span></td>' +
          '<td class="text-right num"><strong>' + formatNum(e.qty) + ' ' + escapeHtml(e.unit) + '</strong></td>' +
          '<td class="remark-cell">' + escapeHtml(e.remark || '') + '</td>' +
        '</tr>';
      }).join('')
      : '<tr><td colspan="5" style="text-align:center;color:var(--text-muted);">No OUT entries</td></tr>';

    el('detailModalBody').innerHTML =
      '<h4 style="margin:0 0 8px;font-size:13.5px;color:var(--in);">IN Entries (' + ins.length + ')</h4>' +
      '<div class="table-wrap" style="border:1px solid var(--border);border-radius:10px;margin-bottom:14px;"><table><thead><tr><th>Date</th><th>' + (isDesign ? 'Party' : 'Design') + '</th><th>Party Chalan</th><th class="text-right">IN Qty</th><th class="text-right">Pending</th></tr></thead><tbody>' + inRows + '</tbody></table></div>' +
      '<h4 style="margin:0 0 8px;font-size:13.5px;color:var(--out);">OUT Entries (' + outs.length + ')</h4>' +
      '<div class="table-wrap" style="border:1px solid var(--border);border-radius:10px;"><table><thead><tr><th>Date</th><th>' + (isDesign ? 'Party' : 'Design') + '</th><th>Chalans</th><th class="text-right">OUT Qty</th><th>Remark</th></tr></thead><tbody>' + outRows + '</tbody></table></div>';

    el('modalQuickInBtn').hidden = !can('canAddIn');
    el('modalQuickOutBtn').hidden = !can('canAddOut');
    openModal('detailModal');
  }

  /* ==================== Party Master (Owner) ==================== */

  function renderPartyMaster() {
    const list = state.parties || [];
    el('partyEmpty').hidden = list.length > 0;
    el('partyList').innerHTML = list.map(function (name) {
      return '<span class="quality-pill">' +
        '<span>' + escapeHtml(name) + '</span>' +
        '<button type="button" class="quality-del" data-del-party="' + escapeAttr(name) + '" title="Remove unused party">&times;</button>' +
      '</span>';
    }).join('');
    el('partyList').querySelectorAll('[data-del-party]').forEach(function (btn) {
      btn.addEventListener('click', function () { handleDeleteParty(btn.dataset.delParty); });
    });
  }

  async function handleAddParty(e) {
    e.preventDefault();
    const input = el('newPartyInput');
    const name = input.value.trim().replace(/\s+/g, ' ');
    if (!name) return;
    const btn = el('addPartyBtn');
    btn.disabled = true;
    try {
      const res = await apiPost({ action: 'addParty', name: name });
      if (!res.ok) throw new Error(res.error || 'Could not add party.');
      state.parties = res.parties || [];
      recomputeLocalStock();
      persistDataCache();
      renderAll();
      input.value = '';
      showToast('Party added to master!', 'success');
    } catch (err) {
      showToast(err.message || 'Failed to add party', 'error');
    } finally {
      btn.disabled = false;
    }
  }

  async function handleDeleteParty(name) {
    const target = String(name || '').trim().toLowerCase();
    const inCount = state.inEntries.filter(function (e) { return String(e.partyName || '').trim().toLowerCase() === target; }).length;
    const outCount = state.outEntries.filter(function (e) { return String(e.partyName || '').trim().toLowerCase() === target; }).length;
    const msg = (inCount > 0 || outCount > 0)
      ? '"' + name + '" ni ' + inCount + ' IN / ' + outCount + ' OUT entry chhe.\nParty Master mathi delete karvi chhe? (Juna entries History ma safe rahese.)'
      : 'Remove "' + name + '" from Party Master?';
    if (!confirm(msg)) return;

    const prevParties = state.parties.slice();
    state.parties = state.parties.filter(function (p) { return p.toLowerCase() !== target; });
    recomputeLocalStock();
    persistDataCache();
    renderAll();

    try {
      const res = await apiPost({ action: 'deleteParty', name: name });
      if (!res.ok) throw new Error(res.error || 'Could not delete party.');
      state.parties = Array.isArray(res.parties) ? res.parties : state.parties;
      recomputeLocalStock();
      persistDataCache();
      renderAll();
      showToast('"' + name + '" Party Master mathi delete thai gayi!', 'success');
    } catch (err) {
      state.parties = prevParties;
      recomputeLocalStock();
      persistDataCache();
      renderAll();
      showToast(err.message || 'Failed to remove party', 'error');
    }
  }

  /* ==================== Admin: Users & Permissions ==================== */

  async function loadUsersList(showErrors) {
    if (!isOwner()) return;
    try {
      const res = await apiPost({ action: 'listUsers' });
      if (!res.ok) throw new Error(res.error || 'Could not load users.');
      state.users = res.users || [];
      renderUsersList();
    } catch (err) {
      if (showErrors) showToast(err.message || 'Failed to load users', 'error');
    }
  }

  function renderUsersList() {
    const container = el('usersList');
    if (!state.users.length) {
      container.innerHTML = '';
      el('usersEmpty').textContent = 'No users found.';
      el('usersEmpty').hidden = false;
      return;
    }
    el('usersEmpty').hidden = true;
    container.innerHTML = state.users.map(function (u) {
      const owner = u.role === 'OWNER';
      return '<div class="user-card' + (u.active ? '' : ' disabled') + '">' +
        '<div class="user-card-top">' +
          '<div><div class="user-name">' + escapeHtml(u.name || u.username) + '</div><div class="user-handle">' + escapeHtml(u.username) + '</div></div>' +
          (owner ? '<span class="tag tag-owner">Main Admin</span>' : (u.active ? '<span class="tag tag-ok">Active</span>' : '<span class="tag tag-danger">Off</span>')) +
        '</div>' +
        renderPermChips(u) +
        (owner ? '' : '<div class="btn-group">' +
          '<button type="button" class="btn btn-xs btn-outline" data-edit-user="' + escapeAttr(u.username) + '">Edit / Permissions</button>' +
          '<button type="button" class="btn btn-xs btn-danger-soft" data-del-user="' + escapeAttr(u.username) + '">Delete</button>' +
        '</div>') +
      '</div>';
    }).join('');

    container.querySelectorAll('[data-edit-user]').forEach(function (b) {
      b.addEventListener('click', function () {
        const user = state.users.find(function (x) { return x.username === b.dataset.editUser; });
        if (user) openUserModal(user);
      });
    });
    container.querySelectorAll('[data-del-user]').forEach(function (b) {
      b.addEventListener('click', function () { deleteUser(b.dataset.delUser); });
    });
  }

  function renderPermChips(u) {
    if (u.role === 'OWNER') return '<div class="perm-chips"><span class="perm-chip on">Full Admin Access</span></div>';
    const perms = u.perms || {};
    return '<div class="perm-chips">' + PERM_LABELS.map(function (p) {
      return '<span class="perm-chip' + (perms[p[0]] ? ' on' : '') + '">' + (perms[p[0]] ? '✓ ' : '') + p[1] + '</span>';
    }).join('') + '</div>';
  }

  function openUserModal(user) {
    state.editingUsername = user ? user.username : null;
    el('userModalTitle').textContent = user ? 'Edit User: ' + (user.name || user.username) : 'Add Staff User';
    el('uName').value = user ? (user.name || '') : '';
    el('uUsername').value = user ? user.username : '';
    el('uUsername').disabled = Boolean(user);
    el('uPin').value = '';
    el('uPin').required = !user;
    el('uPinHintLabel').textContent = user ? '(leave blank to keep old PIN)' : '(required, min 4)';
    el('uActive').checked = user ? Boolean(user.active) : true;

    const p = (user && user.perms) || {};
    el('pAddIn').checked = user ? Boolean(p.canAddIn) : true;
    el('pAddOut').checked = user ? Boolean(p.canAddOut) : true;
    el('pViewDashboard').checked = user ? Boolean(p.canViewDashboard) : true;
    el('pViewHistory').checked = user ? Boolean(p.canViewHistory) : true;
    el('pEdit').checked = Boolean(p.canEdit);
    el('pDelete').checked = Boolean(p.canDelete);
    el('pExport').checked = Boolean(p.canExport);
    openModal('userModal');
  }

  async function handleSaveUser(e) {
    e.preventDefault();
    const payload = {
      action: 'saveUser',
      user: {
        name: el('uName').value.trim(),
        username: el('uUsername').value.trim(),
        pin: el('uPin').value.trim(),
        active: el('uActive').checked,
        perms: {
          canAddIn: el('pAddIn').checked,
          canAddOut: el('pAddOut').checked,
          canViewDashboard: el('pViewDashboard').checked,
          canViewHistory: el('pViewHistory').checked,
          canEdit: el('pEdit').checked,
          canDelete: el('pDelete').checked,
          canExport: el('pExport').checked,
        },
      },
    };
    const btn = el('saveUserBtn');
    btn.disabled = true;
    btn.textContent = 'Saving...';
    try {
      const res = await apiPost(payload);
      if (!res.ok) throw new Error(res.error || 'Could not save user.');
      state.users = res.users || [];
      renderUsersList();
      closeModal('userModal');
      showToast('User saved!', 'success');
    } catch (err) {
      showToast(err.message || 'Save user failed', 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Save User';
    }
  }

  async function deleteUser(username) {
    if (!confirm('Delete user "' + username + '"?')) return;
    try {
      const res = await apiPost({ action: 'deleteUser', username: username });
      if (!res.ok) throw new Error(res.error || 'Delete failed.');
      state.users = res.users || [];
      renderUsersList();
      showToast('User deleted', 'success');
    } catch (err) {
      showToast(err.message || 'Delete user failed', 'error');
    }
  }

  async function handleChangeOwnPin(e) {
    e.preventDefault();
    const btn = el('savePinBtn');
    btn.disabled = true;
    btn.textContent = 'Updating...';
    try {
      const res = await apiPost({
        action: 'changeOwnPin',
        currentPin: el('curPinInput').value.trim(),
        newPin: el('newPinInput').value.trim(),
      });
      if (!res.ok) throw new Error(res.error || 'Failed to update PIN.');
      if (res.token) {
        state.token = res.token;
        localStorage.setItem(STORAGE_KEYS.TOKEN, res.token);
      }
      closeModal('pinModal');
      showToast('PIN updated!', 'success');
    } catch (err) {
      showToast(err.message || 'PIN update failed', 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Update PIN';
    }
  }

  /* ==================== CSV Export ==================== */

  function exportStockCsv() {
    if (!can('canExport')) return;
    if (state.stockMode === 'design') {
      downloadCsv('flamingo_stock_designwise_' + getLocalToday() + '.csv',
        ['Design No', 'Unit', 'Total IN', 'Total OUT', 'Pending Balance'],
        state.stockDesignWise.map(function (r) { return [r.designNo, r.unit, r.totalIn, r.totalOut, r.balance]; })
      );
    } else {
      downloadCsv('flamingo_stock_partywise_' + getLocalToday() + '.csv',
        ['Party Name', 'Unit', 'Total IN', 'Total OUT', 'Pending Balance'],
        state.stockPartyWise.map(function (r) { return [r.partyName, r.unit, r.totalIn, r.totalOut, r.balance]; })
      );
    }
  }

  function exportHistoryCsv() {
    if (!can('canExport')) return;
    if (state.historyTab === 'in') {
      downloadCsv('flamingo_IN_' + getLocalToday() + '.csv',
        ['Date', 'Party Name', 'Party Chalan No', 'Design No', 'Unit', 'IN Qty', 'Pending Qty', 'Remark', 'By'],
        state.inEntries.map(function (e) {
          return [e.date, e.partyName, e.partyChalanNo, e.designNo, e.unit, e.qty, e.balanceQty, e.remark || '', e.createdBy || ''];
        })
      );
    } else {
      downloadCsv('flamingo_OUT_' + getLocalToday() + '.csv',
        ['Date', 'Party Name', 'Party Chalan No', 'Flamingo Chalan No', 'Design No', 'Unit', 'OUT Qty', 'Remark', 'By'],
        state.outEntries.map(function (e) {
          return [e.date, e.partyName, e.partyChalanNo, e.flamingoChalanNo, e.designNo, e.unit, e.qty, e.remark || '', e.createdBy || ''];
        })
      );
    }
  }

  function downloadCsv(filename, headers, rows) {
    const csv = [headers].concat(rows).map(function (row) {
      return row.map(function (cell) {
        const s = String(cell == null ? '' : cell);
        return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
      }).join(',');
    }).join('\r\n');
    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  /* ==================== Utilities ==================== */

  function findCanonicalParty(name) {
    const lower = String(name || '').trim().toLowerCase();
    for (let i = 0; i < state.parties.length; i++) {
      if (state.parties[i].toLowerCase() === lower) return state.parties[i];
    }
    return '';
  }

  function el(id) { return document.getElementById(id); }
  function openModal(id) { el(id).classList.add('open'); }
  function closeModal(id) { el(id).classList.remove('open'); }

  function setSyncState(mode, label) {
    const pill = el('syncPill');
    pill.className = 'sync-pill' + (mode === 'live' ? '' : ' ' + mode);
    el('syncLabel').textContent = label;
  }

  function showToast(msg, type) {
    const box = el('toastContainer');
    const node = document.createElement('div');
    node.className = 'toast ' + (type || '');
    node.textContent = msg;
    box.appendChild(node);
    setTimeout(function () { node.remove(); }, 3400);
  }

  function unitTag(u) {
    const clean = String(u || 'PCS').toUpperCase();
    return '<span class="tag ' + (clean === 'MTR' ? 'tag-mtr' : 'tag-pcs') + '">' + escapeHtml(clean) + '</span>';
  }

  function normalizeCode(v) { return String(v || '').trim().toUpperCase().replace(/\s+/g, ' '); }
  function naturalSort(a, b) { return String(a || '').localeCompare(String(b || ''), undefined, { numeric: true, sensitivity: 'base' }); }
  function round2(n) { return Math.round((Number(n) || 0) * 100) / 100; }
  function formatNum(n) {
    const val = round2(n);
    return Number.isInteger(val)
      ? val.toLocaleString('en-IN')
      : val.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  function getLocalToday() {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  function formatTime(iso) {
    const d = new Date(iso);
    return isNaN(d.getTime()) ? '' : d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
  }
  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function escapeAttr(s) { return escapeHtml(s); }
  function readJsonStorage(key) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch (_) { return null; }
  }
})();
