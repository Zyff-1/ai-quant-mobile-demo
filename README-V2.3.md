# Quant Desk V2.3 — Gate 风格交互行情图与策略诊断

本升级包适用于仓库 `Zyff-1/ai-quant-mobile-demo`，需要将 ZIP 中的 `app.js` 覆盖上传到 GitHub 仓库根目录。

## 本次更新
- 使用 TradingView Lightweight Charts 交互式蜡烛图：支持拖动浏览历史、滚轮/双指缩放、十字光标、点击 K 线查看开高低收、时间和成交量。
- 双击图表恢复显示全部 K 线。
- 增加策略状态和信号诊断：显示策略是否启动、最近已收盘 K 线时间、RSI，以及当前未触发信号的大致原因。
- 加载最多 500 根历史 K 线，供图表浏览和策略分析。

## 上传步骤
1. 解压 ZIP。
2. 打开 https://github.com/Zyff-1/ai-quant-mobile-demo
3. Add file → Upload files。
4. 仅上传并覆盖 `app.js`。
5. Commit changes，等待 GitHub Pages 更新。
6. 刷新网页；如仍显示旧版，可在浏览器中强制刷新或清除该站点缓存。

## 为什么可能没有交易
- 自动策略必须点击“启动自动策略”；只打开行情页不会自动下单。
- 当前策略是 EMA(9/21) 交叉 + RSI 过滤，不是每根 K 线都开仓。
- 策略只在已收盘 K 线上确认信号。
- 余额、单币种资金上限、保证金等限制也可能阻止开仓。
- 这版增加诊断文字，但仍然是本地浏览器模拟交易，不会发送 Gate 实盘订单。

## 图表依赖
交互式图表使用 TradingView Lightweight Charts 4.2.2，运行时从 unpkg 或 jsDelivr CDN 加载，需要设备网络可访问其中至少一个 CDN。若两个 CDN 均不可访问，图表会显示加载失败提示。

## 风险与限制
GitHub Pages 不是后台常驻服务。网页关闭、切换到后台被 iOS 休眠后，策略定时器可能暂停；自动策略不是 24 小时云端机器人。设置和模拟账户仍保存在当前浏览器 localStorage，不会跨设备同步。
