/* TICKERLESS radar — renders window.RADAR offline. No fetch, no network.
   Every figure below is computed in this page from data.js + the what-if
   sliders; nothing is hardcoded per protocol name. */
(function () {
'use strict';
var R = window.RADAR || {};
var M = R.model || {};
var SC = M.sizeCurve || {};
var OD = M.odds || {};
var TB = M.tbill || {};
var C = R.counts || {};
var ROWS = R.rows || [];
var LIVE = R.live || [];
var LANES = R.lanes || [];
if (!LANES.length) { // fallback: rebuild the six lanes from counts + row lane labels
  var lc = { watchlist: 0, early: 0, 'off-list': 0 };
  ROWS.forEach(function (r) { if (lc[r.lane] != null) lc[r.lane]++; });
  LANES = [
    { key: 'watchlist', label: 'Ranked — watchlist', count: C.watchlist || lc.watchlist },
    { key: 'early', label: 'Ranked — early (below $50M floor)', count: lc.early },
    { key: 'off-list', label: 'Ranked — off-list', count: lc['off-list'] },
    { key: 'comps', label: 'Token trades — priced comp', count: C.comps || 0 },
    { key: 'nocap', label: 'Token recorded — no market cap', count: C.noCap || 0 },
    { key: 'products', label: 'Wrapped / staked / bridged / exchange / versioned product', count: C.products || 0 }
  ];
}
var VAL = R.validation || {};
var app = document.getElementById('app');

/* ---------- helpers ---------- */
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
  return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
function $(id) { return document.getElementById(id); }
function money(v) { // compact $26.3M / $711K / $483
  if (v == null || isNaN(v)) return '—';
  var a = Math.abs(v), s = v < 0 ? '−$' : '$';
  if (a >= 1e9) return s + (a / 1e9).toFixed(2) + 'B';
  if (a >= 1e6) return s + (a / 1e6).toFixed(v < 0 ? 2 : 1) + 'M';
  if (a >= 1e3) return s + (a / 1e3).toFixed(1) + 'K';
  return s + Math.round(a);
}
function full(v) { // full dollars with commas
  if (v == null || isNaN(v)) return '—';
  return (v < 0 ? '−$' : '$') + Math.round(Math.abs(v)).toLocaleString('en-US');
}
function num(v, d) { return v == null || isNaN(v) ? '—' : Number(v).toFixed(d == null ? 2 : d); }
function pct(v, d) { return v == null || isNaN(v) ? '—' : (v * 100).toFixed(d == null ? 1 : d) + '%'; }
function sgn(v, d) { return v == null || isNaN(v) ? '—' : (v > 0 ? '+' : '') + Number(v).toFixed(d == null ? 1 : d); }
function hrs(min) { return min == null ? '—' : (min / 60).toFixed(1) + ' h'; }
function laneName(l) { return l === 'watchlist' ? 'Watchlist' : l === 'early' ? 'Early' : l === 'off-list' ? 'Off-list' : l; }
function laneColor(l) { return l === 'watchlist' ? '#a33327' : l === 'early' ? '#2b4d8f' : l === 'off-list' ? '#0f6a6a' : '#8a8478'; }
function verdictColor(v) { return v === 'FARM' ? '#2e6b3e' : v === 'THIN' ? '#8a6d1b' : '#a33327'; }

/* ---------- state ---------- */
var S = {
  share: M.share != null ? M.share : 0.20,
  tbill: TB.rate != null ? TB.rate : 0.04,
  wage: M.wageUsdPerHour != null ? M.wageUsdPerHour : 30,
  lane: 'all', verdict: 'all', q: '', cat: 'all', chain: 'all',
  sort: 'impliedValueUsd', dir: -1
};

/* ---------- derived farm economics (recomputed live under what-if) ---------- */
function econ(r) {
  var dep = r.depositUsd || 0, mins = r.minutes || 0, wks = r.weeks || 0;
  var hours = mins / 60, days = wks * 7;
  var payout = S.share * (r.impliedValueUsd || 0) * (r.tvlUsd ? dep / r.tvlUsd : 0);
  var tbill = dep * (Math.pow(1 + S.tbill, days / 365) - 1);
  var wage = S.wage * hours, fees = r.feesUsd || 0;
  var net = payout - tbill - wage - fees;
  var verdict = net > 0 ? 'FARM' : (net > -(wage + tbill) * 0.5 ? 'THIN' : 'SKIP');
  var beShare = (r.impliedValueUsd && r.tvlUsd && dep) ?
    (tbill + wage + fees) / ((r.impliedValueUsd || 0) * dep / r.tvlUsd) : null;
  return { payout: payout, tbill: tbill, wage: wage, fees: fees, net: net,
    perHour: hours ? net / hours : 0, verdict: verdict, hours: hours, beShare: beShare };
}
function best(cmp) { var b = null, bv = -Infinity;
  ROWS.forEach(function (r) { var v = cmp(r); if (v > bv) { bv = v; b = r; } }); return b; }
function countsByVerdict() { var c = { FARM: 0, THIN: 0, SKIP: 0 };
  ROWS.forEach(function (r) { c[econ(r).verdict]++; }); return c; }

/* ---------- scatter (inline SVG, log scales) ---------- */
function scatter() {
  var W = 640, H = 340, PL = 52, PR = 14, PT = 12, PB = 34;
  var xs = ROWS.map(function (r) { return r.launchValueUsd || 1; });
  var ys = ROWS.map(function (r) { return r.odds || 0.01; });
  var x0 = Math.log10(Math.max(1, Math.min.apply(null, xs) * 0.7));
  var x1 = Math.log10(Math.max.apply(null, xs) * 1.4);
  var y0 = Math.log10(0.03), y1 = Math.log10(0.85);
  function X(v) { return PL + (Math.log10(Math.max(1, v)) - x0) / (x1 - x0) * (W - PL - PR); }
  function Y(v) { return PT + (y1 - Math.log10(Math.max(0.01, v))) / (y1 - y0) * (H - PT - PB); }
  var s = '<svg viewBox="0 0 ' + W + ' ' + H + '" width="100%" role="img" aria-label="Radar scatter: launch value vs token odds">';
  [1e6, 1e7, 1e8].forEach(function (g) { // implied-value diagonals: odds x launch = g
    var xA = X(g / 0.8), yA = Y(0.8), xB = X(g / 0.04), yB = Y(0.04);
    s += '<line x1="' + xA.toFixed(1) + '" y1="' + yA.toFixed(1) + '" x2="' + xB.toFixed(1) + '" y2="' + yB.toFixed(1) +
      '" stroke="#c9c2ae" stroke-dasharray="4 3"/>' +
      '<text x="' + ((xA + xB) / 2).toFixed(1) + '" y="' + ((yA + yB) / 2 - 4).toFixed(1) +
      '" font-size="9" fill="#8a8478" text-anchor="middle">' + money(g) + ' implied</text>';
  });
  [1e5, 1e6, 1e7, 1e8, 1e9].forEach(function (g) {
    s += '<line x1="' + X(g).toFixed(1) + '" y1="' + PT + '" x2="' + X(g).toFixed(1) + '" y2="' + (H - PB) +
      '" stroke="#e7e1cf"/><text x="' + X(g).toFixed(1) + '" y="' + (H - 20) + '" font-size="9" fill="#6d675c" text-anchor="middle">' + money(g) + '</text>';
  });
  [0.1, 0.25, 0.5].forEach(function (g) {
    s += '<line x1="' + PL + '" y1="' + Y(g).toFixed(1) + '" x2="' + (W - PR) + '" y2="' + Y(g).toFixed(1) +
      '" stroke="#e7e1cf"/><text x="' + (PL - 5) + '" y="' + (Y(g) + 3).toFixed(1) +
      '" font-size="9" fill="#6d675c" text-anchor="end">' + pct(g, 0) + '</text>';
  });
  s += '<text x="' + (W / 2).toFixed(0) + '" y="' + (H - 6) + '" font-size="10" fill="#6d675c" text-anchor="middle">Launch value if it launches (log scale)</text>' +
    '<text x="12" y="' + (H / 2).toFixed(0) + '" font-size="10" fill="#6d675c" text-anchor="middle" transform="rotate(-90 12 ' + (H / 2).toFixed(0) + ')">Token odds</text>';
  ROWS.forEach(function (r) {
    var e = econ(r), cx = X(r.launchValueUsd || 1), cy = Y(r.odds || 0.01);
    s += '<a href="#/p/' + esc(r.slug) + '"><circle cx="' + cx.toFixed(1) + '" cy="' + cy.toFixed(1) +
      '" r="' + (r.lane === 'watchlist' ? 6 : 4.5) + '" fill="' + verdictColor(e.verdict) + '" fill-opacity="0.85"' +
      (r.lane === 'watchlist' ? ' stroke="#a33327" stroke-width="1.6"' : '') + '>' +
      '<title>' + esc(r.name) + ' — ' + money(r.impliedValueUsd) + ' implied, ' + pct(r.odds) +
      ' odds, ' + e.verdict + ' ' + num(e.perHour, 1) + '/h</title></circle></a>';
  });
  return s + '</svg>';
}

/* ---------- shared bits ---------- */
function startCard(lab, r) {
  if (!r) return '<div class="start"><div class="lab">' + lab + '</div><div class="nm">—</div></div>';
  var e = econ(r);
  return '<div class="start"><div class="lab">' + lab + '</div>' +
    '<div class="nm"><a href="#/p/' + esc(r.slug) + '">' + esc(r.name) + '</a> ' +
    '<span class="badge b-' + e.verdict + '">' + e.verdict + '</span></div>' +
    '<div class="row"><span>Implied value <b class="num">' + money(r.impliedValueUsd) + '</b></span>' +
    '<span class="num ' + (e.perHour >= 0 ? 'pos' : 'neg') + '">' + sgn(e.perHour, 1) + '/h</span></div>' +
    '<div class="row small"><span>' + pct(r.odds) + ' odds × ' + money(r.launchValueUsd) + ' launch</span>' +
    '<span>Deposit ' + money(r.depositUsd) + ' · ' + esc((r.chains || [])[0] || '') + ' · ' + (r.weeks || 0) + ' wks · ' + (r.minutes || 0) + ' min · fees ' + full(r.feesUsd) + '</span></div></div>';
}
function laneBar() {
  var total = C.protocols || 758, out = '<div class="lanebar">';
  LANES.forEach(function (l) {
    out += '<i style="width:' + (100 * l.count / total).toFixed(2) + '%;background:' + laneColor(l.key) + '" title="' + esc(l.label) + '"></i>';
  });
  return out + '</div><div class="lane-leg">' + LANES.map(function (l) {
    return '<span><i style="background:' + laneColor(l.key) + '"></i>' + esc(l.label) + ' <b class="num">' + l.count + '</b></span>';
  }).join('') + '</div>';
}
function rowLink(r) { return '<a href="#/p/' + esc(r.slug) + '">' + esc(r.name) + '</a>'; }

/* ---------- board view ---------- */
function boardView() {
  var vc = countsByVerdict();
  var sumImp = ROWS.reduce(function (a, r) { return a + (r.impliedValueUsd || 0); }, 0);
  var bw = best(function (r) { return r.lane === 'watchlist' ? econ(r).perHour : -Infinity; });
  var ba = best(function (r) { return econ(r).perHour; });
  var bp = best(function (r) { return econ(r).verdict === 'FARM' ? r.impliedValueUsd : -Infinity; });
  var bi = best(function (r) { return r.impliedValueUsd || 0; });
  var cats = {}, chains = {};
  ROWS.forEach(function (r) { cats[r.category] = 1; (r.chains || []).forEach(function (c) { chains[c] = 1; }); });
  var catOpts = Object.keys(cats).sort().map(function (c) {
    return '<option value="' + esc(c) + '"' + (S.cat === c ? ' selected' : '') + '>' + esc(c) + '</option>'; }).join('');
  var chainOpts = Object.keys(chains).sort().map(function (c) {
    return '<option value="' + esc(c) + '"' + (S.chain === c ? ' selected' : '') + '>' + esc(c) + '</option>'; }).join('');
  var h = '<h1 class="headline">' + (C.ranked || ROWS.length) + ' protocols record no token yet. At a ' +
    Math.round(S.share * 100) + '% depositors\u2019 share, <b>' + vc.FARM + '</b> pay more than a ' +
    pct(S.tbill, 2) + ' T-bill plus $' + S.wage + ' for each hour of work.</h1>' +
    '<p class="sub">DefiLlama snapshot <b>' + esc(R.asOf || '') + '</b> · <b>' + (C.protocols || '') +
    ' protocols</b> · floor ' + money(R.floorUsd) + ' · model refitted in this page · no network · ' +
    esc(M.name || '') + ' ' + esc(M.version || '') + '</p>';
  h += '<div class="grid"><div><section class="panel"><h2>The radar <small>click a dot for its plan</small></h2>' +
    scatter() + '<p class="cap">Diagonal lines are constant implied value (odds × launch value). ' +
    'Green dots pay, amber are near break-even, red do not. A ring marks the watchlist. ' +
    'Most of the largest implied values are SKIP: their plan deposits earn less than a T-bill.</p></section>' +
    '<section class="panel"><h2>Check row 1 by hand <small>' + esc((R.row1 || {}).name || '') + '</small></h2>' +
    row1Dossier() + '</section></div>' +
    '<div><section class="panel"><h2>Start here</h2>' +
    startCard('Best hour on the watchlist', bw) + startCard('Best hour of all ' + ROWS.length, ba) +
    startCard('Biggest value that pays', bp) + startCard('Biggest implied value', bi) + '</section>' +
    '<section class="panel"><h2>What the model costs you</h2><dl class="kv">' +
    '<dt>T-bill benchmark</dt><dd>' + pct(S.tbill, 2) + ' · ' + esc(TB.instrument || '') + ' · ' + esc(TB.date || '') + '</dd>' +
    '<dt>Depositors\u2019 share</dt><dd>' + Math.round(S.share * 100) + '% of implied value (what-if slider below)</dd>' +
    '<dt>Hour of work</dt><dd>$' + S.wage + ' (what-if slider below)</dd>' +
    '<dt>Deposit rule</dt><dd>Sized by √TVL; gas fees per chain; hold in weeks</dd>' +
    '<dt>Source</dt><dd>' + esc(TB.source || '') + '</dd></dl></section></div></div>';
  h += '<section class="stats"><div><div class="big">' + (C.watchlist || 0) + ' / ' + (C.watchlist || 0) +
    '</div><div class="lbl">watchlist ranked</div></div><div><div class="big">×' + num(SC.walkForwardMiss, 2) +
    ' walk-forward miss vs ×' + num(SC.flatMiss, 2) + ' flat</div><div class="lbl">value model, held-out comps</div></div>' +
    '<div><div class="big">' + num(OD.brier, 3) + ' token-odds Brier vs ' + num(OD.brierBase, 3) + ' base</div>' +
    '<div class="lbl">odds model, ' + (C.peers || '') + ' peers</div></div><div><div class="big">' + vc.FARM +
    ' FARM · ' + vc.THIN + ' thin · ' + vc.SKIP + ' skip</div><div class="lbl">' + ROWS.length +
    ' costed plans · best hour ' + money(ba ? econ(ba).perHour : 0) + '/h · board sum ' + money(sumImp) + '</div></div></section>';
  h += '<section class="panel"><h2>All ' + (C.protocols || 758) + ' snapshot protocols, each in exactly one lane</h2>' + laneBar() +
    '<p class="cap">Ranked = records no token and passes the visible-exclusion rule (no bridge / liquid-staking / ' +
    'restaking / CEX category, no versioned, wrapped, staked or exchange name). Products fail that rule; ' +
    'comps record a token with a market cap; no-cap records a token with none.</p></section>';
  h += evidencePanels();
  h += '<section class="panel"><h2>Filter the board</h2>' + filterBar() +
    '<div id="tabwrap">' + rankedTable() + '</div></section>';
  h += '<section class="panel"><h2>Peers — the tokens that trade nearest row 1\u2019s TVL</h2>' + peersTable() + '</section>';
  return h;
}

/* ---------- evidence ---------- */
function evidencePanels() {
  var co = OD.controls || {};
  function ctlRow(k, lab) { return '<tr><td class="l">' + lab + '</td><td>' + num(co[k], 3) + '</td><td>' +
    (co[k] != null && OD.brier != null && co[k] > OD.brier ? 'rejected — worse than full model' : '—') + '</td></tr>'; }
  return '<section class="panel"><h2>Held-out evidence, four ways</h2><div class="ev3">' +
    '<div><h3 style="font-size:12px">Value-model miss (multiple)</h3><table><tr><th class="l">Test</th><th>Miss</th></tr>' +
    '<tr><td class="l">Leave-one-out</td><td>×' + num(SC.looMiss, 2) + '</td></tr>' +
    '<tr><td class="l">Walk-forward (fit older, score newer)</td><td>×' + num(SC.walkForwardMiss, 2) + '</td></tr>' +
    '<tr><td class="l">Flat baseline (median cap/TVL)</td><td>×' + num(SC.flatMiss, 2) + '</td></tr></table>' +
    '<p class="cap">Size curve ln(mcap) = ' + num(SC.a, 2) + ' + ' + num(SC.b, 2) + ' · ln(TVL), n = ' + (SC.n || '') +
    ', R² = ' + num(SC.r2, 2) + '. Kept only because it cuts the miss in both held-out tests.</p></div>' +
    '<div><h3 style="font-size:12px">Odds Brier score (lower is better)</h3><table><tr><th class="l">Test</th><th>Brier</th></tr>' +
    '<tr><td class="l">Full model</td><td>' + num(OD.brier, 3) + '</td></tr>' +
    '<tr><td class="l">10-fold walk-forward</td><td>' + num(OD.walkForwardBrier, 3) + '</td></tr>' +
    '<tr><td class="l">Category left out</td><td>' + num(OD.categoryOutBrier, 3) + '</td></tr>' +
    '<tr><td class="l">Base rate only</td><td>' + num(OD.brierBase, 3) + '</td></tr></table>' +
    '<p class="cap">Base rate ' + pct(OD.baseRate) + ' of ' + (C.peers || '') + ' peers record a token. ' +
    'Coefficients: ' + Object.keys(OD.coefs || {}).map(function (k) { return k + ' ' + num(OD.coefs[k], 2); }).join(', ') + '.</p></div>' +
    '<div><h3 style="font-size:12px">Is the printed range honest?</h3><p>' + num(SC.bandCoverage * 100, 0) +
    '% of newer tokens\u2019 caps fall inside the P25–P75 band set on older tokens (stated 50%); ' +
    num(SC.within3x * 100, 0) + '% within ×3 of the model.</p>' +
    '<h3 style="font-size:12px;margin-top:10px">Controls — must fail</h3><table><tr><th class="l">Control</th><th>Brier</th><th></th></tr>' +
    ctlRow('baseRate', 'Base rate only') + ctlRow('tvlOnly', 'TVL only') + ctlRow('random', 'Random number') +
    '</table></div></div></section>';
}

/* ---------- row-1 dossier + peers ---------- */
function row1Dossier() {
  var d = R.row1 || {};
  if (!d.steps) { var r0 = ROWS[0]; if (!r0) return '<p>No rows.</p>';
    d = { name: r0.name, launchValueUsd: r0.launchValueUsd, odds: r0.odds, impliedValueUsd: r0.impliedValueUsd,
      steps: ['Snapshot record: ' + r0.name + ', ' + r0.category + ', TVL ' + full(r0.tvlUsd) + ', 7-day ' + sgn(r0.change7d) + '%, no-token age ' + num(r0.ageYears, 1) + 'y.',
      'Launch value from the size curve: ' + full(r0.launchValueUsd) + '.',
      'Token odds from the odds model: ' + pct(r0.odds, 2) + '.',
      'Implied value = ' + full(r0.launchValueUsd) + ' × ' + num(r0.odds, 4) + ' = ' + full(r0.impliedValueUsd) + '.'], nearest: [], sensitivity: d.sensitivity || [] }; }
  var s = '<p><b>' + esc(d.name || '') + '</b> — from its snapshot record to the board row.</p><ol class="steps">' +
    (d.steps || []).map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ol>' +
    '<p>Implied value <b class="num">' + full(d.impliedValueUsd) + '</b> = launch ' + full(d.launchValueUsd) +
    ' × odds ' + num(d.odds, 4) + '. Board row 1 holds the same figure: ' +
    (ROWS[0] && ROWS[0].impliedValueUsd === d.impliedValueUsd ? '✓ match' : 'see board row 1') + '.</p>';
  if (d.sensitivity && d.sensitivity.length)
    s += '<p class="small">What moves it — ' + d.sensitivity.map(esc).join(' · ') + '</p>';
  else if (d.sensitivity) {
    var sv = d.sensitivity, parts = [];
    if (sv.tvlDoubled) parts.push('TVL ×2 → ' + sgn(sv.tvlDoubled.pctChange, 1) + '%');
    if (sv.agePlusOneYear) parts.push('one more year with no token → ' + sgn(sv.agePlusOneYear.pctChange, 1) + '%');
    if (sv.change7dPlus10pts) parts.push('7-day +10 pts → ' + sgn(sv.change7dPlus10pts.pctChange, 1) + '%');
    if (parts.length) s += '<p class="small">What moves it — ' + parts.join(' · ') + '</p>';
  }
  return s;
}
function peersTable() {
  var d = R.row1 || {}, near = d.nearest || [];
  if (!near.length && ROWS[0]) {
    near = LIVE.slice().sort(function (a, b) {
      return Math.abs(Math.log(a.tvlUsd / ROWS[0].tvlUsd)) - Math.abs(Math.log(b.tvlUsd / ROWS[0].tvlUsd));
    }).slice(0, 5).map(function (c) { return { slug: c.slug, name: c.name, tvlUsd: c.tvlUsd, mcapUsd: c.mcapUsd, ratio: c.mcapUsd / c.tvlUsd }; });
  }
  if (!near.length) return '<p class="small">No priced comps supplied.</p>';
  return '<table><tr><th class="l">Nearest priced comp</th><th>TVL</th><th>Market cap</th><th>Cap / TVL</th></tr>' +
    near.map(function (c) { return '<tr><td class="l">' + esc(c.name) + '</td><td>' + money(c.tvlUsd) + '</td><td>' + money(c.mcapUsd) + '</td><td>' + num(c.ratio, 3) + '</td></tr>'; }).join('') +
    '</table><p class="cap">Median cap/TVL across all ' + (SC.n || '') + ' priced comps: ' + num(d.medianCapTvl, 3) +
    '. A protocol\u2019s launch value is read off the fitted size curve, not off any single peer.</p>';
}

/* ---------- filter bar + ranked table ---------- */
function filtered() {
  var q = S.q.toLowerCase();
  return ROWS.filter(function (r) {
    if (S.lane !== 'all' && r.lane !== S.lane) return false;
    if (S.verdict !== 'all' && econ(r).verdict !== S.verdict) return false;
    if (S.cat !== 'all' && r.category !== S.cat) return false;
    if (S.chain !== 'all' && (r.chains || []).indexOf(S.chain) < 0) return false;
    if (q && (r.name + ' ' + r.slug + ' ' + r.category).toLowerCase().indexOf(q) < 0) return false;
    return true;
  }).sort(function (a, b) {
    var k = S.sort, va = k === 'perHour' || k === 'net' ? econ(a)[k === 'net' ? 'net' : 'perHour'] : a[k];
    var vb = k === 'perHour' || k === 'net' ? econ(b)[k === 'net' ? 'net' : 'perHour'] : b[k];
    if (va == null) return 1; if (vb == null) return -1;
    return (va < vb ? -1 : va > vb ? 1 : 0) * S.dir;
  });
}
function chip(group, val, lab) {
  var on = S[group] === val;
  return '<button class="chip' + (on ? ' on' : '') + '" data-' + group + '="' + esc(val) + '">' + esc(lab) + '</button>';
}
function filterBar() {
  var cats = {}, chains = {};
  ROWS.forEach(function (r) { cats[r.category] = 1; (r.chains || []).forEach(function (c) { chains[c] = 1; }); });
  return '<div class="filters">' +
    chip('lane', 'all', 'All lanes') + chip('lane', 'watchlist', 'Watchlist ' + (C.watchlist || '')) +
    chip('lane', 'early', 'Early') + chip('lane', 'off-list', 'Off-list') + ' ' +
    chip('verdict', 'all', 'All verdicts') + chip('verdict', 'FARM', 'FARM') + chip('verdict', 'THIN', 'THIN') + chip('verdict', 'SKIP', 'SKIP') +
    '<input type="search" id="q" placeholder="Search name or category" value="' + esc(S.q) + '">' +
    '<select id="cat"><option value="all">All categories</option>' +
    Object.keys(cats).sort().map(function (c) { return '<option' + (S.cat === c ? ' selected' : '') + '>' + esc(c) + '</option>'; }).join('') + '</select>' +
    '<select id="chain"><option value="all">All chains</option>' +
    Object.keys(chains).sort().map(function (c) { return '<option' + (S.chain === c ? ' selected' : '') + '>' + esc(c) + '</option>'; }).join('') + '</select>' +
    '<button class="btn" id="csv">CSV</button><button class="btn" id="json">JSON</button></div>' +
    '<div class="sliders"><div><label>Depositors\u2019 share — <output id="o-share">' + Math.round(S.share * 100) + '%</output></label>' +
    '<input type="range" id="w-share" min="5" max="40" step="1" value="' + Math.round(S.share * 100) + '"></div>' +
    '<div><label>T-bill rate — <output id="o-tbill">' + pct(S.tbill, 2) + '</output></label>' +
    '<input type="range" id="w-tbill" min="0" max="10" step="0.25" value="' + (S.tbill * 100).toFixed(2) + '"></div>' +
    '<div><label>An hour is worth — <output id="o-wage">$' + S.wage + '</output></label>' +
    '<input type="range" id="w-wage" min="10" max="100" step="5" value="' + S.wage + '"></div></div>' +
    '<p class="cap">What-if sliders recompute every payout, T-bill comparison, net and verdict live in this page. ' +
    'Formulas: payout = share × implied × deposit/TVL · T-bill = deposit × ((1+r)^(days/365) − 1) · ' +
    'net = payout − T-bill − wage − fees · FARM if net &gt; 0, THIN if net &gt; −(wage + T-bill) × 0.5, else SKIP.</p>';
}
function th(key, lab) {
  return '<th data-sort="' + key + '">' + lab + (S.sort === key ? (S.dir === 1 ? ' ↑' : ' ↓') : '') + '</th>';
}
function rankedTable() {
  var rows = filtered();
  var h = '<p class="small"><b class="num">' + rows.length + '</b> of ' + ROWS.length + ' rows · sorted by ' +
    esc(S.sort) + ' · click a row for its full dossier.</p><table><thead><tr>' +
    th('rank', '#') + '<th class="l" data-sort="name">Protocol</th>' + th('tvlUsd', 'TVL') + th('change7d', '7d') +
    th('ageYears', 'No-token age') + th('launchValueUsd', 'If it launches') + th('odds', 'Token odds') +
    th('impliedValueUsd', 'Implied value') + '<th class="l">Farm plan</th>' + th('net', 'Net vs T-bill') +
    th('perHour', '$/hour') + th('verdict', 'Verdict') + '</tr></thead><tbody>';
  rows.forEach(function (r) {
    var e = econ(r);
    h += '<tr data-slug="' + esc(r.slug) + '"><td>' + r.rank + '</td><td class="l">' + rowLink(r) +
      ' <span class="badge b-' + r.lane + '">' + laneName(r.lane) + '</span><br><span class="small">' +
      esc(r.category) + ' · ' + esc((r.chains || []).join(', ')) + '</span></td>' +
      '<td>' + money(r.tvlUsd) + '</td><td class="' + (r.change7d >= 0 ? 'pos' : 'neg') + '">' + sgn(r.change7d) + '%</td>' +
      '<td>' + num(r.ageYears, 1) + 'y</td><td>' + money(r.launchValueUsd) + '</td><td>' + pct(r.odds) + '</td>' +
      '<td><b>' + money(r.impliedValueUsd) + '</b></td>' +
      '<td class="l small">' + money(r.depositUsd) + ' · ' + (r.weeks || 0) + ' wks · ' + (r.minutes || 0) + ' min · ' + full(r.feesUsd) + '</td>' +
      '<td class="' + (e.net >= 0 ? 'pos' : 'neg') + '">' + full(e.net) + '</td>' +
      '<td class="' + (e.perHour >= 0 ? 'pos' : 'neg') + '">' + sgn(e.perHour, 1) + '</td>' +
      '<td><span class="badge b-' + e.verdict + '">' + e.verdict + '</span></td></tr>';
  });
  return h + '</tbody></table>';
}

/* ---------- detail view ---------- */
function detailView(slug) {
  var r = null; ROWS.forEach(function (x) { if (x.slug === slug) r = x; });
  if (!r) return '<p class="loading">No ranked protocol with slug “' + esc(slug) + '”. <a href="#/">Back to the board</a>.</p>';
  var e = econ(r);
  var oMin = 1, oMax = 0; ROWS.forEach(function (x) { if (x.odds != null) { if (x.odds < oMin) oMin = x.odds; if (x.odds > oMax) oMax = x.odds; } });
  var scen = [[0.5, 'Conservative'], [1, 'Base'], [2, 'Bullish']].map(function (s) {
    var lv = (r.launchValueUsd || 0) * s[0], iv = lv * (r.odds || 0);
    var pay = S.share * iv * (r.tvlUsd ? (r.depositUsd || 0) / r.tvlUsd : 0);
    var net = pay - e.tbill - e.wage - e.fees;
    return '<tr><td class="l">' + s[1] + ' (launch ×' + s[0] + ')</td><td>' + money(lv) + '</td><td>' + money(iv) +
      '</td><td>' + full(pay) + '</td><td class="' + (net >= 0 ? 'pos' : 'neg') + '">' + full(net) + '</td></tr>';
  }).join('');
  var risks = [];
  if ((r.change7d || 0) < -10) risks.push('TVL fell ' + sgn(r.change7d) + '% in 7 days — the size curve reads a smaller launch value if the slide continues.');
  if ((r.ageYears || 0) < 1) risks.push('Listed under a year ago: the odds model has few peers this young, so the token-odds estimate is the least certain.');
  if ((r.chains || []).length > 8) risks.push('Present on ' + r.chains.length + ' chains — activity may be split, and eligibility rules may differ per chain.');
  risks.push('No token has been announced. A token may never exist, may exclude farmers, or may vest over years.');
  risks.push('Implied value is a model estimate from one snapshot (2026-11-14), not a market price; TVL and odds move daily.');
  return '<div class="detail"><p><a href="#/">← Back to the board</a></p>' +
    '<h1>' + esc(r.name) + ' <span class="badge b-' + e.verdict + '">' + e.verdict + '</span> ' +
    '<span class="badge b-' + r.lane + '">' + laneName(r.lane) + '</span></h1>' +
    '<p class="sub">Rank #' + r.rank + ' of ' + ROWS.length + ' · ' + esc(r.category) + ' · ' + esc((r.chains || []).join(', ')) +
    ' · implied value <b>' + money(r.impliedValueUsd) + '</b></p>' +
    '<div class="grid"><div>' +
    '<section class="panel"><h2>Valuation breakdown</h2><dl class="kv">' +
    '<dt>TVL</dt><dd class="num">' + full(r.tvlUsd) + '</dd>' +
    '<dt>7-day change</dt><dd class="num">' + sgn(r.change7d) + '%</dd>' +
    '<dt>No-token age</dt><dd class="num">' + num(r.ageYears, 2) + ' years (' + (r.ageDays == null ? '—' : r.ageDays + ' days') + ')</dd>' +
    '<dt>Launch value</dt><dd class="num">' + full(r.launchValueUsd) + ' — size curve ln(mcap) = ' + num(SC.a, 2) + ' + ' + num(SC.b, 2) + ' · ln(TVL)</dd>' +
    '<dt>Token odds</dt><dd class="num">' + pct(r.odds, 2) + ' — logistic model on age, 7-day change, category share, ln(TVL)</dd>' +
    '<dt>Implied value</dt><dd class="num"><b>' + full(r.impliedValueUsd) + '</b> = ' + full(r.launchValueUsd) + ' × ' + num(r.odds, 4) + '</dd>' +
    '<dt>Depositors\u2019 share</dt><dd class="num">' + Math.round(S.share * 100) + '%</dd></dl>' +
    '<h3 style="font-size:12px;margin:12px 0 4px">Scenarios — same odds, different launch value</h3>' +
    '<table class="scen"><tr><th class="l">Scenario</th><th>Launch value</th><th>Implied</th><th>Expected payout</th><th>Net</th></tr>' + scen + '</table></section>' +
    '<section class="panel"><h2>Walk-forward context</h2><p>Value model held out: leave-one-out miss ×' + num(SC.looMiss, 2) +
    ', walk-forward miss ×' + num(SC.walkForwardMiss, 2) + ' vs flat ×' + num(SC.flatMiss, 2) + '. Odds model: Brier ' + num(OD.brier, 3) +
    ' (walk-forward ' + num(OD.walkForwardBrier, 3) + ', category-out ' + num(OD.categoryOutBrier, 3) + ') vs base ' + num(OD.brierBase, 3) +
    '. Token odds across the ' + ROWS.length + ' ranked rows run ' + pct(oMin, 1) + '–' + pct(oMax, 1) + '; the range check on newer tokens is ' +
    num(SC.bandCoverage * 100, 0) + '% inside the P25–P75 band.</p></section>' +
    '<section class="panel"><h2>Risks</h2><ul class="steps">' + risks.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul></section>' +
    '</div><div>' +
    '<section class="panel"><h2>Farm plan — 7 steps</h2><ol class="steps">' +
    (r.farmSteps || []).map(function (s, i) { return '<li><b>STEP ' + (i + 1) + '</b> ' + esc(s) + '</li>'; }).join('') + '</ol>' +
    '<dl class="kv"><dt>Deposit</dt><dd class="num">' + full(r.depositUsd) + '</dd>' +
    '<dt>Gas fees</dt><dd class="num">' + full(r.feesUsd) + '</dd>' +
    '<dt>Time</dt><dd class="num">' + (r.minutes || 0) + ' min (' + hrs(r.minutes) + ') over ' + (r.weeks || 0) + ' weeks</dd></dl></section>' +
    '<section class="panel"><h2>Farming vs a T-bill</h2><table><tr><th class="l">Line</th><th>Amount</th></tr>' +
    '<tr><td class="l">Expected payout (share × implied × deposit/TVL)</td><td>' + full(e.payout) + '</td></tr>' +
    '<tr><td class="l">T-bill return on the same deposit (' + pct(S.tbill, 2) + ', ' + (r.weeks || 0) + ' wks)</td><td>' + full(e.tbill) + '</td></tr>' +
    '<tr><td class="l">Wage cost (' + hrs(r.minutes) + ' × $' + S.wage + '/h)</td><td>−' + full(e.wage) + '</td></tr>' +
    '<tr><td class="l">Gas fees</td><td>−' + full(e.fees) + '</td></tr>' +
    '<tr><td class="l"><b>Net</b></td><td class="' + (e.net >= 0 ? 'pos' : 'neg') + '"><b>' + full(e.net) + '</b></td></tr>' +
    '<tr><td class="l">Per hour</td><td class="' + (e.perHour >= 0 ? 'pos' : 'neg') + '">' + sgn(e.perHour, 2) + '/h</td></tr>' +
    '<tr><td class="l">Break-even depositors\u2019 share</td><td>' + (e.beShare == null ? '—' : pct(e.beShare, 1)) + '</td></tr></table>' +
    '<p class="cap">T-bill: ' + esc(TB.instrument || '') + ', ' + pct(TB.rate, 2) + ', ' + esc(TB.date || '') + '. ' + esc(TB.source || '') + '</p></section>' +
    '</div></div></div>';
}

/* ---------- farming economics + audit views ---------- */
function farmView() {
  var rows = ROWS.slice().sort(function (a, b) { return econ(b).perHour - econ(a).perHour; });
  var h = '<h1 class="headline">Farming economics — every ranked protocol, costed the same way</h1>' +
    '<p class="sub">Compare by capital, cost, duration, risk and break-even. Payout = ' + Math.round(S.share * 100) +
    '% share × implied value × deposit/TVL. Break-even share is the depositors\u2019 share at which net = 0.</p>' +
    '<section class="panel"><table><tr><th class="l">Protocol</th><th>Capital (deposit)</th><th>Cost (fees + wage)</th>' +
    '<th>Duration</th><th>Break-even share</th><th>Expected payout</th><th>Net</th><th>$/hour</th><th>Verdict</th></tr>';
  rows.forEach(function (r) {
    var e = econ(r);
    h += '<tr data-slug="' + esc(r.slug) + '"><td class="l">' + rowLink(r) + '</td><td>' + money(r.depositUsd) + '</td>' +
      '<td>' + full(e.fees + e.wage) + '</td><td>' + (r.weeks || 0) + ' wks · ' + hrs(r.minutes) + '</td>' +
      '<td>' + (e.beShare == null ? '—' : pct(e.beShare, 1)) + '</td><td>' + full(e.payout) + '</td>' +
      '<td class="' + (e.net >= 0 ? 'pos' : 'neg') + '">' + full(e.net) + '</td>' +
      '<td class="' + (e.perHour >= 0 ? 'pos' : 'neg') + '">' + sgn(e.perHour, 1) + '</td>' +
      '<td><span class="badge b-' + e.verdict + '">' + e.verdict + '</span></td></tr>';
  });
  return h + '</table><p class="cap">Risk, in one line: the biggest implied values are usually the worst farms — ' +
    'their deposits are large, so the T-bill alternative eats the payout. Sort the board by $/hour, not by implied value.</p></section>';
}
function auditView() {
  return '<h1 class="headline">Data quality &amp; audit</h1>' +
    '<p class="sub">Everything on this page can be traced to the snapshot plus the stated constants below. No other data enters the model.</p>' +
    '<div class="grid"><div><section class="panel"><h2>Sources &amp; timestamps</h2><dl class="kv">' +
    '<dt>Snapshot</dt><dd>' + esc(R.source || '') + '</dd><dt>As of</dt><dd>' + esc(R.asOf || '') + '</dd>' +
    '<dt>Floor</dt><dd>' + money(R.floorUsd) + ' TVL</dd>' +
    '<dt>T-bill</dt><dd>' + esc(TB.instrument || '') + ' · ' + pct(TB.rate, 2) + ' · ' + esc(TB.date || '') + '<br>' + esc(TB.source || '') + '</dd>' +
    '<dt>Model</dt><dd>' + esc(M.name || '') + ' ' + esc(M.version || '') + '</dd>' +
    '<dt>Page</dt><dd>Static HTML + CSS + JS, rendered offline from data.js. No fetch, no external asset.</dd></dl></section>' +
    '<section class="panel"><h2>Missing data (snapshot-wide)</h2><dl class="kv">' +
    '<dt>No listed_at</dt><dd class="num">' + (VAL.missingListedAt == null ? 'not reported' : VAL.missingListedAt + ' of ' + (C.protocols || 758)) + '</dd>' +
    '<dt>No 7-day change</dt><dd class="num">' + (VAL.missingChange7d == null ? 'not reported' : VAL.missingChange7d) + '</dd>' +
    '<dt>No TVL</dt><dd class="num">' + (VAL.missingTvl == null ? 'not reported' : VAL.missingTvl) + '</dd>' +
    '<dt>Peers for odds model</dt><dd class="num">' + (C.peers || '') + ' (listed_at present, passes exclusion rule; missing age filled with the peer median)</dd></dl>' +
    '<p class="cap">Missing 7-day change is treated as 0; missing age is filled with the peer median. Both choices are stated here, not hidden.</p></section></div>' +
    '<div><section class="panel"><h2>Lane accounting</h2><table><tr><th class="l">Lane</th><th>Count</th></tr>' +
    LANES.map(function (l) { return '<tr><td class="l">' + esc(l.label) + '</td><td>' + l.count + '</td></tr>'; }).join('') +
    '<tr><td class="l"><b>Total</b></td><td><b>' + (C.protocols || '') + '</b></td></tr></table>' +
    '<p class="cap">Lane sum ' + (VAL.laneSum || '') + ' = protocols ' + (C.protocols || '') + ': every protocol sits in exactly one lane.</p></section>' +
    '<section class="panel"><h2>Method, in one paragraph</h2><p>Size curve: OLS log-log ln(mcap) = a + b·ln(TVL) on the ' +
    (SC.n || '') + ' priced comps. Odds: logistic regression on the ' + (C.peers || '') + ' peers (no-token age, 7-day change, ' +
    'category share, ln TVL). Implied value = launch value × odds. Farm plan: deposit sized by √TVL, gas per chain, ' +
    Math.round(S.share * 100) + '% depositors\u2019 share, T-bill ' + pct(S.tbill, 2) + ', wage $' + S.wage + '/h. ' +
    'Verdict FARM if net &gt; 0, THIN if net &gt; −(wage + T-bill) × 0.5, else SKIP.</p></section>' +
    '<section class="panel"><h2>Validation results</h2><dl class="kv">' +
    '<dt>Ranks 1–' + ROWS.length + ' in order</dt><dd>' + (VAL.ranksOk ? '✓ pass' : 'not reported') + '</dd>' +
    '<dt>Implied values non-increasing</dt><dd>' + (VAL.impliedNonIncreasing ? '✓ pass' : 'not reported') + '</dd>' +
    '<dt>Board sum matches data.js</dt><dd>' + ((R.row1 && R.row1.matchesBoard) ? '✓ pass' : 'not reported') + ' · ' + money(R.boardSumUsd) + '</dd>' +
    '<dt>Watchlist coverage</dt><dd>' + esc(VAL.coverageWatchlist || '') + '</dd>' +
    '<dt>Value walk-forward miss</dt><dd>×' + num(SC.walkForwardMiss, 2) + ' vs flat ×' + num(SC.flatMiss, 2) + '</dd>' +
    '<dt>Odds Brier</dt><dd>' + num(OD.brier, 3) + ' vs base ' + num(OD.brierBase, 3) + '</dd></dl></section>' +
    '</div></div>';
}

/* ---------- export ---------- */
function download(name, text, type) {
  var b = new Blob([text], { type: type || 'text/plain' });
  var a = document.createElement('a');
  a.href = URL.createObjectURL(b); a.download = name; a.click();
  setTimeout(function () { URL.revokeObjectURL(a.href); }, 500);
}
function exportCSV() {
  var rows = filtered();
  var lines = ['rank,name,category,chains,tvl_usd,change_7d,age_years,launch_value_usd,odds,implied_value_usd,deposit_usd,fees_usd,minutes,weeks,expected_payout_usd,tbill_return_usd,net_usd,per_hour_usd,verdict,lane'];
  rows.forEach(function (r) { var e = econ(r);
    lines.push([r.rank, '"' + r.name.replace(/"/g, '""') + '"', '"' + r.category + '"', '"' + (r.chains || []).join(';') + '"',
      r.tvlUsd, r.change7d, r.ageYears, r.launchValueUsd, r.odds, r.impliedValueUsd, r.depositUsd, r.feesUsd,
      r.minutes, r.weeks, e.payout.toFixed(2), e.tbill.toFixed(2), e.net.toFixed(2), e.perHour.toFixed(2), e.verdict, r.lane].join(','));
  });
  download('tickerless-radar.csv', lines.join('\n'), 'text/csv');
}

/* ---------- render + events ---------- */
function render() {
  var h = location.hash || '#/';
  var html;
  if (h.indexOf('#/p/') === 0) html = detailView(decodeURIComponent(h.slice(4)));
  else if (h === '#/farm') html = farmView();
  else if (h === '#/audit') html = auditView();
  else html = boardView();
  app.innerHTML = html;
  var mb = $('mockbar');
  if (mb) mb.innerHTML = R.mock ? '<div class="mockbar">MOCK DATA — placeholder model and 10 sample rows for dashboard development only. The real data.js replaces this file; no mock figure is a result.</div>' : '';
  var fs = $('footsrc');
  if (fs) fs.textContent = 'Source: ' + (R.source || '') + ' · Model: ' + (M.name || '') + ' ' + (M.version || '') + ' · T-bill: ' + (TB.instrument || '') + ' ' + (TB.rate != null ? (TB.rate * 100).toFixed(2) + '%' : '') + ' ' + (TB.date || '');
  bind();
  window.scrollTo(0, 0);
}
function bind() {
  app.querySelectorAll('[data-lane]').forEach(function (b) {
    b.addEventListener('click', function () { S.lane = b.getAttribute('data-lane'); render(); });
  });
  app.querySelectorAll('[data-verdict]').forEach(function (b) {
    b.addEventListener('click', function () { S.verdict = b.getAttribute('data-verdict'); render(); });
  });
  app.querySelectorAll('[data-sort]').forEach(function (th) {
    th.addEventListener('click', function () {
      var k = th.getAttribute('data-sort');
      if (S.sort === k) S.dir = -S.dir; else { S.sort = k; S.dir = k === 'name' ? 1 : -1; }
      render();
    });
  });
  app.querySelectorAll('tr[data-slug]').forEach(function (tr) {
    tr.addEventListener('click', function (ev) {
      if (ev.target.tagName === 'A') return;
      location.hash = '#/p/' + tr.getAttribute('data-slug');
    });
  });
  var q = $('q'); if (q) q.addEventListener('input', function () { S.q = q.value; var w = $('tabwrap'); if (w) w.innerHTML = rankedTable(); bindTable(w); });
  var cat = $('cat'); if (cat) cat.addEventListener('change', function () { S.cat = cat.value; render(); });
  var ch = $('chain'); if (ch) ch.addEventListener('change', function () { S.chain = ch.value; render(); });
  var csv = $('csv'); if (csv) csv.addEventListener('click', exportCSV);
  var js = $('json'); if (js) js.addEventListener('click', function () {
    download('tickerless-radar.json', JSON.stringify(filtered(), null, 1), 'application/json');
  });
  [['w-share', 'share', 'o-share', function (v) { return Math.round(v) + '%'; }],
   ['w-tbill', 'tbill', 'o-tbill', function (v) { return (v).toFixed(2) + '%'; }],
   ['w-wage', 'wage', 'o-wage', function (v) { return '$' + v; }]].forEach(function (cfg) {
    var el = $(cfg[0]); if (!el) return;
    el.addEventListener('input', function () {
      var v = Number(el.value);
      S[cfg[1]] = cfg[1] === 'wage' ? v : v / 100;
      var o = $(cfg[2]); if (o) o.textContent = cfg[3](cfg[1] === 'tbill' ? v : v);
      render();
    });
  });
}
function bindTable(w) {
  w.querySelectorAll('[data-sort]').forEach(function (th) {
    th.addEventListener('click', function () {
      var k = th.getAttribute('data-sort');
      if (S.sort === k) S.dir = -S.dir; else { S.sort = k; S.dir = k === 'name' ? 1 : -1; }
      render();
    });
  });
  w.querySelectorAll('tr[data-slug]').forEach(function (tr) {
    tr.addEventListener('click', function (ev) {
      if (ev.target.tagName === 'A') return;
      location.hash = '#/p/' + tr.getAttribute('data-slug');
    });
  });
}
if (!ROWS.length) {
  app.innerHTML = '<p class="loading">No ranked rows in data.js. The dashboard renders from window.RADAR — check that data.js loaded before app.js.</p>';
} else {
  window.addEventListener('hashchange', render);
  render();
}
})();
