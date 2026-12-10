// Monte Carlo engine: pure simulateSandbox(params) — also loadable in Node for offline runs
// Classic script (no modules/build step): top-level declarations are shared across js/*.js in load order.

// ==================== 5. LIVE 400-PATH BROWSER MONTE CARLO SANDBOX ====================
const SB_PATHS = 400;
const sbDeathAges = [];
const sbRawZ = [];
const sbParamShifts = [];

function initSandboxEngine() {
  let seed = 20261208;
  function rand() {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed + 0.5) / 4294967296;
  }
  function gauss() {
    const u1 = Math.max(1e-12, rand()), u2 = rand();
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  }
  for (let p = 0; p < SB_PATHS; p++) {
    let age = 35;
    while (age < 109) {
      const qx = 1 - Math.exp(-Math.exp((age - 88.5) / 9.2) * (Math.exp(1 / 9.2) - 1));
      if (rand() < qx) break;
      age++;
    }
    sbDeathAges.push(age);
    const ps = [];
    for (let t = 0; t <= age - 35; t++) {
      let c2 = 0;
      for (let k = 0; k < 7; k++) { const g = gauss(); c2 += g * g; }
      const sc = Math.sqrt(5 / c2);
      ps.push([gauss() * sc, gauss() * sc, gauss() * sc, gauss() * sc, gauss() * sc]);
    }
    sbRawZ.push(ps);
    const eqs = gauss() * 0.0125;
    sbParamShifts.push([eqs, eqs, gauss() * 0.0075, 0, gauss() * 0.015, gauss() * 0.005]);
  }
}

function chol5(A) {
  const L = Array.from({ length: 5 }, () => [0, 0, 0, 0, 0]);
  for (let i = 0; i < 5; i++) {
    for (let j = 0; j <= i; j++) {
      let s = 0;
      for (let k = 0; k < j; k++) s += L[i][k] * L[j][k];
      L[i][j] = i === j ? Math.sqrt(Math.max(A[i][i] - s, 1e-12)) : (A[i][j] - s) / L[j][j];
    }
  }
  return L;
}

const SB_L_BASE = chol5([[1,.85,.05,0,.05],[.85,1,.05,0,.08],[.05,.05,1,.15,.15],[0,0,.15,1,0],[.05,.08,.15,0,1]]);
const SB_L_DUAL = chol5([[1,.85,.45,0,-.1],[.85,1,.45,0,-.05],[.45,.45,1,.1,-.05],[0,0,.1,1,0],[-.1,-.05,-.05,0,1]]);
const SB_WORLDS = {
  UIP_Base: { g: [0.063, 0.0705, 0.028, 0.022, 0.0372], cpi: 0.0215, L: SB_L_BASE, pu: false },
  Stagfl_Dual: { g: [0.042, 0.0495, 0.018, 0.025, 0.050], cpi: 0.0320, L: SB_L_DUAL, pu: false },
  v6_Stress: { g: [0.0399, 0.0474, 0.0392, 0.022, 0.0372], cpi: 0.0300, L: SB_L_BASE, pu: false },
  Param_Unc: { g: [0.063, 0.0705, 0.028, 0.022, 0.0372], cpi: 0.0215, L: SB_L_BASE, pu: true }
};
const SB_VOLS = [0.16, 0.19, 0.095, 0.015, 0.15];
const SB_TERS = [0.0014, 0.0039, 0.0007, 0.0005, 0.0012];
const SB_ADUE = Array.from({ length: 120 }, (_, a) => calcAnnuityFactor(0.01, Math.max(1, 100 - a)));
const SB_ASRS = Array.from({ length: 120 }, (_, a) => calcAnnuityFactor(0.01, Math.max(1, 63 - a)));
const SB_RNOM = 1.0215 * 1.01 - 1;
const SB_REFF = (1 + SB_RNOM) / 1.02 - 1;
const SB_EDUE_ESC = Array.from({ length: 120 }, (_, a) => calcAnnuityFactor(SB_REFF, Math.max(1, 100 - a)));
const SB_EDUE_STD = Array.from({ length: 120 }, (_, a) => calcAnnuityFactor(SB_RNOM, Math.max(1, 100 - a)));


// ---- Sandbox engine (pure function; also used for the scenario matrix) ----
const SB_DEFAULTS = {
  eq35: 0.50, eq50: 0.65, b35: 0.12, gold: 0.15, cap: 55000,
  wKey: 'UIP_Base', hdbMode: 'none', extraWork: 0, partTime: 0,
  useCpf: true, useOaSa: true, useSmooth: true, useBreaker: true, isUnemp: false,
  muAdj: null,        // macro calibration [core, scv, bond, sgd, gold] expected-return shifts
  scv: 0.30,          // AVGS share of the equity sleeve
  ter0: 0.0014,       // core global equity TER (VWRA 0.14% / WEBN 0.07%)
  citizen: 'sc',      // sc | pr_sg | pr_cntax | pr_lost
  cnTax: 0.20,        // PRC IIT on interest / realised gains (财产转让所得、利息)
  prLostAge: 40,      // age at which PR lapses (REP not renewed) — pr_lost only
  medExtra: 3000,     // extra real premium/yr once MediShield Life is lost — pr_lost only
  basis0: 0.85,       // cost basis / market value at FIRE start
  arvaR: 0.01,        // ARVA real discount rate (v7.0 = 1%)
  rule: 'arva',       // arva | ret1 | ret3 | ret1nom | yield  (spending rule)
  floor: 30000,       // essential-spending floor (real)
  cutPct: 0.15        // arva_gate: cut after a losing year
};

const SB_CITIZEN_META = {
  sc: { short: '已入籍', label: '已入籍（基准）' },
  pr_sg: { short: 'PR·住新加坡', label: '未入籍 · 保留 PR，每年在新加坡住满 183 天' },
  pr_cntax: { short: 'PR·旅居被征中国税', label: '未入籍 · 保留 PR，旅居被认定为中国税务居民' },
  pr_lost: { short: 'PR 失效', label: '未入籍 · REP 未获续签，PR 失效' }
};

function sbGetWeightsFn(P) {
  const b50 = P.b35 * 0.67;
  const gold50 = Math.min(P.gold, 0.12);
  return function (age) {
    const t = Math.min(1, Math.max(0, (age - 35) / 15));
    const eq = P.eq35 + (P.eq50 - P.eq35) * t;
    const bd = P.b35 + (b50 - P.b35) * t;
    const gd = P.gold + (gold50 - P.gold) * t;
    const sg = Math.max(0.04, 1 - eq - bd - gd);
    const tot = eq + bd + gd + sg; // normalise: weights can never sum above 100% (no hidden leverage)
    return [eq * (1 - P.scv) / tot, eq * P.scv / tot, bd / tot, sg / tot, gd / tot];
  };
}

function simulateSandbox(opts) {
  const P = Object.assign({}, SB_DEFAULTS, opts || {});
  const nPaths = Math.min(P.nPaths || SB_PATHS, sbDeathAges.length);
  const getW = sbGetWeightsFn(P);
  const world = SB_WORLDS[P.wKey];
  const Lm = world.L;
  const ters = SB_TERS.slice();
  ters[0] = P.ter0;
  const isPR = P.citizen !== 'sc';
  const taxOn = P.citizen === 'pr_cntax' || P.citizen === 'pr_lost';
  const prLost = P.citizen === 'pr_lost';
  const hdbMode = isPR ? 'none' : P.hdbMode; // single PR cannot buy HDB
  const useCpf = P.useCpf;
  const useOaSa = P.useOaSa && hdbMode === 'none';
  const extraWork = P.extraWork;
  const retireAge = 35 + extraWork;
  const lostAge = Math.min(55, Math.max(retireAge, P.prLostAge));
  const aDue = Math.abs(P.arvaR - 0.01) < 1e-9 ? SB_ADUE : Array.from({ length: 120 }, (_, a) => calcAnnuityFactor(P.arvaR, Math.max(1, 100 - a)));
  const aSrs = Math.abs(P.arvaR - 0.01) < 1e-9 ? SB_ASRS : Array.from({ length: 120 }, (_, a) => calcAnnuityFactor(P.arvaR, Math.max(1, 63 - a)));

  const cByAge = Array.from({ length: 61 }, () => []);
  const wByAge = Array.from({ length: 61 }, () => []);
  const ces = [], w85s = [], c85s = [], yoys = [];
  let depl = 0, taxSum = 0, taxYrs = 0, cSumAll = 0, cYrsAll = 0, floorYrs = 0, uAll = 0, nAll = 0;
  const YLD = [0.019, 0.020, 0.040, 0, 0];

  for (let p = 0; p < nPaths; p++) {
    const dAge = sbDeathAges[p];
    let cpi = world.cpi;
    let geom = world.g;
    if (world.pu) {
      const sh = sbParamShifts[p];
      cpi = Math.max(0.005, world.cpi + sh[5]);
      geom = world.g.map((v, i) => i === 3 ? Math.max(0.01, cpi + 0.0005) : v + sh[i]);
    }
    // Optional macro calibration: shift expected returns per bucket (SGD buffer excluded)
    if (Array.isArray(P.muAdj)) geom = geom.map((v, i) => i === 3 ? v : v + (Number(P.muAdj[i]) || 0));
    const ml = geom.map(g => Math.log(Math.max(0.5, 1 + g)));

    const W0 = P.isUnemp ? 1380000 : 1900000;
    let W_srs = Math.min(190000, W0 * 0.10);
    let W_liq = W0 - W_srs;
    let B = getW(35).map(wi => W_liq * wi);

    const cpf35 = P.isUnemp ? 110000 : (useCpf ? 192159 : 135000);
    const cpfG = (useCpf && useOaSa) ? 0.0385 : 0.033;
    const cpfReal = (1 + cpfG) / (1 + cpi);
    let extraCpf55 = 0;
    for (let wk = 0; wk < extraWork; wk++) extraCpf55 += 24000 * Math.pow(cpfReal, 20 - wk);
    let cpfRa55 = cpf35 * Math.pow(cpfReal, 20) + extraCpf55;
    if (hdbMode !== 'none') cpfRa55 = Math.max(50000, cpfRa55 - 150000);

    let hdbBought = false, started = false, cpfPay = 0, prevC = 46000;
    let eqIdx = 1, eqPk = 1, uSum = 0, nYrs = 0, depF = false, wyoy = 0;
    let cpfGone = false, Cb = -1;
    const gainHist = []; let lastYield = 0, cpiG = 0, prevBase = 0;

    for (let t = 0; t <= dAge - 35; t++) {
      const age = 35 + t;
      if (age < retireAge) {
        const cAct = 46000;
        prevC = cAct; uSum += Math.pow(cAct, -2) / -2; nYrs++;
        if (age <= 95) { cByAge[age - 35].push(cAct); wByAge[age - 35].push(B.reduce((a, b) => a + b, 0) + W_srs); }
        const z = sbRawZ[p][t];
        const rr = [];
        for (let i = 0; i < 5; i++) {
          let eps = 0;
          for (let j = 0; j <= i; j++) eps += Lm[i][j] * z[j];
          const rReal = Math.exp(ml[i] + SB_VOLS[i] * eps) / (1 + cpi) - 1 - ters[i];
          B[i] = Math.max(0, B[i] * (1 + rReal));
          rr.push(rReal);
        }
        if (W_srs > 0) W_srs = Math.max(0, W_srs * (1 + rr[0]));
        const Wa = B.reduce((a, b) => a + b, 0) + 137500;
        const wt = getW(age);
        B = wt.map(wi => Wa * wi);
        eqIdx *= (1 + (1 - P.scv) * rr[0] + P.scv * rr[1]);
        if (eqIdx > eqPk) eqPk = eqIdx;
        continue;
      }

      if (!hdbBought && hdbMode !== 'none') {
        hdbBought = true;
        const wl0 = B.reduce((a, b) => a + b, 0);
        const sc = Math.max(0.2, (wl0 - 380000) / Math.max(1, wl0));
        B = B.map(x => x * sc);
      }

      if (taxOn && Cb < 0) Cb = B.reduce((a, b) => a + b, 0) * P.basis0;

      // PR lapses: CPF paid out as a lump sum (assumed), no CPF LIFE / MediShield Life afterwards
      if (prLost && !cpfGone && age >= lostAge) {
        cpfGone = true;
        const cpfNow = cpfRa55 / Math.pow(cpfReal, Math.max(0, 55 - age));
        const wt = getW(age);
        for (let i = 0; i < 5; i++) B[i] += cpfNow * wt[i];
        if (taxOn) Cb += cpfNow;
        cpfRa55 = 0;
      }

      if (age === 63 && W_srs > 0) {
        const wt = getW(age);
        for (let i = 0; i < 5; i++) B[i] += W_srs * wt[i];
        if (taxOn) Cb += W_srs;
        W_srs = 0;
      }

      let wl = B.reduce((a, b) => a + b, 0);
      if (age === 55 && useCpf && !cpfGone) {
        const ersT = 440800 * Math.pow(1.035 / (1 + cpi), 20);
        const top = Math.min(Math.max(0, ersT - cpfRa55), 250000, 0.5 * wl);
        if (wl > 0 && top > 0) {
          const sc = (wl - top) / wl;
          B = B.map(x => x * sc);
          if (taxOn) Cb *= sc;
          wl -= top;
          cpfRa55 += top;
        }
      }
      const wtTot = wl + W_srs;

      if (!useCpf) {
        if (age === 65 && !cpfGone) { started = true; cpfPay = cpfRa55 * (0.09 / Math.pow(1 + cpi, 10)); }
        else if (started) cpfPay /= (1 + cpi);
      } else {
        if (age >= 65 && !started && !cpfGone && (age === 70 || wl < 300000)) {
          started = true;
          const dy = age - 65;
          cpfPay = cpfRa55 * (0.09 / Math.pow(1 + cpi, 10)) * 0.80 * (Math.pow(1.337, dy / 5) / Math.pow(1 + cpi, dy));
        } else if (started) {
          cpfPay *= (1.02 / (1 + cpi));
        }
      }

      let L = 0;
      if (!useCpf) {
        L = started ? cpfPay * SB_EDUE_STD[age] : (cpfRa55 * (0.09 / Math.pow(1.0215, 10)) * SB_EDUE_STD[65] / Math.pow(1.01, 65 - age));
      } else {
        L = started ? cpfPay * SB_EDUE_ESC[age] : (cpfRa55 * (0.09 / Math.pow(1.0215, 10)) * 0.80 * (1.337 / Math.pow(1.0215, 5)) * SB_EDUE_ESC[70] / Math.pow(1.01, 70 - age));
      }

      const cpfInc = started ? cpfPay : 0;
      const ptInc = (age >= 35 && age <= 44) ? P.partTime : 0;
      const hdbInc = hdbMode === 'use' ? 12000 : 0;
      let cTgt;
      if (P.rule === 'arva') {
        let sRaw = (wtTot + (useCpf ? 0.85 : 0.75) * L) / aDue[age];
        if (age < 63 && W_srs > 0) sRaw = Math.min(sRaw, 1.05 * wl / aSrs[age]);
        if (P.useSmooth && t > 0) sRaw = Math.max(prevC * 0.92, Math.min(prevC * 1.08, sRaw));
        cTgt = Math.max(P.floor, Math.min(P.cap, sRaw));
      } else if (P.rule === 'arva_gate' || P.rule === 'arva_asym') {
        let sRaw = (wtTot + (useCpf ? 0.85 : 0.75) * L) / aDue[age];
        if (age < 63 && W_srs > 0) sRaw = Math.min(sRaw, 1.05 * wl / aSrs[age]);
        const dn = P.rule === 'arva_asym' ? 1 - P.cutPct : 0.92;
        if (t > 0 && prevBase > 0) sRaw = Math.max(prevBase * dn, Math.min(prevBase * 1.08, sRaw));
        prevBase = sRaw;
        const lastG = gainHist.length ? gainHist[gainHist.length - 1] : 1;
        if (P.rule === 'arva_gate' && lastG < 0) sRaw *= (1 - P.cutPct);   // losing year: travel budget cut, no ratchet
        cTgt = Math.max(P.floor, Math.min(P.cap, sRaw));
      } else {
        let pas;
        if (!gainHist.length) pas = 0.025 * wtTot;
        else if (P.rule === 'ret1') pas = gainHist[gainHist.length - 1];
        else if (P.rule === 'ret1nom') pas = gainHist[gainHist.length - 1] + cpiG;
        else if (P.rule === 'ret3') { const h = gainHist.slice(-3); pas = h.reduce((a, b) => a + b, 0) / h.length; }
        else pas = lastYield;
        pas += cpfInc + ptInc + hdbInc;
        cTgt = Math.max(P.floor, Math.min(P.cap, pas));
      }
      cSumAll += cTgt; cYrsAll++; if (cTgt <= P.floor + 1) floorYrs++;
      const need = Math.max(0, cTgt - cpfInc - ptInc - hdbInc);

      // PRC tax on the realised-gain share of each withdrawal (aggregate cost basis)
      let gross = need;
      if (taxOn && need > 0 && wl > 0) {
        const gf = Math.max(0, 1 - Cb / wl);
        gross = need / (1 - P.cnTax * gf);
      }

      const ddNow = 1 - eqIdx / eqPk;
      let cAct = cTgt;
      if (wl >= gross) {
        if (taxOn && wl > 0) { Cb *= Math.max(0, (wl - gross) / wl); taxSum += gross - need; }
        if (P.useBreaker && ddNow >= 0.15) {
          let rem = gross;
          for (const idx of [3, 2, 4, 0, 1]) {
            const tk = Math.min(rem, B[idx]);
            B[idx] -= tk; rem -= tk;
          }
        } else {
          const Wa = wl - gross;
          const wt = getW(age);
          B = wt.map(wi => Wa * wi);
        }
      } else {
        const wlNet = taxOn && wl > 0 ? wl * (1 - P.cnTax * Math.max(0, 1 - Cb / wl)) : wl;
        cAct = !started ? Math.max(cpfInc + ptInc + hdbInc + wlNet, 12000) : (cpfInc + ptInc + hdbInc + wlNet);
        B = [0, 0, 0, 0, 0];
        Cb = 0;
        depF = true;
      }
      // Lost MediShield Life: part of the budget goes to a full private international plan
      const cEff = cpfGone ? Math.max(6000, cAct - P.medExtra) : cAct;

      if (t > 0 && prevC > 0) {
        const yoy = (cAct - prevC) / prevC;
        if (yoy < wyoy) wyoy = yoy;
      }
      prevC = cAct;
      uSum += Math.pow(cEff, -2) / -2;
      nYrs++;
      if (age <= 95) {
        cByAge[age - 35].push(cEff);
        wByAge[age - 35].push(B.reduce((a, b) => a + b, 0) + W_srs);
      }
      if (age === 85) {
        w85s.push(B.reduce((a, b) => a + b, 0) + W_srs);
        c85s.push(cEff);
      }

      const wStart = B.reduce((a, b) => a + b, 0) + W_srs;
      lastYield = B.reduce((a, b, i) => a + b * YLD[i], 0);
      const z = sbRawZ[p][t];
      const rr = [];
      const b3Prev = B[3];
      let rNom3 = 0;
      for (let i = 0; i < 5; i++) {
        let eps = 0;
        for (let j = 0; j <= i; j++) eps += Lm[i][j] * z[j];
        const gNom = Math.exp(ml[i] + SB_VOLS[i] * eps);
        if (i === 3) rNom3 = gNom - 1;
        const rReal = gNom / (1 + cpi) - 1 - ters[i];
        B[i] = Math.max(0, B[i] * (1 + rReal));
        rr.push(rReal);
      }
      if (taxOn) {
        // interest on the SGD buffer (T-bill / SSB / deposits) is taxed every year
        const intNom = Math.max(0, rNom3) * b3Prev / (1 + cpi);
        const tx = P.cnTax * intNom;
        B[3] = Math.max(0, B[3] - tx);
        taxSum += tx;
        Cb = Cb / (1 + cpi) + intNom - tx;
        taxYrs++;
      }
      if (W_srs > 0) W_srs = Math.max(0, W_srs * (1 + rr[0]));
      lastYield += Math.max(0, rNom3) * b3Prev / (1 + cpi);
      gainHist.push(B.reduce((a, b) => a + b, 0) + W_srs - wStart);
      cpiG = wStart * cpi;
      eqIdx *= (1 + (1 - P.scv) * rr[0] + P.scv * rr[1]);
      if (eqIdx > eqPk) eqPk = eqIdx;
    }
    if (depF) depl++;
    uAll += uSum; nAll += nYrs;
    ces.push(Math.pow(-2 * (uSum / Math.max(1, nYrs)), -0.5));
    yoys.push(wyoy);
  }

  const q = (arr, f) => arr.length ? arr[Math.min(arr.length - 1, Math.floor(f * arr.length))] : 0;
  w85s.sort((a, b) => a - b); c85s.sort((a, b) => a - b); yoys.sort((a, b) => a - b);
  const p10S = [], p50S = [], p90S = [], w50S = [];
  for (let i = 0; i < 61; i++) {
    const cs = cByAge[i].slice().sort((a, b) => a - b);
    const ws = wByAge[i].slice().sort((a, b) => a - b);
    p10S.push(cs.length ? Number((q(cs, 0.1) / 10000).toFixed(2)) : null);
    p50S.push(cs.length ? Number((q(cs, 0.5) / 10000).toFixed(2)) : null);
    p90S.push(cs.length ? Number((q(cs, 0.9) / 10000).toFixed(2)) : null);
    w50S.push(ws.length ? Number((q(ws, 0.5) / 10000).toFixed(1)) : null);
  }
  return {
    ce: ces.reduce((a, b) => a + b, 0) / nPaths,
    deplPct: (100 * depl) / nPaths,
    medW85: q(w85s, 0.5),
    p10C85: q(c85s, 0.1),
    p10Yoy: q(yoys, 0.1) * 100,
    avgTaxPerYr: taxYrs ? taxSum / taxYrs : 0,
    avgC: cYrsAll ? cSumAll / cYrsAll : 0,
    cePooled: Math.pow(-2 * (uAll / Math.max(1, nAll)), -0.5),
    floorPct: cYrsAll ? 100 * floorYrs / cYrsAll : 0,
    hdbForcedNone: isPR && P.hdbMode !== 'none',
    p10S, p50S, p90S, w50S
  };
}
