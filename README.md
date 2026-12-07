# SG PR 35 岁个人 FIRE 管理平台 v5.1（零成本自动更新部署包）

纯静态前端 + GitHub Actions 每日定时拉取 Yahoo Finance 日线快照（`snapshot.json`），零服务器费用、免 API Key、无浏览器 CORS 限制，支持一键部署至 **Vercel** 或 **GitHub Pages**。

## 3 步上线（2 分钟完成）

1. **上传到 GitHub 仓库**：新建一个公开或私有仓库，将本压缩包解压后的全部文件（含隐藏目录 `.github/workflows/update-snapshot.yml`）推送至 `main` 分支。
2. **开启 Actions 写入权限**：进入仓库 `Settings → Actions → General → Workflow permissions`，勾选 **Read and write permissions** 并保存。随后可在 `Actions → Daily ETF Snapshot Refresh` 点击 **Run workflow** 立即手动测试一次更新。
3. **绑定 Vercel（推荐）或 GitHub Pages**：
   - **Vercel**：登录 [vercel.com](https://vercel.com) → `Add New Project` → 导入该仓库 → 直接点 **Deploy**（无需配置任何构建命令）。此后每天早上新加坡时间 06:30，GitHub Actions 自动更新 `snapshot.json`，Vercel 自动同步上线。
   - **GitHub Pages**：在仓库 `Settings → Pages` 中将 Source 选为 `Deploy from a branch`，Branch 选 `main` / `/ (root)` 即可获得免费访问网址。
