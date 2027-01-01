import React, { useState, useEffect, useRef, useCallback, Suspense } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate, Outlet, NavLink, useLocation, Navigate } from 'react-router-dom'
import { useAdminStore } from '../../store/adminStore'
import { useTenantStore } from '../../store/tenantStore'
import api from '../../lib/api'
import { useTranslation } from 'react-i18next'
import { getSavedUserLanguage, setPersistentUserLanguage } from '../../i18n'
import LanguageSelector from '../../components/LanguageSelector'
import HeaderNotifications from '../../components/HeaderNotifications'
import HeaderDynamicIsland from '../../components/HeaderDynamicIsland'
import GlobalSearch from '../../components/GlobalSearch'
import HeaderWeatherPopover, {
    fetchDetailedForecast,
    detectSevereWeatherAlerts,
    buildTestSevereWeatherAlerts,
    getAlertFingerprint,
    isAlertDismissed,
    dismissAlertFingerprint
} from '../../components/HeaderWeatherPopover'
import {
    LayoutDashboard, Users, Building2, FileText, Settings, LogOut,
    ChevronLeft, Clock, Activity, Bell, ChevronRight, Camera, Sun, Moon, Truck, Package, Briefcase, Shield, HardHat, MessageSquareWarning, BedDouble, Wallet, PackageSearch, AlertTriangle, Megaphone, Globe, Navigation, ClipboardList, CalendarDays, Menu, BarChart3, Calculator, Radio, History, MessageSquare, Search, Mail, MapIcon, HardDrive, Handshake, Maximize2, Minimize2, Cloud, CloudSun, CloudRain, CloudSnow, CloudLightning, RefreshCw, Sparkles, X
} from 'lucide-react'

const LazyAdminAssistant = React.lazy(() => import('./AdminAssistant'))

const API_BASE = import.meta.env.VITE_API_URL?.replace('/api', '') || ''

const getImageUrl = (url) => {
    if (!url) return '';
    if (url.startsWith('http') || url.startsWith('data:')) return url;
    const base = API_BASE.replace(/\/$/, '');
    const path = url.startsWith('/') ? url : `/${url}`;
    return `${base}${path}`;
}

const HeaderClock = React.memo(function HeaderClock({ language, timezone }) {
    const [now, setNow] = useState(() => new Date())
    useEffect(() => {
        const timer = setInterval(() => {
            if (typeof document === 'undefined' || document.visibilityState === 'visible') {
                setNow(new Date())
            }
        }, 1000)
        return () => clearInterval(timer)
    }, [])
    const langMap = {
        fr: 'fr-FR',
        nl: 'nl-NL',
        ro: 'ro-RO',
        en: 'en-US',
        de: 'de-DE',
    }
    const locale = langMap[language] || 'fr-FR'
    const accessTz = timezone || Intl.DateTimeFormat().resolvedOptions().timeZone
    const tzOpts = accessTz ? { timeZone: accessTz } : {}
    const timeStr = now.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', second: '2-digit', ...tzOpts })
    const dateStr = now.toLocaleDateString(locale, { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric', ...tzOpts })
    return (
        <div className="flex flex-col items-end justify-center leading-tight tabular-nums">
            <span className="text-[15px] font-black tracking-tight text-white">
                {timeStr}
            </span>
            <span className="text-[11px] font-semibold text-white/80">
                {dateStr}
            </span>
        </div>
    )
})

const DavideAiNavIcon = () => (
    <svg
        viewBox="0 0 24 24"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className="w-6 h-6 shrink-0"
        aria-hidden="true"
    >
        {/* Crisp circular outline with open top-right corner for the AI sparkle */}
        <path
            d="M14.2 2.45A9.75 9.75 0 1 0 21.55 9.8"
            stroke="currentColor"
            strokeWidth="1.85"
            strokeLinecap="round"
        />
        {/* Centered monochrome DC monogram */}
        <path
            d="M6.4 8.75H8.55C10.55 8.75 11.9 10.1 11.9 12.1C11.9 14.1 10.55 15.45 8.55 15.45H6.4V8.75Z"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinejoin="round"
        />
        <path
            d="M17.2 9.45C16.65 9 15.95 8.75 15.1 8.75C13.35 8.75 12.15 10.1 12.15 12.1C12.15 14.1 13.35 15.45 15.1 15.45C15.95 15.45 16.7 15.18 17.25 14.7"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
        />
        {/* Crisp 4-point AI sparkle on top-right rim */}
        <path
            d="M19.5 1.8L20.25 4.25L22.7 5L20.25 5.75L19.5 8.2L18.75 5.75L16.3 5L18.75 4.25L19.5 1.8Z"
            fill="currentColor"
        />
    </svg>
)

export default function AdminDashboard() {
    const { admin, logout, updateAdmin } = useAdminStore()
    const { tenant } = useTenantStore()
    const navigate = useNavigate()
    const location = useLocation()
    const { t, i18n } = useTranslation()
    const [isRefreshingPage, setIsRefreshingPage] = useState(false)
    const [quickAiOpen, setQuickAiOpen] = useState(false)
    const [uploadingAvatar, setUploadingAvatar] = useState(false)
    const avatarInputRef = useRef(null)
    const [isMobileNavCompact, setIsMobileNavCompact] = useState(false)

    const handleUploadAdminAvatar = async (e) => {
        const file = e.target?.files?.[0]
        e.target.value = ''
        if (!file || uploadingAvatar) return
        if (!file.type?.startsWith('image/')) return
        try {
            setUploadingAvatar(true)
            const fd = new FormData()
            fd.append('file', file)
            const res = await api.post('/admin/me/avatar', fd, {
                headers: { 'Content-Type': 'multipart/form-data' },
            })
            if (res?.data?.avatar_path) {
                updateAdmin({ ...admin, avatar_path: res.data.avatar_path })
            }
        } catch (err) {
            console.error('Avatar upload failed:', err)
        } finally {
            setUploadingAvatar(false)
        }
    }
    const lastScrollYRef = useRef(0)
    const mainWorkspaceRef = useRef(null)
    const touchStartYRef = useRef(null)
    const scrollPosMapRef = useRef(typeof WeakMap !== 'undefined' ? new WeakMap() : null)

    // Keep the admin's explicitly chosen UI language locked across reloads and after viewing public/PDF pages
    useEffect(() => {
        const saved = getSavedUserLanguage()
        if (saved && i18n.language !== saved) {
            i18n.changeLanguage(saved)
        }
    }, [i18n, location.pathname])

    // Cross-device sync (Mac <-> iPhone/iPad) of admin UI language & Assistant Auto-read setting from DB
    const prefsSyncedAdminRef = useRef('')
    useEffect(() => {
        const aid = String(admin?.id || '')
        if (!aid || prefsSyncedAdminRef.current === aid) return
        prefsSyncedAdminRef.current = aid
        api.get('/admin/assistant/preferences')
            .then((res) => {
                const prefs = res?.data || {}
                const localLang = getSavedUserLanguage()
                let legacyNonDefaultLang = ''
                try {
                    const leg = (localStorage.getItem('language') || '').slice(0, 2).toLowerCase()
                    if (['ro', 'nl', 'en', 'de'].includes(leg)) legacyNonDefaultLang = leg
                } catch {}
                if (prefs.ui_language) {
                    setPersistentUserLanguage(prefs.ui_language)
                } else if (localLang || legacyNonDefaultLang) {
                    const seedLang = localLang || legacyNonDefaultLang
                    setPersistentUserLanguage(seedLang)
                    api.put('/admin/assistant/preferences', { ui_language: seedLang }).catch(() => {})
                }
                if (typeof prefs.assistant_auto_speak === 'boolean') {
                    try {
                        localStorage.setItem('assistant_auto_speak', prefs.assistant_auto_speak ? '1' : '0')
                    } catch {}
                } else {
                    try {
                        const localSpeak = localStorage.getItem('assistant_auto_speak')
                        if (localSpeak === '0' || localSpeak === '1') {
                            api.put('/admin/assistant/preferences', { assistant_auto_speak: localSpeak === '1' }).catch(() => {})
                        }
                    } catch {}
                }
                window.dispatchEvent(new CustomEvent('assistant-prefs-synced', { detail: prefs }))
            })
            .catch(() => {})
    }, [admin?.id])

    // Always restore bottom navigation bar AND reset main workspace scroll to top on every route change
    // (Fixes iPad PWA bug where returning from a scrolled WorkOrderDetail leaves Planning scrolled down, hiding the week-navigation bar)
    useEffect(() => {
        setIsMobileNavCompact(false)
        const resetScroll = () => {
            if (mainWorkspaceRef.current) {
                mainWorkspaceRef.current.scrollTop = 0
                mainWorkspaceRef.current.scrollLeft = 0
            }
            window.scrollTo(0, 0)
            lastScrollYRef.current = 0
        }
        resetScroll()
        const rafId = typeof requestAnimationFrame !== 'undefined' ? requestAnimationFrame(resetScroll) : null
        return () => {
            if (rafId !== null && typeof cancelAnimationFrame !== 'undefined') cancelAnimationFrame(rafId)
        }
    }, [location.pathname, location.search])

    const handleWorkspaceScroll = useCallback((e) => {
        if (typeof window !== 'undefined' && window.innerWidth >= 768) return
        const el = e.currentTarget
        if (!el) return
        const currentY = el.scrollTop || 0
        const delta = currentY - lastScrollYRef.current
        if (currentY < 14) {
            setIsMobileNavCompact(false)
        } else if (delta > 6) {
            setIsMobileNavCompact(true)
        } else if (delta < -5) {
            setIsMobileNavCompact(false)
        }
        lastScrollYRef.current = currentY
    }, [])

    useEffect(() => {
        const onCapturedScroll = (e) => {
            if (window.innerWidth >= 768) return
            if (window.location.pathname.startsWith('/admin/chats')) {
                setIsMobileNavCompact(false)
                return
            }
            const target = e.target === document ? document.documentElement : e.target
            if (!target || typeof target.scrollTop !== 'number') return
            if (target.closest?.('[data-no-nav-hide="true"]')) return
            // Skip horizontal-only scrollbars or tiny elements
            if (target.scrollHeight <= target.clientHeight + 8) return
            const currentY = target.scrollTop
            const prevY = scrollPosMapRef.current?.get(target) ?? currentY
            const delta = currentY - prevY
            scrollPosMapRef.current?.set(target, currentY)
            if (currentY < 14) {
                setIsMobileNavCompact(false)
            } else if (delta > 6) {
                setIsMobileNavCompact(true)
            } else if (delta < -5) {
                setIsMobileNavCompact(false)
            }
        }
        const onTouchStart = (e) => {
            if (window.innerWidth >= 768) return
            if (e.touches && e.touches.length === 1) {
                touchStartYRef.current = e.touches[0].clientY
            }
        }
        const onTouchMove = (e) => {
            if (window.innerWidth >= 768 || touchStartYRef.current === null) return
            if (e.touches && e.touches.length === 1) {
                const dy = e.touches[0].clientY - touchStartYRef.current
                // Swiping finger down (scrolling up) > 18px immediately restores the bottom bar
                if (dy > 18) {
                    setIsMobileNavCompact(false)
                    touchStartYRef.current = e.touches[0].clientY
                }
            }
        }
        window.addEventListener('scroll', onCapturedScroll, { passive: true, capture: true })
        window.addEventListener('touchstart', onTouchStart, { passive: true })
        window.addEventListener('touchmove', onTouchMove, { passive: true })
        return () => {
            window.removeEventListener('scroll', onCapturedScroll, { capture: true })
            window.removeEventListener('touchstart', onTouchStart)
            window.removeEventListener('touchmove', onTouchMove)
        }
    }, [])
    // Background pre-warmer removed for heavy endpoints (1000 invoices / 200 Isoflex / 4 chats) to eliminate wasted Railway egress;
    // each page fetches and caches its own data on demand.

    // Live weather + timezone for the user's current location (auto-detected via geolocation/IP, cached in localStorage + MET Norway fallback so it never disappears on Open-Meteo 429)
    const [userWeather, setUserWeather] = useState(() => {
        try {
            const cached = localStorage.getItem('pontaj_user_header_weather_v3') || sessionStorage.getItem('pontaj_user_header_weather_v2')
            if (cached) {
                const parsed = JSON.parse(cached)
                if (parsed && parsed.temp != null) {
                    return parsed
                }
            }
        } catch (_) {}
        return {
            temp: 6,
            code: 2,
            wind: 14,
            city: 'Bruxelles',
            lat: 50.8503,
            lon: 4.3517,
            timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/Brussels',
            ts: 0,
        }
    })
    const weatherTriggerRef = useRef(null)
    const [weatherPopoverOpen, setWeatherPopoverOpen] = useState(false)
    const [detailedForecast, setDetailedForecast] = useState(null)
    const [loadingForecast, setLoadingForecast] = useState(false)
    const [severeWeatherAlerts, setSevereWeatherAlerts] = useState([])
    const [weatherAlertTriggerId, setWeatherAlertTriggerId] = useState(0)

    const fetchUserLocationWeather = useCallback(async (forceGpsPrompt = false) => {
        // Hard 15-minute cache guard: never re-fetch on reload/remount when fresh coords + weather exist
        if (!forceGpsPrompt) {
            try {
                const raw = localStorage.getItem('pontaj_user_header_weather_v3')
                if (raw) {
                    const parsed = JSON.parse(raw)
                    if (parsed?.ts && (Date.now() - parsed.ts) < 15 * 60 * 1000 && parsed.lat && parsed.lon && parsed.temp != null) {
                        return
                    }
                }
            } catch (_) {}
        }

        const mapMetSymbolToWmo = (sym = '') => {
            const s = String(sym).toLowerCase()
            if (s.includes('thunder')) return 95
            if (s.includes('snow') || s.includes('sleet')) return 73
            if (s.includes('rain') || s.includes('drizzle')) return 61
            if (s.includes('fog')) return 45
            if (s.includes('partlycloudy') || s.includes('fair')) return 2
            if (s.includes('cloudy')) return 3
            return 0
        }

        const loadFromCoords = async (lat, lon, fallbackCity = '') => {
            try {
                const gPromise = fetch(`https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lon}&localityLanguage=${i18n.language || 'fr'}`).then(r => r.json()).catch(() => ({}))
                let tempVal = null
                let codeVal = 0
                let windVal = 0
                let tzVal = Intl.DateTimeFormat().resolvedOptions().timeZone

                try {
                    const wRes = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current_weather=true&timezone=auto`).then(r => r.json())
                    if (wRes?.current_weather && wRes.current_weather.temperature != null) {
                        tempVal = Math.round(Number(wRes.current_weather.temperature))
                        codeVal = Number(wRes.current_weather.weathercode || 0)
                        windVal = Math.round(Number(wRes.current_weather.windspeed || 0))
                        if (wRes.timezone) tzVal = wRes.timezone
                    }
                } catch (_) {}

                // Fallback to MET Norway (ECMWF) when Open-Meteo is rate-limited (HTTP 429)
                if (tempVal === null) {
                    const metRes = await fetch(`https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=${Number(lat).toFixed(4)}&lon=${Number(lon).toFixed(4)}`).then(r => r.json()).catch(() => null)
                    const firstTs = metRes?.properties?.timeseries?.[0]
                    const details = firstTs?.data?.instant?.details
                    if (details && details.air_temperature != null) {
                        tempVal = Math.round(Number(details.air_temperature))
                        windVal = Math.round(Number(details.wind_speed || 0) * 3.6)
                        const sym = firstTs?.data?.next_1_hours?.summary?.symbol_code || firstTs?.data?.next_6_hours?.summary?.symbol_code || ''
                        codeVal = mapMetSymbolToWmo(sym)
                    }
                }

                const gRes = await gPromise
                if (tempVal !== null) {
                    const city = gRes?.city || gRes?.locality || fallbackCity || gRes?.principalSubdivision || 'Bruxelles'
                    const payload = {
                        temp: tempVal,
                        code: codeVal,
                        wind: windVal,
                        city,
                        lat: Number(lat),
                        lon: Number(lon),
                        timezone: tzVal,
                        ts: Date.now(),
                    }
                    setUserWeather(payload)
                    try {
                        localStorage.setItem('pontaj_user_header_weather_v3', JSON.stringify(payload))
                        sessionStorage.setItem('pontaj_user_header_weather_v2', JSON.stringify(payload))
                    } catch (_) {}
                }
            } catch (_) {}
        }

        const loadFromIpOrTimezone = async () => {
            try {
                const ipRes = await fetch('https://ipwho.is/').then(r => r.json()).catch(() => null)
                if (ipRes && ipRes.latitude && ipRes.longitude) {
                    await loadFromCoords(ipRes.latitude, ipRes.longitude, ipRes.city || '')
                    return
                }
                const ipApi = await fetch('https://ipapi.co/json/').then(r => r.json()).catch(() => null)
                if (ipApi && ipApi.latitude && ipApi.longitude) {
                    await loadFromCoords(ipApi.latitude, ipApi.longitude, ipApi.city || '')
                    return
                }
            } catch (_) {}
            await loadFromCoords(50.8503, 4.3517, 'Bruxelles')
        }

        try {
            if (forceGpsPrompt && navigator.geolocation) {
                navigator.geolocation.getCurrentPosition(
                    (pos) => { void loadFromCoords(pos.coords.latitude, pos.coords.longitude) },
                    () => { void loadFromIpOrTimezone() },
                    { enableHighAccuracy: false, timeout: 6000, maximumAge: 300000 }
                )
                return
            }

            if (navigator.geolocation) {
                let handled = false
                if (navigator.permissions) {
                    try {
                        const perm = await navigator.permissions.query({ name: 'geolocation' })
                        if (perm.state === 'granted') {
                            handled = true
                            navigator.geolocation.getCurrentPosition(
                                (pos) => { void loadFromCoords(pos.coords.latitude, pos.coords.longitude) },
                                () => { void loadFromIpOrTimezone() },
                                { enableHighAccuracy: false, timeout: 5000, maximumAge: 300000 }
                            )
                            return
                        }
                    } catch (_) {}
                }
                if (!handled) {
                    await loadFromIpOrTimezone()
                }
            } else {
                await loadFromIpOrTimezone()
            }
        } catch (_) {}
    }, [i18n.language])

    useEffect(() => {
        void fetchUserLocationWeather(false)
        const wTimer = setInterval(() => {
            if (typeof document === 'undefined' || document.visibilityState === 'visible') {
                void fetchUserLocationWeather(false)
            }
        }, 15 * 60 * 1000)
        return () => clearInterval(wTimer)
    }, [fetchUserLocationWeather])
    // Default minimized (w-20) on both PC & iPad so Calendar/Tables get maximum width;
    // on PC with mouse (hover: hover & pointer: fine), hovering floats the sidebar over content without shifting layout.
    const [sidebarOpen, setSidebarOpen] = useState(false)
    const [sidebarHovered, setSidebarHovered] = useState(false)
    const hoverOpenTimerRef = useRef(null)
    const hoverCloseTimerRef = useRef(null)

    const isDesktopFinePointer = useCallback(() => {
        if (typeof window === 'undefined') return false
        return window.innerWidth >= 768 && window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches
    }, [])

    const handleSidebarMouseEnter = useCallback(() => {
        if (sidebarOpen || !isDesktopFinePointer()) return
        if (hoverCloseTimerRef.current) {
            clearTimeout(hoverCloseTimerRef.current)
            hoverCloseTimerRef.current = null
        }
        if (hoverOpenTimerRef.current) clearTimeout(hoverOpenTimerRef.current)
        hoverOpenTimerRef.current = setTimeout(() => {
            setSidebarHovered(true)
        }, 110)
    }, [sidebarOpen, isDesktopFinePointer])

    const handleSidebarMouseLeave = useCallback(() => {
        if (hoverOpenTimerRef.current) {
            clearTimeout(hoverOpenTimerRef.current)
            hoverOpenTimerRef.current = null
        }
        if (hoverCloseTimerRef.current) clearTimeout(hoverCloseTimerRef.current)
        hoverCloseTimerRef.current = setTimeout(() => {
            setSidebarHovered(false)
        }, 180)
    }, [])

    useEffect(() => {
        return () => {
            if (hoverOpenTimerRef.current) clearTimeout(hoverOpenTimerRef.current)
            if (hoverCloseTimerRef.current) clearTimeout(hoverCloseTimerRef.current)
        }
    }, [])

    const sidebarExpanded = sidebarOpen || sidebarHovered
    const [showGlobalSearch, setShowGlobalSearch] = useState(false)

    // Global Fullscreen state synced with browser & Esc key (including Safari webkit fallback + iOS Chrome/Safari in-app fullscreen fallback)
    const [isSimulatedFullscreen, setIsSimulatedFullscreen] = useState(false)
    const [isNativeFullscreen, setIsNativeFullscreen] = useState(() => {
        if (typeof document === 'undefined') return false
        return Boolean(document.fullscreenElement || document.webkitFullscreenElement)
    })
    const isAppFullscreen = isNativeFullscreen || isSimulatedFullscreen

    useEffect(() => {
        const syncFsState = () => {
            setIsNativeFullscreen(Boolean(document.fullscreenElement || document.webkitFullscreenElement))
            setTimeout(() => window.dispatchEvent(new Event('resize')), 80)
            setTimeout(() => window.dispatchEvent(new Event('resize')), 250)
        }
        document.addEventListener('fullscreenchange', syncFsState)
        document.addEventListener('webkitfullscreenchange', syncFsState)
        return () => {
            document.removeEventListener('fullscreenchange', syncFsState)
            document.removeEventListener('webkitfullscreenchange', syncFsState)
        }
    }, [])

    const handleToggleFullscreen = async () => {
        const rootEl = document.documentElement
        const activeEl = document.fullscreenElement || document.webkitFullscreenElement
        if (isSimulatedFullscreen) {
            setIsSimulatedFullscreen(false)
            setTimeout(() => window.dispatchEvent(new Event('resize')), 80)
            return
        }
        try {
            if (activeEl) {
                if (document.exitFullscreen) await document.exitFullscreen()
                else if (document.webkitExitFullscreen) await document.webkitExitFullscreen()
                return
            }
            if (rootEl.requestFullscreen) {
                await rootEl.requestFullscreen()
                return
            }
            if (rootEl.webkitRequestFullscreen) {
                await rootEl.webkitRequestFullscreen()
                return
            }
            // Fallback for Chrome/Safari on iOS where requestFullscreen is undefined
            setIsSimulatedFullscreen(true)
            setTimeout(() => window.dispatchEvent(new Event('resize')), 80)
        } catch {
            // Fallback for Chrome/Safari on iOS where requestFullscreen throws or is blocked
            setIsSimulatedFullscreen(prev => !prev)
            setTimeout(() => window.dispatchEvent(new Event('resize')), 80)
        }
    }

    // Setup Cmd+K / Ctrl+K listener
    useEffect(() => {
        const handleKeyDown = (e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
                e.preventDefault();
                setShowGlobalSearch(true);
            }
        };
        document.addEventListener('keydown', handleKeyDown);
        return () => document.removeEventListener('keydown', handleKeyDown);
    }, []);

    const [showNotifications, setShowNotifications] = useState(false)
    const [notifications, setNotifications] = useState([])
    const [notifCount, setNotifCount] = useState(0)
    const [lastSeenCount, setLastSeenCount] = useState(0)
    const notifRef = useRef(null)

    // Birthdays
    const [birthdayUsers, setBirthdayUsers] = useState([])
    const [showBirthdayPopup, setShowBirthdayPopup] = useState(false)

    const handleLogout = () => {
        logout()
        navigate('/admin/login')
    }

    // Auto-refresh admin profile (name, avatar) without re-login
    useEffect(() => {
        const refreshProfile = async () => {
            try {
                const res = await api.get('/admin/me')
                if (res.data) updateAdmin(res.data)
            } catch { /* silently fail */ }
        }
        refreshProfile()
    }, [])

    // Fetch notifications
    const fetchNotifications = async () => {
        try {
            const res = await api.get('/admin/notifications/feed')
            const events = res.data?.events || []
            setNotifications(events)
            setNotifCount(events.length)
        } catch (e) { /* silently fail */ }
    }

    useEffect(() => {
        fetchNotifications()
        const t = setInterval(() => {
            if (document.visibilityState === 'visible') fetchNotifications()
        }, 60000)
        return () => clearInterval(t)
    }, [])

    const currentSubdomain = useTenantStore((state) => state.getCurrentSubdomain())

    useEffect(() => {
        if (!currentSubdomain && (admin?.role === 'SUPER_ADMIN' || admin?.is_super_admin) && location.pathname === '/admin/planning') {
            navigate('/admin/organizations', { replace: true })
        }
    }, [currentSubdomain, admin, location.pathname, navigate])

    // Fetch Birthdays
    useEffect(() => {
        const checkBirthdays = async () => {
            const todayStr = new Date().toISOString().split('T')[0]
            const lastShown = localStorage.getItem('pontaj_birthday_shown_date')
            if (lastShown === todayStr) return

            try {
                const res = await api.get('/admin/users/')
                const users = res.data || []
                const today = new Date()
                const todayMonth = today.getMonth() + 1
                const todayDay = today.getDate()

                const bdays = users.filter(u => {
                    if (!u.birth_date || u.birth_date === 'None') return false
                    const b = new Date(u.birth_date)
                    return b.getMonth() + 1 === todayMonth && b.getDate() === todayDay
                })

                if (bdays.length > 0) {
                    setBirthdayUsers(bdays)
                    setShowBirthdayPopup(true)
                    localStorage.setItem('pontaj_birthday_shown_date', todayStr)
                }
            } catch(e) {}
        }
        checkBirthdays()
    }, [])

    // Fetch open complaints count for badge
    const [openComplaintsCount, setOpenComplaintsCount] = useState(0)
    const fetchComplaintsCount = async () => {
        try {
            const res = await api.get('/admin/complaints/unread-count')
            setOpenComplaintsCount(res.data?.count || 0)
        } catch { /* silently */ }
    }
    useEffect(() => {
        fetchComplaintsCount()
        const t = setInterval(() => {
            if (document.visibilityState === 'visible') fetchComplaintsCount()
        }, 60000)
        return () => clearInterval(t)
    }, [])

    // Fetch pending leaves count for badge
    const [pendingLeavesCount, setPendingLeavesCount] = useState(0)
    const fetchLeavesCount = async () => {
        try {
            const res = await api.get('/admin/leaves/pending-count')
            setPendingLeavesCount(res.data?.count || 0)
        } catch { /* silently */ }
    }
    useEffect(() => {
        fetchLeavesCount()
        const t = setInterval(() => {
            if (document.visibilityState === 'visible') fetchLeavesCount()
        }, 60000)
        return () => clearInterval(t)
    }, [])

    // Dynamic Favicon & Title: dedicated DC AI icon on /admin/assistant, normal tenant icon everywhere else
    useEffect(() => {
        const isAssistant = location.pathname.startsWith('/admin/assistant')
        const iconUrl = isAssistant
            ? '/davide_ai_assistant.svg'
            : (tenant?.favicon_url ? getImageUrl(tenant.favicon_url) : (tenant?.logo_url ? getImageUrl(tenant.logo_url) : null))
        const appleUrl = isAssistant ? '/davide_ai_assistant.png' : iconUrl

        if (iconUrl) {
            let iconLink = document.querySelector("link[rel~='icon']")
            if (!iconLink) {
                iconLink = document.createElement('link')
                iconLink.rel = 'icon'
                document.head.appendChild(iconLink)
            }
            iconLink.type = iconUrl.endsWith('.svg') ? 'image/svg+xml' : 'image/png'
            iconLink.href = iconUrl

            let appleLink = document.querySelector("link[rel='apple-touch-icon']")
            if (!appleLink) {
                appleLink = document.createElement('link')
                appleLink.rel = 'apple-touch-icon'
                document.head.appendChild(appleLink)
            }
            appleLink.href = appleUrl || iconUrl
        }
        const metaTitle = document.querySelector("meta[name='apple-mobile-web-app-title']")
        if (metaTitle) {
            metaTitle.content = isAssistant ? 'Davide AI' : (tenant?.name || 'Davide Chape')
        }
        if (isAssistant) {
            document.title = `${tenant?.name || 'Davide Chape'} AI`
        } else if (tenant?.name) {
            document.title = tenant.name
        }
    }, [tenant?.logo_url, tenant?.favicon_url, tenant?.name, location.pathname])
    // Close panel on outside click
    useEffect(() => {
        const handler = (e) => {
            if (notifRef.current && !notifRef.current.contains(e.target)) {
                setShowNotifications(false)
            }
        }
        document.addEventListener('mousedown', handler)
        return () => document.removeEventListener('mousedown', handler)
    }, [])

    const unreadCount = Math.max(0, notifCount - lastSeenCount)

    // Sidebar Categories
    const categories = [
        {
            id: 'general',
            label: t('nav.cat_general', 'Général'),
            items: [
                { path: '/admin/planning', icon: LayoutDashboard, label: t('nav.planning', 'Planning') },
                { path: '/admin/assistant', icon: DavideAiNavIcon, label: t('nav.assistant', 'Assistant IA') },
                { path: '/admin/tracking', icon: Radio, label: t('admin_overview.live_tracking', 'Suivi en Direct') },
                { path: '/admin/quotes', icon: FileText, label: t('nav.quotes', 'Devis / Offres') },
                { path: '/admin/logistica', icon: Truck, label: t('nav.logistics', 'Logistique') },
                { path: '/admin/client-analytics', icon: BarChart3, label: t('nav.client_analytics', 'Analyse Clients') },
                { path: '/admin/invoicing', icon: FileText, label: t('nav.invoicing', 'Facturation') },
                { path: '/admin/chats', icon: MessageSquare, label: t('nav.chats', 'Messages Clients') },
                { path: '/admin/isoflex-history', icon: History, label: t('nav.isoflex_history', 'Historique Isoflex') },
                { path: '/admin/timesheets', icon: Clock, label: t('nav.timesheets', 'Pointages') },
                { path: '/admin/reports', icon: FileText, label: t('nav.reports', 'Rapports') },
            ]
        },
        {
            id: 'hr',
            label: t('nav.cat_hr', 'Ressources Humaines'),
            items: [
                { path: '/admin/employees', icon: HardHat, label: t('nav.employees', 'Employés') },
                { path: '/admin/teams', icon: Users, label: t('nav.teams', 'Équipes') },
                { path: '/admin/leaves', icon: CalendarDays, label: t('nav.leaves', 'Congés & Absences'), badge: pendingLeavesCount },
                { path: '/admin/accommodations', icon: BedDouble, label: t('nav.accommodations', 'Hébergements') },
            ]
        },
        {
            id: 'operations',
            label: t('nav.cat_operations', 'Opérations'),
            items: [
                { path: '/admin/sites', icon: Building2, label: t('nav.sites', 'Chantiers') },
                { path: '/admin/clients', icon: Briefcase, label: t('nav.clients', 'Clients') },
                { path: '/calculator', icon: Calculator, label: t('nav.calculator', 'Calculateur Clients (Public)') },
                { path: '/admin/activities', icon: Activity, label: t('nav.activities', 'Activités') },
                { path: '/admin/site-photos', icon: Camera, label: t('nav.site_photos', 'Photos de Chantiers') },
            ]
        },
        {
            id: 'logistics',
            label: t('nav.cat_logistics', 'Logistique & Finances'),
            items: [
                { path: '/admin/warehouse', icon: Package, label: t('nav.warehouse', 'Entrepôt') },
                { path: '/admin/fleet', icon: Truck, label: t('nav.fleet', 'Flotte') },
                { path: '/admin/transport', icon: Navigation, label: t('nav.transport', 'Feuilles de Route') },
                { path: '/admin/material-requests', icon: PackageSearch, label: t('nav.material_requests', 'Demandes Matériel') },
                { path: '/admin/expenses', icon: Wallet, label: t('nav.expenses', 'Dépenses / Frais') },
            ]
        },
        {
            id: 'support',
            label: t('nav.cat_support', 'Support & Alertes'),
            items: [
                { path: '/admin/alerts', icon: Megaphone, label: t('nav.alerts', 'Avis (Alertes)') },
                { path: '/admin/emergencies', icon: AlertTriangle, label: t('nav.emergencies', 'Urgences') },
                { path: '/admin/complaints', icon: MessageSquareWarning, label: t('nav.complaints', 'Plaintes'), badge: openComplaintsCount },
            ]
        },
        {
            id: 'system',
            label: t('nav.cat_system', 'Système'),
            items: [
                { path: '/admin/users', icon: Shield, label: t('nav.users', 'Utilisateurs') },
                { path: '/admin/partners', icon: Handshake, label: t('nav.partners', 'Partenaires') },
                { path: '/admin/pricing-settings', icon: Calculator, label: t('nav.pricing_settings', 'Tarifs') },
                { path: '/admin/audit-logs', icon: History, label: t('nav.audit_logs', 'Journaux d\'Activité') },
                { path: '/admin/emails', icon: Mail, label: t('nav.email_logs', 'Journaux d\'E-mails') },
                { path: '/admin/backups', icon: HardDrive, label: t('nav.backups', 'Sauvegardes (Backups)') },
                { path: '/admin/settings', icon: Settings, label: t('nav.settings', 'Paramètres') },
                { path: '/admin/notifications', icon: Bell, label: t('nav.notifications', 'Notifications') },
            ]
        }
    ]

    // Dacă e Super Admin și NU suntem pe un subdomeniu, eliminăm elementele operaționale / de tenant din Sistem
    if ((admin?.role === 'SUPER_ADMIN' || admin?.is_super_admin) && !currentSubdomain) {
        const systemCategory = categories.find(c => c.id === 'system')
        if (systemCategory) {
            // Un Super Admin de SaaS ar trebui să aibă probabil doar setări generale sau propriul cont, 
            // NU rapoarte de email, audit de tenant, notificări de tenant sau utilizatori de tenant.
            // Vom ascunde tot ce ține de tenant din Sistem pentru el.
            systemCategory.items = systemCategory.items.filter(item => 
                !['/admin/users', '/admin/audit-logs', '/admin/emails', '/admin/notifications', '/admin/settings'].includes(item.path)
            )
        }
    }

    // Adăugăm meniul SaaS Management doar dacă este Master Admin
    if (admin?.role === 'SUPER_ADMIN' || admin?.is_super_admin) {
        categories.push({
            id: 'saas',
            label: t('nav.cat_saas', 'Plateforme SaaS'),
            items: [
                { path: '/admin/organizations', icon: Globe, label: t('nav.organizations', 'Organisations (Tenants)') }
            ]
        })
    }

    const tenantFeatures = tenant?.features || []
    const hasLongTerm = tenant?.has_long_term_sites !== false
    const hasShortTerm = tenant?.has_short_term_interventions === true
    const isScreeds = hasShortTerm || tenantFeatures.includes('screeds') === true || tenant?.name?.toLowerCase().includes('davide')

    const isFeatureEnabled = (path) => {
        if (['/admin/sites', '/admin/site-photos'].includes(path)) return hasLongTerm
        if (path === '/admin/work-orders') return hasShortTerm
        if (path === '/admin/planning') return isScreeds
        if (path === '/admin/timesheets') return !tenantFeatures.includes('disable_timesheets')
        if (path === '/admin/logistica') return tenantFeatures.includes('logistica')
        if (['/admin/fleet', '/admin/transport', '/admin/tracking'].includes(path)) return tenantFeatures.includes('fleet')
        if (['/admin/warehouse', '/admin/material-requests'].includes(path)) return tenantFeatures.includes('warehouse') || tenant?.has_warehouse === true
        if (path === '/admin/accommodations') return tenantFeatures.includes('accommodations')
        if (['/admin/expenses', '/admin/import-factura'].includes(path)) return tenantFeatures.includes('expenses')
        if (path === '/admin/reports') return tenantFeatures.includes('reports')
        if (path === '/admin/invoicing') return tenantFeatures.includes('invoicing')
        if (path === '/admin/pricing-settings') return isScreeds
        return true
    }

    const filteredCategories = categories.map(cat => {
        let roleFilteredItems = admin?.role === 'LOGISTIC'
            ? cat.items.filter(item => ['/admin/warehouse', '/admin/import-factura', '/admin/fleet', '/admin/transport', '/admin/settings', '/admin/pricing-settings', '/admin/notifications'].includes(item.path))
            : cat.items
            
        let featureFilteredItems = roleFilteredItems.filter(item => isFeatureEnabled(item.path))

        return {
            ...cat,
            items: featureFilteredItems
        }
    }).filter(cat => {
        // Dacă e super admin FĂRĂ tenant selectat (fără subdomeniu), ascundem operațiunile (doar SaaS și System)
        if ((admin?.role === 'SUPER_ADMIN' || admin?.is_super_admin) && !currentSubdomain) {
            return ['saas', 'system'].includes(cat.id)
        }
        return cat.items.length > 0
    })

    const [expandedCategories, setExpandedCategories] = useState({ general: true, operations: true, logistics: true })

    // Auto-expand category based on current route
    useEffect(() => {
        setExpandedCategories(prev => {
            const next = { ...prev }
            let found = false
            filteredCategories.forEach(cat => {
                if (cat.items.some(item => location.pathname.startsWith(item.path))) {
                    next[cat.id] = true
                    found = true
                }
            })
            return found ? next : prev
        })
        
        // Auto-close sidebar on mobile & iPad/tablet after navigation
        if (typeof window !== 'undefined') {
            const isTouchTablet = window.matchMedia && window.matchMedia('(pointer: coarse)').matches
            if (window.innerWidth < 1280 || isTouchTablet) {
                setSidebarOpen(false)
            }
        }
    }, [location.pathname])

    const toggleCategory = (id) => {
        setExpandedCategories(prev => ({
            ...prev,
            [id]: !prev[id]
        }))
    }

    const weatherCoordKey = `${Number(userWeather?.lat || 50.8503).toFixed(2)}_${Number(userWeather?.lon || 4.3517).toFixed(2)}`

    // Load detailed 7-day forecast in background (15-min cached + in-flight deduped) & trigger severe outdoor weather popup ONLY for critical hazards
    const loadDetailedWeather = useCallback(async (force = false) => {
        const [rLat, rLon] = weatherCoordKey.split('_').map(Number)
        setLoadingForecast(true)
        try {
            const fc = await fetchDetailedForecast(rLat, rLon, force)
            if (fc) {
                setDetailedForecast(fc)
                if (fc.current && fc.current.temp != null) {
                    setUserWeather((prev) => {
                        if (!prev) return prev
                        if (prev.temp === fc.current.temp && prev.code === fc.current.code && prev.wind === fc.current.wind) {
                            return prev
                        }
                        return {
                            ...prev,
                            temp: fc.current.temp,
                            code: fc.current.code,
                            wind: fc.current.wind,
                        }
                    })
                }
                const isTestAlertMode = Boolean(new URLSearchParams(window.location.search).get('test_weather_alert'))
                if (!isTestAlertMode) {
                    const alerts = detectSevereWeatherAlerts(fc)
                    setSevereWeatherAlerts(alerts)
                    if (alerts.length > 0) {
                        const fp = getAlertFingerprint(alerts)
                        if (!isAlertDismissed(fp)) {
                            dismissAlertFingerprint(fp)
                            setWeatherAlertTriggerId((n) => n + 1)
                        }
                    }
                }
            }
        } finally {
            setLoadingForecast(false)
        }
    }, [weatherCoordKey])

    useEffect(() => {
        void loadDetailedWeather(false)
    }, [loadDetailedWeather])

    // Optional preview trigger (?test_weather_alert=frost|storm|wind|heavy_rain|snow_ice|heat)
    useEffect(() => {
        const params = new URLSearchParams(location.search)
        const testKind = params.get('test_weather_alert')
        if (!testKind) return
        const mockAlerts = buildTestSevereWeatherAlerts(testKind === '1' || testKind === 'true' ? 'frost' : testKind)
        setSevereWeatherAlerts(mockAlerts)
        setWeatherAlertTriggerId((n) => n + 1)
    }, [location.search])

    const handleToggleWeatherPopover = () => {
        const nextOpen = !weatherPopoverOpen
        setWeatherPopoverOpen(nextOpen)
        if (nextOpen && !detailedForecast) {
            void loadDetailedWeather(false)
        }
    }

    const handleRefreshWeatherGps = async () => {
        await fetchUserLocationWeather(true)
        await loadDetailedWeather(true)
    }

    const handleDismissSevereWeather = () => {
        dismissAlertFingerprint(getAlertFingerprint(severeWeatherAlerts))
    }

    const handleViewSevereWeatherForecast = () => {
        dismissAlertFingerprint(getAlertFingerprint(severeWeatherAlerts))
        setWeatherPopoverOpen(true)
    }

    const [darkMode, setDarkMode] = useState(() => {
        if (typeof window !== 'undefined') {
            return localStorage.getItem('theme') === 'dark'
        }
        return false
    })

    useEffect(() => {
        if (darkMode) {
            document.documentElement.classList.add('dark')
            document.documentElement.setAttribute('data-theme', 'dark')
            localStorage.setItem('theme', 'dark')
        } else {
            document.documentElement.classList.remove('dark')
            document.documentElement.setAttribute('data-theme', 'light')
            localStorage.setItem('theme', 'light')
        }
        const metaTheme = document.querySelector("meta[name='theme-color']")
        if (metaTheme) {
            metaTheme.setAttribute('content', darkMode ? '#1C1C1E' : (tenant?.primary_color || '#068bb7'))
        }
    }, [darkMode, tenant?.primary_color])

    const pageTitle = (() => {
        const p = location.pathname;
        if (p.match(/\/(invoices|work-orders)\/[a-zA-Z0-9_-]+/)) return null;
        
        if (p.includes('/planning') || p === '/admin') return t('nav.planning', 'Planning');
        if (p.includes('/assistant')) return t('nav.assistant', 'Assistant IA');
        if (p.includes('/logistica')) return t('nav.logistics', 'Logistique');
        if (p.includes('/isoflex-history')) return t('nav.isoflex_history', 'Historique Isoflex');
        if (p.includes('/work-orders')) return t('nav.work_orders', 'Commandes');
        if (p.includes('/screed-analytics')) return t('nav.screed_analytics', 'Tableau de calcul');
        if (p.includes('/pricing-analytics')) return t('nav.pricing_analytics', 'Analyse Devis');
        if (p.includes('/timesheets')) return t('nav.timesheets', 'Pointages');
        if (p.includes('/reports')) return t('nav.reports', 'Rapports');
        if (p.includes('/sites')) return t('nav.sites', 'Chantiers');
        if (p.includes('/clients')) return t('nav.clients', 'Clients');
        if (p.includes('/employees')) return t('nav.employees', 'Employés');
        if (p.includes('/teams')) return t('nav.teams', 'Équipes');
        if (p.includes('/leaves')) return t('nav.leaves', 'Congés');
        if (p.includes('/accommodations')) return t('nav.accommodations', 'Hébergements');
        if (p.includes('/activities')) return t('nav.activities', 'Activités');
        if (p.includes('/site-photos')) return t('nav.site_photos', 'Photos Chantier');
        if (p.includes('/warehouse')) return t('nav.warehouse', 'Entrepôt');
        if (p.includes('/fleet')) return t('nav.fleet', 'Flotte');
        if (p.includes('/transport')) return t('nav.transport', 'Transport');
        if (p.includes('/material-requests')) return t('nav.material_requests', 'Demandes de matériel');
        if (p.includes('/expenses')) return t('nav.expenses', 'Dépenses');
        if (p.includes('/alerts')) return t('nav.alerts', 'Avis');
        if (p.includes('/emergencies')) return t('nav.emergencies', 'Urgences');
        if (p.includes('/complaints')) return t('nav.complaints', 'Plaintes');
        if (p.includes('/partners')) return t('nav.partners', 'Partenaires');
        if (p.includes('/users')) return t('nav.users', 'Utilisateurs');
        if (p.includes('/pricing-settings')) return t('nav.pricing_settings', 'Tarifs');
        if (p.includes('/settings')) return t('nav.settings', 'Paramètres');
        if (p.includes('/notifications')) return t('nav.notifications', 'Notifications');
        if (p.includes('/organizations')) return t('nav.organizations', 'Organisations');
        if (p.includes('/invoicing') || p.includes('/invoices')) return null;
        if (p.includes('/quotes')) return null;
        if (p.includes('/planning') || p === '/admin') return t('nav.planning', 'Planning');
        if (p.includes('/assistant')) return t('nav.assistant', 'Assistant IA');
        return null;
    })();

    return (
        <div
            className={`pwa-safe-root h-[100dvh] w-full ${darkMode ? 'bg-[#0C0C0E] text-[#F5F5F7]' : 'bg-[color:var(--ui-canvas)] text-[#1D1D1F]'} flex flex-col font-sans transition-colors duration-300 overflow-hidden`}
        >
            
                {/* Floating Exit Fullscreen Button when in iOS Chrome/Safari Simulated Fullscreen Mode */}
                {isSimulatedFullscreen && (
                    <button
                        type="button"
                        onClick={() => { void handleToggleFullscreen() }}
                        title={t('admin.exit_fullscreen', 'Quitter le mode Plein écran')}
                        aria-label={t('admin.exit_fullscreen', 'Quitter le mode Plein écran')}
                        className="hidden md:flex fixed top-2.5 right-2.5 z-[9990] w-9 h-9 rounded-full bg-slate-900/75 text-white backdrop-blur-xl border border-white/25 shadow-lg items-center justify-center cursor-pointer"
                    >
                        <Minimize2 className="w-4 h-4" />
                    </button>
                )}

                {/* Header Bar */}
                <header 
                    className={`pwa-safe-header apple-header-glass relative h-12 md:h-16 px-2.5 md:px-4 lg:px-6 gap-2 ${isSimulatedFullscreen ? 'hidden' : 'flex'} items-center justify-between z-40 shadow-md transition-colors md:mx-4 md:mt-3 md:mb-3 md:rounded-[24px] shrink-0 ${
                        darkMode
                            ? 'bg-[#1C1C1E] text-[#F5F5F7] border border-white/10'
                            : 'bg-[color:var(--tenant-accent)] text-[color:var(--tenant-accent-fg)]'
                    }`}
                >
                    <div className="flex items-center gap-1.5 md:gap-4 shrink-0">
                         <button 
                             type="button"
                             onClick={() => {
                                 const next = !sidebarOpen
                                 setSidebarOpen(next)
                                 if (!next) setSidebarHovered(false)
                             }}
                             className="p-1.5 rounded-lg opacity-85 hover:opacity-100 hover:bg-black/10 transition-colors hidden md:block"
                             title={sidebarOpen ? t('admin.collapse_menu', 'Réduire le menu') : t('admin.expand_menu', 'Agrandir le menu')}
                             aria-label={sidebarOpen ? t('admin.collapse_menu', 'Réduire le menu') : t('admin.expand_menu', 'Agrandir le menu')}
                         >
                             <Menu className="w-5 h-5" />
                         </button>
                         
                         {/* Mobile Back Button */}
                         {location.pathname !== '/admin/planning' && location.pathname !== '/admin' && (
                             <button
                                 type="button"
                                 onClick={() => {
                                     if (location.pathname.startsWith('/admin/chats/') && location.pathname !== '/admin/chats') {
                                         navigate('/admin/chats');
                                     } else {
                                         navigate(-1);
                                     }
                                 }}
                                 aria-label={t('common.back', 'Retour')}
                                 className="md:hidden p-1 -ml-1 opacity-90 hover:opacity-100 transition-colors"
                             >
                                 <ChevronLeft className="w-6 h-6" />
                             </button>
                         )}

                     {/* Desktop Logo (>= 1024px) — Animated SVG for Davide Chape (Click from any page goes Home to Planning Today) */}
                     <button
                         type="button"
                         onClick={() => {
                             setSidebarOpen(false)
                             setIsMobileNavCompact(false)
                             window.dispatchEvent(new CustomEvent('jump-to-calendar-date', { detail: { date: new Date().toISOString() } }))
                             const mainEl = document.querySelector('.tps-main-workspace')
                             if (mainEl) mainEl.scrollTo({ top: 0, behavior: 'smooth' })
                             navigate('/admin/planning')
                         }}
                         className="hidden lg:flex items-center justify-center mr-2 cursor-pointer group bg-transparent border-0 p-0 outline-none"
                         title="Davide Chape — Planning (Acasă)"
                         aria-label="Davide Chape — Planning"
                     >
                         {tenant ? (
                             (tenant.slug?.toLowerCase().includes('davide') || tenant.name?.toLowerCase().includes('davide') || (tenant.logo_url && tenant.logo_url.includes('davide_logo'))) ? (
                                 <img
                                     src="/davide_logo.svg?v=anim30s"
                                     alt={tenant.name || 'Davide Chape'}
                                     className="h-10 max-h-12 w-auto object-contain bg-transparent transition-transform duration-300 group-hover:scale-[1.03] pointer-events-none select-none"
                                 />
                             ) : tenant.logo_url ? (
                                 <img 
                                     src={getImageUrl(tenant.logo_url)} 
                                     alt={tenant.name || 'Logo'} 
                                     className="h-10 max-h-12 w-auto object-contain bg-transparent transition-transform duration-300 group-hover:scale-[1.03] pointer-events-none select-none"
                                     onError={(e) => {
                                         if (!e.currentTarget.dataset.failedOnce) {
                                             e.currentTarget.dataset.failedOnce = 'true';
                                             e.currentTarget.src = '/davide_logo.svg?v=anim30s';
                                         }
                                     }}
                                 />
                             ) : (
                                 <div className="font-extrabold text-xl text-white px-2">{tenant.name || 'Tenant'}</div>
                             )
                         ) : (
                             <img src="/getapp_smart_timesheet_icon.png" alt="Smart Timesheet" className="h-10 object-contain opacity-70 pointer-events-none select-none" />
                         )}
                     </button>

                     {/* Compact Mobile & iPhone Duo Logo (< 1024px) — Square DC Favicon Icon */}
                     <button
                         type="button"
                         onClick={() => {
                             setSidebarOpen(false)
                             setIsMobileNavCompact(false)
                             window.dispatchEvent(new CustomEvent('jump-to-calendar-date', { detail: { date: new Date().toISOString() } }))
                             const mainEl = document.querySelector('.tps-main-workspace')
                             if (mainEl) mainEl.scrollTo({ top: 0, behavior: 'smooth' })
                             navigate('/admin/planning')
                         }}
                         aria-label={tenant?.name || 'Davide Chape — Planning'}
                         className="lg:hidden flex items-center justify-center mr-1 p-0.5 cursor-pointer shrink-0 bg-transparent border-0 outline-none active:scale-95 transition-transform"
                     >
                         {tenant ? (
                             tenant.favicon_url ? (
                                 <img
                                     src={getImageUrl(tenant.favicon_url)}
                                     alt={tenant.name || 'DC'}
                                     className="h-8 w-8 md:h-9 md:w-9 rounded-lg object-contain pointer-events-none select-none shadow-xs"
                                     onError={(e) => {
                                         if (!e.currentTarget.dataset.failedOnce) {
                                             e.currentTarget.dataset.failedOnce = 'true';
                                             e.currentTarget.src = '/davide_logo.svg?v=anim30s';
                                         }
                                     }}
                                 />
                             ) : tenant.logo_url ? (
                                 <img 
                                     src={getImageUrl(tenant.logo_url)} 
                                     alt={tenant.name || 'Logo'} 
                                     className="h-7 max-h-8 w-auto object-contain bg-transparent pointer-events-none select-none"
                                     onError={(e) => {
                                         if (!e.currentTarget.dataset.failedOnce) {
                                             e.currentTarget.dataset.failedOnce = 'true';
                                             e.currentTarget.src = '/davide_logo.svg?v=anim30s';
                                         }
                                     }}
                                 />
                             ) : (
                                 <div className="font-extrabold text-[13px] leading-tight tracking-tighter text-white truncate max-w-[90px]">{tenant.name || 'Tenant'}</div>
                             )
                         ) : (
                             <img src="/getapp_smart_timesheet_icon.png" alt="Smart Timesheet" className="h-7 w-7 object-contain opacity-70 pointer-events-none select-none" />
                         )}
                     </button>

                    </div>

                    {/* Apple Dynamic Island — Starts as compact icon, expands to broadcast latest notifications, then retracts back to icon */}
                    {(isScreeds || currentSubdomain) && (
                        <div className="flex flex-1 items-center justify-center px-1.5 md:px-4 min-w-0 z-50">
                            <HeaderDynamicIsland
                                severeWeatherAlerts={severeWeatherAlerts}
                                weatherCity={userWeather?.city}
                                weatherAlertTriggerId={weatherAlertTriggerId}
                                onOpenWeatherForecast={handleViewSevereWeatherForecast}
                                onDismissWeatherAlert={handleDismissSevereWeather}
                            />
                        </div>
                    )}

                    <div className="flex items-center gap-1.5 sm:gap-2.5 lg:gap-4 shrink-0 min-w-0">
                        {/* Stacked Clock (isolated so 1s ticks never re-render AdminDashboard / Outlet) + User Location Weather next to it */}
                        <div className="hidden xl:flex items-center gap-4 text-white select-none">
                            <HeaderClock language={i18n.language} timezone={userWeather?.timezone} />

                            {userWeather && (() => {
                                const code = userWeather.code;
                                let WeatherIcon = Sun;
                                let iconColor = 'text-amber-300';
                                if (code >= 95) { WeatherIcon = CloudLightning; iconColor = 'text-amber-300'; }
                                else if (code >= 71 && code <= 86) { WeatherIcon = CloudSnow; iconColor = 'text-sky-200'; }
                                else if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82)) { WeatherIcon = CloudRain; iconColor = 'text-sky-200'; }
                                else if (code >= 3 && code <= 48) { WeatherIcon = Cloud; iconColor = 'text-white/90'; }
                                else if (code === 1 || code === 2) { WeatherIcon = CloudSun; iconColor = 'text-amber-200'; }

                                return (
                                    <>
                                        <div className="w-[1px] h-7 bg-white/20" />
                                        <button
                                            ref={weatherTriggerRef}
                                            type="button"
                                            onClick={handleToggleWeatherPopover}
                                            aria-expanded={weatherPopoverOpen}
                                            aria-haspopup="dialog"
                                            title={`${userWeather.city}: ${userWeather.temp}°C · ${userWeather.wind} km/h — ${t('weather_apple.click_forecast', 'Cliquer pour les prévisions détaillées (7 jours)')}`}
                                            className={`relative flex items-center gap-2 text-left cursor-pointer px-2 py-1 -mx-2 rounded-xl transition-all ${
                                                weatherPopoverOpen
                                                    ? 'bg-white/20 shadow-[inset_0_1px_0_rgba(255,255,255,0.3)]'
                                                    : 'hover:bg-white/12'
                                            }`}
                                        >
                                            <div className="relative shrink-0">
                                                <WeatherIcon className={`w-5 h-5 shrink-0 ${iconColor}`} />
                                                {severeWeatherAlerts.length > 0 && (
                                                    <span
                                                        className={`absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full ring-2 ring-white/90 ${
                                                            severeWeatherAlerts[0].severity === 'danger' ? 'bg-rose-500 animate-pulse' : 'bg-amber-400'
                                                        }`}
                                                    />
                                                )}
                                            </div>
                                            <div className="flex flex-col justify-center leading-tight tabular-nums">
                                                <span className="text-[15px] font-black tracking-tight text-white">
                                                    {userWeather.temp}°C
                                                </span>
                                                <span className="text-[11px] font-semibold text-white/80 max-w-[115px] truncate">
                                                    {userWeather.city}
                                                </span>
                                            </div>
                                        </button>
                                    </>
                                );
                            })()}
                        </div>

                        {/* Right side items: Language, Theme, Notifications */}
                        <div className="flex items-center gap-1.5 md:gap-2">
                           <div className="block">
                               <LanguageSelector variant="dark" className="!text-white !border-white/30 !bg-white/10 hover:!bg-white/20 !px-2 !py-1 md:!px-2.5 md:!py-1.5" />
                           </div>
                           <div className="w-[1px] h-5 bg-white/20 mx-1 hidden md:block"></div>
                           
                           {!(admin?.role === 'SUPER_ADMIN' || admin?.is_super_admin) && (
                               <>
                                   <button
                                       type="button"
                                       onClick={() => setShowGlobalSearch(true)}
                                       title={t('search.placeholder', 'Rechercher (Cmd+K)')}
                                       aria-label={t('search.placeholder', 'Rechercher (Cmd+K)')}
                                       className="hidden md:flex w-9 h-9 rounded-full items-center justify-center border border-current/25 bg-black/10 hover:bg-black/20 transition-all duration-200 shadow-[inset_0_1px_0_rgba(255,255,255,0.28)] cursor-pointer shrink-0"
                                   >
                                       <Search className="w-4 h-4 shrink-0" aria-hidden="true" />
                                   </button>
                               </>
                           )}

                           <button
                               type="button"
                               aria-pressed={isAppFullscreen}
                               onClick={() => { void handleToggleFullscreen() }}
                               title={isAppFullscreen ? t('admin.exit_fullscreen', 'Quitter le mode Plein écran (Esc)') : t('admin.enter_fullscreen', 'Activer le mode Plein écran (5K / Ultra-Wide)')}
                               aria-label={isAppFullscreen ? t('admin.exit_fullscreen', 'Quitter le mode Plein écran') : t('admin.enter_fullscreen', 'Plein écran')}
                               className={`hidden xl:flex w-9 h-9 rounded-full items-center justify-center border transition-all duration-200 shadow-[inset_0_1px_0_rgba(255,255,255,0.28)] cursor-pointer shrink-0 ${
                                   isAppFullscreen
                                       ? 'bg-white text-[#111113] border-white shadow-md'
                                       : 'border-current/25 bg-black/10 hover:bg-black/20'
                               }`}
                           >
                               {isAppFullscreen ? <Minimize2 className="w-4 h-4 shrink-0" aria-hidden="true" /> : <Maximize2 className="w-4 h-4 shrink-0" aria-hidden="true" />}
                           </button>

                           <button
                               type="button"
                               onClick={() => {
                                   setIsRefreshingPage(true)
                                   window.location.reload()
                               }}
                               title={t('common.refresh', 'Actualiser la page')}
                               aria-label={t('common.refresh', 'Actualiser la page')}
                               className="w-9 h-9 rounded-full flex items-center justify-center border border-current/25 bg-black/10 hover:bg-black/20 transition-all duration-200 shadow-[inset_0_1px_0_rgba(255,255,255,0.28)] cursor-pointer shrink-0"
                           >
                               <RefreshCw className={`w-4 h-4 shrink-0 ${isRefreshingPage ? 'animate-spin' : ''}`} aria-hidden="true" />
                           </button>

                           <button
                               type="button"
                               onClick={() => setDarkMode(!darkMode)}
                               title={darkMode ? t('admin.light_mode', 'Mode Clair') : t('admin.dark_mode', 'Mode Sombre')}
                               aria-label={darkMode ? t('admin.light_mode', 'Mode Clair') : t('admin.dark_mode', 'Mode Sombre')}
                               className="w-9 h-9 rounded-full flex items-center justify-center border border-current/25 bg-black/10 hover:bg-black/20 transition-all duration-200 shadow-[inset_0_1px_0_rgba(255,255,255,0.28)] cursor-pointer shrink-0"
                           >
                               {darkMode
                                   ? <Moon className="w-4 h-4 shrink-0" aria-hidden="true" />
                                   : <Sun className="w-4 h-4 shrink-0" aria-hidden="true" />
                               }
                           </button>

                           {!(admin?.role === 'SUPER_ADMIN' || admin?.is_super_admin) && !isScreeds && (
                               <>
                                   <button
                                       type="button"
                                       onClick={() => navigate('/admin/complaints')}
                                       className="w-8 h-8 md:w-9 md:h-9 flex items-center justify-center rounded-full border border-current/25 bg-black/10 transition-colors relative hover:bg-black/20 shadow-[inset_0_1px_0_rgba(255,255,255,0.28)] cursor-pointer shrink-0"
                                       title={t('admin.new_complaints', 'Nouvelles plaintes')}
                                       aria-label={t('admin.new_complaints', 'Nouvelles plaintes')}
                                   >
                                       <MessageSquareWarning className="w-3.5 h-3.5 md:w-4 md:h-4 shrink-0" aria-hidden="true" />
                                       {openComplaintsCount > 0 && (
                                           <span className="absolute -top-1 -right-1 min-w-[16px] h-4 px-1 flex items-center justify-center bg-orange-500 text-white text-[9px] font-bold rounded-full border-2 border-white dark:border-slate-900 tabular-nums">
                                               {openComplaintsCount > 99 ? '99+' : openComplaintsCount}
                                           </span>
                                       )}
                                   </button>
                               </>
                           )}

                           {!(admin?.role === 'SUPER_ADMIN' || admin?.is_super_admin) && !(isScreeds || currentSubdomain) && (
                               <HeaderNotifications />
                           )}
                        </div>
                        
                        <div className="w-[1px] h-7 md:h-8 bg-current/20 hidden sm:block shrink-0"></div>

                        {/* Hidden 1-click profile photo input (desktop + mobile) */}
                        <input
                            ref={avatarInputRef}
                            type="file"
                            accept="image/*"
                            onChange={handleUploadAdminAvatar}
                            className="hidden"
                        />

                        {/* User Profile */}
                        <div className="flex items-center gap-2 md:gap-2.5 shrink-0 min-w-0">
                            <div className="text-right hidden sm:block min-w-0">
                                <p className="text-[13px] md:text-sm font-bold leading-none whitespace-nowrap max-w-[130px] lg:max-w-[180px] truncate">{admin?.full_name}</p>
                                <button type="button" onClick={handleLogout} className="text-[11px] md:text-xs opacity-85 hover:opacity-100 font-semibold flex items-center justify-end w-full gap-1 mt-1 cursor-pointer hover:underline group whitespace-nowrap">
                                    <LogOut className="w-3 h-3 shrink-0 group-hover:-translate-x-0.5 transition-transform"/> {t('admin.logout', 'Déconnexion')}
                                </button>
                            </div>
                            <button
                                type="button"
                                onClick={() => avatarInputRef.current?.click()}
                                disabled={uploadingAvatar}
                                title={t('admin.change_avatar', 'Changer la photo de profil')}
                                aria-label={t('admin.change_avatar', 'Changer la photo de profil')}
                                className="relative group w-8 h-8 md:w-9 md:h-9 rounded-full overflow-hidden ring-2 ring-white/30 shadow-md transition-all cursor-pointer hover:scale-105 shrink-0 flex items-center justify-center bg-black/20 font-bold"
                            >
                                {admin?.avatar_path ? (
                                    <img
                                        src={admin.avatar_path.startsWith('http') ? admin.avatar_path : `${API_BASE}${admin.avatar_path}`}
                                        alt={admin.full_name}
                                        className="w-full h-full object-cover object-center rounded-full block"
                                    />
                                ) : (
                                    <span className="text-[13px] font-extrabold">{admin?.full_name?.charAt(0)}</span>
                                )}
                                <span className="absolute inset-0 bg-black/45 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                                    <Camera className="w-3.5 h-3.5 text-white" />
                                </span>
                            </button>
                        </div>
                    </div>
                </header>


            {/* Layout below header */}
            <div className={`flex-1 flex min-h-0 relative ${darkMode ? 'bg-[#0C0C0E]' : 'bg-[color:var(--ui-canvas)]'}`}>
            {/* Mobile Sidebar Overlay */}
            {sidebarOpen && (
                <div 
                    className="md:hidden fixed inset-0 bg-black/60 backdrop-blur-sm z-[75] transition-opacity" 
                    onClick={() => setSidebarOpen(false)} 
                />
            )}

            {/* Sidebar wrapper reserves pinned/collapsed width in flow so hover-expand floats over main with 0 layout jump */}
            <div className={`md:shrink-0 md:ml-4 md:mb-3 md:relative md:z-[60] md:h-[calc(100dvh-100px)] transition-[width] duration-200 ${sidebarOpen ? 'md:w-56' : 'md:w-20'}`}>
            <aside
                onMouseEnter={handleSidebarMouseEnter}
                onMouseLeave={handleSidebarMouseLeave}
                className={`
                ${sidebarExpanded ? 'w-56' : 'w-20'}
                ${sidebarOpen ? 'translate-x-0 visible shadow-2xl' : '-translate-x-full invisible shadow-none md:translate-x-0 md:visible md:shadow-2xl'}
                max-md:fixed max-md:inset-y-0 max-md:left-0 max-md:z-[80]
                md:absolute md:inset-y-0 md:left-0 md:h-full md:rounded-[24px]
                ${darkMode
                    ? 'bg-[#1C1C1E] border border-white/10 text-[#F5F5F7]'
                    : 'bg-[color:var(--tenant-accent)] text-[color:var(--tenant-accent-fg)]'
                }
                ${sidebarHovered && !sidebarOpen ? 'shadow-[0_24px_60px_-12px_rgba(0,0,0,0.45)] ring-1 ring-white/15' : ''}
                max-md:border-r transition-[width,transform,box-shadow] duration-200 ease-out flex flex-col shrink-0 overflow-hidden
            `}>
                
                {/* Mobile Quick Actions inside Sidebar (Language + Logout) */}
                <div className="md:hidden px-3 pt-3 pb-2 border-b border-white/15 flex items-center justify-between gap-2">
                    <LanguageSelector variant="dark" className="!text-white !border-white/30 !bg-white/10" />
                    <button
                        type="button"
                        onClick={handleLogout}
                        className="h-8 px-3 rounded-full bg-white/10 hover:bg-rose-500/80 text-white text-xs font-bold flex items-center gap-1.5 border border-white/25 transition-colors"
                    >
                        <LogOut className="w-3.5 h-3.5" />
                        <span>{t('admin.logout', 'Déconnexion')}</span>
                    </button>
                </div>

                {/* Navigation */}
                <nav className="flex-1 px-3 py-4 space-y-4 overflow-y-auto [&::-webkit-scrollbar]:hidden [-ms-overflow-style:none] [scrollbar-width:none]">
                    {filteredCategories.map((cat, index) => (
                        <div key={cat.id} className="space-y-1">
                            {/* Category Header (Only visible if sidebar expanded) */}
                            {sidebarExpanded && (
                                <div 
                                    onClick={() => toggleCategory(cat.id)}
                                    className="flex items-center justify-between px-2 py-1.5 mb-1 cursor-pointer group select-none"
                                >
                                    <span className={`text-[11px] font-bold uppercase tracking-widest transition-colors whitespace-nowrap ${darkMode ? 'text-[#8E8E93] group-hover:text-[#F5F5F7]' : 'opacity-75 group-hover:opacity-100'}`}>
                                        {cat.label}
                                    </span>
                                    <ChevronRight className={`w-3.5 h-3.5 transition-transform duration-200 shrink-0 ${expandedCategories[cat.id] ? 'rotate-90' : ''} ${darkMode ? 'text-[#8E8E93] group-hover:text-[#F5F5F7]' : 'opacity-75 group-hover:opacity-100'}`} />
                                </div>
                            )}

                            {/* Items Container */}
                            <div className={`space-y-1 overflow-hidden transition-all duration-300 ${sidebarExpanded ? (expandedCategories[cat.id] ? 'max-h-[600px] opacity-100' : 'max-h-0 opacity-0') : 'max-h-none opacity-100'}`}>
                                {cat.items.map((item) => (
                                    <NavLink
                                        key={item.path}
                                        to={item.path}
                                        onClick={() => {
                                            if (sidebarHovered && !sidebarOpen) setSidebarHovered(false)
                                            if (typeof window !== 'undefined' && window.innerWidth < 768) setSidebarOpen(false)
                                        }}
                                        className={({ isActive }) => {
                                            let finalIsActive = isActive;
                                            if (location.pathname.startsWith('/admin/work-orders') && location.state?.from === '/admin/quotes') {
                                                if (item.path === '/admin/quotes') finalIsActive = true;
                                                if (item.path === '/admin/work-orders') finalIsActive = false;
                                            }
                                            return `relative flex items-center rounded-full transition-all duration-200 ${
                                                sidebarExpanded ? 'gap-3 px-3 py-2.5' : 'w-10 h-10 mx-auto justify-center p-0'
                                            } ${finalIsActive
                                                ? (darkMode
                                                    ? 'ui-segment-active font-bold'
                                                    : 'bg-white !text-[#111113] font-bold shadow-md')
                                                : (darkMode
                                                    ? 'text-[#AEAEB2] font-medium hover:bg-white/10 hover:text-white'
                                                    : 'opacity-90 font-medium hover:bg-black/10 hover:opacity-100')
                                            }`
                                        }}
                                        title={!sidebarExpanded ? item.label : undefined}
                                        aria-label={item.label}
                                    >
                                        <item.icon className="w-5 h-5 shrink-0" />
                                        {sidebarExpanded && <span className="text-sm truncate flex-1">{item.label}</span>}
                                        
                                        {/* Badge Support */}
                                        {sidebarExpanded && item.badge > 0 && (
                                            <span className="ml-auto min-w-[20px] h-5 px-1.5 bg-orange-500 text-white text-[10px] font-bold rounded-full flex items-center justify-center">
                                                {item.badge > 99 ? '99+' : item.badge}
                                            </span>
                                        )}
                                        {!sidebarExpanded && item.badge > 0 && (
                                            <span className="absolute right-1.5 top-1.5 w-2 h-2 bg-orange-500 rounded-full" />
                                        )}
                                    </NavLink>
                                ))}
                            </div>

                            {/* Separator when collapsed */}
                            {!sidebarExpanded && index < filteredCategories.length - 1 && (
                                <div className={`h-px my-3 mx-2 ${darkMode ? 'bg-white/10' : 'bg-current/15'}`} />
                            )}
                        </div>
                    ))}
                </nav>

                {/* Footer Brand */}
                <div className={`py-4 ${sidebarExpanded ? 'px-4' : 'px-2'} border-t shrink-0 flex flex-col items-center justify-center gap-2 w-full overflow-hidden ${darkMode ? 'border-white/10' : 'border-current/15'}`}>
                    <div 
                        className="flex items-center justify-center w-full"
                        title="GetApp"
                    >
                        {sidebarExpanded ? (
                             <div className="bg-slate-900/40 px-4 py-2 rounded-xl shadow-inner flex items-center justify-center">
                                 <img src="https://getapp.ro/logo_getapp_original.png" alt="GetApp" className="h-6 w-auto object-contain" />
                             </div>
                        ) : (
                             <div className="bg-slate-900/40 px-1.5 py-2 rounded-xl shadow-inner flex items-center justify-center w-full">
                                 <img src="https://getapp.ro/logo_getapp_original.png" alt="GetApp" className="w-full max-w-[56px] h-auto object-contain" />
                             </div>
                        )}
                    </div>
                    {sidebarExpanded && (
                        <div className={`text-[10px] tabular-nums mt-1 opacity-70 select-none text-center whitespace-nowrap ${darkMode ? 'text-slate-400' : 'text-white'}`}>
                            Build v{typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '1.0.0'}
                            <br />
                            {typeof __BUILD_TIME__ !== 'undefined' ? __BUILD_TIME__ : ''}
                        </div>
                    )}
                </div>
            </aside>
            </div>

            {/* Main Content Area */}
                {/* Main View Outlet */}
                <main
                    ref={mainWorkspaceRef}
                    onScroll={handleWorkspaceScroll}
                    className={`tps-main-workspace flex-1 overflow-x-hidden relative custom-scrollbar transition-colors ${
                        location.pathname.startsWith('/admin/assistant')
                            ? 'overflow-hidden flex flex-col'
                            : location.pathname.startsWith('/admin/chats')
                              ? 'overflow-y-auto md:overflow-hidden'
                              : 'overflow-y-auto'
                    } ${darkMode ? 'bg-slate-950' : 'bg-slate-50'}`}
                >
                    {/* Page Content with smooth fade transition */}
                    <div
                        key={location.pathname}
                        className={location.pathname.startsWith('/admin/assistant') ? 'flex-1 flex flex-col min-h-0 h-full' : ''}
                        style={{
                            animation: 'pageFade 0.2s ease both'
                        }}
                    >
                        <div
                            className={`tps-main-inner w-full ${
                                location.pathname.startsWith('/admin/assistant')
                                    ? 'flex-1 flex flex-col min-h-0 h-full p-0 md:px-4 md:pt-0 md:pb-3'
                                    : location.pathname.startsWith('/admin/chats')
                                      ? 'px-2.5 pt-2 pb-2 md:px-4 md:pt-0 md:pb-3'
                                      : 'px-2.5 pt-2 pb-20 md:p-4 md:pt-0 md:pb-24'
                            }`}
                        >
                            <Suspense fallback={<div className="py-16 flex items-center justify-center"><div className="w-7 h-7 border-2 border-[color:var(--tenant-bg)] border-t-transparent rounded-full animate-spin" /></div>}>
                                <Outlet />
                            </Suspense>
                        </div>
                    </div>
                </main>
            </div>

            {/* Bottom Navigation Bar (Admin Mobile — hidden on /admin/assistant so Voice Composer owns the bottom edge cleanly!) */}
            {!location.pathname.startsWith('/admin/assistant') && (
            <nav 
                className={`apple-header-glass md:hidden fixed left-3 right-3 bottom-[calc(env(safe-area-inset-bottom)+10px)] py-1.5 px-2 rounded-full flex justify-between items-center z-[70] shadow-[0_14px_34px_rgba(15,23,42,0.28)] transition-all duration-300 ${
                    darkMode
                        ? 'bg-[#1C1C1E] text-[#F5F5F7] border border-white/10'
                        : 'bg-[color:var(--tenant-accent)] text-[color:var(--tenant-accent-fg)] border-0'
                } ${
                    isMobileNavCompact
                        ? 'translate-y-[145%] opacity-0 pointer-events-none'
                        : 'translate-y-0 opacity-100 pointer-events-auto'
                }`}
            >
                {/* 1. Harta (Live Fleet) */}
                <NavLink
                    to="/admin/tracking"
                    className={({isActive}) => `flex flex-col items-center justify-center py-1 rounded-full flex-1 transition-all duration-200 ${isActive ? 'bg-white/20 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.25)]' : 'text-white/80 hover:text-white'}`}
                >
                    <MapIcon className="w-5 h-5" />
                    <span className="text-[10px] font-semibold text-center leading-tight mt-0.5">
                        {t('live.fleet_map_short', 'Carte')}
                    </span>
                </NavLink>

                {/* 2. Devize */}
                <NavLink
                    to="/admin/quotes"
                    className={({isActive}) => `flex flex-col items-center justify-center py-1 rounded-full flex-1 transition-all duration-200 ${isActive ? 'bg-white/20 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.25)]' : 'text-white/80 hover:text-white'}`}
                >
                    <Calculator className="w-5 h-5" />
                    <span className="text-[10px] font-semibold text-center leading-tight mt-0.5">
                        {i18n.language?.startsWith('ro') ? 'Devize' : 'Devis'}
                    </span>
                </NavLink>

                {/* 3. Planning */}
                <NavLink
                    to="/admin/planning"
                    className={({isActive}) => `flex flex-col items-center justify-center py-1 rounded-full flex-1 transition-all duration-200 ${isActive ? 'bg-white/20 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.25)]' : 'text-white/80 hover:text-white'}`}
                >
                    <CalendarDays className="w-5 h-5" />
                    <span className="text-[10px] font-semibold text-center leading-tight mt-0.5">
                        Planning
                    </span>
                </NavLink>

                {/* 4. Logistique */}
                <NavLink
                    to="/admin/logistica"
                    className={({isActive}) => `flex flex-col items-center justify-center py-1 rounded-full flex-1 transition-all duration-200 ${isActive ? 'bg-white/20 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.25)]' : 'text-white/80 hover:text-white'}`}
                >
                    <Truck className="w-5 h-5" />
                    <span className="text-[10px] font-semibold text-center leading-tight mt-0.5 truncate max-w-[60px]">
                        {t('nav.logistics', 'Logistique')}
                    </span>
                </NavLink>

                {/* 5. Chat */}
                <NavLink
                    to="/admin/chats"
                    className={({isActive}) => `flex flex-col items-center justify-center py-1 rounded-full flex-1 transition-all duration-200 ${isActive ? 'bg-white/20 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.25)]' : 'text-white/80 hover:text-white'}`}
                >
                    <MessageSquare className="w-5 h-5" />
                    <span className="text-[10px] font-semibold text-center leading-tight mt-0.5">
                        Chat
                    </span>
                </NavLink>

                {/* 6. Menu — Burger Icon Only inside a clear 40x40px circular Apple HIG button */}
                <button
                    type="button"
                    onClick={() => setSidebarOpen(true)}
                    aria-label={t('nav.menu', 'Menu')}
                    title={t('nav.menu', 'Menu')}
                    className="w-10 h-10 ml-1 rounded-full shrink-0 flex items-center justify-center bg-white/15 border border-white/25 shadow-[inset_0_1px_0_rgba(255,255,255,0.28)] transition-all duration-200 text-white active:scale-95 active:bg-white/25 cursor-pointer"
                >
                    <Menu className="w-5 h-5" />
                </button>

            </nav>
            )}

            {/* Birthday Popup */}
            {showBirthdayPopup && birthdayUsers.length > 0 && createPortal(
                <div className="fixed inset-0 z-[99999] flex items-center justify-center p-4">
                    <div className="absolute inset-0 bg-slate-950/55 backdrop-blur-md" onClick={() => setShowBirthdayPopup(false)}></div>
                    <div className="bg-white dark:bg-slate-900 rounded-[24px] border-[1.5px] border-slate-300 dark:border-slate-700 shadow-[0_32px_80px_-12px_rgba(15,23,42,0.45),0_0_0_1px_rgba(15,23,42,0.08)] w-full max-w-md relative z-10 overflow-hidden animate-in zoom-in-95 duration-300">
                        <div className="bg-gradient-to-r from-pink-500 to-rose-500 p-6 text-center">
                            <div className="w-16 h-16 bg-slate-200 dark:bg-white/20 rounded-full flex items-center justify-center mx-auto mb-3 backdrop-blur-md">
                                <span className="text-3xl"></span>
                            </div>
                            <h3 className="text-2xl font-bold text-white mb-1">{t('admin.happy_birthday', 'Joyeux anniversaire !')}</h3>
                            <p className="text-pink-100 text-sm">{t('admin.celebrating_today', 'Aujourd\'hui c\'est l\'anniversaire de :')}</p>
                        </div>
                        <div className="p-6 space-y-4">
                            {birthdayUsers.map(u => (
                                <div key={u.id} className="flex items-center gap-4 p-3 bg-slate-50 dark:bg-slate-800 rounded-[16px] border border-slate-200 dark:border-slate-700">
                                    <div className="w-12 h-12 rounded-full bg-pink-100 dark:bg-pink-900/40 flex items-center justify-center text-pink-600 dark:text-pink-400 font-bold text-lg overflow-hidden border-2 border-white dark:border-slate-800 shadow-sm shrink-0">
                                        {u.avatar_path ? <img src={u.avatar_path.startsWith('http') ? u.avatar_path : `${API_BASE}${u.avatar_path}`} className="w-full h-full object-cover" alt="" /> : u.full_name?.charAt(0)}
                                    </div>
                                    <div>
                                        <p className="font-bold text-slate-900 dark:text-white">{u.full_name}</p>
                                        <p className="text-xs text-slate-500">{u.employee_code} • {Math.floor((new Date() - new Date(u.birth_date)) / 31557600000)} {t('admin.years', 'ans')}</p>
                                    </div>
                                </div>
                            ))}
                            <button 
                                onClick={() => setShowBirthdayPopup(false)}
                                className="w-full h-11 bg-slate-200/80 hover:bg-slate-300/80 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-semibold rounded-[13px] transition-colors mt-2"
                            >
                                {t('common.close', 'Fermer')}
                            </button>
                        </div>
                    </div>
                </div>,
                document.body
            )}
            
            <GlobalSearch 
                isOpen={showGlobalSearch} 
                onClose={() => setShowGlobalSearch(false)} 
            />

            <HeaderWeatherPopover
                open={weatherPopoverOpen}
                anchorRef={weatherTriggerRef}
                city={userWeather?.city}
                forecast={detailedForecast}
                alerts={severeWeatherAlerts}
                loading={loadingForecast}
                onClose={() => setWeatherPopoverOpen(false)}
                onRefreshGps={handleRefreshWeatherGps}
            />

            {/* Floating Quick AI Assistant Launcher & Compact Drawer (bottom-right on all Admin pages except chat/assistant pages) */}
            {!location.pathname.startsWith('/admin/assistant') &&
                !location.pathname.startsWith('/admin/chats') &&
                createPortal(
                    <>
                        {quickAiOpen && (
                            <div
                                className="fixed bottom-[142px] right-3 sm:right-5 lg:bottom-[84px] lg:right-6 z-[9995] w-[420px] max-w-[calc(100vw-24px)] h-[560px] max-h-[72dvh] rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.12] dark:border-white/[0.14] shadow-[0_24px_64px_-12px_rgba(0,0,0,0.35)] overflow-hidden"
                                style={{ overscrollBehavior: 'contain' }}
                            >
                                <Suspense
                                    fallback={
                                        <div className="w-full h-full flex items-center justify-center text-[13px] text-[#636366] dark:text-[#AEAEB2]">
                                            {t('assistant.loading', 'Chargement de l’assistant...')}
                                        </div>
                                    }
                                >
                                    <LazyAdminAssistant
                                        compact
                                        onClose={() => setQuickAiOpen(false)}
                                        onExpand={() => {
                                            setQuickAiOpen(false)
                                            navigate('/admin/assistant')
                                        }}
                                    />
                                </Suspense>
                            </div>
                        )}
                        <button
                            type="button"
                            onClick={() => setQuickAiOpen((v) => !v)}
                            aria-label={t('nav.assistant', 'Assistant IA')}
                            title={t('nav.assistant', 'Assistant IA')}
                            style={
                                quickAiOpen
                                    ? {
                                          backgroundColor: 'var(--tenant-bg, #18181B)',
                                          color: 'var(--tenant-accent-fg, #FFFFFF)',
                                      }
                                    : undefined
                            }
                            className="fixed bottom-[82px] right-4 lg:bottom-5 lg:right-6 z-[9996] w-[52px] h-[52px] rounded-full flex items-center justify-center shadow-[0_12px_30px_-6px_rgba(0,0,0,0.38)] ring-2 ring-white/90 dark:ring-[#1C1C1E] hover:scale-105 active:scale-95 transition-transform cursor-pointer touch-manipulation"
                        >
                            {quickAiOpen ? (
                                <X className="w-5 h-5" />
                            ) : (
                                <img
                                    src="/davide_ai_assistant.svg"
                                    alt="Davide Chape AI"
                                    className="w-full h-full rounded-full object-cover block"
                                />
                            )}
                            {!quickAiOpen && (
                                <span className="absolute top-0 right-0 w-3.5 h-3.5 rounded-full bg-emerald-400 ring-2 ring-white dark:ring-[#1C1C1E]" />
                            )}
                        </button>
                    </>,
                    document.body
                )}
        </div>
    )
}
