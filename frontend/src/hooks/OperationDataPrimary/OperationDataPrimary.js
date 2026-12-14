import { useEffect, useMemo, useRef, useContext, useState } from 'react'
import { ContextGraphics } from '../../ContextGraphics/ContextGraphics'
import { useEngineFeed } from '../../engine/useEngine.js';

// ======================|HELPERS|====================== //
const normalizeTrendGroups = (trend) => {
  if (!trend) return []
  const collection = trend?.data ?? trend
  const groups = Array.isArray(collection) ? collection : [collection]
  return groups.flatMap((group, index) => {
    if (Array.isArray(group)) {
      return [{ symbol: `SYMBOL_${index + 1}`, movements: group }]
    }
    if (Array.isArray(group?.movements)) {
      return [{ symbol: group.symbol || `SYMBOL_${index + 1}`, movements: group.movements }]
    }
    return []
  })
}

const parseTimestamp = (time) => {
  if (typeof time === 'number') return time
  if (!time) return 0
  const parsed = new Date(time).getTime()
  return isNaN(parsed) ? 0 : parsed
}

// Extrai só o dia (YYYY-MM-DD) de um timestamp/candle
const getDayKey = (time) => {
  if (!time) return null
  if (typeof time === 'number') {
    const d = new Date(time)
    return isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10)
  }
  const str = String(time)
  // Formatos tipo "2020-12-31 21:20:00" ou "2020-12-31T21:20:00"
  const match = str.match(/^(\d{4}-\d{2}-\d{2})/)
  if (match) return match[1]
  const parsed = new Date(str)
  return isNaN(parsed.getTime()) ? null : parsed.toISOString().slice(0, 10)
}

const getDayKeyOffset = (dayKey, offset) => {
  const d = new Date(`${dayKey}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + offset)
  return d.toISOString().slice(0, 10)
}

// Normaliza o fullPrice em um mapa { symbol: candlesOrdenados }
const buildCandlesBySymbol = (fullPrice) => {
  if (!fullPrice) return {}
  const list = Array.isArray(fullPrice) ? fullPrice : [fullPrice]
  const bySymbol = {}

  list.forEach((entry) => {
    if (!entry) return
    const symbol = entry.symbol
    const candles = entry.result ?? entry.candles ?? entry.data
    if (!symbol || !Array.isArray(candles) || candles.length === 0) return

    const sorted = [...candles].sort(
      (a, b) => parseTimestamp(a.Tempo) - parseTimestamp(b.Tempo)
    )
    bySymbol[symbol] = sorted
  })

  return bySymbol
}

// ======================|ALGORITMO SIMPLIFICADO|====================== //
export const useOperatingDataPrimary = (trend) => {
  const { retestPointsStatePrimaryRef } = useContext(ContextGraphics)
  const [retestPoints, setRetestPointsState] = useState(
    retestPointsStatePrimaryRef.current
  )
  const fullPriceIndex = useEngineFeed('fullPriceIndex')

  // Guarda o último sinal emitido por símbolo (evita duplicar a cada render)
  const lastSignalRef = useRef({})

  const trendGroups = useMemo(() => normalizeTrendGroups(trend), [trend])

  useEffect(() => {
    // Símbolos ativos = símbolos presentes no feed de trend
    const activeGroups = trendGroups.filter(({ movements }) => movements?.length > 0)
    const activeSymbols = new Set(activeGroups.map(({ symbol }) => symbol))

    // Limpa símbolos que desapareceram
    Object.keys(lastSignalRef.current).forEach((symbol) => {
      if (!activeSymbols.has(symbol)) delete lastSignalRef.current[symbol]
    })

    if (activeSymbols.size === 0) {
      retestPointsStatePrimaryRef.current = []
      setRetestPointsState(retestPointsStatePrimaryRef.current)
      return
    }

    const candlesBySymbol = buildCandlesBySymbol(fullPriceIndex)
    const nextHistory = {}

    activeGroups.forEach(({ symbol }) => {
      const candles = candlesBySymbol[symbol]
      if (!candles || candles.length === 0) return

      // 🔎 Último candle (fechamento atual / mais recente)
      const lastCandle = candles[candles.length - 1]
      const lastClose = Number(lastCandle?.Fechamento)
      if (!Number.isFinite(lastClose)) return

      const currentDayKey = getDayKey(lastCandle.Tempo)
      if (!currentDayKey) return

      // 🔎 Fechamento do dia anterior:
      // último candle cujo dia seja DIFERENTE do dia atual (o mais recente antes dele)
      const targetDay = getDayKeyOffset(currentDayKey, -1)  // D-1 exato

      let previousDayClose = null
      for (let i = candles.length - 1; i >= 0; i--) {
        const c = candles[i]
        if (getDayKey(c?.Tempo) === targetDay) {
          previousDayClose = Number(c?.Fechamento)
          break
        }
      }

      if (!Number.isFinite(previousDayClose) || previousDayClose === 0) return

      const referenceClose = previousDayClose

      // 🔎 Variação percentual em relação ao fechamento do dia anterior
      const variation = ((lastClose - referenceClose) / referenceClose) * 100

      // Igualdade exata não gera sinal
      const isAbove = lastClose > referenceClose
      const isBelow = lastClose < referenceClose
      if (!isAbove && !isBelow) return

      // ✅ type: aboveClose (subindo) | belowClose (caindo)
      const type = isAbove ? 'Positive variation' : 'Negative variation'
      // ✅ trend: alta/baixa coerente com a comparação
      const direction = isAbove ? 'Tendência Alta' : 'Tendência Baixa'

      // ID único por (símbolo + tempo do último candle + type)
      const signalId = `${symbol}|${parseTimestamp(lastCandle.Tempo)}|${type}`
      if (lastSignalRef.current[symbol] === signalId) return
      lastSignalRef.current[symbol] = signalId

      const operation = [
        { name: 'symbol', value: symbol },
        { name: 'time', value: lastCandle.Tempo },
        { name: 'type', value: type },          // aboveClose | belowClose
        { name: 'trend', value: direction },     // Tendência Alta | Tendência Baixa
        { name: 'variation', value: Number(variation.toFixed(4)) }, // % vs. fechamento anterior
      ]

      nextHistory[symbol] = [{ id: signalId, operation }]
    })

    // ======================|FORMATAÇÃO DE SAÍDA (preservada)|====================== //
    const sortOperationsByTime = (operations) =>
      [...operations].sort((a, b) => {
        const ta = a.operation.find(i => i?.name === 'time')?.value
        const tb = b.operation.find(i => i?.name === 'time')?.value
        return parseTimestamp(ta) - parseTimestamp(tb)
      })

    const toOperationsArray = (history) =>
      Object.entries(history)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([sym, list]) => ({
          symbol: sym,
          operations: sortOperationsByTime(list).map(i => i.operation),
        }))

    retestPointsStatePrimaryRef.current = toOperationsArray(nextHistory)
    setRetestPointsState(retestPointsStatePrimaryRef.current)
  }, [trendGroups, fullPriceIndex])


  return { retestPointsStatePrimaryRef, retestPoints }
}