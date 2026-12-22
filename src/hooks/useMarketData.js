import { useState, useEffect, useCallback, useRef, useMemo } from 'react'
import { useApp } from '../context/AppContext'
import { fetchCandles, fetchQuote, fetchOptionChain } from '../services/apiService'
import { generateSignal } from '../services/signalEngine'
import { runBacktest } from '../services/backtestEngine'
import { calculateEMA } from '../utils/indicators'
import { loadExpiries, subscribeExpiries, getNextExpiry, getMonthlyExpiry, getExpirySource } from '../services/optionsEngine'

// Calibration: replace the engine's arbitrary "confidence" with the REAL win rate
// measured by backtesting this same signal logic over the loaded candles. We attach
// both the per-direction win rate/expectancy and the win rate for this signal's
// confidence bucket. `calibrated` is true only when we have enough samples to trust.
const MIN_BUCKET_SAMPLES = 8

// `signalOpts` MUST match the options used to generate `signal`, so the backtest
// takes trades in the same way (e.g. always-trade / no trend filter). Otherwise the
// live signal's direction may have zero backtested trades → a blank "n=0" display.
// btOpts: extra runBacktest options (e.g. horizon = bars a trade may be held)
export const calibrateSignal = (signal, candles, signalOpts = {}, btOpts = {}) => {
  if (!signal || signal.type === 'HOLD' || !candles || candles.length < 90) return signal
  let bt
  try { bt = runBacktest(candles, { ...btOpts, signalOpts }) } catch { return signal }
  if (!bt) return signal

  // Use THIS direction's own backtested trades — consistent numbers, no all-directions
  // bucket mismatch. `calibrated` is true only when this direction has enough samples.
  const dir      = signal.type === 'BUY' ? bt.byDirection.CALL : bt.byDirection.PUT
  const decided  = dir.decided || 0
  const enough   = decided >= MIN_BUCKET_SAMPLES

  return {
    ...signal,
    signalStrength:  signal.confidence,                                        // keep the raw formula score
    backtestWinRate: enough ? Math.round(dir.winRate * 100) : null,            // real win rate, this direction
    backtestSamples: decided,
    bucketWinRate:   enough ? Math.round(dir.winRate * 100) : null,            // (kept for callers) same source now
    bucketSamples:   decided,
    expectancy:      enough ? parseFloat(dir.expectancy.toFixed(2)) : null,    // avg R per trade, after costs
    calibrated:      enough,
  }
}

// Engine settings that always pick a side (CALL or PUT) instead of HOLD. The quality of
// the pick is reported separately (backtested win rate + grade), never hidden.
export const ALWAYS_SIGNAL_OPTS = { alwaysSignal: true, adxMin: 0, trendFilter: false, targetATR: 1, stopATR: 1 }

// Like useMarketData, but `signal` is always BUY or SELL, calibrated by backtesting
// the same always-signal rules (so its win rate describes exactly this pick).
export const useDirectionalSignal = (symbol, timeframe = '1D') => {
  const data = useMarketData(symbol, timeframe)
  const signal = useMemo(() => {
    if (!data.candles?.length) return null
    return calibrateSignal(generateSignal(data.candles, ALWAYS_SIGNAL_OPTS), data.candles, ALWAYS_SIGNAL_OPTS)
  }, [data.candles])
  return { ...data, signal }
}

export const useMarketData = (symbol, timeframe = '1D') => {
  const [candles, setCandles] = useState([])
  const [quote, setQuote] = useState(null)
  const [signal, setSignal] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const latestLoad = useRef(0)   // a slower earlier load must not overwrite a newer one

  const load = useCallback(async () => {
    const loadId = ++latestLoad.current
    setLoading(true)
    setError(null)

    // Fetch candles and quote independently so one failure doesn't block both
    const [candleResult, quoteResult] = await Promise.allSettled([
      fetchCandles(symbol, timeframe, 200),
      fetchQuote(symbol),
    ])

    if (loadId !== latestLoad.current) return

    if (quoteResult.status === 'fulfilled') {
      setQuote(quoteResult.value)
    }

    if (candleResult.status === 'fulfilled') {
      setCandles(candleResult.value)
      setSignal(calibrateSignal(generateSignal(candleResult.value), candleResult.value))
    } else {
      // Drop the previous load's candles: they may be a different timeframe or symbol
      setCandles([])
      setSignal(null)
      // Only show error if quote also failed — candle failure alone is non-fatal
      if (quoteResult.status === 'rejected') {
        setError(quoteResult.reason?.message || 'Failed to load market data')
      }
      // Candle-only failure: log quietly, signal stays null, quote still usable
      console.warn('[useMarketData] Candles unavailable:', candleResult.reason?.message)
    }

    setLoading(false)
  }, [symbol, timeframe])

  // Fetch on mount and whenever symbol/timeframe changes. NO auto-poll — candles
  // for 15m/daily timeframes don't change minute-to-minute, and constant polling
  // is what kept re-poking Groww's token endpoint during a rate-limit cooldown.
  // Use the returned `refresh` (the manual button) to pull fresh data on demand.
  const { refreshTick } = useApp()
  useEffect(() => {
    load()
    return () => { latestLoad.current++ }
  }, [load, refreshTick])

  return { candles, quote, signal, loading, error, refresh: load }
}

// Fetches the live option chain (real premiums + IV) for the next weekly expiry.
// `spot` is used to locate the ATM strike for IV; pass the live quote price.
// Returns null until loaded or if the chain is unavailable (engine then falls
// back to estimated premiums).
// `refreshKey` (optional) — pass a value that changes when the user clicks refresh
// to re-pull the chain on demand. It also reloads on the app-wide refresh (refreshTick).
// `pollMs` is ignored: no timer, since Railway bills every byte the API sends.
export const useOptionChain = (symbol, spot, refreshKey = 0, pollMs = 0) => {   // eslint-disable-line no-unused-vars
  const [chain, setChain] = useState(null)
  const { refreshTick } = useApp()
  const spotRef = useRef(spot)
  spotRef.current = spot

  useEffect(() => {
    let active = true
    const load = async () => {
      try {
        const data = await fetchOptionChain(symbol, spotRef.current)
        if (active) setChain(data)
      } catch (err) {
        if (active) setChain(null)
        console.warn('[useOptionChain] unavailable, using estimated premiums:', err.message)
      }
    }
    load()
    return () => { active = false }
  }, [symbol, refreshKey, refreshTick])   // spot excluded — avoids refetch on every price tick. No timer (pollMs ignored)

  return chain
}

// Next/monthly expiry for a symbol from Groww's instrument list. Re-renders the
// caller once the real dates arrive; until then (or if the server is down) the
// values are calculated and `source` is 'calculated'.
export const useExpiries = (symbol) => {
  const [, setVersion] = useState(0)

  useEffect(() => {
    const unsubscribe = subscribeExpiries(() => setVersion(v => v + 1))
    loadExpiries(symbol)
    return unsubscribe
  }, [symbol])

  return {
    next:    getNextExpiry(symbol),
    monthly: getMonthlyExpiry(symbol),
    source:  getExpirySource(symbol),
  }
}

// Daily-trend read for higher-timeframe alignment. Fetches 1D candles once and
// returns 'up' | 'down' | 'flat' from price vs EMA20/EMA50. Intraday signals pass
// this as `higherTrend` so 5m/15m follow the Daily instead of contradicting it.
export const useDailyTrend = (symbol) => {
  const [trend, setTrend] = useState(null)

  useEffect(() => {
    let active = true
    fetchCandles(symbol, '1D', 200)
      .then(candles => {
        if (!active) return
        const closes = candles.map(c => c.close)
        const e20 = calculateEMA(closes, 20)
        const e50 = calculateEMA(closes, 50)
        const i   = closes.length - 1
        const px = closes[i], a = e20[i], b = e50[i]
        if (a == null || b == null) { setTrend('flat'); return }
        setTrend(px > b && a > b ? 'up' : px < b && a < b ? 'down' : 'flat')
      })
      .catch(() => { if (active) setTrend(null) })
    return () => { active = false }
  }, [symbol])

  return trend
}

// Loads on open and on refresh only (intervalMs is ignored: no timer, Railway bills every byte sent)
export const useRealtimeQuote = (symbol, intervalMs = 0) => {   // eslint-disable-line no-unused-vars
  const [quote, setQuote] = useState(null)
  const { refreshTick } = useApp()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)

  useEffect(() => {
    let active = true
    const refresh = async () => {
      try {
        const data = await fetchQuote(symbol)
        if (active) { setQuote(data); setLoading(false); setError(null) }
      } catch (err) {
        if (active) { setError(err.message); setLoading(false) }
      }
    }
    refresh()
    return () => { active = false }
  }, [symbol, refreshTick])

  return { quote, loading, error }
}
