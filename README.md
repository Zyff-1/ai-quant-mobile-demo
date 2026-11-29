# Quant Desk · Gate 合约模拟交易 V2

这是一个可直接部署到 **GitHub Pages** 的静态网页项目。默认使用 Gate 公共 USDT 永续合约行情，不需要 API Key，不会向 Gate 发送真实订单。

## 功能

- Gate 公开行情：BTC、ETH、SOL、XRP、DOGE、BNB、ADA、LINK、LTC、BCH、DOT、AVAX、TRX 等 USDT 永续合约可选
- 最新价、24 小时涨跌、标记价、指数价、资金费率、成交额
- 1m / 5m / 15m / 1h / 4h K 线与盘口深度
- 手动模拟开多、开空、平仓
- EMA(9/21) 趋势交叉 + RSI(14) 过滤自动策略
- 策略止盈、止损、杠杆与单笔保证金设置
- 基于当前加载历史 K 线的简易回测
- 模拟权益、未实现盈亏、已实现盈亏、成交历史、CSV 导出
- 本地浏览器 localStorage 保存模拟账户
- 功能按「行情总览 / 自动策略 / 历史回测 / 模拟交易」四个页签分开展示

## GitHub Pages 部署

1. 解压本项目 ZIP。
2. 打开仓库：<https://github.com/Zyff-1/ai-quant-mobile-demo>
3. 点击 **Add file → Upload files**。
4. 把解压后的 `index.html`、`styles.css`、`app.js`、`README.md`、`.nojekyll` 上传到仓库根目录（不是把 ZIP 文件本身上传）。
5. 在页面底部点击 **Commit changes**。
6. 打开 GitHub 仓库 **Settings → Pages**，确认 Source 为 `Deploy from a branch`，Branch 为 `main`，Folder 为 `/(root)`。
7. 等待部署完成后访问：<https://zyff-1.github.io/ai-quant-mobile-demo/>

## 重要说明

- 网页使用 Gate API v4 的公开行情端点：`/futures/usdt/tickers`、`/futures/usdt/candlesticks`、`/futures/usdt/order_book`。
- 交易全部在浏览器本地模拟；不含真实下单、API Key、自动实盘或服务器后台。
- 自动策略只有在页面保持打开且浏览器未休眠时运行；GitHub Pages 本身不会在后台运行机器人。
- 本地模拟账户数据保存在当前浏览器设备，不会自动同步到其他设备。
- 回测是简化模型，使用下一根 K 线开盘价模拟成交，估算手续费和滑点；未完整模拟资金费率、盘口冲击、强平、部分成交等。
- 公开 API 的访问频率、浏览器网络环境或跨域策略变化可能影响行情显示；失败时可稍后刷新。
- 仅用于学习和模拟，不构成投资建议。

## 策略规则

- EMA(9) 上穿 EMA(21)，且 RSI(14) < 70：做多信号
- EMA(9) 下穿 EMA(21)，且 RSI(14) > 30：做空信号
- 反向信号平掉当前合约的反向仓位，再按设置尝试开仓
- 策略轮询约每 15 秒检查一次；只在检测到新的已完成 K 线时处理信号
- 止盈止损根据标记价/最新价检查，为模拟触发，不等同交易所条件单

## 文件结构

```text
.
├── index.html
├── styles.css
├── app.js
├── README.md
└── .nojekyll
```


## V2.1 界面更新
- 顶部增加 USDT 永续合约下拉选择，预设 BTC、ETH、SOL、XRP、DOGE、BNB、ADA、LINK、LTC、BCH、DOT、AVAX、TRX。
- 增加「行情总览 / 自动策略 / 历史回测 / 模拟交易」四个功能页签，按功能独立显示。
- 优化手机端页签与合约选择器布局。
- 切换合约会刷新当前行情与 K 线；已有模拟持仓保留其原合约信息。

说明：本项目仍为浏览器端模拟交易工具，不会向 Gate 发送真实订单。自动策略仅在网页保持运行且浏览器未休眠时执行。
