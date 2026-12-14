# THEMING — 入口頁主題機制

不自動載入：新增或修改入口頁主題時讀。

## 1. 機制

| 項目 | 現況 |
|---|---|
| 技術 | 純 HTML＋CSS 變數，無建置工具 |
| 切換 | `<html data-theme="light|dark|cyber">`；沒有屬性＝跟隨系統（`prefers-color-scheme`） |
| 偏好儲存 | `chrome.storage.local` 的 `theme`；另存一份 `localStorage.theme`，載入時先套用減少閃爍（`hub.js` 開頭） |
| 切換鈕 | `hub.html` 的 `#theme`（四段）；滑塊位置寫在 `hub.css` `.theme:has(...)` |
| 共用樣式 | `extension/hub.css`：版面、元件結構、淺色／深色色盤 |
| 主題檔 | `extension/theme-cyber.css`（賽博，D-0010）；選擇器一律以 `[data-theme="cyber"]` 開頭 |
| Chrome 外框 | 另一個擴充功能 `theme/`（D-0007），只有鐵灰藍深色一套 |

## 2. Token

元件只讀這些變數；主題檔覆寫它們。

| 變數 | 用途 |
|---|---|
| `--bg` `--surface` `--surface-2` | 頁面底、卡片、卡片漸層底 |
| `--ink` `--muted` | 主要、次要文字 |
| `--line` `--steel` `--focus` | 框線、聚焦框線、焦點外框 |
| `--gold` `--gold-ink` | 品牌強調色與其上的文字（賽博改為冰藍） |
| `--ok` `--warn` `--danger` | 狀態色 |
| `--rivet` `--rivet-ink` `--logo-shade` | 服務圖示底座、底座上的字、服務色側欄的暗部 |
| `--font-display` `--font-body` | 字體 |

賽博專屬（只在 `theme-cyber.css` 用）：`--accent`、`--brass`、`--font-mono`、`--cut`、`--chamfer`、`--gx` `--gy`（格線聚光座標，`hub.js` 寫入）。

## 3. 各主題重做的位置

| 位置 | 淺色／深色 | 賽博 |
|---|---|---|
| 服務卡 | 金屬名牌：服務色側欄＋鉚釘底座 | 切角卡＋左緣服務色漸層＋右下代碼 `SESS/NN`／`DBSC`／`NULL` |
| 服務卡滑過 | 浮起＋服務色邊框聚光 | 不浮起，強調色邊框聚光 |
| 進場 | 發牌（淡入上滑） | 逐行顯影＋名稱亂碼解碼（`hub.js` `decodeNames`） |
| 開啟中 | 服務色邊框＋左色條 | 內框發光＋圖示脈動 |
| 主要按鈕 | 金屬光澤掃過 | 邊框依序描繪 |
| 表單卡 | 鋼框＋金色細線 | 切角＋`//` 標題＋密碼欄方塊游標 |
| 錯誤 | 左右晃動 | 紅青色錯位抖動 |
| 鎖定 | 直接切換 | 故障切片（`hub.js` `lockTransition`） |
| 背景 | 頂端鋼藍光暈 | 細格線＋游標聚光＋掃描線＋掃描亮帶 |
| 品牌 | 圓形徽記、黃銅金「Hub」 | 徽記切角框，「Hub」黃銅金霓虹點亮一次 |

## 4. 動畫

- 常駐動畫每個主題最多 3 種。賽博：掃描亮帶、開啟中脈動、密碼欄游標（只在聚焦時）。
- 系統「減少動態」：`hub.css` 全域規則停掉所有動畫與過場；`hub.js` 的亂碼解碼、鎖定過場、格線聚光看 `reducedMotion` 略過。
- 切角用 `clip-path` 會裁掉外陰影：切角元素的光暈一律用 `inset` 陰影；可聚焦的按鈕不切角（`.svc .open` 的焦點框是內縮的）。

## 5. 新增主題的步驟

1. 新增 `extension/theme-<id>.css`，在 `hub.html` 載入；`hub.js` 的 `THEMES` 加上 id。
2. `hub.html` `#theme` 加一段，`hub.css` 調整 `.theme` 欄數、滑塊寬度與位置。
3. 覆寫 §2 的 token；照 §3 的位置逐一決定重做或沿用。
4. 對比檢查：文字 token 對 `--bg`、`--surface`、`--surface-2` ≥ 4.5（pwa-theme 的 `contrast.mjs`）。
5. 預覽：`drafts/`（不進版控）可用假的 `chrome` API 載入真正的 `hub.html`；外掛行為仍要在真實 Chrome 驗證。

## 6. 踩過的坑

- 預覽頁截圖會落後動畫：截到空白或半透明時先用 JS 確認 DOM 狀態，再重拍。
