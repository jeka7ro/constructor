import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { useParams, useSearchParams } from 'react-router-dom'
import { MapContainer, TileLayer, Marker, Polyline, useMap } from 'react-leaflet'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { Truck, MapPin, CheckCircle2, Clock, ShieldCheck, RefreshCw, Calendar, Layers, Crosshair, Navigation, Phone, MessageCircle, Send, X, ChevronUp } from 'lucide-react'
import { useTenantStore } from '../../store/tenantStore'

const COPY = {
    fr: {
        liveBadge: 'En direct',
        enRouteTitle: 'Votre équipe est en route',
        enRouteBadge: 'EN ROUTE',
        arrivingAround: 'Arrivée vers',
        preparingTitle: 'Intervention prévue aujourd\'hui',
        preparingSub: 'Le suivi en direct du camion apparaîtra automatiquement à ~45 min de son arrivée sur votre chantier.',
        approachingTitle: 'Votre équipe est en route',
        approachingSub: 'La position exacte sur la carte s\'affichera automatiquement à ~45 min de l\'arrivée.',
        arrivedTitle: 'Votre équipe est arrivée',
        arrivedSub: 'Le suivi GPS a été désactivé automatiquement à l\'arrivée sur place.',
        arrivedAt: 'Arrivée à',
        completedTitle: 'Intervention terminée',
        completedSub: 'Ce lien temporaire de suivi en direct a expiré.',
        futureTitle: 'Disponible le jour du chantier',
        futureSub: 'Ce lien temporaire s\'activera automatiquement le :',
        expiredTitle: 'Lien de suivi expiré',
        expiredSub: 'Le suivi en direct est actif uniquement le jour de l\'intervention jusqu\'à l\'arrivée.',
        stepDeparted: 'Départ',
        stepOnWay: 'En route',
        stepSite: 'Chantier',
        distLabel: 'Distance',
        destLabel: 'Destination',
        minShort: 'min',
        updated: 'Màj',
        refresh: 'Actualiser',
        recenter: 'Recentrer',
        satellite: 'Satellite',
        callBtn: 'Appeler',
        msgBtn: 'Message',
        msgPlaceholder: 'Code portail, accès, parking...',
        msgSend: 'Envoyer',
        msgSent: 'Message envoyé à notre équipe !',
        msgError: 'Impossible d\'envoyer le message.',
        privacyNote: 'Lien temporaire · actif aujourd\'hui jusqu\'à l\'arrivée',
    },
    nl: {
        liveBadge: 'Live',
        enRouteTitle: 'Ons team is onderweg',
        enRouteBadge: 'ONDERWEG',
        arrivingAround: 'Aankomst rond',
        preparingTitle: 'Vandaag gepland',
        preparingSub: 'Het live volgen van de vrachtwagen start automatisch op ~45 min van aankomst op uw werf.',
        approachingTitle: 'Ons team is onderweg',
        approachingSub: 'De exacte positie op de kaart verschijnt automatisch op ~45 min van aankomst.',
        arrivedTitle: 'Ons team is aangekomen',
        arrivedSub: 'GPS-tracking is automatisch gestopt bij aankomst op de werf.',
        arrivedAt: 'Aangekomen om',
        completedTitle: 'Interventie voltooid',
        completedSub: 'Deze tijdelijke live-trackinglink is verlopen.',
        futureTitle: 'Beschikbaar op de werkdag',
        futureSub: 'Deze tijdelijke link wordt automatisch actief op:',
        expiredTitle: 'Trackinglink verlopen',
        expiredSub: 'Live tracking is enkel actief op de dag van de werken tot aankomst.',
        stepDeparted: 'Vertrek',
        stepOnWay: 'Onderweg',
        stepSite: 'Werf',
        distLabel: 'Afstand',
        destLabel: 'Bestemming',
        minShort: 'min',
        updated: 'Bijgewerkt',
        refresh: 'Vernieuwen',
        recenter: 'Centreren',
        satellite: 'Satelliet',
        callBtn: 'Bellen',
        msgBtn: 'Bericht',
        msgPlaceholder: 'Poortcode, toegang, parking...',
        msgSend: 'Versturen',
        msgSent: 'Bericht verzonden naar ons team!',
        msgError: 'Kan bericht niet verzenden.',
        privacyNote: 'Tijdelijke link · enkel vandaag geldig tot aankomst',
    },
    en: {
        liveBadge: 'Live',
        enRouteTitle: 'Your team is on the way',
        enRouteBadge: 'ON THE WAY',
        arrivingAround: 'Arriving around',
        preparingTitle: 'Scheduled for today',
        preparingSub: 'Live truck tracking will appear automatically once the team is within ~45 min of your site.',
        approachingTitle: 'Your team is on the way',
        approachingSub: 'Live map position will appear automatically when the truck is ~45 min away.',
        arrivedTitle: 'Your team has arrived',
        arrivedSub: 'Live GPS tracking ended automatically upon arrival on site.',
        arrivedAt: 'Arrived at',
        completedTitle: 'Work completed',
        completedSub: 'This temporary live tracking link has expired.',
        futureTitle: 'Available on your work day',
        futureSub: 'This temporary link activates automatically on:',
        expiredTitle: 'Tracking link expired',
        expiredSub: 'Live tracking is active only on the scheduled day until arrival.',
        stepDeparted: 'Departed',
        stepOnWay: 'On the way',
        stepSite: 'Site',
        distLabel: 'Distance',
        destLabel: 'Destination',
        minShort: 'min',
        updated: 'Updated',
        refresh: 'Refresh',
        recenter: 'Recenter',
        satellite: 'Satellite',
        callBtn: 'Call',
        msgBtn: 'Message',
        msgPlaceholder: 'Gate code, access, parking...',
        msgSend: 'Send',
        msgSent: 'Message sent to our team!',
        msgError: 'Could not send message.',
        privacyNote: 'Temporary link · active today only until arrival',
    },
    de: {
        liveBadge: 'Live',
        enRouteTitle: 'Unser Team ist unterwegs',
        enRouteBadge: 'UNTERWEGS',
        arrivingAround: 'Ankunft ca.',
        preparingTitle: 'Für heute geplant',
        preparingSub: 'Das Live-Tracking startet automatisch ab ~45 Min. vor Ankunft auf Ihrer Baustelle.',
        approachingTitle: 'Unser Team ist unterwegs',
        approachingSub: 'Die genaue Kartenposition erscheint automatisch ab ~45 Min. vor Ankunft.',
        arrivedTitle: 'Unser Team ist angekommen',
        arrivedSub: 'Das GPS-Tracking wurde bei Ankunft automatisch beendet.',
        arrivedAt: 'Angekommen um',
        completedTitle: 'Einsatz abgeschlossen',
        completedSub: 'Dieser temporäre Live-Tracking-Link ist abgelaufen.',
        futureTitle: 'Am Einsatztag verfügbar',
        futureSub: 'Dieser temporäre Link wird automatisch aktiv am:',
        expiredTitle: 'Tracking-Link abgelaufen',
        expiredSub: 'Das Live-Tracking ist nur am Einsatztag bis zur Ankunft aktiv.',
        stepDeparted: 'Abfahrt',
        stepOnWay: 'Unterwegs',
        stepSite: 'Baustelle',
        distLabel: 'Entfernung',
        destLabel: 'Ziel',
        minShort: 'Min.',
        updated: 'Aktualisiert',
        refresh: 'Aktualisieren',
        recenter: 'Zentrieren',
        satellite: 'Satellit',
        callBtn: 'Anrufen',
        msgBtn: 'Nachricht',
        msgPlaceholder: 'Torcode, Zufahrt, Parkplatz...',
        msgSend: 'Senden',
        msgSent: 'Nachricht an unser Team gesendet!',
        msgError: 'Nachricht konnte nicht gesendet werden.',
        privacyNote: 'Temporärer Link · heute gültig bis zur Ankunft',
    },
}

// Prevent Leaflet double-init error on HMR
if (L?.Map?.prototype && !L.Map.prototype.__safeTrackInitPatched) {
    const origInit = L.Map.prototype._initContainer
    L.Map.prototype._initContainer = function (id) {
        const el = typeof id === 'string' ? document.getElementById(id) : id
        if (el && el._leaflet_id) {
            el._leaflet_id = null
            el.innerHTML = ''
        }
        return origInit.call(this, id)
    }
    L.Map.prototype.__safeTrackInitPatched = true
}

function formatDateEU(iso) {
    if (!iso || !iso.includes('-')) return iso || ''
    const [y, m, d] = iso.split('-')
    return `${d}/${m}/${y}`
}

function getEstimatedArrivalClock(etaMinutes) {
    if (!etaMinutes || etaMinutes <= 0) return ''
    const target = new Date(Date.now() + etaMinutes * 60000)
    return target.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

function computeBearingDeg(fromPos, toPos) {
    if (!fromPos || !toPos) return 0
    const lat1 = (fromPos[0] * Math.PI) / 180
    const lat2 = (toPos[0] * Math.PI) / 180
    const dLon = ((toPos[1] - fromPos[1]) * Math.PI) / 180
    const y = Math.sin(dLon) * Math.cos(lat2)
    const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon)
    return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360
}

function createTruckMarkerIcon(accentColor, etaLabel, headingDeg = 0) {
    const safeEta = etaLabel ? String(etaLabel).replace(/</g, '&lt;') : ''
    const deg = Number.isFinite(headingDeg) ? Math.round(headingDeg) : 0
    return L.divIcon({
        className: 'public-live-truck-marker',
        html: `
            <div style="position:relative;display:flex;flex-direction:column;align-items:center;transform:translate(-50%,-50%);pointer-events:none;">
                ${safeEta ? `
                    <div style="margin-bottom:6px;padding:3px 9px;border-radius:999px;background:#111113;color:#ffffff;font-family:-apple-system,BlinkMacSystemFont,'SF Pro Text',sans-serif;font-size:11px;font-weight:800;letter-spacing:-0.01em;white-space:nowrap;box-shadow:0 6px 16px rgba(0,0,0,0.28);border:1px solid rgba(255,255,255,0.2);">
                        ${safeEta}
                    </div>
                ` : ''}
                <div style="position:relative;width:52px;height:52px;display:flex;align-items:center;justify-content:center;">
                    <span style="position:absolute;inset:-4px;border-radius:999px;background:${accentColor};opacity:0.22;animation:ping 2s cubic-bezier(0,0,0.2,1) infinite;"></span>
                    <div style="position:relative;width:44px;height:44px;border-radius:999px;background:#ffffff;box-shadow:0 8px 24px rgba(0,0,0,0.30);border:2px solid ${accentColor};display:flex;align-items:center;justify-content:center;">
                        <div style="transform:rotate(${deg}deg);transition:transform 450ms cubic-bezier(0.22,1,0.36,1);display:flex;align-items:center;justify-content:center;">
                            <svg width="26" height="26" viewBox="0 0 32 32" fill="none">
                                <!-- Top-down Uber-style mixer/screed truck pointing UP (0 deg = North) -->
                                <rect x="9" y="12" width="14" height="16" rx="3.5" fill="${accentColor}" />
                                <rect x="11" y="14.5" width="10" height="11" rx="2" fill="#ffffff" fill-opacity="0.28" />
                                <rect x="10" y="4" width="12" height="9" rx="3" fill="#111113" />
                                <rect x="11.5" y="5.5" width="9" height="4" rx="1.5" fill="#7dd3fc" />
                                <circle cx="11.5" cy="4.2" r="1.2" fill="#fef08a" />
                                <circle cx="20.5" cy="4.2" r="1.2" fill="#fef08a" />
                            </svg>
                        </div>
                    </div>
                </div>
            </div>
        `,
        iconSize: [0, 0],
        iconAnchor: [0, 0],
    })
}

function AnimatedTruckMarker({ position, accentColor, etaLabel, headingDeg }) {
    const markerRef = useRef(null)
    const currentPosRef = useRef(position)
    const animFrameRef = useRef(null)

    const icon = useMemo(
        () => createTruckMarkerIcon(accentColor, etaLabel, headingDeg),
        [accentColor, etaLabel, Math.round((headingDeg || 0) / 5) * 5]
    )

    useEffect(() => {
        const marker = markerRef.current
        if (!marker || !position) return

        const startPos = currentPosRef.current || position
        const endPos = position
        const dLat = endPos[0] - startPos[0]
        const dLng = endPos[1] - startPos[1]

        // If tiny movement or first frame, snap cleanly
        if (Math.abs(dLat) + Math.abs(dLng) < 0.000005) {
            marker.setLatLng(endPos)
            currentPosRef.current = endPos
            return
        }

        if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current)
        const durationMs = 1400
        const t0 = performance.now()

        const tick = (now) => {
            const p = Math.min(1, (now - t0) / durationMs)
            // Ease-out cubic glide like Uber
            const ease = 1 - Math.pow(1 - p, 3)
            const cur = [startPos[0] + dLat * ease, startPos[1] + dLng * ease]
            marker.setLatLng(cur)
            currentPosRef.current = cur
            if (p < 1) {
                animFrameRef.current = requestAnimationFrame(tick)
            }
        }
        animFrameRef.current = requestAnimationFrame(tick)

        return () => {
            if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current)
        }
    }, [position?.[0], position?.[1]])

    return <Marker ref={markerRef} position={currentPosRef.current || position} icon={icon} zIndexOffset={1000} />
}

function createSiteMarkerIcon(cityLabel) {
    const safeCity = cityLabel ? String(cityLabel).replace(/</g, '&lt;') : ''
    return L.divIcon({
        className: 'public-live-site-marker',
        html: `
            <div style="position:relative;display:flex;flex-direction:column;align-items:center;transform:translate(-50%,-88%);">
                ${safeCity ? `
                    <div style="margin-bottom:5px;padding:3px 10px;border-radius:999px;background:rgba(255,255,255,0.96);color:#111113;font-family:-apple-system,BlinkMacSystemFont,'SF Pro Text',sans-serif;font-size:11.5px;font-weight:800;white-space:nowrap;box-shadow:0 4px 14px rgba(0,0,0,0.18);border:1px solid rgba(15,23,42,0.1);">
                        ${safeCity}
                    </div>
                ` : ''}
                <div style="width:34px;height:34px;border-radius:999px;background:#111113;border:3px solid #ffffff;box-shadow:0 8px 20px rgba(0,0,0,0.32);display:flex;align-items:center;justify-content:center;">
                    <div style="width:10px;height:10px;border-radius:999px;background:#ffffff;"></div>
                </div>
                <div style="width:2.5px;height:8px;background:#111113;margin-top:-1px;border-radius:2px;"></div>
            </div>
        `,
        iconSize: [0, 0],
        iconAnchor: [0, 0],
    })
}

function MapViewportController({ sitePos, truckPos, routePoints, recenterSeq }) {
    const map = useMap()
    const fittedRouteRef = useRef(false)
    const lastRecenterRef = useRef(recenterSeq)

    useEffect(() => {
        if (!map || !sitePos) return
        const isManualRecenter = recenterSeq !== lastRecenterRef.current
        const hasRealRoute = Boolean(routePoints && routePoints.length > 2)

        // Fit once on first site/truck load, once more when OSRM road geometry arrives, and whenever user taps Recenter
        if (fittedRouteRef.current && !isManualRecenter) return
        if (hasRealRoute || isManualRecenter) {
            fittedRouteRef.current = true
        }
        lastRecenterRef.current = recenterSeq

        const isDesktop = typeof window !== 'undefined' && window.innerWidth >= 768
        const padTopLeft = isDesktop ? [80, 96] : [44, 96]
        const padBottomRight = isDesktop ? [80, 290] : [44, 290]

        try {
            map.invalidateSize({ animate: false })
            if (truckPos) {
                const pts = (routePoints && routePoints.length >= 2) ? [...routePoints, truckPos, sitePos] : [truckPos, sitePos]
                const bounds = L.latLngBounds(pts)
                map.fitBounds(bounds, {
                    paddingTopLeft: padTopLeft,
                    paddingBottomRight: padBottomRight,
                    maxZoom: 14,
                    animate: isManualRecenter,
                })
            } else {
                map.setView(sitePos, 15, { animate: isManualRecenter })
            }
        } catch (_) {}
    }, [map, sitePos?.[0], sitePos?.[1], Boolean(truckPos), Boolean(routePoints && routePoints.length > 2), recenterSeq])

    return null
}

export default function PublicLiveTrack() {
    const { token } = useParams()
    const tenant = useTenantStore((state) => state.tenant)
    const [searchParams, setSearchParams] = useSearchParams()
    const paramLang = (searchParams.get('lang') || '').toLowerCase().slice(0, 2)
    const [lang, setLang] = useState(['fr', 'nl', 'en', 'de'].includes(paramLang) ? paramLang : 'fr')
    const [data, setData] = useState(null)
    const [loading, setLoading] = useState(true)
    const [refreshing, setRefreshing] = useState(false)
    const [lastUpdated, setLastUpdated] = useState(null)
    const [isSatellite, setIsSatellite] = useState(false)
    const [recenterSeq, setRecenterSeq] = useState(0)
    const [osrmRoute, setOsrmRoute] = useState(null)
    const [demoIndex, setDemoIndex] = useState(0)
    const [truckHeading, setTruckHeading] = useState(0)
    const [showMsgBox, setShowMsgBox] = useState(false)
    const [msgText, setMsgText] = useState('')
    const [sendingMsg, setSendingMsg] = useState(false)
    const [msgFeedback, setMsgFeedback] = useState(null) // 'sent' | 'error' | null
    const [sheetCollapsed, setSheetCollapsed] = useState(false)
    const [sheetBodyHeight, setSheetBodyHeight] = useState(175)
    const [sheetTranslateY, setSheetTranslateY] = useState(0)
    const [isDraggingSheet, setIsDraggingSheet] = useState(false)
    const sheetCardRef = useRef(null)
    const sheetBodyRef = useRef(null)
    const sheetBodyHeightRef = useRef(175)
    const sheetCollapsedRef = useRef(false)
    const dragStateRef = useRef({ active: false, startY: 0, startTranslate: 0, startTime: 0, lastY: 0, moved: false })
    const prevLivePosRef = useRef(null)
    const lastRouteKeyRef = useRef('')

    useEffect(() => {
        sheetCollapsedRef.current = sheetCollapsed
        if (!dragStateRef.current.active) {
            setSheetTranslateY(sheetCollapsed ? sheetBodyHeightRef.current : 0)
        }
    }, [sheetCollapsed])

    // Measure collapsible body height dynamically so collapsed detent always leaves exact compact bar visible
    useEffect(() => {
        const bodyEl = sheetBodyRef.current
        if (!bodyEl) return
        const measure = () => {
            const h = Math.round(bodyEl.getBoundingClientRect().height)
            if (h > 20) {
                sheetBodyHeightRef.current = h
                setSheetBodyHeight(h)
                if (sheetCollapsedRef.current && !dragStateRef.current.active) {
                    setSheetTranslateY(h)
                }
            }
        }
        measure()
        if (typeof ResizeObserver !== 'undefined') {
            const ro = new ResizeObserver(measure)
            ro.observe(bodyEl)
            return () => ro.disconnect()
        }
    }, [loading, data?.status, showMsgBox, msgFeedback])

    // Native Apple Maps GPU translate3d finger-tracking drag physics (1:1 finger follow + iOS spring release)
    useEffect(() => {
        const el = sheetCardRef.current
        if (!el) return

        const isInteractiveTarget = (target) => {
            if (!target || typeof target.closest !== 'function') return false
            return Boolean(target.closest('button, a, input, textarea, form'))
        }

        const startDrag = (clientY, target) => {
            if (isInteractiveTarget(target)) return false
            const maxY = sheetBodyHeightRef.current || 175
            const baseY = sheetCollapsedRef.current ? maxY : 0
            dragStateRef.current = {
                active: true,
                startY: clientY,
                startTranslate: baseY,
                startTime: performance.now(),
                lastY: clientY,
                moved: false,
            }
            setIsDraggingSheet(true)
            return true
        }

        const moveDrag = (clientY, preventDefaultFn) => {
            const st = dragStateRef.current
            if (!st.active) return
            const delta = clientY - st.startY
            st.lastY = clientY
            if (Math.abs(delta) > 4) {
                st.moved = true
                if (preventDefaultFn) preventDefaultFn()
                const maxY = sheetBodyHeightRef.current || 175
                let nextY = st.startTranslate + delta
                // Soft Apple rubber-band past top (0) or bottom (maxY)
                if (nextY < 0) nextY = nextY * 0.22
                if (nextY > maxY) nextY = maxY + (nextY - maxY) * 0.22
                setSheetTranslateY(nextY)
            }
        }

        const endDrag = () => {
            const st = dragStateRef.current
            if (!st.active) return
            st.active = false
            const delta = st.lastY - st.startY
            const elapsed = Math.max(1, performance.now() - st.startTime)
            const velocity = delta / elapsed // px/ms
            const maxY = sheetBodyHeightRef.current || 175
            const projectedY = st.startTranslate + delta

            setIsDraggingSheet(false)

            if (st.moved) {
                let targetCollapsed = sheetCollapsedRef.current
                if (velocity > 0.28) {
                    targetCollapsed = true
                } else if (velocity < -0.28) {
                    targetCollapsed = false
                } else {
                    targetCollapsed = projectedY > maxY * 0.38
                }
                setSheetCollapsed(targetCollapsed)
                setSheetTranslateY(targetCollapsed ? maxY : 0)
            } else {
                setSheetTranslateY(sheetCollapsedRef.current ? maxY : 0)
            }
        }

        const onTouchStart = (e) => {
            if (e.touches.length !== 1) return
            startDrag(e.touches[0].clientY, e.target)
        }
        const onTouchMove = (e) => {
            if (!dragStateRef.current.active || e.touches.length !== 1) return
            moveDrag(e.touches[0].clientY, () => {
                if (e.cancelable) e.preventDefault()
            })
        }
        const onTouchEnd = () => endDrag()

        const onMouseDown = (e) => {
            if (e.button !== 0) return
            if (!startDrag(e.clientY, e.target)) return
            const onWinMove = (ev) => moveDrag(ev.clientY, () => ev.preventDefault())
            const onWinUp = () => {
                endDrag()
                window.removeEventListener('mousemove', onWinMove)
                window.removeEventListener('mouseup', onWinUp)
            }
            window.addEventListener('mousemove', onWinMove)
            window.addEventListener('mouseup', onWinUp)
        }

        el.addEventListener('touchstart', onTouchStart, { passive: true })
        el.addEventListener('touchmove', onTouchMove, { passive: false })
        el.addEventListener('touchend', onTouchEnd, { passive: true })
        el.addEventListener('touchcancel', onTouchEnd, { passive: true })
        el.addEventListener('mousedown', onMouseDown)

        return () => {
            el.removeEventListener('touchstart', onTouchStart)
            el.removeEventListener('touchmove', onTouchMove)
            el.removeEventListener('touchend', onTouchEnd)
            el.removeEventListener('touchcancel', onTouchEnd)
            el.removeEventListener('mousedown', onMouseDown)
        }
    }, [loading, data?.status, data?.site_lat])

    const handleToggleSheet = () => {
        if (dragStateRef.current.moved) {
            dragStateRef.current.moved = false
            return
        }
        setSheetCollapsed(v => !v)
    }

    const collapseProgress = sheetBodyHeight > 0
        ? Math.max(0, Math.min(1, sheetTranslateY / sheetBodyHeight))
        : (sheetCollapsed ? 1 : 0)

    const isDemoMode = useMemo(() => {
        if (token === 'demo') return true
        if (typeof window === 'undefined') return false
        const h = window.location.hostname
        const isLocal = h === 'localhost' || h === '127.0.0.1' || h.endsWith('.localhost')
        return isLocal && searchParams.get('preview') === 'en_route'
    }, [token, searchParams])

    const handleSendQuickMessage = async (e) => {
        e.preventDefault()
        if (!token || !msgText.trim() || sendingMsg) return
        setSendingMsg(true)
        setMsgFeedback(null)
        if (token === 'demo') {
            setTimeout(() => {
                setMsgText('')
                setMsgFeedback('sent')
                setSendingMsg(false)
                setTimeout(() => {
                    setShowMsgBox(false)
                    setMsgFeedback(null)
                }, 2200)
            }, 350)
            return
        }
        try {
            const resp = await fetch(`/api/public/work-orders/${encodeURIComponent(token)}/messages`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ message: msgText.trim() }),
            })
            if (resp.ok) {
                setMsgText('')
                setMsgFeedback('sent')
                setTimeout(() => {
                    setShowMsgBox(false)
                    setMsgFeedback(null)
                }, 2200)
            } else {
                setMsgFeedback('error')
            }
        } catch {
            setMsgFeedback('error')
        } finally {
            setSendingMsg(false)
        }
    }

    const fetchLive = useCallback(async (isManual = false) => {
        if (!token) return
        if (isManual) setRefreshing(true)
        if (token === 'demo') {
            setData({
                available: true,
                status: 'en_route',
                org_name: tenant?.name || 'Davide Chape',
                org_logo: tenant?.logo_url || null,
                org_primary_color: tenant?.primary_color || '#007EA7',
                org_phone: '+32493370777',
                site_lat: 50.8284,
                site_lng: 4.3674,
                site_city: 'Ixelles',
                truck_lat: 50.7604,
                truck_lng: 4.2754,
                estimated_road_km: 14.2,
                eta_minutes: 16,
            })
            setLastUpdated(new Date())
            setLoading(false)
            setRefreshing(false)
            return
        }
        const isLocalHost = typeof window !== 'undefined' && (
            window.location.hostname === 'localhost' ||
            window.location.hostname === '127.0.0.1' ||
            window.location.hostname.endsWith('.localhost')
        )
        const previewMode = isLocalHost ? searchParams.get('preview') : null
        try {
            const resp = await fetch(`/api/public/work-orders/${encodeURIComponent(token)}/live-truck`, {
                cache: 'no-store',
            })
            if (resp.ok) {
                let json = await resp.json()
                if (previewMode === 'en_route') {
                    const sLat = json?.site_lat ?? 50.8284
                    const sLng = json?.site_lng ?? 4.3674
                    json = {
                        ...json,
                        available: true,
                        status: 'en_route',
                        site_lat: sLat,
                        site_lng: sLng,
                        site_city: json?.site_city || 'Ixelles',
                        truck_lat: Number((sLat - 0.068).toFixed(5)),
                        truck_lng: Number((sLng - 0.092).toFixed(5)),
                        estimated_road_km: 14.2,
                        eta_minutes: 16,
                    }
                }
                setData(json)
                setLastUpdated(new Date())
                if (!paramLang && json?.client_language && ['fr', 'nl', 'en', 'de'].includes(json.client_language)) {
                    setLang(json.client_language)
                }
            } else {
                setData({ available: false, status: 'unavailable' })
            }
        } catch {
            // Keep last known state on transient network hiccup
        } finally {
            setLoading(false)
            setRefreshing(false)
        }
    }, [token, paramLang, searchParams])

    useEffect(() => {
        void fetchLive(false)
    }, [fetchLive])

    // Auto-refresh ONLY while actively en_route (25s) or approaching/preparing today (35s); stop completely once arrived/completed/expired
    useEffect(() => {
        const status = data?.status
        if (!status || !['en_route', 'approaching_soon', 'preparing'].includes(status)) return
        const intervalMs = status === 'en_route' ? 25000 : 35000
        const id = setInterval(() => {
            if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
                void fetchLive(false)
            }
        }, intervalMs)
        return () => clearInterval(id)
    }, [data?.status, fetchLive])

    const status = data?.status || 'unavailable'
    const isEnRoute = status === 'en_route' && data?.available && data?.truck_lat != null && data?.truck_lng != null
    const isApproachingSoon = status === 'approaching_soon'
    const isPreparing = status === 'preparing'
    const isArrived = status === 'arrived'
    const isCompleted = status === 'completed'
    const isFuture = status === 'not_today' && data?.is_future
    const hasSiteMap = (isEnRoute || isApproachingSoon || isPreparing || isArrived) && data?.site_lat != null && data?.site_lng != null
    const accent = data?.org_primary_color || tenant?.primary_color || '#007EA7'
    const resolvedLogo = data?.org_logo || tenant?.logo_url || null
    const resolvedOrgName = data?.org_name || tenant?.name || 'Davide Chape'

    // Fetch real road geometry from free OSRM when en_route (rounded to ~100m so it doesn't spam on tiny drifts)
    useEffect(() => {
        if (!isEnRoute || data?.site_lat == null || data?.site_lng == null) {
            setOsrmRoute(null)
            return
        }
        const key = `${Number(data.truck_lat).toFixed(3)},${Number(data.truck_lng).toFixed(3)}->${Number(data.site_lat).toFixed(4)},${Number(data.site_lng).toFixed(4)}`
        if (lastRouteKeyRef.current === key) return
        lastRouteKeyRef.current = key

        let cancelled = false
        const url = `https://router.project-osrm.org/route/v1/driving/${data.truck_lng},${data.truck_lat};${data.site_lng},${data.site_lat}?overview=full&geometries=geojson`
        fetch(url)
            .then(r => (r.ok ? r.json() : null))
            .then(res => {
                if (cancelled) return
                const coords = res?.routes?.[0]?.geometry?.coordinates
                if (Array.isArray(coords) && coords.length >= 2) {
                    setOsrmRoute({
                        points: coords.map(([lng, lat]) => [lat, lng]),
                        distanceKm: res.routes[0].distance ? Math.round((res.routes[0].distance / 1000) * 10) / 10 : null,
                        durationMin: res.routes[0].duration ? Math.max(2, Math.round(res.routes[0].duration / 60)) : null,
                    })
                }
            })
            .catch(() => {})
        return () => { cancelled = true }
    }, [isEnRoute, data?.truck_lat, data?.truck_lng, data?.site_lat, data?.site_lng])

    // On /track/demo or localhost ?preview=en_route: smoothly drive the truck along the real OSRM road route
    useEffect(() => {
        if (!isDemoMode || !osrmRoute?.points || osrmRoute.points.length < 3) return
        setDemoIndex(0)
        const totalPts = osrmRoute.points.length
        const step = Math.max(1, Math.floor(totalPts / 80))
        const id = setInterval(() => {
            setDemoIndex(prev => {
                const next = prev + step
                return next >= totalPts - 1 ? 0 : next
            })
        }, 900)
        return () => clearInterval(id)
    }, [isDemoMode, osrmRoute?.points])

    const c = COPY[lang] || COPY.fr

    const sitePos = useMemo(
        () => (data?.site_lat != null && data?.site_lng != null ? [Number(data.site_lat), Number(data.site_lng)] : null),
        [data?.site_lat, data?.site_lng]
    )

    const truckPos = useMemo(() => {
        if (!isEnRoute) return null
        if (isDemoMode && osrmRoute?.points && osrmRoute.points.length >= 2) {
            const idx = Math.min(demoIndex, osrmRoute.points.length - 1)
            return osrmRoute.points[idx]
        }
        return [Number(data.truck_lat), Number(data.truck_lng)]
    }, [isEnRoute, isDemoMode, osrmRoute, demoIndex, data?.truck_lat, data?.truck_lng])

    const activeRoutePoints = useMemo(() => {
        if (!isEnRoute || !truckPos || !sitePos) return null
        if (osrmRoute?.points && osrmRoute.points.length >= 2) {
            if (isDemoMode) {
                const idx = Math.min(demoIndex, osrmRoute.points.length - 2)
                return osrmRoute.points.slice(idx)
            }
            return osrmRoute.points
        }
        return [truckPos, sitePos]
    }, [isEnRoute, isDemoMode, demoIndex, truckPos, sitePos, osrmRoute])

    // Update smooth compass heading from route geometry or consecutive GPS positions
    useEffect(() => {
        if (!truckPos) return
        if (activeRoutePoints && activeRoutePoints.length >= 2) {
            const lookAhead = activeRoutePoints[Math.min(2, activeRoutePoints.length - 1)]
            if (lookAhead && (Math.abs(lookAhead[0] - truckPos[0]) + Math.abs(lookAhead[1] - truckPos[1]) > 0.00005)) {
                setTruckHeading(computeBearingDeg(truckPos, lookAhead))
                prevLivePosRef.current = truckPos
                return
            }
        }
        if (prevLivePosRef.current) {
            const prev = prevLivePosRef.current
            if (Math.abs(truckPos[0] - prev[0]) + Math.abs(truckPos[1] - prev[1]) > 0.0001) {
                setTruckHeading(computeBearingDeg(prev, truckPos))
            }
        } else if (sitePos) {
            setTruckHeading(computeBearingDeg(truckPos, sitePos))
        }
        prevLivePosRef.current = truckPos
    }, [truckPos?.[0], truckPos?.[1], activeRoutePoints, sitePos])

    const previewRatio = (isDemoMode && osrmRoute?.points?.length > 1)
        ? Math.max(0.08, 1 - demoIndex / (osrmRoute.points.length - 1))
        : 1
    const baseEta = osrmRoute?.durationMin || data?.eta_minutes || null
    const baseKm = osrmRoute?.distanceKm || data?.estimated_road_km || null
    const displayEta = baseEta ? Math.max(1, Math.round(baseEta * previewRatio)) : null
    const displayKm = baseKm ? Math.max(0.5, Math.round(baseKm * previewRatio * 10) / 10) : null
    const arrivalClock = getEstimatedArrivalClock(displayEta)

    const siteIcon = useMemo(
        () => createSiteMarkerIcon(data?.site_city || ''),
        [data?.site_city]
    )

    const handleLangSwitch = (nextLang) => {
        setLang(nextLang)
        const nextParams = new URLSearchParams(searchParams)
        nextParams.set('lang', nextLang)
        setSearchParams(nextParams, { replace: true })
    }

    // Loading state — Clean borderless preloader with actual tenant/Davide Chape logo (no card box)
    if (loading) {
        return (
            <div className="fixed inset-0 bg-[#0E1015] flex flex-col items-center justify-center p-6 antialiased">
                {resolvedLogo ? (
                    <div className="px-5 py-3 rounded-2xl bg-white shadow-[0_12px_36px_rgba(0,0,0,0.45)] mb-5 animate-pulse">
                        <img
                            src={resolvedLogo}
                            alt={resolvedOrgName}
                            className="h-10 w-auto max-w-[190px] object-contain"
                        />
                    </div>
                ) : (
                    <div className="text-[20px] font-black tracking-tight text-white mb-5 animate-pulse">
                        {resolvedOrgName}
                    </div>
                )}
                <div className="w-28 h-1 rounded-full bg-white/15 overflow-hidden mb-3">
                    <div
                        className="h-full w-1/2 rounded-full animate-pulse"
                        style={{ backgroundColor: accent }}
                    />
                </div>
                <p className="text-[11px] font-bold uppercase tracking-widest text-white/55">
                    {c.liveBadge}
                </p>
            </div>
        )
    }

    // Expired / Future / Completed — Midnight Glass centered sheet (0 coordinates leaked)
    if (!hasSiteMap) {
        return (
            <div className="fixed inset-0 bg-[#0E1015] text-white flex flex-col antialiased">
                <div
                    className="p-4 flex items-center justify-between max-w-2xl w-full mx-auto"
                    style={{ paddingTop: 'max(16px, env(safe-area-inset-top))' }}
                >
                    <div
                        style={{
                            backgroundColor: 'rgba(20, 24, 32, 0.92)',
                            border: '1px solid rgba(255, 255, 255, 0.14)',
                        }}
                        className="inline-flex items-center gap-2.5 pl-1.5 pr-3 py-1.5 rounded-full shadow-md"
                    >
                        {resolvedLogo ? (
                            <span className="inline-flex items-center justify-center px-2.5 py-1 rounded-full bg-white">
                                <img src={resolvedLogo} alt={resolvedOrgName} className="h-5 w-auto max-w-[110px] object-contain" />
                            </span>
                        ) : (
                            <span className="text-[13.5px] font-extrabold tracking-tight text-white px-2">{resolvedOrgName}</span>
                        )}
                    </div>

                    <div
                        style={{
                            backgroundColor: 'rgba(20, 24, 32, 0.92)',
                            border: '1px solid rgba(255, 255, 255, 0.14)',
                        }}
                        className="inline-flex items-center rounded-full p-0.5 shadow-md"
                    >
                        {['fr', 'nl', 'en', 'de'].map(code => (
                            <button
                                key={code}
                                type="button"
                                onClick={() => handleLangSwitch(code)}
                                className={`px-2.5 py-1 rounded-full text-[11px] font-bold uppercase transition-all cursor-pointer ${
                                    lang === code ? 'bg-white text-[#111318]' : 'text-white/65 hover:text-white'
                                }`}
                            >
                                {code}
                            </button>
                        ))}
                    </div>
                </div>

                <div className="flex-1 flex items-center justify-center p-5">
                    <div
                        style={{
                            backgroundColor: 'rgba(20, 24, 32, 0.94)',
                            border: '1px solid rgba(255, 255, 255, 0.14)',
                            boxShadow: '0 24px 60px -12px rgba(0, 0, 0, 0.65), inset 0 1px 0 rgba(255, 255, 255, 0.12)',
                        }}
                        className="w-full max-w-[400px] rounded-[28px] p-7 text-center"
                    >
                        <div className={`w-14 h-14 rounded-2xl flex items-center justify-center mx-auto mb-4 ${
                            isCompleted
                                ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-400/30'
                                : isFuture
                                    ? 'bg-sky-500/20 text-sky-400 border border-sky-400/30'
                                    : 'bg-white/10 text-white/70 border border-white/15'
                        }`}>
                            {isCompleted ? <CheckCircle2 className="w-7 h-7" /> : isFuture ? <Calendar className="w-7 h-7" /> : <Clock className="w-7 h-7" />}
                        </div>
                        <h1 className="text-[20px] font-extrabold tracking-tight text-white leading-snug">
                            {isCompleted ? c.completedTitle : isFuture ? c.futureTitle : c.expiredTitle}
                        </h1>
                        <p className="mt-2 text-[13.5px] font-medium text-white/70 leading-relaxed">
                            {isCompleted ? c.completedSub : isFuture ? c.futureSub : c.expiredSub}
                        </p>
                        {isFuture && data?.scheduled_date && (
                            <div className="mt-4 inline-flex items-center gap-2 px-4 py-2 rounded-full bg-white/10 border border-white/15 text-white text-[14px] font-extrabold tabular-nums">
                                <Calendar className="w-4 h-4 text-sky-400" />
                                <span>{formatDateEU(data.scheduled_date)}</span>
                            </div>
                        )}
                        {data?.site_city && (
                            <div className="mt-3.5 inline-flex items-center justify-center gap-1.5 text-[12.5px] font-bold text-white/60">
                                <MapPin className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                                <span>{data.site_city}</span>
                            </div>
                        )}
                    </div>
                </div>
            </div>
        )
    }

    const midnightGlassPillStyle = {
        backgroundColor: 'rgba(15, 18, 24, 0.68)',
        backgroundImage: 'linear-gradient(180deg, rgba(255, 255, 255, 0.11) 0%, rgba(255, 255, 255, 0.01) 60%)',
        backdropFilter: 'blur(20px) saturate(190%)',
        WebkitBackdropFilter: 'blur(20px) saturate(190%)',
        border: '1px solid rgba(255, 255, 255, 0.22)',
        boxShadow: '0 12px 32px rgba(0, 0, 0, 0.34), inset 0 1px 0 rgba(255, 255, 255, 0.22)',
    }

    const midnightGlassSheetStyle = {
        backgroundColor: 'rgba(15, 18, 24, 0.72)',
        backgroundImage: 'linear-gradient(180deg, rgba(255, 255, 255, 0.10) 0%, rgba(255, 255, 255, 0.00) 48%)',
        backdropFilter: 'blur(24px) saturate(190%)',
        WebkitBackdropFilter: 'blur(24px) saturate(190%)',
        border: '1px solid rgba(255, 255, 255, 0.22)',
        boxShadow: '0 28px 64px -10px rgba(0, 0, 0, 0.50), 0 8px 24px -4px rgba(0, 0, 0, 0.30), inset 0 1px 0 rgba(255, 255, 255, 0.24)',
    }

    // Active Live Map Experience — Full-Screen Apple Maps + Midnight Glass Live Activity Sheet (100% iPhone/Android mobile-first)
    return (
        <div
            className="fixed inset-0 w-screen h-[100dvh] overflow-hidden bg-[#E5E7EB] text-white antialiased select-none overscroll-none"
            style={{ overscrollBehavior: 'none', WebkitTapHighlightColor: 'transparent' }}
        >
            {/* 1. Edge-to-Edge Full-Screen Interactive Map */}
            <MapContainer
                center={sitePos}
                zoom={13}
                zoomControl={false}
                attributionControl={false}
                className="w-full h-full z-0"
                style={{ width: '100%', height: '100%' }}
            >
                <TileLayer
                    key={isSatellite ? 'sat' : `road-${lang}`}
                    url={
                        isSatellite
                            ? `https://mt1.google.com/vt/lyrs=y&hl=${lang}&x={x}&y={y}&z={z}`
                            : `https://mt1.google.com/vt/lyrs=m&hl=${lang}&x={x}&y={y}&z={z}`
                    }
                    maxZoom={20}
                />

                <MapViewportController
                    sitePos={sitePos}
                    truckPos={truckPos}
                    routePoints={activeRoutePoints}
                    recenterSeq={recenterSeq}
                />

                {/* Double-stroke Apple Maps / Uber Route Polyline */}
                {activeRoutePoints && (
                    <>
                        <Polyline
                            positions={activeRoutePoints}
                            pathOptions={{
                                color: '#ffffff',
                                weight: 9,
                                opacity: 0.94,
                                lineCap: 'round',
                                lineJoin: 'round',
                            }}
                        />
                        <Polyline
                            positions={activeRoutePoints}
                            pathOptions={{
                                color: accent,
                                weight: 5,
                                opacity: 0.98,
                                lineCap: 'round',
                                lineJoin: 'round',
                                dashArray: osrmRoute ? undefined : '10, 10',
                            }}
                        />
                    </>
                )}

                {/* Destination Site Pin */}
                <Marker position={sitePos} icon={siteIcon} />

                {/* Live Moving Truck Marker — smooth Uber glide & heading rotation (ONLY while en_route) */}
                {truckPos && (
                    <AnimatedTruckMarker
                        position={truckPos}
                        accentColor={accent}
                        etaLabel={displayEta ? `${displayEta} ${c.minShort}` : ''}
                        headingDeg={truckHeading}
                    />
                )}
            </MapContainer>

            {/* 2. Floating Top Midnight Glass HUD (Apple Live Activity / Uber Black aesthetic over light road map) */}
            <div
                className="fixed left-3 right-3 sm:left-4 sm:right-4 z-20 flex items-start justify-between gap-2 pointer-events-none"
                style={{ top: 'max(12px, env(safe-area-inset-top))' }}
            >
                {/* Compact Brand + Live Pill (Midnight Glass with crisp white badge behind dark logo) */}
                <div
                    style={midnightGlassPillStyle}
                    className="pointer-events-auto inline-flex items-center gap-2 pl-1.5 pr-3 py-1.5 rounded-full min-w-0 max-w-[58vw] sm:max-w-none"
                >
                    {resolvedLogo ? (
                        <span className="inline-flex items-center justify-center px-2.5 py-1 rounded-full bg-white shadow-sm shrink-0">
                            <img
                                src={resolvedLogo}
                                alt={resolvedOrgName}
                                className="h-5 w-auto max-w-[96px] sm:max-w-[112px] object-contain"
                            />
                        </span>
                    ) : (
                        <>
                            <span
                                className="w-7 h-7 rounded-full flex items-center justify-center text-white shrink-0"
                                style={{ backgroundColor: accent }}
                            >
                                <Truck className="w-3.5 h-3.5" />
                            </span>
                            <span className="text-[13px] font-extrabold tracking-tight text-white truncate pl-1">
                                {resolvedOrgName}
                            </span>
                        </>
                    )}
                    <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-emerald-500/20 border border-emerald-400/30 text-emerald-300 text-[10px] sm:text-[10.5px] font-extrabold uppercase tracking-wide shrink-0 whitespace-nowrap">
                        <span className={`w-1.5 h-1.5 rounded-full bg-emerald-400 ${isEnRoute ? 'animate-pulse' : ''}`} />
                        {c.liveBadge}
                    </span>
                </div>

                {/* Right Stack: Midnight Glass Language Pill + Vertical Apple Maps Action Buttons */}
                <div className="pointer-events-auto flex flex-col items-end gap-2 shrink-0">
                    <div
                        style={midnightGlassPillStyle}
                        className="inline-flex items-center rounded-full p-0.5"
                    >
                        {['fr', 'nl', 'en', 'de'].map(code => (
                            <button
                                key={code}
                                type="button"
                                onClick={() => handleLangSwitch(code)}
                                className={`min-w-[30px] h-7 px-2 rounded-full text-[10.5px] font-extrabold uppercase transition-all cursor-pointer touch-manipulation ${
                                    lang === code ? 'bg-white text-[#111318] shadow-sm' : 'text-white/75 hover:text-white'
                                }`}
                            >
                                {code}
                            </button>
                        ))}
                    </div>

                    {/* Midnight Glass Vertical Floating Map Controls (44x44px touch targets) */}
                    <div
                        style={midnightGlassPillStyle}
                        className="flex flex-col rounded-2xl overflow-hidden divide-y divide-white/15"
                    >
                        <button
                            type="button"
                            onClick={() => setIsSatellite(s => !s)}
                            title={c.satellite}
                            aria-label={c.satellite}
                            className={`w-11 h-11 sm:w-10 sm:h-10 flex items-center justify-center cursor-pointer transition-colors touch-manipulation ${
                                isSatellite
                                    ? 'bg-white text-[#111318]'
                                    : 'text-white hover:bg-white/10 active:bg-white/20'
                            }`}
                        >
                            <Layers className="w-[18px] h-[18px]" />
                        </button>
                        <button
                            type="button"
                            onClick={() => setRecenterSeq(n => n + 1)}
                            title={c.recenter}
                            aria-label={c.recenter}
                            className="w-11 h-11 sm:w-10 sm:h-10 text-white hover:bg-white/10 active:bg-white/20 flex items-center justify-center cursor-pointer transition-colors touch-manipulation"
                        >
                            <Crosshair className="w-[18px] h-[18px]" />
                        </button>
                    </div>
                </div>
            </div>

            {/* 3. Native Apple Maps Bottom Sheet — Centered horizontally on all viewports, 60fps GPU translate3d drag */}
            <div className="fixed z-20 bottom-0 left-0 right-0 flex justify-center pointer-events-none">
                <div
                    ref={sheetCardRef}
                    style={{
                        ...midnightGlassSheetStyle,
                        borderBottom: 'none',
                        transform: `translate3d(0, ${sheetTranslateY}px, 0)`,
                        transition: isDraggingSheet
                            ? 'none'
                            : 'transform 420ms cubic-bezier(0.22, 1, 0.36, 1)',
                        willChange: 'transform',
                    }}
                    className="w-full md:w-[400px] pointer-events-auto rounded-t-[26px] text-white touch-none select-none px-4 pt-1.5"
                >
                    {/* ALWAYS-VISIBLE PEEK ZONE (stays visible when slid down — Grab Handle + Minutes/Km + Progress Bar) */}
                    <div className="pb-4" style={{ paddingBottom: sheetCollapsed ? 'max(18px, env(safe-area-inset-bottom))' : '10px' }}>
                        {/* Apple Grab Handle */}
                        <div
                            role="button"
                            tabIndex={0}
                            aria-label={sheetCollapsed ? 'Expand' : 'Collapse'}
                            onClick={handleToggleSheet}
                            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSheetCollapsed(v => !v) } }}
                            className="w-full py-1.5 mb-1 flex items-center justify-center cursor-grab active:cursor-grabbing group"
                        >
                            <span className="w-11 h-1.5 rounded-full bg-white/40 group-hover:bg-white/65 transition-colors" />
                        </div>

                        {isEnRoute ? (
                            <>
                                {/* Hero ETA Row */}
                                <div
                                    onClick={sheetCollapsed ? handleToggleSheet : undefined}
                                    className={`flex items-center justify-between gap-2.5 ${sheetCollapsed ? 'cursor-pointer' : ''}`}
                                >
                                    <div className="min-w-0 flex-1 flex items-baseline gap-2.5 flex-wrap">
                                        <span className="text-[24px] sm:text-[26px] font-black tracking-tight text-white tabular-nums leading-none whitespace-nowrap">
                                            {displayEta ? `${displayEta} ${c.minShort}` : '—'}
                                        </span>
                                        <span className="text-[13.5px] font-bold text-white/85 tabular-nums whitespace-nowrap">
                                            · {displayKm ? `~${Math.round(displayKm)} km` : '—'}
                                        </span>
                                        {arrivalClock && (
                                            <span
                                                style={{ opacity: Math.max(0, 1 - collapseProgress * 1.4) }}
                                                className="text-[11.5px] font-semibold text-white/60 tabular-nums whitespace-nowrap transition-opacity"
                                            >
                                                ({arrivalClock})
                                            </span>
                                        )}
                                    </div>

                                    <div className="flex items-center gap-1.5 shrink-0">
                                        <button
                                            type="button"
                                            onClick={() => fetchLive(true)}
                                            disabled={refreshing}
                                            title={c.refresh}
                                            aria-label={c.refresh}
                                            style={{ opacity: Math.max(0, 1 - collapseProgress * 1.6), pointerEvents: sheetCollapsed ? 'none' : 'auto' }}
                                            className="w-8 h-8 rounded-full bg-white/10 hover:bg-white/20 active:bg-white/25 border border-white/15 text-white flex items-center justify-center cursor-pointer transition-colors touch-manipulation"
                                        >
                                            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
                                        </button>
                                        <button
                                            type="button"
                                            onClick={handleToggleSheet}
                                            aria-label={sheetCollapsed ? 'Expand' : 'Collapse'}
                                            className="w-8 h-8 rounded-full bg-white/10 hover:bg-white/20 border border-white/15 text-white/80 flex items-center justify-center cursor-pointer transition-colors touch-manipulation"
                                        >
                                            <ChevronUp
                                                className="w-4 h-4 transition-transform duration-300"
                                                style={{ transform: `rotate(${Math.round((1 - collapseProgress) * 180)}deg)` }}
                                            />
                                        </button>
                                    </div>
                                </div>

                                {/* Persistent Progress Bar */}
                                <div
                                    onClick={sheetCollapsed ? handleToggleSheet : undefined}
                                    className={`mt-2.5 ${sheetCollapsed ? 'cursor-pointer' : ''}`}
                                >
                                    <div className="relative h-1.5 w-full rounded-full bg-white/15 overflow-hidden">
                                        <div
                                            className="h-full rounded-full transition-all duration-700"
                                            style={{
                                                width: `${Math.max(18, Math.min(92, displayKm ? Math.round(100 - Math.min(82, displayKm * 1.4)) : 62))}%`,
                                                backgroundColor: accent,
                                                boxShadow: `0 0 10px ${accent}`,
                                            }}
                                        />
                                    </div>
                                </div>
                            </>
                        ) : (
                            <div
                                onClick={sheetCollapsed ? handleToggleSheet : undefined}
                                className="flex items-center justify-between gap-2.5 cursor-pointer"
                            >
                                <span className="text-[15px] font-extrabold text-white truncate">
                                    {isArrived ? c.arrivedTitle : isApproachingSoon ? c.approachingTitle : c.preparingTitle}
                                </span>
                                <button
                                    type="button"
                                    onClick={handleToggleSheet}
                                    aria-label={sheetCollapsed ? 'Expand' : 'Collapse'}
                                    className="w-8 h-8 rounded-full bg-white/10 hover:bg-white/20 border border-white/15 text-white/80 flex items-center justify-center shrink-0 cursor-pointer touch-manipulation"
                                >
                                    <ChevronUp
                                        className="w-4 h-4 transition-transform duration-300"
                                        style={{ transform: `rotate(${Math.round((1 - collapseProgress) * 180)}deg)` }}
                                    />
                                </button>
                            </div>
                        )}
                    </div>

                    {/* SLIDABLE LOWER BODY — glides smoothly below the viewport edge on drag down */}
                    <div
                        ref={sheetBodyRef}
                        style={{
                            opacity: Math.max(0.1, 1 - collapseProgress * 1.15),
                            paddingBottom: 'max(14px, env(safe-area-inset-bottom))',
                        }}
                    >
                        {isEnRoute && (
                            <>
                                <div className="flex items-center justify-between gap-2 text-[10px] font-bold text-white/70">
                                    <span className="text-emerald-400 shrink-0">✓ {c.stepDeparted}</span>
                                    <span className="inline-flex items-center gap-1 text-white shrink-0">
                                        <Navigation className="w-2.5 h-2.5 text-sky-400" />
                                        {c.enRouteTitle}
                                    </span>
                                    <span className="truncate max-w-[95px] text-right text-white/85">{data.site_city || c.stepSite}</span>
                                </div>

                                <div
                                    style={{ backgroundColor: 'rgba(255, 255, 255, 0.08)', border: '1px solid rgba(255, 255, 255, 0.12)' }}
                                    className="mt-2.5 grid grid-cols-2 divide-x divide-white/10 rounded-[13px] overflow-hidden"
                                >
                                    <div className="px-3 py-1.5 min-w-0">
                                        <div className="text-[9.5px] font-bold uppercase tracking-wider text-white/55 leading-tight">
                                            {c.distLabel}
                                        </div>
                                        <div className="mt-0.5 text-[14px] font-extrabold text-white tabular-nums whitespace-nowrap leading-tight">
                                            {displayKm ? `~${Math.round(displayKm)} km` : '—'}
                                        </div>
                                    </div>
                                    <div className="px-3 py-1.5 min-w-0">
                                        <div className="text-[9.5px] font-bold uppercase tracking-wider text-white/55 leading-tight">
                                            {c.destLabel}
                                        </div>
                                        <div className="mt-0.5 text-[14px] font-extrabold text-white truncate leading-tight">
                                            {data.site_city || c.stepSite}
                                        </div>
                                    </div>
                                </div>
                            </>
                        )}

                    {(isPreparing || isApproachingSoon) && (
                        <div className="flex items-start gap-3">
                            <div
                                className="w-11 h-11 rounded-2xl flex items-center justify-center text-white shrink-0 shadow-sm border border-white/15"
                                style={{ backgroundColor: accent }}
                            >
                                {isApproachingSoon ? <Truck className="w-5 h-5" /> : <Clock className="w-5 h-5" />}
                            </div>
                            <div className="min-w-0 flex-1">
                                <div className="flex items-center justify-between gap-2">
                                    <h1 className="text-[15.5px] font-extrabold tracking-tight text-white">
                                        {isApproachingSoon ? c.approachingTitle : c.preparingTitle}
                                    </h1>
                                    <button
                                        type="button"
                                        onClick={() => fetchLive(true)}
                                        disabled={refreshing}
                                        className="w-10 h-10 rounded-full bg-white/10 hover:bg-white/20 border border-white/15 text-white flex items-center justify-center shrink-0 cursor-pointer touch-manipulation"
                                        title={c.refresh}
                                        aria-label={c.refresh}
                                    >
                                        <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
                                    </button>
                                </div>
                                <p className="mt-1 text-[12.5px] font-medium text-white/75 leading-relaxed">
                                    {isApproachingSoon ? c.approachingSub : c.preparingSub}
                                </p>
                            </div>
                        </div>
                    )}

                    {isArrived && (
                        <div className="flex items-start gap-3">
                            <div className="w-11 h-11 rounded-2xl bg-emerald-500/20 border border-emerald-400/30 text-emerald-400 flex items-center justify-center shrink-0">
                                <CheckCircle2 className="w-6 h-6" />
                            </div>
                            <div className="min-w-0 flex-1">
                                <h1 className="text-[16.5px] font-extrabold tracking-tight text-white">
                                    {c.arrivedTitle}
                                </h1>
                                {data.arrived_at && (
                                    <div className="mt-0.5 text-[13px] font-bold text-emerald-400 tabular-nums">
                                        {c.arrivedAt} {data.arrived_at}
                                    </div>
                                )}
                                <p className="mt-1 text-[12.5px] font-medium text-white/75 leading-relaxed">
                                    {c.arrivedSub}
                                </p>
                            </div>
                        </div>
                    )}

                    {/* Quick Contact Action Bar: Call + Direct Message (44px Apple HIG targets) */}
                    {(() => {
                        const rawPhone = data?.org_phone || '+32493370777'
                        const cleanTel = rawPhone.replace(/[^\d+]/g, '')
                        return (
                            <div className="mt-2.5">
                                {showMsgBox ? (
                                    <form
                                        onSubmit={handleSendQuickMessage}
                                        style={{ backgroundColor: 'rgba(255, 255, 255, 0.08)', border: '1px solid rgba(255, 255, 255, 0.16)' }}
                                        className="rounded-[16px] p-2.5 space-y-2"
                                    >
                                        <div className="flex items-center justify-between gap-2">
                                            <span className="text-[11.5px] font-bold text-white/90 flex items-center gap-1.5">
                                                <MessageCircle className="w-3.5 h-3.5 text-sky-400" />
                                                {c.msgBtn}
                                            </span>
                                            <button
                                                type="button"
                                                onClick={() => { setShowMsgBox(false); setMsgFeedback(null) }}
                                                className="w-6 h-6 rounded-full bg-white/10 hover:bg-white/20 text-white/80 flex items-center justify-center cursor-pointer"
                                            >
                                                <X className="w-3.5 h-3.5" />
                                            </button>
                                        </div>
                                        {msgFeedback === 'sent' ? (
                                            <div className="py-2 px-2.5 rounded-xl bg-emerald-500/20 border border-emerald-400/30 text-emerald-300 text-[12.5px] font-bold flex items-center gap-2">
                                                <CheckCircle2 className="w-4 h-4 shrink-0" />
                                                <span>{c.msgSent}</span>
                                            </div>
                                        ) : (
                                            <div className="flex items-center gap-2">
                                                <input
                                                    type="text"
                                                    value={msgText}
                                                    onChange={(e) => setMsgText(e.target.value)}
                                                    placeholder={c.msgPlaceholder}
                                                    className="flex-1 min-w-0 h-10 px-3 rounded-xl bg-black/40 border border-white/20 text-white placeholder-white/50 text-[16px] sm:text-[13.5px] font-medium outline-none focus:border-sky-400"
                                                    autoFocus
                                                />
                                                <button
                                                    type="submit"
                                                    disabled={sendingMsg || !msgText.trim()}
                                                    style={{ backgroundColor: accent }}
                                                    className="h-10 px-3.5 rounded-xl text-white text-[13px] font-bold inline-flex items-center gap-1.5 shrink-0 disabled:opacity-45 cursor-pointer touch-manipulation"
                                                >
                                                    <Send className="w-3.5 h-3.5" />
                                                    <span>{c.msgSend}</span>
                                                </button>
                                            </div>
                                        )}
                                        {msgFeedback === 'error' && (
                                            <p className="text-[11px] font-semibold text-rose-400 px-1">{c.msgError}</p>
                                        )}
                                    </form>
                                ) : (
                                    <div className="grid grid-cols-2 gap-2">
                                        <a
                                            href={`tel:${cleanTel}`}
                                            style={{ backgroundColor: 'rgba(255, 255, 255, 0.12)', border: '1px solid rgba(255, 255, 255, 0.18)' }}
                                            className="h-10 px-3.5 rounded-full hover:bg-white/20 active:bg-white/25 text-white text-[13px] font-bold inline-flex items-center justify-center gap-1.5 transition-colors touch-manipulation"
                                        >
                                            <Phone className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                                            <span>{c.callBtn}</span>
                                        </a>
                                        <button
                                            type="button"
                                            onClick={() => setShowMsgBox(true)}
                                            style={{ backgroundColor: accent }}
                                            className="h-10 px-3.5 rounded-full hover:brightness-110 active:brightness-95 text-white text-[13px] font-bold inline-flex items-center justify-center gap-1.5 shadow-sm transition-all cursor-pointer touch-manipulation"
                                        >
                                            <MessageCircle className="w-3.5 h-3.5 shrink-0" />
                                            <span>{c.msgBtn}</span>
                                        </button>
                                    </div>
                                )}
                            </div>
                        )
                    })()}

                    {/* Crisp Privacy & Timestamp Footer */}
                    <div className="mt-2.5 pt-2 border-t border-white/10 flex items-center justify-between gap-2 text-[10px] font-semibold text-white/60">
                        <span className="inline-flex items-center gap-1.5 min-w-0 truncate">
                            <ShieldCheck className="w-3.5 h-3.5 shrink-0 text-white/60" />
                            <span className="truncate">{c.privacyNote}</span>
                        </span>
                        {lastUpdated && (
                            <span className="tabular-nums shrink-0 whitespace-nowrap">
                                {c.updated} {lastUpdated.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                            </span>
                        )}
                    </div>
                    </div>
                </div>
            </div>
        </div>
    )
}
