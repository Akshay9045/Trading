import { useState, useEffect } from 'react'
import axios from 'axios'

// Today's locked day plan for one index (server/dayPlan.js). Refreshes every minute;
// the decision itself never changes once made at 09:45.
export const useDayPlan = (symbol, pollMs = 60_000) => {
  const [plan, setPlan] = useState(null)
  const [error, setError] = useState(null)

  useEffect(() => {
    let active = true
    const load = () => axios.get('/api/dayplan', { params: { symbol }, timeout: 30000 })
      .then(({ data }) => { if (active) { setPlan(data); setError(null) } })
      .catch(err => { if (active) setError(err.response?.data?.error || err.message) })
    load()
    const id = setInterval(load, pollMs)
    return () => { active = false; clearInterval(id) }
  }, [symbol, pollMs])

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
