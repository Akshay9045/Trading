// ── Day plan: ONE locked decision per index per day ────────────────────────
// Rule (intraday momentum — Gao, Han, Li & Zhou; tested here on 3 years of Groww
// 15m data, Sep 2023 – Sep 2026, choosing settings on the older 60% and judging on
// the newest 40%):
//   at 09:45, the move from yesterday's close (overnight gap + first half hour)
//   sets the side. Entry at the 09:45 price, stop 0.3 × daily ATR, target
//   2 × the stop distance, exit at 15:15 if neither is hit.
// The decision depends only on 09:15–09:45 candles, so once made it never changes.
// Every plan is scored after 15:15 and kept as the app's live track record.
import fs from 'fs'
import { growwGet } from './groww.js'
import { dataPath } from './paths.js'

export const DAY_RULE = {
  minMovePct: 0.4, stopAtr: 0.3, targetR: 2, decideAt: '09:45', exitAt: '15:15',
  // Proven = positive on data the rule was not tuned on, in every year tested.
  BANKNIFTY: {
    proven: true,
    test: { allTrades: 308, allWin: 46, allR: 0.06, unseenTrades: 115, unseenWin: 47, unseenR: 0.06,
            years: { 2023: 0.07, 2024: 0.02, 2025: 0.09, 2026: 0.08 } },
  },
  NIFTY: {
    proven: false,
    test: { allTrades: 261, allWin: 50, allR: 0.07, unseenTrades: 113, unseenWin: 52, unseenR: -0.03,
            years: { 2023: 0.29, 2024: 0.18, 2025: 0.0, 2026: -0.03 } },
  },
  period: 'Sep 2023 – Sep 2026',
}
// Round-trip cost in index points (option spread + fees ÷ delta 0.5), as in the test
const COST_PTS = { NIFTY: 3, BANKNIFTY: 6 }
const GROWW_SYMBOL = { NIFTY: 'NIFTY', BANKNIFTY: 'BANKNIFTY' }
const FILE = dataPath('dayplans.json')

const istParts = (t) => {
  const d = new Date((Number(t) + 5.5 * 3600) * 1000)
  return { date: d.toISOString().slice(0, 10), mins: d.getUTCHours() * 60 + d.getUTCMinutes() }
}
const nowIst = () => istParts(Date.now() / 1000)
const growwFmtTime = (d) => new Date(d.getTime() + 5.5 * 3600 * 1000).toISOString().slice(0, 19).replace('T', ' ')

async function candles(symbol, intervalMins, days) {
  const end = new Date(), start = new Date(end.getTime() - days * 86400_000)
  const j = await growwGet(`/v1/historical/candle/range?exchange=NSE&segment=CASH&trading_symbol=${GROWW_SYMBOL[symbol]}`
    + `&start_time=${encodeURIComponent(growwFmtTime(start))}&end_time=${encodeURIComponent(growwFmtTime(end))}&interval_in_minutes=${intervalMins}`)
  return (j.payload?.candles || [])
    .map(c => ({ time: Number(c[0]), open: c[1], high: c[2], low: c[3], close: c[4] }))
    .filter(c => c.close > 0)
}

const ema = (vals, n) => {
  const k = 2 / (n + 1), out = []
  let e = null
  vals.forEach((v, i) => { e = i < n - 1 ? null : e == null ? vals.slice(0, n).reduce((a, b) => a + b, 0) / n : v * k + e * (1 - k); out.push(e) })
  return out
}

// Everything known before `date` opens: previous close, daily ATR(14), daily trend
function priorContext(daily, date) {
  const prior = daily.filter(c => istParts(c.time).date < date)
  if (prior.length < 52) return null
  const closes = prior.map(c => c.close)
  const tr = prior.map((c, i) => i ? Math.max(c.high - c.low, Math.abs(c.high - prior[i - 1].close), Math.abs(c.low - prior[i - 1].close)) : c.high - c.low)
  const atr = tr.slice(-14).reduce((a, b) => a + b, 0) / 14
  const e20 = ema(closes, 20).at(-1), e50 = ema(closes, 50).at(-1), last = closes.at(-1)
  const trend = last > e50 && e20 > e50 ? 'up' : last < e50 && e20 < e50 ? 'down' : 'flat'
  return { prevClose: last, atr, trend }
}

// The decision for one day from its 15m session bars (09:15 …). null until the
// 09:30 candle has closed (09:45) — `complete` says whether it has, for today.
function decide(symbol, date, bars, ctx, complete) {
  const b915 = bars.find(b => b.mins === 9 * 60 + 15), b930 = bars.find(b => b.mins === 9 * 60 + 30)
  if (!b915 || !b930 || !ctx || !complete) return null
  const movePct = (b930.close - ctx.prevClose) / ctx.prevClose * 100
  const dir = movePct >= 0 ? 1 : -1
  const entry = b930.close, risk = DAY_RULE.stopAtr * ctx.atr   // the 09:45 price
  const rule = DAY_RULE[symbol]
  return {
    symbol, date,
    side: dir > 0 ? 'CALL' : 'PUT',
    movePct: Number(movePct.toFixed(2)),
    qualifies: Math.abs(movePct) >= DAY_RULE.minMovePct,
    proven: rule.proven && Math.abs(movePct) >= DAY_RULE.minMovePct,
    entry: Number(entry.toFixed(2)),
    stop: Number((entry - dir * risk).toFixed(2)),
    target: Number((entry + dir * DAY_RULE.targetR * risk).toFixed(2)),
    riskPts: Number(risk.toFixed(2)),
    prevClose: ctx.prevClose, dailyAtr: Number(ctx.atr.toFixed(2)), dailyTrend: ctx.trend,
    result: null,
  }
}

// Score after 15:15: stop / target / time exit at the 15:00 bar's close
function score(plan, bars) {
  const last = bars.find(b => b.mins === 15 * 60)
  if (!last) return null
  const dir = plan.side === 'CALL' ? 1 : -1
  let exit = last.close, how = 'time'
  for (const b of bars.filter(b => b.mins >= 9 * 60 + 45 && b.mins <= 15 * 60)) {
    const hitS = dir > 0 ? b.low <= plan.stop : b.high >= plan.stop
    const hitT = dir > 0 ? b.high >= plan.target : b.low <= plan.target
    if (hitS) { exit = plan.stop; how = 'stop'; break }        // same-bar tie → stop
    if (hitT) { exit = plan.target; how = 'target'; break }
  }
  const pts = (exit - plan.entry) * dir - COST_PTS[plan.symbol]
  return { exit: Number(exit.toFixed(2)), how, pts: Number(pts.toFixed(2)), R: Number((pts / plan.riskPts).toFixed(2)), win: pts > 0 }
}

const load = () => { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')) } catch { return {} } }
const save = (s) => { fs.mkdirSync(dataPath(), { recursive: true }); fs.writeFileSync(FILE, JSON.stringify(s, null, 1)) }

const summary = (list) => {
  const done = list.filter(p => p.result)
  const n = done.length, w = done.filter(p => p.result.win).length
  return { n, win: n ? Math.round(w / n * 100) : null, avgR: n ? Number((done.reduce((a, p) => a + p.result.R, 0) / n).toFixed(2)) : null }
}

const cache = new Map()   // symbol → { ts, value } (Groww calls are rate-limited)

export async function getDayPlan(symbol) {
  symbol = String(symbol || '').toUpperCase()
  if (!GROWW_SYMBOL[symbol]) throw new Error(`No day plan for ${symbol}`)
  const hit = cache.get(symbol)
  if (hit && Date.now() - hit.ts < 30_000) return hit.value

  const [daily, intraday] = await Promise.all([candles(symbol, 1440, 400), candles(symbol, 15, 30)])
  const days = new Map()
  for (const c of intraday) {
    const { date, mins } = istParts(c.time)
    if (mins < 9 * 60 + 15 || mins >= 15 * 60 + 30) continue
    ;(days.get(date) || days.set(date, []).get(date)).push({ ...c, mins })
  }

  // Decide (and score) every day we have bars for. Past days the server wasn't running
  // for are filled in from the same candles and marked as replayed.
  const store = load()
  const now = nowIst()
  let changed = false
  for (const [date, bars] of days) {
    const key = `${symbol}|${date}`
    if (!store[key]) {
      const complete = date < now.date || now.mins >= 9 * 60 + 45
      const plan = decide(symbol, date, bars, priorContext(daily, date), complete)
      if (!plan) continue
      plan.lockedAt = new Date().toISOString()
      plan.source = date === now.date ? 'live' : 'replay'
      store[key] = plan
      changed = true
    }
    const p = store[key]
    if (!p.result && (date < now.date || now.mins >= 15 * 60 + 15)) {
      const r = score(p, bars)
      if (r) { p.result = r; changed = true }
    }
  }
  if (changed) save(store)

  const mine = Object.values(store).filter(p => p.symbol === symbol).sort((a, b) => a.date < b.date ? 1 : -1)
  const today = mine.find(p => p.date === now.date) || null
  const todayBars = days.get(now.date) || []
  const lastBar = todayBars.at(-1)
  const ctx = priorContext(daily, now.date)
  const value = {
    symbol, rule: { ...DAY_RULE, ...DAY_RULE[symbol], BANKNIFTY: undefined, NIFTY: undefined },
    now: { date: now.date, mins: now.mins },
    today,
    // Before 09:45: where it's leaning right now (not a decision yet)
    preview: !today && lastBar && ctx ? {
      movePct: Number(((lastBar.close - ctx.prevClose) / ctx.prevClose * 100).toFixed(2)),
      side: lastBar.close >= ctx.prevClose ? 'CALL' : 'PUT',
    } : null,
    history: mine.slice(0, 30),
    score: {
      proven: summary(mine.filter(p => p.proven)),
      all: summary(mine),
      liveOnly: summary(mine.filter(p => p.source === 'live')),
    },
  }
  cache.set(symbol, { ts: Date.now(), value })
  return value
}
