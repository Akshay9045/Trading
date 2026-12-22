import { Lock, Clock, ShieldCheck, AlertTriangle, CheckCircle2, XCircle } from 'lucide-react'
import GlassCard from '../ui/GlassCard'
import { useDayPlan, planTicket } from '../../hooks/useDayPlan'
import { useTrading } from '../../context/TradingContext'
import { getATMStrike, getOptionPriceLevels } from '../../services/optionsEngine'
import { formatPrice } from '../../utils/formatters'

const fmtR = (r) => (r == null ? '—' : `${r > 0 ? '+' : ''}${r.toFixed(2)}R`)
const hhmm = (mins) => `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`

// Today's ONE decision for an index — locked at 09:45, never flips. Shows whether it's
// a proven setup, the levels, live option prices, the tested record and the live record.
const DayPlanCard = ({ symbol, spot, chain, delay = 0 }) => {
  const { plan, error } = useDayPlan(symbol)
  const { openTicket, mode } = useTrading()

  if (error && !plan) return (
    <GlassCard delay={delay} className="p-4 text-xs text-bear">Day plan unavailable: {error}</GlassCard>
  )
  if (!plan) return <div className="rounded-2xl border border-white/[0.08] bg-white/[0.03] animate-pulse h-40" />

  const { today, preview, rule, score, history, now } = plan
  const t = rule.test
  const call = today?.side === 'CALL'
  const dir = call ? 1 : -1

  // Where the plan stands right now (before the 15:15 score is in)
  const live = today && spot ? (spot - today.entry) * dir : null
  const liveState = today?.result ? today.result.how
    : today && spot && (dir > 0 ? spot <= today.stop : spot >= today.stop) ? 'stop'
    : today && spot && (dir > 0 ? spot >= today.target : spot <= today.target) ? 'target'
    : null
  const open = today && !today.result && !liveState && now.mins < 15 * 60 + 15

  // Option to buy now (ATM of the live price), with premium stop/target from the
  // remaining index distance to the plan's levels.
  const strike = open && spot ? getATMStrike(spot, symbol) : null
  const lv = strike ? getOptionPriceLevels({
    symbol, spot, strike, optionType: today.side,
    pointsTarget: Math.abs(today.target - spot), pointsSL: Math.abs(spot - today.stop), optionChain: chain,
  }) : null
  const levels = lv ? { ...lv, strike } : null

  return (
    <GlassCard delay={delay} className={`p-5 border ${today?.proven ? 'border-bull/40' : 'border-hold/30'}`}>
      <div className="flex items-center gap-2 mb-3">
        <Lock size={13} className="text-primary-400" />
        <span className="text-[11px] font-bold uppercase tracking-wider text-gray-300">Today's plan · {symbol}</span>
        <span className="text-[10px] text-gray-500">one decision at 09:45 · never flips</span>
      </div>

      {!today ? (
        <div className="space-y-2">
          <div className="flex items-center gap-2 text-sm text-gray-300"><Clock size={14} /> Decision at 09:45</div>
          {preview && (
            <div className="text-xs text-gray-500">
              Leaning <span className={preview.side === 'CALL' ? 'text-bull' : 'text-bear'}>{preview.side}</span> right now
              ({preview.movePct > 0 ? '+' : ''}{preview.movePct}% from yesterday's close). This can still change until 09:45.
            </div>
          )}
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <div className={`text-2xl font-black tracking-wide ${call ? 'text-bull' : 'text-bear'}`}>BUY {today.side}</div>
            {today.proven ? (
              <span className="flex items-center gap-1 px-2.5 py-1 rounded-full bg-bull/15 border border-bull/40 text-bull text-[11px] font-bold">
                <ShieldCheck size={12} /> PROVEN SETUP
              </span>
            ) : (
              <span className="flex items-center gap-1 px-2.5 py-1 rounded-full bg-hold/15 border border-hold/40 text-hold text-[11px] font-bold">
                <AlertTriangle size={12} /> NO PROVEN EDGE TODAY
              </span>
            )}
            <span className="text-[11px] text-gray-500 font-mono">moved {today.movePct > 0 ? '+' : ''}{today.movePct}% by 09:45</span>
          </div>
          <p className="text-[11px] text-gray-400 mt-1.5">
            {today.proven
              ? `The move is ≥ ${rule.minMovePct}%, the setup that made money in every year tested on ${symbol}.`
              : !rule.proven
                ? `This rule did not hold up on recent ${symbol} data, so it's shown as a lean only — skip or trade tiny size.`
                : `The move is under ${rule.minMovePct}%, so today isn't a qualifying day — skip or trade tiny size.`}
          </p>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mt-3 text-center">
            {[
              { l: 'Entry (09:45)', v: today.entry, c: 'text-white' },
              { l: 'Stop', v: today.stop, c: 'text-bear' },
              { l: 'Target', v: today.target, c: 'text-bull' },
              { l: 'Exit by', v: null, txt: rule.exitAt, c: 'text-gray-300' },
            ].map(x => (
              <div key={x.l} className="rounded-lg bg-white/[0.04] py-2">
                <div className="text-[10px] text-gray-500">{x.l}</div>
                <div className={`text-sm font-mono font-bold ${x.c}`}>{x.txt || `₹${formatPrice(x.v)}`}</div>
              </div>
            ))}
          </div>

          {/* Status */}
          <div className="mt-3 text-xs font-mono">
            {today.result ? (
              <span className={today.result.win ? 'text-bull' : 'text-bear'}>
                {today.result.win ? <CheckCircle2 size={12} className="inline mr-1" /> : <XCircle size={12} className="inline mr-1" />}
                Finished: {today.result.how === 'stop' ? 'stop hit' : today.result.how === 'target' ? 'target hit' : 'closed at 15:15'} · {fmtR(today.result.R)}
              </span>
            ) : liveState ? (
              <span className={liveState === 'target' ? 'text-bull' : 'text-bear'}>{liveState === 'target' ? 'Target reached' : 'Stop reached'} — this plan is done for today.</span>
            ) : now.mins >= 15 * 60 + 15 ? (
              <span className="text-gray-400">Past 15:15 — exit any open position. Scored shortly.</span>
            ) : (
              <span className={live >= 0 ? 'text-bull' : 'text-bear'}>
                In progress · {symbol} {spot ? `₹${formatPrice(spot)}` : '…'} ({live >= 0 ? '+' : ''}{live?.toFixed(0)} pts from entry)
              </span>
            )}
          </div>

          {open && levels && (
            <div className={`mt-3 rounded-xl border p-3 ${call ? 'bg-bull/10 border-bull/30' : 'bg-bear/10 border-bear/30'}`}>
              <div className="text-[10px] text-gray-500 uppercase tracking-wider">Option to buy now</div>
              <div className={`text-lg font-black font-mono ${call ? 'text-bull' : 'text-bear'}`}>
                {symbol} {strike} {call ? 'CE' : 'PE'} <span className="text-sm text-white">@ ₹{levels.premium.toFixed(2)}</span>
                <span className="text-[10px] text-gray-500 ml-1">{levels.source === 'live' ? '(live)' : '(estimated)'}</span>
              </div>
              <div className="text-[11px] font-mono text-gray-400 mt-0.5">
                Sell at target ≈ <span className="text-bull">₹{levels.premiumTarget.toFixed(2)}</span> · at stop ≈ <span className="text-bear">₹{levels.premiumSL.toFixed(2)}</span> · or at {rule.exitAt}
              </div>
              <button onClick={() => openTicket(planTicket(today, spot, levels))}
                className={`mt-2 w-full py-2 rounded-lg text-sm font-bold ${call ? 'bg-bull text-dark-400' : 'bg-bear text-white'}`}>
                Review &amp; place order ({mode === 'live' ? 'LIVE' : 'paper'})
              </button>
            </div>
          )}
        </>
      )}

      {/* Tested record */}
      <div className="mt-4 pt-3 border-t border-white/[0.06] grid grid-cols-1 sm:grid-cols-2 gap-3 text-[11px]">
        <div>
          <div className="text-gray-500 uppercase tracking-wider text-[10px] mb-1">3-year test · {rule.period}</div>
          <div className="font-mono text-gray-300">
            {t.allTrades} trades · {t.allWin}% wins · <span className={t.allR > 0 ? 'text-bull' : 'text-bear'}>{fmtR(t.allR)}</span>/trade
          </div>
          <div className="font-mono text-gray-500">
            unseen data: {t.unseenTrades} trades · {t.unseenWin}% · <span className={t.unseenR > 0 ? 'text-bull' : 'text-bear'}>{fmtR(t.unseenR)}</span>
          </div>
          <div className="font-mono text-gray-600">by year: {Object.entries(t.years).map(([y, r]) => `${y} ${fmtR(r)}`).join(' · ')}</div>
          <div className="text-gray-600 mt-1">Fewer than half the trades win; it pays because winners are about 2× the losers.</div>
        </div>
        <div>
          <div className="text-gray-500 uppercase tracking-wider text-[10px] mb-1">Recent days (scored automatically)</div>
          <div className="font-mono text-gray-300">
            {rule.proven
              ? <>proven days: {score.proven.n ? <>{score.proven.n} · {score.proven.win}% wins · <span className={score.proven.avgR > 0 ? 'text-bull' : 'text-bear'}>{fmtR(score.proven.avgR)}</span></> : 'none yet'}</>
              : <>all days: {score.all.n ? <>{score.all.n} · {score.all.win}% wins · <span className={score.all.avgR > 0 ? 'text-bull' : 'text-bear'}>{fmtR(score.all.avgR)}</span></> : 'none yet'}</>}
          </div>
          <div className="flex flex-wrap gap-1 mt-1.5">
            {history.filter(p => p.result).slice(0, 12).map(p => (
              <span key={p.date} title={`${p.date} ${p.side} ${p.movePct}% · ${p.result.how}`}
                className={`px-1.5 py-0.5 rounded font-mono text-[10px] border ${p.proven ? 'border-white/30' : 'border-transparent opacity-60'}
                  ${p.result.win ? 'bg-bull/15 text-bull' : 'bg-bear/15 text-bear'}`}>
                {p.date.slice(8)} {p.side === 'CALL' ? '▲' : '▼'} {fmtR(p.result.R)}
              </span>
            ))}
          </div>
          <div className="text-gray-600 mt-1">Outlined = proven days. Days before you ran the app are replayed from Groww candles.</div>
        </div>
      </div>
    </GlassCard>
  )
}

export default DayPlanCard
