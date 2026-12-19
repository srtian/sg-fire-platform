// Data store: strategies, ETF list, roadmap, macro coordinates
// Classic script (no modules/build step): top-level declarations are shared across js/*.js in load order.

// ==================== 1. CANONICAL DATA STORE ====================
// Accumulation trajectory: 3.6% = median (geometric) real return of the 70%-equity build mix under the
// engine's own asset assumptions; 4.35% = its arithmetic mean (an optimistic band, not the median).
const TRAJ_MEDIAN_RATE = 0.036;
const TRAJ_ARITH_RATE = 0.0435;

let LIVE_USDSGD = 1.2931;
let FX_SPARK = [1.2816, 1.2838, 1.2868, 1.2878, 1.289, 1.2886, 1.2893, 1.2916, 1.2895, 1.2911, 1.2894, 1.29, 1.2902, 1.2904, 1.2902, 1.293, 1.2938, 1.2941, 1.2959, 1.2931];
let VIX_SPARK = [19.46, 17.49, 18.7, 19.3, 22.91, 25.46, 24.56, 28.44, 35.89, 26.62, 26.36, 28.29, 26.8, 23.81, 21.96, 19.26, 18.38, 18.46, 21.67, 23.26];

const ETF_LIST = [
  {
    ticker: 'VWRA.L', code: 'LSE: VWRA', name: '全球股票核心 (FTSE All-World)', cat: 'offshore_eq',
    channel: 'IBKR SG (LSE)', ter: '0.14%', ccy: '$', price: 183.00, chg1d: -0.89, r1m: -1.76, r1y: 8.64,
    hi52: 195.82, lo52: 162.40, dd: -6.55, ma50: 187.90, ma200: 185.38, vol20: 25.4, rsi: 45.5,
    tax: '爱尔兰 Acc · 15% WHT · 0% 遗产税',
    note: '2026.07 已降至 0.14%，AUM $873 亿。同时作为 v7.0 15% 熊市熔断监控锚（当前回撤 -6.55%）。',
    spark: [172.22,173.78,172.7,175.64,171.56,166.46,167.08,180.08,182.6,183.48,190.56,190.88,188.9,189.64,184.76,194.78,194.06,192.12,191.92,192.5,189.66,186.28,180.94,184.64,183.0]
  },
  {
    ticker: 'WEBN.DE', code: 'XETRA: WEBN', name: '全球股票极致降费版 (Prime ACW)', cat: 'offshore_eq',
    channel: 'IBKR SG (XETRA)', ter: '0.07%', ccy: '€', price: 13.01, chg1d: -1.14, r1m: 1.61, r1y: 16.35,
    hi52: 13.39, lo52: 10.85, dd: -2.82, ma50: 13.03, ma200: 12.49, vol20: 27.9, rsi: 49.6,
    tax: '爱尔兰 Acc · 15% WHT · 0% 遗产税',
    note: '比 VWRA 再省 7 bps/年，最低佣金 €1.25；欧元计价站稳 200 日线，近 1 年稳健上涨 +16.35%。',
    spark: [11.5,11.43,11.44,11.46,11.43,11.04,11.4,11.85,12.2,12.47,12.52,12.76,12.79,12.6,12.56,13.02,12.99,12.87,13.1,13.33,13.05,12.79,12.28,13.01]
  },
  {
    ticker: 'AVGS.L', code: 'LSE: AVGS', name: '全球小盘价值 (Avantis SCV)', cat: 'offshore_eq',
    channel: 'IBKR SG (LSE)', ter: '0.39%', ccy: '$', price: 27.65, chg1d: 0.27, r1m: -3.69, r1y: 16.79,
    hi52: 29.86, lo52: 23.67, dd: -7.43, ma50: 28.20, ma200: 27.97, vol20: 16.3, rsi: 40.3,
    tax: '爱尔兰 Acc · 15% WHT · 0% 遗产税',
    note: '占股票块 30%（v7.0 35 岁占总池 15%→50 岁 19.5%），自带盈利能力筛选；流动性盘口偏宽务必限价单。',
    spark: [24.56,25.62,25.93,26.86,25.98,24.9,25.87,27.47,27.74,27.33,27.97,28.49,28.54,28.62,28.65,29.57,29.52,29.17,28.42,28.02,28.39,28.7,27.38,27.57,27.65]
  },
  {
    ticker: 'CBU0.L', code: 'LSE: CBU0', name: '美元中久期国债 (7-10Y Acc)', cat: 'offshore_def',
    channel: 'IBKR SG (LSE)', ter: '0.07%', ccy: '$', price: 151.85, chg1d: 0.64, r1m: -0.77, r1y: -1.38,
    hi52: 157.92, lo52: 147.37, dd: -3.84, ma50: 150.45, ma200: 152.94, vol20: 7.0, rsi: 62.1,
    tax: '爱尔兰 Acc · 0% 利息税 · 0% 遗产税',
    note: 'v7.0 将其由 34% 精准下调至 10%→12%→8%（防 2022 式债汇双杀），可用现有 10 万美元一次整股直配、零换汇。',
    spark: [154.76,153.84,154.7,156.48,155.98,153.66,154.06,155.09,154.76,152.54,153.97,154.46,154.58,153.67,152.89,153.65,153.68,150.75,148.3,148.03,150.95,152.68,152.24,151.85]
  },
  {
    ticker: 'IGLN.L', code: 'LSE: IGLN', name: '实物黄金翼 (iShares Physical Gold)', cat: 'offshore_def',
    channel: 'IBKR SG (LSE)', ter: '0.12%', ccy: '$', price: 72.74, chg1d: 0.07, r1m: -8.80, r1y: -10.69,
    hi52: 102.85, lo52: 67.00, dd: -29.28, ma50: 76.67, ma200: 84.43, vol20: 36.6, rsi: 44.8,
    tax: '爱尔兰 SPV · 0% 遗产税',
    note: 'v7.0 黄金 100% 放海外 IGLN（彻底取消境内黄金 ETF）；当前较 52 周高点深度回调 -29.28%，利好分 4–6 期定投吸纳。',
    spark: [86.57,94.69,94.18,97.1,98.23,88.99,90.64,93.24,88.83,87.35,86.16,84.56,79.13,78.52,77.81,85.71,89.21,84.76,82.4,79.82,78.63,79.76,71.47,72.68,72.74]
  },
  {
    ticker: 'IB01.L', code: 'LSE: IB01', name: '美元超短债泊车 (0-1Y Acc)', cat: 'offshore_def',
    channel: 'IBKR SG (LSE)', ter: '0.07%', ccy: '$', price: 122.86, chg1d: 0.00, r1m: 0.26, r1y: 3.68,
    hi52: 122.86, lo52: 118.50, dd: 0.00, ma50: 122.42, ma200: 121.12, vol20: 0.3, rsi: 93.3,
    tax: '爱尔兰 Acc · 0% 利息税 · 0% 遗产税',
    note: '0.3% 极低波动稳健爬坡，建仓期分批资金停泊或 IBKR 卫星保证金抵押品首选。',
    spark: [118.92,119.08,119.24,119.4,119.58,119.68,119.9,120.08,120.26,120.42,120.56,120.8,120.9,121.06,121.22,121.44,121.64,121.78,121.92,122.14,122.34,122.54,122.68,122.86]
  },
  {
    ticker: 'XWR.SI', code: 'SGX: XWR', name: 'SRS 发达市场核心 (MSCI World)', cat: 'srs',
    channel: 'DBS SRS + FSM Global', ter: '0.12%', ccy: 'S$', price: 198.30, chg1d: -0.97, r1m: -3.50, r1y: null,
    hi52: 210.50, lo52: 150.50, dd: -5.80, ma50: 200.25, ma200: null, vol20: null, rsi: 49.2,
    tax: '爱尔兰 Acc · SRS 合规 · 1 股/手',
    note: '已核实 FSM Global 支持 SRS 购买，固定佣金 S$3.80/笔，零平台费；亚洲时段盘口较薄务必对照 iNAV 限价单。',
    spark: [201.71,203.55,205.5,198.02,202.87,203.69,204.4,204.55,203.46,199.93,199.45,199.5,193.5,150.5,195.38,194.14,195.48,197.93,198.62,199.58,200.69,201.05,200.24,198.3]
  },
  {
    ticker: 'XUS.SI', code: 'SGX: XUS', name: 'SRS 标普 500 极低费 (S&P 500)', cat: 'srs',
    channel: 'DBS SRS + FSM Global', ter: '0.03%', ccy: 'S$', price: 18.29, chg1d: -1.24, r1m: -4.14, r1y: null,
    hi52: 19.77, lo52: 14.07, dd: -7.49, ma50: 18.63, ma200: null, vol20: null, rsi: 48.8,
    tax: '爱尔兰 Acc · SRS 合规 · 1 股/手',
    note: '2026-10-13 上市，全市场极低 0.03% 费率；FSM Global 固定 S$3.80 买入，可与 XWR 搭配控制美国权重。',
    spark: [18.76,18.88,19.08,18.39,18.78,18.9,18.96,18.98,18.91,18.52,18.53,18.59,17.96,14.07,18.15,17.98,18.15,18.4,18.45,18.51,18.62,18.61,18.52,18.29]
  }
];

const ROADMAP_STAGES = [
  {
    stage: '1. 紧急窗口（截至 2026-12-31）',
    subtitle: '错过即损失当年税务与 CRS 保护',
    items: [
      { id: 'r1', text: '联系 DBS SRS 更新 PR(NRIC) 按天数重算 2026 上限（~2.0–2.1 万）并存入' },
      { id: 'r2', text: '12-31 前完成 2026 年 RSTU S$8,000 入 SA（减税 ~1,440，垫高终身年金起点）' },
      { id: 'r3', text: '2027-01-01 前请跨境税务律师确认中国“住所”认定，再如实更新新加坡银行与香港账户的 CRS 自证（不按协定只填一地）' },
      { id: 'r4', text: '导出 2026-04 PR 获批日前境内流水对账单；从 37 万新币锁足 S$7.5–8 万本地应急金' }
    ]
  },
  {
    stage: '2. 建仓与退集中（2027.01–12）',
    subtitle: '6 个月快建 + 取消境内黄金 ETF',
    items: [
      { id: 'r5', text: '2027-01 第 1 月：香港 20 万港股一次换 VWRA+AVGS；10 万美元直配 CBU0 零换汇' },
      { id: 'r6', text: '2027.01–06：余 ~29 万新币分 4–6 期同步买股+IGLN（单笔 ≥US$6,667 手动换汇）' },
      { id: 'r7', text: '2027-12-31 免税截止前清完港股通集中持仓；A 股卖出所得留境内作 ¥35–55 万 RMB 支出储备（个人购汇额度不得用于境外证券投资）' },
      { id: 'r8', text: '申领 IRAS COR 并取两地税务书面意见；在职投保个人 ISP + 含大陆特需海外医疗险，保费计入必要支出地板' },
          { id: 'r18', text: '2027 年起核心 40%（28W/12S）启用 v8.2 DualMF_SMA_Lin（月末三因子 + ±5% 死区，新增核心股优先 WEBN 0.07%，AVGS 限价单）；进攻卫星 30% 月末运行 Q_3F+G_3Leg+DynBond（IB01/CBU0）' }
    ]
  },
  {
    stage: '3. 入籍与 G4/G5 着陆（2028–2031）',
    subtitle: 'Art 123 登记公民 + 条件 OA→SA',
    items: [
      { id: 'r9', text: '2028-04 PR 满 2 年递交新加坡入籍申请（属 Art 123(1) 登记公民，无 129(5) 风险）' },
      { id: 'r10', text: '入籍宣誓前注销 A 股/港股通账户、办亲属关系公证及 Q2 签、更新大行外籍护照 KYC' },
      { id: 'r11', text: '33–34 岁靠薪资与年终奖自然筑巢至 55% 股 + 15–19% 新币安全垫（免卖股）' },
      { id: 'r12', text: '35 岁 G4 闸门确认不买 HDB 即执行 OA→SA 至 FRS；过 G5 线后按「我的计划」启用 ARVA（v8.2：地板 2.0 万、均值 4.0 万、软上限 6.0 万），进攻卫星降至 20%（8Q/12G）' },
      { id: 'r17', text: '入籍获批前不递辞呈：若临近 FIRE 仍未获批，按沙盘「未入籍」矩阵选择多工作 1–2 年，或保留每年在新加坡 ≥183 天' }
    ]
  },
  {
    stage: '4. 终身年金化兑现（55–70 岁）',
    subtitle: 'ERS + 63 岁 SRS + 动态 70 岁递增',
    items: [
      { id: 'r13', text: '55 岁（2051）用 OA + 现金补足当年 ERS（现金部分 ≤25 万真实且 ≤50% W_liq）' },
      { id: 'r14', text: '63 岁（2059）起每年提取 SRS 不超过 4 万，10 年内配合新加坡零税免税提完' },
      { id: 'r15', text: '65 岁（2061）主动选 CPF LIFE 递增计划（+2%/年），申请延后至 70 岁领取' },
      { id: 'r16', text: '65–69 岁每年 1 月复核：若非 SRS 流动池 <30 万（2026 币值）则当月提前开领' }
    ]
  }
];

const BUCKET_META = [
  { name: '全球大盘核心', sub: 'VWRA / WEBN + XWR (v8.2 三因子)', color: '#0f172a' },
  { name: '全球小盘价值', sub: 'LSE: AVGS (占股 30% · 三因子+限价单)', color: '#059669' },
  { name: '美元中债 7–10Y', sub: 'LSE: CBU0 (底仓15% + 动态避险)', color: '#4f46e5' },
  { name: '新币安全垫', sub: 'Tier-1 现金/T-bill + SSB (2–3年支出)', color: '#0284c7' },
  { name: '海外实物黄金', sub: 'LSE: IGLN (底仓10% · 控与GDE重叠)', color: '#d97706' }
];

// ==================== MACRO DECISION DASHBOARD ====================
// Fallback values (verified 2026-12). Yields / CNH are replaced by the daily snapshot; CAPE is monthly and
// updated by hand on the market page (「更新」 button), which is stored and synced with the vault.
const MACRO_SEED = {
  real10: { last: 2.91, as_of: '2026-12-02', src: 'FRED DFII10（手动核验）' },
  nom10: { last: 5.04, as_of: '2026-11-28', src: 'FRED DGS10（手动核验）' },
  infl5y5y: { last: 2.09, be10: 2.09, be5: 2.09, as_of: '2026-12-08', src: 'US Treasury 5Y/10Y TIPS breakeven' },
  curve10_3m: { last: 0.51, spread2y: 0.14, min1y: 0.30, as_of: '2026-12-08', src: 'US Treasury 10Y-3M / 10Y-2Y' },
  credit_hy: { last: -3.22, ratio: 0.6619, r1m: -1.5, as_of: '2026-12-08', src: 'Yahoo HYG/IEI (adj)' },
  cape: { last: 39.82, as_of: '2026-11-30', src: 'multpl.com' },
  usdcnh: { last: 6.67, as_of: '2026-12-08', src: 'Yahoo CNH=X（手动核验）' }
};

// Indicators with no free daily feed. Update by hand after each release; cards show 「待更新」 after 60 days.
const MACRO_MANUAL = {
  cnPpi: { last: 5.7, period: '2026-10', as_of: '2026-11-10', src: '国家统计局 PPI 同比' },
  cnCpi: { last: 0.7, period: '2026-10', as_of: '2026-11-10', src: '国家统计局 CPI 同比' },
  mas: { text: '维持新元汇率政策不变', as_of: '2026-10-14', src: 'MAS 货币政策声明（4 月、7 月两次收紧后）' }
};

// Pre-committed rules: thresholds are part of the IPS. Tilts (pp of total portfolio) are capped at ±5pp in total.
const MACRO_RULE_CFG = {
  maxTiltPp: 5,
  staleDays: 60,
  cape: { trigger: 35, watch: 30, ecyTrigger: 0.5, ecyWatch: 1.5, gateBase: 1710000, gateHigh: 1900000 },
  real10: { trigger: 2.0, watch: 1.5, low: 0.5, inflWatch: 2.5, inflTrigger: 2.75, bondTiltPp: 3, bondCapPct: 15, modelReal: 1.8 },
  stockBond: { trigger: 0.3, watch: 0.0 },
  gold: { band: 3 },
  cnh: { strong: 6.8, weak: 7.2 },
  ppi: { trigger: 3.0, watch: 1.0, metalsCapPct: 20 },
  credit: { trigger: 6, watch: 4, curveInvert: 0, curveReboundMin: -0.1 },
  drawdown: { trigger: 15, watch: 10 }
};
