# SG PR 35 岁个人 FIRE 管理平台 v7.2（零成本自动更新部署包）

纯静态前端 + GitHub Actions 每日定时拉取 Yahoo Finance 日线与外汇快照（`snapshot.json`），零服务器费用、免 API Key、无浏览器 CORS 限制，支持一键部署至 **Vercel** 或 **GitHub Pages**。

## 页面结构（v7.2）

| 页面 | 用途 |
| --- | --- |
| 本月 | G5 进度、月度记账、路线图里最靠前的 3 件待办、宏观信号与待复盘提醒 |
| 我的计划 | 当前执行的方案（v7.2：ARVA 两层支出，地板 2.5 万、上限 7 万，AVGS 占股 40%）、滑行路径、季度调仓与 ARVA 预算、IPS 条款、全周期路线图 |
| 压力测试 | 浏览器端蒙特卡洛沙盘、入籍情景 × v7.0/v7.1/v7.2 矩阵、支出规则对比；可「保存为我的计划」 |
| 市场 | 宏观决策仪表盘（8 条事先写好的规则 + 慢×快双维状态 + 对计划的影响）、决策日志、ETF 趋势、熔断状态、USD/SGD |
| 研究档案 | v5.1 / v6.0 / v7.0 三代对比与审校记录 |

手机端使用底部导航；可在浏览器里「添加到主屏幕」，像 App 一样打开。每个页面有独立地址（如 `/#plan`、`/#stress`）。

## 代码结构

纯静态、无构建步骤：

```
index.html            页面骨架
css/app.css           自定义样式（其余用 Tailwind CDN）
js/data.js            策略、ETF 列表、路线图、宏观数据
js/core.js            年金系数、CPF LIFE 现值、滑行路径权重
js/engine.js          蒙特卡洛引擎 simulateSandbox()（纯函数，可在 Node 里离线跑）
js/app.js             各页面 UI、我的计划、导航
js/decide.js          宏观规则仪表盘、宏观校准、决策日志、持仓记忆
js/sync.js            隐私遮罩、GitHub Gist 端到端加密同步、扫码配对
manifest.webmanifest  添加到主屏幕
```

## 宏观规则与决策日志

- 自动指标：`scripts/fetch_snapshot.py` 每个交易日抓取 10 年期实际/名义利率、5Y5Y 远期通胀预期、10Y−3M/2Y 期限利差（美国财政部公开收益率曲线 CSV）、HYG/IEI 高收益信用压力、USD/CNH、3 年股债相关性（SPY/IEF 周收益）和 1 年金股相关性（VWRA/IGLN），并结合 CAPE 计算超额 CAPE 收益率（ECY），写入 `snapshot.json` 的 `macro`；某项抓取失败时保留上一次的值。
- 月度指标：席勒 CAPE 和中国 PPI 在市场页卡片上点「更新」手动填写（随加密同步保存），超过 60 天显示「待更新」；默认值在 `js/data.js` 的 `MACRO_SEED` / `MACRO_MANUAL`。阈值在 `MACRO_RULE_CFG`，与 IPS 第 6 条一致。
- 宏观校准：CAPE 每高于 25 一点，核心股预期回报少 0.1pp（最多 2pp）；10 年实际利率比模型隐含的 1.8% 高多少，美债就多多少（−1 到 +1.5pp）。压力测试页可勾选「按当前宏观校准回报」。
- 决策日志与再平衡持仓随加密同步一起保存到 Gist。

离线跑引擎：把 `js/core.js` 和 `js/engine.js` 的源码拼接后执行，调用 `initSandboxEngine()` 再调用 `simulateSandbox({ wKey: 'Stagfl_Dual', floor: 25000, cap: 70000 })`。

## 开启跨设备加密同步（1 分钟）

1. 在 GitHub 生成 **Personal access tokens (classic)**（Fine-grained Token 目前暂不支持 Gist 权限），且**仅勾选 `gist` 单一权限**（切勿勾选 `repo`）。
2. 在网页右上角点击「**云同步**」，首次留空「Gist ID」，填入 Token 与至少 6 位的端到端加密主密码，点击「**加密推送到云端**」即可自动创建私有 Gist（`sg-fire-vault.enc.json`）。
3. **添加新设备**：在已连接的设备上点「云同步 → 生成配对码」，用手机相机扫码打开，输入主密码即可接入（配对链接里的 Token 和 Gist ID 已用主密码加密，只存在网址 `#` 之后，不会发给服务器）。也可以照旧手动粘贴 Token、Gist ID 和主密码。之后在未记住主密码的设备上打开网页，顶部会出现「输入主密码解锁」条。
4. **隐私建议**：推荐将 GitHub 代码仓库 `srtian/sg-fire-platform` 设为 **Private**（仍支持免费 Vercel 自动部署与 GitHub Actions 日更），并在设置页保持「本机记住主密码」关闭。

## 3 步上线（2 分钟完成）

1. **推送到 GitHub 仓库**：将全部文件（含 `.github/workflows/update-snapshot.yml`）推送至 `main` 分支。
2. **开启 Actions 写入权限**：进入仓库 `Settings → Actions → General → Workflow permissions`，勾选 **Read and write permissions** 并保存。可在 `Actions → Daily ETF Snapshot Refresh` 点击 **Run workflow** 立即手动测试更新。
3. **绑定 Vercel（推荐）或 GitHub Pages**：
   - **Vercel**：登录 [vercel.com](https://vercel.com) → `Add New Project` → 导入仓库 → 直接点 **Deploy**。每日新加坡时间 06:30（工作日）自动刷新 `snapshot.json` 并同步上线。
   - **GitHub Pages**：在仓库 `Settings → Pages` 中将 Source 选为 `Deploy from a branch`，Branch 选 `main` / `/ (root)`。

## 进攻卫星 tab（v2.0 · QLD + GDE 均衡双杠杆）

- 页面与引擎：`js/satellite_engine.js` + `js/satellite.js`（纯前端引擎，首次打开该 tab 才加载 `data/satellite_v2.json`），与研究/审计脚本 `scripts/build_satellite_data.py` 逐日数学及状态机完全对齐（零依赖 Python 3.12 stdlib）。
- 每日自动更新与实时刷新：
  - GitHub Actions（`.github/workflows/update-snapshot.yml`）每日自动运行 `scripts/fetch_snapshot.py` 和 `scripts/build_satellite_data.py`，同步更新 `snapshot.json` 与 `data/satellite_v2.json`。
  - 部署至 Vercel 时，点击页面「刷新实时行情」会请求无依赖 Serverless 函数 `/api/satellite-live`（`api/satellite-live.js`）拉取最新 Yahoo Finance 美股结算价、USD/SGD 与纽约联储官方 EFFR；离线或静态托管自动降级读取 `snapshot.json`。
- 审计与执行特性：48 候选 + 幽灵边界全正交网格、零 λ 两阶段高原筛选、Occam 0.08 简约决胜、Gate 1–4 决策树、EFFR-50bp 同源 / SGOV 5 日 / 0% 现金三轨对比、先卖后买 + 0.50% 安全垫 + `CARRYOVER_LOCK`、总账户 `S/A > 20% → 18%` 物理划出与 20 日冷却期、新加坡早晨（08:00–12:00 SGT）挂 IBKR Adaptive (Patient) Limit + GAT 10:00 ET。
- 持仓、灰度进度与报价均已接入 `js/sync.js` 端到端加密云同步（`sg_fire_satellite_v2`），并支持全局隐私遮罩。
