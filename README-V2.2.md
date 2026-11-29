# Quant Desk · Gate 合约模拟交易 V2.2

这是原仓库 `Zyff-1/ai-quant-mobile-demo` 的 V2.2 升级包。部署于 GitHub Pages，读取 Gate 公共 USDT 永续行情，不需要 API Key，不会发送真实订单。

## 上传方式
1. 解压 ZIP。
2. 打开 https://github.com/Zyff-1/ai-quant-mobile-demo
3. 进入仓库根目录，点击 Add file → Upload files。
4. 上传并覆盖 `app.js`；同时上传本说明文件 `README-V2.2.md`（可选）。
5. 点击 Commit changes，等待 GitHub Pages 部署完成。
6. 重新打开 https://zyff-1.github.io/ai-quant-mobile-demo/

本包只替换 `app.js`，原仓库的 `index.html`、`styles.css` 等文件继续沿用。资金配置输入框与手机底部固定页签由新脚本自动创建。

## V2.2 更新
- 保存当前币种、K线周期、功能页签、做多/做空方向及策略/手动下单参数。
- 每个币种独立设置保证金占用上限，默认 2,000 USDT，可自行修改；自动策略和手动模拟下单均受限。
- 手机端功能页签固定在底部，并适配 iPhone 安全区域。
- 多币种持仓分别使用各自合约行情计算浮动盈亏与止盈止损。
- 回测初始资金改为当前币种配置额度，并显示对应初始资金。

## 数据与风险说明
- 设置与模拟账户保存在当前浏览器 localStorage；不会自动同步到其他设备。清除网站数据可能导致记录丢失。
- 自动策略仅在网页保持打开且浏览器未休眠时运行；GitHub Pages 不提供后台常驻运行。
- 回测为简化模型，不完整模拟资金费率、强平、盘口冲击和部分成交。
- 所有订单均为浏览器本地模拟，不会发送 Gate 实盘订单。
