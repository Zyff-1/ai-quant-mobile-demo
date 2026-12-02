# Gate 自动模拟交易引擎 V3（后端补丁）

这是给现有 `ai-quant-mobile-demo` 增加的云端模拟交易后端，不替换原有前端。它只调用 Gate 公共行情接口，不包含真实下单接口或 Gate API 密钥。

## 当前实现
- Gate USDT 永续合约公开行情扫描，按 24h 成交额筛选前 12 个标的。
- 5m K 线规则评分（EMA、RSI、ATR、短线动量、资金费率过滤）。这是可解释规则策略，不是机器学习预测模型。
- 自动模拟开仓、止盈止损、反向信号平仓；计入配置的手续费与滑点。
- JSON 文件持久化账户、持仓、成交和运行状态，适配 Railway Volume。
- 控制 API 通过 `CONTROL_TOKEN` Bearer Token 保护。
- 服务重启后默认停止，必须从手机控制端再次启动。

## Railway 部署
1. 在 GitHub 仓库新增这些文件（保留现有 `index.html`、`app.js`、`styles.css`）。
2. Railway 新建 Project → Deploy from GitHub Repo，选择仓库。
3. 添加 Volume，挂载路径设为 `/data`。
4. 设置环境变量：
   - `CONTROL_TOKEN`：生成一个足够长的随机字符串
   - `DATA_DIR=/data`
   - `POLL_SECONDS=60`
5. 部署后打开服务域名 `/health`，看到 `{"ok":true,...}` 表示后端存活。

## API
- `GET /health`
- `GET /api/status`
- `GET /api/markets`
- `GET /api/positions`
- `GET /api/trades`
- `POST /api/control/start`（需 `Authorization: Bearer <CONTROL_TOKEN>`）
- `POST /api/control/stop`（需 token）
- `POST /api/control/reset`（需 token，且必须先停止）

## 重要限制（当前补丁阶段）
- 这是后端引擎骨架，不代表现有 iPhone 前端已经接入。前端控制面板需要下一步接入服务地址和 token，才可从手机启动/停止并查看云端账户。
- 当前交易策略为透明规则评分，不应宣传为能预测行情的 AI。
- 当前示例风险参数固定为：每笔风险预算 0.5% 权益、最多 3 个持仓、每日亏损 3% 熔断、模拟杠杆 2 倍。下一阶段应把风险状态/净值计算和资金费率结算补齐并做回测验证。
- 当前止盈/止损基于标记价轮询触发，不等同交易所条件单；未模拟盘口深度、部分成交、强平和真实历史资金费率。
- 不要把 `CONTROL_TOKEN` 写进 GitHub 文件或前端源码。只放在 Railway 环境变量及受信任的手机控制端配置中。
- 不接入真实订单。不要添加 Gate 私有 API 下单权限。
