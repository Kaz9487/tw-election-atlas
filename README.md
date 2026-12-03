# 台灣選舉地圖

[![部署](https://github.com/Kaz9487/tw-election-atlas/actions/workflows/deploy.yml/badge.svg)](https://github.com/Kaz9487/tw-election-atlas/actions/workflows/deploy.yml)
[![授權：MIT](https://img.shields.io/badge/%E7%A8%8B%E5%BC%8F%E7%A2%BC-MIT-blue)](LICENSE)
[![資料：政府資料開放授權](https://img.shields.io/badge/%E8%B3%87%E6%96%99-%E6%94%BF%E5%BA%9C%E8%B3%87%E6%96%99%E9%96%8B%E6%94%BE%E6%8E%88%E6%AC%8A-green)](https://data.gov.tw/license)

台灣 2012–2026 年歷屆選舉的互動地圖：從全國一路點到 7,700 多個村里，並結合戶籍人口的年齡與性別結構。

### 👉 [開啟地圖](https://kaz9487.github.io/tw-election-atlas/)

![2024 年總統選舉，各村里的勝出者](docs/images/hero.png)

## 功能

<table>
<tr>
<td width="50%"><img src="docs/images/swing.png" alt="2024 與 2020 總統選舉對照：民進黨得票率變化"><br><b>對照選舉</b>：任選另一場選舉對照，看各黨得票率、催票率、投票率的變化，以及哪裡翻盤。</td>
<td width="50%"><img src="docs/images/dark3d.png" alt="深色主題：2026 臺北市長選舉，各村里勝出政黨"><br><b>一路點到村里</b>：全國 → 區域 → 縣市 → 鄉鎮市區 → 村里，可切換 2D／3D 與淺色／深色。</td>
</tr>
</table>

<img align="right" width="300" src="docs/images/base.png" alt="臺北市大安區的基本盤：泛綠、泛藍、民眾黨歷屆得票率">

- **五個層級**：點地圖往下一層，Esc 返回。看的範圍和上色的單位分開選，例如在全國範圍直接看所有村里。
- **立委選區**：九合一（縣市長、議員、鄉鎮市長）也能改用當時的立委選區分區，每個選區的得票與人口由其中的鄉鎮市區、村里加總。
- **對照選舉**：預設對照上一屆同類選舉，地圖可顯示各黨得票率變化、催票率變化、得票數增減與領先政黨翻轉。
- **基本盤（政治版圖）**：各陣營在勾選選舉中的平均得票率、波動與相對全國的差距。定義依洪永泰（1994）與張順全、莊文忠、張正享（2015）。
- **人口結構**：選舉前一個月的戶籍人口，包括人口數、人口密度、65 歲以上比例、20–39 歲比例、中位年齡與性別比。
- **席次**：縣市長、議員、鄉鎮市長、立委都可看政黨席次；縣市長與議員另列與上一屆相比的增減。

<br clear="right">

## 收錄的選舉

| 類型 | 年份 |
|---|---|
| 總統副總統 | 2012、2016、2020、2024 |
| 立委（區域、原住民、不分區） | 2012、2016、2020、2024 |
| 縣市長、縣市議員、鄉鎮市長 | 2014、2018、2022、2026＊ |
| 全國性公民投票 | 2018（第 7–16 案）、2021（第 17–20 案）、2022 修憲複決、2025（第 21 案）、2026（第 22 案＊） |
| 補選與罷免 | 2012 年後的立委補選 15 次、2020 高雄市長補選、罷免案 41 件 |

＊2026 年為非正式資料，取自中選會開票網，中選會選舉資料庫收錄後會更新。

## 資料來源

| 資料 | 來源 |
|---|---|
| 選舉結果 | 中選會「選舉資料庫」（[data.gov.tw 13119](https://data.gov.tw/dataset/13119)） |
| 戶籍人口 | 內政部戶政司：API `ODRP014`（2018 起）、data.gov.tw 32973、8411 |
| 村里界 | 內政部「村里界歷史圖資」（data.gov.tw 130549）；2016 年以前的選舉取自內政部 [SEGIS](https://segis.moi.gov.tw/STATCloud/QueryInterface) |

每次選舉的投票數、選舉人數與各候選人得票數，都和中選會的官方總數核對一致。邊界和人口都採用與選舉時間最接近的版本。資料怎麼整理、各項指標怎麼計算，見 **[方法與資料處理細節](docs/methods.md)**，網站的「資料與方法」頁也有說明。

> 戶籍人口不等於實際居住人口；地區層級的關聯也不能推論個人的投票行為（生態謬誤）。

## 在本機執行

需要 Node.js 22 以上。網站用到的資料已經在 repo 裡，不必重建。

```bash
cd web
npm install
npm run dev      # http://localhost:5173
npm run build    # 打包到 web/dist/
```

推到 `main` 分支後，GitHub Actions 會自動打包並發布到 GitHub Pages。

## 重建資料（選用）

需要 Python 3.13 以上、`scripts/requirements.txt` 的套件，以及 [mapshaper](https://github.com/mbloch/mapshaper)（在 repo 根目錄執行 `npm install --no-save mapshaper`）。原始資料與中間檔（約 2GB）不在 repo 裡，下列腳本會重新下載與產生。在 repo 根目錄依序執行：

```bash
python scripts/01_download.py             # 下載原始資料到 raw/
python scripts/01b_download_2026_districts.py
python scripts/02_build_population.py     # 戶籍人口 → processed/
python scripts/03_build_election.py       # 選舉結果 → processed/（含與官方總數核對）
python scripts/04_build_geo.py 112 11212  # 村里界 → web/public/data/geo/
python scripts/05_export_web.py           # 網站資料 → web/public/data/
python scripts/06_article_bluewhite.py    # 分析文章「藍白合」的資料 → web/public/data/articles/
```

每一步都可以重跑，已下載的檔案會跳過。2012–2016 年選舉用的 SEGIS 村里界需要手動下載，見[方法文件](docs/methods.md#邊界人口與代碼對應)。

## 專案結構

```
scripts/          資料處理（下載 → 整理 → 輸出網站資料）
web/
  src/            網站程式（Vite + React + deck.gl）
  public/data/    網站讀取的 JSON / TopoJSON（由 scripts 產生）
docs/             方法文件與截圖
```

## 授權

- **程式碼**（`scripts/`、`web/src/`）：[MIT](LICENSE)。
- **資料**（`web/public/data/`）：由中選會與內政部的政府開放資料整理而成，依[政府資料開放授權條款－第 1 版](https://data.gov.tw/license)釋出。使用時請註明上方「資料來源」所列的出處。
