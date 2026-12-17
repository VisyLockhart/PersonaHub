// 服務定義。新增服務時:補這裡 + manifest.json 的 host_permissions。
//
// domains      讀取/還原/清除 cookie 的網域(含所有子網域)
// pageDomains  服務本身頁面的網域,用來判斷「這個服務的分頁已開著」;省略 = 同 domains。
//              domains 含登入用的共用網域時要設(例如 google.com 底下還有行事曆、Gmail)
// origins      鎖定時一併清除 localStorage / IndexedDB 等站台資料的來源
// authCookies  代表「已登入」的 cookie 名稱;空陣列 = 尚未確認,不做登入判斷
// loginUrl     登入過期時開啟的官方登入頁
// noRestore    true = 不保存、不還原(登入受裝置綁定保護,或登入不在 cookie 裡)。見 D-0004
// keepOnLock   true = 鎖定時不清除登入,只關分頁;鎖定期間擋下 domains 的頁面(Google 搜尋除外),
//              關閉這個設定檔的所有視窗時才登出。只給裝置綁定、無法還原的服務用。見 D-0012
// noRestoreReason 入口頁卡片顯示的原因(noRestore 時)
// frameCookies 還原時改成 SameSite=None 的非登入 cookie(例如 cookie 政策同意紀錄),內嵌時才讀得到。不可放登入 cookie
// storage      登入資料存在 localStorage 的服務:{ origin, keys, authKey }。保存、還原這些 key;authKey 存在 = 已登入。見 D-0005
// embed        [實驗] 可在入口頁內嵌開啟;embedLogin: false = 登入頁不能內嵌,過期時改用一般開啟方式

export const SERVICES = [
  {
    id: 'spotify',
    name: 'Spotify',
    color: '#1DB954',
    url: 'https://open.spotify.com/',
    loginUrl: 'https://accounts.spotify.com/login?continue=https%3A%2F%2Fopen.spotify.com%2F',
    domains: ['spotify.com'],
    origins: ['https://open.spotify.com', 'https://accounts.spotify.com', 'https://www.spotify.com'],
    authCookies: ['sp_dc'],
    embed: true,
    frameCookies: ['OptanonAlertBoxClosed', 'OptanonConsent'],
  },
  {
    id: 'netflix',
    name: 'Netflix',
    color: '#E50914',
    url: 'https://www.netflix.com/browse',
    loginUrl: 'https://www.netflix.com/login',
    domains: ['netflix.com'],
    origins: ['https://www.netflix.com'],
    authCookies: ['NetflixId'],
    embed: true,
  },
  {
    id: 'youtube',
    name: 'YouTube',
    color: '#FF0033',
    url: 'https://www.youtube.com/',
    loginUrl:
      'https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fwww.youtube.com%2F',
    // YouTube 的登入狀態來自 Google 帳號,所以 google.com 一起保存
    domains: ['youtube.com', 'google.com', 'google.com.tw'],
    pageDomains: ['youtube.com'],
    origins: ['https://www.youtube.com', 'https://music.youtube.com', 'https://accounts.google.com'],
    authCookies: ['SAPISID'],
    // Google 帳號受 DBSC 裝置綁定保護(__Secure-*PSIDTS),還原必定被登出
    noRestore: true,
    noRestoreReason: 'Google 裝置綁定',
    keepOnLock: true,
    // 不內嵌:框架內播放一般影片時框架崩潰(Shorts 正常),一般分頁可播。見 D-0003 R-006
    embed: false,
    embedLogin: false,
  },
  {
    id: 'ubereats',
    name: 'Uber Eats',
    color: '#06C167',
    url: 'https://www.ubereats.com/tw',
    loginUrl: 'https://auth.uber.com/',
    domains: ['ubereats.com', 'uber.com'],
    pageDomains: ['ubereats.com'],
    origins: ['https://www.ubereats.com', 'https://auth.uber.com', 'https://www.uber.com'],
    authCookies: [], // [待確認] 實際登入 cookie 名稱
  },
  {
    id: 'friday',
    name: 'Friday影音',
    color: '#F5A623',
    url: 'https://video.friday.tw/',
    loginUrl: 'https://video.friday.tw/',
    domains: ['friday.tw', 'fetnet.net'],
    pageDomains: ['friday.tw'],
    origins: ['https://video.friday.tw'],
    authCookies: [], // [待確認] 實際登入 cookie 名稱與登入網域
  },
  {
    id: 'claude',
    name: 'Claude',
    color: '#D97757',
    url: 'https://claude.ai/',
    loginUrl: 'https://claude.ai/login',
    domains: ['claude.ai'],
    origins: ['https://claude.ai'],
    authCookies: ['sessionKey'],
    // 2026-11-21 實測:claude.ai 有 Device bound session,寫回的 cookie 會被作廢。見 D-0004
    noRestore: true,
    noRestoreReason: 'Claude 裝置綁定',
    keepOnLock: true,
    // 內嵌可用但沒有左側欄(改 SameSite 無效,推測是框架內不顯示)
    embed: true,
    // 登入走 Google OAuth 或 email 連結,框架內不保證能完成
    embedLogin: false,
  },
  {
    id: 'discord',
    name: 'Discord',
    color: '#5865F2',
    url: 'https://discord.com/channels/@me',
    loginUrl: 'https://discord.com/login',
    domains: ['discord.com'],
    origins: ['https://discord.com'],
    authCookies: [],
    // 登入 token 存在 localStorage 不在 cookie。見 D-0005
    storage: { origin: 'https://discord.com', keys: ['token'], authKey: 'token' },
    embed: true,
  },
  {
    id: 'github',
    name: 'GitHub',
    // 品牌色是近黑色,深色主題看不到,改用中性灰
    color: '#6E7681',
    url: 'https://github.com/',
    loginUrl: 'https://github.com/login',
    domains: ['github.com'],
    origins: ['https://github.com', 'https://gist.github.com'],
    // 2026-12-14 實測:github.com 有 user_session、__Host-user_session_same_site、logged_in、dotcom_user;
    // Device bound sessions 沒有工作階段,所以照常保存、還原
    authCookies: ['user_session'],
    embed: false,
    embedLogin: false,
  },
  // Meta 三個服務:2026-12-14 實測 Device bound sessions 都沒有工作階段,鎖定→解鎖點卡片還原為已登入,
  // 所以照常保存、還原(登入 cookie 名稱不對的話不會存快照、還原時會開登入頁,實測沒有)
  // 防嵌入標頭(frame-ancestors)嚴格,不內嵌
  {
    id: 'facebook',
    name: 'Facebook',
    color: '#0866FF',
    url: 'https://www.facebook.com/',
    loginUrl: 'https://www.facebook.com/login/',
    domains: ['facebook.com'],
    origins: ['https://www.facebook.com', 'https://m.facebook.com'],
    authCookies: ['c_user', 'xs'],
    embed: false,
    embedLogin: false,
  },
  {
    id: 'instagram',
    name: 'Instagram',
    color: '#E1306C',
    url: 'https://www.instagram.com/',
    loginUrl: 'https://www.instagram.com/accounts/login/',
    domains: ['instagram.com'],
    origins: ['https://www.instagram.com'],
    authCookies: ['sessionid'],
    embed: false,
    embedLogin: false,
  },
  {
    id: 'threads',
    name: 'Threads',
    // 品牌色是黑色,深色主題看不到,改用中性灰(同 GitHub)
    color: '#8A8A8A',
    url: 'https://www.threads.com/',
    loginUrl: 'https://www.threads.com/login',
    // 2025 年由 threads.net 改為 threads.com,舊網域仍會轉址,兩個都保存
    domains: ['threads.com', 'threads.net'],
    origins: ['https://www.threads.com', 'https://www.threads.net'],
    authCookies: ['sessionid'],
    embed: false,
    embedLogin: false,
  },
];

// 鎖定期間仍放行的頁面:Google 首頁與搜尋(RE2 語法,DNR 規則和 blockedWhileLocked 共用)
export const LOCK_ALLOW_REGEX = '^https?://(www\\.)?google\\.com(\\.tw)?/(search|url|webhp|imghp|imgres)?([?#].*)?$';

// 鎖定期間不可開啟的頁面
export function blockedWhileLocked(url) {
  return !!serviceForUrl(url)?.keepOnLock && !new RegExp(LOCK_ALLOW_REGEX).test(url);
}

export function serviceById(id) {
  return SERVICES.find((s) => s.id === id);
}

// 這個網址是不是該服務本身的頁面(不含共用登入網域底下的其他網站)
export function isServicePage(svc, url) {
  let host;
  try {
    host = new URL(url).hostname;
  } catch {
    return false;
  }
  return (svc.pageDomains || svc.domains).some((d) => host === d || host.endsWith('.' + d));
}

// 網址屬於哪個服務的登入範圍(domains,含共用登入網域)。找「服務的分頁」要用 isServicePage
export function serviceForUrl(url) {
  let host;
  try {
    host = new URL(url).hostname;
  } catch {
    return undefined;
  }
  return SERVICES.find((s) => s.domains.some((d) => host === d || host.endsWith('.' + d)));
}
