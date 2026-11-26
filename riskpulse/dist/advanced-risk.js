/* RiskPulse Advanced Quantitative Risk Engine
 * - Fat-tailed Monte Carlo VaR & CVaR (Expected Shortfall)
 * - Historical Crisis Multi-Factor Replay (2008, 2020, 2022, 1987, Stagflation)
 * - HHI Concentration, Effective Bets (N_eff), Portfolio Beta & Volatility
 * - Stressed Liquidation Slippage (Almgren-Chriss square-root impact proxy)
 * - Deterministic Hedge & Policy Rebalance Recommendations
 */
(function () {
  'use strict';

  const SECTOR_VOL = {
    Technology: 0.29,
    Financials: 0.24,
    Energy: 0.31,
    Healthcare: 0.20,
    Industrials: 0.22,
    Consumer: 0.21,
    'Fixed Income': 0.08,
    Utilities: 0.16,
    Materials: 0.25,
    'Real Estate': 0.23
  };

  const CRISES = [
    {
      id: 'gfc2008',
      name: '2008 Global Financial Crisis',
      period: 'Sep–Nov 2008',
      market: -0.38,
      sectors: { Financials: -0.55, Technology: -0.32, Energy: -0.40, 'Fixed Income': 0.06, Healthcare: -0.24 },
      liquidityHaircut: 0.45
    },
    {
      id: 'covid2020',
      name: '2020 COVID-19 Liquidity Shock',
      period: 'Feb–Mar 2020',
      market: -0.34,
      sectors: { Energy: -0.52, Financials: -0.38, Technology: -0.18, 'Fixed Income': 0.04, Industrials: -0.41 },
      liquidityHaircut: 0.50
    },
    {
      id: 'rates2022',
      name: '2022 Inflation & Rate Shock',
      period: 'Jan–Oct 2022',
      market: -0.20,
      sectors: { Technology: -0.33, 'Fixed Income': -0.14, Energy: 0.35, 'Real Estate': -0.28, Financials: -0.16 },
      liquidityHaircut: 0.70
    },
    {
      id: 'blackmonday1987',
      name: '1987 Black Monday Single-Day Gap',
      period: 'Oct 19, 1987',
      market: -0.226,
      sectors: { Financials: -0.26, Technology: -0.24, 'Fixed Income': 0.03 },
      liquidityHaircut: 0.20
    },
    {
      id: 'stagflation',
      name: 'Stagflation & Credit Crunch',
      period: 'Composite Stress Regime',
      market: -0.25,
      sectors: { Technology: -0.34, Financials: -0.30, 'Fixed Income': -0.12, Energy: 0.18, Healthcare: -0.10 },
      liquidityHaircut: 0.55
    }
  ];

  // Deterministic PRNG (Mulberry32) for reproducible risk simulations
  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function stdNormal(rand) {
    let u = 0, v = 0;
    while (u === 0) u = rand();
    while (v === 0) v = rand();
    return Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
  }

  // Student-t with df=5 scaled to unit variance (captures fat market tails)
  function studentT5(rand) {
    const z = stdNormal(rand);
    let chi2 = 0;
    for (let i = 0; i < 5; i++) {
      const g = stdNormal(rand);
      chi2 += g * g;
    }
    const t = z / Math.sqrt(chi2 / 5);
    return t / Math.sqrt(5 / 3); // normalize variance to 1
  }

  function runMonteCarlo(posList, eq, horizonDays, distMode, paths = 2500) {
    const rand = mulberry32(421337 + horizonDays * 97 + posList.length * 13);
    const draw = distMode === 'normal' ? () => stdNormal(rand) : () => studentT5(rand);
    const dt = Math.sqrt(horizonDays / 252);
    const mktVol = 0.17;
    const uniqueSectors = [...new Set(posList.map(p => p.sector))];
    const pnls = new Float64Array(paths);

    // Precompute position parameters
    const items = posList.map(p => {
      const val = Risk.value(p);
      const secVol = SECTOR_VOL[p.sector] || 0.24;
      const beta = Number.isFinite(p.beta) ? p.beta : 1;
      const idioVol = Math.max(0.08, secVol * 0.65);
      return { p, val, beta, idioVol, sector: p.sector };
    });

    for (let i = 0; i < paths; i++) {
      const mktShock = draw() * mktVol * dt;
      const sectorShocks = Object.create(null);
      for (const s of uniqueSectors) {
        sectorShocks[s] = draw() * 0.09 * dt;
      }
      let totalPnl = 0;
      for (let j = 0; j < items.length; j++) {
        const it = items[j];
        const ret = it.beta * mktShock + sectorShocks[it.sector] + draw() * it.idioVol * dt;
        totalPnl += it.val * Math.max(-0.95, ret);
      }
      pnls[i] = totalPnl;
    }

    const sorted = Array.from(pnls).sort((a, b) => a - b);
    const idx95 = Math.max(0, Math.floor(paths * 0.05));
    const idx99 = Math.max(0, Math.floor(paths * 0.01));
    const var95 = -sorted[idx95];
    const var99 = -sorted[idx99];
    const tailSlice = sorted.slice(0, Math.max(1, idx99));
    const cvar99 = -(tailSlice.reduce((s, v) => s + v, 0) / tailSlice.length);
    const breach5Pct = sorted.filter(v => v < -eq * 0.05).length / paths * 100;

    // Build 24-bin histogram
    const minV = sorted[Math.floor(paths * 0.005)];
    const maxV = sorted[Math.floor(paths * 0.995)];
    const binsCount = 24;
    const span = Math.max(1, maxV - minV);
    const step = span / binsCount;
    const bins = Array.from({ length: binsCount }, (_, b) => ({
      lo: minV + b * step,
      hi: minV + (b + 1) * step,
      count: 0
    }));
    for (let i = 0; i < paths; i++) {
      const idx = Math.min(binsCount - 1, Math.max(0, Math.floor((sorted[i] - minV) / step)));
      bins[idx].count++;
    }

    return { var95, var99, cvar99, tailRatio: var99 > 0 ? cvar99 / var99 : 1, breach5Pct, bins, minV, maxV };
  }

  function computeAnalytics(posList, eq) {
    const grossTotal = posList.reduce((s, p) => s + Math.abs(Risk.value(p)), 0) || 1;
    let hhi = 0;
    let weightedBeta = 0;
    let totalSlippageUsd = 0;

    const perPosition = posList.map(p => {
      const val = Risk.value(p);
      const absVal = Math.abs(val);
      const wGross = absVal / grossTotal;
      const wEq = absVal / eq;
      hhi += wGross * wGross;
      weightedBeta += (val / eq) * (p.beta || 1);

      // Almgren-Chriss square-root market impact under 30% stressed ADV
      const vol = SECTOR_VOL[p.sector] || 0.24;
      const dailyVol = vol / Math.sqrt(252);
      const stressedAdv = p.adv > 0 ? p.adv * 0.30 : null;
      const stressedDays = stressedAdv ? p.shares / (stressedAdv * 0.10) : null;
      const participationRatio = stressedAdv ? Math.min(25, p.shares / stressedAdv) : null;
      const impactBps = participationRatio !== null ? Math.min(1500, 0.7 * dailyVol * Math.sqrt(participationRatio) * 10000) : null;
      const impactUsd = impactBps !== null ? absVal * (impactBps / 10000) : 0;
      totalSlippageUsd += impactUsd;

      // Marginal risk score (vol * beta * exposure)
      const riskContribution = absVal * vol * Math.max(0.4, Math.abs(p.beta || 1));

      return { p, val, absVal, wEq, stressedDays, impactBps, impactUsd, riskContribution };
    });

    const totalRiskScore = perPosition.reduce((s, x) => s + x.riskContribution, 0) || 1;
    perPosition.forEach(x => { x.riskSharePct = (x.riskContribution / totalRiskScore) * 100; });
    perPosition.sort((a, b) => b.riskSharePct - a.riskSharePct);

    const effectiveBets = hhi > 0 ? 1 / hhi : 0;
    const estAnnualVol = Math.min(0.85, Math.abs(weightedBeta) * 0.17 + (1 / Math.sqrt(Math.max(1, effectiveBets))) * 0.14);

    // Deterministic hedge & rebalance recommendations
    const actions = [];
    for (const item of perPosition) {
      if (item.wEq > 0.15) {
        const excessUsd = item.absVal - eq * 0.15;
        const trimShares = Math.ceil(excessUsd / Math.max(0.01, item.p.price));
        actions.push({
          priority: 'HIGH',
          title: `Trim ${item.p.ticker} by ${trimShares.toLocaleString()} shares`,
          detail: `Currently ${(item.wEq * 100).toFixed(1)}% of equity (limit 15.0%). Trimming ~${formatUsd(excessUsd)} brings single-name concentration into policy.`
        });
      }
    }

    const sectorTotals = Risk.totals(posList, 'sector');
    for (const [sec, val] of Object.entries(sectorTotals)) {
      if (val / eq > 0.35) {
        const excess = val - eq * 0.35;
        actions.push({
          priority: 'HIGH',
          title: `Reduce ${sec} sector exposure by ${formatUsd(excess)}`,
          detail: `Sector is at ${((val / eq) * 100).toFixed(1)}% of equity versus the 35.0% concentration limit.`
        });
      }
    }

    if (Math.abs(weightedBeta) > 1.0) {
      const targetBeta = 0.85;
      const hedgeNotional = (weightedBeta - (weightedBeta > 0 ? targetBeta : -targetBeta)) * eq;
      actions.push({
        priority: 'MEDIUM',
        title: `${hedgeNotional > 0 ? 'Short' : 'Long'} ${formatUsd(Math.abs(hedgeNotional))} broad index (SPY / ES futures)`,
        detail: `Portfolio net beta is ${weightedBeta.toFixed(2)}. Adding this overlay reduces net market beta to ${targetBeta.toFixed(2)} and cuts 99% VaR tail impact.`
      });
    }

    if (!actions.length) {
      actions.push({
        priority: 'OK',
        title: 'Portfolio within policy concentration & beta bounds',
        detail: 'All single-position (<15%), sector (<35%), and beta (<1.0) thresholds are currently satisfied.'
      });
    }

    return { hhi, effectiveBets, weightedBeta, estAnnualVol, totalSlippageUsd, perPosition, actions };
  }

  function replayCrises(posList, eq) {
    return CRISES.map(c => {
      let totalImpact = 0;
      let worstTicker = '—';
      let worstLoss = 0;
      for (const p of posList) {
        const val = Risk.value(p);
        const secMove = c.sectors[p.sector];
        const move = secMove !== undefined ? secMove : c.market * (p.beta || 1);
        const impact = val * move;
        totalImpact += impact;
        if (impact < worstLoss) {
          worstLoss = impact;
          worstTicker = p.ticker;
        }
      }
      return {
        ...c,
        impact: totalImpact,
        pctEquity: (totalImpact / eq) * 100,
        remainingEquity: eq + totalImpact,
        worstTicker,
        worstLoss
      };
    });
  }

  function formatUsd(n) {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(n);
  }

  function escHtml(s) {
    return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function renderQuantLab() {
    const container = document.getElementById('quantContent');
    if (!container) return;

    const posList = typeof window.getRiskPulseState === 'function' ? window.getRiskPulseState().positions : [];
    const eq = typeof window.getRiskPulseState === 'function' ? window.getRiskPulseState().equity : 10000000;

    if (!posList || !posList.length) {
      container.innerHTML = `<article class="card"><div class="empty">
        <h3 style="margin:0 0 8px;color:var(--text)">Load a portfolio to run Quant Lab analytics</h3>
        <p style="margin:0">Click <strong>Load demonstration</strong> or <strong>Import positions</strong> in the bar above to run Monte Carlo VaR/CVaR, Historical Crisis Replay, Liquidation Impact, and Hedge Optimization.</p>
      </div></article>`;
      return;
    }

    const horizon = Number(document.getElementById('mcHorizon')?.value || 10);
    const dist = document.getElementById('mcDist')?.value || 'student-t';
    const mc = runMonteCarlo(posList, eq, horizon, dist, 2500);
    const analytics = computeAnalytics(posList, eq);
    const crisisResults = replayCrises(posList, eq);
    const maxBin = Math.max(1, ...mc.bins.map(b => b.count));

    const histBars = mc.bins.map(b => {
      const h = Math.max(4, Math.round((b.count / maxBin) * 100));
      const mid = (b.lo + b.hi) / 2;
      const cls = mid <= -mc.var99 ? 'neg' : mid <= -mc.var95 ? 'warnbar' : '';
      const colorStyle = cls === 'warnbar' ? 'background:linear-gradient(#ffbd59,#a86f18)' : '';
      return `<div class="bar ${cls}" style="height:${h}%;${colorStyle}" title="${formatUsd(b.lo)} to ${formatUsd(b.hi)}: ${b.count} paths"></div>`;
    }).join('');

    container.innerHTML = `
      <div class="metrics">
        <article class="card metric">
          <label>${horizon}-Day 95% VaR</label>
          <strong class="warn">${formatUsd(mc.var95)}</strong>
          <small>${(mc.var95 / eq * 100).toFixed(2)}% of equity</small>
        </article>
        <article class="card metric">
          <label>${horizon}-Day 99% VaR</label>
          <strong class="down">${formatUsd(mc.var99)}</strong>
          <small>${(mc.var99 / eq * 100).toFixed(2)}% of equity</small>
        </article>
        <article class="card metric">
          <label>99% CVaR (Expected Shortfall)</label>
          <strong class="down">${formatUsd(mc.cvar99)}</strong>
          <small>Tail ratio ${mc.tailRatio.toFixed(2)}× VaR</small>
        </article>
        <article class="card metric">
          <label>Diversification (N_eff)</label>
          <strong class="${analytics.effectiveBets < 4 ? 'warn' : 'up'}">${analytics.effectiveBets.toFixed(1)} bets</strong>
          <small>HHI ${(analytics.hhi * 10000).toFixed(0)} · Beta ${analytics.weightedBeta.toFixed(2)}</small>
        </article>
        <article class="card metric">
          <label>Stressed Liquidation Slippage</label>
          <strong class="warn">${formatUsd(analytics.totalSlippageUsd)}</strong>
          <small>Almgren-Chriss @ 30% ADV</small>
        </article>
      </div>

      <div class="grid-2">
        <article class="card">
          <div class="section-head">
            <div>
              <h2>Monte Carlo P&amp;L distribution (2,500 paths)</h2>
              <p>${horizon}-day horizon · ${dist === 'normal' ? 'Gaussian normal' : 'Fat-tailed Student-t (df=5)'} · Prob(Loss &gt; 5% equity): <strong>${mc.breach5Pct.toFixed(1)}%</strong></p>
            </div>
            <span class="badge">Seeded simulation</span>
          </div>
          <div class="chart" style="height:210px;gap:4px">${histBars}</div>
          <div class="legend">
            <span><i style="background:var(--red)"></i>99% Tail (CVaR)</span>
            <span><i style="background:var(--amber)"></i>95%–99% VaR Zone</span>
            <span><i style="background:var(--green)"></i>Core Distribution</span>
          </div>
        </article>

        <article class="card">
          <div class="section-head">
            <div>
              <h2>Automated hedge &amp; rebalance plan</h2>
              <p>Deterministic actions to bring breaches inside policy limits</p>
            </div>
            <span class="badge">Policy engine</span>
          </div>
          <div>
            ${analytics.actions.map(a => `
              <div class="alert ${a.priority === 'HIGH' ? 'danger' : ''}" style="margin-top:8px">
                <div class="alert-icon">${a.priority === 'HIGH' ? '!' : a.priority === 'MEDIUM' ? '△' : '✓'}</div>
                <div>
                  <h3>${escHtml(a.title)}</h3>
                  <p>${escHtml(a.detail)}</p>
                </div>
              </div>
            `).join('')}
          </div>
        </article>
      </div>

      <article class="card" style="margin-top:14px">
        <div class="section-head">
          <div>
            <h2>Historical crisis replay engine</h2>
            <p>Multi-factor sector &amp; beta shocks replayed against your current holdings</p>
          </div>
          <span class="badge">5 market regimes</span>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>Historical Regime</th><th>Period</th><th>Modeled P&amp;L</th><th>% of Equity</th><th>Remaining Equity</th><th>Worst-Hit Position</th></tr>
            </thead>
            <tbody>
              ${crisisResults.map(c => `
                <tr>
                  <td><strong>${escHtml(c.name)}</strong></td>
                  <td>${escHtml(c.period)}</td>
                  <td class="${c.impact < 0 ? 'down' : 'up'}"><strong>${formatUsd(c.impact)}</strong></td>
                  <td class="${c.pctEquity < 0 ? 'down' : 'up'}">${c.pctEquity.toFixed(1)}%</td>
                  <td>${formatUsd(c.remainingEquity)}</td>
                  <td>${escHtml(c.worstTicker)} (${formatUsd(c.worstLoss)})</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </article>

      <article class="card" style="margin-top:14px">
        <div class="section-head">
          <div>
            <h2>Marginal risk contribution &amp; stressed liquidity impact</h2>
            <p>Ranked by share of portfolio tail risk · Stressed exit assumes 30% of normal ADV</p>
          </div>
          <span class="badge">Est. Ann. Vol ${(analytics.estAnnualVol * 100).toFixed(1)}%</span>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>Ticker</th><th>Exposure</th><th>Risk Share</th><th>Stressed Exit Days</th><th>Est. Slippage (bps)</th><th>Est. Slippage (USD)</th></tr>
            </thead>
            <tbody>
              ${analytics.perPosition.slice(0, 12).map(x => `
                <tr>
                  <td><strong>${escHtml(x.p.ticker)}</strong> <span class="sub">${escHtml(x.p.sector)}</span></td>
                  <td>${formatUsd(x.val)}</td>
                  <td><strong>${x.riskSharePct.toFixed(1)}%</strong></td>
                  <td>${x.stressedDays === null ? 'Unknown' : x.stressedDays.toFixed(2) + ' d'}</td>
                  <td>${x.impactBps === null ? 'N/A' : x.impactBps.toFixed(1) + ' bps'}</td>
                  <td class="${x.impactUsd > 10000 ? 'down' : ''}">${x.impactBps === null ? 'N/A' : formatUsd(x.impactUsd)}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </article>
    `;
  }

  window.renderQuantLab = renderQuantLab;

  document.addEventListener('DOMContentLoaded', () => {
    document.getElementById('runQuantBtn')?.addEventListener('click', renderQuantLab);
    document.getElementById('mcHorizon')?.addEventListener('change', renderQuantLab);
    document.getElementById('mcDist')?.addEventListener('change', renderQuantLab);
    document.addEventListener('riskpulse-rendered', renderQuantLab);
  });
})();
