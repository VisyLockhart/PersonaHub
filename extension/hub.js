import { SERVICES, isServicePage } from './services.js';

const $ = (sel) => document.querySelector(sel);
// 在 Chrome 側邊欄裡開啟(原型)
const inPanel = new URLSearchParams(location.search).has('panel');
document.documentElement.classList.toggle('in-panel', inPanel);
const views = ['setup', 'unlock', 'hub', 'settings'];
let current = null;
let shown = null;

// 主題:system / light / dark / cyber。不是機密,存在 chrome.storage.local。
// 另存一份在 localStorage,頁面載入時可以同步套用,減少閃爍。
const THEMES = ['light', 'dark', 'cyber'];
const isCyber = () => document.documentElement.dataset.theme === 'cyber';
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
function applyTheme(theme) {
  if (THEMES.includes(theme)) document.documentElement.dataset.theme = theme;
  else delete document.documentElement.dataset.theme;
  const radio = document.querySelector(`#theme input[value="${theme}"]`) ?? document.querySelector('#theme input[value="system"]');
  radio.checked = true;
}
applyTheme(localStorage.getItem('theme') || 'system');
chrome.storage.local.get('theme').then(({ theme }) => {
  if (theme) {
    applyTheme(theme);
    localStorage.setItem('theme', theme);
  }
});
document.querySelector('#theme').addEventListener('change', (e) => {
  const theme = e.target.value;
  applyTheme(theme);
  localStorage.setItem('theme', theme);
  chrome.storage.local.set({ theme });
});

async function send(type, payload = {}) {
  const res = await chrome.runtime.sendMessage({ type, ...payload });
  if (!res?.ok) throw new Error(res?.error || '未知錯誤');
  return res;
}

function show(view) {
  for (const v of views) $(`#view-${v}`).hidden = v !== view;
  $('#toolbar').hidden = !(view === 'hub' || view === 'settings');
}

function say(text, isError = false) {
  const el = $('#msg');
  el.textContent = text;
  el.classList.toggle('error', isError);
}

async function busy(btn, fn) {
  btn.disabled = true;
  try {
    await fn();
  } catch (e) {
    say(e.message, true);
  } finally {
    btn.disabled = false;
  }
}

function fmtTime(ts) {
  return new Date(ts).toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function stateOf(s) {
  if (s.keepOnLock) return { text: `鎖定時保留登入,關閉瀏覽器後需重新登入(${s.noRestoreReason})`, cls: '' };
  if (s.noRestore) return { text: `每次解鎖後需重新登入(${s.noRestoreReason || '無法還原'})`, cls: '' };
  if (!s.savedAt) return { text: '尚未保存 — 點擊後登入一次', cls: 'warn' };
  const t = `已保存 ${fmtTime(s.savedAt)}`;
  if (!s.authKnown) return { text: `${t}(登入判斷待確認)`, cls: '' };
  return { text: t, cls: 'ok' };
}

function faviconUrl(pageUrl) {
  const u = new URL(chrome.runtime.getURL('/_favicon/'));
  u.searchParams.set('pageUrl', pageUrl);
  u.searchParams.set('size', '64');
  return u.toString();
}

// 卡片框線跟著游標發光(Border Spotlight);rAF 節流,只在游標位於卡片區時計算
// 賽博主題另外讓背景格線在游標附近亮起(聚光網格),座標寫在根元素
let spot = null;
document.addEventListener('pointermove', (e) => {
  if (spot) return;
  const onGrid = e.target.closest?.('#grid');
  if (!onGrid && !isCyber()) return;
  spot = requestAnimationFrame(() => {
    spot = null;
    if (isCyber() && !reducedMotion.matches) {
      document.documentElement.style.setProperty('--gx', `${e.clientX}px`);
      document.documentElement.style.setProperty('--gy', `${e.clientY}px`);
    }
    if (!onGrid) return;
    for (const card of document.querySelectorAll('.svc')) {
      const r = card.getBoundingClientRect();
      card.style.setProperty('--mx', `${e.clientX - r.left}px`);
      card.style.setProperty('--my', `${e.clientY - r.top}px`);
    }
  });
});

function shake(el) {
  el.classList.remove('shake');
  void el.offsetWidth;
  el.classList.add('shake');
}

// ---- 內嵌分頁(實驗) ----
// 每個服務一個 iframe,切換分頁只切顯示,不重新載入(保留播放狀態)
const frames = new Map(); // id -> { tab, frame }

function selectTab(id) {
  $('#tabbar').hidden = frames.size === 0;
  const home = id === 'home' || !frames.has(id);
  $('#grid').hidden = !home;
  document.body.classList.toggle('embedding', !home);
  for (const t of $('#tabbar').querySelectorAll('.tab')) t.setAttribute('aria-selected', String(t.dataset.tab === (home ? 'home' : id)));
  for (const [fid, f] of frames) f.frame.hidden = fid !== id;
}

function openFrame(s, url) {
  let f = frames.get(s.id);
  if (!f) {
    const tab = document.createElement('div');
    tab.className = 'tab';
    tab.dataset.tab = s.id;
    tab.style.setProperty('--svc', s.color);
    tab.innerHTML = '<button type="button" class="tab-open"><img alt="" width="16" height="16"><span></span></button><button type="button" class="tab-close" aria-label="關閉">×</button>';
    tab.querySelector('img').src = faviconUrl(s.url);
    tab.querySelector('span').textContent = s.name;
    tab.querySelector('.tab-open').addEventListener('click', () => selectTab(s.id));
    tab.querySelector('.tab-close').addEventListener('click', () => closeFrame(s.id));
    $('#tabbar').append(tab);
    const frame = document.createElement('iframe');
    frame.title = s.name;
    frame.allow = 'encrypted-media; fullscreen; autoplay; picture-in-picture; clipboard-write';
    frame.allowFullscreen = true;
    frame.src = url;
    $('#frames').append(frame);
    f = { tab, frame };
    frames.set(s.id, f);
  } else if (f.frame.src !== url && url !== s.url) {
    f.frame.src = url;
  }
  selectTab(s.id);
}

function closeFrame(id) {
  const f = frames.get(id);
  if (!f) return;
  f.tab.remove();
  f.frame.remove();
  frames.delete(id);
  selectTab('home');
}

function closeAllFrames() {
  for (const id of [...frames.keys()]) closeFrame(id);
}

$('#tabbar .home').addEventListener('click', () => selectTab('home'));

// 賽博主題卡片右下的代碼:已保存依序編號、裝置綁定 DBSC、未保存 NULL
function codeOf(s, n) {
  if (s.noRestore) return 'DBSC';
  if (!s.savedAt) return 'NULL';
  return `SESS/${String(n).padStart(2, '0')}`;
}

// 賽博主題進場:服務名稱從亂碼逐字解成正確文字(只播一次;減少動態時不播)
const GLYPHS = 'アイウエオカキクケコ#$%&*<>/01ZX';
function decodeNames() {
  if (!isCyber() || reducedMotion.matches) return;
  document.querySelectorAll('#grid .svc .name').forEach((el, i) => {
    const text = el.textContent;
    let frame = 0;
    const total = text.length * 2 + 8;
    const tick = () => {
      const done = Math.max(0, Math.floor((frame - 8) / 2));
      el.replaceChildren(text.slice(0, done), Object.assign(document.createElement('span'), {
        className: 'scr',
        textContent: [...text.slice(done)].map((ch) => (ch === ' ' ? ' ' : GLYPHS[(Math.random() * GLYPHS.length) | 0])).join(''),
      }));
      if (++frame <= total) setTimeout(tick, 35);
      else el.textContent = text;
    };
    setTimeout(tick, 200 + i * 80);
  });
}

// 使用者自訂的服務順序(服務 id 陣列)。只是顯示偏好、不是登入資料,存在 chrome.storage.local;
// 不在清單裡的服務(之後新增的)接在後面,維持 services.js 的順序
let order = [];
let lastServices = [];
const svcById = new Map();
async function loadOrder() {
  const { order: o } = await chrome.storage.local.get('order');
  order = Array.isArray(o) ? o.filter((id) => typeof id === 'string') : [];
}
function sortServices(services) {
  const rank = (id) => (order.includes(id) ? order.indexOf(id) : Infinity);
  return services.map((s, i) => ({ s, i })).sort((a, b) => rank(a.s.id) - rank(b.s.id) || a.i - b.i).map((x) => x.s);
}

function renderGrid(services) {
  abortDrag();
  lastServices = services;
  services = sortServices(services);
  svcById.clear();
  for (const s of services) svcById.set(s.id, s);
  const grid = $('#grid');
  grid.replaceChildren();
  let saved = 0;
  services.forEach((s, i) => {
    const st = stateOf(s);
    // 外層是 div,開啟與清除是兩個並列的 button(button 不能巢狀)
    const card = document.createElement('div');
    card.className = 'svc';
    card.dataset.id = s.id;
    card.style.setProperty('--svc', s.color);
    card.style.setProperty('--i', i);
    card.dataset.code = codeOf(s, s.savedAt && !s.noRestore ? ++saved : 0);
    card.innerHTML = `<span class="logo"><img alt=""></span><span class="name"></span><span class="state ${st.cls}"></span><button type="button" class="open"></button>`;
    // Chrome 內建的網站圖示快取(_favicon),不會對外連線;沒造訪過的網站會是預設地球圖示
    const img = card.querySelector('.logo img');
    img.draggable = false; // 原生拖曳圖片會中斷拖曳排序
    img.addEventListener('error', () => {
      img.replaceWith(Object.assign(document.createElement('b'), { className: 'initial', textContent: s.name[0] }));
    });
    img.src = faviconUrl(s.url);
    card.querySelector('.name').textContent = s.name;
    card.querySelector('.state').textContent = st.text;
    const open = card.querySelector('.open');
    open.setAttribute('aria-label', `開啟 ${s.name}(${st.text})`);
    open.setAttribute('aria-keyshortcuts', 'Alt+ArrowUp Alt+ArrowDown');
    open.title = '拖曳可調整順序(鍵盤:Alt+方向鍵)';
    open.addEventListener('click', () =>
      busy(open, async () => {
        const r = await send('open', { id: s.id, panel: inPanel });
        if (r.embed) openFrame(s, r.embed.url);
        if (r.split) for (const c of grid.querySelectorAll('.svc')) c.classList.toggle('active', c === card);
        say(r.notice ? r.notice : r.needsLogin && s.noRestore ? `${s.name} 需要重新登入(${s.noRestoreReason || '無法還原'})。` : r.needsLogin ? `${s.name} 的登入已過期,已開啟登入頁;登入後會自動保存。` : `已開啟 ${s.name}`);
      }),
    );
    if (s.savedAt) {
      const forget = document.createElement('button');
      forget.type = 'button';
      forget.className = 'link forget';
      forget.textContent = '清除';
      forget.title = '刪除此服務的保存資料並登出';
      forget.addEventListener('click', () => {
        if (!confirm(`刪除 ${s.name} 的保存資料並登出?`)) return;
        busy(forget, async () => {
          await send('forget', { id: s.id });
          await refresh(`已清除 ${s.name}`);
        });
      });
      card.append(forget);
    }
    grid.append(card);
  });
}

// ---- 拖曳排序 ----
// 動效參考 Hannah's Motion Library:#299 Drag to Reorder(拿起浮起、其他卡讓位、放開彈性落位)、
// #347 Jiggle Edit Mode(觸控長按時先微縮)。滑鼠按住移動超過 6px 才算拖曳,沒移動就是一般點擊開啟;
// 觸控要長按。鍵盤:焦點在卡片上按 Alt+方向鍵。
const EASE = 'cubic-bezier(.2, .8, .2, 1)';
const SPRING = 'cubic-bezier(.34, 1.56, .64, 1)'; // back.out:落位時略過頭再彈回
let drag = null; // { card, slot, id, sx, sy, x, y, before, raf }
let pending = null; // 按下但還沒開始拖
let landing = false;
let suppressClickUntil = 0;
const gridItems = () => [...$('#grid').children].filter((el) => !el.classList.contains('dragging'));
const idsInGrid = () => [...$('#grid').querySelectorAll('.svc')].map((c) => c.dataset.id);

// FLIP:記下位置 → 改 DOM → 從舊位置補間回新位置
function flip(els, mutate) {
  const before = new Map(els.map((el) => [el, el.getBoundingClientRect()]));
  for (const el of els) for (const a of el.getAnimations()) if (a.id === 'flip') a.cancel();
  mutate();
  if (reducedMotion.matches) return;
  for (const el of els) {
    const a = before.get(el);
    const b = el.getBoundingClientRect();
    const dx = a.left - b.left;
    const dy = a.top - b.top;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
    el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: 260, easing: EASE }).id = 'flip';
  }
}

// 順序改變後:存起來、更新賽博主題的 SESS 編號
function commitOrder() {
  order = idsInGrid();
  chrome.storage.local.set({ order });
  let saved = 0;
  for (const card of $('#grid').querySelectorAll('.svc')) {
    const s = svcById.get(card.dataset.id);
    if (s) card.dataset.code = codeOf(s, s.savedAt && !s.noRestore ? ++saved : 0);
  }
}

// 落位確認:卡片閃一圈、圖示彈一下
function confirmDrop(card) {
  card.classList.remove('dropped');
  void card.offsetWidth;
  card.classList.add('dropped');
  card.addEventListener('animationend', (e) => { if (e.target === card) card.classList.remove('dropped'); });
}

function startDrag(card, e) {
  clearPending();
  const grid = $('#grid');
  grid.classList.remove('enter'); // 移動 DOM 時不要重播進場動畫
  const r = card.getBoundingClientRect();
  const slot = document.createElement('div');
  slot.className = 'svc-slot';
  slot.style.height = `${r.height}px`;
  card.before(slot);
  Object.assign(card.style, { position: 'fixed', left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px`, margin: '0' });
  card.classList.add('dragging');
  grid.classList.add('sorting');
  document.documentElement.classList.add('sorting');
  drag = { card, slot, id: e.pointerId, sx: e.clientX, sy: e.clientY, x: e.clientX, y: e.clientY, before: idsInGrid(), raf: 0 };
  drag.raf = requestAnimationFrame(autoScroll);
  moveDrag();
}

// 版面位置(視窗座標),不含讓位動畫的位移
function layoutPos(el) {
  const grid = $('#grid');
  const g = grid.getBoundingClientRect();
  return { left: g.left + el.offsetLeft - grid.offsetLeft, top: g.top + el.offsetTop - grid.offsetTop };
}

// 卡片跟著游標;游標進入另一張卡的版面位置就把空位移過去
function moveDrag() {
  const { card, slot, x, y, sx, sy } = drag;
  card.style.translate = `${x - sx}px ${y - sy}px`;
  const items = gridItems();
  for (const el of items) {
    if (el === slot) continue;
    const { left, top } = layoutPos(el);
    if (x < left || x >= left + el.offsetWidth || y < top || y >= top + el.offsetHeight) continue;
    const after = items.indexOf(slot) < items.indexOf(el);
    flip(items, () => el[after ? 'after' : 'before'](slot));
    break;
  }
}

// 拖到視窗上下緣時自動捲動(側邊欄服務多時用得到)
function autoScroll() {
  if (!drag) return;
  const edge = 48;
  const v = drag.y < edge ? -(edge - drag.y) / 3 : drag.y > innerHeight - edge ? (drag.y - innerHeight + edge) / 3 : 0;
  if (v) {
    scrollBy(0, v);
    moveDrag();
  }
  drag.raf = requestAnimationFrame(autoScroll);
}

function cleanupDrag(d) {
  d.card.getAnimations().forEach((a) => a.cancel());
  d.card.classList.remove('dragging', 'landing');
  for (const p of ['position', 'left', 'top', 'width', 'height', 'margin', 'translate']) d.card.style.removeProperty(p);
  d.slot.replaceWith(d.card);
  $('#grid').classList.remove('sorting');
  document.documentElement.classList.remove('sorting');
}

async function endDrag(cancel) {
  const d = drag;
  drag = null;
  cancelAnimationFrame(d.raf);
  suppressClickUntil = performance.now() + 400; // 放開時不要觸發開啟
  if (cancel) {
    // 取消:空位回到原本的位置
    const items = gridItems();
    const rest = items.filter((el) => el !== d.slot);
    const at = d.before.indexOf(d.card.dataset.id);
    flip(items, () => (rest[at] ? rest[at].before(d.slot) : $('#grid').append(d.slot)));
  }
  landing = true;
  try {
    if (!reducedMotion.matches) {
      const s = layoutPos(d.slot);
      const to = `${s.left - parseFloat(d.card.style.left)}px ${s.top - parseFloat(d.card.style.top)}px`;
      d.card.classList.add('landing');
      await d.card.animate([{ translate: d.card.style.translate || '0px 0px' }, { translate: to }], { duration: 340, easing: SPRING, fill: 'forwards' }).finished;
    }
  } catch {
    // 動畫被中斷(例如重新繪製列表)
  } finally {
    landing = false;
    if (d.slot.isConnected) cleanupDrag(d);
  }
  if (cancel || !d.card.isConnected) return;
  if (idsInGrid().join() === d.before.join()) return;
  commitOrder();
  confirmDrop(d.card);
  say(`已調整 ${svcById.get(d.card.dataset.id)?.name ?? ''} 的位置`);
}

// 列表要重畫時(鎖定、重新整理)立刻結束拖曳,不播動畫
function abortDrag() {
  clearPending();
  if (!drag) return;
  const d = drag;
  drag = null;
  cancelAnimationFrame(d.raf);
  cleanupDrag(d);
}

function clearPending() {
  if (!pending) return;
  clearTimeout(pending.timer);
  pending.card.classList.remove('pressing');
  pending = null;
}

$('#grid').addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || drag || landing) return;
  const card = e.target.closest('.svc');
  if (!card || e.target.closest('.forget') || card.querySelector('.open:disabled')) return;
  clearPending();
  pending = { card, id: e.pointerId, sx: e.clientX, sy: e.clientY, touch: e.pointerType !== 'mouse', timer: 0 };
  if (pending.touch) {
    card.classList.add('pressing');
    const start = { pointerId: e.pointerId, clientX: e.clientX, clientY: e.clientY };
    pending.timer = setTimeout(() => startDrag(card, start), 400);
  }
});
addEventListener('pointermove', (e) => {
  if (pending && e.pointerId === pending.id) {
    const dist = Math.hypot(e.clientX - pending.sx, e.clientY - pending.sy);
    if (pending.touch) { if (dist > 10) clearPending(); } // 觸控移動 = 捲動頁面
    else if (dist > 6) startDrag(pending.card, { pointerId: e.pointerId, clientX: pending.sx, clientY: pending.sy });
  }
  if (drag && e.pointerId === drag.id) {
    drag.x = e.clientX;
    drag.y = e.clientY;
    moveDrag();
  }
});
addEventListener('pointerup', (e) => {
  if (pending && e.pointerId === pending.id) clearPending();
  if (drag && e.pointerId === drag.id) endDrag(false);
});
addEventListener('pointercancel', (e) => {
  if (pending && e.pointerId === pending.id) clearPending();
  if (drag && e.pointerId === drag.id) endDrag(true);
});
// 觸控拖曳中不要讓頁面捲動、不要跳出長按選單
addEventListener('touchmove', (e) => { if (drag) e.preventDefault(); }, { passive: false });
$('#grid').addEventListener('contextmenu', (e) => { if (drag || pending?.touch) e.preventDefault(); });
$('#grid').addEventListener('dragstart', (e) => e.preventDefault());
$('#grid').addEventListener('click', (e) => {
  if (performance.now() < suppressClickUntil) {
    e.preventDefault();
    e.stopPropagation();
  }
}, true);
addEventListener('keydown', (e) => { if (e.key === 'Escape' && drag) endDrag(true); });

// 鍵盤排序:移動的是相鄰的卡,焦點所在的卡不離開 DOM,焦點不會跑掉
$('#grid').addEventListener('keydown', (e) => {
  const dir = { ArrowUp: -1, ArrowLeft: -1, ArrowDown: 1, ArrowRight: 1 }[e.key];
  if (!e.altKey || !dir || drag || landing) return;
  const card = e.target.closest('.svc');
  if (!card) return;
  e.preventDefault();
  const items = gridItems();
  const i = items.indexOf(card);
  const other = items[i + dir];
  if (!other) return;
  $('#grid').classList.remove('enter');
  flip(items, () => (dir < 0 ? card.after(other) : card.before(other)));
  commitOrder();
  confirmDrop(card);
  say(`${svcById.get(card.dataset.id)?.name ?? ''} 移到第 ${i + dir + 1} 位`);
});

// 另一個入口頁(側邊欄、分頁)改了順序時跟著更新
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes.order || drag || landing || current !== 'hub' || !lastServices.length) return;
  order = Array.isArray(changes.order.newValue) ? changes.order.newValue : [];
  if (sortServices(lastServices).map((s) => s.id).join() === idsInGrid().join()) return;
  renderGrid(lastServices);
});

function fillSettings(settings) {
  const f = $('#view-settings');
  f.idleMinutes.value = settings.idleMinutes;
  f.lockOnScreenLock.checked = settings.lockOnScreenLock;
  f.openMode.value = settings.openMode;
  f.embed.checked = settings.embed;
  f.restoreAll.checked = settings.restoreAll;
}

async function refresh(message = '') {
  const st = await send('status');
  fillSettings(st.settings);
  if (!st.hasVault) current = 'setup';
  else if (!st.unlocked) current = 'unlock';
  else if (current !== 'settings') current = 'hub';
  if (!st.unlocked) closeAllFrames(); // 鎖定後不留任何已登入的框架
  if (st.unlocked) {
    await loadOrder();
    renderGrid(st.services);
  }
  const entering = current === 'hub' && shown !== 'hub';
  $('#grid').classList.toggle('enter', entering);
  if (entering) decodeNames();
  shown = current;
  show(current);
  say(message);
  if (current === 'unlock') $('#view-unlock').password.focus();
}

$('#view-setup').addEventListener('submit', (e) => {
  e.preventDefault();
  const f = e.target;
  if (f.password.value !== f.confirm.value) {
    shake(f);
    return say('兩次輸入的主密碼不同', true);
  }
  busy(f.querySelector('button'), async () => {
    say('建立中…(金鑰衍生需要幾秒)');
    await send('setup', { password: f.password.value });
    f.reset();
    await refresh('Vault 已建立。點選服務登入一次,之後就會自動保存。');
  });
});

$('#view-unlock').addEventListener('submit', (e) => {
  e.preventDefault();
  const f = e.target;
  busy(f.querySelector('button[type=submit]'), async () => {
    say('解鎖中…');
    try {
      await send('unlock', { password: f.password.value });
    } catch (err) {
      shake(f);
      throw err;
    } finally {
      f.reset();
    }
    await refresh('已解鎖');
    const st = await send('status');
    if (st.settings.restoreAll) {
      say('已解鎖,正在開回鎖定前的分頁…');
      const r = await send('restoreAll');
      say(r.notice || '已解鎖');
    }
  });
});

$('#btn-reset').addEventListener('click', () => {
  if (!confirm('重設會刪除所有保存的登入資料,並登出所有服務。確定?')) return;
  busy($('#btn-reset'), async () => {
    await send('reset');
    await refresh('Vault 已重設');
  });
});

// 賽博主題鎖定過場:服務列表故障切片後消失(減少動態時略過)
async function lockTransition() {
  if (!isCyber() || reducedMotion.matches || current !== 'hub') return;
  const hub = $('#view-hub');
  hub.classList.add('locking'); // 播完停在透明,等鎖定完成、畫面切走後才拿掉
  await new Promise((r) => setTimeout(r, 480));
}

$('#btn-lock').addEventListener('click', () =>
  busy($('#btn-lock'), async () => {
    try {
      await lockTransition();
      await send('lock');
      current = null;
      const kept = lastServices.filter((s) => s.keepOnLock).map((s) => s.name).join('、');
      await refresh(`已保存、鎖定並登出服務${kept ? `(${kept} 保留登入,關閉瀏覽器後才登出)` : ''}`);
    } finally {
      $('#view-hub').classList.remove('locking');
    }
  }),
);

$('#btn-save').addEventListener('click', () =>
  busy($('#btn-save'), async () => {
    await send('save');
    await refresh('已保存目前的登入狀態');
  }),
);

$('#btn-settings').addEventListener('click', () => {
  current = 'settings';
  show(current);
  say('');
});
$('#btn-settings-close').addEventListener('click', () => {
  current = 'hub';
  refresh();
});

// 建立桌面捷徑:把外掛內附的腳本加上本外掛 ID,複製成可直接貼進 PowerShell 的指令
$('#btn-shortcut').addEventListener('click', () =>
  busy($('#btn-shortcut'), async () => {
    const script = await (await fetch(chrome.runtime.getURL('shortcut/create-shortcut.ps1'))).text();
    await navigator.clipboard.writeText(`& {
$ExtensionId = '${chrome.runtime.id}'
${script.trimStart()}
}`);
    say('已複製。開啟 PowerShell,貼上後按 Enter。');
  }),
);

$('#view-settings').addEventListener('submit', (e) => {
  e.preventDefault();
  const f = e.target;
  busy(f.querySelector('button[type=submit]'), async () => {
    await send('settings', {
      settings: { idleMinutes: Number(f.idleMinutes.value), lockOnScreenLock: f.lockOnScreenLock.checked, openMode: f.openMode.value, embed: f.embed.checked, restoreAll: f.restoreAll.checked },
    });
    current = 'hub';
    await refresh('設定已儲存');
  });
});

// 其他地方(快捷鍵、閒置)鎖定時,入口頁跟著更新
chrome.storage.session.onChanged.addListener((changes) => {
  if ('k' in changes) refresh();
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refresh();
});

refresh().catch((e) => say(e.message, true));

// 側邊欄:標示主畫面目前顯示的服務
async function markActiveTab() {
  if (!inPanel) return;
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const svc = tab && SERVICES.find((s) => isServicePage(s, tab.url || tab.pendingUrl || ''));
  for (const c of document.querySelectorAll('#grid .svc')) c.classList.toggle('active', c.dataset.id === svc?.id);
}
if (inPanel) {
  chrome.tabs.onActivated.addListener(markActiveTab);
  chrome.tabs.onUpdated.addListener((_id, info) => { if (info.url) markActiveTab(); });
  chrome.windows.onFocusChanged.addListener(markActiveTab);
  new MutationObserver(markActiveTab).observe($('#grid'), { childList: true });
}
