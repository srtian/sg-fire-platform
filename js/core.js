// Core math: annuity factors, CPF LIFE PV, glidepath weights
// Classic script (no modules/build step): top-level declarations are shared across js/*.js in load order.

// ==================== 2. MATH & GLIDEPATH ENGINE ====================
function lerp(a, b, t) {
  return a + (b - a) * Math.max(0, Math.min(1, t));
}

function calcAnnuityFactor(r, n) {
  if (n <= 0) return 1;
  if (Math.abs(r) < 1e-12) return n;
  return ((1 - Math.pow(1 + r, -n)) / r) * (1 + r);
}

function getCpfLifePV(age, annualPayout70 = 47487, started = false) {
  // Escalating +2%/yr, baseline CPI 2.15%, real discount 1%
  const rNom = 1.0215 * 1.01 - 1;
  const rEff = (1 + rNom) / 1.02 - 1;
  if (started || age >= 70) {
    return annualPayout70 * calcAnnuityFactor(rEff, Math.max(1, 100 - age));
  }
  const pvAt70 = annualPayout70 * calcAnnuityFactor(rEff, 30);
  return pvAt70 / Math.pow(1 + rNom, 70 - age);
}

function getWeightsForAge(age, mode) {
  if (mode === 'myplan') {
    // Build phase (<35) keeps the v7.0 accumulation path with the plan's AVGS share; 35+ follows the plan itself.
    const P = getMyPlan();
    if (age < 35) {
      const w = getWeightsForAge(age, 'v70_rec');
      const eq = w[0] + w[1];
      return [eq * (1 - P.scv), eq * P.scv, w[2], w[3], w[4]].map(v => Number(v.toFixed(1)));
    }
    return sbGetWeightsFn(P)(age).map(v => Number((v * 100).toFixed(1)));
  }
  if (mode === 'v70_rec') {
    const s1 = [49, 21, 10, 8, 12];
    const s33 = [42, 18, 11, 16, 13];
    const s34 = [38.5, 16.5, 12, 19, 14];
    const s35 = [35, 15, 12, 23, 15];
    const s50 = [45.5, 19.5, 8, 15, 12];
    if (age <= 32) return [...s1];
    if (age === 33) return [...s33];
    if (age === 34) return [...s34];
    if (age < 35) return s1.map((v, i) => Number(lerp(v, s35[i], (age - 32) / 3).toFixed(1)));
    if (age < 50) return s35.map((v, i) => Number(lerp(v, s50[i], (age - 35) / 15).toFixed(1)));
    return [...s50];
  }
  if (mode === 'v70_safe') {
    const s1 = [49, 21, 10, 8, 12];
    const s35 = [35, 15, 12, 23, 15];
    if (age <= 32) return [...s1];
    if (age < 35) return s1.map((v, i) => Number(lerp(v, s35[i], (age - 32) / 3).toFixed(1)));
    return [...s35];
  }
  if (mode === 'v60_orig') {
    const s1 = [42, 18, 19, 6, 15];
    const s35 = [28, 12, 34, 11, 15];
    if (age <= 32) return [...s1];
    if (age < 35) return s1.map((v, i) => Number(lerp(v, s35[i], (age - 32) / 3).toFixed(1)));
    return [...s35];
  }
  // v51_rec
  const s1 = [42, 18, 19, 6, 15];
  const s35 = [31.5, 13.5, 24, 16, 15];
  const s50 = [38.5, 16.5, 18, 12, 15];
  if (age <= 32) return [...s1];
  if (age < 35) return s1.map((v, i) => Number(lerp(v, s35[i], (age - 32) / 3).toFixed(1)));
  if (age < 50) return s35.map((v, i) => Number(lerp(v, s50[i], (age - 35) / 15).toFixed(1)));
  return [...s50];
}

function getStageInfo(age, mode) {
  const wholeRatio = age <= 32 ? 0.87 : (age < 35 ? 0.85 : (age < 55 ? 0.81 : 0.72));
  if (age <= 32) {
    return {
      badge: '阶段 1：70% 股票复利冲刺与 6 个月建仓',
      memo: 'v7.0：从 37 万新币刚性锁出 S$7.5–8 万本地安全垫（8%），现有 10 万美元直配 10% CBU0，70% 股票冲刺积累，100% 黄金放海外 IGLN。',
      wholeRatio
    };
  }
  if (age < 35) {
    return {
      badge: '阶段 2：33–34 岁靠新增薪资无摩擦筑巢',
      memo: '用最后 2 年新增薪资与年终奖直接增配 SSB（冲向 20 万上限）与 T-bill，将新币安全垫平滑填高至 16%→19%，不卖出已有股票。',
      wholeRatio
    };
  }
  if (age < 50) {
    const isV7 = mode === 'v70_rec' || mode === 'myplan';
    return {
      badge: isV7 ? '阶段 3：FIRE 启动 · 50→65% U 型自然回升' : '阶段 3：FIRE 稳健期',
      memo: isV7
        ? '35 岁确认不买房即 OA→SA 至 FRS（+4.1 万真实），手持 23% 新币安全垫（~9 年开支）配合 ARVA v7.0 与 15% 熔断，靠提款自然抬升权益至 65%。'
        : '按对应年代方案配比，35 岁起执行 ARVA 公式与季度 ±5pp 再平衡。',
      wholeRatio
    };
  }
  return {
    badge: age >= 65 ? '阶段 5：CPF LIFE 递增开领 + 65% 稳态' : '阶段 4：55 岁 ERS 锁定 + 63 岁 SRS 解锁',
    memo: '55 岁 OA+现金补足 ERS；63 岁解锁 SRS 每年 ≤4 万免税提取；65 岁选递增计划延后至 70 岁（W_liq<30 万则提前开领）。',
    wholeRatio
  };
}
