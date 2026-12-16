// Core math: annuity factors, CPF LIFE PV, portfolio glidepath weights
// Classic script (no modules/build step): top-level declarations are shared across js/*.js in load order.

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

function getWeightsForAge(age, mode = 'myplan') {
  if (mode === 'myplan') {
    const P = getMyPlan();
    if (age < 35) {
      const w = getWeightsForAge(age, 'v70_rec');
      const eq = w[0] + w[1];
      return [eq * (1 - P.scv), eq * P.scv, w[2], w[3], w[4]].map(v => Number(v.toFixed(1)));
    }
    return sbGetWeightsFn(P)(age).map(v => Number((v * 100).toFixed(1)));
  }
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
