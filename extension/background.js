import { SERVICES, LOCK_ALLOW_REGEX, blockedWhileLocked, isServicePage, serviceById, serviceForUrl } from './services.js';
import * as C from './crypto.js';

// ---- 儲存結構 ----
// chrome.storage.local   { vault: {v, salt, iter, iv, ct}, settings }
//   vault 解密後:       { services: { [id]: { cookies: [...], savedAt, hasAuth } },
//                         tabs: { [id]: [{ url, pinned, windowId, index }] } }   ← 鎖定時關掉的服務分頁,點卡片開回後刪除
// chrome.storage.session { k: <AES 金鑰 raw b64> }   ← 有它 = 已解鎖;關閉瀏覽器自動消失

const DEFAULT_SETTINGS = { idleMinutes: 15, lockOnScreenLock: true, openMode: 'split', embed: false, restoreAll: false };
const AUTOSAVE_MINUTES = 10;

// ---------- 基本存取 ----------

async function getSettings() {
  const { settings } = await chrome.storage.local.get('settings');
  return { ...DEFAULT_SETTINGS, ...settings };
}

async function getVault() {
  const { vault } = await chrome.storage.local.get('vault');
  return vault || null;
}

async function getKey() {
  const { k } = await chrome.storage.session.get('k');
  return k ? C.importRaw(k) : null;
}

async function requireKey() {
  const key = await getKey();
  if (!key) throw new Error('已鎖定,請先解鎖');
  return key;
}

async function loadData(key) {
  return C.decryptJson(key, await getVault());
}

async function saveData(key, data) {
  const vault = await getVault();
  const { iv, ct } = await C.encryptJson(key, data);
  await chrome.storage.local.set({ vault: { ...vault, iv, ct } });
}

// 所有讀改寫 vault 的操作排隊執行,避免自動保存與手動操作互相覆蓋
let queue = Promise.resolve();
function serial(fn) {
  const run = queue.then(fn, fn);
  queue = run.catch(() => {});
  return run;
}

// ---------- Cookie ----------

function cookieUrl(c) {
  return `http${c.secure ? 's' : ''}://${c.domain.replace(/^\./, '')}${c.path}`;
}

async function readCookies(svc) {
  const seen = new Map();
  for (const domain of svc.domains) {
    for (const c of await chrome.cookies.getAll({ domain })) {
      seen.set(`${c.name}|${c.domain}|${c.path}`, c);
    }
  }
  return [...seen.values()].map((c) => ({
    name: c.name,
    value: c.value,
    domain: c.domain,
    path: c.path,
    secure: c.secure,
    httpOnly: c.httpOnly,
    sameSite: c.sameSite,
    hostOnly: c.hostOnly,
    session: c.session,
    expirationDate: c.expirationDate,
    partitionKey: c.partitionKey,
  }));
}

function hasAuthCookie(svc, cookies) {
  if (!svc.authCookies.length) return null; // 未確認的服務不判斷
  return cookies.some((c) => svc.authCookies.includes(c.name));
}

async function restoreCookies(cookies, frameCookies = []) {
  const now = Date.now() / 1000;
  let ok = 0;
  for (const c of cookies) {
    if (!c.session && c.expirationDate && c.expirationDate < now) continue;
    const d = {
      url: cookieUrl(c),
      name: c.name,
      value: c.value,
      path: c.path,
      secure: c.secure,
      httpOnly: c.httpOnly,
    };
    if (!c.hostOnly) d.domain = c.domain;
    if (c.sameSite && c.sameSite !== 'unspecified') d.sameSite = c.sameSite;
    // 內嵌框架是第三方情境,網站自己寫的 Lax cookie 讀寫不到;同意紀錄這類非登入 cookie 放寬
    // Secure cookie 必須用 https 網址寫入,否則 chrome.cookies.set 會失敗
    if (frameCookies.includes(c.name)) Object.assign(d, { sameSite: 'no_restriction', secure: true, url: cookieUrl({ ...c, secure: true }) });
    if (!c.session && c.expirationDate) d.expirationDate = c.expirationDate;
    if (c.partitionKey) d.partitionKey = c.partitionKey;
    try {
      if (await chrome.cookies.set(d)) ok++;
    } catch (e) {
      console.warn('還原 cookie 失敗', c.domain, c.name, e);
    }
  }
  return ok;
}

async function wipeService(svc) {
  for (const domain of svc.domains) {
    for (const c of await chrome.cookies.getAll({ domain })) {
      const d = { url: cookieUrl(c), name: c.name };
      if (c.partitionKey) d.partitionKey = c.partitionKey;
      try {
        await chrome.cookies.remove(d);
      } catch (e) {
        console.warn('刪除 cookie 失敗', c.domain, c.name, e);
      }
    }
  }
  await chrome.browsingData.remove(
    { origins: svc.origins },
    { localStorage: true, indexedDB: true, cacheStorage: true, serviceWorkers: true, fileSystems: true },
  );
}

// 視窗裡只剩服務分頁時,先補一個新分頁再關,避免視窗(連同側邊欄)甚至整個瀏覽器被關掉
async function closeServiceTabs() {
  const patterns = SERVICES.flatMap((s) => s.domains.map((d) => `*://*.${d}/*`));
  const tabs = await chrome.tabs.query({ url: patterns });
  if (!tabs.length) return;
  const closing = new Set(tabs.map((t) => t.id));
  for (const windowId of new Set(tabs.map((t) => t.windowId))) {
    const all = await chrome.tabs.query({ windowId });
    if (all.every((t) => closing.has(t.id))) await chrome.tabs.create({ windowId, active: true });
  }
  // 先解散群組再關:直接關掉群組的最後一個分頁,Chrome 會把群組「儲存」並釘到書籤列,每次鎖定多一個
  const grouped = tabs.filter((t) => t.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE).map((t) => t.id);
  if (grouped.length) await chrome.tabs.ungroup(grouped).catch((e) => console.warn('解散群組失敗', e));
  await chrome.tabs.remove([...closing]);
}

// ---------- localStorage(D-0005)----------
// 只在本外掛主動注入時讀寫,不留常駐 content script、不對網頁開放任何介面。
// 讀:從已開啟的服務分頁(或入口頁內嵌框架)讀;沒有開著就回 null,不覆蓋舊快照。
// 寫:開一個背景分頁到該來源的 robots.txt(不執行網站程式),寫入後關閉。

function pickStorage(keys) {
  const out = {};
  for (const k of keys) {
    const v = localStorage.getItem(k);
    if (v != null) out[k] = v;
  }
  return out;
}

async function readStorage(svc) {
  const { origin, keys } = svc.storage;
  const targets = (await chrome.tabs.query({ url: `${origin}/*` })).map((t) => ({ tabId: t.id }));
  const { embedTabs = [] } = await chrome.storage.session.get('embedTabs');
  for (const tabId of embedTabs) targets.push({ tabId, allFrames: true });
  for (const target of targets) {
    try {
      const results = await chrome.scripting.executeScript({ target, func: pickStorage, args: [keys] });
      for (const r of results) {
        if (r.documentId && r.result && Object.keys(r.result).length) return r.result;
      }
      // 分頁開著但沒有 key = 已登出
      if (!target.allFrames) return {};
    } catch {
      // 框架不是該來源或已關閉,換下一個
    }
  }
  return null;
}

function waitTabComplete(tabId) {
  return new Promise((resolve) => {
    const done = (id, info) => {
      if (id === tabId && info.status === 'complete') {
        chrome.tabs.onUpdated.removeListener(done);
        resolve();
      }
    };
    chrome.tabs.onUpdated.addListener(done);
    setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(done);
      resolve();
    }, 10000);
  });
}

function putStorage(items) {
  for (const [k, v] of Object.entries(items)) localStorage.setItem(k, v);
}

async function writeStorage(svc, items) {
  const tab = await chrome.tabs.create({ url: `${svc.storage.origin}/robots.txt`, active: false });
  try {
    await waitTabComplete(tab.id);
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: putStorage, args: [items] });
  } finally {
    await chrome.tabs.remove(tab.id).catch(() => {});
  }
}

// ---------- 保存 ----------

// 已確認登入 cookie 的服務:目前沒登入就不覆蓋舊快照,避免把「已登出」存進去
async function captureInto(data, svc) {
  // 不還原的服務不保存;舊版留下的快照順便刪掉
  if (svc.noRestore) {
    if (!data.services[svc.id]) return false;
    delete data.services[svc.id];
    return true;
  }
  const cookies = await readCookies(svc);
  if (svc.storage) {
    const storage = await readStorage(svc);
    // 讀不到(沒開著)或已登出:保留舊快照
    if (!storage?.[svc.storage.authKey]) return false;
    data.services[svc.id] = { cookies, storage, savedAt: Date.now(), hasAuth: true };
    return true;
  }
  const auth = hasAuthCookie(svc, cookies);
  if (auth === false || cookies.length === 0) return false;
  data.services[svc.id] = { cookies, savedAt: Date.now(), hasAuth: auth };
  return true;
}

function captureServices(svcs) {
  return serial(async () => {
    const key = await getKey();
    if (!key) return;
    const data = await loadData(key);
    let changed = false;
    for (const svc of svcs) changed = (await captureInto(data, svc)) || changed;
    if (changed) await saveData(key, data);
  });
}

// ---------- 鎖定時保留登入的服務(D-0012)----------

const KEEP_DOMAINS = SERVICES.filter((s) => s.keepOnLock).flatMap((s) => s.domains);
const LOCK_BLOCK_RULE_ID = 2;
const LOCK_ALLOW_RULE_ID = 3;

// 鎖定期間擋下這些服務的頁面。排隊執行、每次重讀鎖定狀態,最後一次呼叫一定反映最新狀態。
// 回傳是否成功。
let lockRuleQueue = Promise.resolve();
function syncLockRules() {
  const run = lockRuleQueue.then(async () => {
    const locked = !!(await getVault()) && !(await getKey());
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: [LOCK_BLOCK_RULE_ID, LOCK_ALLOW_RULE_ID],
      addRules: locked
        ? [
            {
              id: LOCK_BLOCK_RULE_ID,
              priority: 1,
              action: { type: 'block' },
              condition: { requestDomains: KEEP_DOMAINS, resourceTypes: ['main_frame'] },
            },
            {
              id: LOCK_ALLOW_RULE_ID,
              priority: 2,
              action: { type: 'allow' },
              condition: { regexFilter: LOCK_ALLOW_REGEX, resourceTypes: ['main_frame'] },
            },
          ]
        : [],
    });
  });
  lockRuleQueue = run.then(
    () => true,
    (e) => {
      console.warn('更新鎖定規則失敗', e);
      return false;
    },
  );
  return lockRuleQueue;
}

// 網站的 service worker 可能不經網路直接回應頁面,DNR 擋不到;分頁網址一出現就改導到解鎖頁。
// 鎖定、清除進行中不改導:那些分頁正要被關掉,改導會留下多餘的入口頁。
let locking = 0;
chrome.tabs.onUpdated.addListener(async (tabId, info, tab) => {
  const url = info.url || tab.url;
  if (locking || wiping || !url || !blockedWhileLocked(url)) return;
  if (!(await getVault()) || (await getKey())) return;
  await chrome.tabs.update(tabId, { url: chrome.runtime.getURL('hub.html') }).catch(() => {});
});

// 請 Chrome 在這個設定檔的最後一個視窗關閉時刪除這些網域的登入資料(外掛此時不保證跑得完)。
async function syncSessionOnly() {
  try {
    if (!(await getVault())) return await chrome.contentSettings.cookies.clear({});
    for (const d of KEEP_DOMAINS) {
      await chrome.contentSettings.cookies.set({ primaryPattern: `*://*.${d}/*`, setting: 'session_only' });
    }
  } catch (e) {
    console.warn('設定關閉時清除失敗', e);
  }
}

// ---------- 動作 ----------

async function status() {
  const vault = await getVault();
  const key = vault ? await getKey() : null;
  const out = { hasVault: !!vault, unlocked: !!key, settings: await getSettings(), services: [] };
  const data = key ? await loadData(key) : null;
  for (const svc of SERVICES) {
    const snap = svc.noRestore ? null : data?.services[svc.id];
    out.services.push({
      id: svc.id,
      name: svc.name,
      color: svc.color,
      url: svc.url,
      embed: !!svc.embed,
      noRestore: !!svc.noRestore,
      noRestoreReason: svc.noRestoreReason || '',
      keepOnLock: !!svc.keepOnLock,
      authKnown: svc.authCookies.length > 0 || !!svc.storage,
      savedAt: snap?.savedAt ?? null,
      hasAuth: snap?.hasAuth ?? null,
    });
  }
  return out;
}

async function setup({ password }) {
  if (await getVault()) throw new Error('Vault 已存在');
  if (!password || password.length < 8) throw new Error('主密碼至少 8 個字元');
  const salt = C.randomBytes(16);
  const key = await C.deriveKey(password, salt);
  await chrome.storage.local.set({
    vault: { v: 1, salt: C.toB64(salt), iter: C.PBKDF2_ITERATIONS },
    settings: DEFAULT_SETTINGS,
  });
  await saveData(key, { services: {} });
  await syncSessionOnly();
  await chrome.storage.session.set({ k: await C.exportRaw(key) });
  await captureServices(SERVICES); // 已經登入的服務直接收進來
  await onUnlocked();
}

async function unlock({ password }) {
  // 上次關閉視窗的清除還沒跑完就先等它,避免解鎖後才把剛還原的登入清掉
  if (wiping || (await chrome.storage.session.get('closed')).closed) await wipeWhileLocked();
  const vault = await getVault();
  if (!vault) throw new Error('尚未建立 Vault');
  const key = await C.deriveKey(password, C.fromB64(vault.salt), vault.iter);
  try {
    await C.decryptJson(key, vault);
  } catch {
    throw new Error('主密碼錯誤');
  }
  await chrome.storage.session.set({ k: await C.exportRaw(key) });
  await onUnlocked();
}

// 鎖定時記下各服務開著的分頁(網址可能透露私人內容,只存進加密的 Vault)。
// 這次沒開著的服務保留舊紀錄:上次的分頁還沒開回來。
const MAX_TABS_PER_SERVICE = 30;
function rememberTabs() {
  return serial(async () => {
    const key = await getKey();
    if (!key) return;
    const tabs = (await chrome.tabs.query({ windowType: 'normal' })).sort((a, b) => a.windowId - b.windowId || a.index - b.index);
    const found = {};
    for (const t of tabs) {
      const url = t.url || t.pendingUrl || '';
      if (!/^https:\/\//.test(url)) continue;
      const svc = serviceForUrl(url);
      if (!svc) continue;
      const list = (found[svc.id] ||= []);
      if (list.length < MAX_TABS_PER_SERVICE && !list.some((x) => x.url === url)) {
        list.push({ url, pinned: !!t.pinned, windowId: t.windowId, index: t.index });
      }
    }
    if (!Object.keys(found).length) return;
    const data = await loadData(key);
    // 一次開回全部的途中又被鎖定:還沒開回的仍在舊紀錄裡,合併而不是覆蓋
    if (restoringAll) {
      for (const [id, list] of Object.entries(found)) {
        list.push(...(data.tabs?.[id] || []).filter((o) => !list.some((x) => x.url === o.url)));
      }
    }
    data.tabs = { ...data.tabs, ...found };
    await saveData(key, data);
  });
}

// 取出並刪除某服務上次鎖定時的分頁紀錄
function takeTabs(id) {
  return serial(async () => {
    const key = await requireKey();
    const data = await loadData(key);
    const list = data.tabs?.[id];
    if (!list?.length) return [];
    delete data.tabs[id];
    await saveData(key, data);
    return list;
  });
}

// 開回失敗時把紀錄放回去,下次點卡片再試
function putBackTabs(id, list) {
  return serial(async () => {
    const key = await getKey();
    if (!key) return;
    const data = await loadData(key);
    data.tabs = { ...data.tabs, [id]: data.tabs?.[id]?.length ? data.tabs[id] : list };
    await saveData(key, data);
  });
}

async function lock() {
  await captureServices(SERVICES);
  // 記錄分頁失敗不能擋住鎖定
  await rememberTabs().catch((e) => console.warn('記錄分頁失敗', e));
  locking++;
  try {
    await chrome.storage.session.remove('k');
    const blocked = await syncLockRules();
    // 關分頁失敗不能擋住清除
    await closeServiceTabs().catch((e) => console.warn('關閉服務分頁失敗', e));
    // 擋不住頁面時不能保留登入,全部清除
    for (const svc of SERVICES) if (!svc.keepOnLock || !blocked) await wipeService(svc);
  } finally {
    locking--;
  }
  await chrome.alarms.clear('autosave');
  await updateBadge();
}

// 把快照寫回瀏覽器,回傳是否仍需要登入
async function restoreLogin(svc, data) {
  const snap = svc.noRestore ? null : data.services[svc.id];
  if (snap) await restoreCookies(snap.cookies, svc.frameCookies);
  if (snap?.storage) await writeStorage(svc, snap.storage);
  const auth = svc.storage ? !!snap?.storage : hasAuthCookie(svc, await readCookies(svc));
  return auth === false;
}

async function openService({ id, panel }, sender) {
  await requireKey();
  const svc = serviceById(id);
  if (!svc) throw new Error('未知的服務');
  const data = await loadData(await getKey());
  const needsLogin = await restoreLogin(svc, data);
  const url = needsLogin ? svc.loginUrl : svc.url;

  // 上次鎖定時關掉的分頁:已登入才開回(需要登入時保留紀錄,登入後再點一次卡片開回)
  if (!needsLogin && data.tabs?.[id]?.length) {
    const saved = await takeTabs(id);
    if (saved.length) {
      try {
        return { needsLogin, ...(await reopenTabs(saved, svc)) };
      } catch (e) {
        await putBackTabs(id, saved);
        throw e;
      }
    }
  }

  // 側邊欄(原型):入口頁在側邊欄,服務開在主畫面的一般分頁
  if (panel) return { needsLogin, ...(await openFromPanel(svc, url, needsLogin)) };

  const { openMode, embed } = await getSettings();
  // 實驗:在入口頁內嵌開啟。Google 登入頁不允許在框架內登入,登入過期時退回一般開啟方式
  if (embed && svc.embed && sender?.tab?.id != null && !(needsLogin && svc.embedLogin === false)) {
    await allowEmbedIn(sender.tab.id);
    return { needsLogin, embed: { url } };
  }
  if (openMode === 'split' && sender?.tab?.id != null) {
    const r = await openInSplit(sender.tab, url);
    if (r) return { needsLogin, ...r };
  }
  if (openMode === 'group') {
    await openInGroupWindow(svc, url);
  } else if (openMode === 'window') {
    await chrome.windows.create({ url, type: 'popup', width: 1280, height: 820 });
  } else {
    await chrome.tabs.create({ url });
  }
  return { needsLogin };
}

const tabUrl = (t) => t.url || t.pendingUrl || '';

// 已開著的服務分頁;需要登入時,停在登入頁的分頁也算
function findServiceTab(tabs, svc, needsLogin) {
  const own = tabs.find((t) => isServicePage(svc, tabUrl(t)));
  if (own || !needsLogin) return own;
  const { origin } = new URL(svc.loginUrl);
  return tabs.find((t) => tabUrl(t).startsWith(`${origin}/`));
}

// 側邊欄:在最後聚焦的一般視窗裡,已開著的服務分頁就切過去(登入過期才改導到登入頁),
// 沒有就開新分頁;目前分頁是新分頁頁面時直接取代,不多留空白分頁。
async function openFromPanel(svc, url, needsLogin) {
  const win = await chrome.windows.getLastFocused({ windowTypes: ['normal'], populate: true });
  const existing = findServiceTab(win.tabs, svc, needsLogin);
  if (existing) {
    await chrome.tabs.update(existing.id, needsLogin ? { active: true, url } : { active: true });
  } else {
    const active = win.tabs.find((t) => t.active);
    if (active && /^chrome:\/\/(newtab|new-tab-page)\//.test(active.url || active.pendingUrl || '')) {
      await chrome.tabs.update(active.id, { url });
    } else {
      await chrome.tabs.create({ windowId: win.id, url, active: true });
    }
  }
  return { panel: true };
}


// 開回鎖定前的分頁:不論開啟方式,都開在最後聚焦的一般視窗;已開著的網址不重複開。
// 目前分頁是新分頁頁面時拿來放第一個分頁。
// 紀錄裡可能只有共用登入網域的其他網站(例如只開著 Google 行事曆),這時另外開服務首頁;作用中一律是服務本身的分頁。
async function reopenTabs(saved, svc) {
  const win = await chrome.windows.getLastFocused({ windowTypes: ['normal'], populate: true });
  const openUrls = new Set(win.tabs.map(tabUrl));
  const todo = saved.filter((t) => !openUrls.has(t.url));
  const restored = todo.length;
  const existing = findServiceTab(win.tabs, svc);
  if (!existing && !todo.some((t) => isServicePage(svc, t.url))) todo.push({ url: svc.url, pinned: false });
  const active = win.tabs.find((t) => t.active);
  let target = null;
  for (const [i, t] of todo.entries()) {
    let tab;
    if (i === 0 && active && /^chrome:\/\/(newtab|new-tab-page)\//.test(active.url || active.pendingUrl || '')) {
      tab = await chrome.tabs.update(active.id, { url: t.url, pinned: t.pinned });
    } else {
      tab = await chrome.tabs.create({ windowId: win.id, url: t.url, pinned: t.pinned, active: false });
    }
    if (!target && isServicePage(svc, t.url)) target = tab;
  }
  target ||= existing;
  if (target) await chrome.tabs.update(target.id, { active: true });
  return { panel: true, notice: restored ? `已開回 ${svc.name} 鎖定前的 ${restored} 個分頁` : `${todo.length ? '已開啟' : '已切到'} ${svc.name}` };
}

// 解鎖後一次開回所有服務鎖定前的分頁(設定 restoreAll,預設關,D-0013)。由入口頁在解鎖成功後呼叫。
// 需要登入的服務不開、保留紀錄,登入後點卡片才開回。開完才刪紀錄,中途失敗的留著。
let restoringAll = null;
function restoreAllTabs() {
  restoringAll ||= doRestoreAll().finally(() => {
    restoringAll = null;
  });
  return restoringAll;
}

async function doRestoreAll() {
  if (!(await getSettings()).restoreAll) return {};
  const data = await loadData(await requireKey());
  const needLogin = [];
  const todo = [];
  const failed = {};
  for (const svc of SERVICES.filter((s) => data.tabs?.[s.id]?.length)) {
    try {
      if (await restoreLogin(svc, data)) {
        needLogin.push(svc.name);
        continue;
      }
    } catch (e) {
      console.warn('還原登入失敗', svc.id, e);
      needLogin.push(svc.name);
      continue;
    } finally {
      // 還原途中又被鎖定:剛寫回的登入要清掉
      if (!(await getKey()) && !svc.keepOnLock) await wipeService(svc);
    }
    failed[svc.id] = [];
    todo.push(...data.tabs[svc.id].map((t) => ({ ...t, id: svc.id })));
  }

  // 依鎖定前的視窗與位置排序,各服務交錯的順序才會一樣
  todo.sort((a, b) => (a.windowId ?? 0) - (b.windowId ?? 0) || (a.index ?? 0) - (b.index ?? 0));
  const placer = await windowPlacer(todo);
  let opened = 0;
  for (const t of todo) {
    if (!(await getKey())) return {}; // 又被鎖定:停手,紀錄還在 Vault
    try {
      const tab = await placer(t);
      if (tab) opened++;
      if (tab && !(await getKey())) {
        await chrome.tabs.remove(tab.id).catch(() => {});
        return {};
      }
    } catch (e) {
      console.warn('開回分頁失敗', t.id, e);
      failed[t.id].push({ url: t.url, pinned: t.pinned, windowId: t.windowId, index: t.index });
    }
  }

  await serial(async () => {
    const key = await getKey();
    if (!key) return;
    const now = await loadData(key);
    for (const [id, list] of Object.entries(failed)) {
      if (list.length) now.tabs = { ...now.tabs, [id]: list };
      else if (now.tabs) delete now.tabs[id];
    }
    await saveData(key, now);
  });
  const failures = Object.values(failed).flat().length;
  const parts = [];
  if (opened) parts.push(`已開回鎖定前的 ${opened} 個分頁`);
  if (failures) parts.push(`${failures} 個開回失敗,點服務卡片可再試`);
  if (needLogin.length) parts.push(`${needLogin.join('、')} 需要先登入,登入後點卡片開回`);
  return { notice: parts.join(';') };
}

// 決定每個分頁開在哪個視窗:原視窗還在就開回原視窗;不在(例如重開瀏覽器)時,
// 第一個舊視窗用目前的視窗,其餘各開一個新視窗。回傳的函式開一個分頁,已開著的網址回傳 null。
async function windowPlacer(todo) {
  const wins = await chrome.windows.getAll({ windowTypes: ['normal'], populate: true });
  const focused = await chrome.windows.getLastFocused({ windowTypes: ['normal'] }).catch(() => null);
  const openUrls = new Set(wins.flatMap((w) => w.tabs.map(tabUrl)));
  const newTabs = new Map(); // windowId -> 可直接取代的新分頁
  for (const w of wins) {
    const active = w.tabs.find((t) => t.active);
    if (active && /^chrome:\/\/(newtab|new-tab-page)\//.test(tabUrl(active))) newTabs.set(w.id, active.id);
  }
  const map = new Map(wins.map((w) => [w.id, w.id])); // 舊視窗 id -> 實際視窗 id
  const claimed = new Set(todo.map((t) => t.windowId).filter((id) => map.has(id)));

  return async ({ url, pinned, windowId }) => {
    if (openUrls.has(url)) return null;
    if (!map.has(windowId) && focused && (windowId == null || !claimed.has(focused.id))) {
      map.set(windowId, focused.id);
      claimed.add(focused.id);
    }
    let tab;
    if (!map.has(windowId)) {
      const win = await chrome.windows.create({ url, type: 'normal', focused: false });
      map.set(windowId, win.id);
      tab = win.tabs[0];
      if (pinned) await chrome.tabs.update(tab.id, { pinned });
    } else {
      const target = map.get(windowId);
      const blank = newTabs.get(target);
      newTabs.delete(target);
      tab = blank
        ? await chrome.tabs.update(blank, { url, pinned })
        : await chrome.tabs.create({ windowId: target, url, pinned, active: false });
    }
    openUrls.add(url);
    return tab;
  };
}

// [實驗] 分割畫面(Chrome 155+):入口頁在左,服務分頁在右。
// 入口頁已在分割中就把右邊換成這個服務;API 不存在或視窗不支援(例如 popup)就退回新分頁。
async function openInSplit(hubTab, url) {
  if (typeof chrome.tabs.createSplit !== 'function') {
    await chrome.tabs.create({ url });
    return { notice: '這個 Chrome 版本不支援分割畫面 API,已改用新分頁開啟。' };
  }
  try {
    const hub = await chrome.tabs.get(hubTab.id);
    if (hub.splitViewId != null && hub.splitViewId !== chrome.tabs.SPLIT_VIEW_ID_NONE) {
      const [other] = (await chrome.tabs.query({ splitViewId: hub.splitViewId })).filter((t) => t.id !== hub.id);
      if (other) {
        await chrome.tabs.update(other.id, { url, active: true });
        return { split: true };
      }
    }
    await chrome.tabs.create({ url, splitWithTabId: hub.id, active: true });
    return { split: true };
  } catch (e) {
    console.warn('分割畫面失敗', e);
    await chrome.tabs.create({ url });
    return { notice: `分割畫面失敗(${e.message}),已改用新分頁開啟。` };
  }
}

// PersonaHub 專用視窗:所有服務開在同一個一般視窗,收進名為 PersonaHub 的分頁群組。
// 視窗與群組 id 記在 storage.session(瀏覽器關閉就消失,不寫入持久儲存)。
async function openInGroupWindow(svc, url) {
  const { hubWindow } = await chrome.storage.session.get('hubWindow');
  let win = null;
  if (hubWindow) win = await chrome.windows.get(hubWindow.windowId, { populate: true }).catch(() => null);

  if (!win) {
    win = await chrome.windows.create({ url, type: 'normal', width: 1280, height: 860, focused: true });
    const groupId = await chrome.tabs.group({ tabIds: [win.tabs[0].id], createProperties: { windowId: win.id } });
    await chrome.tabGroups.update(groupId, { title: 'PersonaHub', color: 'blue' });
    await chrome.storage.session.set({ hubWindow: { windowId: win.id, groupId } });
    return;
  }

  // 已經開過這個服務就切過去,不重複開
  const existing = findServiceTab(win.tabs, svc, url === svc.loginUrl);
  let tabId;
  if (existing) {
    tabId = existing.id;
    // 登入過期時改導到登入頁,否則保留使用者目前看的頁面
    await chrome.tabs.update(tabId, url === svc.loginUrl ? { active: true, url } : { active: true });
  } else {
    tabId = (await chrome.tabs.create({ windowId: win.id, url, active: true })).id;
  }
  await chrome.windows.update(win.id, { focused: true });

  // 使用者可能把群組拆掉了,群組不在就重建
  const group = await chrome.tabGroups.get(hubWindow.groupId).catch(() => null);
  if (group && group.windowId === win.id) {
    await chrome.tabs.group({ tabIds: [tabId], groupId: group.id });
  } else {
    const groupId = await chrome.tabs.group({ tabIds: [tabId], createProperties: { windowId: win.id } });
    await chrome.tabGroups.update(groupId, { title: 'PersonaHub', color: 'blue' });
    await chrome.storage.session.set({ hubWindow: { windowId: win.id, groupId } });
  }
}

// ---------- 內嵌原型(實驗,見 STATUS §4) ----------
// 只對「入口頁所在分頁」裡、可內嵌服務的子框架回應,移除禁止嵌入的標頭。
// 用 tabIds 限定範圍:其他網站嵌入這些服務時標頭照常生效。規則是 session rule,瀏覽器關閉就消失。
const EMBED_RULE_ID = 1;
const EMBED_DOMAINS = SERVICES.filter((s) => s.embed).map((s) => s.domains[0]);

async function syncEmbedRule(tabIds) {
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [EMBED_RULE_ID],
    addRules: tabIds.length
      ? [
          {
            id: EMBED_RULE_ID,
            priority: 1,
            action: {
              type: 'modifyHeaders',
              responseHeaders: [
                { header: 'x-frame-options', operation: 'remove' },
                // DNR 無法只刪 frame-ancestors 指令,只能整個 CSP 標頭移除
                { header: 'content-security-policy', operation: 'remove' },
              ],
            },
            condition: { tabIds, resourceTypes: ['sub_frame'], requestDomains: EMBED_DOMAINS },
          },
        ]
      : [],
  });
}

async function allowEmbedIn(tabId) {
  const { embedTabs = [] } = await chrome.storage.session.get('embedTabs');
  if (embedTabs.includes(tabId)) return;
  const next = [...embedTabs, tabId];
  await chrome.storage.session.set({ embedTabs: next });
  await syncEmbedRule(next);
}

chrome.tabs.onRemoved.addListener(async (tabId) => {
  const { embedTabs = [] } = await chrome.storage.session.get('embedTabs');
  if (!embedTabs.includes(tabId)) return;
  const next = embedTabs.filter((t) => t !== tabId);
  await chrome.storage.session.set({ embedTabs: next });
  await syncEmbedRule(next);
});

async function forget({ id }) {
  const key = await requireKey();
  const svc = serviceById(id);
  await serial(async () => {
    const data = await loadData(key);
    delete data.services[id];
    if (data.tabs) delete data.tabs[id];
    await saveData(key, data);
  });
  await wipeService(svc);
}

async function saveSettings({ settings }) {
  const next = { ...(await getSettings()), ...settings };
  next.idleMinutes = Math.max(0, Math.min(240, Number(next.idleMinutes) || 0));
  await chrome.storage.local.set({ settings: next });
  await applyIdleSetting();
}

async function resetAll() {
  await chrome.storage.session.remove('k');
  await chrome.storage.local.remove('vault');
  await closeServiceTabs();
  for (const svc of SERVICES) await wipeService(svc);
  await syncLockRules();
  await syncSessionOnly();
  await updateBadge();
}

async function onUnlocked() {
  await syncLockRules();
  await chrome.alarms.create('autosave', { periodInMinutes: AUTOSAVE_MINUTES });
  await updateBadge();
}

async function updateBadge() {
  const unlocked = !!(await getKey());
  await chrome.action.setBadgeText({ text: unlocked ? 'ON' : '' });
  await chrome.action.setBadgeBackgroundColor({ color: '#2e7d32' });
}

async function applyIdleSetting() {
  const { idleMinutes } = await getSettings();
  chrome.idle.setDetectionInterval(Math.max(15, (idleMinutes || 15) * 60));
}

// ---------- 事件 ----------

async function saveNow() {
  await requireKey();
  await captureServices(SERVICES);
}

const HANDLERS = {
  status,
  setup,
  unlock,
  lock,
  save: saveNow,
  open: openService,
  restoreAll: restoreAllTabs,
  forget,
  settings: saveSettings,
  reset: resetAll,
};

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  // 只接受自己的擴充功能頁面
  if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL(''))) return false;
  const fn = HANDLERS[msg?.type];
  if (!fn) return false;
  fn(msg, sender)
    .then((r) => sendResponse({ ok: true, ...r }))
    .catch((e) => sendResponse({ ok: false, error: e.message || String(e) }));
  return true;
});

// 工具列按鈕:開啟側邊欄;視窗不支援側邊欄(例如 popup)時退回入口頁分頁
chrome.action.onClicked.addListener(async (tab) => {
  try {
    await chrome.sidePanel.open({ windowId: tab.windowId });
    return;
  } catch (e) {
    console.warn('側邊欄開啟失敗,改開入口頁', e);
  }
  const url = chrome.runtime.getURL('hub.html');
  const [hubTab] = await chrome.tabs.query({ url });
  if (hubTab) {
    await chrome.tabs.update(hubTab.id, { active: true });
    await chrome.windows.update(hubTab.windowId, { focused: true });
  } else {
    await chrome.tabs.create({ url });
  }
});

chrome.commands.onCommand.addListener((cmd) => {
  if (cmd === 'lock-now') lock();
});

chrome.idle.onStateChanged.addListener(async (state) => {
  if (state === 'active' || !(await getKey())) return;
  const s = await getSettings();
  if ((state === 'locked' && s.lockOnScreenLock) || (state === 'idle' && s.idleMinutes > 0)) await lock();
});

chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === 'autosave') captureServices(SERVICES);
});

// 重新登入後自動收進 Vault:服務頁面載入完成時保存一次(延遲讓登入 cookie 寫完)
const pending = new Map();
chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (info.status !== 'complete' || !tab.url) return;
  const svc = serviceForUrl(tab.url);
  if (!svc) return;
  clearTimeout(pending.get(svc.id));
  pending.set(
    svc.id,
    setTimeout(() => {
      pending.delete(svc.id);
      captureServices([svc]);
    }, 3000),
  );
});

// cookie 一變動就保存(延遲合併)。Google 等服務會輪替登入 cookie,若快照停在舊的那份,
// 還原時會被判定無效而登出。只處理新增／覆寫,忽略刪除:鎖定、清除時的刪除不能存進快照。
// 鎖定狀態沒有金鑰,captureServices 會直接跳過。
const cookieTimers = new Map();
chrome.cookies.onChanged.addListener(({ removed, cookie }) => {
  if (removed) return;
  const svc = serviceForUrl(`https://${cookie.domain.replace(/^\./, '')}/`);
  if (!svc) return;
  clearTimeout(cookieTimers.get(svc.id));
  cookieTimers.set(
    svc.id,
    setTimeout(() => {
      cookieTimers.delete(svc.id);
      captureServices([svc]);
    }, 5000),
  );
});

// 安全網:瀏覽器啟動時一定是鎖定狀態(session 已清空),清掉上次沒鎖就關閉時留下的登入資料
// 包含鎖定時保留登入的服務(D-0012)。同時只跑一個,重複呼叫會等同一次。
let wiping = null;
function wipeWhileLocked() {
  wiping ||= (async () => {
    if (await getVault()) {
      await closeServiceTabs().catch((e) => console.warn('關閉服務分頁失敗', e));
      for (const svc of SERVICES) await wipeService(svc);
    }
    await chrome.storage.session.remove('closed');
    await updateBadge();
  })().finally(() => {
    wiping = null;
  });
  return wiping;
}
chrome.runtime.onStartup.addListener(wipeWhileLocked);

// 這個設定檔的最後一個視窗關閉:其他設定檔還開著時 Chrome 行程不會結束,storage.session 的金鑰
// 不保證消失,所以主動鎖定並登出。來不及跑完時,設定檔若還在記憶體就由 closed 標記在下次開視窗補清,
// 已卸載則由 onStartup 補清。
const ALL_WINDOW_TYPES = ['normal', 'popup', 'panel', 'app']; // 不含 devtools:只剩它時仍算已關閉
chrome.windows.onRemoved.addListener(async () => {
  if ((await chrome.windows.getAll({ windowTypes: ALL_WINDOW_TYPES })).length) return;
  if (!(await getVault())) return;
  await chrome.storage.session.set({ closed: true });
  await chrome.storage.session.remove('k');
  await chrome.alarms.clear('autosave');
  await syncLockRules();
  await wipeWhileLocked();
});
chrome.windows.onCreated.addListener(async () => {
  if ((await chrome.storage.session.get('closed')).closed) await wipeWhileLocked();
});
// 外掛重新載入／更新時不清除:使用者選擇保留登入(storage.session 被清空,外掛會顯示鎖定)

applyIdleSetting();
updateBadge();
syncLockRules();
syncSessionOnly();
