import React, { useState, useEffect, useRef, useCallback } from 'react'
import { useNavigate, useLocation } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import {
    Truck,
    MessageSquare,
    ClipboardList,
    CalendarDays,
    ChevronRight,
    Sparkles,
    Bell,
    X,
    Check,
    AlertTriangle,
    Mic,
} from 'lucide-react'
import api from '../lib/api'
import { getAlertCopy } from './HeaderWeatherPopover'

function formatDurationCompact(minutes) {
    const m = Math.max(0, Math.round(Number(minutes) || 0))
    if (m < 60) return `${m}m`
    const h = Math.floor(m / 60)
    const rem = m % 60
    return rem > 0 ? `${h}h ${rem}m` : `${h}h`
}

function getLocalTodayStr() {
    const now = new Date()
    const y = now.getFullYear()
    const m = String(now.getMonth() + 1).padStart(2, '0')
    const d = String(now.getDate()).padStart(2, '0')
    return `${y}-${m}-${d}`
}

function extractCityShort(address) {
    if (!address) return ''
    const parts = address.split(',').map(p => p.trim()).filter(Boolean)
    const isStreetLike = (s) => /\b(strada|str\.|rue|street|laan|steenweg|chauss[eé]e|avenue|av\.|bd\.|boulevard|weg|straat|platz|place)\b/i.test(s)
    const zipPart = parts.find(p => /\b\d{4,6}\b/.test(p) && !isStreetLike(p))
    if (zipPart) {
        return zipPart.replace(/\d+/g, '').replace(/\s+/g, ' ').trim() || zipPart
    }
    const cleanCityPart = parts.find(
        p => !/\d/.test(p) && !isStreetLike(p) && !/^(belgique|belgie|belgië|belgium|belgia|romania|românia|moldova)$/i.test(p)
    )
    if (cleanCityPart) return cleanCityPart
    const nonStreet = parts.find(p => !isStreetLike(p))
    const chosen = nonStreet || parts[parts.length - 1] || ''
    return chosen.replace(/\d+/g, '').replace(/\s+/g, ' ').trim() || chosen
}

const PUBLIC_HOLIDAYS_BE = [
    { date: '2025-12-25', name: 'Noël' },
    { date: '2026-01-01', name: 'Nieuwjaar' },
    { date: '2026-04-06', name: 'Paasmaandag' },
    { date: '2026-05-01', name: 'Fête du Travail' },
    { date: '2026-05-14', name: 'Ascension' },
    { date: '2026-05-25', name: 'Lundi de Pentecôte' },
    { date: '2026-07-21', name: 'Fête Nationale' },
    { date: '2026-08-15', name: "L'Assomption" },
    { date: '2026-11-01', name: 'Toussaint' },
    { date: '2026-11-11', name: 'Armistice' },
    { date: '2026-12-25', name: 'Noël' },
    { date: '2027-01-01', name: 'Nieuwjaar' },
    { date: '2027-03-29', name: 'Paasmaandag' },
    { date: '2027-05-01', name: 'Fête du Travail' },
    { date: '2027-05-06', name: 'Ascension' },
    { date: '2027-05-17', name: 'Lundi de Pentecôte' },
    { date: '2027-07-21', name: 'Fête Nationale' },
    { date: '2027-08-15', name: "L'Assomption" },
    { date: '2027-11-01', name: 'Toussaint' },
    { date: '2027-11-11', name: 'Armistice' },
    { date: '2027-12-25', name: 'Noël' },
]

function getUpcomingHolidays(count = 2) {
    const today = new Date()
    today.setHours(0, 0, 0, 0)
    const upcoming = []
    for (const h of PUBLIC_HOLIDAYS_BE) {
        const hDate = new Date(h.date)
        if (hDate >= today) {
            upcoming.push(h)
            if (upcoming.length >= count) break
        }
    }
    return upcoming
}

const EMPTY_ALERTS = []

export default function HeaderDynamicIsland({
    severeWeatherAlerts = EMPTY_ALERTS,
    weatherCity = '',
    weatherAlertTriggerId = 0,
    onOpenWeatherForecast,
    onDismissWeatherAlert,
}) {
    const { t, i18n } = useTranslation()
    const navigate = useNavigate()
    const location = useLocation()
    const prefersReducedMotion = typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const [isOpen, setIsOpen] = useState(false)
    const [activeSectionTab, setActiveSectionTab] = useState('today') // 'today' | 'quotes'
    // On mobile & iPhone Duo / tablet (< 1280px): stay strictly as a compact circular icon, opening ONLY on click/tap
    const [isMobileViewport, setIsMobileViewport] = useState(() => {
        if (typeof window === 'undefined') return false
        return window.innerWidth < 1280
    })
    const [isPeeking, setIsPeeking] = useState(false)
    // Keep displayedAlert data in state while isAlertVisible controls the emergence / return-to-island animation
    const [displayedAlert, setDisplayedAlert] = useState(null)
    const [isAlertVisible, setIsAlertVisible] = useState(false)
    // isAbsorbing = true briefly when a notification bubble or popover retracts back into the capsule (Apple cushion bounce)
    const [isAbsorbing, setIsAbsorbing] = useState(false)
    const [isLaunching, setIsLaunching] = useState(false)
    const islandRef = useRef(null)
    const alertTimeoutRef = useRef(null)
    const peekTimeoutRef = useRef(null)
    const absorbDelayRef = useRef(null)
    const absorbTimeoutRef = useRef(null)
    const launchTimeoutRef = useRef(null)
    const isInitialFetchRef = useRef(true)
    const prevCountsRef = useRef({ unreadMsgs: 0, lastMsgId: null, pendingTotal: 0, lastQuoteId: null, movingTrucks: 0 })
    const seenLiveKeysRef = useRef((() => {
        try {
            const raw = sessionStorage.getItem('pontaj_island_seen_alerts_v1')
            return new Set(raw ? JSON.parse(raw) : [])
        } catch (_) {
            return new Set()
        }
    })())

    const markSeenLiveKey = useCallback((key) => {
        if (!key) return
        seenLiveKeysRef.current.add(key)
        try {
            const arr = Array.from(seenLiveKeysRef.current).slice(-60)
            sessionStorage.setItem('pontaj_island_seen_alerts_v1', JSON.stringify(arr))
        } catch (_) {}
    }, [])

    const triggerLaunchPulse = useCallback(() => {
        if (prefersReducedMotion) return
        if (launchTimeoutRef.current) clearTimeout(launchTimeoutRef.current)
        setIsLaunching(true)
        launchTimeoutRef.current = setTimeout(() => {
            setIsLaunching(false)
        }, 210)
    }, [prefersReducedMotion])

    const triggerAbsorbPulse = useCallback(() => {
        if (prefersReducedMotion) return
        if (absorbDelayRef.current) clearTimeout(absorbDelayRef.current)
        if (absorbTimeoutRef.current) clearTimeout(absorbTimeoutRef.current)
        // Synced with the exact moment the retracting card slips back into the capsule (~160ms)
        absorbDelayRef.current = setTimeout(() => {
            setIsAbsorbing(true)
            absorbTimeoutRef.current = setTimeout(() => {
                setIsAbsorbing(false)
            }, 220)
        }, 160)
    }, [prefersReducedMotion])

    const closeAlert = useCallback(() => {
        setIsAlertVisible(prev => {
            if (prev) triggerAbsorbPulse()
            return false
        })
    }, [triggerAbsorbPulse])

    const closePopover = useCallback(() => {
        setIsOpen(prev => {
            if (prev) triggerAbsorbPulse()
            return false
        })
    }, [triggerAbsorbPulse])

    const [summary, setSummary] = useState({
        activeTrucks: 0,
        movingTrucks: 0,
        totalKmToday: 0,
        todayEstimatedKm: 0,
        todayJobsCount: 0,
        todayDoneCount: 0,
        todayLiveCount: 0,
        todayDoneM2: 0,
        todayTotalM2: 0,
        todayDonePct: 0,
        todayLivePct: 0,
        todaySandTons: 0,
        todayProgressJobs: [],
        pendingQuotesTotal: 0,
        recentPendingQuotes: [],
        latestQuote: null,
        latestQuoteSqm: 0,
        unreadMessagesCount: 0,
        unreadMessages: [],
        rescheduleRequests: [],
        grueAlerts: [],
        brematAlerts: [],
    })

    const triggerPeek = useCallback((durationMs = 5000) => {
        setIsPeeking(true)
        if (peekTimeoutRef.current) clearTimeout(peekTimeoutRef.current)
        peekTimeoutRef.current = setTimeout(() => {
            setIsPeeking(false)
        }, durationMs)
    }, [])

    const triggerLiveAlert = useCallback((alertObj, durationMs = 6000) => {
        setDisplayedAlert(alertObj)
        triggerLaunchPulse()
        // Double-rAF guarantees browser commits closed geometry before starting spring transition
        requestAnimationFrame(() => {
            requestAnimationFrame(() => {
                setIsAlertVisible(true)
            })
        })
        if (alertTimeoutRef.current) clearTimeout(alertTimeoutRef.current)
        alertTimeoutRef.current = setTimeout(() => {
            closeAlert()
        }, durationMs)
    }, [closeAlert, triggerLaunchPulse])

    // Broadcast severe outdoor weather hazards directly through Dynamic Island (no separate floating popup)
    const lastWeatherTriggerRef = useRef(0)
    useEffect(() => {
        if (!weatherAlertTriggerId || weatherAlertTriggerId === lastWeatherTriggerRef.current) return
        if (!severeWeatherAlerts || severeWeatherAlerts.length === 0) return
        lastWeatherTriggerRef.current = weatherAlertTriggerId
        const primary = severeWeatherAlerts[0]
        const extraCount = severeWeatherAlerts.length - 1
        const { title, desc } = getAlertCopy(primary, t)
        const badgePrefix = weatherCity ? `${weatherCity} · ` : ''
        triggerLiveAlert({
            type: 'weather',
            severity: primary.severity,
            Icon: primary.Icon || AlertTriangle,
            badge: `${badgePrefix}${t('weather_apple.severe_badge', 'Alerte météo')}${extraCount > 0 ? ` (+${extraCount})` : ''}`,
            title,
            subtitle: desc,
        }, 7000)
    }, [weatherAlertTriggerId, severeWeatherAlerts, weatherCity, t, triggerLiveAlert])

    const fetchIslandData = useCallback(async () => {
        if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return
        const todayStr = getLocalTodayStr()

        try {
            const [resVeh, resMsgs, resPending, resToday, resPresence] = await Promise.all([
                api.get('/admin/vehicles/live').catch(() => ({ data: [] })),
                api.get('/admin/chat-notifications/unread').catch(() => ({ data: { unread_count: 0, messages: [] } })),
                api.get('/admin/work-orders?status=draft,pending,confirmed&is_quote=true&slim=true').catch(() => ({ data: [] })),
                api.get(`/admin/work-orders?start_date=${todayStr}&end_date=${todayStr}&slim=true`).catch(() => ({ data: { items: [] } })),
                api.get('/admin/work-orders/today-presence').catch(() => ({ data: { presence: {}, productivity: {} } })),
            ])

            const vehicles = Array.isArray(resVeh.data) ? resVeh.data : []
            const activeTrucks = vehicles.length
            const movingTrucks = vehicles.filter(v => Number(v.speed || 0) > 2).length
            const totalKmToday = Math.round(vehicles.reduce((s, v) => s + (Number(v.distance_today) || 0), 0))

            const unreadMessagesCount = Number(resMsgs.data?.unread_count || 0)
            const rawMsgs = Array.isArray(resMsgs.data?.messages) ? resMsgs.data.messages : []
            const rescheduleRequests = Array.isArray(resMsgs.data?.reschedule_requests) ? resMsgs.data.reschedule_requests : []
            const groupedMap = {}
            rawMsgs.forEach(m => {
                if (!groupedMap[m.work_order_id]) {
                    groupedMap[m.work_order_id] = { ...m, count: 1 }
                } else {
                    groupedMap[m.work_order_id].count += 1
                    if (new Date(m.created_at) > new Date(groupedMap[m.work_order_id].created_at)) {
                        groupedMap[m.work_order_id] = { ...m, count: groupedMap[m.work_order_id].count }
                    }
                }
            })
            const unreadMessages = Object.values(groupedMap)
                .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
                .slice(0, 4)

            const rawPending = Array.isArray(resPending.data?.items)
                ? resPending.data.items
                : (Array.isArray(resPending.data) ? resPending.data : [])
            let starredIds = []
            try {
                starredIds = JSON.parse(localStorage.getItem('starred_quotes') || '[]')
            } catch (_) { }
            const pendingItems = rawPending
                .filter(q => q.status !== 'cancelled' && q.status !== 'planning' && !q.start_date)
                .sort((a, b) => (starredIds.includes(b.id) ? 1 : 0) - (starredIds.includes(a.id) ? 1 : 0))
            const pendingQuotesTotal = pendingItems.length
            const recentPendingQuotes = pendingItems.slice(0, 4)
            const sortedByNewestQuote = [...rawPending]
                .filter(q => q.status !== 'cancelled')
                .sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0))
            const latestQuote = sortedByNewestQuote[0] || recentPendingQuotes[0] || null
            const latestQuoteSqm = latestQuote
                ? Math.round(
                    (Array.isArray(latestQuote.volumes) ? latestQuote.volumes : []).reduce(
                        (s, v) => s + (parseFloat(v.quantity) || 0),
                        0
                    ) || parseFloat(latestQuote.surface_area || latestQuote.surface_m2 || 0) || 0
                )
                : 0

            const todayRaw = Array.isArray(resToday.data?.items)
                ? resToday.data.items
                : (Array.isArray(resToday.data) ? resToday.data : [])
            const todayActiveJobs = todayRaw.filter(w => {
                const dStr = (w.start_date || w.deadline_date || '').split('T')[0]
                return dStr === todayStr && !['cancelled', 'pending'].includes(w.status)
            })
            const presenceMap = (resPresence.data && typeof resPresence.data.presence === 'object' && resPresence.data.presence) || {}
            const productivity = (resPresence.data && typeof resPresence.data.productivity === 'object' && resPresence.data.productivity) || {}
            const globalRate = Number(productivity.global_sqm_per_hour) > 0 ? Number(productivity.global_sqm_per_hour) : 25.0
            const byTeamRate = productivity.by_team_id || {}
            const byVehRate = productivity.by_vehicle_name || {}

            const todayJobsCount = todayActiveJobs.length
            let calcTodayM2 = 0
            let calcTodaySandTons = 0
            let calcTodayKm = 0
            const todayProgressJobs = []

            todayActiveJobs.forEach(w => {
                const vols = Array.isArray(w.volumes) ? w.volumes : []
                let jobSqm = 0
                let jobWeightedCm = 0
                vols.forEach(v => {
                    const q = parseFloat(v.actual_quantity || v.quantity) || 0
                    const th = parseFloat(v.actual_thickness || v.thickness) || 6
                    const lbl = String(v.label || '').toLowerCase()
                    if (q > 0) {
                        jobSqm += q
                        if (!lbl.includes('pur') && !lbl.includes('mousse') && !lbl.includes('eps')) {
                            jobWeightedCm += q * th
                        }
                    }
                })
                if (jobSqm <= 0) {
                    jobSqm = parseFloat(w.actual_surface_m2 || w.surface_m2 || w.surface_area || w.surface || 0) || 0
                    const th = parseFloat(w.actual_thickness_cm || w.thickness_cm || w.thickness) || 6
                    jobWeightedCm = jobSqm * th
                }
                calcTodayM2 += jobSqm

                const routeSandKg = parseFloat(w.route_sand_kg) || 0
                const actualSandRaw = parseFloat(w.actual_sand_quantity) || 0
                if (actualSandRaw > 0) {
                    calcTodaySandTons += actualSandRaw > 200 ? actualSandRaw / 1000 : actualSandRaw
                } else if (routeSandKg > 0) {
                    calcTodaySandTons += routeSandKg / 1000
                } else if (jobWeightedCm > 0) {
                    calcTodaySandTons += (jobWeightedCm * 16) / 1000
                }

                let jobKm = parseFloat(w.route_distance_km) || 0
                if (jobKm <= 0 && w.prices?.distance_km) {
                    jobKm = (parseFloat(w.prices.distance_km) || 0) * 2
                }
                if (jobKm <= 0 && w.distance_km) {
                    jobKm = (parseFloat(w.distance_km) || 0) * 2
                }
                if (jobKm <= 0 && Array.isArray(w.route_segments) && w.route_segments.length > 0) {
                    jobKm = w.route_segments.reduce((s, seg) => s + (parseFloat(seg.km) || 0), 0) * 2
                }
                calcTodayKm += jobKm

                const pres = presenceMap[String(w.id)] || null
                const isManualDone = w.status === 'completed' || w.status === 'done'
                const state = (isManualDone || pres?.state === 'departed')
                    ? 'done'
                    : pres?.state === 'at_site'
                        ? 'live'
                        : pres?.state === 'en_route'
                            ? 'en_route'
                            : 'planned'

                const rawTeam = pres?.vehicle_name || w.team?.name || w.assigned_team_name || ''
                const teamName = String(rawTeam).replace(/^echip[aă]\s*/i, '').trim()
                const teamKeyLower = teamName.toLowerCase()
                const assignedTeamId = w.assigned_team_id ? String(w.assigned_team_id) : ''
                const teamRate = Number(byVehRate[teamKeyLower]) || Number(byTeamRate[assignedTeamId]) || globalRate

                const roundedSqm = Math.round(jobSqm)
                const estimatedMinutes = roundedSqm > 0
                    ? Math.max(45, Math.round((roundedSqm / teamRate) * 60))
                    : 120
                const elapsedMinutes = pres?.elapsed_minutes ? Number(pres.elapsed_minutes) : null

                let progressPct = 0
                let isOvertime = false
                if (state === 'done') {
                    progressPct = 100
                } else if (state === 'live') {
                    if (elapsedMinutes && estimatedMinutes > 0) {
                        const rawPct = Math.round((elapsedMinutes / estimatedMinutes) * 100)
                        progressPct = Math.min(100, Math.max(6, rawPct))
                        isOvertime = elapsedMinutes > estimatedMinutes * 1.15
                    } else {
                        progressPct = 20
                    }
                } else if (state === 'en_route') {
                    progressPct = 8
                }

                todayProgressJobs.push({
                    id: w.id,
                    clientName: (w.client_name && w.client_name !== 'None') ? w.client_name : (w.title || 'Client'),
                    city: extractCityShort(w.site_address || w.address),
                    sqm: roundedSqm,
                    startTime: w.start_time || '99:99',
                    teamName,
                    teamRate: Number(teamRate.toFixed(1)),
                    state,
                    progressPct,
                    isOvertime,
                    estimatedMinutes,
                    elapsedMinutes,
                    arrivedAt: pres?.arrived_at || null,
                    departedAt: pres?.departed_at || null,
                    estimatedRoadKm: pres?.estimated_road_km ? Math.round(pres.estimated_road_km) : null,
                })
            })

            const stateOrder = { live: 0, en_route: 1, planned: 2, done: 3 }
            todayProgressJobs.sort((a, b) => {
                const diff = (stateOrder[a.state] ?? 9) - (stateOrder[b.state] ?? 9)
                if (diff !== 0) return diff
                return String(a.startTime).localeCompare(String(b.startTime))
            })

            const todayTotalM2 = Math.round(calcTodayM2)
            const todaySandTons = Number(calcTodaySandTons.toFixed(1))
            const todayEstimatedKm = Math.round(calcTodayKm)
            const todayDoneCount = todayProgressJobs.filter(j => j.state === 'done').length
            const todayLiveCount = todayProgressJobs.filter(j => j.state === 'live').length
            const todayDoneM2 = todayProgressJobs.filter(j => j.state === 'done').reduce((s, j) => s + j.sqm, 0)
            const todayLiveWeightedM2 = todayProgressJobs
                .filter(j => j.state === 'live')
                .reduce((s, j) => s + (j.sqm * (j.progressPct / 100)), 0)

            let todayDonePct = 0
            let todayLivePct = 0
            if (todayTotalM2 > 0) {
                todayDonePct = Math.min(100, Math.round((todayDoneM2 / todayTotalM2) * 100))
                todayLivePct = Math.min(100 - todayDonePct, Math.round((todayLiveWeightedM2 / todayTotalM2) * 100))
            } else if (todayJobsCount > 0) {
                todayDonePct = Math.min(100, Math.round((todayDoneCount / todayJobsCount) * 100))
                todayLivePct = Math.min(100 - todayDonePct, Math.round((todayLiveCount / todayJobsCount) * 50))
            }

            // Extract live Site Logistics alerts (Grue needed + Bremat discrepancy) from today's already-fetched orders
            const grueAlerts = []
            const brematAlerts = []
            todayActiveJobs.forEach((w) => {
                const sl = w.site_logistics
                if (!sl || typeof sl !== 'object') return
                const cName = (w.client_name && w.client_name !== 'None') ? w.client_name : (w.title || 'Client')
                const ga = sl.grue_alert
                if (ga && ga.needs_grue) {
                    grueAlerts.push({
                        id: w.id,
                        clientName: cName,
                        quoteNumber: w.quote_number || '',
                        teamName: ga.truck_name || w.assigned_team_name || '',
                        dailySandTons: Number(ga.daily_total_sand_tons || 0),
                        truckCapacityTons: Number(ga.truck_capacity_tons || 18),
                        deficitTons: Number(ga.deficit_tons || 0),
                        recommendedGrueName: ga.recommended_grue?.team_name || null,
                        recommendedGrueDistKm: ga.recommended_grue?.distance_km ?? null,
                        updatedAt: ga.updated_at || w.updated_at || '',
                    })
                }
                const bc = sl.bremat_crosscheck
                if (bc && bc.has_discrepancy) {
                    brematAlerts.push({
                        id: w.id,
                        clientName: cName,
                        quoteNumber: w.quote_number || '',
                        reportedM3: Number(bc.reported_m3 || 0),
                        brematM3: Number(bc.bremat_m3 || 0),
                        diffPct: Number(bc.diff_pct || 0),
                        checkedAt: bc.checked_at || w.updated_at || '',
                    })
                }
            })

            // Seed initial IDs so we only pop genuinely NEW live alerts after load
            if (isInitialFetchRef.current) {
                unreadMessages.forEach((m) => markSeenLiveKey(`msg:${m.id || m.created_at}`))
                rescheduleRequests.forEach((r) => markSeenLiveKey(`resched:${r.id}:${r.requested_date || r.updated_at}`))
                grueAlerts.forEach((g) => markSeenLiveKey(`grue:${g.id}:${g.updatedAt}`))
                brematAlerts.forEach((b) => markSeenLiveKey(`bremat:${b.id}:${b.checkedAt}`))
            } else {
                const freshGrue = grueAlerts.find((g) => !seenLiveKeysRef.current.has(`grue:${g.id}:${g.updatedAt}`))
                const freshBremat = brematAlerts.find((b) => !seenLiveKeysRef.current.has(`bremat:${b.id}:${b.checkedAt}`))
                const freshResched = rescheduleRequests.find((r) => !seenLiveKeysRef.current.has(`resched:${r.id}:${r.requested_date || r.updated_at}`))
                if (freshGrue) {
                    markSeenLiveKey(`grue:${freshGrue.id}:${freshGrue.updatedAt}`)
                    triggerLiveAlert({
                        type: 'grue',
                        title: `${freshGrue.clientName} · +${freshGrue.deficitTons.toFixed(1)} T`,
                        subtitle: `${freshGrue.dailySandTons.toFixed(1)} T / ${freshGrue.truckCapacityTons} T${freshGrue.recommendedGrueName ? ` · ${freshGrue.recommendedGrueName}` : ''}`,
                        link: `/admin/work-orders/${freshGrue.id}`,
                    }, 7000)
                } else if (freshBremat) {
                    markSeenLiveKey(`bremat:${freshBremat.id}:${freshBremat.checkedAt}`)
                    triggerLiveAlert({
                        type: 'bremat',
                        title: `${freshBremat.clientName} · ${freshBremat.diffPct > 0 ? '+' : ''}${freshBremat.diffPct.toFixed(0)}%`,
                        subtitle: `Bremat ${freshBremat.brematM3} m³ vs ${freshBremat.reportedM3} m³`,
                        link: `/admin/work-orders/${freshBremat.id}`,
                    }, 6500)
                } else if (freshResched) {
                    markSeenLiveKey(`resched:${freshResched.id}:${freshResched.requested_date || freshResched.updated_at}`)
                    triggerLiveAlert({
                        type: 'reschedule',
                        title: freshResched.client_name,
                        subtitle: freshResched.issue_type === 'cancel'
                            ? `${t('dynamic_island.cancel_alert_title', 'Demande d’annulation de chantier')}${freshResched.reason ? ` — ${freshResched.reason}` : ''}`
                            : (freshResched.requested_date
                                ? `${t('dynamic_island.reschedule_move_to', 'Souhaite déplacer au')} ${freshResched.requested_date}`
                                : (freshResched.reason || t('dynamic_island.reschedule_alert_title', 'Demande de changement de date'))),
                        link: `/admin/work-orders/${freshResched.id}`,
                    }, 6500)
                } else {
                    const freshMsg = unreadMessages.find((m) => !seenLiveKeysRef.current.has(`msg:${m.id || m.created_at}`))
                    if (freshMsg) {
                        markSeenLiveKey(`msg:${freshMsg.id || freshMsg.created_at}`)
                        triggerLiveAlert({
                            type: 'message',
                            title: freshMsg.client_name || freshMsg.work_order_title || 'Client',
                            subtitle: freshMsg.message || '',
                            link: `/admin/work-orders/${freshMsg.work_order_id}`,
                        }, 6000)
                    }
                }
            }

            const newestMsgId = unreadMessages[0]?.id || unreadMessages[0]?.created_at || null
            const newestQuoteId = recentPendingQuotes[0]?.id || null
            prevCountsRef.current = {
                unreadMsgs: unreadMessagesCount,
                lastMsgId: newestMsgId,
                pendingTotal: pendingQuotesTotal,
                lastQuoteId: newestQuoteId,
                movingTrucks,
            }
            if (isInitialFetchRef.current && typeof window !== 'undefined' && window.innerWidth >= 1280) {
                // Show summary capsule ONCE on refresh (desktop xl+), then retract to calm static icon
                triggerPeek(4500)
            }
            isInitialFetchRef.current = false

            setSummary({
                activeTrucks,
                movingTrucks,
                totalKmToday,
                todayEstimatedKm,
                todayJobsCount,
                todayDoneCount,
                todayLiveCount,
                todayDoneM2,
                todayTotalM2,
                todayDonePct,
                todayLivePct,
                todaySandTons,
                todayProgressJobs,
                pendingQuotesTotal,
                recentPendingQuotes,
                latestQuote,
                latestQuoteSqm,
                unreadMessagesCount,
                unreadMessages,
                rescheduleRequests,
                grueAlerts,
                brematAlerts,
            })
        } catch (_) { }
    }, [t, triggerLiveAlert, triggerPeek, markSeenLiveKey])

    // Lightweight live watcher ONLY on /admin/chat-notifications/unread (~1-2 KB, visible tab only)
    // so incoming client messages and date-change requests emerge live from Dynamic Island
    const pollLiveClientEvents = useCallback(async () => {
        if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return
        if (isInitialFetchRef.current) return
        try {
            const res = await api.get('/admin/chat-notifications/unread')
            const unreadMessagesCount = Number(res.data?.unread_count || 0)
            const rawMsgs = Array.isArray(res.data?.messages) ? res.data.messages : []
            const rescheduleRequests = Array.isArray(res.data?.reschedule_requests) ? res.data.reschedule_requests : []

            const groupedMap = {}
            rawMsgs.forEach(m => {
                if (!groupedMap[m.work_order_id]) {
                    groupedMap[m.work_order_id] = { ...m, count: 1 }
                } else {
                    groupedMap[m.work_order_id].count += 1
                    if (new Date(m.created_at) > new Date(groupedMap[m.work_order_id].created_at)) {
                        groupedMap[m.work_order_id] = { ...m, count: groupedMap[m.work_order_id].count }
                    }
                }
            })
            const unreadMessages = Object.values(groupedMap)
                .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
                .slice(0, 4)

            setSummary((prev) => ({
                ...prev,
                unreadMessagesCount,
                unreadMessages,
                rescheduleRequests,
            }))

            const freshResched = rescheduleRequests.find((r) => !seenLiveKeysRef.current.has(`resched:${r.id}:${r.requested_date || r.updated_at}`))
            if (freshResched) {
                markSeenLiveKey(`resched:${freshResched.id}:${freshResched.requested_date || freshResched.updated_at}`)
                triggerLiveAlert({
                    type: 'reschedule',
                    title: freshResched.client_name,
                    subtitle: freshResched.issue_type === 'cancel'
                        ? `${t('dynamic_island.cancel_alert_title', 'Demande d’annulation de chantier')}${freshResched.reason ? ` — ${freshResched.reason}` : ''}`
                        : (freshResched.requested_date
                            ? `${t('dynamic_island.reschedule_move_to', 'Souhaite déplacer au')} ${freshResched.requested_date}`
                            : (freshResched.reason || t('dynamic_island.reschedule_alert_title', 'Demande de changement de date'))),
                    link: `/admin/work-orders/${freshResched.id}`,
                }, 6500)
                return
            }

            const freshMsg = unreadMessages.find((m) => !seenLiveKeysRef.current.has(`msg:${m.id || m.created_at}`))
            if (freshMsg) {
                markSeenLiveKey(`msg:${freshMsg.id || freshMsg.created_at}`)
                triggerLiveAlert({
                    type: 'message',
                    title: freshMsg.client_name || freshMsg.work_order_title || 'Client',
                    subtitle: freshMsg.message || '',
                    link: `/admin/work-orders/${freshMsg.work_order_id}`,
                }, 6000)
            }
        } catch (_) {}
    }, [t, markSeenLiveKey, triggerLiveAlert])

    // Optional preview trigger (?test_island_alert=reschedule|message) to test smooth Dynamic Island motion
    useEffect(() => {
        const params = new URLSearchParams(location.search)
        const testType = params.get('test_island_alert')
        if (!testType) return
        if (testType === 'reschedule') {
            triggerLiveAlert({
                type: 'reschedule',
                title: 'Eugeniu Cazmal • DEV1052',
                subtitle: `${t('dynamic_island.reschedule_move_to', 'Souhaite déplacer au')} 08/01/2027`,
                link: '/admin/planning',
            }, 6500)
        } else if (testType === 'message') {
            triggerLiveAlert({
                type: 'message',
                title: 'Eugeniu Cazmal',
                subtitle: 'Bonjour, est-ce que votre camion arrive vers 8h ?',
                link: '/admin/chats',
            }, 6000)
        }
    }, [location.search, t, triggerLiveAlert])

    useEffect(() => {
        void fetchIslandData()

        const liveTimer = setInterval(() => {
            void pollLiveClientEvents()
        }, 25000)

        const handleRefresh = () => { void fetchIslandData() }
        window.addEventListener('refresh-notifications', handleRefresh)

        return () => {
            clearInterval(liveTimer)
            if (alertTimeoutRef.current) clearTimeout(alertTimeoutRef.current)
            if (peekTimeoutRef.current) clearTimeout(peekTimeoutRef.current)
            if (absorbDelayRef.current) clearTimeout(absorbDelayRef.current)
            if (absorbTimeoutRef.current) clearTimeout(absorbTimeoutRef.current)
            if (launchTimeoutRef.current) clearTimeout(launchTimeoutRef.current)
            window.removeEventListener('refresh-notifications', handleRefresh)
        }
    }, [fetchIslandData, pollLiveClientEvents])

    useEffect(() => {
        const handleClickOutside = (e) => {
            if (islandRef.current && !islandRef.current.contains(e.target)) {
                closePopover()
            }
        }
        document.addEventListener('mousedown', handleClickOutside)
        return () => document.removeEventListener('mousedown', handleClickOutside)
    }, [closePopover])

    const handleMarkAllMessagesRead = async (e) => {
        e.stopPropagation()
        try {
            await api.post('/admin/chat-notifications/mark-read')
            void fetchIslandData()
            window.dispatchEvent(new Event('refresh-notifications'))
        } catch (_) { }
    }

    useEffect(() => {
        if (typeof window === 'undefined') return
        const onResize = () => setIsMobileViewport(window.innerWidth < 1280)
        window.addEventListener('resize', onResize)
        return () => window.removeEventListener('resize', onResize)
    }, [])

    // Show brief text ONLY once on initial refresh (desktop) or while popover is open; stay calm static icon afterwards
    const showExpandedText = !isMobileViewport && (isPeeking || isOpen)

    // Smooth max-width interpolation: on mobile shrinks to a 32px circular icon after initial refresh broadcast
    const morphTextWrapStyle = {
        maxWidth: showExpandedText ? '250px' : '0px',
        opacity: showExpandedText ? 1 : 0,
        transform: showExpandedText ? 'translateX(0) scale(1)' : 'translateX(6px) scale(0.95)',
        transition: showExpandedText
            ? 'max-width 520ms cubic-bezier(0.22, 1, 0.36, 1), opacity 320ms ease-out 50ms, transform 520ms cubic-bezier(0.22, 1, 0.36, 1)'
            : 'max-width 460ms cubic-bezier(0.32, 0.72, 0, 1), opacity 160ms ease-in, transform 460ms cubic-bezier(0.32, 0.72, 0, 1)',
    }

    // Build summary headline (prioritize unread messages, then today's live site progress)
    const tickerItems = [
        ...(summary.unreadMessages.slice(0, 1).map((msg, idx) => ({
            key: `msg_${msg.id || idx}`,
            dotClass: 'bg-rose-500 shadow-[0_0_6px_rgba(244,63,94,0.45)]',
            text: `${msg.work_order_title || msg.sender_name || 'Client'}: ${(msg.message || '').slice(0, 26)}`,
        }))),
        ...(summary.todayJobsCount > 0
            ? [{
                key: 'today_progress',
                dotClass: summary.todayLiveCount > 0
                    ? 'bg-emerald-500 animate-pulse shadow-[0_0_6px_rgba(16,185,129,0.55)]'
                    : 'bg-[#34C759] shadow-[0_0_6px_rgba(52,199,89,0.45)]',
                text: `${t('dynamic_island.today', "Aujourd'hui")}: ${summary.todayDoneCount}/${summary.todayJobsCount} ${t('dynamic_island.done_short', 'faits')}${summary.todayLiveCount > 0 ? ` · ${summary.todayLiveCount} LIVE` : ` · ${summary.todayTotalM2} m²`}`,
            }]
            : []),
        ...(summary.pendingQuotesTotal > 0
            ? [{
                key: 'pending_quotes',
                dotClass: 'bg-amber-500 shadow-[0_0_6px_rgba(245,158,11,0.45)]',
                text: `${t('dynamic_island.pending', 'En attente')}: ${summary.pendingQuotesTotal} ${t('dynamic_island.quotes_short', 'devis')}`,
            }]
            : []),
        {
            key: 'today_jobs_fallback',
            dotClass: 'bg-[#34C759] shadow-[0_0_6px_rgba(52,199,89,0.45)]',
            text: `${t('dynamic_island.today', "Aujourd'hui")}: ${summary.todayJobsCount} ${t('dynamic_island.jobs_short', 'chantiers')}`,
        },
    ]

    // Static ticker (no 5s automatic rotation — stays completely calm after initial refresh)
    const currentTicker = tickerItems[0]
    const totalBadgeCount = summary.unreadMessagesCount + summary.pendingQuotesTotal + (summary.rescheduleRequests?.length || 0) + (summary.grueAlerts?.length || 0) + (summary.brematAlerts?.length || 0) + (severeWeatherAlerts.length > 0 ? 1 : 0)

    return (
        <div ref={islandRef} className="relative flex items-center justify-center z-50 select-none">
            {/* State 1: Starts as a compact circular icon (32px/34px), smoothly expands horizontally to broadcast latest notification, then retracts back to icon */}
            <button
                type="button"
                onClick={() => {
                    if (isAlertVisible) closeAlert()
                    if (isOpen) {
                        closePopover()
                    } else {
                        setActiveSectionTab(summary.todayJobsCount === 0 && summary.pendingQuotesTotal > 0 ? 'quotes' : 'today')
                        triggerLaunchPulse()
                        setIsOpen(true)
                        void fetchIslandData()
                    }
                }}
                title={isOpen ? undefined : t('dynamic_island.tooltip', 'Dynamic Island — Activité en direct, Messages & Devis')}
                style={{
                    transform: prefersReducedMotion
                        ? 'scale(1, 1)'
                        : isAbsorbing
                            ? 'scale(1.055, 0.945)'
                            : isLaunching
                                ? 'scale(1.035, 0.965)'
                                : 'scale(1, 1)',
                    transition: prefersReducedMotion
                        ? 'none'
                        : isAbsorbing || isLaunching
                            ? 'transform 190ms cubic-bezier(0.22, 1, 0.36, 1), padding 460ms cubic-bezier(0.22, 1, 0.36, 1), background-color 240ms ease, border-color 240ms ease, box-shadow 240ms ease'
                            : 'transform 520ms cubic-bezier(0.22, 1.24, 0.36, 1), padding 460ms cubic-bezier(0.22, 1, 0.36, 1), background-color 280ms ease, border-color 280ms ease, box-shadow 280ms ease',
                }}
                className={`relative z-20 h-8 md:h-[34px] min-w-8 md:min-w-[34px] ${
                    showExpandedText ? 'px-2.5 md:px-3.5' : 'w-8 md:w-[34px] px-0'
                } rounded-full bg-white hover:bg-slate-50/95 dark:bg-[#1C1C1E] dark:hover:bg-[#242426] border border-slate-200/90 dark:border-white/15 text-slate-900 dark:text-white inline-flex items-center justify-center cursor-pointer overflow-hidden shadow-[0_4px_14px_rgba(15,23,42,0.16),0_1px_2px_rgba(15,23,42,0.08)] ${
                    isAlertVisible ? 'ring-2 ring-emerald-400/70' : isOpen ? 'ring-2 ring-white/50' : ''
                }`}
            >
                {/* Morphing Broadcast Section (0px when resting as icon, full text when broadcasting a notification) */}
                <div style={morphTextWrapStyle} className="overflow-hidden flex items-center shrink-0">
                    <div key={currentTicker.key} className="flex items-center gap-1.5 pr-2 mr-2 border-r border-slate-200 dark:border-white/15 whitespace-nowrap min-w-0">
                        <span className={`w-2 h-2 rounded-full shrink-0 ${currentTicker.dotClass}`} />
                        <span className="text-[11.5px] md:text-[12.5px] font-bold text-slate-900 dark:text-white tabular-nums tracking-tight whitespace-nowrap truncate max-w-[210px]">
                            {currentTicker.text}
                        </span>
                    </div>
                </div>

                {/* Always-visible Bell Icon (mathematically centered inside circular capsule) */}
                <span className="relative w-4 h-4 flex items-center justify-center shrink-0">
                    <Bell className="w-4 h-4 text-slate-700 dark:text-slate-200 shrink-0 block" strokeWidth={2} />
                    {(totalBadgeCount > 0 || isAlertVisible) && (
                        <span className="absolute -top-1 -right-1 w-2 h-2 rounded-full bg-rose-500 ring-[1.5px] ring-white dark:ring-[#1C1C1E]" />
                    )}
                </span>
            </button>

            {/* State 2: Incoming Notification Bubble — Apple-pro spring emergence & smooth suction return into capsule */}
            <div
                aria-hidden={!isAlertVisible}
                onClick={() => {
                    const alertType = displayedAlert?.type
                    const target = displayedAlert?.link
                    closeAlert()
                    if (alertType === 'weather') {
                        onOpenWeatherForecast?.()
                    } else if (target) {
                        navigate(target)
                    }
                }}
                style={{
                    transformOrigin: '50% 0%',
                    borderRadius: isAlertVisible ? '22px' : '32px',
                    transform: isAlertVisible
                        ? 'translate(-50%, 10px) scale(1, 1)'
                        : 'translate(-50%, -14px) scale(0.76, 0.58)',
                    opacity: isAlertVisible ? 1 : 0,
                    filter: prefersReducedMotion ? 'none' : (isAlertVisible ? 'blur(0px)' : 'blur(2px)'),
                    transition: prefersReducedMotion
                        ? 'opacity 180ms ease'
                        : isAlertVisible
                            ? 'transform 460ms cubic-bezier(0.22, 1.06, 0.36, 1), border-radius 360ms cubic-bezier(0.22, 1, 0.36, 1), opacity 200ms ease-out, filter 260ms ease-out'
                            : 'transform 300ms cubic-bezier(0.4, 0, 0.2, 1), border-radius 260ms ease-in, opacity 180ms ease-in 50ms, filter 180ms ease-in',
                }}
                className={`max-md:fixed max-md:top-[52px] md:absolute md:top-full left-1/2 z-[9998] w-[390px] max-w-[92vw] bg-[#F2F4F8] dark:bg-slate-900 text-slate-950 dark:text-white border-[1.5px] border-slate-300 dark:border-slate-600 ring-1 ring-slate-900/10 dark:ring-white/10 shadow-[0_24px_54px_-12px_rgba(15,23,42,0.38),0_6px_18px_-4px_rgba(15,23,42,0.18),inset_0_1px_0_rgba(255,255,255,1)] dark:shadow-[0_24px_54px_-12px_rgba(0,0,0,0.9),inset_0_1px_0_rgba(255,255,255,0.16)] p-2.5 cursor-pointer overflow-hidden antialiased ${isAlertVisible
                    ? 'pointer-events-auto'
                    : 'pointer-events-none'
                    }`}
            >
                <div
                    style={{
                        opacity: isAlertVisible ? 1 : 0,
                        transform: isAlertVisible ? 'translateY(0px)' : 'translateY(-6px)',
                        transition: prefersReducedMotion
                            ? 'opacity 150ms ease'
                            : isAlertVisible
                                ? 'opacity 260ms ease-out 75ms, transform 360ms cubic-bezier(0.22, 1, 0.36, 1) 50ms'
                                : 'opacity 150ms ease-in, transform 200ms ease-in',
                    }}
                    className="flex items-center gap-3 rounded-[15px] bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 py-2.5 shadow-2xs"
                >
                    {(() => {
                        const isWeather = displayedAlert?.type === 'weather'
                        const isReschedule = displayedAlert?.type === 'reschedule'
                        const isGrue = displayedAlert?.type === 'grue'
                        const isBremat = displayedAlert?.type === 'bremat'
                        const isDanger = displayedAlert?.severity === 'danger'
                        const WIcon = displayedAlert?.Icon || AlertTriangle
                        return (
                            <>
                                <span
                                    className={`w-9 h-9 rounded-full border flex items-center justify-center shrink-0 ${
                                        isWeather
                                            ? (isDanger
                                                ? 'bg-rose-50 dark:bg-rose-500/15 border-rose-200 dark:border-rose-500/30 text-rose-600 dark:text-rose-400'
                                                : 'bg-amber-50 dark:bg-amber-500/15 border-amber-200 dark:border-amber-500/30 text-amber-600 dark:text-amber-400')
                                            : (isReschedule || isGrue)
                                                ? 'bg-rose-50 dark:bg-rose-500/15 border-rose-200 dark:border-rose-500/30 text-rose-600 dark:text-rose-400'
                                                : isBremat
                                                    ? 'bg-amber-50 dark:bg-amber-500/15 border-amber-200 dark:border-amber-500/30 text-amber-600 dark:text-amber-400'
                                                    : 'bg-sky-50 dark:bg-sky-400/15 border-sky-200 dark:border-sky-500/25'
                                    }`}
                                >
                                    {isWeather || isBremat ? (
                                        <WIcon className="w-4 h-4" />
                                    ) : isGrue ? (
                                        <Truck className="w-4 h-4" />
                                    ) : isReschedule ? (
                                        <CalendarDays className="w-4 h-4" />
                                    ) : displayedAlert?.type === 'quote' ? (
                                        <Sparkles className="w-4 h-4 text-amber-500 dark:text-amber-400" />
                                    ) : (
                                        <MessageSquare className="w-4 h-4 text-sky-600 dark:text-sky-400" />
                                    )}
                                </span>
                                <div className="min-w-0 flex-1">
                                    <div className="flex items-center gap-1.5">
                                        <span
                                            className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                                                isWeather
                                                    ? (isDanger ? 'bg-rose-500 animate-pulse' : 'bg-amber-500')
                                                    : (isReschedule || isGrue)
                                                        ? 'bg-rose-500 animate-pulse'
                                                        : isBremat
                                                            ? 'bg-amber-500'
                                                            : 'bg-emerald-500'
                                            }`}
                                        />
                                        <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300 truncate">
                                            {isWeather
                                                ? displayedAlert?.badge
                                                : isGrue
                                                    ? t('dynamic_island.grue_alert_title', 'Renfort Grue nécessaire (sable)')
                                                    : isBremat
                                                        ? t('dynamic_island.bremat_alert_title', 'Écart Bremat / surface déclarée')
                                                        : isReschedule
                                                            ? t('dynamic_island.reschedule_alert_title', 'Demande de changement de date')
                                                            : displayedAlert?.type === 'quote'
                                                                ? t('dynamic_island.new_quote_title', 'Nouveau devis')
                                                                : t('dynamic_island.new_message_alert', 'Nouveau message client')}
                                        </span>
                                    </div>
                                    <div className="text-[13px] font-bold text-slate-950 dark:text-white truncate">
                                        {displayedAlert?.title}
                                    </div>
                                    <div className="text-[12px] font-semibold text-slate-700 dark:text-slate-300 truncate">
                                        {displayedAlert?.subtitle}
                                    </div>
                                </div>
                                <button
                                    type="button"
                                    onClick={(e) => {
                                        e.stopPropagation()
                                        if (isWeather) onDismissWeatherAlert?.()
                                        closeAlert()
                                    }}
                                    className="w-6 h-6 rounded-full hover:bg-slate-200 dark:hover:bg-white/15 flex items-center justify-center text-slate-500 hover:text-slate-800 dark:hover:text-white shrink-0 cursor-pointer"
                                >
                                    <X className="w-3.5 h-3.5" />
                                </button>
                            </>
                        )
                    })()}
                </div>
            </div>

            {/* State 3: Full Expanded Dynamic Island Live Activity Sheet — Apple-pro spring emerge & absorb */}
            <div
                aria-hidden={!isOpen}
                style={{
                    transformOrigin: '50% 0%',
                    borderRadius: isOpen ? '24px' : '36px',
                    transform: isOpen
                        ? 'translate(-50%, 10px) scale(1, 1)'
                        : 'translate(-50%, -14px) scale(0.78, 0.62)',
                    opacity: isOpen ? 1 : 0,
                    filter: prefersReducedMotion ? 'none' : (isOpen ? 'blur(0px)' : 'blur(2px)'),
                    transition: prefersReducedMotion
                        ? 'opacity 180ms ease'
                        : isOpen
                            ? 'transform 440ms cubic-bezier(0.22, 1.05, 0.36, 1), border-radius 340ms cubic-bezier(0.22, 1, 0.36, 1), opacity 190ms ease-out, filter 250ms ease-out'
                            : 'transform 290ms cubic-bezier(0.4, 0, 0.2, 1), border-radius 240ms ease-in, opacity 170ms ease-in 45ms, filter 180ms ease-in',
                }}
                className={`max-md:fixed max-md:top-[52px] md:absolute md:top-full left-1/2 w-[420px] max-w-[94vw] bg-[#F2F4F8] dark:bg-slate-900 text-slate-950 dark:text-white border-[1.5px] border-slate-300 dark:border-slate-600 ring-1 ring-slate-900/10 dark:ring-white/10 shadow-[0_28px_64px_-12px_rgba(15,23,42,0.42),0_8px_24px_-4px_rgba(15,23,42,0.22),inset_0_1px_0_rgba(255,255,255,1)] dark:shadow-[0_28px_64px_-12px_rgba(0,0,0,0.9),0_8px_24px_-4px_rgba(0,0,0,0.6),inset_0_1px_0_rgba(255,255,255,0.16)] p-3.5 z-[9999] overflow-hidden antialiased ${isOpen
                    ? 'pointer-events-auto'
                    : 'pointer-events-none'
                    }`}
            >
                <div
                    style={{
                        opacity: isOpen ? 1 : 0,
                        transform: isOpen ? 'translateY(0px)' : 'translateY(-6px)',
                        transition: prefersReducedMotion
                            ? 'opacity 150ms ease'
                            : isOpen
                                ? 'opacity 250ms ease-out 70ms, transform 360ms cubic-bezier(0.22, 1, 0.36, 1) 45ms'
                                : 'opacity 140ms ease-in, transform 180ms ease-in',
                    }}
                >
                {/* 0. Active Severe Weather Alert Row inside Dynamic Island (clickable -> opens Apple Weather Popover) */}
                {severeWeatherAlerts.length > 0 && (() => {
                    const primary = severeWeatherAlerts[0]
                    const extraCount = severeWeatherAlerts.length - 1
                    const { title, desc } = getAlertCopy(primary, t)
                    const WIcon = primary.Icon || AlertTriangle
                    const isDanger = primary.severity === 'danger'
                    return (
                        <button
                            type="button"
                            onClick={() => {
                                closePopover()
                                onOpenWeatherForecast?.()
                            }}
                            className={`w-full mb-3 flex items-center gap-2.5 rounded-[14px] px-3 py-2.5 text-left border transition-colors cursor-pointer ${
                                isDanger
                                    ? 'bg-rose-50/90 hover:bg-rose-100/80 dark:bg-rose-950/40 dark:hover:bg-rose-950/60 border-rose-200/90 dark:border-rose-500/30'
                                    : 'bg-amber-50/90 hover:bg-amber-100/80 dark:bg-amber-950/40 dark:hover:bg-amber-950/60 border-amber-200/90 dark:border-amber-500/30'
                            }`}
                        >
                            <span
                                className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 ${
                                    isDanger
                                        ? 'bg-rose-500/15 text-rose-600 dark:text-rose-400'
                                        : 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                                }`}
                            >
                                <WIcon className="w-4 h-4" />
                            </span>
                            <div className="min-w-0 flex-1">
                                <p className={`text-[12px] font-bold leading-snug truncate ${isDanger ? 'text-rose-700 dark:text-rose-300' : 'text-amber-800 dark:text-amber-300'}`}>
                                    {title}{extraCount > 0 ? ` (+${extraCount})` : ''}
                                </p>
                                <p className="text-[11px] font-medium text-slate-600 dark:text-slate-300 truncate">
                                    {desc}
                                </p>
                            </div>
                            <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                        </button>
                    )
                })()}

                {/* 0b. Active Client Date-Change / Reschedule Requests inside Dynamic Island */}
                {summary.rescheduleRequests?.length > 0 && (
                    <div className="mb-3 space-y-1.5">
                        {summary.rescheduleRequests.slice(0, 3).map((r) => (
                            <button
                                key={r.id}
                                type="button"
                                onClick={() => {
                                    closePopover()
                                    navigate(`/admin/work-orders/${r.id}`)
                                }}
                                className="w-full flex items-center gap-2.5 rounded-[14px] px-3 py-2 text-left bg-rose-50/85 hover:bg-rose-100/80 dark:bg-rose-950/35 dark:hover:bg-rose-950/55 border border-rose-200/90 dark:border-rose-500/30 transition-colors cursor-pointer"
                            >
                                <span className="w-8 h-8 rounded-full bg-rose-500/15 text-rose-600 dark:text-rose-400 flex items-center justify-center shrink-0">
                                    <CalendarDays className="w-4 h-4" />
                                </span>
                                <div className="min-w-0 flex-1">
                                    <p className="text-[12px] font-bold text-rose-800 dark:text-rose-300 leading-snug truncate">
                                        {r.client_name}{r.quote_number ? ` · ${r.quote_number}` : ''}
                                    </p>
                                    <p className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 truncate">
                                        {r.issue_type === 'cancel'
                                            ? `${t('dynamic_island.cancel_alert_title', 'Demande d’annulation de chantier')}${r.reason ? ` — ${r.reason}` : ''}`
                                            : (r.requested_date
                                                ? `${t('dynamic_island.reschedule_move_to', 'Souhaite déplacer au')} ${r.requested_date}`
                                                : (r.reason || t('dynamic_island.reschedule_alert_title', 'Demande de changement de date')))}
                                    </p>
                                </div>
                                <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                            </button>
                        ))}
                    </div>
                )}

                {/* 0c. Live Site Logistics Alerts: Grue Supplement Needed & Bremat Discrepancies */}
                {(summary.grueAlerts?.length > 0 || summary.brematAlerts?.length > 0) && (
                    <div className="mb-3 space-y-1.5">
                        {summary.grueAlerts?.slice(0, 3).map((g) => (
                            <button
                                key={`grue-${g.id}`}
                                type="button"
                                onClick={() => {
                                    closePopover()
                                    navigate(`/admin/work-orders/${g.id}`)
                                }}
                                className="w-full flex items-center gap-2.5 rounded-[14px] px-3 py-2 text-left bg-rose-50/90 hover:bg-rose-100/80 dark:bg-rose-950/40 dark:hover:bg-rose-950/60 border border-rose-200/90 dark:border-rose-500/30 transition-colors cursor-pointer"
                            >
                                <span className="w-8 h-8 rounded-full bg-rose-500/15 text-rose-600 dark:text-rose-400 flex items-center justify-center shrink-0">
                                    <Truck className="w-4 h-4" />
                                </span>
                                <div className="min-w-0 flex-1">
                                    <p className="text-[12px] font-bold text-rose-800 dark:text-rose-300 leading-snug truncate tabular-nums">
                                        {t('dynamic_island.grue_badge', 'Grue nécessaire')} · {g.clientName} (+{g.deficitTons.toFixed(1)} T)
                                    </p>
                                    <p className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 truncate tabular-nums">
                                        {g.dailySandTons.toFixed(1)} T / {g.truckCapacityTons} T{g.teamName ? ` (${g.teamName})` : ''}{g.recommendedGrueName ? ` → ${g.recommendedGrueName}${g.recommendedGrueDistKm !== null ? ` (~${g.recommendedGrueDistKm} km)` : ''}` : ''}
                                    </p>
                                </div>
                                <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                            </button>
                        ))}
                        {summary.brematAlerts?.slice(0, 2).map((b) => (
                            <button
                                key={`bremat-${b.id}`}
                                type="button"
                                onClick={() => {
                                    closePopover()
                                    navigate(`/admin/work-orders/${b.id}`)
                                }}
                                className="w-full flex items-center gap-2.5 rounded-[14px] px-3 py-2 text-left bg-amber-50/90 hover:bg-amber-100/80 dark:bg-amber-950/40 dark:hover:bg-amber-950/60 border border-amber-200/90 dark:border-amber-500/30 transition-colors cursor-pointer"
                            >
                                <span className="w-8 h-8 rounded-full bg-amber-500/15 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
                                    <AlertTriangle className="w-4 h-4" />
                                </span>
                                <div className="min-w-0 flex-1">
                                    <p className="text-[12px] font-bold text-amber-900 dark:text-amber-300 leading-snug truncate tabular-nums">
                                        {t('dynamic_island.bremat_alert_title', 'Écart Bremat / surface déclarée')} · {b.clientName}
                                    </p>
                                    <p className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 truncate tabular-nums">
                                        Bremat {b.brematM3} m³ vs {b.reportedM3} m³ ({b.diffPct > 0 ? '+' : ''}{b.diffPct.toFixed(0)}%)
                                    </p>
                                </div>
                                <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                            </button>
                        ))}
                    </div>
                )}

                {/* 1. Unified Apple Inset Grouped Summary Strip */}
                <div className="grid grid-cols-3 divide-x divide-slate-200 dark:divide-slate-700 rounded-[14px] bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 shadow-[0_1px_2px_rgba(15,23,42,0.06)] mb-3 overflow-hidden">
                    <div
                        onClick={() => { closePopover(); navigate('/admin/planning') }}
                        className="px-3 py-2.5 hover:bg-slate-50 dark:hover:bg-white/[0.06] cursor-pointer transition-colors"
                    >
                        <div className="text-[11px] font-bold text-slate-700 dark:text-slate-300 truncate">
                            {t('dynamic_island.today', "Aujourd'hui")}
                        </div>
                        <div className="mt-0.5 text-[17px] font-black tracking-tight text-slate-950 dark:text-white tabular-nums leading-tight">
                            {summary.todayJobsCount > 0 ? (
                                <>
                                    <span className="text-emerald-600 dark:text-emerald-400">{summary.todayDoneCount}</span>
                                    <span className="text-slate-400 dark:text-slate-500">/</span>
                                    {summary.todayJobsCount}{' '}
                                    <span className="text-[11.5px] font-bold text-slate-700 dark:text-slate-300">{t('dynamic_island.done_short', 'faits')}</span>
                                </>
                            ) : (
                                <>0 <span className="text-[12px] font-bold text-slate-700 dark:text-slate-300">{t('dynamic_island.jobs_short', 'chantiers')}</span></>
                            )}
                        </div>
                        <div className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 tabular-nums truncate">
                            {summary.todayTotalM2} m² · {summary.todaySandTons} T
                        </div>
                    </div>

                    <div
                        onClick={() => { closePopover(); navigate('/admin/tracking') }}
                        className="px-3 py-2.5 hover:bg-slate-50 dark:hover:bg-white/[0.06] cursor-pointer transition-colors"
                    >
                        <div className="flex items-center gap-1.5 text-[11px] font-bold text-slate-700 dark:text-slate-300 truncate">
                            <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" />
                            <span className="truncate">{t('dynamic_island.fleet_gps', 'Flotte GPS')}</span>
                        </div>
                        <div className="mt-0.5 text-[17px] font-black tracking-tight text-slate-950 dark:text-white tabular-nums leading-tight">
                            {summary.todayEstimatedKm} <span className="text-[12px] font-bold text-slate-700 dark:text-slate-300">km {t('dynamic_island.estimated_short', 'estimați')}</span>
                        </div>
                        <div className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 tabular-nums truncate">
                            {summary.activeTrucks} {t('dynamic_island.active_plural', 'active')} · {summary.movingTrucks} {t('dynamic_island.moving_short', 'în mișcare')}
                        </div>
                    </div>

                    <div
                        onClick={() => { closePopover(); navigate('/admin/quotes') }}
                        className="px-3 py-2.5 hover:bg-slate-50 dark:hover:bg-white/[0.06] cursor-pointer transition-colors"
                    >
                        <div className="text-[11px] font-bold text-slate-700 dark:text-slate-300 truncate">
                            {t('dynamic_island.pending', 'En attente')}
                        </div>
                        <div className="mt-0.5 text-[17px] font-black tracking-tight text-slate-950 dark:text-white tabular-nums leading-tight">
                            {summary.pendingQuotesTotal} <span className="text-[12px] font-bold text-slate-700 dark:text-slate-300">{t('dynamic_island.quotes_short', 'devis')}</span>
                        </div>
                        <div className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 truncate">
                            {t('dynamic_island.quotes_title', 'Nouveaux devis')}
                        </div>
                    </div>
                </div>

                {/* 1b. Davide Chape AI Quick Launch Bar (1-tap Briefing + Instant Voice Mode) */}
                <div className="mb-3.5 rounded-[14px] bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 shadow-[0_1px_2px_rgba(15,23,42,0.06)] px-3 py-2 flex items-center justify-between gap-2">
                    <button
                        type="button"
                        onClick={() => {
                            closePopover()
                            navigate('/admin/assistant')
                        }}
                        className="flex items-center gap-2.5 min-w-0 flex-1 text-left cursor-pointer group"
                    >
                        <div className="w-8 h-8 rounded-full overflow-hidden ring-1 ring-black/10 dark:ring-white/15 shrink-0">
                            <img
                                src="/davide_ai_assistant.svg"
                                alt="Davide Chape AI"
                                className="w-full h-full object-cover block"
                            />
                        </div>
                        <div className="min-w-0">
                            <div className="text-[12.5px] font-extrabold text-slate-950 dark:text-white leading-tight truncate group-hover:text-[color:var(--tenant-bg)] transition-colors">
                                {t('dynamic_island.ai_title', 'Assistant IA')}
                            </div>
                            <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 truncate">
                                {t('dynamic_island.ai_subtitle', 'Briefing, devis & planning')}
                            </div>
                        </div>
                    </button>
                    <div className="flex items-center gap-1.5 shrink-0">
                        <button
                            type="button"
                            onClick={() => {
                                closePopover()
                                navigate('/admin/assistant?new=1&prompt=Briefing%20complet%20pentru%20azi')
                            }}
                            style={{
                                backgroundColor: 'var(--tenant-bg, #18181B)',
                                color: 'var(--tenant-accent-fg, #FFFFFF)',
                            }}
                            className="h-8 px-3 rounded-full text-[11.5px] font-bold inline-flex items-center gap-1 shadow-2xs hover:opacity-90 transition-opacity cursor-pointer whitespace-nowrap"
                        >
                            <Sparkles className="w-3.5 h-3.5 shrink-0" />
                            <span>{t('dynamic_island.ai_briefing', 'Briefing')}</span>
                        </button>
                        <button
                            type="button"
                            onClick={() => {
                                closePopover()
                                navigate('/admin/assistant?new=1&speak=1')
                            }}
                            title={t('assistant.car_mode_btn', 'Mode Voiture (Mains libres)')}
                            aria-label={t('assistant.car_mode_btn', 'Mode Voiture (Mains libres)')}
                            className="w-8 h-8 rounded-full inline-flex items-center justify-center border border-slate-300 dark:border-slate-600 bg-slate-50 dark:bg-slate-700/70 text-slate-800 dark:text-slate-100 hover:border-[color:var(--tenant-bg)] hover:text-[color:var(--tenant-bg)] transition-colors cursor-pointer shrink-0"
                        >
                            <Mic className="w-3.5 h-3.5" />
                        </button>
                    </div>
                </div>

                {/* 2. Unread Client Messages — Apple Inset Grouped Section */}
                <div className="mb-3.5">
                    <div className="flex items-center justify-between px-1.5 mb-1.5">
                        <span className="text-[12px] font-bold text-slate-800 dark:text-slate-200">
                            {t('dynamic_island.messages_clients', 'Messages clients')}
                            {summary.unreadMessagesCount > 0 ? ` (${summary.unreadMessagesCount})` : ''}
                        </span>
                        {summary.unreadMessagesCount > 0 && (
                            <button
                                type="button"
                                onClick={handleMarkAllMessagesRead}
                                className="text-[12px] font-bold text-sky-600 hover:text-sky-700 dark:text-sky-400 dark:hover:text-sky-300 cursor-pointer"
                            >
                                {t('dynamic_island.mark_all_read', 'Tout marquer lu')}
                            </button>
                        )}
                    </div>
                    <div className="rounded-[14px] bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 shadow-[0_1px_2px_rgba(15,23,42,0.06)] divide-y divide-slate-200 dark:divide-slate-700 overflow-hidden">
                        {summary.unreadMessages.length === 0 ? (
                            <div
                                onClick={() => { closePopover(); navigate('/admin/chats') }}
                                className="px-3.5 py-2.5 text-[12.5px] font-semibold text-slate-700 dark:text-slate-300 flex items-center justify-between hover:bg-slate-50 dark:hover:bg-white/[0.06] cursor-pointer transition-colors"
                            >
                                <span>{t('dynamic_island.no_unread_messages', 'Aucun message non lu')}</span>
                                <ChevronRight className="w-4 h-4 text-slate-500" />
                            </div>
                        ) : (
                            summary.unreadMessages.map(msg => (
                                <div
                                    key={msg.id || msg.work_order_id}
                                    onClick={() => {
                                        closePopover()
                                        navigate(`/admin/chats?wo_id=${msg.work_order_id}`)
                                    }}
                                    className="px-3.5 py-2.5 hover:bg-slate-50 dark:hover:bg-white/[0.08] cursor-pointer transition-colors flex items-center justify-between gap-2.5"
                                >
                                    <div className="min-w-0 flex-1">
                                        <div className="flex items-center gap-2">
                                            <span className="w-2 h-2 rounded-full bg-sky-500 shrink-0" />
                                            <span className="text-[13px] font-bold text-slate-950 dark:text-white truncate">
                                                {msg.work_order_title || msg.sender_name || 'Client'}
                                            </span>
                                            {msg.count > 1 && (
                                                <span className="px-1.5 py-0.5 rounded-full bg-slate-200 dark:bg-white/10 text-slate-800 dark:text-slate-200 text-[10.5px] font-bold tabular-nums leading-none">
                                                    {msg.count}
                                                </span>
                                            )}
                                        </div>
                                        <p className="text-[12px] font-semibold text-slate-700 dark:text-slate-300 truncate mt-0.5 pl-4">
                                            {msg.message}
                                        </p>
                                    </div>
                                    <ChevronRight className="w-4 h-4 text-slate-500 shrink-0" />
                                </div>
                            ))
                        )}
                    </div>
                </div>

                {/* 3. Segmented Switcher: Azi (Today's Live Site Progress) / Devize (Pending Quotes) */}
                <div>
                    <div className="flex items-center justify-between gap-2 px-0.5 mb-2">
                        <div className="inline-flex items-center rounded-[10px] bg-slate-200/85 dark:bg-slate-800 p-0.5 border border-slate-300/70 dark:border-slate-700/80">
                            <button
                                type="button"
                                onClick={() => setActiveSectionTab('today')}
                                className={`px-2.5 py-1 rounded-[8px] text-[11.5px] font-bold transition-all cursor-pointer inline-flex items-center gap-1.5 tabular-nums whitespace-nowrap ${
                                    activeSectionTab === 'today'
                                        ? 'bg-white dark:bg-slate-700 text-slate-950 dark:text-white shadow-2xs'
                                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                                }`}
                            >
                                <span>{t('dynamic_island.today', "Aujourd'hui")}</span>
                                <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-extrabold leading-none ${
                                    activeSectionTab === 'today'
                                        ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                        : 'bg-slate-300/70 dark:bg-slate-700 text-slate-700 dark:text-slate-300'
                                }`}>
                                    {summary.todayJobsCount > 0 ? `${summary.todayDoneCount}/${summary.todayJobsCount}` : 0}
                                </span>
                            </button>
                            <button
                                type="button"
                                onClick={() => setActiveSectionTab('quotes')}
                                className={`px-2.5 py-1 rounded-[8px] text-[11.5px] font-bold transition-all cursor-pointer inline-flex items-center gap-1.5 tabular-nums whitespace-nowrap ${
                                    activeSectionTab === 'quotes'
                                        ? 'bg-white dark:bg-slate-700 text-slate-950 dark:text-white shadow-2xs'
                                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                                }`}
                            >
                                <span className="capitalize">{t('dynamic_island.quotes_short', 'Devis')}</span>
                                <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-extrabold leading-none ${
                                    activeSectionTab === 'quotes'
                                        ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                                        : 'bg-slate-300/70 dark:bg-slate-700 text-slate-700 dark:text-slate-300'
                                }`}>
                                    {summary.pendingQuotesTotal}
                                </span>
                            </button>
                        </div>

                        {activeSectionTab === 'today' ? (
                            <button
                                type="button"
                                onClick={() => { closePopover(); navigate('/admin/planning') }}
                                className="text-[12px] font-bold text-sky-600 hover:text-sky-700 dark:text-sky-400 dark:hover:text-sky-300 cursor-pointer shrink-0"
                            >
                                {t('dynamic_island.open_planning', 'Planning')}
                            </button>
                        ) : (
                            <button
                                type="button"
                                onClick={() => { closePopover(); navigate('/admin/quotes') }}
                                className="text-[12px] font-bold text-sky-600 hover:text-sky-700 dark:text-sky-400 dark:hover:text-sky-300 cursor-pointer shrink-0 tabular-nums"
                            >
                                {t('dynamic_island.view_all', 'Voir tout')} ({summary.pendingQuotesTotal})
                            </button>
                        )}
                    </div>

                    {activeSectionTab === 'today' ? (
                    <div className="rounded-[14px] bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 shadow-[0_1px_2px_rgba(15,23,42,0.06)] overflow-hidden">
                        {summary.todayProgressJobs.length === 0 ? (
                            <div
                                onClick={() => { closePopover(); navigate('/admin/planning') }}
                                className="px-3.5 py-3 text-[12.5px] font-semibold text-slate-600 dark:text-slate-300 flex items-center justify-between hover:bg-slate-50 dark:hover:bg-white/[0.06] cursor-pointer transition-colors"
                            >
                                <span>{t('dynamic_island.no_jobs_today', "Aucun chantier planifié aujourd'hui")}</span>
                                <ChevronRight className="w-4 h-4 text-slate-500 shrink-0" />
                            </div>
                        ) : (
                            <>
                                {/* Overall Day Progress Bar */}
                                <div className="px-3.5 py-2.5 bg-slate-50/75 dark:bg-slate-900/45 border-b border-slate-200 dark:border-slate-700">
                                    <div className="flex items-center justify-between gap-2 text-[11px] font-bold tabular-nums mb-1.5">
                                        <span className="text-slate-700 dark:text-slate-200 truncate">
                                            {summary.todayDoneCount}/{summary.todayJobsCount} {t('dynamic_island.completed_of_total', 'terminés')}
                                            {summary.todayTotalM2 > 0 ? ` · ${summary.todayDoneM2}/${summary.todayTotalM2} m²` : ''}
                                        </span>
                                        <span className="text-emerald-700 dark:text-emerald-400 font-black shrink-0">
                                            {Math.min(100, summary.todayDonePct + summary.todayLivePct)}%
                                        </span>
                                    </div>
                                    <div className="h-2 w-full rounded-full bg-slate-200/90 dark:bg-slate-700/80 overflow-hidden flex">
                                        {summary.todayDonePct > 0 && (
                                            <div
                                                className="h-full bg-emerald-500 transition-all duration-500"
                                                style={{ width: `${summary.todayDonePct}%` }}
                                            />
                                        )}
                                        {summary.todayLivePct > 0 && (
                                            <div
                                                className="h-full bg-sky-500/85 animate-pulse transition-all duration-500"
                                                style={{ width: `${summary.todayLivePct}%` }}
                                            />
                                        )}
                                    </div>
                                </div>

                                {/* Per-Job Progress List */}
                                <div className="max-h-[250px] overflow-y-auto overscroll-contain divide-y divide-slate-200 dark:divide-slate-700">
                                    {summary.todayProgressJobs.map(job => {
                                        const isDone = job.state === 'done'
                                        const isLive = job.state === 'live'
                                        const isEnRoute = job.state === 'en_route'
                                        const barColorClass = isDone
                                            ? 'bg-emerald-500'
                                            : isLive
                                                ? (job.isOvertime ? 'bg-amber-500' : 'bg-sky-500')
                                                : isEnRoute
                                                    ? 'bg-rose-500'
                                                    : 'bg-slate-300 dark:bg-slate-600'

                                        let rightMeta = ''
                                        if (isDone) {
                                            const durStr = job.elapsedMinutes ? formatDurationCompact(job.elapsedMinutes) : ''
                                            const spanStr = (job.arrivedAt && job.departedAt) ? `${job.arrivedAt}–${job.departedAt}` : ''
                                            rightMeta = [job.teamName, spanStr || durStr, (spanStr && durStr) ? `(${durStr})` : ''].filter(Boolean).join(' · ')
                                        } else if (isLive) {
                                            const elap = job.elapsedMinutes ? formatDurationCompact(job.elapsedMinutes) : '—'
                                            const est = formatDurationCompact(job.estimatedMinutes)
                                            rightMeta = `${job.teamName ? `${job.teamName} · ` : ''}${elap} / ~${est}`
                                        } else if (isEnRoute) {
                                            const kmPart = job.estimatedRoadKm ? `~${job.estimatedRoadKm} km` : t('dynamic_island.en_route_short', 'En route')
                                            rightMeta = `${job.teamName ? `${job.teamName} · ` : ''}${kmPart} · ${t('dynamic_island.est_short', 'est.')} ~${formatDurationCompact(job.estimatedMinutes)}`
                                        } else {
                                            rightMeta = `${job.teamName ? `${job.teamName} · ` : ''}${t('dynamic_island.est_short', 'est.')} ~${formatDurationCompact(job.estimatedMinutes)}`
                                        }

                                        const paceTitle = `${t('dynamic_island.team_rate_tooltip', "Estimé selon la cadence de l'équipe")}: ${job.teamRate} m²/h`

                                        return (
                                            <div
                                                key={job.id}
                                                onClick={() => {
                                                    closePopover()
                                                    navigate(`/admin/work-orders/${job.id}`)
                                                }}
                                                title={paceTitle}
                                                className="px-3.5 py-2.5 hover:bg-slate-50 dark:hover:bg-white/[0.06] cursor-pointer transition-colors"
                                            >
                                                <div className="flex items-center justify-between gap-2 min-w-0">
                                                    <div className="flex items-center gap-1.5 min-w-0 flex-1">
                                                        {isLive ? (
                                                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-emerald-500 text-white text-[9px] font-black uppercase tracking-wide shrink-0 leading-none">
                                                                <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />
                                                                LIVE
                                                            </span>
                                                        ) : isEnRoute ? (
                                                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-rose-600 text-white text-[9px] font-black uppercase tracking-wide shrink-0 leading-none">
                                                                <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />
                                                                {t('dynamic_island.en_route_short', 'En route')}
                                                            </span>
                                                        ) : isDone ? (
                                                            <span className="w-4 h-4 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                                                                <Check className="w-2.5 h-2.5 stroke-[3.2]" />
                                                            </span>
                                                        ) : (
                                                            <span className="w-2 h-2 rounded-full bg-slate-300 dark:bg-slate-600 shrink-0 ml-1" />
                                                        )}
                                                        <span className="text-[12.5px] font-bold text-slate-950 dark:text-white truncate">
                                                            {job.clientName}
                                                        </span>
                                                        {job.city && (
                                                            <span className="text-[11.5px] font-semibold text-slate-500 dark:text-slate-400 truncate">
                                                                · {job.city}
                                                            </span>
                                                        )}
                                                    </div>
                                                    <div className="flex items-center gap-1 shrink-0 tabular-nums">
                                                        {job.sqm > 0 && (
                                                            <span className="text-[11.5px] font-extrabold text-slate-800 dark:text-slate-200 whitespace-nowrap">
                                                                {job.sqm} m²
                                                            </span>
                                                        )}
                                                        <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                                                    </div>
                                                </div>

                                                {/* Individual Job Progress Bar + Team / Elapsed / Estimated Time */}
                                                <div className="mt-1.5 flex items-center gap-2.5">
                                                    <div className="flex-1 h-1.5 rounded-full bg-slate-200/85 dark:bg-slate-700/80 overflow-hidden">
                                                        <div
                                                            className={`h-full rounded-full transition-all duration-500 ${barColorClass}`}
                                                            style={{ width: `${job.progressPct}%` }}
                                                        />
                                                    </div>
                                                    <span className={`text-[10.5px] font-semibold tabular-nums whitespace-nowrap shrink-0 ${
                                                        isLive
                                                            ? (job.isOvertime ? 'text-amber-600 dark:text-amber-400 font-bold' : 'text-sky-700 dark:text-sky-300 font-bold')
                                                            : isDone
                                                                ? 'text-emerald-700 dark:text-emerald-400'
                                                                : isEnRoute
                                                                    ? 'text-rose-600 dark:text-rose-400 font-bold'
                                                                    : 'text-slate-500 dark:text-slate-400'
                                                    }`}>
                                                        {rightMeta}
                                                    </span>
                                                </div>
                                            </div>
                                        )
                                    })}
                                </div>
                            </>
                        )}
                    </div>
                    ) : (
                    <div className="rounded-[14px] bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 shadow-[0_1px_2px_rgba(15,23,42,0.06)] divide-y divide-slate-200 dark:divide-slate-700 overflow-hidden max-h-[250px] overflow-y-auto overscroll-contain">
                        {summary.recentPendingQuotes.length === 0 ? (
                            <div
                                onClick={() => { closePopover(); navigate('/admin/quotes') }}
                                className="px-3.5 py-3 text-[12.5px] font-semibold text-slate-600 dark:text-slate-300 flex items-center justify-between hover:bg-slate-50 dark:hover:bg-white/[0.06] cursor-pointer transition-colors"
                            >
                                <span>{t('dynamic_island.latest_pending_quotes', 'Derniers devis en attente')} (0)</span>
                                <ChevronRight className="w-4 h-4 text-slate-500 shrink-0" />
                            </div>
                        ) : (
                            summary.recentPendingQuotes.map(q => {
                                const city = extractCityShort(q.site_address)
                                const vol = q.volumes?.[0] || {}
                                const isOnline = q.source_system === 'devis_online'
                                const isWeR = q.source_system === 'calculator_public' || q.source_system === 'we-r'
                                return (
                                    <div
                                        key={q.id}
                                        onClick={() => {
                                            closePopover()
                                            navigate(`/admin/work-orders/${q.id}`)
                                        }}
                                        className="px-3.5 py-2.5 hover:bg-slate-50 dark:hover:bg-white/[0.08] cursor-pointer transition-colors flex items-center justify-between gap-2.5"
                                    >
                                        <div className="flex items-center gap-2 min-w-0 flex-1">
                                            <span
                                                className={`w-2 h-2 rounded-full shrink-0 ${isWeR ? 'bg-amber-500' : isOnline ? 'bg-sky-500' : 'bg-slate-500'}`}
                                            />
                                            <span className="text-[13px] font-bold text-slate-950 dark:text-white truncate">
                                                {q.client_name || q.title || 'Client'}
                                            </span>
                                            {city && (
                                                <span className="text-[12px] font-semibold text-slate-600 dark:text-slate-300 truncate">
                                                    · {city}
                                                </span>
                                            )}
                                        </div>
                                        <div className="flex items-center gap-1.5 shrink-0 tabular-nums">
                                            {vol.quantity && (
                                                <span className="text-[12px] font-bold text-slate-700 dark:text-slate-200 whitespace-nowrap">
                                                    {vol.quantity} m²{vol.thickness ? ` · ${vol.thickness} cm` : ''}
                                                </span>
                                            )}
                                            <ChevronRight className="w-4 h-4 text-slate-500 shrink-0" />
                                        </div>
                                    </div>
                                )
                            })
                        )}
                    </div>
                    )}
                </div>

                {/* 4. Upcoming Belgian Public Holidays — Clean 2-row Inset card, localized full date, never truncated */}
                {(() => {
                    const upcomingHolidays = getUpcomingHolidays(2)
                    if (upcomingHolidays.length === 0) return null
                    const langCode = String(i18n?.language || 'fr').slice(0, 2).toLowerCase()
                    const localeMap = { ro: 'ro-RO', fr: 'fr-BE', nl: 'nl-BE', de: 'de-DE', en: 'en-GB' }
                    const dateLocale = localeMap[langCode] || 'fr-BE'
                    const fmtDate = (dStr) =>
                        new Date(dStr + 'T12:00:00').toLocaleDateString(dateLocale, { day: 'numeric', month: 'short', year: 'numeric' })
                    return (
                        <div className="mt-3 rounded-[12px] bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 shadow-[0_1px_2px_rgba(15,23,42,0.06)] divide-y divide-slate-200/80 dark:divide-slate-700/80 overflow-hidden">
                            {upcomingHolidays.map((h, idx) => (
                                <button
                                    key={h.date}
                                    type="button"
                                    onClick={() => {
                                        closePopover()
                                        navigate('/admin/planning')
                                        setTimeout(() => {
                                            window.dispatchEvent(new CustomEvent('jump-to-calendar-date', { detail: { date: h.date } }))
                                        }, 60)
                                    }}
                                    className="w-full flex items-center justify-between gap-2 px-3 py-2 text-[11.5px] hover:bg-slate-50 dark:hover:bg-white/[0.06] cursor-pointer transition-colors text-left"
                                >
                                    <div className="flex items-center gap-1.5 min-w-0">
                                        <CalendarDays className={`w-3.5 h-3.5 shrink-0 ${idx === 0 ? 'text-amber-500' : 'text-slate-400'}`} />
                                        {idx === 0 && (
                                            <span className="font-semibold text-slate-500 dark:text-slate-400 whitespace-nowrap shrink-0">
                                                {t('planning.next_holiday_full', 'Prochain férié')} :
                                            </span>
                                        )}
                                        <span className={`truncate ${idx === 0 ? 'font-bold text-slate-950 dark:text-white' : 'font-semibold text-slate-700 dark:text-slate-300'}`}>
                                            {t(`holidays.${h.name.replace(/[^a-zA-Z]/g, '').toLowerCase()}`, h.name)}
                                        </span>
                                    </div>
                                    <span className="text-[11px] font-bold text-slate-700 dark:text-slate-200 tabular-nums whitespace-nowrap shrink-0">
                                        {fmtDate(h.date)}
                                    </span>
                                </button>
                            ))}
                        </div>
                    )
                })()}
                </div>
            </div>
        </div>
    )
}
