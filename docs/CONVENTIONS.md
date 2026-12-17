# CONVENTIONS — 技術慣例與踩過的坑

每條附來源。沒有來源的規則不寫進來。

## 1. 程式

| 規則 | 為什麼 | 來源 |
|---|---|---|
| 不使用建置工具或第三方套件，原生 ES module 直接載入 | 外掛小、可直接讀懂；加密相關不引入外部依賴 | D-0001 |
| 讀改寫 Vault 一律包在 `serial()` 裡 | 自動保存、分頁載入保存和手動操作可能同時發生，會互相覆蓋 | D-0001 |
| 已確認登入 cookie 的服務，目前沒登入就不覆蓋舊快照 | 避免把「已登出」的狀態存進 Vault，蓋掉有效的登入 | D-0001 |
| 服務圖示用 Chrome `_favicon` API（`favicon` 權限），不打包品牌 Logo、不向外取圖；載入失敗退回服務名首字 | 公開 repo 不放商標檔；不送資料出本機 | 2026-11-20 入口頁改版 |
| cookie 新增／覆寫時延遲保存，刪除事件不觸發保存 | 服務會輪替登入 cookie，快照停在舊值會還原失敗；鎖定、清除的刪除不能存進快照 | 2026-11-21 YouTube 還原後被登出 |
| 新增服務前先看 DevTools → Application → Device bound sessions；有工作階段就設 `noRestore` 與 `keepOnLock` | 裝置綁定的 cookie 寫回後會被作廢，只能在鎖定時保留 | D-0004、D-0012 |
| 找「服務的分頁」用 `isServicePage`（`pageDomains`），不用 `serviceForUrl`；`domains` 含共用登入網域時要設 `pageDomains` | `serviceForUrl` 比對登入範圍，Google 行事曆會被當成 YouTube 分頁 | 2026-12-17 使用者實測 |
| 關閉瀏覽器時要做的事不能只靠外掛事件，要有 Chrome 內建機制或下次啟動補做 | 沒有可靠的關閉事件，非同步工作不保證完成；其他設定檔開著時 `storage.session` 也不保證清空 | D-0012 |
| 內嵌需要的非登入 cookie 列在 `frameCookies`，還原時設 SameSite=None；登入 cookie 不可放寬 | 內嵌框架是第三方情境，Lax cookie 讀寫不到；放寬登入 cookie 會削弱 CSRF 防護 | 2026-11-21 Spotify 內嵌橫幅 |
| 新增服務前確認登入是否存在 cookie；存在 localStorage（如 Discord）就設 `storage` 指定 key | 只還原 cookie 仍是登出 | D-0005 |
| 新增服務要同時改 `services.js` 和 `manifest.json` 的 `host_permissions` | 沒有權限時 `chrome.cookies` 讀不到該網域 | D-0001 |
| 重排服務卡片前先拿掉 `#grid` 的 `enter`；拖曳命中判斷用 `offsetLeft/Top` 版面位置，不用 `getBoundingClientRect` | 節點被搬動會重播 CSS 進場動畫；讓位動畫中的位移會讓命中來回跳 | 2026-12-14 拖曳排序 |

## 2. 測試

| 規則 | 為什麼 | 來源 |
|---|---|---|
| 檢查指令：每個 `.js` 跑 `node --input-type=module --check`；`manifest.json` 要能 JSON 解析 | 沒有建置流程，語法錯誤只能這樣提早抓 | D-0001 |
| Claude 編輯後由 `.claude/hooks/check-on-edit.mjs` 自動跑上一條檢查；改檢查方式時兩處一起改 | 編輯當下就抓語法錯誤 | D-0008 |
| 外掛行為在真實 Chrome 驗證 | Claude 的內建瀏覽器無法載入外掛 | D-0001 |

## 3. 踩過的坑

### 設了 `display` 的元素，`hidden` 屬性失效

- **現象：** 入口頁同時顯示解鎖表單、服務卡片和設定表單。
- **根因：** `.narrow { display: flex }` 的優先順序高於瀏覽器預設的 `[hidden] { display: none }`。
- **之後：** `hub.css` 保留 `[hidden] { display: none !important; }`。
- **來源：** 2026-11-20 使用者實測

### 鎖定時關掉最後一個分頁，整個瀏覽器跟著關閉

- **現象：** 視窗裡只剩服務分頁時按「鎖定並登出」，視窗連同側邊欄關閉；唯一視窗時整個 Chrome 關掉。
- **根因：** `closeServiceTabs` 直接移除所有服務分頁，視窗沒有分頁就會關閉。
- **之後：** 關分頁前檢查每個視窗，全部都要關時先補一個新分頁。
- **來源：** 2026-11-21 使用者實測

### 每次鎖定，書籤列多一個 PersonaHub 群組

- **現象：** 書籤列出現一整排「PersonaHub」。
- **根因：** Chrome 的「已儲存的分頁群組」：關掉群組裡的最後一個分頁時，群組會被儲存並釘到書籤列；下次開服務又建一個新群組。
- **之後：** 先試過關分頁前 `ungroup`，無效（新版 Chrome 建立群組時就儲存）。側邊欄不再建立分頁群組；需要群組的功能要先考慮這個副作用。
- **來源：** 2026-11-21 使用者實測

### 分頁管理和 App 視窗外觀無法兼得

- **現象：** 使用者希望「PersonaHub 視窗」有分頁群組，又像獨立視窗一樣沒有網址列。
- **根因：** Chrome 的 popup／App 視窗沒有分頁列；可分頁的 App 模式（tabbed）只給同一網域的已安裝 PWA，擴充功能頁面與跨網域服務用不了。外掛也無法隱藏一般視窗的工具列。
- **之後：** 兩種開啟方式並存，由使用者在設定頁選擇。
- **來源：** 2026-11-20 使用者回饋

### 還原後網站每次重問「開啟通知」

- **現象：** Instagram 還原後每次都跳出網站自己的「開啟通知」對話框。
- **根因：** 網站把「稍後再說」記在站台資料裡，鎖定時被清除；外掛只保存 cookie。Chrome 的網站權限不會被清除。
- **之後：** 先請使用者在網站設定把該網站的通知設為「封鎖」（權限頁：`chrome://settings/content/siteDetails?site=<網址編碼的來源>`），不改程式。
- **來源：** 2026-12-14 使用者實測
