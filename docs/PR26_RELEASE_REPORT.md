# PR #26 发布候选验收报告（Hackathon 发布评审）

报告时间：2026-12-15（UTC）。本报告只陈述实际运行得到的结果，不包含推测或模拟数据。

## 1. 被测构建

| 项目 | 值 |
|---|---|
| 被测产品构建（RC） | `cb5cb577f97c5b595a8c088421d478f5ac921a9b` |
| 冻结产物 | `backend/dist` 哈希 `ac0ea26f733bec59`，`web/dist` 哈希 `94548850bfa7c374`（逐文件 sha256 排序后再 sha256） |
| 分支 HEAD | RC 之后的提交只改动验收脚本（`web/acceptance/real-backend.spec.ts`）和本报告，产品代码与 RC 完全一致 |
| GitHub CI（RC） | backend 通过（2m28s），check 通过（6m9s） |
| 合并 / 部署 | 未合并、未部署。需要维护者明确批准 |

## 2. 本轮修复

1. **1D 盘中 Net P&L 已实现盈亏时间错位（已确认并修复）。** `cumulativeTradingRealized()` 把已实现盈亏按 UTC 日聚合，时间戳是当日 23:59:59.999。1D 曲线按小时取点，因此中午卖出时，未实现盈亏的变化立即生效，已实现盈亏却要等到当日结束才出现。用维护者的例子复现：旧代码在 12:59 显示 −10，正确值是 +10。现在小时序列使用每笔已实现记账的实际时间；日、周、月、年聚合不变。
2. **空的历史响应不再自动视为"无交易"。** 只有能对每个成交时段都给出收盘价的档案，才能证明"这一小时没有成交"：Kalshi 原生 candlesticks 和 Hyperliquid candles。聚合源（Predexon、Prediction）或采样型历史（Polymarket）返回空，可能只是覆盖缺口。这种任务现在以 `provider_coverage_unverified` 结束，会按退避重试，并且不再作为 carry-forward 的 `archive_checked` 证据，对应价格保持"临时"标记。已检查现有数据库：已有的"已检查"记录都来自 Kalshi 原生和 Hyperliquid，不需要迁移。
3. **Risk → Correlation 丢失已平仓头寸（产品回归，已修复）。** 自 `c02acbd` 的性能优化起，渐进式加载不再读取全组合 attribution，13 个已平仓结果因此失去 market 映射，从相关性选择器中消失。现在通过组合的 instrument catalog 解析这些映射，13 个已平仓头寸全部恢复。
4. **验收脚本跟进当前产品。** Hyperliquid 标题、单一报告货币、按后端结果收窄的结算卡、Replay 删除、Lab 选择器、TWR 读取竞态、行情短暂中断后的自动恢复。

方法论文档 `docs/METHODOLOGY.md` 已同步更新。新增测试：
- 小时 Net P&L 路由测试：跨 UTC 午夜的 trailing 24h、部分平仓与全部平仓、同一小时多笔记账、端点与标题一致。
- `cumulativeTradingRealized` 单元测试 3 个：实际时间戳、换算缺失、无序列。
- 恢复语义测试：聚合源空响应不计为检查；原生档案计为检查。
- `portfolioInstrumentMarkets` 单元测试。

## 3. 检查结果（RC 树）

| 检查 | 结果 |
|---|---|
| 后端 PGlite | 430 / 430 |
| 后端 PostgreSQL | 430 / 430 |
| 后端 lint | 0 错误（仅既有警告） |
| Web `npm run check`（lint、设计检查、单元测试、构建） | 通过，461 个单元测试 |
| design-lint | 0 错误（2 个既有警告） |
| e2e | 175 / 175 |
| 36 个真实后端用户旅程 | **36 / 36 通过**：26 个真实数据、8 个确定性、2 个故障注入；0 不可用、0 阻塞 |
| 响应式宽度矩阵（1920 / 1440 / 1280 / 1024 / 768 / 390） | 180 个页面×宽度视图，0 问题 |

## 4. 核心功能验收矩阵（真实后端，Sample 组合）

| 功能 | 结果 | 证据 |
|---|---|---|
| Overview | 通过 | 旅程 4：首屏金额等于后端完整估值（精确到分）；211 条记录分页，所有 instrument 都有名称 |
| Analytics：Performance、Trading Statistics | 通过 | 旅程 9、10：TWR 等于后端 reporting-performance；Cohort 矩阵 |
| Calendars | 通过 | 旅程 9、36：已实现与 Net 日历 |
| Composition、Attribution | 通过 | 旅程 8、9 |
| Risk、Portfolio Overlap | 通过 | 旅程 12、34：事件集中度等于后端 USD 计算 |
| Correlation | 通过 | 旅程 35：持仓 HL 结果 × 已平仓 Polymarket 结果，39 个小时配对变化，系数在 (−0.8, −0.7) 之间 |
| Scenario Lab：Build、Analyze、Compare | 通过 | 旅程 20–23（含转换为 Paper Portfolio） |
| Historical Replay | 通过 | 旅程 24、25 |
| CoinGecko Benchmark | 通过 | 第 5 节 |
| 平台范围（All 及 4 个平台） | 通过 | 旅程 32 |
| 报告货币（USD、EUR、USDC 等） | 通过 | 旅程 31 至 34，以及基准测试的 USD、EUR、USDC |
| 故障与无合成回退 | 通过 | 旅程 29、30（故障注入） |

## 5. CoinGecko 基准（真实请求，经由 RC 后端）

12 / 12 检查通过：
- 无查询建议 8 项；搜索 bitcoin 首项为 bitcoin；超长查询 422。
- 1M 和 6M × USD、EUR、USDC 比较，均返回 200，并带有 "Data provided by CoinGecko" 署名；USDC 采用逐点 USD→USDC 换算。
- 未上市 id 标记为 `listed:false`，其余资产照常比较；超过 4 个资产返回 422；未来区间返回 422。

6M（USD）：组合 TWR +0.26%，Bitcoin −31.10%，Ethereum −22.52%，各 184 / 184 个观测点，单次请求 1.4–1.8 s。

## 6. 财务对账

**固定快照（4142，RC 构建，截止 2026-12-08 18:52:12Z）**
- 3M：已实现 +7.3166 + 未实现变动 +0.6145 = **Net +7.9311 USD**，与 METHODOLOGY 中的 worked example 一致。
- 6M：Net +37.32，已实现 +35.78，与 Sample 参考值一致。
- 两者都没有空点，曲线末点等于标题数字。

**当前时钟（4160，RC 构建，实时追踪）**
- 1D / 1M / 6M：Net 分别为 −2.84 / −11.29 / +10.34 USD。
- 空点 0；末点等于标题；带 carried 标记的点有提供方说明。

**多年组合（§7，经公开 HTTP 导入）**
- 规模：约 3 年（2024-01 至 2026-12），120 个 instrument，451 笔成交，4 个账户（Kalshi USD、Polymarket USDC、Polymarket PUSD、Hyperliquid USDC），记录明确标为假设数据。
- **18 / 18 检查通过**：各账户现金和终身已实现盈亏与独立计算一致；各资产 2024、2025、2026 年度已实现盈亏一致。
- 查询耗时：3 年 position episodes 1.8 s；performance 1.7–2.9 s。
- 1M 已实现显示为不可用而不是 0：窗口内没有已实现记账，且声明的历史覆盖只到 12-14、早于截止时间。这是"缺失不是零"规则的正确结果。

## 7. 盘中 P&L 正确性

- 维护者示例（成本 $40、期初市值 $50、中午以 $60 卖出）：修复后 12:00 那个小时的 Net = **+10**。旧行为（−10）已在测试中复现，修复后测试通过。
- 已覆盖：全部平仓、部分平仓、同一小时两笔记账、期间内结算、跨 UTC 午夜的 trailing 24h、小时曲线末点与标题对账。日、周、月、年聚合结果不变（单元测试断言）。

## 8. 持续追踪与自动恢复（实际运行证据）

所有运行都在 hosted_demo 配置下进行，追踪进程独立于浏览器运行。**人工干预次数：每次运行内均为 0。**运行之间的重启只发生在切换到新 RC 时。

| 运行 | 构建 | 时长 | 样本 | 就绪 | 32 / 32 估值 | 完整估值 | 空 P&L 点 | HTTP 错误 |
|---|---|---|---|---|---|---|---|---|
| soak-prelim | RC 冻结前 | 10.1 h | 122 | 122 / 122 | 是 | 是 | 0 | 0 |
| rc-d4375c3 | d4375c3 | 0.6 h | 20 | 20 / 20 | 是 | 是 | 0 | 0 |
| rc-63239cb | 63239cb | 3.7 h | 110 | 110 / 110 | 是 | 是 | 0 | 0 |
| rc-8de9039 | 8de9039 | 1.1 h | 34 | 34 / 34 | 是 | 是 | 0 | 0 |
| **rc-cb5cb57（最终，仍在运行）** | **cb5cb57** | **≈1.0 h（截至报告时）** | 30 | 全部 ready | 是 | 是 | 0 | 0 |

**累计约 16.5 小时真实无人值守运行，但单一构建上尚未满 24 小时。**完整 24 小时运行仍是 Beta 发布前提，不是本次 Hackathon 合并的前提。

**报价新鲜度**（各运行中每个平台单次观测的最大报价年龄）：
- Hyperliquid ≤ 113 s；Kalshi ≤ 242 s；Polymarket ≤ 244 s；Jupiter ≤ 615 s（仅一次）。
- 有效报价 / 开放市场：Kalshi、Polymarket、Hyperliquid 始终 100%；Jupiter 最低 89%（限流期间）。

**FX：**
- ECB、Kraken USDC、CoinGecko PUSD 和 JUPUSD 的连续失败次数始终为 0。
- 最终构建运行中 USDC 参考年龄 ≤ 63 min，PUSD、JUPUSD ≤ 19 min；ECB 按发布日计。

**实际提供方故障：**
- Jupiter 间歇性限流（`rate_limited`），会自动重试；
- Hyperliquid 结果 59647（"BTC touches 50,000"）自 12-14 09:59Z 起不再出现在 Hyperliquid 的 `outcomeMeta` 中（已用公开 API 核实）。系统把它记为 `lifecycle_unverified`，其历史恢复任务持续失败并按退避重试，不会伪造数据。

**自动恢复：**
- 最终构建运行期间，运行时自行完成 6 个小时缺口任务；其中 1 个由原生档案判定为"该小时无收盘价"。
- soak 库累计（跨全部 RC 运行）：fx_daily 完成 60 个；market_daily 完成 34 个、20 个以 `provider_history_incomplete` 结束（不伪造）；Jupiter 无历史档案，14 个日缺口标记为 unsupported；market_hourly 完成 29 个，其中 12 个由原生档案确认无收盘价。
- 租约过期 0；数据库增长约 0.9 MB/h。

**旅程 4 的真实事件：**
- 验收后端与 soak 共用同一个 Jupiter key，限流导致一个报价短暂过期。
- 在之前的一次运行中，页面如实显示“1 个持仓没有当前报价”和已知小计，没有给出完整估值。
- 随后追踪进程自动恢复到 ready，页面完整估值与后端一致。最终 36 旅程运行中旅程 4 没有遇到中断（完整估值 4,017.89 USD）。

## 9. 部署就绪性与必需配置

产品可以按 `hosted_demo` 配置部署公开只读 Sample。必需配置如下（只列名称，不含值）：

- **运行时：** `DEPLOYMENT_PROFILE=hosted_demo`、`AUTH_MODE=public_demo`、`PUBLIC_DEMO_PRINCIPAL_ID`、`DATABASE_URL`（TLS：`DB_SSL`、`DB_SSL_CA_PEM`）、`OPERATIONS_TOKEN`（保护 `/opsz/tracking`）、`CORS_ORIGINS`、`WEB_DIST_PATH`、`MARKET_TRACKING_RETENTION_DAYS`、`FX_REFERENCE_RETENTION_DAYS`、`PUBLIC_DEMO_CAPTURED_VALUATION=NO`（实时时钟）。
- **追踪与行情：** `HOSTED_MARKET_TRACKING_AUTHORIZED`、`HOSTED_KALSHI_MARKET_DATA_AUTHORIZED`（`KALSHI_ENVIRONMENT=production`）、`HOSTED_POLYMARKET_MARKET_DATA_AUTHORIZED`、`HOSTED_HYPERLIQUID_MARKET_DATA_AUTHORIZED`、`HOSTED_JUPITER_POLYMARKET_AUTHORIZED` 加 `HOSTED_JUPITER_KALSHI_AUTHORIZED`（需要 `JUPITER_API_KEY`）。
- **FX 与基准：** `HOSTED_ECB_FX_AUTHORIZED`、`HOSTED_KRAKEN_USDC_FX_AUTHORIZED`、`HOSTED_COINGECKO_PUSD_FX_AUTHORIZED`、`HOSTED_COINGECKO_JUPUSD_FX_AUTHORIZED`、`HOSTED_FX_ARCHIVE_AUTHORIZED`、`HOSTED_COINGECKO_BENCHMARK_AUTHORIZED`（需要 `COINGEKCO_API_KEY`，变量名就是这个拼写）。
- **Scenario Lab 的 Polymarket / Kalshi 市场文本搜索：** 需要另外设置 `HOSTED_PREDEXON_{POLYMARKET,KALSHI}_MARKET_DATA_AUTHORIZED`（配合 `PREDEXON_API_KEY`），或 `HOSTED_PREDICTION_{POLYMARKET,KALSHI}_MARKET_DATA_AUTHORIZED`（配合 `PREDICTION_COM_API_KEY`）。当前 soak 的 hosted 配置没有开启这两组开关，搜索结果会显示 `provider_disabled`；从持仓添加市场不受影响。**部署前请确认是否开启。**
- 不启用 World API，不使用已废弃的 DFlow Kalshi API。

## 10. 剩余事项与分级

**Hackathon 提交阻塞项：无。**部署时需确认第 9 节的市场搜索开关，这是配置决定，不需要改代码。

**生产 Beta 阻塞项：**
1. 在单一最终构建上完成 ≥24 h 无人值守运行（当前约 1 h，累计约 16.5 h）。
2. PR #24 的生产账户接入，以及连接账户的端到端财务验收。
3. 同一个 Jupiter key 的限流余量：生产只应运行一个追踪实例，必要时提升配额。

**非阻塞改进：**
1. 全组合联合结算范围：Hyperliquid 下架 59647 后，它所在的约束组（50k、55k、70k）无法精确枚举，结算卡因此收窄并给出说明。下行阶梯和逐事件结算仍然可用。可以改进为在不影响精确性时剪除未持有的末端节点。
2. Jupiter 目录文本搜索只匹配结果级标题，不匹配事件标题；浏览和从持仓添加都正常。
3. 目录搜索的分类筛选里，对提供方未给出分类的市场会出现 "Uncategorized" 选项（既有行为，Sample 持仓都已分类）。
4. 平台范围的 Overview 和 Activity 明细使用原生资产金额（已标注）。

## 11. 证据索引

本地路径：`~/.scevia-pi-pg/`（不提交，含运行数据）。

| 证据 | 位置 |
|---|---|
| RC 构建信息 | `rc-cb5cb57/BUILD.txt` |
| 36 旅程报告与日志 | `evidence/rc-cb5cb57/report.jsonl`、`summary.json`、`journeys.log` |
| 宽度矩阵 | `evidence/rc-cb5cb57/widths.jsonl`（截图在 `web/acceptance/screens/`，不提交） |
| CoinGecko 基准 | `evidence/rc-cb5cb57/benchmarks.json` |
| 多年组合 | `evidence/rc-cb5cb57/multiyear.json`；生成器 `acceptance/multiyear.mjs`（种子 20240101） |
| Soak 样本 | `soak-prelim/`、`soak-rc-d4375c3/`、`soak-rc-63239cb/`、`soak-rc-8de9039/`、`soak-rc/`（最终构建，仍在记录） |
| Soak 汇总脚本 | `acceptance/soak-summary.py`、`acceptance/soak-health.py` |
| Sample 参考值（§17） | `evidence/sample-references-63239cb.txt` |

## 12. 本地预览（供维护者审阅）

- 验收前端：http://localhost:5185（指向 RC 后端 3088）
- 实时追踪 hosted 运行时：http://127.0.0.1:4160
- 固定快照运行时：http://127.0.0.1:4142
