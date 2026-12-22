import { useState, useEffect } from 'react'
import axios from 'axios'
import { useApp } from '../context/AppContext'

// Today's locked day plan for one index (server/dayPlan.js). Loads on open and on refresh;
// `pollMs` (only the buy-alert watcher passes it) re-checks on a timer.
// The decision itself never changes once made at 09:45.
export const useDayPlan = (symbol, pollMs = 0) => {
  const [plan, setPlan] = useState(null)
  const [error, setError] = useState(null)
  const { refreshTick } = useApp()

  useEffect(() => {
    let active = true
    const load = () => axios.get('/api/dayplan', { params: { symbol }, timeout: 30000 })
      .then(({ data }) => { if (active) { setPlan(data); setError(null) } })
      .catch(err => { if (active) setError(err.response?.data?.error || err.message) })
    load()
    const id = pollMs ? setInterval(load, pollMs) : null
    return () => { active = false; clearInterval(id) }
  }, [symbol, pollMs, refreshTick])

  return { plan, error }
}

// Option prices for the plan from where the index is NOW: buy at the live premium,
// stop/target premiums from the remaining index distance to the plan's levels.
export const planTicket = (today, spot, levels) => ({
  underlying:   today.symbol,
  strike:       levels?.strike,
  optionType:   today.side === 'CALL' ? 'CE' : 'PE',
  slOffset:     levels ? Math.max(0.05, levels.premium - levels.premiumSL) : today.riskPts * 0.5,
  targetOffset: levels ? Math.max(0.05, levels.premiumTarget - levels.premium) : today.riskPts * 2 * 0.5,
  suggestedLots: 1,
})
