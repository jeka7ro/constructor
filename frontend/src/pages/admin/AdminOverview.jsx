import { useState, useEffect, useRef, useCallback, useMemo } from 'react'
import { createPortal } from 'react-dom'
import api from '../../lib/api'
import {
    Users, Building2, Clock, CheckCircle, TrendingUp, Calendar, BarChart3, Activity,
    Loader2, Coffee, MapPin, RefreshCw, Timer, Trophy, AlertTriangle, Zap,
    ArrowUpRight, ArrowDownRight, ChevronLeft, ChevronRight, Eye, ShieldAlert, WifiOff,
    X, Phone, Mail, FileText, ArrowLeft, Package, ClipboardList, ExternalLink, Truck, Plus, Edit2, Search, GripVertical,
    Star, Copy, CalendarDays, Trash2, Wind, Thermometer, Layers
} from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import MapView from '../../components/MapView'
import SiteMap from '../../components/SiteMap'
import { reverseGeocode } from '../../lib/geocode'
import {
    BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
    AreaChart, Area, PieChart, Pie, Cell, Legend, ComposedChart, Line
} from 'recharts'
import KPICard from '../../components/KPICard'
import DataTable from '../../components/DataTable'
import EuroPlate from '../../components/EuroPlate'
import ShortWorksCalendar from '../../components/ShortWorksCalendar'
import CalendarErrorBoundary from '../../components/CalendarErrorBoundary'
import WorkOrderDetail from './WorkOrderDetail'
import WorkOrderForm from './WorkOrderForm'
import MiniLiveTrackingMap from '../../components/MiniLiveTrackingMap'
import AddressAutocomplete from '../../components/AddressAutocomplete'
import SearchableSelect from '../../components/SearchableSelect'
import { useTenantStore } from '../../store/tenantStore'
import { useUIStore } from '../../store/uiStore'
import { prunePlanningCaches, readPendingQuotesCache, writePendingQuotesCache } from '../../utils/planningCache'

const API_BASE = import.meta.env.VITE_API_URL?.replace('/api', '') || ''

export default function AdminOverview() {
    const navigate = useNavigate()
    const { t, i18n } = useTranslation()
    const { tenant } = useTenantStore()
    const { showToast } = useUIStore()
    const knownQuotesRef = useRef(new Set())
    const isInitialQuotesFetch = useRef(true)
    const knownReschedulesRef = useRef(new Set())
    const isInitialReschedulesFetch = useRef(true)
    const [stats, setStats] = useState({ total_users: 0, total_sites: 0, pending: 0, total_hours_week: 0 })
    const [chartData, setChartData] = useState({ daily: [], hourly: [], activities: [], sites: [] })
    const [statsLoading, setStatsLoading] = useState(true)
    const [chartLoading, setChartLoading] = useState(true)
    const [newQuotesAlert, setNewQuotesAlert] = useState([])
    const [rescheduleAlerts, setRescheduleAlerts] = useState([])

    const DEFAULT_LAYOUT = {
        recent_work_orders: { visible: true, size: 'L' },
        live_sites: { visible: true, size: 'M' },
        hours_chart: { visible: true, size: 'M' },
        hourly_activity: { visible: true, size: 'M' },
        top_performers: { visible: true, size: 'S' },
        alerts_production: { visible: true, size: 'S' },
        worker_complaints: { visible: true, size: 'M' },
        warehouse_requests: { visible: true, size: 'S' },
        warehouse_status: { visible: true, size: 'S' },
        live_workers: { visible: true, size: 'L' }
    }
    
    const [dashboardLayout, setDashboardLayout] = useState(() => {
        try {
            const saved = localStorage.getItem('pontaj_dashboard_layout')
            return saved ? { ...DEFAULT_LAYOUT, ...JSON.parse(saved) } : DEFAULT_LAYOUT
        } catch {
            return DEFAULT_LAYOUT
        }
    })
    
    const getLayoutClass = (key, baseClass) => {
        const size = dashboardLayout[key]?.size || 'M'
        let span = 'lg:col-span-1'
        if (size === 'M') span = 'lg:col-span-2'
        if (size === 'L') span = 'lg:col-span-3'
        // For some containers we might need full width
        return `${span} ${baseClass}`
    }
    const [activeWorkers, setActiveWorkers] = useState([])
    const [fleetAlerts, setFleetAlerts] = useState([])
    const [sesizari, setSesizari] = useState([])       // cereri de material pending
    const [necesar, setNecesar] = useState([])         // cereri neîndeplinite / în așteptare
    const [livrat, setLivrat] = useState([])           // cereri finalizate / livrate
    const [complaints, setComplaints] = useState([])   // sesizari reale de la muncitori
    const [workersLoading, setWorkersLoading] = useState(true)
    const [lastRefresh, setLastRefresh] = useState(null)
    const refreshTimer = useRef(null)
    const [workOrdersStats, setWorkOrdersStats] = useState({ total: 0, active: 0, draft: 0 })
    const [allWorkOrders, setAllWorkOrders] = useState(() => {
        if (typeof window !== 'undefined' && Array.isArray(window.__adminPlanningOrdersCache) && window.__adminPlanningOrdersCache.length > 0) {
            return window.__adminPlanningOrdersCache
        }
        try {
            const cached = localStorage.getItem('pontaj_planning_fast_cache_v1')
            if (cached) {
                const parsed = JSON.parse(cached)
                if (Array.isArray(parsed) && parsed.length > 0) return parsed
            }
        } catch (_) {}
        return []
    })
    const [recentWorkOrders, setRecentWorkOrders] = useState(() => (typeof window !== 'undefined' && Array.isArray(window.__adminPlanningOrdersCache)) ? window.__adminPlanningOrdersCache.slice(0, 50) : [])
    const [teams, setTeams] = useState(() => {
        if (typeof window !== 'undefined' && Array.isArray(window.__adminTeamsCache) && window.__adminTeamsCache.length > 0) {
            return window.__adminTeamsCache
        }
        try {
            const cached = localStorage.getItem('pontaj_planning_teams_cache_v1')
            if (cached) {
                const parsed = JSON.parse(cached)
                if (Array.isArray(parsed) && parsed.length > 0) return parsed
            }
        } catch (_) {}
        return []
    })
    const [bases, setBases] = useState([])
    const [swipingQuote, setSwipingQuote] = useState({ id: null, dx: 0 })
    const quoteGestureRef = useRef({ id: null, quote: null, startX: 0, startY: 0, mode: null, dx: 0 })

    useEffect(() => {
        const handleWindowMouseMove = (e) => {
            const g = quoteGestureRef.current;
            if (!g.id || g.mode === 'drag-left') return;
            const dx = e.clientX - g.startX;
            const dy = e.clientY - g.startY;
            if (!g.mode) {
                if (dx > 4 && dx > Math.abs(dy)) {
                    g.mode = 'swipe-right';
                } else if (Math.abs(dy) > 10 || dx < -6) {
                    g.mode = 'drag-left';
                    return;
                }
            }
            if (g.mode === 'swipe-right') {
                const clamped = Math.min(180, Math.max(0, dx));
                g.dx = clamped;
                setSwipingQuote({ id: g.id, dx: clamped });
            }
        };
        const handleWindowMouseUp = () => {
            const g = quoteGestureRef.current;
            if (!g.id) return;
            if (g.mode === 'swipe-right' && g.dx >= 55 && g.quote) {
                setQuoteToDelete(g.quote);
            }
            quoteGestureRef.current = { id: null, quote: null, startX: 0, startY: 0, mode: null, dx: 0 };
            setSwipingQuote({ id: null, dx: 0 });
        };
        const handleWindowBlur = () => {
            if (!quoteGestureRef.current.id) return;
            quoteGestureRef.current = { id: null, quote: null, startX: 0, startY: 0, mode: null, dx: 0 };
            setSwipingQuote({ id: null, dx: 0 });
        };
        window.addEventListener('mousemove', handleWindowMouseMove);
        window.addEventListener('mouseup', handleWindowMouseUp);
        window.addEventListener('blur', handleWindowBlur);
        return () => {
            window.removeEventListener('mousemove', handleWindowMouseMove);
            window.removeEventListener('mouseup', handleWindowMouseUp);
            window.removeEventListener('blur', handleWindowBlur);
        };
    }, [])

    // Calcul distantă (Haversine)
    const getDistanceKm = (lat1, lon1, lat2, lon2) => {
        if (!lat1 || !lon1 || !lat2 || !lon2) return null;
        const R = 6371;
        const dLat = (lat2 - lat1) * Math.PI / 180;
        const dLon = (lon2 - lon1) * Math.PI / 180;
        const a = Math.sin(dLat/2) * Math.sin(dLat/2) +
                Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
                Math.sin(dLon/2) * Math.sin(dLon/2);
        return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
    };

    const formatCityOnly = (address) => {
        if (!address) return '';
        const parts = address.split(',').map(p => p.trim());
        let cityWithZip = parts.length > 1 ? parts[1] : parts[0];
        let city = cityWithZip.replace(/\d+/g, '').trim();
        return city || cityWithZip;
    };

    // Feature flags
    const tenantFeatures = tenant?.features || []
    const isLongTerm = tenant?.has_long_term_sites !== false
    const isShortTerm = tenant ? tenant.has_short_term_interventions === true : true
    const hasWarehouse = tenant?.features?.includes('warehouse') || tenant?.has_warehouse === true

    const [isScreeds, setIsScreeds] = useState(() => {
        const saved = localStorage.getItem('pontaj_is_screeds_mode')
        if (saved !== null) return saved === 'true'
        return true // Make Screeds default as requested
    })

    const [weeklyOrdersCount, setWeeklyOrdersCount] = useState(0)
    const [todayOrdersCount, setTodayOrdersCount] = useState(0)
    const [tomorrowSandTons, setTomorrowSandTons] = useState(0)
    const [weekSandTons, setWeekSandTons] = useState(0)
    const [monthSandTons, setMonthSandTons] = useState(0)
    
    const calcSandKg = (wo) => {
        // REGULA: Nu recalculăm niciodată pe frontend!
        // Citim direct din valoarea salvată în DB la creare/editare.
        return parseFloat(wo.route_sand_kg) || 0;
    };
    
    useEffect(() => {
        if (!isScreeds || !allWorkOrders) return;
        const now = new Date();
        const todayStr = now.toISOString().split('T')[0];
        
        const tomorrow = new Date();
        tomorrow.setDate(tomorrow.getDate() + 1);
        const tomorrowStr = tomorrow.toISOString().split('T')[0];
        
        const startOfWeek = new Date(now);
        const dayOfWeek = now.getDay();
        startOfWeek.setDate(now.getDate() - dayOfWeek + (dayOfWeek === 0 ? -6 : 1));
        startOfWeek.setHours(0,0,0,0);
        const endOfWeek = new Date(startOfWeek);
        endOfWeek.setDate(endOfWeek.getDate() + 6);
        endOfWeek.setHours(23,59,59,999);
        
        const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
        startOfMonth.setHours(0,0,0,0);
        const endOfMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0);
        endOfMonth.setHours(23,59,59,999);
        
        let wCount = 0;
        let tCount = 0;
        let sandTomorrow = 0;
        let sandWeek = 0;
        let sandMonth = 0;
        
        allWorkOrders.forEach(wo => {
            const dateStr = wo.start_date || wo.deadline_date;
            if (!dateStr) return;
            const dStr = dateStr.split('T')[0];
            const d = new Date(dStr + 'T12:00:00');
            
            if (dStr === todayStr) tCount++;
            if (d >= startOfWeek && d <= endOfWeek) {
                wCount++;
                sandWeek += calcSandKg(wo);
            }
            if (d >= startOfMonth && d <= endOfMonth) {
                sandMonth += calcSandKg(wo);
            }
            if (dStr === tomorrowStr) {
                sandTomorrow += calcSandKg(wo);
            }
        });
        
        setWeeklyOrdersCount(wCount);
        setTodayOrdersCount(tCount);
        setTomorrowSandTons(parseFloat((sandTomorrow / 1000).toFixed(1)));
        setWeekSandTons(parseFloat((sandWeek / 1000).toFixed(1)));
        setMonthSandTons(parseFloat((sandMonth / 1000).toFixed(1)));
    }, [allWorkOrders, isScreeds]);

    // Worker detail drawer
    const [selectedWorker, setSelectedWorker] = useState(null)
    const [workerDetail, setWorkerDetail] = useState(null)
    const [detailLoading, setDetailLoading] = useState(false)
    const [activityPopup, setActivityPopup] = useState(null)

    // Global Site Filter
    const [globalSiteFilter, setGlobalSiteFilter] = useState(null)
    const [isInitialLoad, setIsInitialLoad] = useState(true)

    // Calendar Fullscreen
    const calendarWrapperRef = useRef(null)
    const [isCalendarFull, setIsCalendarFull] = useState(false)
    const lastMutationTime = useRef(0)

    useEffect(() => {
        const handleFullscreenChange = () => {
            const activeFs = document.fullscreenElement || document.webkitFullscreenElement;
            const isFull = Boolean(calendarWrapperRef.current && activeFs === calendarWrapperRef.current);
            setIsCalendarFull(isFull);
            setTimeout(() => window.dispatchEvent(new Event('resize')), 100);
        };
        document.addEventListener('fullscreenchange', handleFullscreenChange);
        return () => document.removeEventListener('fullscreenchange', handleFullscreenChange);
    }, []);

    const toggleCalendarFullscreen = async () => {
        try {
            if (!document.fullscreenElement && calendarWrapperRef.current) {
                await calendarWrapperRef.current.requestFullscreen();
            } else if (document.exitFullscreen) {
                await document.exitFullscreen();
            }
        } catch (err) {
            console.error(t('overview.fullscreen_error', 'Erreur lors de l\'activation du plein écran'), err);
        }
    };

    const [quickCreateData, setQuickCreateData] = useState(null) // { teamId, clientId, clientName, date, time }
    const [quickCreateForm, setQuickCreateForm] = useState({ title: '', address: '', latitude: '', longitude: '', clientId: '', work_type: 'new', use_vat: true })
    const [quickCreateItems, setQuickCreateItems] = useState([{ id: 1, type: 'chape', surface: '', thickness: '', has_foil: false, has_mesh: false, has_fiber: false, has_duramint: false, isolation_type: 'PUR', pur_aspiration: false, pur_niveller: false, pur_poncage: false, pur_protection: false }])
    
    useEffect(() => {
        if (!quickCreateData) {
            setQuickCreateItems([{ id: Date.now(), type: 'chape', surface: '', thickness: '', has_foil: false, has_mesh: false, has_fiber: false, has_duramint: false, isolation_type: 'PUR', pur_aspiration: false, pur_niveller: false, pur_poncage: false, pur_protection: false }]);
        }
    }, [quickCreateData]);

    const [quickEditOrder, setQuickEditOrder] = useState(null) // wo object
    const [fullscreenOrderId, setFullscreenOrderId] = useState(null)
    const [fullscreenNewOrder, setFullscreenNewOrder] = useState(null)
    const [quickEditForm, setQuickEditForm] = useState(null)
    const [quickEditSaving, setQuickEditSaving] = useState(false)
    const [quickCreateStep, setQuickCreateStep] = useState(1) // 1 = General, 2 = Resurse, 'new-client' = formular client nou
    const [quickCreateClientForm, setQuickCreateClientForm] = useState({ name: '', phone: '', email: '', type: 'fizica', identifier: '', country: 'BE', address: '', internal_notes: '', preferred_language: 'fr' })
    const [quickCreateSaving, setQuickCreateSaving] = useState(false)
    
    // Autocomplete states
    const [clientSearchQuery, setClientSearchQuery] = useState('')
    const [clientSearchResults, setClientSearchResults] = useState([])
    const [placesSearchResults, setPlacesSearchResults] = useState([])
    const [isSearchingClients, setIsSearchingClients] = useState(false)
    const [showClientDropdown, setShowClientDropdown] = useState(false)
    const [quickSimilarClients, setQuickSimilarClients] = useState([])

    const resetQuickCreateClientState = useCallback(() => {
        setQuickCreateClientForm({ name: '', phone: '', email: '', type: 'fizica', identifier: '', country: 'BE', address: '', internal_notes: '', preferred_language: 'fr' })
        setClientSearchQuery('')
        setClientSearchResults([])
        setPlacesSearchResults([])
        setShowClientDropdown(false)
        setQuickSimilarClients([])
        setKboDetails(null)
    }, [])

    useEffect(() => {
        if (quickCreateStep !== 'new-client') {
            setQuickSimilarClients([])
            return
        }
        const nameVal = (quickCreateClientForm.name || '').trim()
        const phoneVal = (quickCreateClientForm.phone || '').trim()
        const emailVal = (quickCreateClientForm.email || '').trim()
        const cuiVal = (quickCreateClientForm.identifier || '').trim()
        if (nameVal.length < 3 && phoneVal.length < 8 && !emailVal.includes('@') && cuiVal.length < 6) {
            setQuickSimilarClients([])
            return
        }
        let cancelled = false
        const timer = setTimeout(async () => {
            try {
                const params = new URLSearchParams()
                if (nameVal) params.set('name', nameVal)
                if (phoneVal) params.set('phone', phoneVal)
                if (emailVal) params.set('email', emailVal)
                if (cuiVal) params.set('cui', cuiVal)
                const res = await api.get(`/admin/clients/check-similar?${params.toString()}`)
                if (!cancelled) setQuickSimilarClients(res.data?.matches || [])
            } catch {
                if (!cancelled) setQuickSimilarClients([])
            }
        }, 320)
        return () => {
            cancelled = true
            clearTimeout(timer)
        }
    }, [quickCreateStep, quickCreateClientForm.name, quickCreateClientForm.phone, quickCreateClientForm.email, quickCreateClientForm.identifier])

    useEffect(() => {
        if (!quickCreateData) {
            resetQuickCreateClientState()
            setQuickCreateStep(1)
            setQuickCreateForm(p => ({ ...p, notes: '' }))
        }
    }, [quickCreateData, resetQuickCreateClientState])
    const [approveQuoteModal, setApproveQuoteModal] = useState(null)
    const [approveQuoteForm, setApproveQuoteForm] = useState({ date: '', time: '', discount: 0 })
    const [approveQuoteLoading, setApproveQuoteLoading] = useState(false)
    const [planningModal, setPlanningModal] = useState(null)
    const [planningForm, setPlanningForm] = useState({ date: '', time: '07:00', teamId: '' })
    const [quoteToDelete, setQuoteToDelete] = useState(null)
    const [isDeletingQuote, setIsDeletingQuote] = useState(false)

    const handleConfirmDeleteQuote = async () => {
        if (!quoteToDelete) return;
        const deletedId = quoteToDelete.id;
        setIsDeletingQuote(true);
        try {
            await api.delete(`/admin/work-orders/${deletedId}`);
            prunePlanningCaches(deletedId);
            setPendingQuotes(prev => {
                const next = prev.filter(q => String(q.id) !== String(deletedId));
                writePendingQuotesCache(next);
                return next;
            });
            setAllWorkOrders(prev => prev.filter(w => String(w.id) !== String(deletedId)));
            setRecentWorkOrders(prev => prev.filter(w => String(w.id) !== String(deletedId)));
            showToast(t('quotes.delete_success', 'Le devis a été supprimé avec succès !'), 'success');
            setQuoteToDelete(null);
            fetchWorkOrdersStats({ force: true });
        } catch (err) {
            console.error('Error deleting pending quote:', err);
            showToast(t('quotes.err_delete', 'Erreur lors de la suppression du devis.'), 'error');
        } finally {
            setIsDeletingQuote(false);
        }
    }
    const [isSendingPlanning, setIsSendingPlanning] = useState(false)

    useEffect(() => {
        if (!clientSearchQuery || clientSearchQuery.length < 2) {
            setClientSearchResults([])
            setPlacesSearchResults([])
            setShowClientDropdown(false)
            return
        }
        
        const timeout = setTimeout(async () => {
            setIsSearchingClients(true)
            try {
                // Local DB search only
                const localRes = await api.get(`/admin/clients/search?q=${encodeURIComponent(clientSearchQuery)}`).catch(() => ({ data: [] }))
                
                setClientSearchResults(localRes.data || [])
                setPlacesSearchResults([])
                setShowClientDropdown(true)
            } catch (err) {
                console.error("Client search error:", err)
            } finally {
                setIsSearchingClients(false)
            }
        }, 300)

        return () => clearTimeout(timeout)
    }, [clientSearchQuery, quickCreateClientForm.type, quickCreateClientForm.country])
    const [detectingLocation, setDetectingLocation] = useState(false)

    const [quickRouteDist, setQuickRouteDist] = useState(null)
    const [quickRouteLoading, setQuickRouteLoading] = useState(false)

    const calculatedSand = useMemo(() => {
        return quickCreateItems.filter(item => item.type === 'chape').reduce((acc, item) => {
            const s = parseFloat(item.surface) || 0
            const t = parseFloat(item.thickness) || 0
            return acc + (s * t * 16) / 1000
        }, 0)
    }, [quickCreateItems])

    useEffect(() => {
        if (quickCreateStep === 1 && quickCreateForm.latitude && quickCreateForm.longitude) {
            setQuickRouteLoading(true)
            const baseLat = 51.2372207
            const baseLon = 4.4569835
            const targetLat = parseFloat(quickCreateForm.latitude)
            const targetLon = parseFloat(quickCreateForm.longitude)
            
            fetch(`https://router.project-osrm.org/route/v1/driving/${baseLon},${baseLat};${targetLon},${targetLat}?overview=false`)
                .then(res => res.json())
                .then(data => {
                    if (data.routes && data.routes[0]) {
                        setQuickRouteDist(data.routes[0].distance / 1000)
                    } else {
                        setQuickRouteDist(null)
                    }
                })
                .catch(() => setQuickRouteDist(null))
                .finally(() => setQuickRouteLoading(false))
        } else {
            setQuickRouteDist(null)
        }
    }, [quickCreateForm.latitude, quickCreateForm.longitude, quickCreateStep])

    const [clients, setClients] = useState([])
    const [pendingQuotes, setPendingQuotes] = useState(() => readPendingQuotesCache())
    const [showPendingQuotesModal, setShowPendingQuotesModal] = useState(false)
    const [rightRailSlim, setRightRailSlim] = useState(() => {
        if (typeof window === 'undefined') return false
        try {
            const saved = localStorage.getItem('pontaj_planning_right_rail_slim_v1')
            if (saved === '1' || saved === 'true') return true
            if (saved === '0' || saved === 'false') return false
        } catch {}
        return window.innerWidth < 1600
    })
    const toggleRightRailSlim = useCallback((nextVal) => {
        setRightRailSlim(prev => {
            const resolved = typeof nextVal === 'boolean' ? nextVal : !prev
            try { localStorage.setItem('pontaj_planning_right_rail_slim_v1', resolved ? '1' : '0') } catch {}
            return resolved
        })
    }, [])
    const [mapModalData, setMapModalData] = useState(null)
    const [starredQuotes, setStarredQuotes] = useState(() => {
        try { return JSON.parse(localStorage.getItem('starred_quotes') || '[]') } catch(e) { return [] }
    })
    
    const toggleStar = (id) => {
        setStarredQuotes(prev => {
            const newStars = prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]
            localStorage.setItem('starred_quotes', JSON.stringify(newStars))
            return newStars
        })
    }

    const fetchPendingQuotes = async () => {
        try {
            const res = await api.get('/admin/work-orders?status=draft,pending,confirmed&is_quote=true&slim=true')
            // Panelul arata DOAR devisele INCA netrimise — cele cu status=planning au mers deja in calendar sau au deja o data stabilita
            const validQuotes = (res.data || []).filter(q => q.status !== 'cancelled' && q.status !== 'planning' && !q.start_date)
            
            let newlyFound = []
            if (isInitialQuotesFetch.current) {
                validQuotes.forEach(q => knownQuotesRef.current.add(String(q.id)))
                isInitialQuotesFetch.current = false
            } else {
                validQuotes.forEach(q => {
                    const qId = String(q.id)
                    if (!knownQuotesRef.current.has(qId)) {
                        knownQuotesRef.current.add(qId)
                        if (q.source_system === 'we-r' || q.source_system === 'devis_online' || q.source_system === 'partner') {
                            newlyFound.push(q)
                        }
                    }
                })
            }
            if (newlyFound.length > 0) {
                setNewQuotesAlert(prev => [...prev, ...newlyFound])
            }
            setPendingQuotes(validQuotes)
            writePendingQuotesCache(validQuotes)
        } catch (e) { console.error('fetchPendingQuotes', e) }
    }

    // Live clock — use ref to avoid re-rendering charts every second
    const nowRef = useRef(Date.now())
    const [clockTick, setClockTick] = useState(0)

    // Dark mode detection for Recharts (which uses inline styles, not Tailwind)
    const [isDark, setIsDark] = useState(() => document.documentElement.classList.contains('dark'))
    useEffect(() => {
        const obs = new MutationObserver(() => {
            setIsDark(document.documentElement.classList.contains('dark'))
        })
        obs.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
        return () => obs.disconnect()
    }, [])
    useEffect(() => {
        if (isScreeds) return
        const t = setInterval(() => {
            if (document.visibilityState !== 'visible') return
            nowRef.current = Date.now()
            setClockTick(c => c + 1)
        }, 30000)
        return () => clearInterval(t)
    }, [isScreeds])

    const getLiveHours = (w) => {
        if (w.status === 'terminat' || !w.check_in_time) return w.worked_hours || 0
        if (w.gps_lost || w.status === 'gps_pierdut') return w.worked_hours || 0
        const checkin = new Date(w.check_in_time).getTime()
        let elapsed = (nowRef.current - checkin) / 3600000
        let breakH = w.break_hours || 0
        return Math.max(0, elapsed - breakH)
    }

    const fetchBases = async () => {
        try {
            const res = await api.get('/admin/logistics/bases')
            setBases(res.data.bases || res.data || [])
        } catch (e) {
            console.error('fetchBases', e)
        }
    }

    useEffect(() => {
        const loadAll = async () => {
            // FIRE CALENDAR + PENDING QUOTES FIRST (Top Priority — eliminates empty-to-full flash in right sidebar)
            if (isShortTerm) {
                await Promise.all([fetchWorkOrdersStats(), fetchPendingQuotes()]);
            } else {
                fetchPendingQuotes();
            }
            
            // Le rulăm secvențial pe cele importante pentru a NU sufoca pool-ul de conexiuni la DB (QueuePool Overflow)
            await fetchTeams();
            await fetchClients();
            await fetchBases();
            
            // Restul (statistici mici) pot rula în paralel
            fetchActiveWorkers();
            fetchStats();
            fetchFleetAlerts();
            fetchChartData();
            fetchComplaints();
        }
        
        loadAll()

        const params = new URLSearchParams(window.location.search)
        if (params.get('quickCreate') === '1') {
            const today = new Date();
            const tomorrow = new Date(today);
            tomorrow.setDate(tomorrow.getDate() + 1);
            const pad = (n) => String(n).padStart(2, '0');
            const dateStr = tomorrow.getFullYear() + '-' + pad(tomorrow.getMonth() + 1) + '-' + pad(tomorrow.getDate());
            setQuickCreateData({ date: dateStr, time: '07:00', teamId: null })
            setQuickCreateForm({ title: '', address: '', latitude: '', longitude: '', surface: '', thickness: '', clientId: '' })
            // Remove the param so it doesn't trigger again on reload
            window.history.replaceState({}, '', '/admin')
        }

        if (refreshTimer.current) clearInterval(refreshTimer.current)
        refreshTimer.current = setInterval(() => {
            if (document.visibilityState !== 'visible') return
            fetchPendingQuotes()
            if (isShortTerm) fetchWorkOrdersStats({ backgroundTodayOnly: true })
            if (!isScreeds) {
                fetchStats(true)
                fetchActiveWorkers(true)
                fetchChartData(true)
                fetchComplaints()
            }
        }, 60000)

        return () => clearInterval(refreshTimer.current)
    }, [globalSiteFilter, isShortTerm, isScreeds])

    const fetchStats = async (isBackground = false) => {
        if (!isBackground) setStatsLoading(true)
        try {
            const url = globalSiteFilter ? `/admin/timesheets/stats?site_id=${globalSiteFilter}` : '/admin/timesheets/stats'
            const res = await api.get(url)
            const tsStats = res.data || {}
            setStats({
                total_users: tsStats.total_users || 0,
                total_sites: tsStats.total_sites || 0,
                pending: tsStats.pending || 0,
                total_hours_week: tsStats.total_hours_week || 0,
            })
        } catch (e) { console.error(e) }
        finally { setStatsLoading(false) }
    }

    const loadedMonthKeysRef = useRef((() => {
        const now = new Date()
        return new Set([`${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`])
    })())
    const activeCalendarDateRef = useRef(new Date())

    const getTodayWindowParams = () => {
        const now = new Date();
        const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 7);
        return `?start_date=${start.toISOString().split('T')[0]}&end_date=${end.toISOString().split('T')[0]}&slim=true`;
    }

    const getFastDateBounds = () => {
        const now = new Date();
        const fourteenDaysAgo = new Date(now);
        fourteenDaysAgo.setDate(now.getDate() - 14);
        const firstOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
        const start = fourteenDaysAgo < firstOfMonth ? fourteenDaysAgo : firstOfMonth;
        const end = new Date(now);
        end.setDate(now.getDate() + 35);
        return {
            startStr: start.toISOString().split('T')[0],
            endStr: end.toISOString().split('T')[0]
        };
    }

    const getFastDateParams = () => {
        const { startStr, endStr } = getFastDateBounds();
        return `?start_date=${startStr}&end_date=${endStr}&slim=true`;
    }

    const mergeWorkOrders = (prevList, incomingList, windowStart = null, windowEnd = null) => {
        const incomingMap = new Map(incomingList.map(w => [String(w.id), w]))
        const merged = []
        const seen = new Set()
        prevList.forEach(w => {
            const idStr = String(w.id)
            if (incomingMap.has(idStr)) {
                merged.push(incomingMap.get(idStr))
                seen.add(idStr)
            } else if (windowStart && windowEnd) {
                const ds = (w.start_date || w.deadline_date || '').split('T')[0]
                // Drop deleted/moved orders that were inside the refreshed window and are no longer returned
                if (!ds || ds < windowStart || ds > windowEnd) {
                    merged.push(w)
                    seen.add(idStr)
                }
            } else {
                merged.push(w)
                seen.add(idStr)
            }
        })
        incomingList.forEach(w => {
            const idStr = String(w.id)
            if (!seen.has(idStr)) {
                merged.push(w)
                seen.add(idStr)
            }
        })
        return merged
    }

    const fetchMonthWindow = useCallback(async (dateObj, force = false) => {
        if (!dateObj || isNaN(dateObj.getTime())) return
        activeCalendarDateRef.current = dateObj
        const monthKey = `${dateObj.getFullYear()}-${String(dateObj.getMonth() + 1).padStart(2, '0')}`
        if (!force && loadedMonthKeysRef.current.has(monthKey)) return
        loadedMonthKeysRef.current.add(monthKey)
        try {
            const start = new Date(dateObj.getFullYear(), dateObj.getMonth(), 1)
            start.setDate(start.getDate() - 7)
            const end = new Date(dateObj.getFullYear(), dateObj.getMonth() + 1, 0)
            end.setDate(end.getDate() + 7)
            const sd = start.toISOString().split('T')[0]
            const ed = end.toISOString().split('T')[0]
            const res = await api.get(`/admin/work-orders?start_date=${sd}&end_date=${ed}&slim=true`)
            const items = res.data?.items || res.data || []
            if (Array.isArray(items)) {
                setAllWorkOrders(prev => {
                    const next = mergeWorkOrders(prev, items, sd, ed)
                    if (typeof window !== 'undefined') window.__adminPlanningOrdersCache = next
                    return next
                })
            }
        } catch (_) {}
    }, [])

    const handleCalendarDateRangeChange = useCallback((dateObj) => {
        void fetchMonthWindow(dateObj, false)
    }, [fetchMonthWindow])

    const fetchWorkOrdersStats = async ({ backgroundTodayOnly = false, force = false } = {}) => {
        try {
            // Background polling: fetch ONLY current day + next 7 days (a few KB instead of 18 months / 2.85 MB!)
            if (backgroundTodayOnly) {
                const now = new Date()
                const startStr = new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString().split('T')[0]
                const endStr = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 7).toISOString().split('T')[0]
                const res = await api.get(`/admin/work-orders${getTodayWindowParams()}`)
                if (!force && Date.now() - lastMutationTime.current < 5000) return
                const incoming = res.data?.items || res.data || []
                if (Array.isArray(incoming)) {
                    let newlyFoundReschedules = []
                    incoming.forEach(w => {
                        if (w.reschedule_requested && !knownReschedulesRef.current.has(String(w.id))) {
                            knownReschedulesRef.current.add(String(w.id))
                            newlyFoundReschedules.push(w)
                        }
                    })
                    if (newlyFoundReschedules.length > 0) {
                        setRescheduleAlerts(prev => [...prev, ...newlyFoundReschedules])
                    }
                    setAllWorkOrders(prev => {
                        const next = mergeWorkOrders(prev, incoming, startStr, endStr)
                        if (typeof window !== 'undefined') window.__adminPlanningOrdersCache = next
                        return next
                    })
                }
                return
            }

            // Initial load / post-mutation refresh: fetch from start of current month (or -14d) to +35d.
            // Do NOT pre-mark currentMonthKey in loadedMonthKeysRef unless full month+padding was loaded via fetchMonthWindow.
            const { startStr: fastStartStr, endStr: fastEndStr } = getFastDateBounds()
            const res = await api.get(`/admin/work-orders${getFastDateParams()}`)
            
            // Daca s-a facut o mutare/editare in ultimele 5 secunde, ignoram polling-ul pentru a nu suprascrie UI-ul cu date vechi (dar NU ignoram refresh-ul explicit dupa stergere/revert)
            if (!force && Date.now() - lastMutationTime.current < 5000) {
                return;
            }
            
            const all = res.data?.items || res.data || []
            const total = res.data?.total || all.length
            const active = Array.isArray(all) ? all.filter(w => w.status === 'in_progress' || w.status === 'sent' || w.status === 'confirmed').length : 0
            const draft = Array.isArray(all) ? all.filter(w => w.status === 'draft').length : 0
            setWorkOrdersStats({ total, active, draft })
            
            if (Array.isArray(all)) {
                let newlyFoundReschedules = []
                if (isInitialReschedulesFetch.current) {
                    all.forEach(w => {
                        if (w.reschedule_requested) knownReschedulesRef.current.add(String(w.id))
                    })
                    isInitialReschedulesFetch.current = false
                } else {
                    all.forEach(w => {
                        if (w.reschedule_requested && !knownReschedulesRef.current.has(String(w.id))) {
                            knownReschedulesRef.current.add(String(w.id))
                            newlyFoundReschedules.push(w)
                        }
                    })
                }
                if (newlyFoundReschedules.length > 0) {
                    setRescheduleAlerts(prev => [...prev, ...newlyFoundReschedules])
                }

                try {
                    localStorage.setItem('pontaj_planning_fast_cache_v1', JSON.stringify(all))
                } catch (_) {}

                setAllWorkOrders(prev => {
                    const next = prev.length > 0 ? mergeWorkOrders(prev, all, fastStartStr, fastEndStr) : all
                    if (typeof window !== 'undefined') window.__adminPlanningOrdersCache = next
                    return next
                })
                setRecentWorkOrders(all.slice(0, 50))

                // If user is currently viewing another month outside the default window, keep that month fresh too
                const viewedDate = activeCalendarDateRef.current
                if (viewedDate) {
                    const nowDate = new Date()
                    const currentMonthKey = `${nowDate.getFullYear()}-${String(nowDate.getMonth() + 1).padStart(2, '0')}`
                    const viewedKey = `${viewedDate.getFullYear()}-${String(viewedDate.getMonth() + 1).padStart(2, '0')}`
                    if (viewedKey !== currentMonthKey) {
                        void fetchMonthWindow(viewedDate, true)
                    }
                }
            }
        } catch {}
    }

    const fetchTeams = async () => {
        try {
            const res = await api.get('/admin/teams/')
            const tms = res.data?.teams || res.data || []
            setTeams(tms)
            if (typeof window !== 'undefined' && Array.isArray(tms) && tms.length > 0) {
                window.__adminTeamsCache = tms
                try { localStorage.setItem('pontaj_planning_teams_cache_v1', JSON.stringify(tms)) } catch (_) {}
            }
        } catch (e) { console.error(e) }
    }

    const fetchClients = async () => {
        try {
            const res = await api.get('/admin/clients')
            setClients(Array.isArray(res.data) ? res.data : res.data?.items || [])
        } catch (e) { console.error(e) }
    }

    const handleTeamDropOnOrder = async (workOrderId, teamId) => {
        try {
            const team = teams.find(t => String(t.id) === String(teamId))
            
            // Optimistic UI Update
            setAllWorkOrders(prev => prev.map(wo => {
                if (String(wo.id) === String(workOrderId)) {
                    return {
                        ...wo,
                        assigned_team_id: teamId,
                        assigned_team_name: team?.name || wo.assigned_team_name,
                        assigned_team_color: team?.color || wo.assigned_team_color
                    }
                }
                return wo
            }))

            await api.put(`/admin/work-orders/${workOrderId}`, {
                assigned_team_id: teamId
            })
            lastMutationTime.current = Date.now();
            // Silent refresh
            fetchWorkOrdersStats()
        } catch (error) {
            console.error("Error assigning team:", error)
            showToast(t('overview.team_assign_error', 'Erreur lors de l\'affectation de l\'équipe.'), 'error');
            fetchWorkOrdersStats()
        }
    }

    const handleClientDropOnOrder = async (workOrderId, clientId) => {
        try {
            const client = clients.find(c => String(c.id) === String(clientId))
            
            // Optimistic UI Update
            setAllWorkOrders(prev => prev.map(wo => {
                if (String(wo.id) === String(workOrderId)) {
                    return {
                        ...wo,
                        client_id: clientId,
                        client_name: client?.name || wo.client_name
                    }
                }
                return wo
            }))

            await api.put(`/admin/work-orders/${workOrderId}`, {
                client_id: clientId
            })
            lastMutationTime.current = Date.now();
            // Silent refresh
            fetchWorkOrdersStats()
        } catch (error) {
            console.error("Error assigning client:", error)
            showToast(t('overview.client_assign_error', 'Erreur lors de l\'affectation du client.'), 'error');
            fetchWorkOrdersStats()
        }
    }

    const handleTeamDropOnEmpty = (date, time, teamId) => {
        setQuickCreateData({ date, time, teamId })
        setQuickCreateForm({ title: '', address: '', latitude: '', longitude: '' })
    }

    const handleDetectGPS = () => {
        setDetectingLocation(true)
        if (!navigator.geolocation) {
            showToast(t('overview.geo_not_supported', 'La géolocalisation n\'est pas supportée par le navigateur.'), 'error');
            setDetectingLocation(false);
            return;
        }

        const gpsTimeout = setTimeout(() => {
            setDetectingLocation(false);
            showToast(t('overview.geo_timeout', 'Délai dépassé. Vérifiez les paramètres de permission GPS.'), 'error');
        }, 8000);

        navigator.geolocation.getCurrentPosition(
            async pos => {
                clearTimeout(gpsTimeout);
                const lat = pos.coords.latitude.toFixed(6)
                const lon = pos.coords.longitude.toFixed(6)
                
                try {
                    const address = await reverseGeocode(lat, lon)
                    if (address) {
                        setQuickCreateForm(p => ({ ...p, address: address, latitude: lat, longitude: lon }))
                    }
                } catch (e) {
                    console.error(t('overview.geocode_error', 'Erreur de géocodage inversé :'), e)
                } finally {
                    setDetectingLocation(false)
                }
            },
            err => {
                clearTimeout(gpsTimeout);
                setDetectingLocation(false);
                showToast(t('overview.location_detect_error', 'Erreur lors de la détection de la localisation.'), 'error');
            },
            { enableHighAccuracy: true, timeout: 7000, maximumAge: 0 }
        );
    }

    const [isSearchingVies, setIsSearchingVies] = useState(false);

    const handleQuickViesSearch = async () => {
        if (!quickCreateClientForm.identifier) return;
        setIsSearchingVies(true);
        try {
            const vatClean = quickCreateClientForm.identifier.replace(/[^A-Za-z0-9]/g, '');
            let country = quickCreateClientForm.country || 'BE'; 
            let vatNum = vatClean;
            
            if (vatClean.length > 2 && isNaN(vatClean.charAt(0))) {
                country = vatClean.substring(0, 2).toUpperCase();
                vatNum = vatClean.substring(2);
            }

            const res = await api.get(`/admin/clients/vies/${country}/${vatNum}`);
            if (res.data && res.data.valid) {
                setQuickCreateClientForm(p => ({
                    ...p,
                    name: res.data.name || p.name,
                    address: res.data.address || p.address,
                    identifier: country + vatNum
                }));
            }
        } catch (error) {
            console.error('VIES Error:', error);
            showToast(t('clients.vies_error', "L'entreprise n'a pas été trouvée ou le service VIES est indisponible. Veuillez vérifier le code TVA."), 'error');
        } finally {
            setIsSearchingVies(false);
        }
    }

    const [isSearchingKbo, setIsSearchingKbo] = useState(false);
    const [kboDetails, setKboDetails] = useState(null);

    const handleQuickKboSearch = async () => {
        if (!quickCreateClientForm.identifier) return;
        setIsSearchingKbo(true);
        setKboDetails(null);
        try {
            const vatClean = quickCreateClientForm.identifier.replace(/[^A-Za-z0-9]/g, '');
            let vatNum = vatClean;
            
            if (vatClean.length > 2 && isNaN(vatClean.charAt(0))) {
                vatNum = vatClean.substring(2);
            }

            const res = await api.get(`/admin/clients/kbo/${vatNum}`);
            if (res.data && res.data.valid) {
                setQuickCreateClientForm(p => ({
                    ...p,
                    name: res.data.name || p.name,
                    address: res.data.address || p.address,
                    identifier: vatNum,
                    country: 'BE'
                }));
                
                // Add KBO Extra Details
                setKboDetails({
                    status: res.data.status,
                    is_vat_subject: res.data.is_vat_subject,
                    director: res.data.director
                });
            }
        } catch (error) {
            console.error('KBO Error:', error);
            showToast(t('clients.kbo_error', "L'entreprise n'a pas été trouvée dans KBO ou le service est indisponible. Veuillez vérifier le numéro d'entreprise."), 'error');
        } finally {
            setIsSearchingKbo(false);
        }
    }

    const handleQuickCreateClient = async () => {
        setQuickCreateSaving(true)
        try {
            const res = await api.post('/admin/clients', {
                name: quickCreateClientForm.name,
                client_type: quickCreateClientForm.type,
                cui: quickCreateClientForm.identifier,
                country: quickCreateClientForm.country,
                address: quickCreateClientForm.address || null,
                phone: quickCreateClientForm.phone || null,
                email: quickCreateClientForm.email || null,
                preferred_language: quickCreateClientForm.preferred_language || 'fr',
                internal_notes: quickCreateClientForm.internal_notes || null,
                // Also pass the director as contact_person if we have it from KBO
                contact_person: kboDetails?.director || null,
                is_active: kboDetails?.status ? (kboDetails.status.toLowerCase().includes('activ') || kboDetails.status.toLowerCase().includes('norm')) : true
            })
            // Fetch updated clients or just add to list
            const newClient = res.data
            setClients(prev => [...prev, newClient])
            
            // Auto select it and go back to step 1
            setQuickCreateForm(p => ({
                ...p,
                clientId: newClient.id,
                title: !p.title ? newClient.name : p.title,
                notes: !p.notes && quickCreateClientForm.internal_notes ? quickCreateClientForm.internal_notes : (p.notes || '')
            }))
            resetQuickCreateClientState()
            setQuickCreateStep(1)
        } catch (error) {
            console.error("Error creating client:", error)
            showToast(t('overview.client_create_error', 'Erreur lors de la création du client.'), 'error');
        } finally {
            setQuickCreateSaving(false)
        }
    }

    const handleQuickCreateSubmit = async (e, openDetails = false) => {
        if (e) e.preventDefault()
        setQuickCreateSaving(true)
        try {
            let estimatedAmount = 0;
            let isAutoCalculated = false;
            
            const firstChape = quickCreateItems.find(i => i.type === 'chape');
            if (firstChape) {
                const surface = parseFloat(firstChape.surface) || 0;
                const thickness = parseFloat(firstChape.thickness) || 0;
                if (surface > 0) {
                    const extraThickness = Math.max(0, thickness - 5);
                    const autoBase = 12.5 * surface;
                    const autoExtra = extraThickness * 1.25 * surface;
                    const autoFoil = firstChape.has_foil ? 1.2 * surface : 0;
                    const autoMesh = firstChape.has_mesh ? 2.5 * surface : 0;
                    estimatedAmount = autoBase + autoExtra + autoFoil + autoMesh;
                    isAutoCalculated = true;
                }
            }

            const res = await api.post('/admin/work-orders', {
                title: quickCreateForm.title,
                notes: quickCreateForm.notes?.trim() || null,
                site_address: quickCreateForm.address,
                site_latitude: quickCreateForm.latitude ? parseFloat(quickCreateForm.latitude) : null,
                site_longitude: quickCreateForm.longitude ? parseFloat(quickCreateForm.longitude) : null,
                start_date: quickCreateData?.date || null,
                start_time: quickCreateData?.time || null,
                assigned_team_id: quickCreateData?.teamId || null,
                client_id: quickCreateForm.clientId || null,
                work_type: quickCreateForm.work_type || 'new',
                use_vat: quickCreateForm.use_vat !== false,
                is_quote: true,
                status: quickCreateData?.date ? 'planning' : 'pending',
                volumes: quickCreateItems.filter(i => parseFloat(i.surface) > 0).map((item, idx, arr) => {
                    let chapeIndex = 1;
                    if (item.type === 'chape') {
                        chapeIndex = arr.slice(0, idx).filter(i => i.type === 'chape').length + 1;
                    }
                    return {
                        label: item.type === 'chape' ? `Șapă ${chapeIndex}` : `Isolation ${item.isolation_type}`,
                        quantity: parseFloat(item.surface) || 0,
                        unit: 'm²',
                        thickness: parseFloat(item.thickness) || 0,
                        has_foil: !!item.has_foil,
                        has_mesh: !!item.has_mesh,
                        has_fiber: !!item.has_fiber,
                        has_duramint: !!item.has_duramint,
                        pur_aspiration: !!item.pur_aspiration,
                        pur_niveller: !!item.pur_niveller,
                        pur_poncage: !!item.pur_poncage,
                        pur_protection: !!item.pur_protection
                    };
                }),
                estimated_price: estimatedAmount > 0 ? String(estimatedAmount) : null,
                is_auto_calculated: isAutoCalculated
            })
            setQuickCreateData(null)
            fetchWorkOrdersStats()
            if (openDetails && res.data && res.data.id) {
                navigate(`/admin/work-orders/${res.data.id}/edit`)
            }
        } catch (error) {
            console.error("Error quick creating work order:", error)
            showToast(
                t('common.error', 'Erreur'), 
                error?.response?.data?.detail || error?.message || t('overview.quick_create_error', 'Une erreur est survenue lors de la création rapide de la commande.'), 
                'error'
            );
        } finally {
            setQuickCreateSaving(false)
        }
    }

    const handleQuickEditSubmit = async (e) => {
        e.preventDefault()
        setQuickEditSaving(true)
        try {
            let estimatedAmount = 0;
            let isAutoCalculated = false;
            const surface = parseFloat(quickEditForm.surface) || 0;
            const thickness = parseFloat(quickEditForm.thickness) || 0;

            if (surface > 0) {
                const extraThickness = Math.max(0, thickness - 5);
                const autoBase = 12.5 * surface;
                const autoExtra = extraThickness * 1.25 * surface;
                const autoFoil = quickEditForm.has_foil ? 1.2 * surface : 0;
                const autoMesh = quickEditForm.has_mesh ? 2.5 * surface : 0;
                const fiberRate = surface <= 200 ? 2.5 : 2.0;
                const autoFiber = quickEditForm.has_fiber ? fiberRate * surface : 0;
                estimatedAmount = autoBase + autoExtra + autoFoil + autoMesh + autoFiber;
                isAutoCalculated = true;
            }

            await api.put(`/admin/work-orders/${quickEditOrder.id}`, {
                title: quickEditForm.title,
                site_address: quickEditForm.address,
                site_latitude: quickEditForm.latitude ? parseFloat(quickEditForm.latitude) : null,
                site_longitude: quickEditForm.longitude ? parseFloat(quickEditForm.longitude) : null,
                assigned_team_id: quickEditForm.teamId || null,
                client_id: quickEditForm.clientId || null,
                start_date: quickEditForm.date || undefined,
                deadline_date: quickEditForm.date || undefined,
                start_time: quickEditForm.time || undefined,
                volumes: (quickEditForm.surface || quickEditForm.thickness) ? [{
                    label: 'Chape',
                    quantity: surface,
                    unit: 'm²',
                    thickness: thickness,
                    has_foil: !!quickEditForm.has_foil,
                    has_mesh: !!quickEditForm.has_mesh,
                    has_fiber: !!quickEditForm.has_fiber,
                    has_duramint: !!quickEditForm.has_duramint
                }] : [],
                ...(estimatedAmount > 0 ? { estimated_price: String(estimatedAmount), is_auto_calculated: isAutoCalculated } : {})
            })
            setQuickEditOrder(null)
            setQuickEditForm(null)
            fetchWorkOrdersStats()
            fetchPendingQuotes()
        } catch (error) {
            console.error("Error quick editing work order:", error)
            showToast(t('overview.save_changes_error', 'Une erreur est survenue lors de l\'enregistrement des modifications.'), 'error');
        } finally {
            setQuickEditSaving(false)
        }
    }

    const handleApproveQuoteSubmit = async () => {
        if (!approveQuoteModal) return;
        setApproveQuoteLoading(true);
        try {
            const payload = {};
            if (approveQuoteForm.date) {
                payload.start_date = approveQuoteForm.date;
            }
            if (approveQuoteForm.time) {
                payload.start_time = approveQuoteForm.time;
            }
            if (approveQuoteForm.discount) {
                payload.discount = parseFloat(approveQuoteForm.discount);
            }
            
            await api.post(`/admin/work-orders/${approveQuoteModal.id}/approve`, payload);
            showToast(t('common.success', 'Succès'), t('overview.quote_approved', 'Le devis a été approuvé et notifié avec succès.'), 'success');
            setApproveQuoteModal(null);
            fetchWorkOrdersStats();
            fetchPendingQuotes();
        } catch (error) {
            console.error('Failed to approve quote:', error);
            showToast(t('common.error', 'Erreur'), t('overview.quote_approve_error', "Impossible d'approuver ce devis."), 'error');
        } finally {
            setApproveQuoteLoading(false);
        }
    };

    const handleSendQuoteToPlanning = async (e) => {
        if (e) e.preventDefault();
        if (!planningModal || !planningForm.date) {
            showToast(t('common.error', 'Erreur'), t('overview.select_date', 'Veuillez sélectionner une date !'), 'error');
            return;
        }
        setIsSendingPlanning(true);
        try {
            const woId = planningModal.id;
            const res = await api.put(`/admin/work-orders/${woId}`, {
                start_date: planningForm.date,
                start_time: planningForm.time || '07:00',
                assigned_team_id: planningForm.teamId ? String(planningForm.teamId) : null,
                status: 'planning'
            });

            const updatedWo = res.data;

            // Remove from pending quotes
            setPendingQuotes(prev => prev.filter(q => String(q.id) !== String(woId)));

            // Add or update in allWorkOrders so it immediately appears in calendar
            setAllWorkOrders(prev => {
                const exists = prev.some(w => String(w.id) === String(woId));
                if (exists) {
                    return prev.map(w => String(w.id) === String(woId) ? (updatedWo || {
                        ...w,
                        start_date: planningForm.date,
                        start_time: planningForm.time || '07:00',
                        assigned_team_id: planningForm.teamId || null,
                        status: 'planning'
                    }) : w);
                }
                return [...prev, updatedWo || {
                    ...planningModal,
                    start_date: planningForm.date,
                    start_time: planningForm.time || '07:00',
                    assigned_team_id: planningForm.teamId || null,
                    status: 'planning'
                }];
            });

            lastMutationTime.current = Date.now();
            setPlanningModal(null);
            showToast(t('common.success', 'Succès'), t('overview.quote_sent_to_planning', 'Devis planifié dans le calendrier !'), 'success');
            fetchWorkOrdersStats();
            fetchPendingQuotes();
        } catch (err) {
            console.error('Error sending quote to planning:', err);
            showToast(t('common.error', 'Erreur'), t('overview.quote_planning_error', 'Impossible de planifier ce devis.'), 'error');
        } finally {
            setIsSendingPlanning(false);
        }
    };

    const handleOrderRescheduled = async (woId, newDate, newTime, revert = false, durationDays = undefined, updatedWo = null) => {
        if (woId && updatedWo?._deleted) {
            prunePlanningCaches(woId);
            setAllWorkOrders(prev => prev.filter(wo => String(wo.id) !== String(woId)));
            setRecentWorkOrders(prev => prev.filter(wo => String(wo.id) !== String(woId)));
            setPendingQuotes(prev => {
                const next = prev.filter(q => String(q.id) !== String(woId));
                writePendingQuotesCache(next);
                return next;
            });
            fetchWorkOrdersStats({ force: true });
            fetchPendingQuotes();
            return;
        }
        if (woId) {
            const quoteInPending = pendingQuotes.find(q => String(q.id) === String(woId));
            
            if (quoteInPending) {
                // Dacă a fost tras un Devis din așteptare, îl mutăm vizual instant în calendar
                setPendingQuotes(prev => {
                    const next = prev.filter(q => String(q.id) !== String(woId));
                    writePendingQuotesCache(next);
                    return next;
                });
                setAllWorkOrders(prev => {
                    // Prevent duplicates: check if WO already exists
                    const exists = prev.some(w => String(w.id) === String(woId));
                    if (exists) {
                        return prev.map(w => {
                            if (String(w.id) === String(woId)) {
                                if (updatedWo) return updatedWo;
                                return { 
                                    ...w, 
                                    ...(newDate !== undefined ? { start_date: newDate } : {}),
                                    ...(newTime !== undefined ? { start_time: newTime } : {}),
                                    status: 'planning', 
                                    ...(durationDays !== undefined ? { duration_days: Number(durationDays) } : {}) 
                                };
                            }
                            return w;
                        });
                    }
                    if (updatedWo) return [...prev, updatedWo];
                    return [...prev, { 
                        ...quoteInPending, 
                        ...(newDate !== undefined ? { start_date: newDate } : {}),
                        ...(newTime !== undefined ? { start_time: newTime } : {}),
                        status: 'planning', 
                        ...(durationDays !== undefined ? { duration_days: Number(durationDays) } : {}) 
                    }];
                });
            } else {
                setAllWorkOrders(prev => prev.map(wo => {
                    if (String(wo.id) === String(woId)) {
                        if (updatedWo) return updatedWo;
                        return {
                            ...wo,
                            ...(newDate !== undefined ? { start_date: newDate } : {}),
                            ...(newTime !== undefined ? { start_time: newTime } : {}),
                            ...(durationDays !== undefined ? { duration_days: Number(durationDays) } : {}),
                            ...(wo.status === 'draft' ? { status: 'planning' } : {})
                        };
                    }
                    return wo;
                }));
            }
        }
        if (!revert) {
            lastMutationTime.current = Date.now();
        }
        
        if (revert || !woId) {
            fetchWorkOrdersStats({ force: true });
            fetchPendingQuotes();
        }
        // Eliminat api.get imediat pentru a preveni race-conditions in care DB-ul returneaza data veche. 
        // Se va actualiza oricum prin timer-ul de 15 secunde.
    }

    const fetchChartData = async (silent = false) => {
        if (!silent) setChartLoading(true)
        try {
            const url = globalSiteFilter ? `/admin/dashboard-stats?site_id=${globalSiteFilter}` : '/admin/dashboard-stats'
            const res = await api.get(url)
            setChartData(res.data)
        } catch (e) { console.error(e) }
        finally { setChartLoading(false) }
    }

    const fetchFleetAlerts = async () => {
        try {
            const res = await api.get('/admin/vehicles/expiring-documents')
            setFleetAlerts(res.data)
        } catch (e) { console.error(e) }
    }

    const fetchSesizariNecesar = async () => {
        try {
            const res = await api.get('/admin/material-requests/')
            const all = res.data || []
            setSesizari(all.filter(r => r.status === 'pending' || r.status === 'submitted'))
            setNecesar(all.filter(r => r.status === 'approved' || r.status === 'in_progress'))
            setLivrat(all.filter(r => r.status === 'completed' || r.status === 'delivered').slice(0, 10))
        } catch (e) { console.error('[NECESAR]', e?.response?.status, e?.message) }
    }

    const fetchComplaints = async () => {
        try {
            const res = await api.get('/admin/complaints/')
            const all = res.data || []
            setComplaints(all.filter(c => c.status === 'open' || c.status === 'in_review'))
        } catch (e) { console.error('[COMPLAINTS]', e) }
    }

    const fetchActiveWorkers = async (silent = false) => {
        try {
            if (!silent) setWorkersLoading(true)
            const url = globalSiteFilter ? `/admin/timesheets/active-workers?site_id=${globalSiteFilter}` : '/admin/timesheets/active-workers'
            const res = await api.get(url)
            setActiveWorkers(res.data.active_workers || [])
            setLastRefresh(new Date())
        } catch (e) { console.error(e) }
        finally { setWorkersLoading(false) }
    }

    const openWorkerDetail = async (worker) => {
        setSelectedWorker(worker)
        setDetailLoading(true)
        try {
            const res = await api.get(`/admin/timesheets/worker/${worker.worker_id}/history`)
            setWorkerDetail(res.data)
        } catch (e) {
            console.error('Error fetching worker detail:', e)
            setWorkerDetail(null)
        } finally {
            setDetailLoading(false)
        }
    }

    const closeWorkerDetail = () => { setSelectedWorker(null); setWorkerDetail(null) }

    const formatTime = (hours) => {
        if (!hours || hours <= 0) return '0h 00m'
        const h = Math.floor(hours)
        const m = Math.round((hours - h) * 60)
        return `${h}h ${String(m).padStart(2, '0')}m`
    }

    const COLORS = ['#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#ec4899', '#06b6d4', '#f97316']

    const isWorking = (w) => w.status === 'activ' || w.status === 'gps_pierdut' || w.status === 'outside_geofence'
    const isOnBreak = (w) => w.status === 'pauză' || w.is_on_break
    const isDone = (w) => w.status === 'terminat'

    const activeCount = activeWorkers.filter(w => isWorking(w) && !isOnBreak(w)).length
    const breakCount = activeWorkers.filter(w => isOnBreak(w)).length
    const finishedCount = activeWorkers.filter(w => isDone(w)).length
    const totalHoursToday = activeWorkers.reduce((sum, w) => sum + getLiveHours(w), 0)

    // Compute top performers
    const topPerformers = [...activeWorkers]
        .map(w => ({ ...w, live_hours: getLiveHours(w) }))
        .sort((a, b) => b.live_hours - a.live_hours)
        .slice(0, 5)

    // Site distribution — live
    const siteDistribution = {}
    activeWorkers.forEach(w => {
        const site = w.site_name || 'Necunoscut'
        if (!siteDistribution[site]) siteDistribution[site] = { name: site, total: 0, active: 0, onBreak: 0, done: 0 }
        siteDistribution[site].total++
        if (isOnBreak(w)) siteDistribution[site].onBreak++
        else if (isWorking(w)) siteDistribution[site].active++
        else siteDistribution[site].done++
    })
    const siteList = Object.values(siteDistribution)

    // Weekly comparison
    const daily = chartData.daily || []
    const thisWeekHours = daily.slice(-7).reduce((s, d) => s + (d.hours || 0), 0)
    const lastWeekDaily = daily.slice(0, Math.max(0, daily.length - 7))
    const lastWeekHours = lastWeekDaily.reduce((s, d) => s + (d.hours || 0), 0)
    const weekChange = lastWeekHours > 0 ? ((thisWeekHours - lastWeekHours) / lastWeekHours * 100) : 0

    // Workers who checked in late (after 8:30 AM)
    const lateArrivals = activeWorkers.filter(w => {
        if (!w.check_in_time) return false
        const checkin = new Date(w.check_in_time)
        return checkin.getHours() > 8 || (checkin.getHours() === 8 && checkin.getMinutes() > 30)
    })

    const tzOption = tenant?.timezone && tenant.timezone !== 'auto' ? { timeZone: tenant.timezone } : {}
    const getTzName = () => {
        if (!tenant?.timezone || tenant.timezone === 'auto') return 'Ora Locală'
        if (tenant.timezone === 'Europe/Berlin') return 'Ora Germaniei'
        if (tenant.timezone === 'Europe/Bucharest') return 'Ora României'
        return tenant.timezone
    }


    return (
        <div className="pb-3 lg:pb-4 pt-0 bg-slate-50 dark:bg-slate-950 min-h-screen">
            {/* Subtle loading bar at very top */}
            {(statsLoading || workersLoading) && (
                <div className="fixed top-0 left-0 right-0 z-[999] h-1 bg-blue-100 overflow-hidden">
                    <div className="h-full bg-blue-500 animate-[shimmer_1.5s_ease-in-out_infinite]" style={{ width: '40%', animation: 'moveRight 1.5s linear infinite', background: 'linear-gradient(90deg, #3b82f6, #6366f1)' }} />
                </div>
            )}
            
            {/* Header removed as it duplicates the top navbar title */}

            {/* KPI Row */}
            {!isScreeds && (
                <div className="grid gap-2 mb-3 grid-cols-2 md:grid-cols-3 lg:grid-cols-6">
                    {statsLoading ? (
                        Array.from({ length: 6 }).map((_, i) => (
                            <div key={i} className="h-24 rounded-xl bg-slate-200 dark:bg-slate-800 animate-pulse" />
                        ))
                    ) : (
                        <>
                            <KPICard label={t('dashboard.employees')} value={stats.total_users} icon={Users} colorTheme="blue" onClick={() => navigate('/admin/users')} />
                            {isLongTerm && (
                                <KPICard label={t('dashboard.sites')} value={stats.total_sites} icon={Building2} colorTheme="indigo" onClick={() => navigate('/admin/sites')} />
                            )}
                            {isShortTerm && (
                                <KPICard label={t('admin_overview.orders', 'Comenzi')} value={workOrdersStats.total} icon={ClipboardList} colorTheme="violet" onClick={() => navigate('/admin/work-orders')} />
                            )}
                            <KPICard label={t('dashboard.working_now')} value={activeCount} icon={Timer} colorTheme="green" pulse={activeCount > 0} onClick={() => document.getElementById('live-workers-table')?.scrollIntoView({ behavior: 'smooth' })} />
                            <KPICard label={t('dashboard.on_break')} value={breakCount} icon={Coffee} colorTheme="orange" onClick={() => document.getElementById('live-workers-table')?.scrollIntoView({ behavior: 'smooth' })} />
                            <KPICard label={t('dashboard.hours_today')} value={formatTime(totalHoursToday)} icon={Clock} colorTheme="purple" isText pulse onClick={() => document.getElementById('live-workers-table')?.scrollIntoView({ behavior: 'smooth' })} />
                            <KPICard label={t('dashboard.hours_week')} value={formatTime(stats.total_hours_week)} icon={TrendingUp} colorTheme="slate" isText onClick={() => navigate('/admin/reports')} />
                        </>
                    )}
                </div>
            )}

            {/* Calendar Timesheet and Radar - Visible only for short term interventions */}
            {isShortTerm && (
                <div 
                    ref={calendarWrapperRef}
                    className={isCalendarFull 
                        ? "w-screen h-screen bg-slate-50 dark:bg-slate-950 flex overflow-hidden gap-0 p-4 md:p-6" 
                        : rightRailSlim
                            ? "grid grid-cols-1 lg:grid-cols-[1fr_56px] gap-3 mb-3 tps-planning-split-grid tps-planning-rail-slim transition-[grid-template-columns] duration-200"
                            : "grid grid-cols-1 lg:grid-cols-[1fr_minmax(0,220px)] 2xl:grid-cols-[1fr_minmax(0,260px)] gap-3 mb-3 tps-planning-split-grid transition-[grid-template-columns] duration-200"
                    }
                >
                    <div className={isCalendarFull ? "flex-1 h-full min-w-0" : "min-w-0"}>
                        <CalendarErrorBoundary>
                            <ShortWorksCalendar 
                            isCalendarFull={isCalendarFull}
                            toggleCalendarFullscreen={toggleCalendarFullscreen}
                            workOrders={allWorkOrders} 
                            teams={teams}
                            clients={clients}
                            apiBasePath="/admin/work-orders"
                            onDateRangeChange={handleCalendarDateRangeChange}
                            onOrderRescheduled={handleOrderRescheduled} 
                            onTeamDrop={handleTeamDropOnOrder}
                            onClientDrop={handleClientDropOnOrder}
                            onOrderClick={(wo) => {
                                if (isCalendarFull) {
                                    setFullscreenOrderId(wo.id);
                                } else {
                                    navigate(`/admin/work-orders/${wo.id}`, { state: { from: '/admin/planning' } });
                                }
                            }}
                            onOrderEdit={(wo) => {
                                setQuickEditOrder(wo);
                                const v = wo.volumes?.[0] || {};
                                setQuickEditForm({
                                    title: wo.title || '',
                                    clientId: wo.client_id ? String(wo.client_id) : '',
                                    address: wo.site_address || '',
                                    latitude: wo.site_latitude || '',
                                    longitude: wo.site_longitude || '',
                                    surface: v.quantity || '',
                                    thickness: v.thickness || '',
                                    has_foil: !!v.has_foil,
                                    has_mesh: !!v.has_mesh,
                                    has_duramint: !!v.has_duramint,
                                    teamId: wo.assigned_team_id ? String(wo.assigned_team_id) : '',
                                    date: (wo.start_date || wo.deadline_date || '').split('T')[0] || '',
                                    time: (wo.start_time || '').substring(0, 5) || '08:00',
                                });
                            }}
                            onTeamDropOnEmpty={(date, time, teamId) => {
                                setQuickCreateData({ date, time, teamId, clientId: null })
                                setQuickCreateForm(p => ({ ...p, title: '', address: '', latitude: '', longitude: '', surface: '', thickness: '', clientId: '' }))
                                setQuickCreateStep(1)
                            }}
                            onClientDropOnEmpty={(date, time, clientId, clientName) => {
                                const c = clients.find(cl => String(cl.id) === String(clientId))
                                setQuickCreateData({ date, time, teamId: null, clientId })
                                setQuickCreateForm(p => ({ 
                                    ...p, 
                                    title: clientName || '', 
                                    address: '', 
                                    latitude: '', 
                                    longitude: '', 
                                    surface: '', 
                                    thickness: '',
                                    clientId: clientId || ''
                                }))
                                setQuickCreateStep(1)
                            }}
                            onEmptyCellClick={(date, time) => {
                                setQuickCreateData({ date, time, teamId: null, clientId: null })
                                setQuickCreateForm(p => ({ ...p, title: '', address: '', latitude: '', longitude: '', surface: '', thickness: '', clientId: '' }))
                                setQuickCreateStep(1)
                            }}
                        />
                        </CalendarErrorBoundary>
                    </div>
                    {!isCalendarFull && (
                    <>
                    {/* Slim Right Rail (56px) on lg+ when collapsed — frees +170-210px for Calendar */}
                    {rightRailSlim && (
                        <div
                            className="hidden lg:flex flex-col items-center gap-2 py-2 px-1.5 bg-white dark:bg-slate-900 rounded-2xl shadow-lg border border-slate-200 dark:border-slate-800 h-[calc(100dvh-104px)] min-h-[540px] select-none"
                            onDragOver={(e) => {
                                e.preventDefault();
                                if (e.dataTransfer.types.includes("type") || e.dataTransfer.types.includes("text/plain")) {
                                    e.dataTransfer.dropEffect = "move";
                                }
                            }}
                            onDrop={async (e) => {
                                e.preventDefault();
                                const type = e.dataTransfer.getData("type");
                                if (type === "workOrder") {
                                    const woId = e.dataTransfer.getData("text/plain") || e.dataTransfer.getData("id");
                                    if (woId) {
                                        try {
                                            knownQuotesRef.current.add(String(woId));
                                            setTimeout(() => {
                                                setAllWorkOrders(prev => {
                                                    const woInCalendar = prev.find(w => String(w.id) === String(woId));
                                                    if (woInCalendar) {
                                                        setPendingQuotes(pq => {
                                                            if (pq.some(q => String(q.id) === String(woId))) return pq;
                                                            const nextPq = [...pq, { ...woInCalendar, status: 'pending', scheduled_date: null }];
                                                            writePendingQuotesCache(nextPq);
                                                            return nextPq;
                                                        });
                                                        const nextOrders = prev.filter(w => String(w.id) !== String(woId));
                                                        if (typeof window !== 'undefined') window.__adminPlanningOrdersCache = nextOrders;
                                                        return nextOrders;
                                                    }
                                                    return prev;
                                                });
                                            }, 50);
                                            await api.put(`/admin/work-orders/${woId}`, {
                                                start_date: null,
                                                start_time: null,
                                                end_time: null,
                                                status: 'pending',
                                                assigned_team_id: null
                                            });
                                            lastMutationTime.current = Date.now();
                                            fetchWorkOrdersStats();
                                            fetchPendingQuotes();
                                        } catch (err) {
                                            console.error("Error unplanning order:", err);
                                            showToast(t('overview.error_unplanning', "Erreur lors de l'annulation de la planification."), 'error');
                                        }
                                    }
                                }
                            }}
                        >
                            {/* Expand Button */}
                            <button
                                type="button"
                                onClick={() => toggleRightRailSlim(false)}
                                className="w-10 h-10 rounded-xl flex items-center justify-center text-white shadow-sm hover:opacity-90 active:scale-95 transition-all shrink-0"
                                style={{ backgroundColor: tenant?.primary_color || '#2563eb' }}
                                title={t('overview.expand_side_panel', 'Agrandir le panneau (Devis & Équipes)')}
                                aria-label={t('overview.expand_side_panel', 'Agrandir le panneau (Devis & Équipes)')}
                            >
                                <ChevronLeft className="w-4 h-4" />
                            </button>

                            {/* Pending Quotes Slim Pill */}
                            <button
                                type="button"
                                onClick={() => toggleRightRailSlim(false)}
                                className="w-10 py-2.5 rounded-xl flex flex-col items-center justify-center gap-1.5 bg-slate-100/90 dark:bg-slate-800/80 hover:bg-slate-200/80 dark:hover:bg-slate-700/80 text-slate-700 dark:text-slate-200 transition-colors shrink-0 relative"
                                title={`${t('overview.pending_quotes', 'Devis en attente')} (${pendingQuotes.length})`}
                                aria-label={`${t('overview.pending_quotes', 'Devis en attente')} (${pendingQuotes.length})`}
                            >
                                <ClipboardList className="w-4 h-4 shrink-0" style={{ color: tenant?.primary_color || '#2563eb' }} />
                                <span
                                    className="px-1.5 py-0.5 rounded-full text-[10px] font-black text-white tabular-nums leading-none"
                                    style={{ backgroundColor: pendingQuotes.length > 0 ? (tenant?.primary_color || '#2563eb') : '#94a3b8' }}
                                >
                                    {pendingQuotes.length}
                                </span>
                            </button>

                            <div className="w-6 h-px bg-slate-200 dark:bg-slate-700/80 shrink-0" />

                            {/* Teams / Trucks Slim Stack — each dot is draggable directly onto the calendar! */}
                            <div className="flex-1 w-full flex flex-col items-center gap-1.5 overflow-y-auto [&::-webkit-scrollbar]:hidden py-1 min-h-0">
                                <button
                                    type="button"
                                    onClick={() => toggleRightRailSlim(false)}
                                    className="w-10 py-1.5 rounded-xl flex flex-col items-center justify-center gap-1 bg-slate-100/90 dark:bg-slate-800/80 hover:bg-slate-200/80 dark:hover:bg-slate-700/80 text-slate-700 dark:text-slate-200 transition-colors shrink-0"
                                    title={`${t('admin_overview.trucks_teams', 'Camions (Équipes)')} (${teams.length})`}
                                    aria-label={`${t('admin_overview.trucks_teams', 'Camions (Équipes)')} (${teams.length})`}
                                >
                                    <Truck className="w-4 h-4 shrink-0" style={{ color: tenant?.primary_color || '#2563eb' }} />
                                    <span className="text-[10px] font-extrabold text-slate-600 dark:text-slate-300 tabular-nums leading-none">
                                        {teams.length}
                                    </span>
                                </button>

                                {teams.slice().sort((a, b) => {
                                    const aHasPlate = a.plate_number && a.plate_number !== 'NN' ? 1 : 0;
                                    const bHasPlate = b.plate_number && b.plate_number !== 'NN' ? 1 : 0;
                                    if (bHasPlate !== aHasPlate) return bHasPlate - aHasPlate;
                                    return (a.name || '').localeCompare(b.name || '');
                                }).map(team => {
                                    const cleanTeamName = (team.name || '').replace(/^echipa\s*/i, '');
                                    const initials = cleanTeamName.slice(0, 2).toUpperCase();
                                    return (
                                        <div
                                            key={`slim-team-${team.id}`}
                                            draggable
                                            onDragStart={(e) => {
                                                e.dataTransfer.setData("type", "team");
                                                e.dataTransfer.setData("id", String(team.id));
                                                e.currentTarget.classList.add('opacity-50', 'scale-90');
                                            }}
                                            onDragEnd={(e) => {
                                                e.currentTarget.classList.remove('opacity-50', 'scale-90');
                                            }}
                                            onClick={() => toggleRightRailSlim(false)}
                                            className="w-8 h-8 rounded-full flex items-center justify-center cursor-grab active:cursor-grabbing border-2 border-white dark:border-slate-800 shadow-sm hover:scale-110 transition-transform shrink-0 text-[10px] font-black text-white"
                                            style={{ backgroundColor: team.color || '#3b82f6' }}
                                            title={`${cleanTeamName}${team.plate_number && team.plate_number !== 'NN' ? ` · ${team.plate_number}` : ''}`}
                                        >
                                            {initials}
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    )}

                    <div className={`${rightRailSlim ? 'hidden md:grid lg:hidden' : 'hidden md:grid lg:flex lg:flex-col'} grid-cols-1 md:grid-cols-2 gap-2.5 md:h-[420px] lg:h-[calc(100dvh-104px)] lg:min-h-[540px]`}>
                            {/* Panel DEVIS — draggable pe calendar si invers */}
                            <div 
                                className="bg-white dark:bg-slate-900 rounded-2xl shadow-lg border border-slate-200 dark:border-slate-800 flex-1 flex flex-col overflow-hidden min-h-0 max-h-[360px] md:max-h-[420px] lg:max-h-none"
                                onDragOver={(e) => {
                                    e.preventDefault();
                                    if (e.dataTransfer.types.includes("type") || e.dataTransfer.types.includes("text/plain")) {
                                        e.dataTransfer.dropEffect = "move";
                                    }
                                }}
                                onDrop={async (e) => {
                                    e.preventDefault();
                                    const type = e.dataTransfer.getData("type");
                                    if (type === "workOrder") {
                                        const woId = e.dataTransfer.getData("text/plain") || e.dataTransfer.getData("id");
                                        if (woId) {
                                            try {
                                                knownQuotesRef.current.add(String(woId));
                                                setTimeout(() => {
                                                    setAllWorkOrders(prev => {
                                                        const woInCalendar = prev.find(w => String(w.id) === String(woId));
                                                        if (woInCalendar) {
                                                            setPendingQuotes(pq => {
                                                                if (pq.some(q => String(q.id) === String(woId))) return pq;
                                                                const nextPq = [...pq, { ...woInCalendar, status: 'pending', scheduled_date: null }];
                                                                writePendingQuotesCache(nextPq);
                                                                return nextPq;
                                                            });
                                                            const nextOrders = prev.filter(w => String(w.id) !== String(woId));
                                                            if (typeof window !== 'undefined') window.__adminPlanningOrdersCache = nextOrders;
                                                            return nextOrders;
                                                        }
                                                        return prev;
                                                    });
                                                }, 50);

                                                await api.put(`/admin/work-orders/${woId}`, {
                                                    start_date: null,
                                                    start_time: null,
                                                    end_time: null,
                                                    status: 'pending',
                                                    assigned_team_id: null
                                                });
                                                lastMutationTime.current = Date.now();
                                                fetchWorkOrdersStats();
                                                fetchPendingQuotes();
                                            } catch (err) {
                                                console.error("Error unplanning order:", err);
                                                showToast(t('overview.error_unplanning', "Erreur lors de l'annulation de la planification."), 'error');
                                            }
                                        }
                                    }
                                }}
                            >
                                <div 
                                    className="apple-header-glass px-3 h-[48px] shrink-0 flex items-center justify-between gap-1.5 border-b border-white/20 cursor-pointer hover:opacity-95 transition-opacity" 
                                    style={{ backgroundColor: tenant?.primary_color || '#2563eb' }}
                                    onClick={() => setShowPendingQuotesModal(true)}
                                    title={t('overview.pending_quotes', 'Devis en attente')}
                                >
                                    <h3 className="font-extrabold text-white flex items-center gap-1.5 text-[11px] uppercase tracking-wider leading-none min-w-0">
                                        <ClipboardList className="w-3.5 h-3.5 text-white shrink-0" />
                                        <span className="truncate">{t('overview.pending_quotes', 'Devis en attente')}</span>
                                    </h3>
                                    <div className="flex items-center gap-1 shrink-0">
                                        <span className="px-2 py-0.5 rounded-full bg-white/20 text-white font-black text-[10px] tabular-nums leading-none">
                                            {pendingQuotes.length}
                                        </span>
                                        <button
                                            type="button"
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                toggleRightRailSlim(true);
                                            }}
                                            className="hidden lg:inline-flex items-center justify-center w-6 h-6 rounded-lg bg-white/15 hover:bg-white/30 text-white transition-colors"
                                            title={t('overview.collapse_side_panel', 'Réduire en mode compact')}
                                            aria-label={t('overview.collapse_side_panel', 'Réduire en mode compact')}
                                        >
                                            <ChevronRight className="w-3.5 h-3.5" />
                                        </button>
                                    </div>
                                </div>
                                
                                <div className="flex-1 overflow-y-auto [scrollbar-gutter:stable] p-1.5 space-y-1.5 custom-scrollbar apple-scroll-container min-h-0 bg-slate-50/50 dark:bg-slate-950/30">
                                    {pendingQuotes.length === 0 && (
                                        <p className="text-xs text-slate-400 p-4 text-center italic">{t('overview.no_pending_quotes', 'Aucun devis en attente')}</p>
                                    )}
                                    {pendingQuotes.slice().sort((a,b) => (starredQuotes.includes(b.id)?1:0) - (starredQuotes.includes(a.id)?1:0)).map(quote => {
                                        const isStarred = starredQuotes.includes(quote.id);
                                        const isWeR = quote.source_system === 'calculator_public' || quote.source_system === 'we-r';
                                        const isOnline = quote.source_system === 'devis_online';
                                        let dist = 0;
                                        let hasDist = false;
                                        if (quote.route_segments && quote.route_segments.length > 0) {
                                            dist = quote.route_segments.reduce((sum, seg) => sum + (seg.km || 0), 0) * 2;
                                            hasDist = dist > 0;
                                        }
                                        if (!hasDist && quote.route_distance_km && parseFloat(quote.route_distance_km) > 0) {
                                            dist = parseFloat(quote.route_distance_km) * 2;
                                            hasDist = true;
                                        }
                                        if (!hasDist && quote.prices?.distance_km && parseFloat(quote.prices.distance_km) > 0) {
                                            dist = parseFloat(quote.prices.distance_km) * 2;
                                            hasDist = true;
                                        }
                                        if (isNaN(dist)) dist = 0;

                                        const isSwipingThis = String(swipingQuote.id) === String(quote.id) && swipingQuote.dx > 0;

                                        return (
                                            <div
                                                key={quote.id}
                                                className="relative rounded-lg overflow-hidden select-none"
                                            >
                                                {/* Red Delete Background revealed when swiping Left -> Right */}
                                                <div
                                                    className={`absolute inset-0 rounded-lg bg-rose-600 text-white flex items-center justify-start px-3 gap-1.5 font-extrabold text-[10.5px] uppercase tracking-wider transition-opacity ${
                                                        isSwipingThis ? 'opacity-100' : 'opacity-0 pointer-events-none'
                                                    }`}
                                                >
                                                    <Trash2 className="w-3.5 h-3.5 shrink-0" />
                                                    <span>{t('common.delete', 'Supprimer')}</span>
                                                </div>

                                                <div 
                                                    draggable
                                                    onMouseDown={(e) => {
                                                        if (e.button !== 0) return;
                                                        quoteGestureRef.current = {
                                                            id: quote.id,
                                                            quote,
                                                            startX: e.clientX,
                                                            startY: e.clientY,
                                                            mode: null,
                                                            dx: 0,
                                                        };
                                                    }}
                                                    onTouchStart={(e) => {
                                                        const t0 = e.touches?.[0];
                                                        if (!t0) return;
                                                        quoteGestureRef.current = {
                                                            id: quote.id,
                                                            quote,
                                                            startX: t0.clientX,
                                                            startY: t0.clientY,
                                                            mode: null,
                                                            dx: 0,
                                                        };
                                                    }}
                                                    onTouchMove={(e) => {
                                                        const t0 = e.touches?.[0];
                                                        const g = quoteGestureRef.current;
                                                        if (!t0 || !g.id) return;
                                                        const dx = t0.clientX - g.startX;
                                                        const dy = t0.clientY - g.startY;
                                                        if (!g.mode && dx > 6 && dx > Math.abs(dy)) {
                                                            g.mode = 'swipe-right';
                                                        }
                                                        if (g.mode === 'swipe-right') {
                                                            const clamped = Math.min(180, Math.max(0, dx));
                                                            g.dx = clamped;
                                                            setSwipingQuote({ id: quote.id, dx: clamped });
                                                        }
                                                    }}
                                                    onTouchEnd={() => {
                                                        const g = quoteGestureRef.current;
                                                        if (g.id && g.mode === 'swipe-right' && g.dx >= 55) {
                                                            setQuoteToDelete(quote);
                                                        }
                                                        quoteGestureRef.current = { id: null, quote: null, startX: 0, startY: 0, mode: null, dx: 0 };
                                                        setSwipingQuote({ id: null, dx: 0 });
                                                    }}
                                                    onDragStart={(e) => {
                                                        const g = quoteGestureRef.current;
                                                        const dx = e.clientX - (g.startX || e.clientX);
                                                        const dy = e.clientY - (g.startY || e.clientY);
                                                        // If user drags from LEFT to RIGHT (dx > 2), cancel native HTML5 drag and slide to delete!
                                                        if (g.mode === 'swipe-right' || (dx > 2 && dx >= Math.abs(dy))) {
                                                            e.preventDefault();
                                                            g.id = quote.id;
                                                            g.quote = quote;
                                                            g.mode = 'swipe-right';
                                                            const clamped = Math.min(180, Math.max(0, dx));
                                                            g.dx = clamped;
                                                            setSwipingQuote({ id: quote.id, dx: clamped });
                                                            return;
                                                        }
                                                        g.mode = 'drag-left';
                                                        e.dataTransfer.setData("type", "quote")
                                                        e.dataTransfer.setData("id", String(quote.id))
                                                        e.dataTransfer.setData("name", quote.client_name || t('common.unknown_client', 'Client Inconnu'))
                                                        e.dataTransfer.setData("address", quote.site_address || '')
                                                        e.dataTransfer.setData("latitude", String(quote.site_latitude || ''))
                                                        e.dataTransfer.setData("longitude", String(quote.site_longitude || ''))
                                                        e.dataTransfer.setData("clientId", String(quote.client_id || ''))
                                                        e.currentTarget.classList.add('opacity-50', 'scale-95')
                                                    }}
                                                    onDrag={(e) => {
                                                        const g = quoteGestureRef.current;
                                                        if (e.clientX > 0 && g.startX > 0) {
                                                            const dx = e.clientX - g.startX;
                                                            if (dx > 20) {
                                                                g.dx = dx;
                                                            }
                                                        }
                                                    }}
                                                    onDragEnd={(e) => {
                                                        e.currentTarget.classList.remove('opacity-50', 'scale-95')
                                                        const g = quoteGestureRef.current;
                                                        const endDx = (e.clientX > 0 && g.startX > 0) ? (e.clientX - g.startX) : g.dx;
                                                        if (endDx >= 55 && e.dataTransfer?.dropEffect !== 'move') {
                                                            setQuoteToDelete(quote);
                                                        }
                                                        quoteGestureRef.current = { id: null, quote: null, startX: 0, startY: 0, mode: null, dx: 0 };
                                                        setSwipingQuote({ id: null, dx: 0 });
                                                    }}
                                                    onClick={() => {
                                                        // On iPad / touch devices (where double-click & HTML5 drag don't fire on tap), open quick planning modal on tap
                                                        if (typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(pointer: coarse)').matches) {
                                                            const todayStr = new Date().toISOString().split('T')[0];
                                                            const initialDate = quote.approximate_date
                                                                ? quote.approximate_date.split('T')[0]
                                                                : (quote.start_date ? quote.start_date.split('T')[0] : todayStr);
                                                            setPlanningForm({
                                                                date: initialDate,
                                                                time: (quote.start_time || '').substring(0, 5) || '07:00',
                                                                teamId: quote.assigned_team_id ? String(quote.assigned_team_id) : ''
                                                            });
                                                            setPlanningModal(quote);
                                                        }
                                                    }}
                                                    onDoubleClick={() => navigate(`/admin/work-orders/${quote.id}`)}
                                                    style={isSwipingThis ? {
                                                        transform: `translateX(${swipingQuote.dx}px)`,
                                                        transition: 'none',
                                                    } : undefined}
                                                    className={`apple-craft-card border rounded-lg px-2.5 py-1.5 cursor-grab active:cursor-grabbing relative group ${
                                                        isStarred
                                                            ? 'border-amber-300 dark:border-amber-600/70 ring-1 ring-amber-200/60 dark:ring-amber-800/40'
                                                            : 'border-slate-200/90 dark:border-slate-700/80 hover:border-blue-300 dark:hover:border-sky-600'
                                                    }`}
                                                    title={`${quote.quote_number ? `${t('quotes.number', 'Devis')}: ${quote.quote_number}\n` : ''}Client: ${quote.client_name || t('common.unknown_client', 'Client Inconnu')}\n${t('quotes.address', 'Adresse')}: ${quote.site_address || '-'}\n${t('quotes.surface_thickness', 'Surface / Épaisseur')}: ${quote.volumes?.[0]?.quantity || '?'} m² · ${quote.volumes?.[0]?.thickness || '?'} cm\n${t('quotes.requested_date', 'Date demandée')}: ${quote.approximate_date ? new Date(quote.approximate_date).toLocaleDateString('fr-FR') : '-'}\n${t('quotes.distance', 'Distance')}: ${hasDist && dist > 0 ? Math.round(dist) + ' km' : '-'}`}
                                                >
                                                    {/* ROW 1: Source dot / Star toggle + Client Name + Quote Number + Requested Date */}
                                                    <div className="flex justify-between items-start gap-1.5">
                                                        <div className="min-w-0 flex-1 flex items-start gap-1.5">
                                                            <button
                                                                type="button"
                                                                title={t('quotes.star', 'Favori')}
                                                                onClick={(e) => {
                                                                    e.stopPropagation();
                                                                    toggleStar(quote.id);
                                                                }}
                                                                className="shrink-0 flex items-center justify-center mt-0.5"
                                                            >
                                                                {isStarred ? (
                                                                    <Star className="w-3 h-3 text-amber-500 fill-current shrink-0" />
                                                                ) : (
                                                                    <span
                                                                        className={`w-2 h-2 rounded-full shrink-0 hover:scale-125 transition-transform ${
                                                                            isWeR ? 'bg-amber-500' : isOnline ? 'bg-blue-500' : 'bg-slate-400'
                                                                        }`}
                                                                        title={isWeR ? 'WE-R' : isOnline ? 'Devis en ligne' : 'Manuel'}
                                                                    />
                                                                )}
                                                            </button>
                                                            <div className="min-w-0 flex-1 flex flex-wrap items-baseline gap-x-1 gap-y-0.5">
                                                                <span className="font-extrabold text-[12.5px] text-slate-950 dark:text-slate-100 truncate leading-tight max-w-full">
                                                                    {quote.client_name || t('common.unknown_client', 'Client Inconnu')}
                                                                </span>
                                                                {quote.quote_number && (
                                                                    <span className="text-[9.5px] font-bold text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 border border-slate-200/90 dark:border-slate-700 px-1 py-[1px] rounded tabular-nums leading-none whitespace-nowrap">
                                                                        {quote.quote_number}
                                                                    </span>
                                                                )}
                                                            </div>
                                                        </div>
                                                        {quote.approximate_date && (
                                                            <button
                                                                type="button"
                                                                onClick={(e) => {
                                                                    e.stopPropagation();
                                                                    const todayStr = new Date().toISOString().split('T')[0];
                                                                    const initialDate = quote.approximate_date
                                                                        ? quote.approximate_date.split('T')[0]
                                                                        : (quote.start_date ? quote.start_date.split('T')[0] : todayStr);
                                                                    setPlanningForm({
                                                                        date: initialDate,
                                                                        time: (quote.start_time || '').substring(0, 5) || '07:00',
                                                                        teamId: quote.assigned_team_id ? String(quote.assigned_team_id) : ''
                                                                    });
                                                                    setPlanningModal(quote);
                                                                }}
                                                                title={t('overview.send_to_planning', 'Planifier dans le calendrier')}
                                                                className="inline-flex items-center gap-1 bg-rose-50 hover:bg-rose-600 dark:bg-rose-900/40 dark:hover:bg-rose-600 border border-rose-200/80 hover:border-rose-600 dark:border-rose-800/50 px-1.5 py-0.5 rounded-full text-[10.5px] font-extrabold text-rose-700 hover:text-white dark:text-rose-300 dark:hover:text-white shrink-0 tabular-nums leading-none cursor-pointer transition-all shadow-2xs"
                                                            >
                                                                <CalendarDays className="w-3 h-3 shrink-0" />
                                                                <span>{new Date(quote.approximate_date).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' }).replace(/\//g, '.')}</span>
                                                            </button>
                                                        )}
                                                    </div>
                                                    
                                                    {/* ROW 2: Location + Surface × Thickness + Distance */}
                                                    <div className="text-[11px] text-slate-700 dark:text-slate-300 mt-1 flex items-center justify-between gap-1 leading-none">
                                                        {quote.site_address ? (
                                                            <span className="flex items-center gap-0.5 min-w-0 flex-1 text-rose-600 dark:text-rose-400 font-bold text-[11.5px]">
                                                                <MapPin className="w-3 h-3 shrink-0" />
                                                                <span className="truncate">{formatCityOnly(quote.site_address)}</span>
                                                            </span>
                                                        ) : <span className="flex-1" />}
                                                        <div className="flex items-center gap-1 shrink-0 tabular-nums">
                                                            {quote.volumes?.[0]?.quantity && (
                                                                <span className="font-extrabold text-slate-800 dark:text-slate-100 bg-slate-100 dark:bg-slate-700/80 px-1.5 py-0.5 rounded text-[11px] leading-none">
                                                                    {quote.volumes[0].quantity}m²{quote.volumes[0].thickness ? `×${quote.volumes[0].thickness}cm` : ''}
                                                                </span>
                                                            )}
                                                            {hasDist && (
                                                                <span className={`font-extrabold text-[11px] min-w-[34px] text-right ${dist > 0 ? 'text-slate-600 dark:text-slate-300' : 'text-rose-600'}`}>
                                                                    {dist.toFixed(0)}km
                                                                </span>
                                                            )}
                                                        </div>
                                                    </div>
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>


                        {/* Drag and Drop Teams Module — Compact shrink-0 so all 7 teams fit with zero scroll */}
                        <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-lg border border-slate-200 dark:border-slate-800 shrink-0 flex flex-col overflow-hidden">
                            <div
                                className="apple-header-glass px-3 h-9 shrink-0 flex items-center justify-between gap-2 border-b border-white/20 cursor-pointer hover:opacity-95 transition-opacity"
                                style={{ backgroundColor: tenant?.primary_color || '#2563eb' }}
                                onClick={() => navigate('/admin/fleet')}
                                title={t('nav.fleet', 'Flotte / Camions')}
                            >
                                <h3 className="font-extrabold text-white flex items-center gap-1.5 text-[11px] uppercase tracking-wider truncate leading-none">
                                    <Truck className="w-3.5 h-3.5 text-white shrink-0" />
                                    <span className="truncate">{t('admin_overview.trucks_teams', 'Camioane (Echipe)')}</span>
                                </h3>
                                <span className="px-2 py-0.5 rounded-full bg-white/20 text-white font-black text-[10px] tabular-nums shrink-0 leading-none">
                                    {teams.length}
                                </span>
                            </div>
                            
                            <div className="p-1.5 space-y-1 bg-slate-50/50 dark:bg-slate-950/30">
                                {teams.slice().sort((a, b) => {
                                    const aHasPlate = a.plate_number && a.plate_number !== 'NN' ? 1 : 0;
                                    const bHasPlate = b.plate_number && b.plate_number !== 'NN' ? 1 : 0;
                                    if (bHasPlate !== aHasPlate) return bHasPlate - aHasPlate;
                                    return (a.name || '').localeCompare(b.name || '');
                                }).map(team => {
                                    const cleanTeamName = (team.name || '').replace(/^echipa\s*/i, '');
                                    const isCrane = cleanTeamName.toLowerCase().includes('grue');

                                    return (
                                    <div 
                                        key={team.id}
                                        draggable
                                        onDragStart={(e) => {
                                            e.dataTransfer.setData("type", "team")
                                            e.dataTransfer.setData("id", String(team.id))
                                            e.currentTarget.classList.add('opacity-50', 'border-dashed', 'scale-95')
                                        }}
                                        onDragEnd={(e) => {
                                            e.currentTarget.classList.remove('opacity-50', 'border-dashed', 'scale-95')
                                        }}
                                        className="apple-craft-card px-2.5 py-1.5 rounded-lg border border-slate-200/90 dark:border-slate-700/80 hover:border-slate-300 dark:hover:border-slate-600 cursor-grab active:cursor-grabbing flex items-center justify-between gap-2 group"
                                    >
                                        <div className="flex items-center gap-2 min-w-0 flex-1">
                                            {/* Clean internal vertical color capsule (no curved border, no dot overlapping the truck) */}
                                            <span
                                                className="w-1 h-4 rounded-full shrink-0"
                                                style={{ backgroundColor: team.color || '#3b82f6' }}
                                            />
                                            {/* Clean Monochrome Slate Apple SF-Symbol Filled Truck / Crane */}
                                            <span className="text-slate-600 dark:text-slate-300 shrink-0 flex items-center justify-center">
                                                {isCrane ? (
                                                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" className="shrink-0">
                                                        <path d="M5 11V4.5L16.5 2.5M15.5 2.8V7" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                                                        <path d="M2 12.5C2 11.67 2.67 11 3.5 11H13.5V16.5H2V12.5Z" fill="currentColor" />
                                                        <path d="M14.5 9.5H17.4C18.02 9.5 18.59 9.84 18.88 10.39L21.15 14.7C21.38 15.13 21.5 15.61 21.5 16.1V16.5H14.5V9.5Z" fill="currentColor" />
                                                        <circle cx="6.2" cy="17.8" r="2.1" fill="currentColor" />
                                                        <circle cx="17.2" cy="17.8" r="2.1" fill="currentColor" />
                                                    </svg>
                                                ) : (
                                                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" className="shrink-0">
                                                        <path d="M1.5 7.5C1.5 6.4 2.4 5.5 3.5 5.5H13.5C14.05 5.5 14.5 5.95 14.5 6.5V16.5H1.5V7.5Z" fill="currentColor" />
                                                        <path d="M15.5 9.5H18.1C18.73 9.5 19.31 9.85 19.6 10.41L21.72 14.52C21.9 14.88 22 15.27 22 15.67V16.5H15.5V9.5Z" fill="currentColor" />
                                                        <path d="M16.8 11H18.15C18.43 11 18.69 11.16 18.82 11.41L19.9 13.5H16.8V11Z" fill="white" className="dark:fill-slate-900" />
                                                        <circle cx="6.2" cy="18" r="2.2" fill="currentColor" />
                                                        <circle cx="17.8" cy="18" r="2.2" fill="currentColor" />
                                                    </svg>
                                                )}
                                            </span>
                                            <span className="font-extrabold text-[12.5px] text-slate-900 dark:text-slate-100 truncate leading-tight" title={team.name}>
                                                {cleanTeamName}
                                            </span>
                                        </div>
                                        {team.plate_number && team.plate_number !== 'NN' ? (
                                            <EuroPlate number={team.plate_number} country="B" size="xs" />
                                        ) : (
                                            <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 tabular-nums shrink-0">
                                                {team.members?.length || 1} {((team.members?.length || 1) === 1) ? t('common.member_single', 'membre') : t('common.members_short', 'membres')}
                                            </span>
                                        )}
                                    </div>
                                    );
                                })}
                            </div>
                        </div>
                    </div>
                    </>
                    )}

            {/* Activity Popup (Portal) */}
            {activityPopup && createPortal(
                <>
                    <div className="fixed inset-0 z-[100]" onClick={() => setActivityPopup(null)} />
                    <div
                        className="fixed z-[110] bg-slate-900 text-white rounded-xl shadow-2xl p-3 min-w-[240px] max-w-[320px] animate-in fade-in zoom-in-95 duration-200"
                        style={{
                            top: Math.max(10, Math.min(activityPopup.anchorRect.top - 10, window.innerHeight - 200)),
                            left: Math.max(10, Math.min(activityPopup.anchorRect.left, window.innerWidth - 260)),
                        }}
                    >
                        <div className="flex items-center justify-between mb-3 border-b border-slate-700 pb-2">
                            <h4 className="font-bold text-[10px] text-slate-400 uppercase tracking-wider flex items-center gap-1.5">
                                <Activity className="w-3.5 h-3.5 text-purple-400" />
                                {t('overview.reported_activities', 'Activités Signalées')}
                            </h4>
                            <button onClick={() => setActivityPopup(null)} className="p-1 hover:bg-slate-800 rounded-full text-slate-400 hover:text-white transition-colors">
                                <X className="w-3.5 h-3.5" />
                            </button>
                        </div>
                        <div className="space-y-2 max-h-[40vh] overflow-y-auto hide-scrollbar">
                            {activityPopup.activities.map((a, i) => (
                                <div key={i} className="flex justify-between items-center gap-4 bg-slate-800/50 rounded-xl p-2 border border-slate-700/50">
                                    <span className="font-medium text-slate-200 text-xs">{a.name}</span>
                                    <span className="font-bold text-purple-300 text-xs whitespace-nowrap">{a.quantity} <span className="text-[10px] text-slate-400 font-normal">{a.unit_type}</span></span>
                                </div>
                            ))}
                        </div>
                    </div>
                </>,
                document.body
            )}

            {/* Quick Create Modal — Apple HIG System Sheet */}
            {quickCreateData && createPortal(
                <div className="fixed inset-0 z-[99999] flex items-center justify-center p-4 bg-slate-950/45 backdrop-blur-md">
                    <div className="bg-white dark:bg-slate-900 backdrop-blur-3xl saturate-150 w-full max-w-sm rounded-[24px] shadow-[0_28px_64px_-12px_rgba(15,23,42,0.38),0_8px_24px_-4px_rgba(15,23,42,0.18),inset_0_1px_0_rgba(255,255,255,0.95)] border-[1.5px] border-slate-300/95 dark:border-slate-600/85 ring-1 ring-slate-900/10 flex flex-col max-h-[90vh] overflow-hidden" style={{ animation: 'slideInUp 0.3s ease-out' }}>
                        <div className="px-6 py-4 bg-[#F2F4F8] dark:bg-slate-800/80 border-b border-slate-200/85 dark:border-slate-700 flex items-center justify-between flex-shrink-0">
                            <h3 className="font-black text-slate-900 dark:text-white text-[16px] tracking-tight flex items-center gap-2.5">
                                <div className="w-8 h-8 rounded-full bg-blue-100/90 text-blue-600 border border-blue-200/80 flex items-center justify-center shadow-2xs">
                                    <Package className="w-4 h-4" />
                                </div>
                                {t('dashboard.quick_create.title', 'Création Rapide')}
                            </h3>
                            <button onClick={() => setQuickCreateData(null)} className="w-8 h-8 rounded-full bg-white hover:bg-slate-100 border border-slate-300/80 flex items-center justify-center text-slate-500 shadow-2xs">
                                <X className="w-4 h-4" />
                            </button>
                        </div>
                        <form onSubmit={handleQuickCreateSubmit} className="flex flex-col flex-1 min-h-0">
                        <div className="p-5 space-y-4 overflow-y-auto flex-1 min-h-0">
                            {quickCreateStep === 1 && (
                                <>
                                    <div>
                                        <div className="flex items-center justify-between mb-1">
                                            <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">{t('dashboard.quick_create.client_mandatory', 'Client *')}</label>
                                            <button type="button" onClick={() => { resetQuickCreateClientState(); setQuickCreateStep('new-client'); }} className="flex items-center gap-1 text-xs font-bold text-blue-600 hover:text-blue-700 bg-blue-50 hover:bg-blue-100 px-2 py-1 rounded-full transition-colors">
                                                <Plus className="w-3 h-3" /> {t('dashboard.quick_create.new_client', 'Nouveau Client')}
                                            </button>
                                        </div>
                                        <SearchableSelect
                                            value={quickCreateForm.clientId || ""}
                                            onChange={val => {
                                                const c = clients.find(cl => String(cl.id) === String(val))
                                                setQuickCreateForm(p => ({
                                                    ...p,
                                                    clientId: val,
                                                    title: c && !p.title ? c.name : p.title
                                                }))
                                            }}
                                            options={clients.map(c => ({ value: String(c.id), label: c.name }))}
                                            placeholder={t('dashboard.quick_create.choose_client', '-- Choisir un client --')}
                                            buttonClassName="rounded-xl h-11 text-sm font-semibold"
                                        />
                                    </div>
                                    
                                    {(() => {
                                        const selectedClient = clients.find(cl => String(cl.id) === String(quickCreateForm.clientId));
                                        if (selectedClient && selectedClient.client_type === 'fizica') {
                                            return (
                                                <div className="mt-3">
                                                    <div className="flex items-center justify-between mb-2">
                                                        <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">{t('dashboard.quick_create.work_type', 'Type de Travail')}</label>
                                                    </div>
                                                    <div className="flex gap-2">
                                                        <label className={`flex-1 flex items-center justify-center gap-2 p-2 border rounded-xl cursor-pointer transition-colors ${quickCreateForm.work_type === 'new' ? 'bg-blue-50 border-blue-500 text-blue-700 font-bold' : 'bg-slate-50 border-slate-200 text-slate-600'}`}>
                                                            <input type="radio" className="hidden" checked={quickCreateForm.work_type === 'new'} onChange={() => setQuickCreateForm(p => ({...p, work_type: 'new'}))} /> 
                                                            <span className="text-xs">{t('dashboard.quick_create.work_new', 'Nouvelle (< 10 ans)')}</span>
                                                        </label>
                                                        <label className={`flex-1 flex items-center justify-center gap-2 p-2 border rounded-xl cursor-pointer transition-colors ${quickCreateForm.work_type === 'repair' ? 'bg-blue-50 border-blue-500 text-blue-700 font-bold' : 'bg-slate-50 border-slate-200 text-slate-600'}`}>
                                                            <input type="radio" className="hidden" checked={quickCreateForm.work_type === 'repair'} onChange={() => setQuickCreateForm(p => ({...p, work_type: 'repair'}))} /> 
                                                            <span className="text-xs">{t('dashboard.quick_create.work_repair', 'Rénovation (> 10 ans)')}</span>
                                                        </label>
                                                    </div>
                                                </div>
                                            );
                                        }
                                        return null;
                                    })()}

                                    <div>
                                        <div className="flex items-center justify-between mb-1">
                                            <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">{t('dashboard.quick_create.address_optional', 'Adresse / Localité (Optionnel)')}</label>
                                            <button
                                                type="button"
                                                onClick={handleDetectGPS}
                                                disabled={detectingLocation}
                                                className="flex items-center gap-1.5 px-3 h-7 rounded-full bg-blue-50 hover:bg-blue-100 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400 text-xs font-bold transition-colors border border-blue-200 dark:border-blue-800 disabled:opacity-60"
                                            >
                                                {detectingLocation ? <Loader2 className="w-3 h-3 animate-spin" /> : <MapPin className="w-3 h-3" />}
                                                {t('dashboard.quick_create.gps_auto', 'GPS Automatique')}
                                            </button>
                                        </div>
                                        <AddressAutocomplete 
                                            value={quickCreateForm.address}
                                            onChange={(addr, lat, lon) => {
                                                setQuickCreateForm(p => ({ 
                                                    ...p, 
                                                    address: addr,
                                                    ...(lat && lon ? { latitude: lat, longitude: lon } : {})
                                                }))
                                            }}
                                            className="w-full h-11 px-3 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl text-sm font-semibold outline-none focus:ring-2 focus:ring-blue-500"
                                        />
                                        <div className="text-[10px] font-bold text-slate-500 dark:text-slate-400 mt-1 pl-1">
                                            {t('dashboard.quick_create.base_dist', 'Distance Base :')} {quickRouteDist ? (
                                                <span className="text-amber-600 dark:text-amber-500">{Math.round(quickRouteDist)} km ({t('common.one_way', 'Dus')}) • {Math.round(quickRouteDist * 2)} km ({t('common.total', 'Total')})</span>
                                            ) : quickRouteLoading ? (
                                                <span className="inline-flex items-center gap-1 text-slate-400"><Loader2 className="w-3 h-3 animate-spin" /> {t('common.calculating', 'se calculează...')}</span>
                                            ) : (
                                                <span className="opacity-60">- {t('dashboard.quick_create.choose_address', '(Choisissez l\'adresse)')}</span>
                                            )}
                                        </div>
                                    </div>
                                    <div className="flex items-center justify-between mt-4 mb-2">
                                        <h3 className="text-sm font-bold text-slate-800 dark:text-slate-200">Suprafețe și Izolații</h3>
                                    </div>
                                    <div className="space-y-3">
                                        {quickCreateItems.map((item, index) => (
                                            <div key={item.id} className={`relative p-3 rounded-xl border ${item.type === 'chape' ? 'bg-slate-50 border-slate-200 dark:bg-slate-800 dark:border-slate-700' : 'bg-emerald-50 border-emerald-200 dark:bg-emerald-900/20 dark:border-emerald-800'}`}>
                                                <div className="flex items-center justify-between mb-3">
                                                    <div className="flex items-center gap-2">
                                                        {item.type === 'chape' ? (
                                                            <Layers className="w-5 h-5 text-slate-500" strokeWidth={2.5} />
                                                        ) : item.isolation_type === 'PUR' ? (
                                                            <Wind className="w-5 h-5 text-indigo-500" strokeWidth={2.5} />
                                                        ) : (
                                                            <Thermometer className="w-5 h-5 text-emerald-500" strokeWidth={2.5} />
                                                        )}
                                                        <span className={`font-bold text-sm ${item.type === 'chape' ? 'text-slate-700 dark:text-slate-300' : item.isolation_type === 'PUR' ? 'text-indigo-800 dark:text-indigo-300' : 'text-emerald-800 dark:text-emerald-300'}`}>
                                                            {item.type === 'chape' ? `Șapă ${quickCreateItems.slice(0, index).filter(i => i.type === 'chape').length + 1}` : `Izolare ${item.isolation_type}`}
                                                        </span>
                                                    </div>
                                                    {quickCreateItems.length > 1 && (
                                                        <button type="button" onClick={() => setQuickCreateItems(p => p.filter(i => i.id !== item.id))} className="text-red-400 hover:text-red-600 p-1 bg-white dark:bg-slate-900 rounded-md shadow-sm border border-slate-100 dark:border-slate-800">
                                                            <Trash2 className="w-4 h-4" />
                                                        </button>
                                                    )}
                                                </div>
                                                
                                                {item.type === 'isolation' && (
                                                    <div className="mb-4">
                                                        <label className="block text-[10px] font-bold text-slate-500 dark:text-slate-400 mb-2 uppercase tracking-wider">{t('work_order_detail.isolation_type', "Type d'isolation")}</label>
                                                        <div className="grid grid-cols-2 gap-3">
                                                            <button
                                                                type="button"
                                                                onClick={() => {
                                                                    const newItems = [...quickCreateItems];
                                                                    newItems[index].isolation_type = 'PUR';
                                                                    setQuickCreateItems(newItems);
                                                                }}
                                                                className={`flex flex-col items-center justify-center p-3 rounded-xl border-2 transition-all ${
                                                                    item.isolation_type === 'PUR'
                                                                        ? 'border-indigo-500 bg-indigo-50 dark:bg-indigo-900/20 text-indigo-700 dark:text-indigo-300'
                                                                        : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-500 hover:border-indigo-200 hover:bg-indigo-50/50'
                                                                }`}
                                                            >
                                                                <Wind className="w-5 h-5 mb-1" strokeWidth={2.5} />
                                                                <span className="font-bold text-sm">PUR</span>
                                                            </button>
                                                            
                                                            <button
                                                                type="button"
                                                                onClick={() => {
                                                                    const newItems = [...quickCreateItems];
                                                                    newItems[index].isolation_type = 'EPS';
                                                                    setQuickCreateItems(newItems);
                                                                }}
                                                                className={`flex flex-col items-center justify-center p-3 rounded-xl border-2 transition-all ${
                                                                    item.isolation_type === 'EPS'
                                                                        ? 'border-emerald-500 bg-emerald-50 dark:bg-emerald-900/20 text-emerald-700 dark:text-emerald-300'
                                                                        : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-500 hover:border-emerald-200 hover:bg-emerald-50/50'
                                                                }`}
                                                            >
                                                                <Thermometer className="w-5 h-5 mb-1" strokeWidth={2.5} />
                                                                <span className="font-bold text-sm">EPS</span>
                                                            </button>
                                                        </div>
                                                    </div>
                                                )}

                                                <div className="grid grid-cols-2 gap-3 mb-3">
                                                    <div>
                                                        <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">Suprafață (m²)</label>
                                                        <input 
                                                            type="number" min="0" step="any"
                                                            value={item.surface}
                                                            onChange={e => {
                                                                const newItems = [...quickCreateItems];
                                                                newItems[index].surface = e.target.value;
                                                                setQuickCreateItems(newItems);
                                                            }}
                                                            className="w-full h-10 px-3 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg text-sm font-semibold outline-none focus:ring-2 focus:ring-blue-500"
                                                        />
                                                    </div>
                                                    <div>
                                                        <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">Grosime (cm)</label>
                                                        <input 
                                                            type="number" min="0" step="any"
                                                            value={item.thickness}
                                                            onChange={e => {
                                                                const newItems = [...quickCreateItems];
                                                                newItems[index].thickness = e.target.value;
                                                                setQuickCreateItems(newItems);
                                                            }}
                                                            className="w-full h-10 px-3 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg text-sm font-semibold outline-none focus:ring-2 focus:ring-blue-500"
                                                        />
                                                    </div>
                                                </div>

                                                {item.type === 'chape' && (
                                                    <div className="flex flex-wrap gap-x-4 gap-y-2 mt-1">
                                                        {['foil', 'mesh', 'fiber', 'duramint'].map(bifa => (
                                                            <label key={bifa} className="flex items-center gap-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer">
                                                                <input 
                                                                    type="checkbox" 
                                                                    checked={!!item[`has_${bifa}`]}
                                                                    onChange={e => {
                                                                        const newItems = [...quickCreateItems];
                                                                        newItems[index][`has_${bifa}`] = e.target.checked;
                                                                        setQuickCreateItems(newItems);
                                                                    }}
                                                                    className="rounded border-slate-300 text-blue-600 focus:ring-blue-500 w-3.5 h-3.5"
                                                                />
                                                                <span className="capitalize">{bifa === 'mesh' ? 'Plasă' : bifa === 'foil' ? 'Folie' : bifa === 'fiber' ? 'Fibră' : 'Duramint'}</span>
                                                            </label>
                                                        ))}
                                                    </div>
                                                )}

                                                {item.type === 'isolation' && item.isolation_type === 'PUR' && (
                                                    <div className="flex flex-wrap gap-x-4 gap-y-2 mt-1">
                                                        {['aspiration', 'niveller', 'poncage', 'protection'].map(opt => (
                                                            <label key={opt} className="flex items-center gap-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer">
                                                                <input 
                                                                    type="checkbox" 
                                                                    checked={!!item[`pur_${opt}`]}
                                                                    onChange={e => {
                                                                        const newItems = [...quickCreateItems];
                                                                        newItems[index][`pur_${opt}`] = e.target.checked;
                                                                        setQuickCreateItems(newItems);
                                                                    }}
                                                                    className="rounded border-emerald-300 text-emerald-600 focus:ring-emerald-500 w-3.5 h-3.5"
                                                                />
                                                                <span className="capitalize">{opt === 'aspiration' ? 'Aspirare' : opt === 'niveller' ? 'Nivelare Laser' : opt === 'poncage' ? 'Șlefuire' : 'Protecție (>1m)'}</span>
                                                            </label>
                                                        ))}
                                                    </div>
                                                )}
                                            </div>
                                        ))}
                                    </div>
                                    
                                    <div className="mt-2 text-right">
                                        <div className="text-[10px] font-bold text-slate-500 dark:text-slate-400">
                                            {t('dashboard.quick_create.sand_estimated', 'Sable estimé :')} {calculatedSand > 0 ? (
                                                <span className="text-blue-600 dark:text-blue-500">{Math.round(calculatedSand)} {t('common.tons', 'Tonnes')}</span>
                                            ) : (
                                                <span className="opacity-60">-</span>
                                            )}
                                        </div>
                                    </div>

                                    <div className="mt-4 mb-2 flex gap-2">
                                        <button 
                                            type="button" 
                                            onClick={() => setQuickCreateItems([...quickCreateItems, { id: Date.now(), type: 'chape', surface: '', thickness: '', has_foil: false, has_mesh: false, has_fiber: false, has_duramint: false, isolation_type: 'PUR', pur_aspiration: false, pur_niveller: false, pur_poncage: false, pur_protection: false }])}
                                            className="flex-1 py-2.5 bg-blue-50 hover:bg-blue-100 dark:bg-blue-900/20 dark:hover:bg-blue-900/40 text-blue-600 dark:text-blue-400 rounded-xl text-sm font-bold flex items-center justify-center gap-2 transition-colors border border-blue-100 dark:border-blue-900/50"
                                        >
                                            <Plus className="w-4 h-4" /> Adaugă Șapă
                                        </button>
                                        <button 
                                            type="button" 
                                            onClick={() => setQuickCreateItems([...quickCreateItems, { id: Date.now(), type: 'isolation', surface: '', thickness: '', has_foil: false, has_mesh: false, has_fiber: false, has_duramint: false, isolation_type: 'PUR', pur_aspiration: false, pur_niveller: false, pur_poncage: false, pur_protection: false }])}
                                            className="flex-1 py-2.5 bg-emerald-50 hover:bg-emerald-100 dark:bg-emerald-900/20 dark:hover:bg-emerald-900/40 text-emerald-600 dark:text-emerald-400 rounded-xl text-sm font-bold flex items-center justify-center gap-2 transition-colors border border-emerald-100 dark:border-emerald-900/50"
                                        >
                                            <Plus className="w-4 h-4" /> Adaugă Izolare
                                        </button>
                                    </div>
                                    <div>
                                        <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">{t('dashboard.quick_create.allocated_team', 'Équipe Allouée')}</label>
                                        <SearchableSelect
                                            value={quickCreateData.teamId || ''}
                                            onChange={val => setQuickCreateData(p => ({...p, teamId: val}))}
                                            options={teams.map(t => ({ value: String(t.id), label: t.name }))}
                                            placeholder={t('dashboard.quick_create.no_team', '-- Sans équipe (Brouillon) --')}
                                            buttonClassName="rounded-xl h-11 text-sm font-semibold"
                                            menuPosition="top"
                                        />
                                    </div>
                                    <div>
                                        <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                                            {t('dashboard.quick_create.client_language', 'Langue du client')}
                                        </label>
                                        <div className="grid grid-cols-3 gap-2">
                                            {[
                                                { code: 'fr', label: 'FR · Français' },
                                                { code: 'nl', label: 'NL · Nederlands' },
                                                { code: 'en', label: 'EN · English' },
                                            ].map(lang => (
                                                <button
                                                    key={lang.code}
                                                    type="button"
                                                    onClick={() => setQuickCreateClientForm(p => ({ ...p, preferred_language: lang.code }))}
                                                    className={`h-10 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
                                                        (quickCreateClientForm.preferred_language || 'fr') === lang.code
                                                            ? 'bg-[color:var(--tenant-bg)] text-[color:var(--tenant-accent-fg,#FFFFFF)] border-transparent shadow-xs'
                                                            : 'bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800'
                                                    }`}
                                                >
                                                    {lang.label}
                                                </button>
                                            ))}
                                        </div>
                                    </div>
                                    <div>
                                        <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                                            {t('dashboard.quick_create.reference_note', 'Référence / Ancien devis / Surnom (Optionnel)')}
                                        </label>
                                        <input
                                            type="text"
                                            value={quickCreateForm.notes || ''}
                                            onChange={e => setQuickCreateForm(p => ({ ...p, notes: e.target.value }))}
                                            placeholder={t('dashboard.quick_create.reference_note_placeholder', 'Ex: Ancien devis #1671, surnom, note interne...')}
                                            className="w-full h-11 px-3 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl text-sm font-medium outline-none focus:ring-2 focus:ring-blue-500"
                                        />
                                    </div>
                                </>
                            )}

                            {quickCreateStep === 'new-client' && (
                                <>
                                    <div className="flex items-center gap-2 mb-2">
                                        <button type="button" onClick={() => { resetQuickCreateClientState(); setQuickCreateStep(1); }} className="p-1 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-full text-slate-500"><ArrowLeft className="w-4 h-4"/></button>
                                        <span className="text-sm font-bold text-slate-800 dark:text-slate-200">{t('dashboard.quick_create.add_new_client', 'Ajouter un Nouveau Client')}</span>
                                    </div>
                                    <div>
                                        <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">{t('dashboard.quick_create.client_type', 'Type de Client')}</label>
                                        <div className="flex gap-2">
                                            <label className={`flex-1 flex items-center justify-center gap-2 p-2 border rounded-full cursor-pointer transition-colors ${quickCreateClientForm.type === 'fizica' ? 'bg-blue-50 border-blue-500 text-blue-700 font-bold' : 'bg-slate-50 border-slate-200 text-slate-600'}`}>
                                                <input type="radio" className="hidden" checked={quickCreateClientForm.type === 'fizica'} onChange={() => setQuickCreateClientForm(p => ({...p, type: 'fizica'}))} /> {t('dashboard.quick_create.individual', 'Particulier')}
                                            </label>
                                            <label className={`flex-1 flex items-center justify-center gap-2 p-2 border rounded-full cursor-pointer transition-colors ${quickCreateClientForm.type === 'juridica' ? 'bg-blue-50 border-blue-500 text-blue-700 font-bold' : 'bg-slate-50 border-slate-200 text-slate-600'}`}>
                                                <input type="radio" className="hidden" checked={quickCreateClientForm.type === 'juridica'} onChange={() => setQuickCreateClientForm(p => ({...p, type: 'juridica'}))} /> {t('dashboard.quick_create.legal_entity', 'Entreprise')}
                                            </label>
                                        </div>
                                    </div>
                                    <div className="relative z-50">
                                        <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">{t('dashboard.quick_create.client_name', 'Nom du Client *')}</label>
                                        <input 
                                            type="text" 
                                            autoFocus 
                                            required 
                                            value={quickCreateClientForm.name} 
                                            onChange={e => {
                                                const val = e.target.value;
                                                setClientSearchQuery(val);
                                                setQuickCreateClientForm(p => ({...p, name: val}));
                                                if (val.length < 2) {
                                                    setShowClientDropdown(false);
                                                }
                                            }}
                                            onFocus={() => {
                                                if (clientSearchResults.length > 0) setShowClientDropdown(true);
                                            }}
                                            onBlur={() => {
                                                setTimeout(() => setShowClientDropdown(false), 180);
                                            }}
                                            className="w-full h-11 px-3 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl text-sm font-semibold outline-none focus:ring-2 focus:ring-blue-500" 
                                            placeholder={t('dashboard.quick_create.client_name_placeholder', 'Ex: Jean Dupont / Entreprise SARL')} 
                                        />
                                        {isSearchingClients && (
                                            <div className="absolute right-3 top-[34px]">
                                                <Loader2 className="w-4 h-4 animate-spin text-slate-400" />
                                            </div>
                                        )}
                                        
                                        {showClientDropdown && (clientSearchResults.length > 0) && (
                                            <div className="absolute top-full left-0 right-0 mt-1 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl shadow-lg max-h-64 overflow-y-auto z-50">
                                                <div className="p-2 bg-slate-50 dark:bg-slate-800/50 border-b border-slate-200 dark:border-slate-800 font-bold text-[10px] uppercase text-slate-500">
                                                    {t('clients.from_database', 'Depuis la Base de Données')}
                                                </div>
                                                {clientSearchResults.map(client => (
                                                    <div 
                                                        key={client.id}
                                                        className="px-3 py-2 border-b border-slate-100 dark:border-slate-800/50 hover:bg-blue-50 dark:hover:bg-slate-800 cursor-pointer flex items-center justify-between gap-2"
                                                        onMouseDown={(e) => {
                                                            e.preventDefault();
                                                            if (!clients.some(c => c.id === client.id)) {
                                                                setClients(prev => [...prev, client]);
                                                            }
                                                            setQuickCreateForm(p => ({
                                                                ...p,
                                                                clientId: client.id,
                                                                title: !p.title ? client.name : p.title,
                                                            }));
                                                            resetQuickCreateClientState();
                                                            setQuickCreateStep(1);
                                                        }}
                                                    >
                                                        <div className="min-w-0">
                                                            <div className="font-semibold text-sm text-slate-800 dark:text-slate-200 truncate">{client.name}</div>
                                                            <div className="text-[10px] text-slate-500 flex gap-2">
                                                                {client.cui && <span>{client.country || 'BE'} {client.cui}</span>}
                                                                {client.address && <span className="truncate">{client.address}</span>}
                                                            </div>
                                                        </div>
                                                        <span className="px-2 py-0.5 rounded-full bg-blue-100 text-blue-700 text-[10px] font-bold whitespace-nowrap shrink-0">
                                                            {t('clients.use_existing_short', 'Utiliser')}
                                                        </span>
                                                    </div>
                                                ))}
                                            </div>
                                        )}
                                    </div>
                                    {quickSimilarClients.length > 0 && (
                                        <div className="p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-300/80 dark:border-amber-700/60 space-y-1.5">
                                            <div className="text-[11px] font-extrabold text-amber-800 dark:text-amber-300">
                                                {t('clients.similar_warning_title', 'Client(s) similaire(s) déjà existant(s) dans la base :')}
                                            </div>
                                            {quickSimilarClients.slice(0, 3).map(match => (
                                                <div key={match.id} className="flex items-center justify-between gap-2 bg-white/90 dark:bg-slate-900/80 px-2.5 py-1.5 rounded-lg border border-amber-200/80 dark:border-amber-800/50">
                                                    <div className="min-w-0">
                                                        <div className="text-xs font-bold text-slate-900 dark:text-white truncate">
                                                            {match.name}
                                                            <span className="ml-1.5 font-normal text-slate-500">({match.work_orders_count} {t('clients.merge_orders_short', 'devis')})</span>
                                                        </div>
                                                        <div className="text-[10px] text-slate-500 truncate">
                                                            {[match.cui, match.phone, match.email].filter(Boolean).join(' · ') || t('clients.merge_no_contact', 'Sans contact')}
                                                        </div>
                                                    </div>
                                                    <button
                                                        type="button"
                                                        onClick={() => {
                                                            if (!clients.some(c => c.id === match.id)) {
                                                                setClients(prev => [...prev, match]);
                                                            }
                                                            setQuickCreateForm(p => ({
                                                                ...p,
                                                                clientId: match.id,
                                                                title: !p.title ? match.name : p.title,
                                                            }));
                                                            resetQuickCreateClientState();
                                                            setQuickCreateStep(1);
                                                        }}
                                                        className="px-2.5 py-1 rounded-full bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-bold whitespace-nowrap cursor-pointer shrink-0"
                                                    >
                                                        {t('clients.use_existing_short', 'Utiliser')}
                                                    </button>
                                                </div>
                                            ))}
                                        </div>
                                    )}
                                    <div>
                                        <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">{quickCreateClientForm.type === 'fizica' ? t('dashboard.quick_create.cnp', 'NISS (Optionnel)') : t('dashboard.quick_create.cui', 'N° TVA (Optionnel)')}</label>
                                        <div className="flex gap-2">
                                            {quickCreateClientForm.type === 'juridica' && (
                                                <select 
                                                    value={quickCreateClientForm.country} 
                                                    onChange={e => setQuickCreateClientForm(p => ({...p, country: e.target.value}))} 
                                                    className="w-24 h-11 px-3 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl text-sm font-semibold outline-none focus:ring-2 focus:ring-blue-500"
                                                    title={t('dashboard.quick_create.country', 'Pays')}
                                                >
                                                    <option value="BE">BE</option>
                                                    <option value="RO">RO</option>
                                                    <option value="FR">FR</option>
                                                    <option value="NL">NL</option>
                                                    <option value="DE">DE</option>
                                                    <option value="IT">IT</option>
                                                    <option value="ES">ES</option>
                                                    <option value="GB">GB</option>
                                                    <option value="LU">LU</option>
                                                    <option value="AT">AT</option>
                                                    <option value="PL">PL</option>
                                                    <option value="CZ">CZ</option>
                                                    <option value="SK">SK</option>
                                                    <option value="HU">HU</option>
                                                    <option value="BG">BG</option>
                                                    <option value="HR">HR</option>
                                                    <option value="DK">DK</option>
                                                    <option value="FI">FI</option>
                                                    <option value="SE">SE</option>
                                                    <option value="PT">PT</option>
                                                    <option value="IE">IE</option>
                                                    <option value="GR">GR</option>
                                                </select>
                                            )}
                                            <div className="relative flex-1 flex items-center">
                                            <input 
                                                type="text" 
                                                value={quickCreateClientForm.identifier} 
                                                onChange={e => setQuickCreateClientForm(p => ({...p, identifier: e.target.value}))} 
                                                onKeyDown={e => {
                                                    if (e.key === 'Enter' && quickCreateClientForm.type === 'juridica') {
                                                        e.preventDefault();
                                                        if (quickCreateClientForm.country === 'BE') handleQuickKboSearch();
                                                        else handleQuickViesSearch();
                                                    }
                                                }}
                                                className="w-full h-11 pl-3 pr-20 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl text-sm font-semibold outline-none focus:ring-2 focus:ring-blue-500" 
                                            />
                                            {quickCreateClientForm.type === 'juridica' && (
                                                <div className="absolute right-1 top-1 bottom-1 flex gap-1 items-center">
                                                    <button 
                                                        type="button"
                                                        onClick={handleQuickViesSearch}
                                                        disabled={isSearchingVies || !quickCreateClientForm.identifier}
                                                        className="w-9 h-9 flex items-center justify-center rounded-lg bg-slate-200/50 dark:bg-slate-800 text-slate-500 hover:text-blue-600 hover:bg-blue-50 transition-colors disabled:opacity-50"
                                                        title={t('overview.search_vies', 'Rechercher l\'entreprise dans VIES')}
                                                    >
                                                        {isSearchingVies ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
                                                    </button>
                                                    {quickCreateClientForm.country === 'BE' && (
                                                        <button 
                                                            type="button"
                                                            onClick={handleQuickKboSearch}
                                                            disabled={isSearchingKbo || !quickCreateClientForm.identifier}
                                                            className="w-9 h-9 flex items-center justify-center rounded-lg bg-amber-50 text-amber-600 hover:text-amber-700 hover:bg-amber-100 transition-colors disabled:opacity-50 font-bold text-[10px]"
                                                            title={t('overview.search_kbo', 'Rechercher dans KBO (Belgique)')}
                                                        >
                                                            {isSearchingKbo ? <Loader2 className="w-4 h-4 animate-spin" /> : "KBO"}
                                                        </button>
                                                    )}
                                                </div>
                                            )}
                                            </div>
                                        </div>
                                    </div>
                                    {quickCreateClientForm.type === 'juridica' && (
                                        <div className="space-y-3">
                                            <div>
                                                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">{t('clients.address', 'Adresse du Siège')}</label>
                                                <input 
                                                    type="text" 
                                                    value={quickCreateClientForm.address} 
                                                    onChange={e => setQuickCreateClientForm(p => ({...p, address: e.target.value}))} 
                                                    placeholder={t('clients.address_placeholder', 'Complétez ou recherchez automatiquement avec la loupe →')}
                                                    className="w-full h-11 px-3 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl text-sm outline-none focus:ring-2 focus:ring-blue-500" 
                                                />
                                            </div>
                                            
                                            {/* KBO Super Fișă */}
                                            {kboDetails && (
                                                <div className="border border-slate-200 dark:border-slate-800 rounded-xl p-3 flex flex-col gap-2">
                                                    <div className="flex items-center gap-2 mb-1">
                                                        <div className="bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-bold text-[10px] px-2 py-0.5 rounded-full uppercase tracking-wider">
                                                            {t('clients.kbo_source', 'SOURCE KBO')}
                                                        </div>
                                                        <span className="text-xs font-medium text-slate-500">{t('clients.kbo_details', 'Détails Officiels Extraits')}</span>
                                                    </div>
                                                    
                                                    <div className="grid grid-cols-2 gap-2 text-xs">
                                                        <div className="flex items-center gap-1.5">
                                                            <div className={`w-2 h-2 rounded-full ${kboDetails.status?.toLowerCase().includes('activ') || kboDetails.status?.toLowerCase().includes('norm') ? 'bg-green-500' : 'bg-red-500'}`} />
                                                            <span className="font-semibold text-slate-700 dark:text-slate-300">{t('clients.status', 'Statut :')}</span>
                                                            <span className="text-slate-600 dark:text-slate-400">{kboDetails.status || t('clients.unknown', 'Inconnu')}</span>
                                                        </div>
                                                        <div className="flex items-center gap-1.5">
                                                            {kboDetails.is_vat_subject ? (
                                                                <span className="text-blue-600 bg-blue-50 dark:bg-blue-900/30 dark:text-blue-400 font-bold px-1.5 py-0.5 rounded text-[10px]">{t('clients.vat_subject', 'ASSUJETTI À LA TVA')}</span>
                                                            ) : (
                                                                <span className="text-slate-500 bg-slate-100 dark:bg-slate-800 dark:text-slate-400 font-bold px-1.5 py-0.5 rounded text-[10px]">{t('clients.no_vat', 'SANS TVA')}</span>
                                                            )}
                                                        </div>
                                                        {kboDetails.director && (
                                                            <div className="col-span-2 flex items-center gap-1.5 border-t border-slate-100 dark:border-slate-800 pt-2 mt-1">
                                                                <span className="font-semibold text-slate-700 dark:text-slate-300">{t('clients.representative', 'Représentant :')}</span>
                                                                <span className="text-slate-600 dark:text-slate-400">{kboDetails.director}</span>
                                                            </div>
                                                        )}
                                                    </div>
                                                </div>
                                            )}
                                        </div>
                                    )}
                                    <div className="grid grid-cols-2 gap-3">
                                        <div>
                                            <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">{t('dashboard.quick_create.phone', 'Téléphone')}</label>
                                            <input type="text" value={quickCreateClientForm.phone} onChange={e => setQuickCreateClientForm(p => ({...p, phone: e.target.value}))} className="w-full h-11 px-3 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl text-sm font-semibold outline-none focus:ring-2 focus:ring-blue-500" />
                                        </div>
                                        <div>
                                            <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">{t('dashboard.quick_create.email', 'Email')}</label>
                                            <input type="email" value={quickCreateClientForm.email} onChange={e => setQuickCreateClientForm(p => ({...p, email: e.target.value}))} className="w-full h-11 px-3 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl text-sm font-semibold outline-none focus:ring-2 focus:ring-blue-500" />
                                        </div>
                                    </div>
                                    <div>
                                        <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                                            {t('dashboard.quick_create.client_language', 'Langue du client')}
                                        </label>
                                        <div className="grid grid-cols-3 gap-2">
                                            {[
                                                { code: 'fr', label: 'FR · Français' },
                                                { code: 'nl', label: 'NL · Nederlands' },
                                                { code: 'en', label: 'EN · English' },
                                            ].map(lang => (
                                                <button
                                                    key={lang.code}
                                                    type="button"
                                                    onClick={() => setQuickCreateClientForm(p => ({ ...p, preferred_language: lang.code }))}
                                                    className={`h-10 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
                                                        (quickCreateClientForm.preferred_language || 'fr') === lang.code
                                                            ? 'bg-[color:var(--tenant-bg)] text-[color:var(--tenant-accent-fg,#FFFFFF)] border-transparent shadow-xs'
                                                            : 'bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800'
                                                    }`}
                                                >
                                                    {lang.label}
                                                </button>
                                            ))}
                                        </div>
                                    </div>
                                    <div>
                                        <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                                            {t('dashboard.quick_create.reference_note', 'Référence / Ancien devis / Surnom (Optionnel)')}
                                        </label>
                                        <input
                                            type="text"
                                            value={quickCreateClientForm.internal_notes || ''}
                                            onChange={e => setQuickCreateClientForm(p => ({ ...p, internal_notes: e.target.value }))}
                                            placeholder={t('dashboard.quick_create.reference_note_placeholder', 'Ex: Ancien devis #1671, surnom, note interne...')}
                                            className="w-full h-11 px-3 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl text-sm font-medium outline-none focus:ring-2 focus:ring-blue-500"
                                        />
                                    </div>
                                    <div className="flex gap-2 pt-3">
                                        <button type="button" onClick={() => { resetQuickCreateClientState(); setQuickCreateStep(1); }} className="flex-1 h-11 px-4 font-bold text-sm text-slate-700 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-full transition-colors">
                                            {t('common.back', 'Retour')}
                                        </button>
                                        <button type="button" onClick={handleQuickCreateClient} disabled={quickCreateSaving || !quickCreateClientForm.name} className="flex-1 h-11 font-bold text-sm text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 rounded-full shadow-sm transition-all flex items-center justify-center gap-2">
                                            {quickCreateSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : t('dashboard.quick_create.save_client', 'Enregistrer le Client')}
                                        </button>
                                    </div>
                                </>
                            )}
                        </div>{/* end scrollable */}
                        {/* Sticky footer — always visible */}
                        <div className="flex gap-2 p-4 border-t border-slate-100 dark:border-slate-800 flex-shrink-0 bg-white dark:bg-slate-900 rounded-b-2xl">
                            <button type="button" onClick={() => setQuickCreateData(null)} className="h-11 px-4 font-bold text-sm text-slate-700 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-full transition-colors">
                                {t('common.cancel', 'Annuler')}
                            </button>
                            <button type="button" onClick={(e) => handleQuickCreateSubmit(e, false)} disabled={quickCreateSaving || !quickCreateForm.clientId || quickCreateItems.filter(i => parseFloat(i.surface) > 0).length === 0 || quickCreateItems.some(i => parseFloat(i.surface) > 0 && (!i.thickness || parseFloat(i.thickness) < 1))} className="flex-1 h-11 font-bold text-sm text-white bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 rounded-full shadow-sm transition-all flex items-center justify-center gap-2">
                                {quickCreateSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : t('dashboard.quick_create.confirm_order', 'Confirmer la Commande')}
                            </button>
                        </div>
                        </form>
                    </div>
                </div>, document.body
            )}

            {/* Quick Edit Modal — Apple HIG System Sheet */}
            {quickEditOrder && quickEditForm && createPortal(
                <div className="fixed inset-0 z-[99999] flex items-center justify-center p-4 bg-slate-950/45 backdrop-blur-md">
                    <div className="bg-white dark:bg-slate-900 backdrop-blur-3xl saturate-150 w-full max-w-sm rounded-[24px] shadow-[0_28px_64px_-12px_rgba(15,23,42,0.38),0_8px_24px_-4px_rgba(15,23,42,0.18),inset_0_1px_0_rgba(255,255,255,0.95)] border-[1.5px] border-slate-300/95 dark:border-slate-600/85 ring-1 ring-slate-900/10 overflow-hidden" style={{ animation: 'slideInUp 0.3s ease-out' }}>
                        <div className="px-6 py-4 bg-[#F2F4F8] dark:bg-slate-800/80 flex items-center justify-between border-b border-slate-200/85 dark:border-slate-700">
                            <h3 className="font-black text-slate-900 dark:text-white text-[16px] tracking-tight flex items-center gap-2.5">
                                <div className="w-8 h-8 rounded-full bg-blue-100/90 text-blue-600 border border-blue-200/80 flex items-center justify-center shadow-2xs">
                                    <Edit2 className="w-4 h-4" />
                                </div>
                                {t('dashboard.quick_edit.title', 'Édition Rapide')}
                            </h3>
                            <button onClick={() => setQuickEditOrder(null)} className="w-8 h-8 rounded-full bg-white hover:bg-slate-100 border border-slate-300/80 flex items-center justify-center text-slate-500 shadow-2xs">
                                <X className="w-4 h-4" />
                            </button>
                        </div>
                        <form onSubmit={handleQuickEditSubmit} className="p-5 space-y-4 max-h-[75vh] overflow-y-auto hide-scrollbar">
                            <div>
                                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">{t('dashboard.quick_edit.client', 'Client')}</label>
                                <SearchableSelect
                                    value={quickEditForm.clientId || ""}
                                    onChange={val => {
                                        const c = clients.find(cl => String(cl.id) === String(val))
                                        setQuickEditForm(p => ({
                                            ...p,
                                            clientId: val,
                                            title: c && !p.title ? c.name : p.title
                                        }))
                                    }}
                                    options={clients.map(c => ({ value: String(c.id), label: c.name }))}
                                    placeholder={t('dashboard.quick_create.choose_client', '-- Choisir un client --')}
                                    buttonClassName="rounded-xl h-11 text-sm font-semibold"
                                />
                            </div>

                            <div>
                                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">{t('dashboard.quick_create.address_optional', 'Adresse / Localité')}</label>
                                <AddressAutocomplete 
                                    value={quickEditForm.address}
                                    onChange={(addr, lat, lon) => {
                                        setQuickEditForm(p => ({ 
                                            ...p, 
                                            address: addr,
                                            ...(lat && lon ? { latitude: lat, longitude: lon } : {})
                                        }))
                                    }}
                                    className="w-full h-11 px-3 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl text-sm font-semibold outline-none focus:ring-2 focus:ring-blue-500"
                                />
                            </div>
                            <div className="grid grid-cols-2 gap-3">
                                <div>
                                    <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">{t('dashboard.quick_create.date', 'Date')}</label>
                                    <input 
                                        type="date"
                                        value={quickEditForm.date}
                                        onChange={e => setQuickEditForm({ ...quickEditForm, date: e.target.value })}
                                        className="w-full h-11 px-3 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl text-sm font-semibold outline-none focus:ring-2 focus:ring-blue-500"
                                    />
                                </div>
                                <div>
                                    <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">{t('dashboard.quick_create.time', 'Heure')}</label>
                                    <input 
                                        type="time"
                                        value={quickEditForm.time}
                                        onChange={e => setQuickEditForm({ ...quickEditForm, time: e.target.value })}
                                        className="w-full h-11 px-3 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl text-sm font-semibold outline-none focus:ring-2 focus:ring-blue-500"
                                    />
                                </div>
                            </div>
                            <div className="grid grid-cols-2 gap-3">
                                <div>
                                    <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">{t('dashboard.quick_create.surface', 'Surface (m²)')}</label>
                                    <input 
                                        type="number"
                                        min="0"
                                        step="any"
                                        value={quickEditForm.surface}
                                        onChange={e => setQuickEditForm({ ...quickEditForm, surface: e.target.value })}
                                        className="w-full h-11 px-3 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl text-sm font-semibold outline-none focus:ring-2 focus:ring-blue-500"
                                    />
                                </div>
                                <div>
                                    <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">{t('dashboard.quick_create.thickness', 'Épaisseur (cm)')}</label>
                                    <input 
                                        type="number"
                                        min="5"
                                        step="any"
                                        value={quickEditForm.thickness}
                                        onChange={e => setQuickEditForm({ ...quickEditForm, thickness: e.target.value })}
                                        placeholder={t('dashboard.quick_create.min_5_cm', 'Min 5 cm')}
                                        className={`w-full h-11 px-3 bg-slate-50 dark:bg-slate-950 border ${quickEditForm.thickness !== '' && parseFloat(quickEditForm.thickness) < 5 ? 'border-red-500' : 'border-slate-200 dark:border-slate-800'} rounded-xl text-sm font-semibold outline-none focus:ring-2 focus:ring-blue-500`}
                                    />
                                    {quickEditForm.thickness !== '' && parseFloat(quickEditForm.thickness) < 5 && (
                                        <div className="text-[10px] font-bold text-red-500 mt-1">
                                            {t('dashboard.quick_create.min_thickness_5', 'L\'épaisseur minimum est de 5 cm.')}
                                        </div>
                                    )}
                                </div>
                            </div>
                            <div className="flex flex-col gap-2 bg-slate-50 dark:bg-slate-800/50 p-3 rounded-xl border border-slate-100 dark:border-slate-800">
                                <label className="flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer">
                                    <input 
                                        type="checkbox" 
                                        checked={!!quickEditForm.has_foil}
                                        onChange={e => setQuickEditForm({ ...quickEditForm, has_foil: e.target.checked })}
                                        className="rounded border-slate-300 text-blue-600 focus:ring-blue-500 w-4 h-4"
                                    />
                                    {t('dashboard.quick_create.include_foil', 'Include Film plastique')}
                                </label>
                                <label className="flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer">
                                    <input 
                                        type="checkbox" 
                                        checked={!!quickEditForm.has_mesh}
                                        onChange={e => setQuickEditForm({ ...quickEditForm, has_mesh: e.target.checked })}
                                        className="rounded border-slate-300 text-blue-600 focus:ring-blue-500 w-4 h-4"
                                    />
                                    {t('dashboard.quick_create.include_mesh', 'Include Treillis métallique')}
                                </label>
                                <label className="flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer">
                                    <input 
                                        type="checkbox" 
                                        checked={!!quickEditForm.has_fiber}
                                        onChange={e => setQuickEditForm({ ...quickEditForm, has_fiber: e.target.checked })}
                                        className="rounded border-slate-300 text-blue-600 focus:ring-blue-500 w-4 h-4"
                                    />
                                    {t('dashboard.quick_create.include_fiber', 'Include Fibres')}
                                </label>
                                <label className="flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer">
                                    <input 
                                        type="checkbox" 
                                        checked={!!quickEditForm.has_duramint}
                                        onChange={e => setQuickEditForm({ ...quickEditForm, has_duramint: e.target.checked })}
                                        className="rounded border-slate-300 text-blue-600 focus:ring-blue-500 w-4 h-4"
                                    />
                                    {t('dashboard.quick_create.include_duramint', 'Include Duramint')}
                                </label>
                            </div>
                            <div>
                                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">{t('dashboard.quick_create.allocated_team', 'Équipe Allouée')}</label>
                                <SearchableSelect
                                    value={quickEditForm.teamId || ''}
                                    onChange={val => setQuickEditForm(p => ({...p, teamId: val}))}
                                    options={teams.map(t => ({ value: String(t.id), label: t.name }))}
                                    placeholder={t('dashboard.quick_create.no_team', '-- Non assigné --')}
                                    buttonClassName="rounded-xl h-11 text-sm font-semibold"
                                    menuPosition="top"
                                />
                            </div>
                            <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-3">
                                <button type="button" onClick={() => setQuickEditOrder(null)} className="flex-1 h-11 px-4 font-bold text-sm text-slate-700 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-2xl transition-colors">
                                    {t('common.cancel', 'Annuler')}
                                </button>
                                <button type="submit" disabled={quickEditSaving || (quickEditForm.thickness !== '' && parseFloat(quickEditForm.thickness) < 4)} className="flex-1 h-11 px-4 font-bold text-sm text-white bg-emerald-600 hover:bg-emerald-700 rounded-2xl transition-all shadow-sm flex items-center justify-center gap-2 disabled:opacity-50">
                                    {quickEditSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : t('dashboard.quick_create.confirm_order', 'Enregistrer')}
                                </button>
                            </div>
                        </form>
                    </div>
                </div>,
                document.body
            )}
            
            {/* Embedded Work Order Detail for Fullscreen Mode */}
            {fullscreenOrderId && (
                <WorkOrderDetail 
                    orderId={fullscreenOrderId} 
                    onBack={() => setFullscreenOrderId(null)} 
                    isEmbedded={true} 
                />
            )}
            
            {/* Embedded Work Order Form for Fullscreen Mode */}
            {fullscreenNewOrder && (
                <WorkOrderForm 
                    initialDate={fullscreenNewOrder.date}
                    initialTime={fullscreenNewOrder.time}
                    onBack={() => setFullscreenNewOrder(null)} 
                    onSuccess={() => {
                        setFullscreenNewOrder(null);
                        fetchData();
                    }}
                    isEmbedded={true} 
                />
            )}

                </div>

            )}

            <div className="hidden md:grid grid-cols-1 xl:grid-cols-4 gap-6 mb-6 items-start">
            {/* Recent Work Orders */}
            {dashboardLayout.recent_work_orders?.visible && (
                <div className="xl:col-span-4 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-lg flex flex-col overflow-hidden">
                    <div className="apple-header-glass flex items-center justify-between px-5 py-3.5 border-b border-white/20" style={{ backgroundColor: tenant?.primary_color || '#2563eb' }}>
                        <div className="flex items-center gap-2.5">
                            <ClipboardList className="w-4 h-4 text-white" />
                            <h3 className="text-sm font-extrabold text-white uppercase tracking-wide">
                                {t('admin_overview.recent_orders', 'Commandes Récentes')}
                            </h3>
                            <span className="px-2 py-0.5 rounded-full bg-white/20 text-white font-black text-xs tabular-nums">
                                {recentWorkOrders.length}
                            </span>
                        </div>
                        <button
                            onClick={() => navigate('/admin/work-orders')}
                            className="text-xs font-extrabold text-white bg-white/15 hover:bg-white/25 border border-white/25 px-3.5 py-1.5 rounded-full transition-colors flex items-center gap-1"
                        >
                            {t('admin_overview.view_all', 'Voir tout')} →
                        </button>
                    </div>
                    {recentWorkOrders.length === 0 ? (
                        <div className="text-center py-6 text-slate-400 text-sm">
                            {t('admin_overview.no_recent_orders', 'Aucune commande récente.')}
                        </div>
                    ) : (
                        <div className="border-t border-slate-200 dark:border-slate-800">
                            <DataTable 
                                onRowClick={(wo) => navigate(`/admin/work-orders/${wo.id}`, { state: { from: '/admin/planning' } })}
                                columns={[
                                    {
                                        key: 'quote_number',
                                        label: (
                                            <div className="flex flex-col leading-tight gap-0.5">
                                                <span>{t('logistics.col_vehicle', 'Camion')}</span>
                                                <span>{t('common.execution_date', "Date d'exécution")}</span>
                                            </div>
                                        ),
                                        sortable: true,
                                        sortValue: (wo) => wo.start_date || wo.created_at,
                                        render: (wo) => {
                                            const teamObj = teams.find(tm => String(tm.id) === String(wo.assigned_team_id)) || wo.team;
                                            const plateNumber = wo.vehicle_plate_number || teamObj?.plate_number;
                                            return (
                                                <div>
                                                    <div className="flex items-center gap-1.5 flex-wrap">
                                                        {plateNumber && plateNumber !== 'NN' ? (
                                                            <EuroPlate number={plateNumber} country="B" size="sm" />
                                                        ) : wo.quote_number ? (
                                                            <span className="px-2 py-0.5 rounded-full bg-blue-50 dark:bg-sky-950/60 text-blue-700 dark:text-sky-300 border border-blue-200/60 dark:border-sky-800/60 font-extrabold text-[11px] tabular-nums inline-block">
                                                                {wo.quote_number}
                                                            </span>
                                                        ) : null}
                                                        {plateNumber && plateNumber !== 'NN' && wo.quote_number && (
                                                            <span className="px-2 py-0.5 rounded-full bg-blue-50 dark:bg-sky-950/60 text-blue-700 dark:text-sky-300 border border-blue-200/60 dark:border-sky-800/60 font-extrabold text-[10px] tabular-nums inline-block">
                                                                {wo.quote_number}
                                                            </span>
                                                        )}
                                                    </div>
                                                    <div className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 mt-1 flex items-center gap-1 tabular-nums whitespace-nowrap">
                                                        <Calendar className="w-3 h-3 text-slate-400 shrink-0" />
                                                        <span>{wo.start_date ? new Date(wo.start_date).toLocaleDateString('fr-FR') : '—'}</span>
                                                        {wo.start_time && (
                                                            <span className="text-blue-600 dark:text-sky-400 font-bold">· {wo.start_time.slice(0, 5)}</span>
                                                        )}
                                                    </div>
                                                </div>
                                            );
                                        }
                                    },
                                    {
                                        key: 'client_name',
                                        label: t('common.client', 'Client'),
                                        sortable: true,
                                        render: (wo) => (
                                            <div>
                                                <div className="font-extrabold text-slate-900 dark:text-white text-sm">
                                                    {wo.client_name && wo.client_name !== 'None' ? wo.client_name : (wo.title || t('common.unknown_client', 'Client Inconnu'))}
                                                </div>
                                                {(wo.client_phone || wo.client_email) && (
                                                    <div className="flex items-center gap-1 text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                                                        <Phone className="w-3 h-3 text-slate-400 shrink-0" />
                                                        <span className="truncate max-w-[160px]">{wo.client_phone || wo.client_email}</span>
                                                    </div>
                                                )}
                                            </div>
                                        )
                                    },
                                    {
                                        key: 'site_address',
                                        label: t('quotes.address', 'Adresse'),
                                        sortable: true,
                                        render: (wo) => (
                                            <div className="flex items-start gap-1.5 max-w-[260px] xl:max-w-[340px]">
                                                <MapPin className="w-3.5 h-3.5 text-rose-500 mt-0.5 shrink-0" />
                                                <span
                                                    className="text-xs font-medium text-slate-700 dark:text-slate-200 truncate hover:text-blue-600 hover:underline cursor-pointer"
                                                    title={wo.site_address || '-'}
                                                    onClick={(e) => {
                                                        e.stopPropagation();
                                                        if (wo.site_latitude || wo.site_address) setMapModalData(wo);
                                                    }}
                                                >
                                                    {wo.site_address || '—'}
                                                </span>
                                            </div>
                                        )
                                    },
                                    {
                                        key: 'assigned_team_id',
                                        label: t('logistics.col_team', 'Équipe'),
                                        sortable: true,
                                        render: (wo) => {
                                            const teamObj = teams.find(tm => String(tm.id) === String(wo.assigned_team_id)) || wo.team;
                                            if (!teamObj) {
                                                return <span className="text-xs italic text-slate-400">{t('common.unassigned', 'Non assigné')}</span>;
                                            }
                                            const tColor = teamObj.color || '#3b82f6';
                                            return (
                                                <span
                                                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-extrabold border shadow-2xs whitespace-nowrap"
                                                    style={{
                                                        backgroundColor: `${tColor}18`,
                                                        borderColor: `${tColor}55`,
                                                        color: tColor,
                                                    }}
                                                >
                                                    <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: tColor }} />
                                                    <span>{(teamObj.name || '').replace(/^echipa\s*/i, '')}</span>
                                                </span>
                                            );
                                        }
                                    },
                                    {
                                        key: 'surface',
                                        label: (
                                            <div className="flex flex-col leading-tight gap-0.5">
                                                {t('quotes.surface_thickness', 'Surface / Épaisseur').split(' / ').map((text, i) => (
                                                    <span key={i}>{text}</span>
                                                ))}
                                            </div>
                                        ),
                                        sortable: true,
                                        sortValue: (wo) => wo.volumes?.[0]?.quantity || 0,
                                        render: (wo) => {
                                            const vols = Array.isArray(wo.volumes) ? wo.volumes : [];
                                            const totalSurf = vols.reduce((s, v) => s + (parseFloat(v.quantity) || 0), 0) || parseFloat(wo.surface_area || wo.surface || 0) || 0;
                                            const thick = vols[0]?.thickness || wo.thickness || 0;
                                            return (
                                                <div className="tabular-nums">
                                                    <div className="font-extrabold text-slate-800 dark:text-slate-100 text-xs">{totalSurf > 0 ? `${totalSurf} m²` : '—'}</div>
                                                    {thick > 0 && <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">{thick} cm</div>}
                                                </div>
                                            );
                                        }
                                    },
                                    {
                                        key: 'distance',
                                        label: (
                                            <div className="flex flex-col leading-tight gap-0.5">
                                                <span>{t('quotes.distance', 'Distance')}</span>
                                                <span>{t('quotes.sand', 'Sable')}</span>
                                            </div>
                                        ),
                                        sortable: true,
                                        sortValue: (wo) => parseFloat(wo.route_distance_km || wo.distance_km || 0),
                                        render: (wo) => {
                                            const km = parseFloat(wo.route_distance_km || wo.distance_km || wo.prices?.distance_km || 0);
                                            const sandKg = parseFloat(wo.route_sand_kg || 0);
                                            return (
                                                <div className="tabular-nums">
                                                    <div className="text-xs font-bold text-slate-700 dark:text-slate-200">
                                                        {km > 0 ? `${km.toFixed(1)} km` : '—'}
                                                    </div>
                                                    {sandKg > 0 && (
                                                        <div className="text-[11px] text-amber-600 dark:text-amber-400 font-bold whitespace-nowrap">
                                                            {(sandKg / 1000).toFixed(1)} {t('quotes.tons_sand', 't sable')}
                                                        </div>
                                                    )}
                                                </div>
                                            );
                                        }
                                    },
                                    {
                                        key: 'estimated_price',
                                        label: t('quotes.price', 'Prix (€)'),
                                        sortable: true,
                                        sortValue: (wo) => parseFloat(wo.estimated_price || 0),
                                        render: (wo) => (
                                            <div className="font-extrabold text-slate-900 dark:text-white text-sm whitespace-nowrap tabular-nums">
                                                {wo.estimated_price && parseFloat(wo.estimated_price) > 0
                                                    ? `${parseFloat(wo.estimated_price).toLocaleString('fr-FR', { minimumFractionDigits: 2 })} €`
                                                    : '—'}
                                            </div>
                                        )
                                    },
                                    {
                                        key: 'status',
                                        label: t('common.status', 'Statut'),
                                        sortable: true,
                                        render: (wo) => {
                                            const effectiveStatus = (wo.status === 'draft' && wo.start_date && wo.assigned_team_id) ? 'planning' : wo.status;
                                            const cfg = {
                                                draft:       { label: t('common.status_draft', 'Brouillon'),       color: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300', dot: 'bg-slate-400' },
                                                planning:    { label: t('nav.planning', 'Planificat'),             color: 'bg-sky-100 text-sky-700 dark:bg-sky-900/40 dark:text-sky-300', dot: 'bg-sky-500' },
                                                sent:        { label: t('common.status_sent', 'Envoyé'),           color: 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400', dot: 'bg-amber-500' },
                                                confirmed:   { label: t('common.status_confirmed', 'Confirmé'),    color: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400', dot: 'bg-emerald-500' },
                                                in_progress: { label: t('common.status_in_progress', 'En cours'),  color: 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400', dot: 'bg-blue-500' },
                                                completed:   { label: t('common.status_completed', 'Terminé'),     color: 'bg-violet-100 text-violet-700 dark:bg-violet-900/30 dark:text-violet-400', dot: 'bg-violet-500' },
                                                cancelled:   { label: t('common.status_cancelled', 'Annulé'),      color: 'bg-red-100 text-red-600 dark:bg-red-900/30 dark:text-red-400', dot: 'bg-red-500' }
                                            }[effectiveStatus] || { label: t('common.status_draft', 'Brouillon'), color: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300', dot: 'bg-slate-400' };
                                            return (
                                                <div className="flex flex-col items-start gap-1">
                                                    <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-extrabold whitespace-nowrap ${cfg.color}`}>
                                                        <div className={`w-1.5 h-1.5 rounded-full ${cfg.dot}`} />
                                                        {cfg.label}
                                                    </span>
                                                    {wo.status === 'completed' && (
                                                        wo.is_invoiced ? (
                                                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-extrabold bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400 uppercase tracking-wider whitespace-nowrap">
                                                                {wo.invoice_number || t('work_order_detail.invoicing.invoiced', 'Facturé')}
                                                            </span>
                                                        ) : (
                                                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-extrabold bg-rose-100 text-rose-600 dark:bg-rose-900/30 dark:text-rose-400 uppercase tracking-wider whitespace-nowrap">
                                                                {t('work_order_detail.invoicing.not_invoiced', 'Non Facturé')}
                                                            </span>
                                                        )
                                                    )}
                                                </div>
                                            );
                                        }
                                    },
                                    {
                                        key: 'actions',
                                        label: t('common.actions', 'Actions'),
                                        render: (wo) => (
                                            <div className="flex items-center gap-1.5">
                                                {wo.token && (
                                                    <button
                                                        type="button"
                                                        title={t('quotes.copy_link', 'Copier le lien')}
                                                        onClick={(e) => {
                                                            e.stopPropagation();
                                                            navigator.clipboard.writeText(`${window.location.origin}/confirm/${wo.token}`);
                                                            showToast(t('quotes.link_copied', 'Lien copié!'), 'success');
                                                        }}
                                                        className="w-8 h-8 flex items-center justify-center border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-full transition-colors"
                                                    >
                                                        <Copy className="w-4 h-4" />
                                                    </button>
                                                )}
                                                <button
                                                    type="button"
                                                    title={t('overview.view_order_details', 'Voir les détails')}
                                                    onClick={(e) => {
                                                        e.stopPropagation();
                                                        navigate(`/admin/work-orders/${wo.id}`, { state: { from: '/admin/planning' } });
                                                    }}
                                                    className="w-8 h-8 flex items-center justify-center border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-blue-600 dark:hover:text-sky-400 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-full transition-colors"
                                                >
                                                    <Eye className="w-4 h-4" />
                                                </button>
                                            </div>
                                        )
                                    }
                                ]}
                                data={recentWorkOrders}
                                defaultPageSize={5}
                                pageSizeOptions={[5, 10, 25, 150, 99999]}
                            />
                        </div>
                    )}
                </div>
            )}
            </div>

            <div className="hidden lg:grid grid-cols-1 lg:grid-cols-3 gap-6 mb-6 items-start">


            {/* Live Site Map — afiseaza doar daca tenant are santiere clasice */}
            {isLongTerm && (
                <div className="mb-6">
                    <SiteMap selectedSiteId={globalSiteFilter} workers={activeWorkers} onSiteSelect={setGlobalSiteFilter} onWorkerSelect={openWorkerDetail} />
                </div>
            )}

            {/* Row 2: Weekly Comparison + Site Live Map */}
            
                {/* Weekly Hours Chart — takes 2 cols */}
                {isLongTerm && dashboardLayout.hours_chart?.visible && (
<div className={getLayoutClass("hours_chart", "bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-700 shadow-lg flex flex-col overflow-hidden")}>
                    <div className="flex items-center justify-between px-5 py-4 bg-blue-600 dark:bg-slate-800">
                        <h3 className="text-sm font-bold text-white flex items-center gap-2">
                            <BarChart3 className="w-4 h-4 text-white" />
                            {t('dashboard.weekly_chart')}
                        </h3>
                        <div className="flex items-center gap-2">
                            <span className={`text-xs font-semibold flex items-center gap-1 text-white bg-white/20 px-2 py-1 rounded shadow-sm`}>
                                {weekChange >= 0 ? <ArrowUpRight className="w-3 h-3 text-green-300" /> : <ArrowDownRight className="w-3 h-3 text-red-300" />}
                                {Math.abs(weekChange).toFixed(0)}% {t('dashboard.vs_last_week')}
                            </span>
                        </div>
                    </div>
                    <div style={{ width: '100%', height: 250 }}>
                        <ResponsiveContainer>
                            <ComposedChart data={daily} barSize={36}>
                                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke={isDark ? '#334155' : '#f1f5f9'} />
                                <XAxis dataKey="date" tick={{ fontSize: 12, fill: '#94a3b8' }} axisLine={false} tickLine={false} />
                                <YAxis yAxisId="left" tick={{ fontSize: 12, fill: '#94a3b8' }} axisLine={false} tickLine={false} unit="h" />
                                <YAxis yAxisId="right" orientation="right" tick={{ fontSize: 12, fill: '#94a3b8' }} axisLine={false} tickLine={false} unit="" hide />
                                <Tooltip
                                    contentStyle={{ borderRadius: '12px', border: isDark ? '1px solid #334155' : '1px solid #e2e8f0', boxShadow: '0 4px 12px rgba(0,0,0,0.08)', backgroundColor: isDark ? '#1e293b' : '#fff', color: isDark ? '#e2e8f0' : '#1e293b' }}
                                    formatter={(value, name) => [name === 'hours' ? `${value}h` : value, name === 'hours' ? 'Heures' : t('dashboard.workers')]}
                                    labelFormatter={(label) => `Date: ${label}`}
                                />
                                <defs>
                                    <linearGradient id="blueGrad" x1="0" y1="0" x2="0" y2="1">
                                        <stop offset="0%" stopColor="#3b82f6" />
                                        <stop offset="100%" stopColor="#6366f1" />
                                    </linearGradient>
                                </defs>
                                <Bar yAxisId="left" dataKey="hours" fill="url(#blueGrad)" radius={[6, 6, 0, 0]} />
                                <Line yAxisId="left" type="monotone" dataKey="workers" stroke="#f59e0b" strokeWidth={2.5} dot={{ fill: '#f59e0b', r: 4 }} activeDot={{ r: 6 }} />
                            </ComposedChart>
                        </ResponsiveContainer>
                    </div>
                    <div className="flex items-center gap-6 mt-2 px-2">
                        <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                            <div className="w-3 h-3 rounded bg-gradient-to-br from-blue-500 to-indigo-600" /> {t('dashboard.hours_worked')}
                        </div>
                        <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                            <div className="w-3 h-0.5 bg-amber-500 rounded" style={{ width: 16 }} /> {t('dashboard.workers')}
                        </div>
                    </div>
                </div>
)}

                {/* Live Site Map */}
                {isLongTerm && dashboardLayout.live_sites?.visible && (
<div className={getLayoutClass("live_sites", "bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-700 shadow-lg flex flex-col overflow-hidden min-h-[400px]")}>
                    <div className="px-5 py-4 bg-blue-600 dark:bg-slate-800 shrink-0">
                        <h3 className="text-sm font-bold text-white flex items-center gap-2">
                            <MapPin className="w-4 h-4 text-white" />
                            {t('dashboard.live_sites')}
                        </h3>
                    </div>
                    {siteList.length === 0 ? (
                        <div className="flex items-center justify-center flex-1 text-slate-400 text-sm">
                            <div className="text-center">
                                <Building2 className="w-8 h-8 mx-auto mb-2 text-slate-300" />
                                <p>{t('dashboard.no_workers_today')}</p>
                            </div>
                        </div>
                    ) : (
                        <div className="space-y-3 overflow-y-auto flex-1 pr-0.5">
                            {siteList.sort((a, b) => b.total - a.total).map(site => (
                                <div key={site.name} className="bg-slate-50 dark:bg-slate-800 rounded-xl p-3 border border-slate-100 dark:border-slate-700 hover:bg-slate-100 transition-colors">
                                    <div className="flex items-center justify-between mb-2">
                                        <span className="text-sm font-semibold text-slate-800 truncate flex-1">{site.name}</span>
                                        <span className="text-xs font-bold text-slate-600 bg-white px-2 py-0.5 rounded-full border">{site.total}</span>
                                    </div>
                                    <div className="flex items-center gap-2">
                                        {site.active > 0 && (
                                            <span className="flex items-center gap-1 text-[11px] font-semibold text-green-700 bg-green-100 px-2 py-0.5 rounded-full">
                                                <span className="w-1.5 h-1.5 bg-green-500 rounded-full animate-pulse" />
                                                {site.active} actif{site.active > 1 ? 's' : ''}
                                            </span>
                                        )}
                                        {site.onBreak > 0 && (
                                            <span className="flex items-center gap-1 text-[11px] font-semibold text-orange-700 bg-orange-100 px-2 py-0.5 rounded-full">
                                                <Coffee className="w-3 h-3" /> {site.onBreak}
                                            </span>
                                        )}
                                        {site.done > 0 && (
                                            <span className="flex items-center gap-1 text-[11px] font-semibold text-slate-500 bg-slate-200 px-2 py-0.5 rounded-full">
                                                <CheckCircle className="w-3 h-3" /> {site.done}
                                            </span>
                                        )}
                                    </div>
                                    {/* Progress bar */}
                                    <div className="mt-2 h-1.5 bg-slate-200 rounded-full overflow-hidden flex">
                                        {site.active > 0 && <div className="bg-green-500 h-full transition-all" style={{ width: `${(site.active / site.total) * 100}%` }} />}
                                        {site.onBreak > 0 && <div className="bg-orange-400 h-full transition-all" style={{ width: `${(site.onBreak / site.total) * 100}%` }} />}
                                        {site.done > 0 && <div className="bg-slate-400 h-full transition-all" style={{ width: `${(site.done / site.total) * 100}%` }} />}
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}
                </div>
            )}

            {/* Row 3: Hourly Chart + Top Performers + Late Arrivals/Production */}
            
                {/* Hourly Activity */}
                {isLongTerm && dashboardLayout.hourly_activity?.visible && (
<div className={getLayoutClass("hourly_activity", "bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-700 shadow-lg p-5 flex flex-col")}>
                    <h3 className="text-sm font-bold text-slate-700 dark:text-slate-200 mb-4 flex items-center gap-2 shrink-0">
                        <Activity className="w-4 h-4 text-green-500" />
                        {t('dashboard.hourly_activity')}
                    </h3>
                    <div style={{ width: '100%', height: 180 }}>
                        <ResponsiveContainer width="100%" height="100%">
                            <AreaChart data={chartData.hourly || []}>
                                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke={isDark ? '#334155' : '#f1f5f9'} />
                                <XAxis dataKey="hour" tick={{ fontSize: 10, fill: '#94a3b8' }} axisLine={false} tickLine={false} />
                                <YAxis tick={{ fontSize: 12, fill: '#94a3b8' }} axisLine={false} tickLine={false} allowDecimals={false} />
                                <Tooltip
                                    contentStyle={{ borderRadius: '12px', border: isDark ? '1px solid #334155' : '1px solid #e2e8f0', backgroundColor: isDark ? '#1e293b' : '#fff', color: isDark ? '#e2e8f0' : '#1e293b' }}
                                    formatter={(value) => [value, t('dashboard.workers')]}
                                />
                                <defs>
                                    <linearGradient id="greenGrad" x1="0" y1="0" x2="0" y2="1">
                                        <stop offset="0%" stopColor="#10b981" stopOpacity={0.35} />
                                        <stop offset="100%" stopColor="#10b981" stopOpacity={0.05} />
                                    </linearGradient>
                                </defs>
                                <Area type="monotone" dataKey="workers" stroke="#10b981" strokeWidth={2.5} fill="url(#greenGrad)" />
                            </AreaChart>
                        </ResponsiveContainer>
                    </div>
                </div>
)}

                {/* Top Performers & Late Arrivals */}
                {isLongTerm && dashboardLayout.top_performers?.visible && (
<div className={getLayoutClass("top_performers", "bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-700 shadow-lg p-5 flex flex-col max-h-[500px] overflow-y-auto custom-scrollbar")}>
                    <div className="flex-1">
                        <h3 className="text-sm font-bold text-slate-700 dark:text-slate-200 mb-4 flex items-center gap-2 shrink-0">
                            <Trophy className="w-4 h-4 text-amber-500" />
                            {t('dashboard.top_performers_today')}
                        </h3>
                        {topPerformers.length === 0 ? (
                            <div className="flex items-center justify-center py-4 text-slate-400 text-sm">
                                <p>{t('dashboard.no_workers_today')}</p>
                            </div>
                        ) : (
                            <div className="space-y-2">
                                {topPerformers.map((w, idx) => (
                                    <div key={w.worker_id} className="flex items-center gap-3 p-2 rounded-full hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors">
                                        <div className={`w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold ${
                                            idx === 0 ? 'bg-amber-100 text-amber-700' :
                                            idx === 1 ? 'bg-slate-200 text-slate-600' :
                                            idx === 2 ? 'bg-orange-100 text-orange-600' :
                                            'bg-slate-100 text-slate-500'
                                        }`}>
                                            {`#${idx + 1}`}
                                        </div>
                                        <AvatarImg path={w.avatar_path} name={w.worker_name} size="w-8 h-8" />
                                        <div className="flex-1 min-w-0">
                                            <p className="text-sm font-semibold text-slate-800 dark:text-slate-100 truncate">{w.worker_name}</p>
                                            <p className="text-[11px] text-slate-500 dark:text-slate-400">{w.site_name}</p>
                                        </div>
                                        <div className="text-right">
                                            <span className="text-sm font-bold text-blue-600">{formatTime(w.live_hours)}</span>
                                            {w.status !== 'terminat' && !w.gps_lost && w.status !== 'gps_pierdut' && <span className="ml-1 inline-block w-1.5 h-1.5 rounded-full bg-green-400 animate-pulse" />}
                                        </div>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>
                    
                    {lateArrivals.length > 0 && <div className="border-t border-slate-100 dark:border-slate-700 my-4" />}

                    {/* Late Arrivals */}
                    {lateArrivals.length > 0 && (
                        <div>
                            <h3 className="text-sm font-bold text-amber-700 mb-3 flex items-center gap-2">
                                <AlertTriangle className="w-4 h-4" />
                                {t('dashboard.late_arrivals')} ({lateArrivals.length})
                            </h3>
                            <div className="space-y-2">
                                {lateArrivals.slice(0, 4).map(w => (
                                    <div key={w.worker_id} className="flex items-center gap-2 text-sm p-2 bg-amber-50 dark:bg-amber-900/20 border border-amber-100 dark:border-amber-900/30 rounded-full">
                                        <AvatarImg path={w.avatar_path} name={w.worker_name} size="w-6 h-6" textSize="text-[10px]" />
                                        <span className="font-medium text-slate-700 dark:text-slate-300 truncate flex-1">{w.worker_name}</span>
                                        <span className="text-[11px] font-bold text-amber-700 bg-white dark:bg-amber-950 px-2 py-0.5 rounded-full shadow-sm">
                                            {new Date(w.check_in_time).toLocaleTimeString('fr-FR', { ...tzOption, hour: '2-digit', minute: '2-digit' })}
                                        </span>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}
                </div>
                )}

                {/* Alerts + Production — single card, two sections */}
                {isLongTerm && dashboardLayout.alerts_production?.visible && (
<div className={getLayoutClass("alerts_production", "bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-700 shadow-lg p-5 flex flex-col gap-5 max-h-[500px] overflow-y-auto custom-scrollbar")}>
                    
                    {/* Fleet Expiry Alerts */}
                    {fleetAlerts.length > 0 && (
                        <div>
                            <h3 className="text-sm font-bold text-red-600 dark:text-red-400 mb-3 flex items-center gap-2">
                                <AlertTriangle className="w-4 h-4" />
                                {t('dashboard.fleet_alerts', 'Alertes Flotte (Documents)')}
                            </h3>
                            <div className="space-y-2">
                                {fleetAlerts.map((a, i) => (
                                    <div key={i} className={`flex flex-col gap-1 text-sm bg-${a.status === 'expired' ? 'red' : 'orange'}-50 dark:bg-slate-800 p-2.5 rounded-full border border-${a.status === 'expired' ? 'red' : 'orange'}-200 dark:border-slate-700`}>
                                        <div className="flex justify-between items-start">
                                            <span className="font-bold text-slate-800 dark:text-white truncate" title={a.document_name}>{a.document_name}</span>
                                            <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded uppercase ${a.status === 'expired' ? 'bg-red-200 text-red-700' : 'bg-orange-200 text-orange-700'}`}>
                                                {a.status === 'expired' ? t('common.expired', 'Expiré') : t('common.expires_in_days', 'Expire dans {{count}} jours', { count: a.days_left })}
                                            </span>
                                        </div>
                                        <div className="text-xs text-slate-600 dark:text-slate-400 font-medium">
                                            {a.vehicle_name} ({a.registration})
                                        </div>
                                    </div>
                                ))}
                            </div>
                            {(chartData.activities || []).length > 0 && <div className="border-t border-slate-100 dark:border-slate-700 mt-4" />}
                        </div>
                    )}

                    {/* Today's Activities Summary */}
                    {(chartData.activities || []).length > 0 ? (
                        <div className="flex-1">
                            <h3 className="text-sm font-bold text-slate-700 dark:text-slate-200 mb-3 flex items-center gap-2">
                                <Zap className="w-4 h-4 text-violet-500" />
                                {t('dashboard.production_today')}
                            </h3>
                            <div className="space-y-2 overflow-y-auto">
                                {(chartData.activities || []).slice(0, 8).map((act, i) => (
                                    <div key={i} className="flex items-center justify-between bg-slate-50 dark:bg-slate-800 rounded-full px-3 py-2 border border-slate-100 dark:border-slate-700">
                                        <span className="text-sm text-slate-700 dark:text-slate-300">{act.name}</span>
                                        <span className="text-sm font-bold text-violet-600">
                                            {act.quantity} <span className="text-xs text-slate-400 font-normal">{act.unit_type}</span>
                                        </span>
                                    </div>
                                ))}
                            </div>
                        </div>
                    ) : fleetAlerts.length === 0 && (
                        <div className="flex items-center justify-center flex-1 text-center">
                            <div>
                                <CheckCircle className="w-8 h-8 text-emerald-400 mx-auto mb-2" />
                                <p className="text-sm font-semibold text-slate-700 dark:text-slate-300">{t('dashboard.all_ok')}</p>
                                <p className="text-xs text-slate-400 mt-1">{t('dashboard.no_alerts')}</p>
                            </div>
                        </div>
                    )}
                </div>
            )}

            {/* Site Distribution Pie + Workers per Day */}
            {isLongTerm && (
            <>
                <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-700 shadow-lg p-5">
                    <h3 className="text-sm font-bold text-slate-700 dark:text-slate-200 mb-4 flex items-center gap-2">
                        <MapPin className="w-4 h-4 text-orange-500" />
                        {t('dashboard.site_distribution')}
                    </h3>
                    {(chartData.sites || []).length > 0 ? (
                        <div style={{ width: '100%', height: 220 }}>
                            <ResponsiveContainer>
                                <PieChart>
                                    <Pie
                                        data={chartData.sites || []}
                                        dataKey="workers"
                                        nameKey="name"
                                        cx="50%"
                                        cy="50%"
                                        outerRadius={85}
                                        innerRadius={50}
                                        paddingAngle={3}
                                    >
                                        {(chartData.sites || []).map((_, index) => (
                                            <Cell key={`cell-${index}`} fill={COLORS[index % COLORS.length]} />
                                        ))}
                                    </Pie>
                                    <Tooltip />
                                    <Legend verticalAlign="bottom" height={36} wrapperStyle={{ fontSize: '12px' }} />
                                </PieChart>
                            </ResponsiveContainer>
                        </div>
                    ) : (
                        <div className="flex items-center justify-center h-48 text-slate-400 text-sm">
                            <div className="text-center">
                                <Building2 className="w-8 h-8 mx-auto mb-2 text-slate-300" />
                                <p>{t('dashboard.no_workers_today')}</p>
                            </div>
                        </div>
                    )}
                </div>

                <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-700 shadow-lg p-5">
                    <h3 className="text-sm font-bold text-slate-700 dark:text-slate-200 mb-4 flex items-center gap-2">
                        <Users className="w-4 h-4 text-violet-500" />
                        {t('dashboard.workers_per_day')}
                    </h3>
                    <div style={{ width: '100%', height: 220 }}>
                        <ResponsiveContainer>
                            <BarChart data={daily} barSize={28}>
                                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke={isDark ? '#334155' : '#f1f5f9'} />
                                <XAxis dataKey="date" tick={{ fontSize: 12, fill: '#94a3b8' }} axisLine={false} tickLine={false} />
                                <YAxis tick={{ fontSize: 12, fill: '#94a3b8' }} axisLine={false} tickLine={false} allowDecimals={false} />
                                <Tooltip
                                    contentStyle={{ borderRadius: '12px', border: isDark ? '1px solid #334155' : '1px solid #e2e8f0', backgroundColor: isDark ? '#1e293b' : '#fff', color: isDark ? '#e2e8f0' : '#1e293b' }}
                                    formatter={(value) => [value, t('dashboard.workers')]}
                                />
                                <defs>
                                    <linearGradient id="violetGrad" x1="0" y1="0" x2="0" y2="1">
                                        <stop offset="0%" stopColor="#8b5cf6" />
                                        <stop offset="100%" stopColor="#a78bfa" />
                                    </linearGradient>
                                </defs>
                                <Bar dataKey="workers" fill="url(#violetGrad)" radius={[6, 6, 0, 0]} />
                            </BarChart>
                        </ResponsiveContainer>
                    </div>
                </div>
            </>
            )}

            {/* ── Sesizări + Necesar ──────────────────────────────────── */}
            
                
                {/* Reclamații / Sesizări Reale */}
                {isLongTerm && dashboardLayout.worker_complaints?.visible && (
<div className={getLayoutClass("worker_complaints", "bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-700 shadow-lg overflow-hidden")}>
                    <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100 dark:border-slate-700">
                        <h3 className="text-sm font-bold text-slate-700 dark:text-slate-200 flex items-center gap-2">
                            <AlertTriangle className="w-4 h-4 text-red-500" />
                            {t('admin_overview.worker_complaints', 'Sesizări Muncitori')}
                            {complaints.length > 0 && (
                                <span className="ml-1 bg-red-500 text-white text-[10px] font-black px-2 py-0.5 rounded-full animate-pulse">
                                    {complaints.length}
                                </span>
                            )}
                        </h3>
                        <button onClick={() => navigate('/admin/complaints')} className="text-xs text-blue-500 hover:text-blue-700 font-medium flex items-center gap-1">
                            <ChevronRight className="w-3 h-3" /> {t('common.all', 'Toate')}
                        </button>
                    </div>
                    {complaints.length === 0 ? (
                        <div className="px-5 py-8 text-center">
                            <CheckCircle className="w-8 h-8 text-emerald-400 mx-auto mb-2" />
                            <p className="text-sm text-slate-500 font-medium">{t('admin_overview.no_open_complaints', 'Nicio sesizare deschisă')}</p>
                        </div>
                    ) : (
                        <div className="divide-y divide-slate-50 dark:divide-slate-800">
                            {complaints.slice(0, 5).map(c => (
                                <div key={c.id} onClick={() => navigate('/admin/complaints')} className="px-5 py-3 hover:bg-red-50 dark:hover:bg-slate-800 cursor-pointer transition-colors">
                                    <div className="flex items-start justify-between gap-3">
                                        <div className="flex-1 min-w-0">
                                            <p className="text-sm font-semibold text-slate-800 dark:text-slate-100 truncate">{c.user_name || t('common.worker', 'Muncitor')}</p>
                                            <p className="text-xs text-slate-500 truncate mt-0.5">{c.title || c.content?.substring(0, 50)}</p>
                                        </div>
                                        <div className="text-right shrink-0">
                                            <span className="text-[10px] font-bold bg-red-100 text-red-700 px-2 py-0.5 rounded-full">{t('common.new_upper', 'NOU')}</span>
                                        </div>
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}
                </div>
)}

                {/* Cereri Magazie — cereri noi neaprobate */}
                {isLongTerm && dashboardLayout.warehouse_requests?.visible && hasWarehouse && (
                <div className={getLayoutClass("warehouse_requests", "bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-700 shadow-lg overflow-hidden")}>
                    <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100 dark:border-slate-700">
                        <h3 className="text-sm font-bold text-slate-700 dark:text-slate-200 flex items-center gap-2">
                            <Package className="w-4 h-4 text-amber-500" />
                            {t('admin_overview.warehouse_requests_new', 'Cereri Magazie (Noi)')}
                            {sesizari.length > 0 && (
                                <span className="ml-1 bg-amber-500 text-white text-[10px] font-black px-2 py-0.5 rounded-full animate-pulse">
                                    {sesizari.length}
                                </span>
                            )}
                        </h3>
                        <button onClick={() => navigate('/admin/material-requests')} className="text-xs text-blue-500 hover:text-blue-700 font-medium flex items-center gap-1">
                            <ChevronRight className="w-3 h-3" /> {t('common.all', 'Toate')}
                        </button>
                    </div>
                    {sesizari.length === 0 ? (
                        <div className="px-5 py-8 text-center">
                            <CheckCircle className="w-8 h-8 text-emerald-400 mx-auto mb-2" />
                            <p className="text-sm text-slate-500 font-medium">{t('admin_overview.no_new_requests', 'Nicio sesizare nouă')}</p>
                        </div>
                    ) : (
                        <div className="divide-y divide-slate-50 dark:divide-slate-800">
                            {sesizari.slice(0, 5).map(req => (
                                <div key={req.id} onClick={() => navigate('/admin/material-requests')} className="px-5 py-3 hover:bg-amber-50 dark:hover:bg-slate-800 cursor-pointer transition-colors">
                                    <div className="flex items-start justify-between gap-3">
                                        <div className="flex-1 min-w-0">
                                            <p className="text-sm font-semibold text-slate-800 dark:text-slate-100 truncate">{req.user_name || t('common.worker', 'Muncitor')}</p>
                                            <p className="text-xs text-slate-500 truncate mt-0.5">{req.items_text?.split('\n')[0]?.substring(0, 50)}</p>
                                        </div>
                                        <div className="text-right shrink-0">
                                            <span className="text-[10px] font-bold bg-amber-100 text-amber-700 px-2 py-0.5 rounded-full">{t('common.new_upper', 'NOU')}</span>
                                            <p className="text-[10px] text-slate-400 mt-1">{req.site_name || '—'}</p>
                                        </div>
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}
                </div>
                )}

                {/* Necesar + Livrat — aprobat nelivrat + istoric */}
                {isLongTerm && dashboardLayout.warehouse_status?.visible && hasWarehouse && (
                <div className={getLayoutClass("warehouse_status", "bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-700 shadow-lg overflow-hidden flex flex-col")}>
                    {/* Secțiunea: De Livrat */}
                    <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100 dark:border-slate-700">
                        <h3 className="text-sm font-bold text-slate-700 dark:text-slate-200 flex items-center gap-2">
                            <Package className="w-4 h-4 text-blue-500" />
                            {t('dashboard.need_to_deliver', 'Nécessaire à Livrer')}
                            {necesar.length > 0 && (
                                <span className="ml-1 bg-blue-500 text-white text-[10px] font-black px-2 py-0.5 rounded-full">
                                    {necesar.length}
                                </span>
                            )}
                        </h3>
                        <button onClick={() => navigate('/admin/material-requests')} className="text-xs text-blue-500 hover:text-blue-700 font-medium flex items-center gap-1">
                            <ChevronRight className="w-3 h-3" /> {t('common.all', 'Toutes')}
                        </button>
                    </div>
                    {necesar.length === 0 ? (
                        <div className="px-5 py-5 text-center">
                            <CheckCircle className="w-7 h-7 text-emerald-400 mx-auto mb-1" />
                            <p className="text-sm text-slate-500 font-medium">{t('dashboard.all_delivered', 'Tout a été livré')}</p>
                        </div>
                    ) : (
                        <div className="divide-y divide-slate-50 dark:divide-slate-800">
                            {necesar.slice(0, 4).map(req => (
                                <div key={req.id} onClick={() => navigate('/admin/material-requests')} className="px-5 py-3 hover:bg-blue-50 dark:hover:bg-slate-800 cursor-pointer transition-colors">
                                    <div className="flex items-start justify-between gap-3">
                                        <div className="flex items-center gap-3 min-w-0 flex-1">
                                            <AvatarImg path={req.avatar_path} name={req.user_name} size="w-7 h-7" textSize="text-[10px]" />
                                            <div className="flex-1 min-w-0">
                                                <p className="text-sm font-semibold text-slate-800 dark:text-slate-100 truncate">{req.user_name || t('common.worker', 'Travailleur')}</p>
                                                <p className="text-xs text-slate-500 truncate mt-0.5">{req.items_text?.split('\n')[0]?.substring(0, 50)}</p>
                                            </div>
                                        </div>
                                        <div className="text-right shrink-0">
                                            <span className="text-[10px] font-bold bg-blue-100 text-blue-700 px-2 py-0.5 rounded-full">{t('common.approved_upper', 'APPROUVÉ')}</span>
                                            <p className="text-[10px] text-slate-400 mt-1">{req.site_name || '—'}</p>
                                        </div>
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}

                    {/* Divider + Secțiunea: Livrat Recent */}
                    <div className="border-t-4 border-slate-100 dark:border-slate-700/80 mt-auto">
                        <div className="px-5 py-2 bg-slate-50 dark:bg-slate-800/50 flex items-center justify-between">
                            <p className="text-[11px] font-bold text-slate-400 uppercase tracking-wider flex items-center gap-1.5">
                                <CheckCircle className="w-3 h-3 text-emerald-500" />
                                {t('dashboard.recently_delivered', 'Récemment Livré')}
                                {livrat.length > 0 && (
                                    <span className="bg-emerald-500 text-white text-[10px] font-black px-1.5 py-0.5 rounded-full">{livrat.length}</span>
                                )}
                            </p>
                        </div>
                        {livrat.length === 0 ? (
                            <div className="px-5 py-4 text-center">
                                <p className="text-xs text-slate-400">{t('dashboard.no_deliveries', 'Aucune livraison enregistrée')}</p>
                            </div>
                        ) : (
                            <div className="divide-y divide-slate-50 dark:divide-slate-800 max-h-52 overflow-y-auto">
                                {livrat.map(req => (
                                    <div key={req.id} onClick={() => navigate('/admin/material-requests')} className="px-5 py-3 hover:bg-emerald-50 dark:hover:bg-slate-800 cursor-pointer transition-colors">
                                        {/* Cui + data */}
                                        <div className="flex items-center justify-between mb-1 gap-2">
                                            <div className="flex items-center gap-2 min-w-0">
                                                <AvatarImg path={req.avatar_path} name={req.user_name} size="w-6 h-6" textSize="text-[9px]" />
                                                <span className="text-sm font-bold text-slate-800 dark:text-slate-100 truncate">{req.user_name || t('common.worker', 'Travailleur')}</span>
                                            </div>
                                            <span className="text-[10px] text-slate-400 shrink-0">
                                                {req.updated_at ? new Date(req.updated_at).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' }) : ''}
                                            </span>
                                        </div>
                                        {/* Unde */}
                                        {req.site_name && req.site_name !== 'N/A' && (
                                            <div className="flex items-center gap-1 mb-1 mt-1">
                                                <MapPin className="w-3 h-3 text-slate-400 shrink-0" />
                                                <span className="text-xs font-semibold text-blue-600 dark:text-blue-400 truncate">{req.site_name}</span>
                                            </div>
                                        )}
                                        {/* Ce s-a livrat */}
                                        <p className="text-xs text-slate-500 truncate">{req.items_text?.split('\n')[0]?.substring(0, 60)}</p>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>
                </div>
                )}

            
</div>

{/* Live Workers Table */}
            {isLongTerm && dashboardLayout.live_workers?.visible && (() => {
                const liveWorkers = activeWorkers.filter(w => w.status !== 'terminat')
                const doneWorkers = activeWorkers.filter(w => w.status === 'terminat')
                const columns = [
                    {
                        key: 'worker',
                        label: t('dashboard.worker'),
                        sortable: true,
                        sortFn: (a, b) => (a.worker_name || '').localeCompare(b.worker_name || ''),
                        render: (worker) => (
                            <div className="flex items-center gap-3">
                                <AvatarImg path={worker.avatar_path} name={worker.worker_name} size="w-10 h-10" />
                                <div>
                                    <div className="text-sm font-semibold text-blue-700 hover:text-blue-900 cursor-pointer hover:underline" onClick={(e) => { e.stopPropagation(); openWorkerDetail(worker) }}>{worker.worker_name}</div>
                                    <div className="text-xs text-slate-500">{worker.employee_code}</div>
                                </div>
                            </div>
                        )
                    },
                    {
                        key: 'site_name',
                        label: t('dashboard.site'),
                        sortable: true,
                        render: (worker) => (
                            <div className="flex items-center gap-1.5 text-sm text-slate-700">
                                <Building2 className="w-3.5 h-3.5 text-slate-400" />
                                {worker.site_name || '—'}
                            </div>
                        )
                    },
                    {
                        key: 'check_in_time',
                        label: t('dashboard.check_in'),
                        sortable: true,
                        render: (worker) => <span className="text-sm text-slate-600">{worker.check_in_time ? new Date(worker.check_in_time).toLocaleTimeString('fr-FR', { timeZone: 'Europe/Berlin',  hour: '2-digit', minute: '2-digit' }) : '—'}</span>
                    },
                    {
                        key: 'worked_hours',
                        label: t('dashboard.hours_worked'),
                        sortable: true,
                        sortFn: (a, b) => getLiveHours(a) - getLiveHours(b),
                        render: (worker) => (
                            <>
                                <span className={`text-sm font-bold ${worker.status === 'terminat' ? 'text-slate-600' : 'text-blue-600'}`}>
                                    {formatTime(getLiveHours(worker))}
                                </span>
                                {worker.status !== 'terminat' && !worker.gps_lost && worker.status !== 'gps_pierdut' && <span className="ml-1 inline-block w-1.5 h-1.5 rounded-full bg-green-400 animate-pulse" />}
                                {worker.break_hours > 0 && <span className="text-xs text-orange-500 ml-2">({t('dashboard.break')}: {formatTime(worker.break_hours)})</span>}
                            </>
                        )
                    },
                    {
                        key: 'status',
                        label: t('common.status'),
                        sortable: true,
                        render: (worker) => <StatusBadge status={worker.status} is_on_break={worker.is_on_break} is_outside_geofence={worker.is_outside_geofence} gps_lost={worker.gps_lost} />
                    },
                    {
                        key: 'activities',
                        label: t('dashboard.activities'),
                        sortable: false,
                        render: (worker) => (
                            worker.activities && worker.activities.length > 0 ? (
                                <div className="relative group inline-block">
                                    <button 
                                        onClick={(e) => {
                                            const rect = e.currentTarget.getBoundingClientRect()
                                            setActivityPopup(activityPopup?.worker_id === worker.worker_id ? null : { ...worker, anchorRect: rect })
                                        }}
                                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold bg-violet-100 text-violet-700 cursor-pointer hover:bg-violet-200 transition-colors"
                                    >
                                        <Activity className="w-3 h-3" />
                                        {worker.activities.length} {worker.activities.length === 1 ? t('dashboard.activity_singular', 'activité') : t('dashboard.activity_plural', 'activités')}
                                    </button>
                                </div>
                            ) : <span className="text-xs text-slate-400">—</span>
                        )
                    }
                ]

                return (
                    <>
                        {/* Active Workers */}
                        <div id="live-workers-table" className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-700 shadow-lg overflow-visible mb-4 scroll-mt-6">
                            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100">
                                <h3 className="text-sm font-bold text-slate-700 dark:text-slate-200 flex items-center gap-2">
                                    <span className="w-2 h-2 bg-green-500 rounded-full animate-pulse" />
                                    {t('dashboard.live_workers_title')}
                                </h3>
                                <div className="flex items-center gap-3">
                                    <button onClick={() => navigate('/admin/timesheets')} className="text-xs text-blue-500 hover:text-blue-700 font-medium flex items-center gap-1">
                                        <Eye className="w-3 h-3" /> {t('nav.timesheets')}
                                    </button>
                                    <button onClick={fetchActiveWorkers} disabled={workersLoading} className="p-1.5 hover:bg-slate-100 rounded-full transition-colors">
                                        <RefreshCw className={`w-3.5 h-3.5 text-slate-600 ${workersLoading ? 'animate-spin' : ''}`} />
                                    </button>
                                </div>
                            </div>
                            {liveWorkers.length === 0 ? (
                                <div className="px-5 py-8 text-center text-slate-400">
                                    <Users className="w-8 h-8 mx-auto mb-2 text-slate-300" />
                                    <p className="font-medium text-slate-500">{t('dashboard.no_active_workers')}</p>
                                    <p className="text-xs mt-1">{t('dashboard.will_appear_on_checkin')}</p>
                                </div>
                            ) : (
                                <div className="p-4">
                                    <DataTable
                                        columns={columns}
                                        data={liveWorkers}
                                        searchable={true}
                                        searchPlaceholder={t('dashboard.search_worker', 'Rechercher un travailleur...')}
                                        pagination={true}
                                        itemsPerPage={10}
                                    />
                                </div>
                            )}
                        </div>

                        {/* Finished Workers */}
                        {doneWorkers.length > 0 && (
                            <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-700 shadow-lg overflow-visible mb-6">
                                <div className="flex items-center justify-between px-5 py-3 border-b border-slate-100 dark:border-slate-700 bg-slate-50 dark:bg-slate-800">
                                    <h3 className="text-sm font-bold text-slate-500 flex items-center gap-2">
                                        <CheckCircle className="w-4 h-4 text-slate-400" /> {t('dashboard.finished_today')}
                                    </h3>
                                </div>
                                <div className="p-4">
                                    <DataTable
                                        columns={columns}
                                        data={doneWorkers}
                                        searchable={true}
                                        searchPlaceholder={t('dashboard.search_finished_worker', 'Rechercher un travailleur terminé...')}
                                        pagination={true}
                                        itemsPerPage={5}
                                    />
                                </div>
                            </div>
                        )}
                    </>
                )
            })()}

            {/* Quick Actions */}
            {isLongTerm && (
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                <QuickAction icon={Clock} title={t('nav.timesheets')} desc={t('dashboard.view_timesheets')} color="bg-blue-500" onClick={() => navigate('/admin/timesheets')} />
                <QuickAction icon={BarChart3} title={t('nav.reports')} desc={t('dashboard.generate_report')} color="bg-indigo-500" onClick={() => navigate('/admin/reports')} />
                <QuickAction icon={Activity} title={t('nav.activities')} desc={t('dashboard.manage_catalog')} color="bg-violet-500" onClick={() => navigate('/admin/activities')} />
                <QuickAction icon={Users} title={t('nav.users')} desc={`${stats.total_users} ${t('users.total_label')}`} color="bg-slate-600" onClick={() => navigate('/admin/users')} />
            </div>
            )}

            {/* Worker Detail Drawer */}
            {selectedWorker && createPortal(
                <div className="fixed inset-0 z-[9999] flex">
                    <div className="flex-1 bg-black/50 backdrop-blur-sm" onClick={closeWorkerDetail} />
                    <div className="w-full max-w-lg bg-white dark:bg-slate-900 shadow-2xl overflow-y-auto" style={{ animation: 'slideInRight 0.25s ease-out' }}>
                        <div className="sticky top-0 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-700 px-6 py-4 flex items-center justify-between z-10">
                            <button onClick={closeWorkerDetail} className="flex items-center gap-2 text-sm text-slate-600 hover:text-slate-900 font-medium">
                                <ArrowLeft className="w-4 h-4" /> {t('common.back')}
                            </button>
                            <button onClick={closeWorkerDetail} className="p-1.5 hover:bg-slate-100 rounded-full"><X className="w-5 h-5 text-slate-400" /></button>
                        </div>

                        {detailLoading ? (
                            <div className="flex items-center justify-center py-20"><Loader2 className="w-8 h-8 animate-spin text-blue-500" /></div>
                        ) : workerDetail ? (
                            <div className="p-6 space-y-6">
                                {/* Worker Profile */}
                                <div className="flex items-center gap-4">
                                    <AvatarImg path={workerDetail.worker.avatar_path} name={workerDetail.worker.full_name} size="w-16 h-16" textSize="text-xl" />
                                    <div>
                                        <h2 
                                            className="text-xl font-bold text-slate-900 hover:text-blue-600 cursor-pointer transition-colors"
                                            onClick={() => navigate(`/admin/employees/${workerDetail.worker.id}`)}
                                        >
                                            {workerDetail.worker.full_name}
                                        </h2>
                                        <p className="text-sm text-slate-500">{workerDetail.worker.employee_code} • {workerDetail.worker.role_name}</p>
                                        <StatusBadge status={selectedWorker.status} is_on_break={selectedWorker.is_on_break} is_outside_geofence={selectedWorker.is_outside_geofence} gps_lost={selectedWorker.gps_lost} />
                                    </div>
                                </div>

                                {/* Contact */}
                                <div className="bg-slate-50 dark:bg-slate-800 rounded-xl p-4 space-y-2">
                                    {workerDetail.worker.phone && (
                                        <div className="flex items-center gap-3 text-sm">
                                            <Phone className="w-4 h-4 text-slate-400" />
                                            <a href={`tel:${workerDetail.worker.phone}`} className="text-blue-600 hover:underline">{workerDetail.worker.phone}</a>
                                        </div>
                                    )}
                                    {workerDetail.worker.email && (
                                        <div className="flex items-center gap-3 text-sm">
                                            <Mail className="w-4 h-4 text-slate-400" />
                                            <span className="text-slate-700">{workerDetail.worker.email}</span>
                                        </div>
                                    )}
                                </div>

                                {/* Today's Shift Summary */}
                                <div>
                                    <h3 className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-3">{t('dashboard.todays_shift')}</h3>
                                    <div className="grid grid-cols-3 gap-3">
                                        <div className="bg-blue-50 border border-blue-100 rounded-xl p-3 text-center">
                                            <div className="text-lg font-bold text-blue-600">{formatTime(getLiveHours(selectedWorker))}</div>
                                            <div className="text-[10px] text-blue-500 mt-0.5">{t('dashboard.hours_worked')}</div>
                                        </div>
                                        <div className="bg-orange-50 border border-orange-100 rounded-xl p-3 text-center">
                                            <div className="text-lg font-bold text-orange-600">{formatTime(selectedWorker.break_hours || 0)}</div>
                                            <div className="text-[10px] text-orange-500 mt-0.5">{t('dashboard.break')}</div>
                                        </div>
                                        <div className="bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl p-3 text-center">
                                            <div className="text-lg font-bold text-slate-700">
                                                {selectedWorker.check_in_time ? new Date(selectedWorker.check_in_time).toLocaleTimeString('fr-FR', { timeZone: 'Europe/Berlin',  hour: '2-digit', minute: '2-digit' }) : '—'}
                                            </div>
                                            <div className="text-[10px] text-slate-500 mt-0.5">{t('dashboard.check_in', 'Pointage')}</div>
                                        </div>
                                    </div>
                                </div>

                                {/* Today's Activities */}
                                {selectedWorker.activities && selectedWorker.activities.length > 0 && (
                                    <div>
                                        <h3 className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-3">{t('dashboard.reported_activities_today')}</h3>
                                        <div className="space-y-2">
                                            {selectedWorker.activities.map((act, i) => (
                                                <div key={i} className="flex items-center justify-between bg-violet-50 border border-violet-100 rounded-xl px-4 py-3">
                                                    <div>
                                                        <span className="text-sm font-medium text-slate-700">{act.name}</span>
                                                        {act.added_at && (
                                                            <span className="ml-2 text-[11px] text-slate-400">
                                                                {new Date(act.added_at).toLocaleTimeString('fr-FR', { timeZone: 'Europe/Berlin',  hour: '2-digit', minute: '2-digit' })}
                                                            </span>
                                                        )}
                                                    </div>
                                                    <span className="text-sm font-bold text-violet-600">{act.quantity} <span className="text-xs text-slate-400 font-normal">{act.unit_type}</span></span>
                                                </div>
                                            ))}
                                        </div>
                                    </div>
                                )}

                                {/* History Summary */}
                                <div className="grid grid-cols-2 gap-3">
                                    <div className="bg-indigo-50 border border-indigo-100 rounded-xl p-4 text-center">
                                        <div className="text-2xl font-bold text-indigo-600">{workerDetail.summary.total_days}</div>
                                        <div className="text-xs text-indigo-500 mt-1">{t('dashboard.total_days_worked')}</div>
                                    </div>
                                    <div className="bg-emerald-50 border border-emerald-100 rounded-xl p-4 text-center">
                                        <div className="text-2xl font-bold text-emerald-600">{formatTime(workerDetail.summary.total_hours)}</div>
                                        <div className="text-xs text-emerald-500 mt-1">{t('reports.total_hours')}</div>
                                    </div>
                                </div>

                                {/* Recent History */}
                                <div>
                                    <h3 className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-3">{t('dashboard.recent_timesheets')}</h3>
                                    <div className="space-y-2">
                                        {workerDetail.history.slice(0, 7).map((entry, i) => (
                                            <div key={i} className="bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl p-3">
                                                <div className="flex items-center justify-between mb-1">
                                                    <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                                                        {new Date(entry.date).toLocaleDateString('fr-FR', { timeZone: 'Europe/Berlin',  weekday: 'short', day: 'numeric', month: 'short' })}
                                                    </span>
                                                    <span className="text-sm font-bold text-blue-600">{formatTime(entry.worked_hours)}</span>
                                                </div>
                                                <div className="flex items-center gap-3 text-xs text-slate-500">
                                                    <span className="flex items-center gap-1"><Building2 className="w-3 h-3" /> {entry.site_name}</span>
                                                    {entry.check_in && <span className="flex items-center gap-1"><Clock className="w-3 h-3" /> {new Date(entry.check_in).toLocaleTimeString('fr-FR', { timeZone: 'Europe/Berlin',  hour: '2-digit', minute: '2-digit' })}</span>}
                                                </div>
                                                {entry.activities.length > 0 && (
                                                    <div className="flex flex-wrap gap-1 mt-2">
                                                        {entry.activities.map((a, j) => (
                                                            <span key={j} className="text-[11px] bg-blue-50 text-blue-600 px-2 py-0.5 rounded-full border border-blue-100">
                                                                {a.name}: {a.quantity} {a.unit_type}
                                                            </span>
                                                        ))}
                                                    </div>
                                                )}
                                            </div>
                                        ))}
                                    </div>
                                </div>
                            </div>
                        ) : (
                            <div className="flex items-center justify-center py-20 text-slate-400"><p>{t('common.error_loading', 'Erreur de chargement des données')}</p></div>
                        )}
                    </div>
                </div>,
                document.body
            )}
            
            {approveQuoteModal && createPortal(
                <div className="fixed inset-0 z-[99999] bg-slate-950/45 backdrop-blur-md flex items-center justify-center p-4">
                    <div className="bg-white dark:bg-slate-900 backdrop-blur-3xl saturate-150 rounded-[24px] shadow-[0_28px_64px_-12px_rgba(15,23,42,0.38),0_8px_24px_-4px_rgba(15,23,42,0.18),inset_0_1px_0_rgba(255,255,255,0.95)] max-w-md w-full border-[1.5px] border-slate-300/95 dark:border-slate-600/85 ring-1 ring-slate-900/10 overflow-hidden flex flex-col max-h-[90vh]">
                        <div className="flex justify-between items-center px-6 py-4 border-b border-slate-200/85 dark:border-slate-800 bg-[#F2F4F8] dark:bg-slate-800/80">
                            <h2 className="text-[17px] font-black text-slate-900 dark:text-white tracking-tight flex items-center gap-2.5">
                                <div className="w-8 h-8 rounded-full bg-emerald-100/90 text-emerald-600 border border-emerald-200/80 flex items-center justify-center shadow-2xs">
                                    <CheckCircle className="w-4 h-4" />
                                </div>
                                {t('overview.approve_quote_title', 'Approuver le Devis')}
                            </h2>
                            <button onClick={() => setApproveQuoteModal(null)} className="w-8 h-8 rounded-full bg-white hover:bg-slate-100 dark:bg-slate-700 border border-slate-300/80 flex items-center justify-center text-slate-500 shadow-2xs">
                                <X className="w-4 h-4" />
                            </button>
                        </div>
                        <div className="p-6 space-y-4 overflow-y-auto">
                            <p className="text-sm font-medium text-slate-600 dark:text-slate-400">
                                {t('overview.approve_quote_desc', 'Vous allez approuver ce devis. Le client recevra un email et un message WhatsApp avec le lien mis à jour.')}
                            </p>
                            
                            <div className="bg-blue-50 dark:bg-blue-900/20 p-3.5 rounded-[14px] text-sm border border-blue-200/80 dark:border-blue-800/30">
                                <strong>Client:</strong> {approveQuoteModal.client_name}<br />
                                <strong>Adresse:</strong> {approveQuoteModal.site_address}
                            </div>

                            <div className="grid grid-cols-2 gap-3">
                                <div>
                                    <label className="block text-xs font-bold text-slate-500 uppercase mb-1">{t('common.date', 'Date')} (Optionnel)</label>
                                    <input 
                                        type="date"
                                        value={approveQuoteForm.date}
                                        onChange={(e) => setApproveQuoteForm(prev => ({ ...prev, date: e.target.value }))}
                                        className="w-full px-3.5 py-2.5 bg-white dark:bg-slate-950 border border-slate-200/90 dark:border-slate-700 rounded-[13px] text-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                                    />
                                </div>
                                <div>
                                    <label className="block text-xs font-bold text-slate-500 uppercase mb-1">{t('common.time', 'Heure')} (Optionnel)</label>
                                    <input 
                                        type="time"
                                        value={approveQuoteForm.time}
                                        onChange={(e) => setApproveQuoteForm(prev => ({ ...prev, time: e.target.value }))}
                                        className="w-full px-3.5 py-2.5 bg-white dark:bg-slate-950 border border-slate-200/90 dark:border-slate-700 rounded-[13px] text-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                                    />
                                </div>
                            </div>
                            <div>
                                <label className="block text-xs font-bold text-slate-500 uppercase mb-1">Discount / Réduction (€) (Optionnel)</label>
                                <input 
                                    type="number"
                                    min="0"
                                    step="0.01"
                                    value={approveQuoteForm.discount}
                                    onChange={(e) => setApproveQuoteForm(prev => ({ ...prev, discount: e.target.value }))}
                                    className="w-full px-3.5 py-2.5 bg-white dark:bg-slate-950 border border-slate-200/90 dark:border-slate-700 rounded-[13px] text-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                                    placeholder="0"
                                />
                            </div>
                        </div>
                        <div className="px-6 py-4 border-t border-slate-200/85 dark:border-slate-800 bg-[#F2F4F8] dark:bg-slate-800/80 flex justify-end gap-3">
                            <button
                                onClick={() => setApproveQuoteModal(null)}
                                className="h-[42px] px-5 text-[14px] font-bold text-slate-700 dark:text-slate-300 bg-white border border-slate-300/90 hover:bg-slate-50 dark:bg-slate-800 dark:hover:bg-slate-700 rounded-[13px] shadow-2xs transition-all active:scale-[0.98]"
                                disabled={approveQuoteLoading}
                            >
                                {t('common.cancel', 'Annuler')}
                            </button>
                            <button
                                onClick={handleApproveQuoteSubmit}
                                disabled={approveQuoteLoading}
                                className="h-[42px] px-5 text-[14px] font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-[13px] transition-all shadow-[0_8px_18px_-4px_rgba(16,185,129,0.45)] active:scale-[0.98] flex items-center justify-center gap-2 min-w-[120px]"
                            >
                                {approveQuoteLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle className="w-4 h-4" />}
                                {t('common.confirm', 'Confirmer')}
                            </button>
                        </div>
                    </div>
                </div>,
                document.body
            )}

            {newQuotesAlert.length > 0 && createPortal(
                <div className="fixed inset-0 z-[99999] bg-slate-950/45 backdrop-blur-md flex items-center justify-center p-4">
                    <div className="bg-[#F2F4F8] dark:bg-slate-900 backdrop-blur-3xl saturate-150 rounded-[24px] shadow-[0_28px_64px_-12px_rgba(15,23,42,0.38),0_8px_24px_-4px_rgba(15,23,42,0.18),inset_0_1px_0_rgba(255,255,255,0.95)] max-w-sm w-full p-5 text-center border-[1.5px] border-slate-300/95 dark:border-slate-600/85 ring-1 ring-slate-900/10 animate-in fade-in zoom-in duration-200">
                        <div className="rounded-[16px] bg-white dark:bg-slate-800/90 border border-slate-200/90 dark:border-slate-700/85 p-5 shadow-xs mb-4">
                            <div className="w-12 h-12 bg-blue-100/90 dark:bg-blue-900/30 border border-blue-200/80 text-blue-600 dark:text-blue-400 rounded-full flex items-center justify-center mx-auto mb-3.5 shadow-2xs">
                                <ClipboardList className="w-6 h-6" />
                            </div>
                            <h3 className="text-[17px] font-black text-slate-900 dark:text-white tracking-tight mb-1.5">
                                {t('overview.new_quotes_title', 'Nouveaux Devis !')}
                            </h3>
                            <p className="text-[13.5px] font-medium text-slate-600 dark:text-slate-400 leading-relaxed">
                                {t('overview.new_quotes_desc', { defaultValue: 'Vous avez reçu {{num}} nouveau(x) devis. Voulez-vous les voir maintenant ?', num: newQuotesAlert.length })}
                            </p>
                        </div>
                        <div className="flex gap-2.5">
                            <button
                                onClick={() => setNewQuotesAlert([])}
                                className="flex-1 h-[44px] px-4 bg-white hover:bg-slate-50 border border-slate-300/90 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 font-bold text-[14px] rounded-[13px] shadow-2xs transition-all active:scale-[0.98]"
                            >
                                {t('common.dismiss', 'Ignorer')}
                            </button>
                            <button
                                onClick={() => {
                                    setNewQuotesAlert([])
                                    navigate('/admin/quotes')
                                }}
                                className="flex-1 h-[44px] px-4 bg-blue-600 hover:bg-blue-700 text-white font-bold text-[14px] rounded-[13px] shadow-[0_8px_18px_-4px_rgba(37,99,235,0.45)] transition-all active:scale-[0.98]"
                            >
                                {t('overview.go_to_quotes', 'Voir les devis')}
                            </button>
                        </div>
                    </div>
                </div>,
                document.body
            )}

            {rescheduleAlerts.length > 0 && createPortal(
                <div className="fixed inset-0 z-[99999] bg-slate-950/45 backdrop-blur-md flex items-center justify-center p-4">
                    <div className="bg-[#F2F4F8] dark:bg-slate-900 backdrop-blur-3xl saturate-150 rounded-[24px] shadow-[0_28px_64px_-12px_rgba(15,23,42,0.38),0_8px_24px_-4px_rgba(15,23,42,0.18),inset_0_1px_0_rgba(255,255,255,0.95)] max-w-sm w-full p-5 text-center border-[1.5px] border-slate-300/95 dark:border-slate-600/85 ring-1 ring-slate-900/10 animate-in fade-in zoom-in duration-200">
                        <div className="rounded-[16px] bg-white dark:bg-slate-800/90 border border-slate-200/90 dark:border-slate-700/85 p-5 shadow-xs mb-4">
                            <div className="w-12 h-12 bg-amber-100/90 dark:bg-amber-900/30 border border-amber-200/80 text-amber-600 dark:text-amber-400 rounded-full flex items-center justify-center mx-auto mb-3.5 shadow-2xs">
                                <AlertTriangle className="w-6 h-6" />
                            </div>
                            <h3 className="text-[17px] font-black text-slate-900 dark:text-white tracking-tight mb-1.5">
                                {t('overview.reschedule_title', 'Le client demande une reprogrammation !')}
                            </h3>
                            <p className="text-[13.5px] font-medium text-slate-600 dark:text-slate-400 leading-relaxed">
                                {t('overview.reschedule_desc', 'Le client a demandé une autre date pour le travail.')}
                            </p>
                        </div>
                        <div className="flex gap-2.5">
                            <button
                                onClick={() => setRescheduleAlerts(prev => prev.slice(1))}
                                className="flex-1 h-[44px] px-4 bg-white hover:bg-slate-50 border border-slate-300/90 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 font-bold text-[14px] rounded-[13px] shadow-2xs transition-all active:scale-[0.98]"
                            >
                                {t('common.dismiss', 'Ignorer')}
                            </button>
                            <button
                                onClick={() => {
                                    const woId = rescheduleAlerts[0].id
                                    setRescheduleAlerts(prev => prev.slice(1))
                                    navigate(`/admin/work-orders/${woId}`)
                                }}
                                className="flex-1 h-[44px] px-4 bg-amber-500 hover:bg-amber-600 text-white font-bold text-[14px] rounded-[13px] shadow-[0_8px_18px_-4px_rgba(245,158,11,0.45)] transition-all active:scale-[0.98]"
                            >
                                {t('overview.go_to_order', 'Voir la commande')}
                            </button>
                        </div>
                    </div>
                </div>,
                document.body
            )}

            {/* Map Modal for quick location view */}
            {mapModalData && createPortal(
                <div className="fixed inset-0 z-[99999] bg-slate-950/50 backdrop-blur-md flex items-center justify-center p-4">
                    <div className="bg-white dark:bg-slate-900 backdrop-blur-3xl saturate-150 rounded-[24px] border-[1.5px] border-slate-300/95 dark:border-slate-600/85 ring-1 ring-slate-900/10 shadow-[0_28px_64px_-12px_rgba(15,23,42,0.42)] w-full max-w-4xl overflow-hidden flex flex-col h-[80vh]">
                        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200/85 dark:border-slate-800 bg-[#F2F4F8] dark:bg-slate-800/80">
                            <h3 className="font-black text-slate-900 dark:text-white text-[16px] tracking-tight flex items-center gap-2.5">
                                <div className="w-8 h-8 rounded-full bg-blue-100/90 text-blue-600 border border-blue-200/80 flex items-center justify-center shadow-2xs">
                                    <MapPin className="w-4 h-4" />
                                </div>
                                {mapModalData.site_address}
                            </h3>
                            <button onClick={() => setMapModalData(null)} className="w-8 h-8 rounded-full bg-white hover:bg-slate-100 dark:bg-slate-700 border border-slate-300/80 flex items-center justify-center text-slate-500 shadow-2xs">
                                <X className="w-4 h-4" />
                            </button>
                        </div>
                        <div className="flex-1 w-full bg-slate-100 dark:bg-slate-800 relative z-0">
                            <MapView 
                                latitude={mapModalData.site_latitude || mapModalData.latitude}
                                longitude={mapModalData.site_longitude || mapModalData.longitude}
                                address={mapModalData.site_address}
                                height="100%"
                                zoom={12}
                                routeSegments={mapModalData.route_segments}
                                baseName="Base"
                            />
                        </div>
                    </div>
                </div>,
                document.body
            )}

            {showPendingQuotesModal && createPortal(
                <div className="fixed inset-0 z-[99999] flex items-center justify-center p-4 bg-slate-950/50 backdrop-blur-md">
                    <div className="bg-white dark:bg-slate-900 backdrop-blur-3xl saturate-150 rounded-[24px] shadow-[0_28px_64px_-12px_rgba(15,23,42,0.42)] w-full max-w-7xl 2xl:max-w-[1620px] h-[88vh] flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-200 border-[1.5px] border-slate-300/95 dark:border-slate-600/85 ring-1 ring-slate-900/10">
                        <div className="px-6 py-4 border-b border-slate-200/85 dark:border-slate-800 flex items-center justify-between bg-[#F2F4F8] dark:bg-slate-800/80 shrink-0">
                            <h2 className="text-[18px] font-black text-slate-900 dark:text-white tracking-tight flex items-center gap-2.5">
                                <div className="w-8 h-8 rounded-full bg-blue-100/90 text-blue-600 border border-blue-200/80 flex items-center justify-center shadow-2xs">
                                    <ClipboardList className="w-4 h-4" />
                                </div>
                                {t('overview.pending_quotes', 'Devis en attente')} ({pendingQuotes.length})
                            </h2>
                            <button 
                                onClick={() => setShowPendingQuotesModal(false)}
                                className="w-8 h-8 rounded-full bg-white hover:bg-slate-100 dark:bg-slate-700 border border-slate-300/80 flex items-center justify-center text-slate-500 transition-colors shadow-2xs"
                            >
                                <X className="w-4 h-4" />
                            </button>
                        </div>
                        <div className="flex-1 overflow-auto p-4 bg-slate-50/50 dark:bg-slate-900 custom-scrollbar">
                            <DataTable 
                                onRowClick={(row) => navigate(`/admin/work-orders/${row.id}`)}
                                data={pendingQuotes.slice().sort((a,b) => (starredQuotes.includes(b.id)?1:0) - (starredQuotes.includes(a.id)?1:0))}
                                columns={[
                                    { key: 'id', label: (
                                        <div className="flex flex-col leading-tight gap-0.5">
                                            <span>ID</span>
                                            <span>{t('common.date', 'Date')}</span>
                                        </div>
                                    ), sortable: true, sortValue: (row) => row.created_at, render: (row) => (
                                        <div>
                                            <div className="flex items-center gap-1.5 mb-0.5">
                                                {row.quote_number && (
                                                    row.source_system ? (
                                                        <span 
                                                            title={row.source_system.replace('_', ' ').toUpperCase()}
                                                            className={`px-2 py-0.5 rounded-full tabular-nums text-[11px] font-bold shrink-0 ${row.source_system.includes('we-r') || row.source_system.includes('calculator') ? 'bg-amber-100 text-amber-800' : 'bg-blue-100 text-blue-800'}`}
                                                        >
                                                            {row.quote_number}
                                                        </span>
                                                    ) : (
                                                        <span className="tabular-nums text-xs font-semibold text-blue-600">
                                                            {row.quote_number}
                                                        </span>
                                                    )
                                                )}
                                            </div>
                                            <div className="text-[10px] text-slate-500 flex items-center gap-1 flex-wrap">
                                                <span className="whitespace-nowrap">{row.created_at ? new Date(row.created_at).toLocaleString('ro-RO', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).replace(',', '') : '-'}</span>
                                            </div>
                                        </div>
                                    )},
                                    { key: 'client_name', label: (
                                        <div className="flex flex-col leading-tight gap-0.5">
                                            <span>{t('quotes.client', 'Client')}</span>
                                            <span>{t('quotes.requested_date', 'Date demandée')}</span>
                                        </div>
                                    ), sortable: true, render: (row) => (
                                        <div>
                                            <div className="font-semibold text-slate-900 dark:text-white">{row.client_name}</div>
                                            {row.approximate_date ? (
                                                <div className="text-[10px] text-blue-600 dark:text-blue-400 font-medium truncate max-w-[180px]" title={row.approximate_date}>
                                                    {row.approximate_date}
                                                </div>
                                            ) : !row.source_system ? (
                                                <div className="text-[10px] text-slate-400 italic">{t('quotes.manual', 'Manuel')}</div>
                                            ) : null}
                                        </div>
                                    )},
                                    { key: 'address', label: t('quotes.address', 'Adresse'), sortable: true, sortValue: (row) => row.site_address, render: (row) => (
                                        <div>
                                            <div className="flex items-center gap-1 text-xs text-slate-600 dark:text-slate-300 font-medium mb-0.5">
                                                <Phone className="w-3 h-3 text-slate-400 shrink-0" />
                                                <span>{row.client_phone || row.client_email || '-'}</span>
                                            </div>
                                            <div className="flex items-start gap-1">
                                                <MapPin className="w-3.5 h-3.5 text-slate-400 mt-0.5 shrink-0" />
                                                <span 
                                                    className="text-sm truncate max-w-[260px] xl:max-w-[360px] 2xl:max-w-[480px] hover:text-blue-600 hover:underline cursor-pointer" 
                                                    title={row.site_address}
                                                    onClick={(e) => {
                                                        e.stopPropagation();
                                                        if (row.site_latitude || row.site_address) setMapModalData(row);
                                                    }}
                                                >
                                                    {row.site_address || '-'}
                                                </span>
                                            </div>
                                        </div>
                                    )},
                                    { key: 'surface', label: (
                                        <div className="flex flex-col leading-tight gap-0.5">
                                            {t('quotes.surface_thickness', 'Surface / Épaisseur').split(' / ').map((text, i) => (
                                                <span key={i}>{text}</span>
                                            ))}
                                        </div>
                                    ), sortable: true, sortValue: (row) => row.volumes?.[0]?.quantity || 0, render: (row) => {
                                        const vol = row.volumes?.[0] || {};
                                        return (
                                            <div>
                                                <div className="font-semibold text-slate-700 dark:text-slate-200">{vol.quantity || 0} {vol.unit || 'm²'}</div>
                                                <div className="text-xs text-slate-500">{vol.thickness || 0} CM</div>
                                            </div>
                                        );
                                    }},
                                    { key: 'distance', label: (
                                        <div className="flex flex-col leading-tight gap-0.5">
                                            <span>{t('quotes.distance', 'Distance')}</span>
                                            <span>{t('quotes.sand', 'Sable')}</span>
                                        </div>
                                    ), sortable: true, sortValue: (row) => parseFloat(row.distance_km || 0), render: (row) => (
                                        <div>
                                            <div className="text-sm font-semibold text-slate-700 dark:text-slate-200">
                                                {row.distance_km ? `${parseFloat(row.distance_km).toFixed(1)} km` : '-'}
                                            </div>
                                            {row.route_sand_kg ? (
                                                <div className="text-xs text-amber-600 font-medium whitespace-nowrap">
                                                    {(row.route_sand_kg / 1000).toFixed(1)} {t('quotes.tons_sand', 't sable')}
                                                </div>
                                            ) : null}
                                        </div>
                                    )},
                                    { key: 'price', label: t('quotes.price', 'Prix (€)'), sortable: true, sortValue: (row) => parseFloat(row.estimated_price || 0), render: (row) => (
                                        <div>
                                            <div className="font-bold text-slate-900 dark:text-white whitespace-nowrap">
                                                {row.estimated_price ? `${parseFloat(row.estimated_price).toLocaleString('fr-FR', { minimumFractionDigits: 2 })} €` : '-'}
                                            </div>
                                        </div>
                                    )},
                                    { key: 'actions', label: t('common.actions', 'Actions'), render: (row) => (
                                        <div className="flex items-center gap-1.5">
                                            <button
                                                title={t('quotes.star', 'Favori')}
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    toggleStar(row.id);
                                                }}
                                                className={`w-8 h-8 flex items-center justify-center border border-slate-200 dark:border-slate-700 rounded-full transition-colors ${starredQuotes.includes(row.id) ? 'text-amber-500 bg-amber-50 border-amber-200 dark:bg-amber-950/40 dark:border-amber-700' : 'text-slate-400 hover:text-amber-500 hover:bg-slate-50 dark:hover:bg-slate-800'}`}
                                            >
                                                <Star className={`w-4 h-4 ${starredQuotes.includes(row.id) ? 'fill-current' : ''}`} />
                                            </button>
                                            <button
                                                title={t('quotes.copy_link', 'Copier le lien')}
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    navigator.clipboard.writeText(`${window.location.origin}/confirm/${row.token}`);
                                                    showToast(t('quotes.link_copied', 'Lien copié!'), 'success');
                                                }}
                                                className="w-8 h-8 flex items-center justify-center border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-full transition-colors"
                                            >
                                                <Copy className="w-4 h-4" />
                                            </button>
                                            <button
                                                title={t('overview.send_to_planning', 'Planifier dans le calendrier')}
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    const todayStr = new Date().toISOString().split('T')[0];
                                                    const initialDate = row.approximate_date 
                                                        ? row.approximate_date.split('T')[0] 
                                                        : (row.start_date ? row.start_date.split('T')[0] : todayStr);
                                                    setPlanningForm({
                                                        date: initialDate,
                                                        time: (row.start_time || '').substring(0, 5) || '07:00',
                                                        teamId: row.assigned_team_id ? String(row.assigned_team_id) : ''
                                                    });
                                                    setPlanningModal(row);
                                                }}
                                                className="w-8 h-8 flex items-center justify-center border border-emerald-200 dark:border-emerald-800/70 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-600 dark:text-emerald-400 hover:text-emerald-700 hover:bg-emerald-100 rounded-full transition-colors"
                                            >
                                                <CalendarDays className="w-4 h-4" />
                                            </button>
                                            <button
                                                title={t('overview.view_order_details', 'Voir les détails')}
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    navigate(`/admin/work-orders/${row.id}`);
                                                }}
                                                className="w-8 h-8 flex items-center justify-center border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-full transition-colors"
                                            >
                                                <Eye className="w-4 h-4" />
                                            </button>
                                            <button
                                                title={t('quotes.delete_quote', 'Supprimer le devis')}
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    setQuoteToDelete(row);
                                                }}
                                                className="w-8 h-8 flex items-center justify-center border border-rose-200 dark:border-rose-800/70 bg-rose-50/70 dark:bg-rose-950/40 text-rose-600 dark:text-rose-400 hover:text-white hover:bg-rose-600 hover:border-rose-600 rounded-full transition-colors"
                                            >
                                                <Trash2 className="w-4 h-4" />
                                            </button>
                                        </div>
                                    )}
                                ]}
                            />
                        </div>
                    </div>
                </div>,
                document.body
            )}

            {quoteToDelete && createPortal(
                <div
                    className="fixed inset-0 z-[99999] flex items-center justify-center bg-slate-950/45 backdrop-blur-md p-4 animate-in fade-in duration-200"
                    onClick={() => !isDeletingQuote && setQuoteToDelete(null)}
                >
                    <div
                        className="w-full max-w-[380px] rounded-[24px] bg-[#F2F4F8] dark:bg-slate-900 text-slate-900 dark:text-white backdrop-blur-3xl saturate-150 border-[1.5px] border-slate-300/95 dark:border-slate-600/85 ring-1 ring-slate-900/10 dark:ring-white/10 shadow-[0_28px_64px_-12px_rgba(15,23,42,0.38),0_8px_24px_-4px_rgba(15,23,42,0.18),inset_0_1px_0_rgba(255,255,255,0.95)] p-3.5 overflow-hidden animate-in zoom-in-95 duration-200"
                        onClick={e => e.stopPropagation()}
                    >
                        <div className="rounded-[16px] bg-white dark:bg-slate-800/90 border border-slate-200/90 dark:border-slate-700/85 shadow-[0_1px_2px_rgba(15,23,42,0.05)] p-5 text-center">
                            <div className="w-12 h-12 rounded-full bg-rose-500/15 dark:bg-rose-500/20 border border-rose-500/25 text-rose-600 dark:text-rose-400 flex items-center justify-center mx-auto mb-3.5">
                                <Trash2 className="w-5 h-5" />
                            </div>
                            <h3 className="font-bold text-[17px] tracking-tight text-slate-900 dark:text-white leading-snug">
                                {t('quotes.delete_confirm_title', 'Confirmer la suppression du devis')}
                            </h3>
                            {quoteToDelete.quote_number && (
                                <span className="inline-block mt-1 px-2.5 py-0.5 rounded-full bg-rose-500/10 border border-rose-500/20 text-[11px] font-semibold text-rose-600 dark:text-rose-400 tabular-nums">
                                    {quoteToDelete.quote_number}
                                </span>
                            )}
                            <p className="text-[13px] text-slate-500 dark:text-slate-400 leading-relaxed mt-2">
                                {t('quotes.delete_confirm_msg', 'Êtes-vous sûr de vouloir supprimer définitivement ce devis ? Toutes les données associées seront supprimées de façon irréversible.')}
                            </p>
                            <div className="mt-3.5 p-3 rounded-[13px] bg-slate-50 dark:bg-slate-900/70 border border-slate-200/90 dark:border-slate-700/70 space-y-1 text-left text-xs">
                                <div className="font-bold text-slate-900 dark:text-white text-[13.5px]">
                                    {quoteToDelete.client_name || t('common.unknown_client', 'Client Inconnu')}
                                </div>
                                {quoteToDelete.site_address && (
                                    <div className="text-slate-500 dark:text-slate-400 flex items-center gap-1.5 truncate">
                                        <MapPin className="w-3.5 h-3.5 text-rose-500 shrink-0" />
                                        <span className="truncate">{quoteToDelete.site_address}</span>
                                    </div>
                                )}
                                {quoteToDelete.volumes?.[0]?.quantity && (
                                    <div className="text-slate-600 dark:text-slate-300 font-semibold pt-0.5 tabular-nums">
                                        {quoteToDelete.volumes[0].quantity} m² · {quoteToDelete.volumes[0].thickness || 0} cm
                                        {quoteToDelete.estimated_price ? ` — ${parseFloat(quoteToDelete.estimated_price).toLocaleString('fr-FR', { minimumFractionDigits: 2 })} €` : ''}
                                    </div>
                                )}
                            </div>
                        </div>
                        <div className="mt-3 flex items-center gap-2.5">
                            <button
                                type="button"
                                disabled={isDeletingQuote}
                                onClick={() => setQuoteToDelete(null)}
                                className="flex-1 h-10 px-4 bg-white hover:bg-slate-100 dark:bg-slate-800 dark:hover:bg-slate-700 border border-slate-300/90 dark:border-slate-600/80 rounded-[14px] text-[13.5px] font-semibold text-slate-700 dark:text-slate-200 transition-all cursor-pointer"
                            >
                                {t('common.cancel', 'Annuler')}
                            </button>
                            <button
                                type="button"
                                disabled={isDeletingQuote}
                                onClick={handleConfirmDeleteQuote}
                                className="flex-1 h-10 px-4 bg-rose-600 hover:bg-rose-700 disabled:opacity-50 rounded-[14px] text-[13.5px] font-semibold text-white flex items-center justify-center gap-1.5 transition-all shadow-sm shadow-rose-600/20 cursor-pointer"
                            >
                                {isDeletingQuote ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                                {t('common.delete', 'Supprimer')}
                            </button>
                        </div>
                    </div>
                </div>,
                document.body
            )}

            {planningModal && createPortal(
                <div
                    className="fixed inset-0 z-[99999] flex items-center justify-center bg-slate-950/45 backdrop-blur-md p-4 animate-in fade-in duration-200"
                    onClick={() => setPlanningModal(null)}
                >
                    <div
                        className="w-full max-w-[400px] rounded-[24px] bg-[#F2F4F8] dark:bg-slate-900 text-slate-900 dark:text-white backdrop-blur-3xl saturate-150 border-[1.5px] border-slate-300/95 dark:border-slate-600/85 ring-1 ring-slate-900/10 dark:ring-white/10 shadow-[0_28px_64px_-12px_rgba(15,23,42,0.38),0_8px_24px_-4px_rgba(15,23,42,0.18),inset_0_1px_0_rgba(255,255,255,0.95)] p-3.5 overflow-hidden animate-in zoom-in-95 duration-200"
                        onClick={e => e.stopPropagation()}
                    >
                        <div className="px-1.5 pb-2.5 flex items-center justify-between gap-2">
                            <div className="min-w-0">
                                <div className="text-[11px] font-semibold text-emerald-600 dark:text-emerald-400 flex items-center gap-1.5">
                                    <CalendarDays className="w-3.5 h-3.5 shrink-0" />
                                    <span>{t('overview.send_to_planning', 'Planifier dans le calendrier')}</span>
                                </div>
                                <div className="font-bold text-slate-900 dark:text-white text-[16px] tracking-tight truncate">
                                    {planningModal.client_name || planningModal.title}
                                </div>
                                {planningModal.site_address && (
                                    <div className="text-[12px] text-slate-500 dark:text-slate-400 truncate flex items-center gap-1">
                                        <MapPin className="w-3 h-3 shrink-0" />
                                        <span className="truncate">{planningModal.site_address}</span>
                                    </div>
                                )}
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                                <button
                                    type="button"
                                    onClick={() => {
                                        const targetId = planningModal.id;
                                        setPlanningModal(null);
                                        navigate(`/admin/work-orders/${targetId}`);
                                    }}
                                    className="h-7 px-2.5 rounded-full bg-white hover:bg-slate-100 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 hover:text-sky-600 dark:text-slate-200 text-xs font-semibold flex items-center gap-1 border border-slate-300/80 dark:border-slate-700 transition-colors cursor-pointer"
                                    title={t('overview.view_order_details', 'Voir les détails')}
                                >
                                    <Eye className="w-3.5 h-3.5" />
                                    <span>{t('common.details', 'Détails')}</span>
                                </button>
                                <button 
                                    type="button"
                                    onClick={() => setPlanningModal(null)} 
                                    className="w-7 h-7 rounded-full bg-white hover:bg-slate-100 dark:bg-slate-800 dark:hover:bg-slate-700 border border-slate-300/80 dark:border-slate-700 text-slate-500 flex items-center justify-center transition-colors cursor-pointer"
                                >
                                    <X className="w-4 h-4" />
                                </button>
                            </div>
                        </div>
                        <form onSubmit={handleSendQuoteToPlanning}>
                            <div className="rounded-[16px] bg-white dark:bg-slate-800/90 border border-slate-200/90 dark:border-slate-700/85 shadow-[0_1px_2px_rgba(15,23,42,0.05)] p-4 space-y-3.5">
                                {planningModal.volumes?.[0]?.quantity ? (
                                    <div className="px-3 py-2 bg-emerald-500/10 border border-emerald-500/20 rounded-[12px] flex items-center justify-between text-xs">
                                        <span className="text-emerald-800 dark:text-emerald-300 font-semibold">{t('quotes.surface_thickness', 'Surface / Épaisseur')}</span>
                                        <span className="font-bold text-emerald-900 dark:text-emerald-200 tabular-nums">
                                            {planningModal.volumes[0].quantity} m² · {planningModal.volumes[0].thickness || 5} cm
                                        </span>
                                    </div>
                                ) : null}

                                <div>
                                    <label className="block text-[12px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                                        {t('common.date', 'Date')} *
                                    </label>
                                    <input
                                        type="date"
                                        required
                                        value={planningForm.date}
                                        onChange={e => setPlanningForm(p => ({ ...p, date: e.target.value }))}
                                        className="w-full px-3 py-2 border border-slate-300/90 dark:border-slate-700 rounded-[12px] text-sm font-medium text-slate-900 dark:text-white bg-slate-50 dark:bg-slate-950 focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-500 outline-none"
                                    />
                                </div>
                                <div>
                                    <label className="block text-[12px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                                        {t('dashboard.quick_create.time', 'Heure de début')}
                                    </label>
                                    <input
                                        type="time"
                                        value={planningForm.time}
                                        onChange={e => setPlanningForm(p => ({ ...p, time: e.target.value }))}
                                        className="w-full px-3 py-2 border border-slate-300/90 dark:border-slate-700 rounded-[12px] text-sm font-medium text-slate-900 dark:text-white bg-slate-50 dark:bg-slate-950 focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-500 outline-none"
                                    />
                                </div>
                                <div>
                                    <label className="block text-[12px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                                        {t('dashboard.quick_create.allocated_team', 'Équipe')}
                                    </label>
                                    <select
                                        value={planningForm.teamId}
                                        onChange={e => setPlanningForm(p => ({ ...p, teamId: e.target.value }))}
                                        className="w-full px-3 py-2 border border-slate-300/90 dark:border-slate-700 rounded-[12px] text-sm font-medium text-slate-900 dark:text-white bg-slate-50 dark:bg-slate-950 focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-500 outline-none"
                                    >
                                        <option value="">{t('dashboard.quick_create.no_team', '— Non assigné —')}</option>
                                        {teams.map(t => (
                                            <option key={t.id} value={String(t.id)}>{t.name}</option>
                                        ))}
                                    </select>
                                </div>
                            </div>

                            <div className="mt-3 flex gap-2.5">
                                <button
                                    type="button"
                                    onClick={() => setPlanningModal(null)}
                                    className="flex-1 h-10 px-4 bg-white hover:bg-slate-100 dark:bg-slate-800 dark:hover:bg-slate-700 border border-slate-300/90 dark:border-slate-600/80 rounded-[14px] text-[13.5px] font-semibold text-slate-700 dark:text-slate-200 transition-all cursor-pointer"
                                >
                                    {t('common.cancel', 'Annuler')}
                                </button>
                                <button
                                    type="submit"
                                    disabled={isSendingPlanning || !planningForm.date}
                                    className="flex-1 h-10 px-4 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 rounded-[14px] text-[13.5px] font-semibold text-white flex items-center justify-center gap-1.5 transition-all shadow-sm shadow-emerald-600/20 cursor-pointer"
                                >
                                    {isSendingPlanning ? <Loader2 className="w-4 h-4 animate-spin" /> : <CalendarDays className="w-4 h-4" />}
                                    {t('overview.send_to_planning', 'Planifier')}
                                </button>
                            </div>
                        </form>
                    </div>
                </div>,
                document.body
            )}

            <style>{`
                @keyframes slideInRight { from { transform: translateX(100%); } to { transform: translateX(0); } }
                @keyframes slideInUp { from { transform: translateY(10px); opacity: 0; } to { transform: translateY(0); opacity: 1; } }
            `}</style>
        </div>
    )
}

/* ─── Helper Components ─── */

function AvatarImg({ path, name, size = 'w-8 h-8', textSize = 'text-xs' }) {
    if (path) {
        return (
            <div className={`shrink-0 group flex items-center justify-center`}>
                <img 
                    src={path.startsWith('http') ? path : `${import.meta.env.VITE_API_URL?.replace('/api', '') || ''}${path}`} 
                    alt="" 
                    className={`${size} rounded-xl object-cover object-[center_20%] ring-1 ring-slate-200 dark:ring-slate-700 shrink-0 relative z-0 hover:z-50 transition-transform duration-200 hover:scale-[2.5] hover:shadow-2xl`} 
                    onError={(e) => { e.target.style.display = 'none'; e.target.nextElementSibling.style.display = 'flex' }} 
                />
                <div className={`${size} rounded-xl bg-slate-100 dark:bg-slate-800 items-center justify-center font-bold ${textSize} text-slate-500 shrink-0 hidden`}>
                    {name?.substring(0, 2).toUpperCase() || 'W'}
                </div>
            </div>
        )
    }
    return (
        <div className={`${size} rounded-xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center font-bold ${textSize} text-slate-500 shrink-0`}>
            {name?.substring(0, 2).toUpperCase() || 'W'}
        </div>
    )
}

function StatusBadge({ status, is_on_break, is_outside_geofence, gps_lost }) {
    const { t } = useTranslation()
    if (status === 'geofence' || is_outside_geofence) {
        return <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-semibold bg-red-100 text-red-700"><ShieldAlert className="w-3 h-3" /> {t('dashboard.outside_zone')}</span>
    }
    if (status === 'gps_pierdut' || gps_lost) {
        return <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-semibold bg-amber-100 text-amber-700"><WifiOff className="w-3 h-3" /> {t('dashboard.gps_lost')}</span>
    }
    if (status === 'pauză' || is_on_break) {
        return <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-semibold bg-orange-100 text-orange-700"><Coffee className="w-3 h-3" /> {t('dashboard.on_break_status')}</span>
    }
    if (status === 'terminat') {
        return <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-semibold bg-slate-100 text-slate-600"><CheckCircle className="w-3 h-3" /> {t('dashboard.done')}</span>
    }
    return <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-semibold bg-green-100 text-green-700"><span className="w-1.5 h-1.5 rounded-full bg-green-500 animate-pulse" /> {t('dashboard.working')}</span>
}


function QuickAction({ icon: Icon, title, desc, color, onClick }) {
    return (
        <div onClick={onClick} className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-700 p-4 cursor-pointer hover:shadow-lg hover:scale-[1.02] transition-all shadow-md">
            <div className="flex items-start gap-3">
                <div className={`p-2 ${color} rounded-full`}>
                    <Icon className="w-4 h-4 text-white" />
                </div>
                <div className="flex-1 min-w-0">
                    <h4 className="text-sm font-semibold text-slate-900">{title}</h4>
                    <p className="text-xs text-slate-500 truncate">{desc}</p>
                </div>
            </div>
        </div>
    )
}
