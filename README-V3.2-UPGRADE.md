# Gate Quant Desk V3.2 修复包

本包提供：
- `server.js`：后端模拟账务修复，默认本金 1,000 USDT；开/平仓手续费、资金费和净盈亏分开记录；并发拉取 K 线；重启后默认停止。
- `lib/gate.js`：Gate 公共行情缓存和资金费率结算字段。
- `.env.example`：1000 USDT 和成本参数模板。
- `scripts/apply-v3-patches.mjs`：自动修补现有前端 `app.js`，包含行情本地缓存、缩短 K 线加载量、降低轮询频率、交易记录费用拆分、手机底部固定页签和横向明细滚动。
- `.github/workflows/apply-v3-patches.yml`：从 GitHub Actions 手动运行前端补丁。

## iPhone 上传方式

把压缩包解压后，将文件按原路径上传到仓库：
- 根目录：`server.js`、`.env.example`
- `lib/`：覆盖 `gate.js`
- `scripts/`：上传 `apply-v3-patches.mjs`
- `.github/workflows/`：上传 `apply-v3-patches.yml`

不要把真实 `CONTROL_TOKEN` 写进 GitHub。

## 运行前端补丁

上传完成后，在 GitHub 仓库：
1. 打开 Actions。
2. 选择 `Apply V3.2 mobile and accounting fixes`。
3. 点击 `Run workflow`。
4. 等待任务完成，再检查 `app.js` 是否产生新的提交。

若补丁因代码版本不匹配而失败，工作流会停止，不会强行覆盖文件。

## 重要说明

- 这次补丁优化现有前端的 Gate 行情请求缓存和刷新频率。K 线继续使用项目现有 Lightweight Charts 交互图表，保留拖动、缩放和十字光标功能。
- 前端当前仍使用浏览器本地模拟账户；本包没有宣称已完成手机前端到 Railway 云端引擎的 API 接线。该连接需要后续单独完成并测试。
- `INITIAL_CAPITAL=1000` 会用于新建后端模拟账户；只有无任何交易的旧默认 10000 USDT 空白账户才会自动迁移。已有交易历史的账户不会被自动清空或改写。
- 资金费按 Gate 返回的下一次结算时间和费率模拟入账；若行情接口未返回下一结算时间，则使用 8 小时默认间隔。它是模拟估算，不等同于交易所真实账单。
- 本项目仍然只做公开行情和模拟交易，不包含真实下单接口。
