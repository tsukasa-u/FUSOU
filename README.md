![FUSOU](docs/images/title.png)

# FUSOU

[![Ask DeepWiki](https://deepwiki.com/badge.svg)](https://deepwiki.com/tsukasa-u/FUSOU)
[![Static Badge](https://img.shields.io/badge/docs.rs-tsukasa--u%2FFUSOU-blue?logo=docsdotrs)](https://tsukasa-u.github.io/FUSOU/app/index.html)
[![docs](https://github.com/tsukasa-u/FUSOU/actions/workflows/export_doc.yml/badge.svg?branch=dev)](https://github.com/tsukasa-u/FUSOU/actions/workflows/export_doc.yml)
[![build](https://github.com/tsukasa-u/FUSOU/actions/workflows/check_build.yml/badge.svg?branch=dev)](https://github.com/tsukasa-u/FUSOU/actions/workflows/check_build.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![FOSSA Status](https://app.fossa.com/api/projects/custom%2B52222%2Ffusou%2Ffusou.svg?type=shield&issueType=license)](https://app.fossa.com/projects/custom%2B52222%2Ffusou%2Ffusou?ref=badge_shield&issueType=license)

FUSOU is a simple data viewer for [Kantai Collection](https://games.dmm.com/detail/kancolle) (艦隊これくしょん -艦これ-).<br>
The goal of this app is to display only the data that users can normally obtain through regular gameplay and to perform analysis using that data, unlike other similar apps.

FUSOU は [艦隊これくしょん](https://games.dmm.com/detail/kancolle) の簡易データ閲覧アプリです。<br>
このアプリは他の類似アプリと異なり、ユーザーが通常のプレイで取得し得るデータのみを表示し、そのデータを用いた解析を行うことを目標としています。

## Demo

After starting, this app will reside in the system tray. You can display each window and perform other operations by right-clicking the icon in the system tray.

このアプリは起動後システムトレイに常駐します。各ウィンドウの表示や他の操作はシステムトレイのアイコンを右クリックして行います。

![FUSOU Demo](docs/images/fusou-app-demo.gif)

## Download

Windows(latest) and Linux(latest-LTS)(x64, arm64) are supported.<br>
macOS is not supported because I don't have a mac.<br>
You can download the latest release from [Releases · tsukasa-u/FUSOU (github.com)](https://github.com/tsukasa-u/FUSOU/releases/latest)

Windows(最新)と Linux(最新-LTS)(x64, arm64)に対応しています。<br>
macOS は持っていないので対応していません。<br>
最新リリースは [Releases · tsukasa-u/FUSOU (github.com)](https://github.com/tsukasa-u/FUSOU/releases/latest)

## What for? 何のために？

I want to use a minimal data viewer for playing Kancolle, so I decided to make one.
And finally, I want to analyze data such as detailed battle results to improve my war record and make my database. In the future, I want to analyze all the data gathered from all users.
Furthermore, I can't rely on the analyzed data because such data is a lot on the internet, and few of them can misanalyzed. I can't determine which is true.

ユーザーが通常のプレイで取得し得るデータのみで艦これを遊びたいため、自作しようと決意した。ゆくゆくは、集めたデータを解析し、戦績向上、自分のためのデータベースを構築しようと考えている。さらに、このアプリを多数の方が利用してくれるのであれば、全体のデータを用いた解析も考えている。さらに言えば、ネット上には情報が散乱しているように感じ(自分の調査不足ではある)、ソースの出どころやその情報自体が確かなのかがよくわからない。

## System Configuration システム構成

FUOSU-PROXY : <br>
&emsp; proxy http communication via proxy server. https communication supported<br>
&emsp; プロキシサーバを経由して http 通信を中継. https 通信に対応

FUSOU-APP : <br>
&emsp; A simple in-game data viewer<br>
&emsp; 簡易なゲーム内データ閲覧用

FUSOU-WEB : <br>
&emsp; Data viewer for analyzed data<br>
&emsp; 解析データ閲覧用

### FUSOU-WEB Storybook

Run Storybook directly; a separate Astro development server is not required:

```powershell
pnpm --filter fusou-web storybook
```

Page stories import and render the Astro pages directly in the Storybook canvas. Storybook supplies deterministic mock API data, authentication state, and route query state. The page catalog includes the public documentation articles, the main tab/query states for Battles, Simulator, Ship Growth, and API Schema, plus populated, empty, and request-error states where applicable. Legacy redirect routes are listed as their destination states. Component stories render the Astro, React, and Solid implementations directly, using deterministic local fixtures for stateful and data-dependent props. Regenerate stories after adding pages or components with `pnpm --filter fusou-web storybook.generate`; build the static catalog with `pnpm --filter fusou-web storybook.build`.

Ship images in Storybook use the public FUSOU asset-sync service and require a network connection; unavailable assets are not replaced with generic placeholders.

## Environment Variables Management

`FUSOU-APP` (desktop app) **does not require `.env`, `dotenvx`, or Supabase credentials** to build or run locally. Data submission uses anonymous v2 device authentication (`dataset_token`) against `FUSOU-WEB`, and Discord Rich Presence uses the default public Application ID in `packages/configs/configs.toml` (`[app.discord].client_id`, overridable via Settings or `DISCORD_CLIENT_ID`).

Server-side packages (`FUSOU-WEB`, `FUSOU-WORKFLOW`, `fusou-compaction-trigger`) use [dotenvx](https://dotenvx.com/) to securely manage and encrypt environment variables for local development and deployment.

| 対象 | カテゴリ | 変数名 / 設定 | 用途 |
| --- | --- | --- | --- |
| FUSOU-APP（任意） | Discord RPC | `[app.discord].client_id` / `DISCORD_CLIENT_ID` | Discord Rich Presence 統合（デフォルト値同梱・任意上書き） |
| FUSOU-APP（CI リリースのみ） | Tauri 署名 | `TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | 公式リリースバイナリのアップデータ署名 |
| FUSOU-WEB / WORKFLOW | サーバー環境変数 | `packages/FUSOU-WEB/.env` 等（`dotenvx` 管理） | バックエンド API・Cloudflare Workers / Supabase 接続 |

## Set up FUSOU-APP for Dev

No `.env` files or decryption keys are required to develop or build `FUSOU-APP` locally.

### PreRequirement 事前準備

- Node.js (`>= 22.16.x`)
- pnpm (`>= 10.14.x`, <https://pnpm.io/en/installation>)
- Rust (`1.91.1`, managed via `rust-toolchain.toml`, <https://rust-lang.org/en/tools/install/>)
  - just (Optional) (<https://crates.io/crates/just>)

### 1. install module

run on terminal

```bash
cd "your-path-to-FUSOU"
pnpm install
```

### 2. (install dependencies for linux)

on Linux(Ubuntu), you have to install additional libraries for Tauri v2:

```bash
sudo apt update
sudo apt install -y libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev patchelf
```

### 3. launch or build tauri

run on terminal

```bash
cd "your-path-to-FUSOU"/packages/FUSOU-APP

# Launch in dev mode
pnpm tauri dev

# Local release binary build (without installer bundling / signing keys)
pnpm tauri build --no-bundle
```

## My idea 考えていること

I think the in-game data such as parameters like hp and equipment and analyzed data we cannot access normally should be separated locally and online. This means you can only view data you can normally access in a game with a local app and can access data analyzed or not normally accessible by the website.

HP や装備などのユーザがアクセスできるパラメータと、普段はアクセスできない分析データなどのゲーム内データは、ローカルとオンラインで分離するほうが望ましいのではないかと考えている。ゲーム内で普段アクセスできるデータはローカルアプリでのみ表示し、ウェブサイトでは分析データや普段はアクセスできないデータにアクセスできるようなシステムを構築したい。

# In the Future 今後

~~I improve my App to be able to use for playing Kancolle. And then, add code for data analysis.~~
I'm going to code data analysis because I released the app.

~~艦これをプレイすることができる状態まで開発を続けます。その後はデータ解析のプログラムをかく予定です。~~
リリースしたので、今後はデータ解析のプログラムをかく予定です。
