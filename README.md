# SG PR 35 岁个人 FIRE 管理平台 v8.2（零成本自动更新部署包）

纯静态前端 + GitHub Actions 每日定时拉取 Yahoo Finance 日线与外汇快照（`snapshot.json`），零服务器费用、免 API Key、无浏览器 CORS 限制，支持一键部署至 **Vercel** 或 **GitHub Pages**。

## 页面结构（v8.2 双引擎正交版）

| 页面 | 用途 |
| --- | --- |
| 本月 | 下一步 3 项待办、宏观信号摘要、G5 进度 KPI（含 4.0w/150w 档位，默认对齐 96.1w 非 SRS + 6.3w SRS + 2.6w CPF）、5 年轨迹对比图、月度净值记账 |
| 计划调仓 | 我的计划摘要（v8.2：地板 2.0 万、均值 4.0 万、软上限 6.0 万）、**核心权益 v8.2 `DualMF_SMA_Lin` 月末驾驶舱（含可选 v8.3 30%底仓切换、IBKR 股数计算器与 100% 全组合实时合并总览）**、季度调仓（±5pp）× ARVA 预算、IPS v8.2 与路线图 |
| 市场 | 实时行情快照、4 项市场状态、8 条宏观决策规则（支持内联更新 CAPE / PPI）、核心 ETF 监控表与点击走势图 |
| 进攻卫星 | **v3.0 正交多因子月末驾驶舱**（QLD `Q_3F` + GDE `G_3Leg` + 动态避险 `DynBond` `CBU0/IB01`），附红绿灯、目标比例预设、IBKR 股数计算器及旧版 v2.0 历史审计归档 |

手机端使用底部 4 项导航；可在浏览器里「添加到主屏幕」，像 App 一样打开。每个页面有独立地址（如 `/#plan`、`/#etfs`、`/#satellite`；旧书签 `/#stress` 会自动跳至 `/#plan`、`/#archive` 会跳至 `/#monthly`）。

## 代码结构

纯静态、无构建步骤：

```
index.html             页面骨架（4 个核心页面 + 同步弹窗）
css/app.css            自定义样式（其余用 Tailwind CDN）
js/data.js             ETF 列表、路线图、宏观基准数据
js/core.js             年金系数、CPF LIFE 现值、滑行路径权重
js/app.js              4 页 UI、季度调仓、ETF 监控、我的计划与导航
js/decide.js           宏观规则仪表盘、慢×快状态识别、持仓记忆
js/core_factor.js      核心权益 v8.2 DualMF_SMA_Lin（含 v8.3 30%底仓开关）与 100% 合并总览
js/satellite_factor.js 进攻卫星 v3.0 正交多因子月末驾驶舱
js/satellite_engine.js 进攻卫星 v2.0 历史归档逐日引擎
js/satellite.js        进攻卫星 v2.0 历史归档 UI
js/sync.js             隐私遮罩、GitHub Gist 端到端加密同步、扫码配对
api/satellite-live.js  Vercel 无依赖 Serverless 实时接口（同时返回 core + satellite 因子）
manifest.webmanifest   添加到主屏幕
```

## 宏观规则与多端同步

- 自动指标：`scripts/fetch_snapshot.py` 每个交易日抓取 10 年期实际/名义利率、5Y5Y 远期通胀预期、10Y−3M/2Y 期限利差（美国财政部公开收益率曲线 CSV）、HYG/IEI 高收益信用压力、USD/CNH、3 年股债相关性（SPY/IEF 周收益）和 1 年金股相关性（VWRA/IGLN），并结合 CAPE 计算超额 CAPE 收益率（ECY），写入 `snapshot.json` 的 `macro`；某项抓取失败时保留上一次的值。
- 月度指标：席勒 CAPE 和中国 PPI 在市场页卡片上点「更新」手动填写（随加密同步保存），超过 60 天显示「待更新」；默认值在 `js/data.js` 的 `MACRO_SEED` / `MACRO_MANUAL`，阈值在 `MACRO_RULE_CFG`。
- 向后兼容同步：`js/sync.js` 保留旧版 `sg_fire_journal_v1` 数据的只读透传，已存在加密 Gist 保险库中的历史字段不会被覆盖清空。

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
