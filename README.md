# SG PR 35 岁个人 FIRE 管理平台 v7.0（零成本自动更新部署包）

纯静态前端 + GitHub Actions 每日定时拉取 Yahoo Finance 日线与外汇快照（`snapshot.json`），零服务器费用、免 API Key、无浏览器 CORS 限制，支持一键部署至 **Vercel** 或 **GitHub Pages**。

## v7.0 核心升级

- **平衡成长 U 型 + 强新币安全垫**：30–32 岁 `70%` 股 / `10%` 美债 / `8%` 本地应急金 / `12%` 海外黄金；35 岁 `50%` 股 + `12%` 美债 + `23%` 新币安全垫（含 2.5–3 年一级现金桶）+ `15%` 黄金；50 岁平滑升至 `65%` 股 + `8%` 美债 + `15%` 新币安全垫 + `12%` 黄金。
- **CPF LIFE 全杠杆年金化 + 条件触发 OA→SA**：30–34 岁 RSTU、55 岁 ERS、65 岁递增计划 + 动态 70 岁延迟领取；35 岁 G4 闸门确认不买 HDB 时立即执行 OA→SA。
- **ARVA v7.0 + ±8% 平滑 + 15% 熔断 + 63 岁 SRS 桥接**：完整分离非 SRS 流动池与 63 岁前锁仓 SRS，内置 `400` 路径浏览器端实时蒙特卡洛与全杠杆沙盘。
- **每日行情与汇率自动同步**：`scripts/fetch_snapshot.py` 同步拉取 8 只核心 ETF、`^VIX`/`^VIX3M` 及实时 `USD/SGD` (`SGD=X`)，动态计算 IBKR `US$6,667` 换汇拐点。
- **GitHub 私有 Gist + AES-256 端到端加密多端同步（方案 A）**：全静态零后端架构下，利用浏览器原生 Web Crypto API（`PBKDF2-SHA256` 25 万次迭代 + `AES-256-GCM`）将月度账本、路线图清单与 G5 目标本地加密后同步至你自己的 GitHub Secret Gist；内置版本冲突保护、1.2s 自动防抖同步、离线 `.firevault.json` 密文备份及顶栏「隐私」金额模糊遮罩。

## 开启跨设备加密同步（1 分钟）

1. 在 GitHub 生成 **Personal access tokens (classic)**（Fine-grained Token 目前暂不支持 Gist 权限），且**仅勾选 `gist` 单一权限**（切勿勾选 `repo`）。
2. 在网页右上角点击「**云同步**」，首次留空「Gist ID」，填入 Token 与至少 6 位的端到端加密主密码，点击「**加密推送到云端**」即可自动创建私有 Gist（`sg-fire-vault.enc.json`）。
3. 在手机或另一台电脑粘贴相同 Token、32 位 Gist ID 与主密码点击「**从云端拉取解密**」即可完成跨端同步。
4. **隐私建议**：推荐将 GitHub 代码仓库 `srtian/sg-fire-platform` 设为 **Private**（仍支持免费 Vercel 自动部署与 GitHub Actions 日更），并在设置页保持「本机记住主密码」关闭。

## 3 步上线（2 分钟完成）

1. **推送到 GitHub 仓库**：将全部文件（含 `.github/workflows/update-snapshot.yml`）推送至 `main` 分支。
2. **开启 Actions 写入权限**：进入仓库 `Settings → Actions → General → Workflow permissions`，勾选 **Read and write permissions** 并保存。可在 `Actions → Daily ETF Snapshot Refresh` 点击 **Run workflow** 立即手动测试更新。
3. **绑定 Vercel（推荐）或 GitHub Pages**：
   - **Vercel**：登录 [vercel.com](https://vercel.com) → `Add New Project` → 导入仓库 → 直接点 **Deploy**。每日新加坡时间 06:30（工作日）自动刷新 `snapshot.json` 并同步上线。
   - **GitHub Pages**：在仓库 `Settings → Pages` 中将 Source 选为 `Deploy from a branch`，Branch 选 `main` / `/ (root)`。
