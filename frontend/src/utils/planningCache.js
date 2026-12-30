const ORDERS_CACHE_KEY = 'pontaj_planning_fast_cache_v1'
const PENDING_QUOTES_CACHE_KEY = 'pontaj_planning_pending_quotes_cache_v1'

export function readPendingQuotesCache() {
    if (typeof window !== 'undefined' && Array.isArray(window.__adminPendingQuotesCache)) {
        return window.__adminPendingQuotesCache
    }
    try {
        const raw = localStorage.getItem(PENDING_QUOTES_CACHE_KEY)
        if (raw) {
            const parsed = JSON.parse(raw)
            if (Array.isArray(parsed)) return parsed
        }
    } catch (_) {}
    return []
}

export function writePendingQuotesCache(quotes) {
    if (!Array.isArray(quotes)) return
    if (typeof window !== 'undefined') {
        window.__adminPendingQuotesCache = quotes
    }
    try {
        localStorage.setItem(PENDING_QUOTES_CACHE_KEY, JSON.stringify(quotes))
    } catch (_) {}
}

export function prunePlanningCaches(deletedId) {
    if (deletedId === null || deletedId === undefined) return
    const target = String(deletedId)

    if (typeof window !== 'undefined') {
        if (Array.isArray(window.__adminPlanningOrdersCache)) {
            window.__adminPlanningOrdersCache = window.__adminPlanningOrdersCache.filter(
                (w) => String(w?.id) !== target
            )
        }
        if (Array.isArray(window.__adminPendingQuotesCache)) {
            window.__adminPendingQuotesCache = window.__adminPendingQuotesCache.filter(
                (q) => String(q?.id) !== target
            )
        }
    }

    for (const key of [ORDERS_CACHE_KEY, PENDING_QUOTES_CACHE_KEY]) {
        try {
            const raw = localStorage.getItem(key)
            if (!raw) continue
            const parsed = JSON.parse(raw)
            if (Array.isArray(parsed)) {
                localStorage.setItem(
                    key,
                    JSON.stringify(parsed.filter((item) => String(item?.id) !== target))
                )
            }
        } catch (_) {}
    }
}
