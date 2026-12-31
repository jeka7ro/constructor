import { useAuthStore } from '../../store/authStore';
import { getPrice, buildQuoteItems } from "../../utils/pricingEngine";
import { calculatePurPrice, calculateLegacyPurPrice, getPurOptionPrice, isLegacyPurSnapshot } from "../../utils/purPricing";
import { estimateOnSiteWorkMinutes, formatMinutesHM } from "../../utils/workDurationEstimator";
import { useState, useEffect, useCallback, useRef, Fragment } from 'react'
import { createPortal } from 'react-dom'
import { SAND_STATIONS } from '../../data/sandStations'
import { useNavigate, useParams, useLocation } from 'react-router-dom'
import {
    ChevronLeft, ClipboardList, MapPin, User, Calendar, Clock,
    Package, Camera, Edit2, Timer, AlertCircle, AlertTriangle, FileText,
    Navigation, Send, Play, Ban, CheckCircle, CheckCircle2,
    Circle, Users, Wrench, BarChart2, ExternalLink, Activity, Paperclip, ImageIcon, Download, Share2, Layers, X, Calculator, CalendarDays, Trash2, Link, RefreshCw, ChevronRight, XCircle, Building2, MessageSquare, EyeOff, Globe, Eye, Mail, Smile, Copy, Check, CheckCheck, ShieldCheck, Plus, Loader2, Truck, Sparkles, Mic, Square
} from 'lucide-react'
import PdfThumbnail from '../../components/PdfThumbnail'
import DocumentPreviewModal from '../../components/DocumentPreviewModal'
import ConfirmModal from '../../components/ConfirmModal'
import api from '../../lib/api'
import MapView from '../../components/MapView'
import {
    BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer,
    PieChart, Pie, Cell
} from 'recharts'
import { useTenantStore } from '../../store/tenantStore';
import { useTranslation } from 'react-i18next'
import HourlyWeather from '../../components/HourlyWeather'
import StreetViewPhotos from '../../components/StreetViewPhotos'
import AddressAutocomplete from '../../components/AddressAutocomplete'
import PricingAuditModal from '../../components/PricingAuditModal'
import DateMismatchGuardModal, { getReminderDateMismatch, parseFlexDate } from '../../components/DateMismatchGuardModal'
import { prunePlanningCaches } from '../../utils/planningCache'

// ─── Status config ─────────────────────────────────────────────────────────────
const getStatusConfig = (t) => ({
    draft:       { label: t('common.new', 'Nouveau'),        color: 'bg-slate-100 text-slate-600 dark:bg-slate-700 dark:text-slate-300', dot: 'bg-slate-400',   icon: Circle },
    sent:        { label: t('work_orders.status_sent', 'Envoyée'),      color: 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400', dot: 'bg-amber-500', icon: Send },
    confirmed:   { label: t('work_orders.status_confirmed', 'Confirmée'),   color: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400', dot: 'bg-emerald-500', icon: CheckCircle2 },
    in_progress: { label: t('work_orders.status_in_progress', 'En exécution'),  color: 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400', dot: 'bg-blue-500',   icon: Play },
    completed:   { label: t('common.completed', 'Terminée'),   color: 'bg-violet-100 text-violet-700 dark:bg-violet-900/30 dark:text-violet-400', dot: 'bg-violet-500', icon: CheckCircle },
    cancelled:   { label: t('common.cancelled', 'Annulée'),      color: 'bg-red-100 text-red-600 dark:bg-red-900/30 dark:text-red-400', dot: 'bg-red-500',       icon: Ban },
})
const PIE_COLORS = ['#6366f1', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#06b6d4']
const getStepLabels = (t) => [
    { key: 'draft',       label: t('common.created', 'Créée'),      icon: FileText },
    { key: 'sent',        label: t('work_orders.status_sent', 'Envoyée'),      icon: Send },
    { key: 'confirmed',   label: t('work_orders.status_confirmed', 'Confirmée'),   icon: CheckCircle2 },
    { key: 'in_progress', label: t('work_orders.status_in_progress', 'En exécution'),  icon: Play },
    { key: 'completed',   label: t('common.completed', 'Terminée'),   icon: CheckCircle },
]
const STATUS_ORDER = ['draft', 'sent', 'confirmed', 'in_progress', 'completed']

const fmt     = (d) => d ? new Date(d).toLocaleDateString('ro-RO', { day: '2-digit', month: 'short', year: 'numeric' }) : '—'
const fmtTime = (d) => d ? new Date(d).toLocaleTimeString('ro-RO', { hour: '2-digit', minute: '2-digit' }) : '—'
const fmtFull = (d) => d ? `${fmt(d)} ${fmtTime(d)}` : '—'

const getLanguageFlag = (lang) => {
    const l = lang?.toLowerCase();
    if (l === 'ro') return '';
    if (l === 'fr') return '';
    if (l === 'en') return '';
    if (l === 'de') return '';
    if (l === 'it') return '';
    if (l === 'es') return '';
    if (l === 'nl') return '';
    return l ? l.toUpperCase() : '';
};

// ─── Sub-components (Apple HIG Compact Space-Optimized Craft) ─────────────────
function KPI({ icon: Icon, label, value, sub, color = 'blue', iconColor }) {
    const tone = {
        blue:   { bg: 'bg-sky-50 dark:bg-sky-950/60 border-sky-200/70 dark:border-sky-800/60',       icon: 'text-sky-600 dark:text-sky-400',     pill: 'bg-sky-500/12 text-sky-700 dark:text-sky-300' },
        green:  { bg: 'bg-emerald-50 dark:bg-emerald-950/60 border-emerald-200/70 dark:border-emerald-800/60', icon: 'text-emerald-600 dark:text-emerald-400', pill: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300' },
        purple: { bg: 'bg-indigo-50 dark:bg-indigo-950/60 border-indigo-200/70 dark:border-indigo-800/60',  icon: 'text-indigo-600 dark:text-indigo-400',  pill: 'bg-indigo-500/12 text-indigo-700 dark:text-indigo-300' },
        amber:  { bg: 'bg-amber-50 dark:bg-amber-950/60 border-amber-200/70 dark:border-amber-800/60',   icon: 'text-amber-600 dark:text-amber-400',   pill: 'bg-amber-500/12 text-amber-800 dark:text-amber-300' },
        slate:  { bg: 'bg-slate-100 dark:bg-slate-800 border-slate-200/80 dark:border-slate-700',   icon: 'text-slate-600 dark:text-slate-300',   pill: 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300' },
        rose:   { bg: 'bg-rose-50 dark:bg-rose-950/60 border-rose-200/70 dark:border-rose-800/60',    icon: 'text-rose-600 dark:text-rose-400',    pill: 'bg-rose-500/12 text-rose-700 dark:text-rose-300' },
    }
    const cfg = tone[color] || tone.blue
    return (
        <div className="rounded-2xl bg-white dark:bg-slate-900 px-3.5 py-2.5 border border-slate-200/90 dark:border-slate-800 shadow-[0_2px_8px_-2px_rgba(15,23,42,0.05)] flex items-center gap-3 min-w-0">
            <div className={`w-9 h-9 rounded-xl border ${cfg.bg} flex items-center justify-center shrink-0`}>
                <Icon className={`w-4.5 h-4.5 ${cfg.icon}`} color={iconColor} />
            </div>
            <div className="min-w-0 flex-1">
                <div className="text-[17px] font-black tracking-tight text-slate-950 dark:text-white leading-tight truncate tabular-nums">
                    {value}
                </div>
                <div className="flex items-center gap-1.5 mt-0.5 min-w-0">
                    <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider truncate">
                        {label}
                    </span>
                    {sub && (
                        <span className="text-[11px] font-semibold text-slate-400 dark:text-slate-500 truncate">
                            ({sub})
                        </span>
                    )}
                </div>
            </div>
        </div>
    )
}

function TruckSVG({ color = 'currentColor', className = 'w-4 h-4' }) {
    return (
        <svg className={className} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
            <rect x="1" y="3" width="15" height="13" rx="1" />
            <path d="M16 8h4l3 5v4h-7V8z" />
            <circle cx="5.5" cy="18.5" r="2.5" />
            <circle cx="18.5" cy="18.5" r="2.5" />
        </svg>
    )
}

function Section({ className = '', contentClassName = '', icon: Icon, title, children, headerRight }) {
    return (
        <div className={`bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/90 dark:border-slate-800 shadow-[0_2px_10px_-3px_rgba(15,23,42,0.05)] flex flex-col overflow-hidden ${className}`}>
            <div className="px-4 py-2.5 bg-slate-50/70 dark:bg-slate-800/50 border-b border-slate-200/80 dark:border-slate-800 flex items-center justify-between shrink-0">
                <div className="flex items-center gap-2.5">
                    <span className="w-7 h-7 rounded-lg bg-sky-500/15 dark:bg-sky-950/60 border border-sky-500/25 dark:border-sky-800/60 flex items-center justify-center text-[color:var(--tenant-bg)] dark:text-sky-400 shrink-0">
                        <Icon className="w-4 h-4" />
                    </span>
                    <h2 className="font-extrabold text-slate-800 dark:text-slate-100 text-[14px] uppercase tracking-wider">{title}</h2>
                </div>
                {headerRight && <div>{headerRight}</div>}
            </div>
            <div className={`p-4 flex-1 ${contentClassName}`}>{children}</div>
        </div>
    )
}

function Row({ label, value, mono }) {
    return (
        <div className="flex flex-row items-baseline justify-between py-1.5 sm:py-2 border-b border-slate-100 dark:border-slate-700/50 last:border-0 gap-2 sm:gap-3">
            <span className="text-[11px] sm:text-[11.5px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-wider shrink-0 max-w-[44%] sm:w-44 truncate">{label}</span>
            <span className={`text-[13px] sm:text-[14.5px] font-bold text-slate-800 dark:text-slate-200 text-right ${mono ? 'tabular-nums' : ''} break-words whitespace-pre-line min-w-0 flex-1`}>{value || '—'}</span>
        </div>
    )
}

function NavButtons({ lat, lon, address }) {
    const dest     = lat && lon ? `${lat},${lon}` : null
    const destEnc  = address ? encodeURIComponent(address) : null

    const googleUrl = dest
        ? `https://www.google.com/maps/dir/?api=1&destination=${dest}&travelmode=driving`
        : destEnc ? `https://www.google.com/maps/dir/?api=1&destination=${destEnc}&travelmode=driving` : null

    const wazeUrl = dest
        ? `https://waze.com/ul?ll=${dest}&navigate=yes`
        : destEnc ? `https://waze.com/ul?q=${destEnc}&navigate=yes` : null

    const appleUrl = dest
        ? `https://maps.apple.com/?daddr=${dest}&dirflg=d`
        : destEnc ? `https://maps.apple.com/?daddr=${destEnc}&dirflg=d` : null

    if (!googleUrl) return null

    return (
        <>
            {googleUrl && (
                <a href={googleUrl} target="_blank" rel="noreferrer"
                    className="flex justify-center items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-blue-600 text-white text-[11px] font-bold hover:bg-blue-700 active:scale-95 transition-all shadow-sm shadow-blue-500/20 whitespace-nowrap">
                    <svg className="w-3 h-3 shrink-0" viewBox="0 0 24 24" fill="currentColor">
                        <path d="M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7zm0 9.5c-1.38 0-2.5-1.12-2.5-2.5s1.12-2.5 2.5-2.5 2.5 1.12 2.5 2.5-1.12 2.5-2.5 2.5z"/>
                    </svg>
                    Google
                </a>
            )}
            {wazeUrl && (
                <a href={wazeUrl} target="_blank" rel="noreferrer"
                    className="flex justify-center items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#05C8F7] text-white text-[11px] font-bold hover:bg-[#04b0d8] active:scale-95 transition-all shadow-sm shadow-cyan-400/20 whitespace-nowrap">
                    <svg className="w-3 h-3 shrink-0" viewBox="0 0 24 24" fill="currentColor">
                        <path d="M20.54 6.63C19.08 4.05 16.73 2.19 14 1.54V1.5c0-.83-.67-1.5-1.5-1.5S11 .67 11 1.5v.04C8.27 2.19 5.92 4.05 4.46 6.63A8.959 8.959 0 003 11c0 4.97 4.03 9 9 9s9-4.03 9-9c0-1.62-.43-3.14-1.46-4.37zM8.5 13c-.83 0-1.5-.67-1.5-1.5S7.67 10 8.5 10s1.5.67 1.5 1.5S9.33 13 8.5 13zm7 0c-.83 0-1.5-.67-1.5-1.5S14.67 10 15.5 10s1.5.67 1.5 1.5S16.33 13 15.5 13zm-3.5 4c-1.66 0-3-1.34-3-3h6c0 1.66-1.34 3-3 3z"/>
                    </svg>
                    Waze
                </a>
            )}
            {appleUrl && (
                <a href={appleUrl} target="_blank" rel="noreferrer"
                    className="flex justify-center items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-slate-800 dark:bg-slate-600 text-white text-[11px] font-bold hover:bg-slate-700 active:scale-95 transition-all shadow-sm whitespace-nowrap">
                    <TruckSVG color="white" className="w-3 h-3 shrink-0" />
                    Apple
                </a>
            )}
        </>
    )
}


// ─── Main Page ─────────────────────────────────────────────────────────────────
export default function WorkOrderDetail({ orderId, onBack, isEmbedded }) {
    const { user } = useAuthStore();
    const { tenant } = useTenantStore();
    const { t, i18n } = useTranslation()
    const params = useParams()
    const id = orderId || params.id
    const navigate = useNavigate()
    const location = useLocation()
    const goBack = () => {
        if (onBack) return onBack();
        const from = location.state?.from;
        if (from) navigate(from);
        else navigate(-1);
    };
    const quoteIds = location.state?.quoteIds || [];
    const currentIndex = quoteIds.findIndex(qid => String(qid) === String(id));
    const prevId = currentIndex > 0 ? quoteIds[currentIndex - 1] : null;
    const nextId = currentIndex >= 0 && currentIndex < quoteIds.length - 1 ? quoteIds[currentIndex + 1] : null;

    const [wo, setWo]           = useState(null)
    const [pricingSettings, setPricingSettings] = useState(null)
    const [sessions, setSessions] = useState(null)
    const [photos, setPhotos]   = useState([])

    const translateDynamicLabel = (text) => {
        if (!text) return '—';
        let res = text;
        if (/^[sșş]ap[aăâ]$/i.test(res)) return t('materials.chape', 'Chape');
        if (/[sșş]ap[aăâ]/i.test(res)) res = res.replace(/[sșş]ap[aăâ]/ig, t('materials.chape_inline', 'Chape'));
        if (/manoper[aă]/i.test(res)) res = res.replace(/manoper[aă]/ig, t('materials.workmanship', "Main-d'œuvre"));
        return res;
    };
    const [loading, setLoading] = useState(true)
    const [lightbox, setLightbox] = useState(null)
    // Sand stations — folosim lista hardcodata completa (aceleasi ca in Logistica)
    const [uploadingInvoice, setUploadingInvoice] = useState(false)
    const [invoiceNumberDraft, setInvoiceNumberDraft] = useState(null)
    const [savingInvoiceStatus, setSavingInvoiceStatus] = useState(false)
    // TVA toggle — NOT automatic, user controls it
    const [vatEnabled, setVatEnabled] = useState(false)
    const [vatType, setVatType] = useState('21') // '21', '6', '0'

    const [gpsArrival, setGpsArrival] = useState(null)
    const [loadingGpsArrival, setLoadingGpsArrival] = useState(false)

    useEffect(() => {
        if (!wo || wo.is_quote || !wo.start_date) return;
        let mounted = true;

        // 1. Prefer permanent GPS arrival/departure saved directly on work_order.prices (survives Flespi 14-day retention)
        const savedArr = wo.prices?.gps_arrived_at || null;
        const savedDep = wo.prices?.gps_departed_at || null;
        const savedDur = wo.prices?.gps_duration_minutes || null;
        const savedVeh = wo.prices?.gps_vehicle_name || null;

        if (savedArr) {
            setGpsArrival({
                arrived: savedArr,
                departed: savedDep,
                duration_min: savedDur,
                vehicle_name: savedVeh,
                from_db: true,
            });
            // If both arrival and departure are already saved in DB, zero Flespi calls needed!
            if (savedDep) {
                setLoadingGpsArrival(false);
                return;
            }
        }

        // 2. Fallback to Flespi daily verification only for orders within last 14 days missing departure/arrival in DB
        const woDateOnly = String(wo.start_date).split('T')[0];
        const ageDays = (Date.now() - new Date(`${woDateOnly}T12:00:00`).getTime()) / 86400000;
        if (ageDays > 14 || ageDays < -0.5) {
            setLoadingGpsArrival(false);
            return;
        }

        const fetchGps = async () => {
            setLoadingGpsArrival(true)
            try {
                const res = await api.get(`/admin/gps-verification/daily?date=${woDateOnly}`, { validateStatus: () => true })
                if (mounted && res.status === 200 && res.data.results) {
                    let foundWo = null;
                    for (const vehicleRes of res.data.results) {
                        if (vehicleRes.itinerary) {
                            const match = vehicleRes.itinerary.find(w => w.type === 'work_order' && (String(w.id) === String(wo.id) || w.name === wo.client_name))
                            if (match && match.arrived) {
                                foundWo = {
                                    ...match,
                                    vehicle_name: vehicleRes.driver_name || vehicleRes.vehicle_name || savedVeh || null,
                                };
                                break;
                            }
                        }
                    }
                    if (foundWo) {
                        setGpsArrival(prev => ({
                            arrived: foundWo.arrived || prev?.arrived || null,
                            departed: foundWo.departed || prev?.departed || null,
                            duration_min: foundWo.duration_min || prev?.duration_min || null,
                            vehicle_name: foundWo.vehicle_name || prev?.vehicle_name || null,
                        }))
                    }
                }
            } catch(e) {}
            if (mounted) setLoadingGpsArrival(false)
        }
        fetchGps()
        return () => { mounted = false }
    }, [wo?.id, wo?.start_date, wo?.assigned_team_id, wo?.client_name, wo?.is_quote, wo?.prices?.gps_arrived_at, wo?.prices?.gps_departed_at])
    const [signatureConfirm, setSignatureConfirm] = useState(false)
    const [previewAttachment, setPreviewAttachment] = useState(null)
    const [previewDocIndex, setPreviewDocIndex] = useState(null)
    const [showEmailPreview, setShowEmailPreview] = useState(false)
    const [emailPreviewContent, setEmailPreviewContent] = useState('')
    const [resendSendEmail, setResendSendEmail] = useState(true)
    const [resendSendWhatsapp, setResendSendWhatsapp] = useState(true)
    const [resendIsUpdated, setResendIsUpdated] = useState(false)
    const [isResendingQuote, setIsResendingQuote] = useState(false)
    const [emailPreviewLoading, setEmailPreviewLoading] = useState(false)
    const [fieldMeasureOpen, setFieldMeasureOpen] = useState(false)
    const [fieldMeasureStage, setFieldMeasureStage] = useState('morning')
    const [fieldMeasureSurface, setFieldMeasureSurface] = useState('')
    const [fieldMeasureThickness, setFieldMeasureThickness] = useState('')
    const [fieldMeasureSaving, setFieldMeasureSaving] = useState(false)

    const handleSaveFieldMeasurement = async () => {
        const surfVal = parseFloat(String(fieldMeasureSurface).replace(',', '.'))
        const thickVal = fieldMeasureThickness !== '' ? parseFloat(String(fieldMeasureThickness).replace(',', '.')) : null
        if (isNaN(surfVal) || surfVal <= 0) {
            showToast(t('site_logistics.invalid_surface', 'Veuillez saisir une surface valide (m²).'), 'error')
            return
        }
        setFieldMeasureSaving(true)
        try {
            const res = await api.post(`/admin/work-orders/${id}/field-measurement`, {
                stage: fieldMeasureStage,
                surface_m2: surfVal,
                thickness_cm: (thickVal && !isNaN(thickVal) && thickVal > 0) ? thickVal : null,
            })
            if (res.data?.work_order) {
                setWo(res.data.work_order)
            }
            setFieldMeasureOpen(false)
            setFieldMeasureSurface('')
            setFieldMeasureThickness('')
            const ga = res.data?.site_logistics?.grue_alert
            if (ga?.needs_grue) {
                showToast(
                    t('site_logistics.grue_toast', 'Alerte Grue : déficit de +{{deficit}} T ({{total}} T / {{cap}} T)', {
                        deficit: Number(ga.deficit_tons || 0).toFixed(1),
                        total: Number(ga.daily_total_sand_tons || 0).toFixed(1),
                        cap: Number(ga.truck_capacity_tons || 18),
                    }),
                    'error'
                )
            } else {
                showToast(t('site_logistics.saved_toast', 'Mesure terrain enregistrée.'), 'success')
            }
        } catch (err) {
            showToast(err?.response?.data?.detail || t('site_logistics.save_error', 'Erreur lors de la sauvegarde de la mesure.'), 'error')
        } finally {
            setFieldMeasureSaving(false)
        }
    }

    const openQuoteSendModal = async (forceUpdated = null) => {
        const hasEmail = Boolean(wo?.client_email || wo?.client?.email);
        const hasPhone = Boolean(wo?.client_phone || wo?.client?.phone);
        const alreadySent = Boolean(
            wo?.prices?.quote_last_sent_at
            || ['sent', 'confirmed', 'scheduled', 'in_progress'].includes(wo?.status)
            || wo?.prices?.disable_preferential_pricing
            || wo?.client_signature
            || wo?.confirmed_at
        );
        const defaultUpdated = forceUpdated !== null
            ? Boolean(forceUpdated)
            : Boolean(wo?.prices?.quote_unsent_changes && alreadySent);
        setResendSendEmail(hasEmail);
        setResendSendWhatsapp(hasPhone);
        setResendIsUpdated(defaultUpdated);
        setShowEmailPreview(true);
        setEmailPreviewLoading(true);
        try {
            const res = await api.get(`/admin/work-orders/${id}/email-preview`, {
                params: { is_updated: defaultUpdated }
            });
            setEmailPreviewContent(res.data.html);
        } catch (err) {
            showToast(t('work_order_detail.email_prev_err', 'Erreur lors de la prévisualisation de l\'email.'), 'error');
        } finally {
            setEmailPreviewLoading(false);
        }
    };

    const handleToggleResendUpdated = async (nextVal) => {
        setResendIsUpdated(nextVal);
        setEmailPreviewLoading(true);
        try {
            const res = await api.get(`/admin/work-orders/${id}/email-preview`, {
                params: { is_updated: nextVal }
            });
            setEmailPreviewContent(res.data.html);
        } catch (_) {
        } finally {
            setEmailPreviewLoading(false);
        }
    };
    const [activeTab, setActiveTab] = useState('info');
    const [isEditingLang, setIsEditingLang] = useState(false);
    const [editLang, setEditLang] = useState('fr');
    const [showCamera, setShowCamera] = useState(false)
    const [toast, setToast] = useState({ message: null, type: 'success' })
    // Calcul Edit Modal (Estimatif)
    const [calcEditOpen, setCalcEditOpen] = useState(false)
    const [showDiscountNotifyPrompt, setShowDiscountNotifyPrompt] = useState(false)
    const [calcEditSaving, setCalcEditSaving] = useState(false)
    const [calcEditForm, setCalcEditForm] = useState(null)
    const [calcEditTab, setCalcEditTab] = useState('chape') // 'chape', 'isolation'
    
    // Calcul Edit Modal (Real)
    const [calcRealEditOpen, setCalcRealEditOpen] = useState(false)
    const [calcRealEditSaving, setCalcRealEditSaving] = useState(false)
    const [calcRealEditForm, setCalcRealEditForm] = useState(null)
    const [generatingProforma, setGeneratingProforma] = useState(false)
    const [activeDocTab, setActiveDocTab] = useState('devis')
    const [activeDetailTab, setActiveDetailTab] = useState('overview')
    useEffect(() => { setActiveDetailTab('overview') }, [id])
    const [pdfScrollActive, setPdfScrollActive] = useState(false)
    const [docDrawerState, setDocDrawerState] = useState(null)
    const [isDownloadingPdf, setIsDownloadingPdf] = useState(false)
    const [syncingPrices, setSyncingPrices] = useState(false)
    const [auditModalOpen, setAuditModalOpen] = useState(false)
    const [showSyncConfirm, setShowSyncConfirm] = useState(false)
    
    // Modale pentru ștergere și convertire (înlocuiesc alertele native de browser)
    const [showDeleteConfirm, setShowDeleteConfirm] = useState(false)
    const [showCompleteConfirm, setShowCompleteConfirm] = useState(false)
    const [showConvertConfirm, setShowConvertConfirm] = useState(false)
    
    // Address Edit
    const [isEditingAddress, setIsEditingAddress] = useState(false)
    const [editAddressData, setEditAddressData] = useState({ address: '', lat: null, lon: null })
    
    // Route Recalculation
    const [isRecalculatingRoute, setIsRecalculatingRoute] = useState(false)
    
    // Chat Admin-Client
    const [messages, setMessages] = useState([])
    const [chatMessage, setChatMessage] = useState("")
    const [sendingMessage, setSendingMessage] = useState(false)
    const [selectedFiles, setSelectedFiles] = useState([])
    const [isUploadingFiles, setIsUploadingFiles] = useState(false)
    const chatFileInputRef = useRef(null)
    const [targetLang, setTargetLang] = useState('fr')
    
    // Sync chat target language with client language when wo loads (FR, EN, NL)
    useEffect(() => {
        if (wo?.client_language) {
            const lang = wo.client_language.toLowerCase().split('-')[0].trim();
            if (['fr', 'en', 'nl'].includes(lang)) {
                setTargetLang(lang);
            } else {
                setTargetLang('fr');
            }
        }
    }, [wo?.client_language]);
    const [historyModalOpen, setHistoryModalOpen] = useState(false)
    const [editingMessageId, setEditingMessageId] = useState(null)
    const [editMessageText, setEditMessageText] = useState("")
    const [showEmojiPickerFor, setShowEmojiPickerFor] = useState(null)
    
    const messagesEndRef = useRef(null)
    const scrollToBottom = () => {
        if (messagesEndRef.current) {
            const parent = messagesEndRef.current.parentElement;
            if (parent) {
                parent.scrollTo({ top: parent.scrollHeight, behavior: 'smooth' });
            }
        }
    }
    useEffect(() => {
        setTimeout(scrollToBottom, 100)
    }, [messages])

    const showToast = (msg, type = 'success') => {
        if (typeof msg === 'object' && msg !== null) {
            msg = JSON.stringify(msg);
        }
        setToast({ message: msg, type })
        setTimeout(() => setToast({ message: null, type: 'success' }), 3000)
    }
    const [copiedLink, setCopiedLink] = useState(false)
    const [copiedLiveTrack, setCopiedLiveTrack] = useState(false)
    const [showReminderModal, setShowReminderModal] = useState(false)
    const [reminderLang, setReminderLang] = useState('fr')
    const [reminderMode, setReminderMode] = useState('reminder') // 'reminder' | 'live_track'
    const [reminderText, setReminderText] = useState('')
    const [sendingReminder, setSendingReminder] = useState(false)
    const [dateMismatchGuard, setDateMismatchGuard] = useState(null)
    const [reschedulingFromGuard, setReschedulingFromGuard] = useState(false)
    const [quickRescheduleDate, setQuickRescheduleDate] = useState('')
    const [togglingConfirm, setTogglingConfirm] = useState(false)

    const { currentDateHist, lastDateChangeTs } = (() => {
        const hist = Array.isArray(wo?.date_history) ? wo.date_history : []
        let lastIdx = -1
        let lastTs = null
        hist.forEach((h, idx) => {
            if (h && h.action === 'changed_by_admin') {
                lastIdx = idx
                lastTs = h.timestamp || null
            }
        })
        return {
            currentDateHist: lastIdx >= 0 ? hist.slice(lastIdx + 1) : hist,
            lastDateChangeTs: lastTs
        }
    })()

    const isTsAfterLastChange = (ts) => {
        if (!ts) return false
        if (!lastDateChangeTs) return true
        const t1 = new Date(ts).getTime()
        const t2 = new Date(lastDateChangeTs).getTime()
        if (!isNaN(t1) && !isNaN(t2)) return t1 >= t2
        return String(ts) >= String(lastDateChangeTs)
    }

    const reminderIssueType = (!lastDateChangeTs || !wo?.prices?.reminder_issue_at || isTsAfterLastChange(wo?.prices?.reminder_issue_at))
        ? (wo?.prices?.reminder_issue_type || (wo?.reschedule_requested ? 'reschedule' : null))
        : null
    const reminderRequestedDate = wo?.prices?.reminder_requested_date || wo?.reschedule_requested_date || null
    const reminderIssueMessage = wo?.prices?.reminder_issue_message || wo?.reschedule_reason || null
    const validConfirmedAt = isTsAfterLastChange(wo?.reminder_confirmed_at)
        ? wo?.reminder_confirmed_at
        : (isTsAfterLastChange(wo?.prices?.reminder_confirmed_at) ? wo?.prices?.reminder_confirmed_at : null)
    const isReminderConfirmed = !reminderIssueType && Boolean(
        validConfirmedAt ||
        currentDateHist.some(h => h && ['confirmed_by_client', 'confirmed_by_client_message', 'confirmed_manually'].includes(h.action))
    )
    const validSentAt = isTsAfterLastChange(wo?.reminder_sent_at)
        ? wo?.reminder_sent_at
        : (isTsAfterLastChange(wo?.prices?.reminder_sent_at) ? wo?.prices?.reminder_sent_at : null)
    const isReminderSent = Boolean(
        validSentAt ||
        currentDateHist.some(h => h && h.action === 'reminder_sent')
    )
    const isPastOrCompletedWorkOrder = (() => {
        if (!wo) return false
        if (wo.status === 'cancelled' || wo.status === 'deleted') return false
        if (wo.status === 'completed' || wo.status === 'done') return true
        const woDateStr = (wo.start_date || wo.deadline_date || '').split('T')[0]
        if (!woDateStr) return false
        const now = new Date()
        const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
        return woDateStr < todayStr
    })()

    const buildReminderMessage = (orderObj, langCode) => {
        if (!orderObj) return ''
        const clientName = (orderObj.client_name && orderObj.client_name !== 'None') ? orderObj.client_name : (orderObj.title || 'Client')
        const rawDate = (orderObj.start_date || orderObj.deadline_date || orderObj.approximate_date || '').split('T')[0]
        let dateFormatted = rawDate
        if (rawDate && rawDate.includes('-')) {
            const [y, m, d] = rawDate.split('-')
            if (y && m && d) dateFormatted = `${d}/${m}/${y}`
        }
        const confirmKey = orderObj.token || orderObj.id
        const confirmUrl = `https://davidechape.pontaj.app/confirm/${confirmKey}?lang=${langCode}`

        if (langCode === 'nl') {
            return dateFormatted
                ? `Hallo ${clientName},\n\nWij herinneren u eraan dat uw chapewerken gepland staan op ${dateFormatted}.\n\nU kunt rechtstreeks op dit WhatsApp-bericht antwoorden :\n✅ Antwoord OK om de datum te bevestigen\n📅 Antwoord VERPLAATSEN + gewenste datum (bv. VERPLAATSEN 28.11 of 2 dec) om een andere datum aan te vragen (onder voorbehoud van bevestiging door ons team)\n❌ Antwoord ANNULEREN om te annuleren\n\n🔗 Of beheer uw afspraak online :\n${confirmUrl}\n\nMet vriendelijke groet,\nHet Davide Chape Team`
                : `Hallo ${clientName},\n\nGelieve uw offerte / werkzaamheden te bekijken en te bevestigen via deze link :\n${confirmUrl}\n\nMet vriendelijke groet,\nHet Davide Chape Team`
        }
        if (langCode === 'en') {
            return dateFormatted
                ? `Hello ${clientName},\n\nWe remind you that your screed works are scheduled for ${dateFormatted}.\n\nYou can reply directly to this WhatsApp message :\n✅ Reply OK to confirm the date\n📅 Reply RESCHEDULE + preferred date (e.g. RESCHEDULE 28.11 or 2 dec) to request another date (subject to confirmation by our team)\n❌ Reply CANCEL to cancel the appointment\n\n🔗 Or manage your appointment online :\n${confirmUrl}\n\nBest regards,\nThe Davide Chape Team`
                : `Hello ${clientName},\n\nPlease review and confirm your quote / works by clicking this link :\n${confirmUrl}\n\nBest regards,\nThe Davide Chape Team`
        }
        return dateFormatted
            ? `Bonjour ${clientName},\n\nNous vous rappelons que vos travaux de chape sont planifiés pour le ${dateFormatted}.\n\nVous pouvez répondre directement à ce message WhatsApp :\n✅ Répondez OK pour confirmer la date\n📅 Répondez REPORT + la date souhaitée (ex: REPORT 28.11 ou 2 déc) pour demander une autre date (sous réserve de confirmation par notre équipe)\n❌ Répondez ANNULER pour annuler l'intervention\n\n🔗 Ou gérez votre rendez-vous en ligne :\n${confirmUrl}\n\nCordialement,\nL'équipe Davide Chape`
            : `Bonjour ${clientName},\n\nMerci de bien vouloir consulter et confirmer votre devis / vos travaux en cliquant sur ce lien :\n${confirmUrl}\n\nCordialement,\nL'équipe Davide Chape`
    }

    const getLiveTrackUrl = (orderObj, langCode) => {
        const rawToken = (orderObj?.token || '').trim()
        if (rawToken.length >= 10) {
            return `https://davidechape.pontaj.app/t/${rawToken.slice(0, 10)}?lang=${langCode}`
        }
        const trackKey = rawToken || orderObj?.id
        return `https://davidechape.pontaj.app/track/${trackKey}?lang=${langCode}`
    }

    const buildLiveTrackMessage = (orderObj, langCode) => {
        const clientName = (orderObj.client_name && orderObj.client_name !== 'None') ? orderObj.client_name : (orderObj.title || 'Client')
        const trackUrl = getLiveTrackUrl(orderObj, langCode)
        if (langCode === 'nl') {
            return `Hallo ${clientName},\n\nOns team is onderweg naar uw werf! 🚛\n\nVolg de aankomst van onze vrachtwagen live op de kaart (tijdelijke link, enkel vandaag geldig tot aankomst) :\n${trackUrl}\n\nMet vriendelijke groet,\nHet Davide Chape Team`
        }
        if (langCode === 'en') {
            return `Hello ${clientName},\n\nOur team is on the way to your site! 🚛\n\nTrack our truck's arrival live on the map (temporary link, valid today only until arrival):\n${trackUrl}\n\nBest regards,\nThe Davide Chape Team`
        }
        return `Bonjour ${clientName},\n\nNotre équipe est en route vers votre chantier ! 🚛\n\nSuivez l'arrivée de notre camion en direct sur la carte (lien temporaire, valable uniquement aujourd'hui jusqu'à l'arrivée) :\n${trackUrl}\n\nCordialement,\nL'équipe Davide Chape`
    }

    const isLiveTrackEligibleToday = (() => {
        if (!wo || wo.is_quote) return false
        if (['completed', 'done', 'cancelled'].includes(wo.status)) return false
        const woDateStr = (wo.start_date || wo.deadline_date || '').split('T')[0]
        if (!woDateStr) return false
        const now = new Date()
        const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
        if (woDateStr !== todayStr) return false
        if (gpsArrival?.arrived || wo.prices?.gps_arrived_at || wo.prices?.gps_departed_at) return false
        return true
    })()

    const copyTextFallback = async (text) => {
        try {
            await navigator.clipboard.writeText(text)
        } catch {
            const ta = document.createElement('textarea')
            ta.value = text
            ta.style.position = 'fixed'
            ta.style.opacity = '0'
            document.body.appendChild(ta)
            ta.select()
            document.execCommand('copy')
            document.body.removeChild(ta)
        }
    }

    const handleQuickLiveTrackAction = async () => {
        if (!wo) return
        const rawLang = (wo.client_language || 'fr').toLowerCase().split('-')[0].trim()
        const langCode = ['fr', 'nl', 'en'].includes(rawLang) ? rawLang : 'fr'
        const url = getLiveTrackUrl(wo, langCode)
        const msg = buildLiveTrackMessage(wo, langCode)
        const clientName = (wo.client_name && wo.client_name !== 'None') ? wo.client_name : (wo.title || 'Client')
        const isMobileDevice = typeof window !== 'undefined' && (window.matchMedia?.('(pointer: coarse)')?.matches || /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || ''))
        if (isMobileDevice && typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
            try {
                await navigator.share({
                    title: `Davide Chape — ${clientName}`,
                    text: msg,
                })
                return
            } catch (err) {
                if (err?.name === 'AbortError') return
            }
        }
        await copyTextFallback(url)
        setCopiedLiveTrack(true)
        setTimeout(() => setCopiedLiveTrack(false), 2500)
        showToast(t('planning.live_link_copied', 'Lien live copié !'), 'success')
    }

    const handleShareLiveTrackFromModal = async (langCode) => {
        if (!wo) return
        const msg = buildLiveTrackMessage(wo, langCode)
        const clientName = (wo.client_name && wo.client_name !== 'None') ? wo.client_name : (wo.title || 'Client')
        if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
            try {
                await navigator.share({
                    title: `Davide Chape — ${clientName}`,
                    text: msg,
                })
                return
            } catch (err) {
                if (err?.name === 'AbortError') return
            }
        }
        window.open(`https://wa.me/?text=${encodeURIComponent(msg)}`, '_blank', 'noopener,noreferrer')
    }

    const handleOpenReminderModal = () => {
        if (!wo) return
        const rawLang = (wo.client_language || 'fr').toLowerCase().split('-')[0].trim()
        const initLang = ['fr', 'nl', 'en'].includes(rawLang) ? rawLang : 'fr'
        const initMode = (isLiveTrackEligibleToday && isReminderConfirmed && !reminderIssueType) ? 'live_track' : 'reminder'
        setReminderLang(initLang)
        setReminderMode(initMode)
        setReminderText(initMode === 'live_track' ? buildLiveTrackMessage(wo, initLang) : buildReminderMessage(wo, initLang))
        const reqIso = parseFlexDate(wo.prices?.reminder_requested_date || wo.reschedule_requested_date).iso
        const curIso = parseFlexDate(wo.start_date || wo.deadline_date).iso
        setQuickRescheduleDate(reqIso || curIso || '')
        setShowReminderModal(true)
    }

    const executeSendReminder = async () => {
        if (!wo || !reminderText.trim() || sendingReminder) return
        setSendingReminder(true)
        try {
            const isLiveMode = reminderMode === 'live_track'
            const res = await api.post(`/admin/work-orders/${wo.id}/messages`, {
                message: reminderText.trim(),
                target_lang: 'none',
                is_reminder: !isLiveMode,
                reminder_lang: reminderLang
            })
            if (res.data) {
                setMessages(prev => [...prev, res.data])
            }
            if (!isLiveMode) {
                const sentTs = res.data?.reminder_sent_at || new Date().toISOString()
                setWo(prev => prev ? {
                    ...prev,
                    reminder_sent_at: sentTs,
                    prices: { ...(prev.prices || {}), reminder_sent_at: sentTs }
                } : prev)
            }
            showToast(
                isLiveMode
                    ? t('planning.live_track_sent_success', 'Lien de suivi en direct envoyé au client !')
                    : t('planning.reminder_sent_success', 'Rappel envoyé au client par WhatsApp et Email !'),
                'success'
            )
            setShowReminderModal(false)
        } catch (err) {
            console.error('Failed to send reminder:', err)
            showToast(err?.response?.data?.detail || t('planning.reminder_sent_error', "Erreur lors de l'envoi du rappel."), 'error')
        } finally {
            setSendingReminder(false)
        }
    }

    const handleSendReminder = async () => {
        if (!wo || !reminderText.trim() || sendingReminder) return
        if (reminderMode !== 'live_track') {
            const mm = getReminderDateMismatch(wo)
            if (mm.hasMismatch) {
                setDateMismatchGuard(mm)
                return
            }
        }
        await executeSendReminder()
    }

    const handleRescheduleFromGuard = async (newDateIso) => {
        if (!wo || !newDateIso || reschedulingFromGuard) return
        setReschedulingFromGuard(true)
        try {
            const targetTime = wo.start_time || '08:00'
            const res = await api.put(`/admin/work-orders/${wo.id}`, {
                start_date: newDateIso,
                deadline_date: newDateIso,
                start_time: targetTime,
                send_notification: false,
            })
            const cleanedPrices = { ...(wo.prices || {}) }
            delete cleanedPrices.reminder_issue_type
            delete cleanedPrices.reminder_issue_at
            delete cleanedPrices.reminder_issue_message
            delete cleanedPrices.reminder_requested_date
            delete cleanedPrices.reminder_sent_at
            delete cleanedPrices.reminder_confirmed_at

            const updatedWo = {
                ...wo,
                ...(res?.data && typeof res.data === 'object' ? res.data : {}),
                start_date: newDateIso,
                deadline_date: newDateIso,
                start_time: targetTime,
                reschedule_requested: false,
                reschedule_requested_date: null,
                reminder_sent_at: null,
                reminder_confirmed_at: null,
                prices: res?.data?.prices || cleanedPrices,
            }
            setWo(updatedWo)
            setReminderMode('reminder')
            setReminderText(buildReminderMessage(updatedWo, reminderLang))
            setDateMismatchGuard(null)
            showToast(
                t('planning.date_mismatch_moved_success', 'Chantier déplacé ! Le message a été mis à jour avec la nouvelle date.'),
                'success'
            )
        } catch (err) {
            console.error('Failed to reschedule from mismatch guard:', err)
            showToast(err?.response?.data?.detail || t('common.error', 'Erreur lors de la mise à jour.'), 'error')
        } finally {
            setReschedulingFromGuard(false)
        }
    }

    const handleToggleReminderConfirm = async (targetConfirmed) => {
        if (!wo || togglingConfirm) return
        setTogglingConfirm(true)
        try {
            const res = await api.post(`/admin/work-orders/${wo.id}/reminder-confirm`, {
                confirmed: targetConfirmed
            })
            setWo(prev => prev ? {
                ...prev,
                reminder_sent_at: res.data?.reminder_sent_at,
                reminder_confirmed_at: res.data?.reminder_confirmed_at,
                prices: {
                    ...(prev.prices || {}),
                    reminder_sent_at: res.data?.reminder_sent_at,
                    reminder_confirmed_at: res.data?.reminder_confirmed_at
                },
                date_history: targetConfirmed
                    ? [...(Array.isArray(prev.date_history) ? prev.date_history : []), { action: 'confirmed_manually', timestamp: res.data?.reminder_confirmed_at }]
                    : (Array.isArray(prev.date_history) ? prev.date_history.filter(h => !['confirmed_by_client', 'confirmed_by_client_message', 'confirmed_manually'].includes(h?.action)) : [])
            } : prev)
            showToast(
                targetConfirmed
                    ? t('planning.marked_confirmed_toast', 'Chantier marqué comme confirmé par le client !')
                    : t('planning.unmarked_confirmed_toast', 'Confirmation annulée.'),
                'success'
            )
        } catch (err) {
            console.error('Failed to toggle confirmation:', err)
            showToast(t('common.error', 'Erreur lors de la mise à jour.'), 'error')
        } finally {
            setTogglingConfirm(false)
        }
    }

    const handleSaveAddress = async () => {
        try {
            const payload = {
                site_address: editAddressData.address,
                site_latitude: editAddressData.lat ?? null,
                site_longitude: editAddressData.lon ?? null
            }
            const res = await api.put(`/admin/work-orders/${id}`, payload)
            if (res.data) {
                setWo(res.data)
            } else {
                setWo(prev => ({
                    ...prev,
                    site_address: editAddressData.address,
                    site_latitude: editAddressData.lat ?? null,
                    site_longitude: editAddressData.lon ?? null
                }))
            }
            setIsEditingAddress(false)
            showToast(t('admin.address_updated', 'Adresse mise à jour'), "success")
        } catch (err) {
            console.error(err)
            showToast(t('admin.address_update_error', "Erreur lors de la mise à jour de l'adresse"), "error")
        }
    }

    const handleGenerateProforma = async () => {
        setGeneratingProforma(true)
        try {
            const res = await api.post(`/admin/work-orders/${id}/generate-proforma`)
            setWo(prev => ({ ...prev, proforma_path: res.data.proforma_path, proforma_issued_at: res.data.proforma_issued_at }))
            showToast(t('work_order_detail.invoicing.proforma_generated', 'Proforma générée avec succès !'))
        } catch (err) {
            showToast(err.response?.data?.detail || t('common.error_proforma', 'Erreur lors de la génération du proforma.'))
        } finally {
            setGeneratingProforma(false)
        }
    }

    const handleInvoiceUpload = async (e) => {
        const file = e.target.files?.[0]
        if (!file) return
        setUploadingInvoice(true)
        const formData = new FormData()
        formData.append('file', file)
        try {
            const res = await api.post(`/admin/work-orders/${id}/final-invoice`, formData, {
                headers: { 'Content-Type': 'multipart/form-data' }
            })
            setWo(res.data)
            setInvoiceNumberDraft(null)
        } catch (err) {
            showToast(err.response?.data?.detail || t('work_order_detail.invoicing.error_upload_invoice', 'Erreur lors du téléchargement de la facture.'), 'error')
        } finally {
            setUploadingInvoice(false)
        }
    }

    const handleToggleInvoiced = async (newValue) => {
        setSavingInvoiceStatus(true)
        try {
            const res = await api.patch(`/admin/work-orders/${id}/invoice-status`, {
                is_invoiced: newValue,
                invoice_number: invoiceNumberDraft ?? wo.invoice_number ?? null,
            })
            setWo(res.data)
            setInvoiceNumberDraft(null)
        } catch (err) {
            showToast(err.response?.data?.detail || t('work_order_detail.invoicing.error_update_invoice_status', 'Erreur lors de la mise à jour du statut de la facture.'), 'error')
        } finally {
            setSavingInvoiceStatus(false)
        }
    }

    const handleSaveInvoiceNumber = async () => {
        setSavingInvoiceStatus(true)
        try {
            const res = await api.patch(`/admin/work-orders/${id}/invoice-status`, {
                is_invoiced: wo.is_invoiced || false,
                invoice_number: invoiceNumberDraft,
            })
            setWo(res.data)
            setInvoiceNumberDraft(null)
        } catch (err) {
            showToast(err.response?.data?.detail || t('work_order_detail.invoicing.error_save_invoice_number', "Erreur lors de l'enregistrement du numéro de facture."), 'error')
        } finally {
            setSavingInvoiceStatus(false)
        }
    }

    const handleDownloadPdf = async (iframeId = 'devis-pdf-iframe') => {
        setIsDownloadingPdf(true);
        try {
            const iframe = document.getElementById(iframeId);
            if (!iframe || !iframe.contentWindow) {
                window.open(activeDocTab === 'facture' ? `/proforma/${wo?.id || id}?type=invoice` : `/admin/quotes/${wo?.id || id}/pdf`, '_blank');
                return;
            }

            const iframeDoc = iframe.contentWindow.document;
            const printElement = iframeDoc.getElementById('devis-print-sheet') 
                || iframeDoc.getElementById('proforma-print-sheet') 
                || iframeDoc.querySelector('.max-w-\\[860px\\]') 
                || iframeDoc.querySelector('.max-w-\\[800px\\]') 
                || iframeDoc.querySelector('.bg-white.rounded-2xl')
                || iframeDoc.body;

            showToast(t('work_order_detail.invoicing.generating_pdf', 'Téléchargement du PDF en cours...'), 'info');

            const html2pdfModule = (await import('html2pdf.js')).default;
            const docNum = activeDocTab === 'facture' ? (wo.invoice_number || 'facture') : (wo.quote_number || 'devis');
            const cleanClient = (wo.client_name || wo.client?.name || 'client').replace(/[^a-zA-Z0-9_-]/g, '_');
            const filename = `${docNum}_${cleanClient}.pdf`;

            const opt = {
                margin:       [4, 4, 4, 4],
                filename:     filename,
                image:        { type: 'jpeg', quality: 0.98 },
                html2canvas:  { scale: 2, useCORS: true, logging: false },
                jsPDF:        { unit: 'mm', format: 'a4', orientation: 'portrait' }
            };

            await html2pdfModule().set(opt).from(printElement).save();
            showToast(t('work_order_detail.invoicing.download_success', 'PDF téléchargé avec succès !'), 'success');
        } catch (err) {
            console.error('Error downloading PDF directly:', err);
            showToast(t('work_order_detail.invoicing.download_error', 'Erreur lors du téléchargement du PDF.'), 'error');
        } finally {
            setIsDownloadingPdf(false);
        }
    }

    const handleSharePdf = async () => {
        try {
            const docNum = activeDocTab === 'facture' ? (wo?.invoice_number || 'facture') : (wo?.quote_number || 'devis');
            const origin = typeof window !== 'undefined' ? window.location.origin : 'https://davidechape.pontaj.app';
            const publicUrl = wo?.token
                ? (activeDocTab === 'facture' ? `${origin}/public/proforma/${wo.token}?type=invoice` : `${origin}/confirm/${wo.token}`)
                : window.location.href;
            const titleStr = `${activeDocTab === 'facture' ? 'Facture' : 'Devis'} ${docNum}`;
            const textStr = `${titleStr} - ${wo?.client_name || ''}`;

            if (navigator.share) {
                await navigator.share({
                    title: titleStr,
                    text: textStr,
                    url: publicUrl
                });
                return;
            }

            // Fallback for HTTP LAN (where iOS disables navigator.share & navigator.clipboard)
            let copied = false;
            try {
                if (navigator.clipboard && window.isSecureContext) {
                    await navigator.clipboard.writeText(publicUrl);
                    copied = true;
                }
            } catch (_) {}
            if (!copied) {
                try {
                    const ta = document.createElement('textarea');
                    ta.value = publicUrl;
                    ta.style.position = 'fixed';
                    ta.style.left = '-9999px';
                    document.body.appendChild(ta);
                    ta.focus();
                    ta.select();
                    document.execCommand('copy');
                    document.body.removeChild(ta);
                } catch (_) {}
            }
            showToast(t('quotes.link_copied', 'Lien copié ! Ouverture de WhatsApp...'), 'success');
            window.open(`https://wa.me/?text=${encodeURIComponent(`${textStr}\n${publicUrl}`)}`, '_blank', 'noopener,noreferrer');
        } catch (err) {
            if (err?.name !== 'AbortError') {
                console.error('Error sharing PDF:', err);
            }
        }
    }

    const handleSendToBilltobox = async () => {
        try {
            setWo(prev => ({ ...prev, billtobox_status: 'pending' }))
            showToast(t('work_order_detail.invoicing.sending_to_billtobox', 'Envoi de la facture vers Billtobox...'), 'success')
            
            const res = await api.post(`/admin/work-orders/${id}/billtobox`)
            
            setWo(prev => ({ ...prev, billtobox_status: res.data.status }))
            showToast(t('work_order_detail.invoicing.sent_to_billtobox_success', 'La facture a été envoyée avec succès vers Billtobox !'), 'success')
        } catch (error) {
            console.error('Failed to send invoice to Billtobox:', error)
            const msg = error.response?.data?.detail || t('work_order_detail.invoicing.error_send_billtobox', "Une erreur s'est produite lors de l'envoi de la facture.")
            showToast(msg, 'error')
            setWo(prev => ({ ...prev, billtobox_status: 'error', billtobox_error: msg }))
        }
    }

    const fileInputRef = useRef(null)
    const [isUploadingPhoto, setIsUploadingPhoto] = useState(false)
    const [reOcrLoading, setReOcrLoading] = useState(false)

    const handleReOcrBremat = async (photoId) => {
        if (!photoId || reOcrLoading) return
        setReOcrLoading(true)
        try {
            const res = await api.post(`/admin/work-orders/${id}/photos/${photoId}/re-ocr`)
            const ocr = res.data?.ocr_data
            const bd = res.data?.bremat_data
            if (ocr?.status === 'success' && bd) {
                setWo(prev => prev ? ({
                    ...prev,
                    ai_sand_kg: res.data?.ai_sand_kg ?? bd.sand_kg ?? prev.ai_sand_kg,
                    ai_cement_kg: res.data?.ai_cement_kg ?? bd.cement_kg ?? prev.ai_cement_kg,
                    bremat_data: bd,
                    prices: { ...(prev.prices || {}), bremat_data: bd },
                }) : prev)
                showToast(t('work_order_detail.bremat.read_success', 'Données Bremat extraites et enregistrées !'))
            } else {
                showToast(
                    ocr?.error || ocr?.message || t('work_order_detail.bremat.read_error', "Impossible de lire l'écran Bremat."),
                    'error'
                )
            }
        } catch (err) {
            console.error(err)
            showToast(err.response?.data?.detail || t('work_order_detail.bremat.read_error', "Erreur lors de la lecture IA de l'écran Bremat."), 'error')
        } finally {
            setReOcrLoading(false)
        }
    }

    const handlePhotoUpload = async (e) => {
        const file = e.target.files?.[0]
        if (!file) return
        
        setIsUploadingPhoto(true)
        const formData = new FormData()
        formData.append('file', file)
        formData.append('photo_type', 'completion')

        try {
            const res = await api.post(`/admin/work-orders/${id}/photos`, formData, {
                headers: { 'Content-Type': 'multipart/form-data' }
            })
            const photosRes = await api.get(`/admin/work-orders/${id}/photos`)
            setPhotos(Array.isArray(photosRes.data) ? photosRes.data : (photosRes.data?.photos || []))
            showToast(t('work_order_detail.photo_upload_success', 'La photo a été téléchargée avec succès !'))
        } catch (err) {
            console.error(err)
            showToast(err.response?.data?.detail || t('work_order_detail.photo_upload_error', 'Erreur lors du téléchargement de la photo.'), 'error')
        } finally {
            setIsUploadingPhoto(false)
            if (fileInputRef.current) fileInputRef.current.value = ''
        }
    }

    const [isConverting, setIsConverting] = useState(false)
    const handleConvertToOrder = async () => {
        if (!wo?.start_date) {
            showToast(t('quotes.req_start_date', 'Vous devez sélectionner une date de début (depuis Éditer) avant la conversion.'), 'error')
            return
        }
        setShowConvertConfirm(true)
    }

    const executeConvertToOrder = async () => {
        setIsConverting(true)
        try {
            const res = await api.post(`/admin/work-orders/${id}/convert-to-order`, {
                start_date: wo.start_date
            })
            setWo(res.data.work_order)
            showToast(t('quotes.success_convert', 'Le devis a été transformé avec succès !'), 'success')
        } catch (err) {
            showToast(err.response?.data?.detail || t('quotes.err_convert', 'Erreur de conversion.'), 'error')
        } finally {
            setIsConverting(false)
            setShowConvertConfirm(false)
        }
    }

    const handleRouteCalculated = async (km) => {
        if (!wo || km <= 0) return;
        
        const currentSegmentsTotal = (wo.route_segments || []).reduce((sum, s) => sum + (s.km || 0), 0);
        const isSegmentsCorrect = Math.abs(currentSegmentsTotal - (km / 2)) < 0.1;
        
        if (wo.route_distance_km && Math.abs(wo.route_distance_km - km) < 0.1 && isSegmentsCorrect) return;
        
        try {
            const updatedSegments = [...(wo.route_segments || [])];
            const oldTotal = updatedSegments.reduce((sum, s) => sum + (s.km || 0), 0);
            const oneWayKm = km / 2;
            
            if (oldTotal > 0 && updatedSegments.length > 0) {
                updatedSegments.forEach(seg => {
                    seg.km = parseFloat(((seg.km / oldTotal) * oneWayKm).toFixed(1));
                });
            } else if (updatedSegments.length === 2) {
                // Simple A→B→A: split equally
                updatedSegments[0].km = parseFloat((oneWayKm / 2).toFixed(1));
                updatedSegments[1].km = parseFloat((oneWayKm / 2).toFixed(1));
            } else if (updatedSegments.length > 0) {
                updatedSegments[0].km = parseFloat(oneWayKm.toFixed(1));
            }
            setWo(prev => ({ 
                ...prev, 
                route_distance_km: km,
                route_segments: updatedSegments 
            }));
            await api.put(`/admin/work-orders/${id}`, {
                route_distance_km: km,
                route_segments: updatedSegments
            });
        } catch (err) {
            console.error("Failed to save calculated route distance", err);
        }
    };

    const API_BASE = import.meta.env.VITE_API_URL?.replace('/api', '') || ''

    const getImageUrl = (url) => {
        if (!url) return '';
        if (url.startsWith('http')) return url;
        return `${API_BASE}${url.startsWith('/') ? url : '/' + url}`;
    };

    const load = useCallback(async () => {
        setLoading(true)
        try {
            const [woRes, sessRes, photosRes, msgRes] = await Promise.allSettled([
                api.get(`/admin/work-orders/${id}`),
                api.get(`/admin/work-orders/${id}/sessions`),
                api.get(`/admin/work-orders/${id}/photos`),
                api.get(`/admin/work-orders/${id}/messages`),
            ])
            if (woRes.status === 'fulfilled') {
                const data = woRes.value.data
                setWo(data)
                
                // Mark as read in the background
                api.post(`/admin/work-orders/${id}/mark-read`).catch(err => console.error('Failed to mark read', err))
                
                // Init TVA based on client type and work type (fallback initially)
                if (data.prices && data.prices.useVat !== false) {
                    setVatEnabled(true)
                    if (data.prices?.vat_type !== undefined) {
                        setVatType(String(data.prices.vat_type))
                    } else if (data.client_type === 'pj' || data.client_type === 'juridica') {
                        setVatType('0')
                    } else {
                        setVatType(data.work_type === 'repair' ? '6' : '21')
                    }
                } else {
                    setVatEnabled(false)
                }
            }
            if (sessRes.status === 'fulfilled')   setSessions(sessRes.value.data)
            if (photosRes.status === 'fulfilled') {
                const p = photosRes.value.data
                setPhotos(Array.isArray(p) ? p : (p?.photos || []))
            }
            if (msgRes.status === 'fulfilled') {
                setMessages(msgRes.value.data || [])
            }
            
            // Fetch pricing settings (tarife) pentru calcul transport/preturi
            // Pe comenzile din /devisonline (disable_preferential_pricing=true), folosim exclusiv tariful standard din tabul Tarife
            if (woRes.status === 'fulfilled') {
                const disablePref = Boolean(woRes.value.data?.prices?.disable_preferential_pricing);
                const clientId = disablePref ? null : woRes.value.data.client_id;
                const endpoint = clientId ? `/admin/pricing-settings?client_id=${clientId}` : '/admin/pricing-settings';
                api.get(endpoint)
                    .then(res => {
                        setPricingSettings(res.data);
                        // Aplică condițiile etalon de aplicare TVA din Pagina de Tarife
                        if (woRes.value.data.prices && woRes.value.data.prices.useVat !== false && woRes.value.data.prices.vat_type === undefined) {
                            if (woRes.value.data.client_type === 'pj' || woRes.value.data.client_type === 'juridica') {
                                setVatType(String(res.data.vat_legal_entity ?? 0));
                            } else {
                                setVatType(String(woRes.value.data.work_type === 'repair' ? (res.data.vat_physical_repair ?? 6) : (res.data.vat_physical_new ?? 21)));
                            }
                        }
                    })
                    .catch(err => console.error('Failed to load pricing settings:', err));
            }
        } catch {} finally {
            setLoading(false)
        }
    }, [id])


    useEffect(() => { load() }, [load])

    // Auto-refresh chat messages in real time (every 2 seconds) + instant refresh on window focus / tab visibility
    useEffect(() => {
        if (!id) return;

        const fetchLatestMessages = async () => {
            if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
            try {
                const res = await api.get(`/admin/work-orders/${id}/messages`);
                if (res.data) {
                    setMessages(prev => {
                        if (JSON.stringify(prev) !== JSON.stringify(res.data)) {
                            return res.data;
                        }
                        return prev;
                    });
                }
            } catch (err) {
                // Silent catch for background polling
            }
        };

        // Poll every 6 seconds only when tab is visible
        const interval = setInterval(fetchLatestMessages, 6000);

        // Instantly refresh when returning to tab/window (e.g. from WhatsApp or phone)
        const handleFocusOrVisible = () => {
            if (document.visibilityState === 'visible') {
                fetchLatestMessages();
            }
        };

        window.addEventListener('focus', handleFocusOrVisible);
        document.addEventListener('visibilitychange', handleFocusOrVisible);

        return () => {
            clearInterval(interval);
            window.removeEventListener('focus', handleFocusOrVisible);
            document.removeEventListener('visibilitychange', handleFocusOrVisible);
        };
    }, [id]);


    // AI Client-Reply Assistant (voice/text in RO -> polished reply in client's language FR/NL/EN/DE)
    const [aiDraftLoading, setAiDraftLoading] = useState(false)
    const [aiDraftResult, setAiDraftResult] = useState(null)
    const [isVoiceRecording, setIsVoiceRecording] = useState(false)
    const [voiceSec, setVoiceSec] = useState(0)
    const voiceRecorderRef = useRef(null)
    const voiceStreamRef = useRef(null)
    const voiceChunksRef = useRef([])
    const voiceTimerRef = useRef(null)

    const handleChatPasteFiles = (e) => {
        const cd = e.clipboardData
        if (!cd) return
        const collected = []
        if (cd.files && cd.files.length > 0) {
            for (const f of Array.from(cd.files)) {
                if (f) collected.push(f)
            }
        } else if (cd.items && cd.items.length > 0) {
            for (const item of Array.from(cd.items)) {
                if (item.kind === 'file') {
                    const f = item.getAsFile()
                    if (f) {
                        const named = f.name ? f : new File([f], `clipboard_${Date.now()}.png`, { type: f.type || 'image/png' })
                        collected.push(named)
                    }
                }
            }
        }
        if (collected.length > 0) {
            e.preventDefault()
            setSelectedFiles((prev) => [...prev, ...collected])
        }
    }

    const handleRequestAiDraft = async ({ instruction = '', audioBlob = null, audioMime = 'audio/webm' } = {}) => {
        if (!id || aiDraftLoading) return
        setAiDraftLoading(true)
        setAiDraftResult(null)
        try {
            const fd = new FormData()
            fd.append('work_order_id', String(id))
            if (instruction && instruction.trim()) fd.append('instruction', instruction.trim())
            const effLang = targetLang && targetLang !== 'none' ? targetLang : (wo?.client_language || 'fr')
            fd.append('target_lang', String(effLang).slice(0, 2).toLowerCase())
            if (audioBlob) {
                const ext = audioMime.includes('mp4') ? 'm4a' : audioMime.includes('ogg') ? 'ogg' : 'webm'
                fd.append('audio', audioBlob, `reply.${ext}`)
            }
            const res = await api.post('/admin/assistant/draft-client-reply', fd, {
                headers: { 'Content-Type': 'multipart/form-data' },
                timeout: 45000,
            })
            if (res?.data) {
                setAiDraftResult(res.data)
            }
        } catch (err) {
            showToast(err?.response?.data?.detail || t('chat.ai_draft_error', "Erreur lors de la rédaction IA"), 'error')
        } finally {
            setAiDraftLoading(false)
        }
    }

    const handleToggleVoiceAiReply = async () => {
        if (isVoiceRecording) {
            try { voiceRecorderRef.current?.stop() } catch {}
            setIsVoiceRecording(false)
            if (voiceTimerRef.current) clearInterval(voiceTimerRef.current)
            return
        }
        if (!navigator.mediaDevices?.getUserMedia) {
            showToast(t('assistant.mic_unsupported', "Le microphone n'est pas disponible"), 'error')
            return
        }
        try {
            const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
            voiceStreamRef.current = stream
            voiceChunksRef.current = []
            const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg']
            const mime = (typeof MediaRecorder !== 'undefined' && typeof MediaRecorder.isTypeSupported === 'function')
                ? (candidates.find((c) => MediaRecorder.isTypeSupported(c)) || '')
                : ''
            const mr = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream)
            voiceRecorderRef.current = mr
            mr.ondataavailable = (ev) => {
                if (ev.data && ev.data.size > 0) voiceChunksRef.current.push(ev.data)
            }
            mr.onstop = () => {
                stream.getTracks().forEach((tr) => tr.stop())
                voiceStreamRef.current = null
                const finalMime = mr.mimeType || mime || 'audio/webm'
                const blob = new Blob(voiceChunksRef.current, { type: finalMime })
                voiceChunksRef.current = []
                setVoiceSec(0)
                if (blob.size > 500) {
                    handleRequestAiDraft({ audioBlob: blob, audioMime: finalMime })
                }
            }
            mr.start()
            setIsVoiceRecording(true)
            setVoiceSec(0)
            voiceTimerRef.current = setInterval(() => setVoiceSec((s) => s + 1), 1000)
        } catch {
            showToast(t('assistant.mic_denied', "Autorisez l'accès au microphone"), 'error')
        }
    }

    const handleCancelVoiceAiReply = () => {
        if (voiceTimerRef.current) clearInterval(voiceTimerRef.current)
        if (voiceRecorderRef.current) {
            voiceRecorderRef.current.onstop = null
            try { voiceRecorderRef.current.stop() } catch {}
        }
        if (voiceStreamRef.current) {
            voiceStreamRef.current.getTracks().forEach((tr) => tr.stop())
            voiceStreamRef.current = null
        }
        voiceChunksRef.current = []
        setIsVoiceRecording(false)
        setVoiceSec(0)
    }

    const handleSendAiSuggestedReply = async (replyClientText, replyRoText = '') => {
        if (!replyClientText?.trim() || sendingMessage) return
        setSendingMessage(true)
        try {
            const payload = {
                message: replyClientText.trim(),
                target_lang: 'none',
                translations: replyRoText?.trim() ? { ro: replyRoText.trim() } : undefined,
                attachments: [],
            }
            const res = await api.post(`/admin/work-orders/${id}/messages`, payload)
            setMessages((prev) => [...prev, res.data])
            setAiDraftResult(null)
            setChatMessage('')
            showToast(t('chat.ai_sent_ok', 'Réponse envoyée au client'), 'success')
        } catch {
            showToast(t('chat.error_sending', "Erreur lors de l'envoi du message."), 'error')
        } finally {
            setSendingMessage(false)
        }
    }

    const handleSendMessage = async () => {
        if ((!chatMessage.trim() && selectedFiles.length === 0) || sendingMessage || isUploadingFiles) return;
        setSendingMessage(true);
        setIsUploadingFiles(true);
        let uploadedAttachments = []
        try {
            for (const file of selectedFiles) {
                const formData = new FormData()
                formData.append('file', file)
                const res = await api.post(`/admin/work-orders/${id}/chat-attachment`, formData, {
                    headers: { 'Content-Type': 'multipart/form-data' }
                })
                uploadedAttachments.push(res.data)
            }
        } catch (err) {
            showToast(t('common.error_file_upload', "Erreur lors du chargement des fichiers."), "error");
            setIsUploadingFiles(false);
            setSendingMessage(false);
            return;
        }

        try {
            const payload = {
                message: chatMessage,
                target_lang: targetLang === 'none' ? 'none' : targetLang,
                attachments: uploadedAttachments
            };
            const res = await api.post(`/admin/work-orders/${id}/messages`, payload);
            setMessages(prev => [...prev, res.data]);
            setChatMessage("");
            setSelectedFiles([]);
        } catch (err) {
            showToast(t('chat.error_sending', "Erreur lors de l'envoi du message."), "error");
        } finally {
            setSendingMessage(false);
            setIsUploadingFiles(false);
        }
    };

    const handleToggleReaction = async (msgId, emoji) => {
        try {
            const res = await api.post(`/admin/work-orders/${id}/messages/${msgId}/react`, { emoji })
            setMessages(prev => prev.map(m => m.id === msgId ? { ...m, ...res.data, reactions: res.data.reactions } : m))
            setShowEmojiPickerFor(null)
        } catch (err) {
            showToast(t('admin.error_reacting', "Erreur lors de l'ajout de la réaction"), 'error')
        }
    }

    const handleToggleVisibility = async (msgId) => {
        try {
            const res = await api.put(`/admin/work-orders/${id}/messages/${msgId}/toggle-visibility`);
            setMessages(prev => prev.map(m => m.id === msgId ? res.data : m));
            showToast(res.data.is_hidden ? t('admin.message_hidden', 'Message masqué au client') : t('admin.message_visible', 'Message visible pour le client'), "success");
        } catch (err) {
            showToast(t('admin.error_toggling_visibility', 'Erreur lors de la modification de la visibilité'), "error");
        }
    }

    const handleDeleteMessage = async (msgId) => {
        try {
            await api.delete(`/admin/work-orders/${id}/messages/${msgId}`);
            setMessages(prev => prev.filter(m => m.id !== msgId));
            showToast("Mesajul a fost șters.", "success");
        } catch (err) {
            showToast("Eroare la ștergerea mesajului.", "error");
        }
    };

    const handleEditMessage = async (msgId) => {
        if (!editMessageText.trim()) return;
        try {
            const res = await api.put(`/admin/work-orders/${id}/messages/${msgId}`, {
                message: editMessageText
            });
            setMessages(prev => prev.map(m => m.id === msgId ? res.data : m));
            setEditingMessageId(null);
            showToast("Mesajul a fost actualizat.", "success");
        } catch (err) {
            showToast("Eroare la actualizarea mesajului.", "error");
        }
    };

    const handleMarkUnread = async (msgId) => {
        try {
            await api.post(`/admin/work-orders/${id}/messages/${msgId}/unread`);
            showToast(t('admin.message_marked_unread', 'Mesaj marcat ca necitit'), "success");
            window.dispatchEvent(new CustomEvent('refresh-notifications'));
        } catch (err) {
            showToast(t('admin.error_marking_unread', 'Eroare la marcarea mesajului'), "error");
        }
    };

    const handleRecalculateRoute = async () => {
        if (!wo) return;
        
        // If scheduled for a specific date, trigger full day recalculation via logistics
        if (wo.start_date && wo.status !== 'quote' && wo.status !== 'new') {
            setIsRecalculatingRoute(true);
            try {
                await api.post(`/admin/logistics/archive-day`, { target_date: wo.start_date });
                showToast(t('work_order_detail.route_updated', 'Les itinéraires de la journée ont été recalculés !'), 'success');
                load(); // refresh all data to get new segments
            } catch (err) {
                console.error("Recalc route error", err);
                showToast(t('work_order_detail.recalc_error', 'Erreur lors du recalcul de l\'itinéraire.'), 'error');
            } finally {
                setIsRecalculatingRoute(false);
            }
            return;
        }

        // Fallback for simple standalone quotes or unscheduled work orders
        if (!window.google || !window.google.maps) {
            showToast(t('work_order_detail.maps_not_loaded', 'Google Maps non chargé.'), 'error');
            return;
        }
        
        setIsRecalculatingRoute(true);
        let startLat = 50.88243;
        let startLng = 4.39343;

        let endLat = parseFloat(wo.site_latitude);
        let endLng = parseFloat(wo.site_longitude);

        // Dacă nu avem coordonate dar avem adresă, geocodificăm adresa mai întâi
        if ((!endLat || !endLng) && wo.site_address) {
            try {
                const geocoder = new window.google.maps.Geocoder();
                const geoResult = await new Promise((resolve, reject) => {
                    geocoder.geocode({ address: wo.site_address }, (results, status) => {
                        if (status === 'OK' && results[0]) {
                            resolve({
                                lat: results[0].geometry.location.lat(),
                                lng: results[0].geometry.location.lng()
                            });
                        } else {
                            reject(new Error('Geocoding failed'));
                        }
                    });
                });
                endLat = geoResult.lat;
                endLng = geoResult.lng;
            } catch(e) {
                showToast(t('work_order_detail.geocode_failed', 'Impossible de géocoder l\'adresse. Vérifiez l\'adresse.'), 'error');
                setIsRecalculatingRoute(false);
                return;
            }
        }

        if (!endLat || !endLng) {
            showToast(t('work_order_detail.invalid_coords', 'Coordonnées invalides pour le calcul.'), 'error');
            setIsRecalculatingRoute(false);
            return;
        }

        fetch(`https://router.project-osrm.org/route/v1/driving/${startLng},${startLat};${endLng},${endLat}?overview=false`)
            .then(res => res.json())
            .then(async data => {
                if (data && data.code === "Ok" && data.routes && data.routes.length > 0) {
                    const route = data.routes[0];
                    const distanceKm = route.distance / 1000;
                    const roundTrip = distanceKm * 2;
                    
                    const newRouteSegments = [
                        {
                            from: "H&H Resources Brussels",
                            to: wo.site_address || wo.title,
                            km: parseFloat(distanceKm.toFixed(2)),
                            from_lat: startLat,
                            from_lng: startLng
                        },
                        {
                            from: wo.site_address || wo.title,
                            to: "Baza",
                            km: parseFloat(distanceKm.toFixed(2)),
                            from_lat: endLat,
                            from_lng: endLng
                        }
                    ];

                    try {
                        await api.put(`/admin/work-orders/${id}`, { 
                            site_latitude: endLat,
                            site_longitude: endLng,
                            route_distance_km: roundTrip,
                            route_segments: newRouteSegments
                        });
                        setWo(prev => ({ 
                            ...prev, 
                            route_distance_km: roundTrip,
                            route_segments: newRouteSegments,
                            site_latitude: endLat,
                            site_longitude: endLng
                        }));
                        showToast(t('work_order_detail.route_updated', 'La distance a été recalculée et sauvegardée.'), 'success');
                    } catch (e) {
                        showToast('Erreur', 'error');
                    }
                } else {
                    showToast(t('work_order_detail.route_not_found', 'Impossible de calculer l\'itinéraire (API).'), 'error');
                }
            })
            .catch(err => {
                console.error('OSRM route error:', err);
                showToast(t('work_order_detail.route_not_found', 'Impossible de calculer l\'itinéraire (API).'), 'error');
            })
            .finally(() => {
                setIsRecalculatingRoute(false);
            });
    };


    // ESC key — close lightbox
    useEffect(() => {
        const handler = (e) => { 
            if (e.key === 'Escape') {
                setLightbox(null); 
                setPreviewDocIndex(null);
            }
            if (lightbox !== null && typeof lightbox === 'number') {
                if (e.key === 'ArrowRight') setLightbox(prev => (prev + 1) % photos.length);
                if (e.key === 'ArrowLeft') setLightbox(prev => (prev - 1 + photos.length) % photos.length);
            }
        };
        window.addEventListener('keydown', handler);
        return () => window.removeEventListener('keydown', handler);
    }, [lightbox, photos.length]);

    // IMPORTANT: Nu demontăm toată pagina (MapView + StreetViewPhotos) când reîncărcăm în fundal același deviz (`wo.id === id`),
    // pentru a evita crearea unei noi instanțe Google Maps și re-descărcarea imaginilor Street View!
    if (loading && (!wo || String(wo.id) !== String(id))) return (
        <div className="flex items-center justify-center min-h-[60vh]">
            <div className="flex flex-col items-center gap-3">
                <div className="w-10 h-10 rounded-full border-4 border-blue-600 border-t-transparent animate-spin" />
                <span className="text-sm text-slate-500 font-medium">{t('work_order_detail.loading_order', 'Chargement de la commande...')}</span>
            </div>
        </div>
    )
    if (!wo) return (
        <div className="flex items-center justify-center min-h-[60vh]">
            <div className="text-center">
                <AlertCircle className="w-12 h-12 text-red-400 mx-auto mb-3" />
                <p className="text-slate-600 dark:text-slate-400 font-semibold">{t('work_order_detail.not_found', 'Commande introuvable')}</p>
                <button onClick={() => goBack()} className="mt-4 px-4 py-2 bg-blue-600 text-white rounded-full text-sm font-bold hover:bg-blue-700 transition-colors">
                    ← {t('work_order_detail.back', 'Retour')}
                </button>
            </div>
        </div>
    )

    const STATUS = getStatusConfig(t)
    const STEP_LABELS = getStepLabels(t)
    const cfg = STATUS[wo.status] || STATUS.draft
    const currentStep = STATUS_ORDER.indexOf(wo.status)

    // GPS — vine din serializer backend
    const lat     = wo.site_latitude  ?? null
    const lon     = wo.site_longitude ?? null
    const geoR    = wo.geo_radius     ?? null
    let rawAddress = wo.site_address || wo.site_name || null;
    let countryTranslated = 'Belgique';
    if (i18n.language?.startsWith('nl')) countryTranslated = 'België';
    else if (i18n.language?.startsWith('de')) countryTranslated = 'Belgien';
    else if (i18n.language?.startsWith('en')) countryTranslated = 'Belgium';
    else if (i18n.language?.startsWith('ro')) countryTranslated = 'Belgia';
    const address = rawAddress ? rawAddress.replace(/,\s*(belgia|belgique|belgium|belgië|belgien)\s*$/i, `, ${countryTranslated}`).replace(/\b(belgia|belgique|belgium|belgië|belgien)\b/i, countryTranslated) : null;

    // KPIs
    const totalHours = sessions?.total_hours || 0
    const sessCount  = sessions?.sessions_count || 0
    
    // Dynamic Materials KPI
    const hasStarted = wo.status === 'in_progress' || wo.status === 'completed';
    const materialsArray = (hasStarted ? wo.materials_consumed : wo.materials) || [];
    const activeMats = materialsArray.filter(m => m.name);

    let matValue = '—';
    let matSub = t('work_order_detail.kpi.no_material', 'aucun matériau');

    // REGULĂ STRICTĂ: Se preferă valoarea din DB, dar dacă lipsește (ex. la comenzi noi), se calculează estimativ pe frontend.
    let autoSandKg = parseFloat(wo.route_sand_kg) || 0;
    if (autoSandKg === 0) {
        if (wo.volumes && wo.volumes.length > 0) {
            wo.volumes.forEach(vol => {
                const surface = parseFloat(vol.quantity) || 0;
                const thickness = parseFloat(vol.thickness) || 0;
                autoSandKg += (surface * thickness * 16);
            });
        } else {
            const fallbackSurface = parseFloat(wo.surface_area) || parseFloat(wo.surface) || 0;
            const fallbackThick = parseFloat(wo.thickness) || 0;
            autoSandKg = fallbackSurface * fallbackThick * 16;
        }
    }

        if (activeMats.length === 1) {
            const m = activeMats[0];
            let q = parseFloat(m.quantity) || 0;
            if (m.unit === 'kg') q = q / 1000;
            matValue = `${q.toFixed(1)} ${t('work_order_detail.kpi.tons', 'tonnes')}`;
            matSub = m.name;
        } else if (activeMats.length > 1) {
        let totalT = 0;
        const names = [];
        activeMats.forEach(m => {
            let q = parseFloat(m.quantity) || 0;
            if (m.unit === 'kg') q = q / 1000;
            totalT += q;
            if (m.name && !names.includes(m.name)) names.push(m.name);
        });
        
        if (totalT > 0) {
            matValue = `${totalT.toFixed(1)} ${t('work_order_detail.kpi.tons', 'tonnes')}`;
            let namesStr = names.join(', ');
            if (namesStr.length > 20) namesStr = namesStr.substring(0, 17) + '...';
            matSub = namesStr;
        } else {
            matValue = activeMats.length;
            matSub = t('work_order_detail.kpi.mat_types', 'types de matériaux');
        }
    } else if (autoSandKg > 0) {
        // Fallback: Show estimated sand from volumes if no explicit materials were added
        const tons = autoSandKg / 1000;
        matValue = `${tons.toFixed(1)} ${t('work_order_detail.kpi.tons', 'tonnes')}`;
        matSub = t('work_order_detail.kpi.sand_est', 'Sable (estimé)');
    }

    const matLabel = hasStarted ? t('work_order_detail.kpi.mat_consumed', 'Mat. Consommés') : t('work_order_detail.kpi.mat_required', 'Mat. Requis');


    const getPriceVal = (val, def) => (val !== undefined && val !== null && val !== '') ? parseFloat(val) : def;

    // ── Funcție unică de calcul (aceeași formulă pentru deviz și factură) ──────
    const computeChapeTotal = (surface, thickness, flags, prices) => {
        if (!surface || surface <= 0) return { base: 0, extra: 0, foil: 0, mesh: 0, fiber: 0, threshold: 0, truck_cost: 0, discount: 0, net: 0, extraThick: 0 };
        const standardThick = getPriceVal(prices?.standard_thickness_cm ?? prices?.standard_thickness, 5);
        const extraThick = Math.max(0, thickness - standardThick);
        const baseThresh = getPriceVal(prices?.base_large_threshold_sqm ?? prices?.base_threshold, 200);
        const baseSmall = getPriceVal(prices?.base_price_sqm ?? prices?.base, 12.5);
        const baseLarge = getPriceVal(prices?.base_price_sqm_large ?? prices?.base_large, baseSmall);
        const baseRate = surface > baseThresh ? baseLarge : baseSmall;
        const base = baseRate * surface;
        
        let extraRate = 0;
        if (prices?.extra_large !== undefined && prices?.extra_threshold !== undefined) {
            extraRate = surface > getPriceVal(prices.extra_threshold, 0) ? getPriceVal(prices.extra_large, 0) : getPriceVal(prices.extra, 0);
        } else {
            extraRate = getPriceVal(prices?.extra_thickness_price_per_cm ?? prices?.extra, 1.25);
        }
        const extra = extraThick * extraRate * surface;
        const foil  = flags?.has_foil  ? getPriceVal(prices?.plastic_foil_price_sqm ?? prices?.foil, 1.2) * surface : 0;
        const mesh  = flags?.has_mesh  ? getPriceVal(prices?.metal_mesh_price_sqm ?? prices?.mesh, 2.5) * surface : 0;
        let fiberRate = 0;
        if (prices?.fiber_large !== undefined && prices?.fiber_threshold !== undefined) {
            fiberRate = surface > getPriceVal(prices.fiber_threshold, 0) ? getPriceVal(prices.fiber_large, 0) : getPriceVal(prices.fiber, 0);
        } else {
            fiberRate = getPriceVal(prices?.fiber_price_sqm ?? prices?.fiber, 2.5);
        }
        const fiber = (flags?.has_fiber || flags?.has_duramint) ? fiberRate * surface : 0;
        const discountPct = getPriceVal(prices?.discount_pct, 0);
        // ── Aplicare Seuil de Surface (grila de suprafață) ─────────────────────
        const thresholds = prices?.surface_thresholds || [];
        let threshold = 0;
        if (prices?.custom_threshold !== undefined && prices.custom_threshold !== null && prices.custom_threshold !== '') {
            threshold = parseFloat(prices.custom_threshold) || 0;
        } else if (thresholds.length > 0) {
            const match = thresholds.find(t =>
                surface >= parseFloat(t.min_sqm) && surface <= parseFloat(t.max_sqm)
            );
            if (match) threshold = parseFloat(match.extra_charge) || 0;
        }
        let truck_cost = getPriceVal(prices?.truck_cost, 0);
        
        // Regulă strictă: Folosim EXCLUSIV distanța unică (one-way) calculată la crearea devizului
        // Nu mai folosim wo.route_distance_km sau wo.route_segments (care sunt din planificare)
        const actualDistKm = getPriceVal(prices?.distance_km, 0);

        if (truck_cost <= 0 && pricingSettings && actualDistKm > 0) {
            const truckFlat = parseFloat(pricingSettings.truck_extra_price_flat || 0);
            const distThreshold = parseFloat(pricingSettings.truck_distance_threshold_km || 50);
            const surfThreshold = parseFloat(pricingSettings.truck_surface_threshold_free_sqm || 500);
            
            if (truckFlat > 0 && actualDistKm > distThreshold && surface <= surfThreshold) {
                truck_cost = truckFlat;
            }
        }
        const grossBeforeDiscount = base + extra + foil + mesh + fiber + threshold + truck_cost;
        const discountAmount = (grossBeforeDiscount * discountPct) / 100;
        return { base, extra, foil, mesh, fiber, threshold, truck_cost, discountPct, discount: discountAmount, net: grossBeforeDiscount - discountAmount, extraThick, actualDistKm };
    };

    // Calculation Logic for Sapa — Estimatif (din volumes[])
    const hasPerChapeReal = Array.isArray(wo.volumes) && wo.volumes.some(v => parseFloat(v?.actual_quantity || 0) > 0);
    const hasRealData = Object.keys(wo.prices?.invoice || {}).length > 0 || (wo.actual_surface_m2 && wo.actual_surface_m2 > 0) || hasPerChapeReal;
    
    // Izolatii
    const getIsolationData = () => {
        let purSurface = 0, purThick = 0, epsM3 = 0, epsSurface = 0, epsThick = 0;
        (wo.volumes || []).forEach(v => {
            const labelSafe = (v.label || '').toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
            if (/isolation\s*pur/i.test(labelSafe)) {
                purSurface += parseFloat(v.quantity || 0);
                purThick = Math.max(purThick, parseFloat(v.thickness || 0));
            }
            if (/isolation\s*eps/i.test(labelSafe)) {
                const s = parseFloat(v.quantity || 0);
                const t = parseFloat(v.thickness || 0);
                epsSurface += s;
                epsThick = Math.max(epsThick, t);
                epsM3 += (s * t) / 100;
            }
        });
        return { purSurface, purThick, epsM3, epsSurface, epsThick };
    };
    
    const { purSurface: isoPurSurface, purThick: isoPurThick, epsM3: isoEpsM3, epsSurface: isoEpsSurface, epsThick: isoEpsThick } = getIsolationData();

    let isAuto = (wo.volumes && wo.volumes.length > 0);
    let surfaceForAuto = 0;
    (wo.volumes || []).forEach(vol => {
        const labelSafe = (vol.label || '').toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
        if (/chape|[sșş]ap[aăâ]/i.test(labelSafe)) {
            surfaceForAuto += parseFloat(vol.quantity) || 0;
        }
    });

    let quote;
    if (wo.proforma_data?.items?.length > 0) {
        const net = wo.proforma_data.net || wo.proforma_data.items.reduce((s, i) => i.isHeader ? s : s + (i.qty * i.price), 0);
        quote = {
            items: wo.proforma_data.items,
            net: net,
            vatRate: wo.proforma_data.vatRate || 0,
            vatAmount: wo.proforma_data.vatAmount || 0,
            totalGross: wo.proforma_data.totalGross || net,
            discountPct: wo.proforma_data.discountPct || 0,
            discountAmount: wo.proforma_data.discountAmount || 0
        };
    } else {
        quote = buildQuoteItems(wo, pricingSettings);
    }
    
    // Raccourcis pour compatibilitate cu codul existent
    const autoNet = quote.net;
    let autoVat = quote.vatAmount;
    let totalGross = quote.totalGross;

    let chapeFlags = { has_foil: false, has_mesh: false, has_fiber: false, has_duramint: false };
    (wo.volumes || []).forEach(vol => {
        const labelSafe = (vol.label || '').toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
        if (/chape|[sșş]ap[aăâ]/i.test(labelSafe)) {
            chapeFlags.has_foil = chapeFlags.has_foil || vol.has_foil;
            chapeFlags.has_mesh = chapeFlags.has_mesh || vol.has_mesh;
            chapeFlags.has_fiber = chapeFlags.has_fiber || vol.has_fiber;
            chapeFlags.has_duramint = chapeFlags.has_duramint || vol.has_duramint;
        }
    });

    // Calculation Réel — pe baza datelor introduse de șeful de echipă
    const realSurface   = parseFloat(wo.actual_surface_m2)   || 0;
    const realThickness = parseFloat(wo.actual_thickness_cm) || 0;
    const realChapeFlags = wo.prices?.invoice ? {
        has_foil: wo.prices.invoice.has_foil,
        has_mesh: wo.prices.invoice.has_mesh,
        has_fiber: wo.prices.invoice.has_fiber,
        has_duramint: wo.prices.invoice.has_duramint
    } : chapeFlags;
    
    let realCalc = null;
    let realPurOpts = { aspiration: 0, niveller: 0, poncage: 0, protection: 0 };
    if (hasRealData) {
        realCalc = { base: 0, extra: 0, foil: 0, mesh: 0, fiber: 0, threshold: 0, truck_cost: 0, discount: 0, net: 0, discountPct: 0, isoPurBase: 0, isoPurOpt: 0, isoEpsBase: 0, isoEpsVol: 0, isoEpsSurface: 0, isoEpsThickness: 0, purDiscount: 0, purDiscountPct: 0, epsDiscount: 0, epsDiscountPct: 0, extraThick: 0, purMinAdj: 0, minInvoiceAdj: 0 };
        
        // Sursa Unică de Adevăr: fuziune între tarifele globale/preferențiale și snapshot
        const invoicePrices = { ...(pricingSettings || {}), ...(wo.prices || {}), ...(wo.prices?.invoice || {}) };
        
        // 1. Calcul Chape reală (o singură dată pe suprafața reală totală, fără a dubla pe fiecare cameră)
        const chapeVolsInWo = (wo.volumes || []).filter(vol => {
            const labelSafe = (vol.label || '').toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
            const isPUR = /isolation\s*pur/i.test(labelSafe);
            const isEPS = /isolation\s*eps/i.test(labelSafe);
            return /chape|[sșş]ap[aăâ]/i.test(labelSafe) || (!isPUR && !isEPS && vol.label);
        });
        const fallbackChapeSurface = chapeVolsInWo.reduce((s, v) => s + (parseFloat(v.quantity) || 0), 0);
        const fallbackChapeThick = chapeVolsInWo.length > 0 ? (parseFloat(chapeVolsInWo[0].thickness) || 5) : 5;
        const effectiveRealChapeSurface = realSurface > 0 ? realSurface : fallbackChapeSurface;
        const effectiveRealChapeThick = realThickness > 0 ? realThickness : fallbackChapeThick;

        if (hasPerChapeReal && chapeVolsInWo.length > 1) {
            const totalPerChapeSurf = chapeVolsInWo.reduce((s, v) => s + (parseFloat(v.actual_quantity ?? v.quantity) || 0), 0);
            chapeVolsInWo.forEach(v => {
                const vSurf = parseFloat(v.actual_quantity ?? v.quantity) || 0;
                const vThick = parseFloat(v.actual_thickness ?? v.thickness) || 5;
                if (vSurf <= 0) return;
                const vFlags = wo.prices?.invoice ? realChapeFlags : {
                    has_foil: !!v.has_foil,
                    has_mesh: !!v.has_mesh,
                    has_fiber: !!v.has_fiber,
                    has_duramint: !!v.has_duramint
                };
                // Pentru tarifele de suprafață mare (> prag), folosim suprafața totală pe șantier
                const fullEval = computeChapeTotal(totalPerChapeSurf, vThick, vFlags, invoicePrices);
                const ratio = totalPerChapeSurf > 0 ? (vSurf / totalPerChapeSurf) : 0;
                realCalc.base  += fullEval.base * ratio;
                realCalc.extra += fullEval.extra * ratio;
                realCalc.foil  += fullEval.foil * ratio;
                realCalc.mesh  += fullEval.mesh * ratio;
                realCalc.fiber += fullEval.fiber * ratio;
                realCalc.extraThick = Math.max(realCalc.extraThick, fullEval.extraThick);
            });
            const siteEval = computeChapeTotal(totalPerChapeSurf, 5, {}, invoicePrices);
            realCalc.threshold = siteEval.threshold;
            realCalc.truck_cost = siteEval.truck_cost;
            realCalc.discountPct = siteEval.discountPct;
            const grossChape = realCalc.base + realCalc.extra + realCalc.foil + realCalc.mesh + realCalc.fiber + realCalc.threshold + realCalc.truck_cost;
            realCalc.discount = (grossChape * realCalc.discountPct) / 100;
            realCalc.net += grossChape - realCalc.discount;
        } else if ((chapeVolsInWo.length > 0 || (wo.volumes || []).length === 0) && effectiveRealChapeSurface > 0) {
            const c = computeChapeTotal(effectiveRealChapeSurface, effectiveRealChapeThick, realChapeFlags, invoicePrices);
            realCalc.extraThick = c.extraThick;
            realCalc.base  = c.base;
            realCalc.extra = c.extra;
            realCalc.foil  = c.foil;
            realCalc.mesh  = c.mesh;
            realCalc.fiber = c.fiber;
            realCalc.threshold = c.threshold;
            realCalc.truck_cost = c.truck_cost;
            realCalc.discount = c.discount;
            realCalc.discountPct = c.discountPct;
            realCalc.net += c.net;
        }

        // 2. Calcul Izolații PUR / EPS (păstrează suprafața și grosimea proprie a izolației!)
        (wo.volumes || []).forEach(vol => {
            const isoSurface = parseFloat(vol.quantity) || 0;
            const isoThickness = parseFloat(vol.thickness) || 0;
            const labelSafe = (vol.label || '').toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
            
            if (/isolation\s*pur/i.test(labelSafe) && isoSurface > 0) {
                const purThick = isoThickness || isoPurThick || 3;
                const legacyPur = isLegacyPurSnapshot(invoicePrices);
                const purCalc = legacyPur
                    ? calculateLegacyPurPrice(isoSurface, purThick, invoicePrices)
                    : calculatePurPrice(isoSurface, purThick, invoicePrices);
                const isoPurBaseCost = purCalc.total;
                realCalc.isoPurBase += isoPurBaseCost;
                
                let thisPurTotal = isoPurBaseCost;
                
                if (vol.pur_aspiration) {
                    const rate = legacyPur ? parseFloat(invoicePrices.pur_opt_aspiration ?? 2.00) : getPurOptionPrice(invoicePrices, 'pur_opt_aspiration');
                    let cost = rate * isoSurface;
                    realCalc.isoPurOpt += cost;
                    realPurOpts.aspiration += cost;
                    thisPurTotal += cost;
                }
                if (vol.pur_niveller) {
                    const rate = legacyPur ? parseFloat(invoicePrices.pur_opt_niveller ?? 4.25) : getPurOptionPrice(invoicePrices, 'pur_opt_niveller');
                    let cost = rate * isoSurface;
                    realCalc.isoPurOpt += cost;
                    realPurOpts.niveller += cost;
                    thisPurTotal += cost;
                }
                if (vol.pur_poncage) {
                    const rate = legacyPur ? parseFloat(invoicePrices.pur_opt_poncage ?? 1.50) : getPurOptionPrice(invoicePrices, 'pur_opt_poncage');
                    let cost = rate * isoSurface;
                    realCalc.isoPurOpt += cost;
                    realPurOpts.poncage += cost;
                    thisPurTotal += cost;
                }
                if (vol.pur_protection) {
                    const rate = legacyPur ? parseFloat(invoicePrices.pur_opt_protection ?? 1.50) : getPurOptionPrice(invoicePrices, 'pur_opt_protection');
                    let cost = rate * isoSurface;
                    realCalc.isoPurOpt += cost;
                    realPurOpts.protection += cost;
                    thisPurTotal += cost;
                }
                let purDiscountPct = parseFloat(invoicePrices.pur_discount_pct || 0);
                let netPur = thisPurTotal * (1 - purDiscountPct / 100);
                realCalc.purDiscount += thisPurTotal * (purDiscountPct / 100);
                realCalc.purDiscountPct = purDiscountPct;
                realCalc.net += netPur;
            } else if (/isolation\s*eps/i.test(labelSafe) && isoSurface > 0) {
                let epsVol = parseFloat(vol.volume_m3 || ((isoSurface * (isoThickness || 1)) / 100));
                const epsTiers = invoicePrices.eps_volume_thresholds || [
                    { max_m3: 10, price_flat: 1495 },
                    { max_m3: 20, price_per_m3: 160 },
                    { max_m3: 40, price_per_m3: 155 },
                    { max_m3: 99999, price_per_m3: 150 }
                ];
                let epsPrice = 0;
                for (let tier of epsTiers) {
                    if (epsVol <= parseFloat(tier.max_m3 || 99999)) {
                        if (tier.price_flat) epsPrice = parseFloat(tier.price_flat);
                        else epsPrice = epsVol * parseFloat(tier.price_per_m3 || 150);
                        break;
                    }
                }
                if (invoicePrices.custom_eps_price_flat !== undefined && invoicePrices.custom_eps_price_flat !== null && invoicePrices.custom_eps_price_flat !== '') {
                    epsPrice = parseFloat(invoicePrices.custom_eps_price_flat);
                } else if (invoicePrices.custom_eps_price_per_m2 !== undefined && invoicePrices.custom_eps_price_per_m2 !== null && invoicePrices.custom_eps_price_per_m2 !== '') {
                    epsPrice = isoSurface * parseFloat(invoicePrices.custom_eps_price_per_m2);
                } else if (invoicePrices.custom_eps_price_per_m3 !== undefined && invoicePrices.custom_eps_price_per_m3 !== null && invoicePrices.custom_eps_price_per_m3 !== '') {
                    epsPrice = epsVol * parseFloat(invoicePrices.custom_eps_price_per_m3);
                }

                realCalc.isoEpsBase += epsPrice;
                realCalc.isoEpsVol += epsVol;
                realCalc.isoEpsSurface += isoSurface;
                realCalc.isoEpsThickness = isoThickness || 1;
                let epsDiscountPct = parseFloat(invoicePrices.eps_discount_pct || 0);
                let netEps = epsPrice * (1 - epsDiscountPct / 100);
                realCalc.epsDiscount += epsPrice * (epsDiscountPct / 100);
                realCalc.epsDiscountPct = epsDiscountPct;
                realCalc.net += netEps;
            }
        });

        // 3. Sincronizare cu buildQuoteItems (plafon minim PUR 1375€ + facturare minimă Isoflex 850€/1050€)
        const realQuoteUnified = buildQuoteItems(wo, pricingSettings, { isInvoice: true, useInvoiceData: true });
        const purMinItem = (realQuoteUnified.items || []).find(i => i.id === 'pur_min_adj');
        if (purMinItem) {
            realCalc.purMinAdj = parseFloat(purMinItem.price || 0);
        }
        const minInvItem = (realQuoteUnified.items || []).find(i => i.id === 'min_invoice_adj');
        if (minInvItem) {
            realCalc.minInvoiceAdj = parseFloat(minInvItem.price || 0);
        }
        realCalc.net = realQuoteUnified.net;
    }

    const vatRate = vatEnabled ? (parseFloat(vatType) / 100) : 0;
    const realVat   = realCalc ? realCalc.net * vatRate : 0;
    const realGross = realCalc ? realCalc.net + realVat : 0;

    // Alert diferență majoră (>20%)
    const diffPct = (autoNet > 0 && realCalc)
        ? Math.abs((realCalc.net - autoNet) / autoNet * 100)
        : 0;
    const bigDiff = diffPct > 20;

    const handleSyncPrices = () => {
        setShowSyncConfirm(true);
    };

    const executeSyncPrices = async () => {
        setShowSyncConfirm(false);
        setSyncingPrices(true);
        try {
            await api.post(`/admin/work-orders/${id}/sync-prices`);
            showToast(t('work_order_detail.sync_success', 'Les prix ont été synchronisés avec succès.'));
            load(); // reîncarcă datele pentru a afișa noile prețuri
        } catch (err) {
            console.error(err);
            showToast(t('common.error', 'Erreur lors de la synchronisation des prix.'), 'error');
        } finally {
            setSyncingPrices(false);
        }
    };

    // Handler salvare modal Calcul Edit
    const handleCalcEditSave = async () => {
        if (!calcEditForm) return;
        setCalcEditSaving(true);
        try {
            // 1. Păstrăm volumele care NU sunt de izolație și NU sunt șapă (dacă există altele)
            const otherVolumes = (wo.volumes || []).filter(v => {
                const labelSafe = (v.label || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
                const isChape = /chape|[sșş]ap[aăâ]/i.test(labelSafe);
                const isPur = /isolation\s*pur/i.test(labelSafe);
                const isEps = /isolation\s*eps/i.test(labelSafe);
                return !isChape && !isPur && !isEps;
            });

            // 2. Adăugăm chapes modificate (cu suport m² parțiali per opțiune, plafonați la max suprafața zonei)
            const optSurf = (val, maxSurf) => {
                const n = parseFloat(val);
                if (isNaN(n) || n <= 0) return null;
                return maxSurf > 0 ? Math.min(maxSurf, n) : n;
            };
            const modifiedChapes = (calcEditForm.chapes || []).map(c => {
                const q = parseFloat(c.surface) || 0;
                return {
                    label: c.label || 'Șapă',
                    quantity: q,
                    unit: 'm²',
                    thickness: parseFloat(c.thickness) || 5,
                    has_foil: !!c.has_foil,
                    has_mesh: !!c.has_mesh,
                    has_fiber: !!c.has_fiber,
                    has_duramint: !!c.has_duramint,
                    foil_surface: c.has_foil ? optSurf(c.foil_surface, q) : null,
                    mesh_surface: c.has_mesh ? optSurf(c.mesh_surface, q) : null,
                    fiber_surface: (c.has_fiber || c.has_duramint) ? optSurf(c.fiber_surface, q) : null,
                };
            }).filter(c => c.quantity > 0);

            // 3. Adăugăm PUR (cu opțiunile & m² parțiali plafonați per fiecare zonă PUR, max 20 cm)
            const validPurs = (calcEditForm.pur_isolations || []).filter(p => (parseFloat(p.surface) || 0) > 0);
            const modifiedPurs = validPurs.map((p, idx) => {
                const q = parseFloat(p.surface) || 0;
                return {
                    label: validPurs.length > 1 ? `Isolation PUR ${idx + 1}` : 'Isolation PUR',
                    quantity: q,
                    unit: 'm²',
                    thickness: Math.min(20, parseFloat(p.thickness) || 3),
                    pur_aspiration: !!p.pur_aspiration,
                    pur_niveller: !!p.pur_niveller,
                    pur_poncage: !!p.pur_poncage,
                    pur_protection: !!p.pur_protection,
                    pur_aspiration_surface: p.pur_aspiration ? optSurf(p.pur_aspiration_surface, q) : null,
                    pur_niveller_surface: p.pur_niveller ? optSurf(p.pur_niveller_surface, q) : null,
                    pur_poncage_surface: p.pur_poncage ? optSurf(p.pur_poncage_surface, q) : null,
                    pur_protection_surface: p.pur_protection ? optSurf(p.pur_protection_surface, q) : null,
                };
            });

            // 4. Adăugăm EPS (cu m² + grosime + m³ per fiecare zonă EPS)
            const validEps = (calcEditForm.eps_isolations || []).filter(e => (parseFloat(e.surface) || 0) > 0 || (parseFloat(e.volume_m3) || 0) > 0);
            const modifiedEps = validEps.map((e, idx) => {
                const surf = parseFloat(e.surface) || 0;
                const thick = parseFloat(e.thickness) || 5;
                const volM3 = (e.volume_m3 !== undefined && e.volume_m3 !== '' && !isNaN(parseFloat(e.volume_m3)))
                    ? parseFloat(e.volume_m3)
                    : Number(((surf * thick) / 100).toFixed(2));
                return {
                    label: validEps.length > 1 ? `Isolation EPS ${idx + 1}` : 'Isolation EPS',
                    quantity: surf,
                    eps_surface: surf,
                    unit: 'm³',
                    thickness: thick,
                    volume_m3: volM3
                };
            });

            const newVolumes = [...otherVolumes, ...modifiedChapes, ...modifiedPurs, ...modifiedEps];
            const editedEpsTiers = [
                { max_m3: 10, price_flat: parseFloat(calcEditForm.eps_tier1_flat) || 1495, price_per_m3: null },
                { max_m3: 20, price_flat: null, price_per_m3: parseFloat(calcEditForm.eps_tier2_m3) || 160 },
                { max_m3: 40, price_flat: null, price_per_m3: parseFloat(calcEditForm.eps_tier3_m3) || 155 },
                { max_m3: 99999, price_flat: null, price_per_m3: parseFloat(calcEditForm.eps_tier4_m3) || 150 }
            ];
            const newPrices = {
                ...(wo.prices || {}),
                base: parseFloat(calcEditForm.base_price) || 0,
                extra: parseFloat(calcEditForm.extra_price) || 0,
                extra_thickness_price_per_cm: parseFloat(calcEditForm.extra_price) || 0,
                foil: parseFloat(calcEditForm.foil_price) || 0,
                mesh: parseFloat(calcEditForm.mesh_price) || 0,
                fiber: parseFloat(calcEditForm.fiber_price) || 0,
                discount_pct: parseFloat(calcEditForm.discount_pct) || 0,
                custom_threshold: calcEditForm.custom_threshold !== '' ? parseFloat(calcEditForm.custom_threshold) : null,
                pur_discount_pct: parseFloat(calcEditForm.pur_discount_pct) || 0,
                eps_discount_pct: parseFloat(calcEditForm.eps_discount_pct) || 0,
                // PUR (păstrează matricea oficială din pricingSettings dacă devizul vechi nu avea PUR)
                ...(pricingSettings?.pur_price_matrix && !wo.prices?.pur_price_matrix ? { pur_price_matrix: pricingSettings.pur_price_matrix } : {}),
                ...(pricingSettings?.pur_minimum_execution_price !== undefined && wo.prices?.pur_minimum_execution_price === undefined ? { pur_minimum_execution_price: pricingSettings.pur_minimum_execution_price } : {}),
                pur_base_price_3cm: parseFloat(calcEditForm.pur_base_price_3cm) || 0,
                pur_step_price_up_to_10cm: parseFloat(calcEditForm.pur_step_price_up_to_10cm) || 0,
                pur_extra_price_above_10cm: parseFloat(calcEditForm.pur_extra_price_above_10cm) || 0,
                pur_opt_aspiration: parseFloat(calcEditForm.pur_opt_aspiration) || 0,
                pur_opt_niveller: parseFloat(calcEditForm.pur_opt_niveller) || 0,
                pur_opt_poncage: parseFloat(calcEditForm.pur_opt_poncage) || 0,
                pur_opt_protection: parseFloat(calcEditForm.pur_opt_protection) || 0,
                eps_volume_thresholds: editedEpsTiers,
            };
            
            if (calcEditForm.custom_eps_price_flat !== '') {
                newPrices.custom_eps_price_flat = parseFloat(calcEditForm.custom_eps_price_flat);
            } else {
                delete newPrices.custom_eps_price_flat;
                newPrices.custom_eps_price_flat = null; // force remove for backend
            }
            if (calcEditForm.custom_eps_price_per_m3 !== '') {
                newPrices.custom_eps_price_per_m3 = parseFloat(calcEditForm.custom_eps_price_per_m3);
            } else {
                delete newPrices.custom_eps_price_per_m3;
                newPrices.custom_eps_price_per_m3 = null;
            }
            
            // Stergem logica cu threshold daca preturile au fost editate custom
            delete newPrices.base_price_sqm;
            delete newPrices.base_price_sqm_large;
            delete newPrices.base_large;
            delete newPrices.base_threshold;
            delete newPrices.extra_large;
            delete newPrices.extra_threshold;
            delete newPrices.fiber_price_sqm;
            delete newPrices.fiber_price_sqm_large;
            delete newPrices.fiber_large;
            delete newPrices.fiber_threshold;
            // Calcul nou estimat
            const totalChapeSurface = (calcEditForm.chapes || []).reduce((sum, c) => sum + (parseFloat(c.surface) || 0), 0);
            
            // Compute base totals without threshold and truck cost
            const chapeTotals = (calcEditForm.chapes || []).map(c => {
                return computeChapeTotal(parseFloat(c.surface) || 0, parseFloat(c.thickness) || 0, c, newPrices);
            });
            
            let totalNet = chapeTotals.reduce((sum, c) => sum + (c.base + c.extra + c.foil + c.mesh + c.fiber), 0);
            
            // Re-evaluate threshold & truck cost on TOTAL surface
            let threshold = 0;
            const thresholds = newPrices?.surface_thresholds || [];
            if (newPrices?.custom_threshold !== undefined && newPrices.custom_threshold !== null && newPrices.custom_threshold !== '') {
                threshold = parseFloat(newPrices.custom_threshold) || 0;
            } else if (thresholds.length > 0) {
                const match = thresholds.find(t => totalChapeSurface >= parseFloat(t.min_sqm) && totalChapeSurface <= parseFloat(t.max_sqm));
                if (match) threshold = parseFloat(match.extra_charge) || 0;
            }
            
            let truck_cost = parseFloat(newPrices?.truck_cost || 0);
            const actualDistKm = parseFloat(newPrices?.distance_km || 0);
            
            if (truck_cost <= 0 && pricingSettings && actualDistKm > 0) {
                const truckFlat = parseFloat(pricingSettings.truck_extra_price_flat || 0);
                const distThreshold = parseFloat(pricingSettings.truck_distance_threshold_km || 50);
                const surfThreshold = parseFloat(pricingSettings.truck_surface_threshold_free_sqm || 500);
                if (truckFlat > 0 && actualDistKm > distThreshold && totalChapeSurface <= surfThreshold) {
                    truck_cost = truckFlat;
                }
            }
            
            totalNet += threshold + truck_cost;
            const discountPct = parseFloat(newPrices?.discount_pct || 0);
            totalNet = totalNet - (totalNet * discountPct / 100);
            
            // Also add PUR and EPS to estimated price (rough approx, backend might recalculate)
            // Wait, does estimated_price currently include PUR/EPS?
            // computeChapeTotal only returns Chape total!
            const newCalc = { net: totalNet };

            // Sincronizare automată TVA în funcție de noile date de client/lucrare
            let newVatType = newPrices.vat_type;
            if (calcEditForm.client_type === 'pj' || calcEditForm.client_type === 'juridica') {
                newVatType = pricingSettings ? String(pricingSettings.vat_legal_entity ?? 0) : '0';
            } else if (calcEditForm.work_type === 'repair') {
                newVatType = pricingSettings ? String(pricingSettings.vat_physical_repair ?? 6) : '6';
            } else {
                newVatType = pricingSettings ? String(pricingSettings.vat_physical_new ?? 21) : '21';
            }
            newPrices.vat_type = newVatType;

            const tempWo = { ...wo, volumes: newVolumes, prices: newPrices, client_type: calcEditForm.client_type, work_type: calcEditForm.work_type };
            const newQuote = buildQuoteItems(tempWo, pricingSettings);

            // Update the legacy proforma_data object so the public page sees the changes
            const newProformaData = {
                ...(wo.proforma_data || {}),
                discountPct: newPrices.discount_pct,
                vatRate: newVatType,
                items: newQuote.items,
                net: newQuote.net,
                vatAmount: newQuote.vatAmount,
                totalGross: newQuote.totalGross,
                lastModifiedBy: user?.name || user?.email || 'Admin',
                lastModifiedAt: new Date().toISOString()
            };
            
            const res = await api.put(`/admin/work-orders/${id}`, { 
                client_type: calcEditForm.client_type,
                work_type: calcEditForm.work_type,
                volumes: newVolumes, 
                estimated_price: String(newQuote.net || newCalc.net), 
                prices: newPrices,
                proforma_data: newProformaData
            });
            setWo(res.data);
            setVatType(String(newVatType));
            setCalcEditOpen(false);
            showToast(t('work_order_detail.calc_edit.saved', 'Calcul mis à jour avec succès.'));
            
            // Si le discount a changé, proposer d'envoyer une notification au client
            const oldDiscountPct = parseFloat(wo.prices?.discount_pct || 0);
            const newDiscountPct = parseFloat(calcEditForm.discount_pct || 0);
            if (oldDiscountPct !== newDiscountPct && newDiscountPct > 0 && res.data?.client_email) {
                setTimeout(() => setShowDiscountNotifyPrompt(true), 500);
            }
        } catch (e) {
            console.error("Save calc error:", e?.response?.data || e.message);
            showToast(t('work_order_detail.calc_edit.error', 'Erreur lors de la sauvegarde du calcul.'), 'error');
        } finally {
            setCalcEditSaving(false);
        }
    };

    // Handler salvare modal Calcul Real Edit
    const handleCalcRealEditSave = async () => {
        if (!calcRealEditForm) return;
        setCalcRealEditSaving(true);
        try {
            const surface = parseFloat(calcRealEditForm.surface) || 0;
            const thickness = parseFloat(calcRealEditForm.thickness) || 0;
            
            const newInvoicePrices = {
                has_foil: !!calcRealEditForm.has_foil,
                has_mesh: !!calcRealEditForm.has_mesh,
                has_fiber: !!calcRealEditForm.has_fiber,
                has_duramint: !!calcRealEditForm.has_duramint,
            };

            const newPrices = {
                ...(wo.prices || {}),
                invoice: newInvoicePrices
            };

            const res = await api.put(`/admin/work-orders/${id}`, { 
                actual_surface_m2: surface, 
                actual_thickness_cm: thickness, 
                prices: newPrices 
            });
            setWo(res.data);
            setCalcRealEditOpen(false);
            showToast(t('work_order_detail.calc_edit_real.saved', 'Calcul réel mis à jour avec succès !'));
        } catch (e) {
            showToast(t('work_order_detail.calc_edit_real.error', 'Erreur lors de la sauvegarde du calcul réel.'), 'error');
        } finally {
            setCalcRealEditSaving(false);
        }
    };

    const rawVolumeTotal = (wo.volumes || []).reduce((a, v) => a + (parseFloat(v.quantity) || 0), 0)
    const fallbackSurface = parseFloat(wo.surface_area) || parseFloat(wo.surface) || 0;
    const volumeTotal = rawVolumeTotal > 0 ? rawVolumeTotal : fallbackSurface;

    // Charts
    const hoursPerUser = {}
    ;(sessions?.sessions || []).forEach(s => {
        if (!hoursPerUser[s.user_name]) hoursPerUser[s.user_name] = 0
        hoursPerUser[s.user_name] += s.hours || 0
    })
    
    const activeWorkersCount = Object.keys(hoursPerUser).length;
    const workersValue = activeWorkersCount > 0 ? activeWorkersCount : (wo.assigned_team_name || '—');
    const workersSub = activeWorkersCount > 0 ? t('work_order_detail.kpi.clocked_in', 'ont pointé') : t('work_order_detail.kpi.assigned', 'assignée');
    
    const rawMaxThickness = (wo.volumes || []).reduce((a, v) => Math.max(a, parseFloat(v.thickness) || 0), 0);
    const fallbackThick = parseFloat(wo.thickness) || 0;
    const maxThickness = rawMaxThickness > 0 ? rawMaxThickness : fallbackThick;
    
    const volUnit = (wo.volumes || [])[0]?.unit || 'm²';
    const volSub = volUnit;
    const hoursChartData = Object.entries(hoursPerUser).map(([name, hours]) => ({
        name: name.split(' ')[0],
        ore: parseFloat(hours.toFixed(2))
    }))
    const matPieData = (wo.materials_consumed || [])
        .filter(m => m.name && m.quantity)
        .map(m => ({ name: m.name, value: parseFloat(m.quantity) || 0 }))
        .slice(0, 6)

    const hasSig = wo.client_signature && (wo.status === 'confirmed' || wo.status === 'completed')
    const wasAlreadySentToClient = Boolean(
        wo?.prices?.quote_last_sent_at
        || ['sent', 'confirmed', 'scheduled', 'in_progress'].includes(wo?.status)
        || wo?.prices?.disable_preferential_pricing
        || wo?.client_signature
        || wo?.confirmed_at
    )
    const hasUnsentQuoteChanges = Boolean(wo?.prices?.quote_unsent_changes && wasAlreadySentToClient)
    const lastQuoteSentAt = wo?.prices?.quote_last_sent_at || null
    const lastQuoteSentWasUpdate = Boolean(wo?.prices?.quote_last_sent_was_update)
    const lastQuoteSentChannels = wo?.prices?.quote_last_sent_channels || {}
    const fmtShortQuoteTime = (iso) => {
        if (!iso) return ''
        const d = new Date(iso)
        if (Number.isNaN(d.getTime())) return ''
        return d.toLocaleString('fr-BE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
    }
    const lastSentChannelText = [
        lastQuoteSentChannels.email ? 'Email' : null,
        lastQuoteSentChannels.whatsapp ? 'WhatsApp' : null,
    ].filter(Boolean).join(' + ')

    const pageContent = (
        <div className="w-full space-y-2.5 pb-8">

            {/* ── Header (Single-Line Compact Apple HIG Toolbar Card) ─────────────────────── */}
            <div className="apple-craft-card bg-white/95 dark:bg-slate-900/95 backdrop-blur-xl rounded-2xl border border-slate-200/90 dark:border-slate-800 px-3 py-2 sm:px-4 sm:py-2.5 flex flex-row flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0 flex-1">
                    <button onClick={() => goBack()}
                        className="hidden sm:flex w-8.5 h-8.5 items-center justify-center rounded-full bg-slate-100/90 hover:bg-slate-200/80 dark:bg-slate-800 dark:hover:bg-slate-700 border border-slate-200/90 dark:border-slate-700 transition-colors shrink-0 cursor-pointer">
                        <ChevronLeft className="w-4.5 h-4.5 text-slate-700 dark:text-slate-300" />
                    </button>
                    <div className="hidden sm:flex w-9 h-9 bg-sky-500/15 dark:bg-sky-950/70 border border-sky-500/25 dark:border-sky-800/70 rounded-xl items-center justify-center shrink-0">
                        <ClipboardList className="w-4.5 h-4.5 text-[color:var(--tenant-bg)] dark:text-sky-400" />
                    </div>
                    <div className="flex items-center gap-1.5 sm:gap-2.5 min-w-0 flex-wrap">
                        <h1 className="text-[16px] sm:text-[21px] font-black text-slate-950 dark:text-white leading-tight truncate tracking-tight max-w-[150px] sm:max-w-none">
                            {wo.client_name && wo.client_name !== 'None' ? wo.client_name : wo.title}
                        </h1>
                        {wo.quote_number && (
                            <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 border border-slate-200/90 dark:border-slate-700 text-[11px] sm:text-[12.5px] font-black text-slate-700 dark:text-slate-200 tabular-nums">
                                {wo.quote_number}
                            </span>
                        )}
                        <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] sm:text-[12px] font-extrabold ${cfg.color}`}>
                            <span className={`w-1.5 h-1.5 rounded-full ${cfg.dot}`} />
                            {cfg.label}
                        </span>
                        {hasUnsentQuoteChanges ? (
                            <button
                                type="button"
                                onClick={() => openQuoteSendModal(true)}
                                title={
                                    wo?.prices?.quote_modified_by
                                        ? `${t('work_order_detail.quote_modified_unsent_tip', 'Devis modifié et non encore renvoyé au client')} (${wo.prices.quote_modified_by} · ${fmtShortQuoteTime(wo.prices.quote_modified_at)})`
                                        : t('work_order_detail.quote_modified_unsent_tip', 'Devis modifié et non encore renvoyé au client')
                                }
                                className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] sm:text-[11.5px] font-extrabold bg-amber-500/15 text-amber-800 dark:text-amber-300 border border-amber-500/35 hover:bg-amber-500/25 transition-colors cursor-pointer whitespace-nowrap"
                            >
                                <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse shrink-0" />
                                <span>{t('work_order_detail.quote_modified_unsent', 'Devis modifié — non renvoyé')}</span>
                            </button>
                        ) : (lastQuoteSentAt && lastQuoteSentWasUpdate) ? (
                            <span
                                title={
                                    wo?.prices?.quote_last_sent_by
                                        ? `${t('work_order_detail.quote_update_sent_tip', 'Modification envoyée au client')} (${wo.prices.quote_last_sent_by}${lastSentChannelText ? ` · ${lastSentChannelText}` : ''})`
                                        : t('work_order_detail.quote_update_sent_tip', 'Modification envoyée au client')
                                }
                                className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] sm:text-[11.5px] font-extrabold bg-emerald-500/12 text-emerald-800 dark:text-emerald-300 border border-emerald-500/30 whitespace-nowrap tabular-nums"
                            >
                                <Check className="w-3 h-3 stroke-[2.8] shrink-0" />
                                <span>
                                    {t('work_order_detail.quote_update_sent', 'Modification envoyée')}
                                    {lastSentChannelText ? ` (${lastSentChannelText})` : ''} · {fmtShortQuoteTime(lastQuoteSentAt)}
                                </span>
                            </span>
                        ) : null}
                    </div>
                </div>
                <div className="flex gap-1.5 sm:gap-2 ml-auto shrink-0 items-center">
                    {quoteIds.length > 0 && (
                        <div className="flex items-center gap-1 bg-slate-100/90 dark:bg-slate-800/90 border border-slate-200/90 dark:border-slate-700 rounded-full p-1 shadow-inner mr-1">
                            <button 
                                onClick={() => navigate(`/admin/work-orders/${prevId}`, { state: location.state })}
                                disabled={!prevId}
                                title={t('common.prev', 'Précédent')}
                                className="w-7.5 h-7.5 flex items-center justify-center rounded-full bg-white dark:bg-slate-900 hover:bg-slate-50 text-slate-700 dark:text-slate-300 border border-slate-200/90 dark:border-slate-700 disabled:opacity-30 transition-colors cursor-pointer"
                            >
                                <ChevronLeft className="w-4 h-4" />
                            </button>
                            <span className="text-[12.5px] font-extrabold text-slate-700 dark:text-slate-300 px-2 tabular-nums">{currentIndex + 1} / {quoteIds.length}</span>
                            <button 
                                onClick={() => navigate(`/admin/work-orders/${nextId}`, { state: location.state })}
                                disabled={!nextId}
                                title={t('common.next', 'Suivant')}
                                className="w-7.5 h-7.5 flex items-center justify-center rounded-full bg-white dark:bg-slate-900 hover:bg-slate-50 text-slate-700 dark:text-slate-300 border border-slate-200/90 dark:border-slate-700 disabled:opacity-30 transition-colors cursor-pointer"
                            >
                                <ChevronRight className="w-4 h-4" />
                            </button>
                        </div>
                    )}
                    <HourlyWeather 
                        lat={lat || 50.8503} 
                        lon={lon || 4.3517} 
                        dateStr={wo.start_date || wo.deadline_date || wo.created_at} 
                        address={address}
                        orderTime={wo.start_time}
                        inline={true}
                    />
                    <div className="flex items-center gap-2.5 p-1.5 rounded-full bg-slate-100/90 dark:bg-slate-800/90 border border-slate-200/90 dark:border-slate-700/80 shadow-inner">
                        <button
                            onClick={async () => {
                                try {
                                    await api.post(`/admin/work-orders/${id}/mark-unread`);
                                    showToast(t('work_order_detail.marked_unread', 'Marcat ca necitit!'), 'success');
                                } catch(e) {
                                    console.error(e);
                                    showToast('Eroare la marcarea ca necitit.', 'error');
                                }
                            }}
                            className="w-9.5 h-9.5 flex items-center justify-center rounded-full bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-700 text-slate-600 hover:text-[color:var(--tenant-bg)] dark:text-slate-300 transition-colors shrink-0 shadow-2xs cursor-pointer"
                            title={t('work_order_detail.mark_unread_desc', 'Marchează înapoi ca Nou (Necitit)')}
                        >
                            <EyeOff className="w-4 h-4" />
                        </button>
                        {wo.token && (
                            <>
                                <button
                                    onClick={() => {
                                        const clientLink = wo.is_invoiced 
                                            ? `${window.location.origin}/public/proforma/${wo.token}?type=invoice`
                                            : `${window.location.origin}/confirm/${wo.token}`;
                                        navigator.clipboard.writeText(clientLink)
                                        showToast(t('quotes.link_copied', 'Le lien du client a été copié dans le presse-papiers !'))
                                        setCopiedLink(true)
                                        setTimeout(() => setCopiedLink(false), 3000)
                                    }}
                                    className={`w-9.5 h-9.5 flex items-center justify-center rounded-full transition-colors shrink-0 shadow-2xs cursor-pointer ${copiedLink ? 'bg-emerald-600 text-white border border-emerald-600' : 'bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-700 text-slate-600 hover:text-[color:var(--tenant-bg)] dark:text-slate-300'}`}
                                    title={wo.is_invoiced ? t('quotes.copy_link_invoice', 'Copier le lien de la facture') : t('quotes.copy_link_desc', 'Envoyer ce lien au client pour signature')}
                                >
                                    {copiedLink ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                                </button>
                                <a
                                    href={wo.is_invoiced 
                                        ? `/public/proforma/${wo.token}?type=invoice`
                                        : `/confirm/${wo.token}`}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="w-9.5 h-9.5 flex items-center justify-center rounded-full bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-700 text-slate-600 hover:text-[color:var(--tenant-bg)] dark:text-slate-300 transition-colors shrink-0 shadow-2xs"
                                    title={t('quotes.open_link', 'Ouvrir le lien')}
                                >
                                    <ExternalLink className="w-4 h-4" />
                                </a>
                            </>
                        )}
                        {wo.status !== 'completed' && wo.status !== 'cancelled' && wo.status !== 'draft' && (
                            <button
                                onClick={() => setShowCompleteConfirm(true)}
                                className="flex items-center justify-center w-9.5 h-9.5 rounded-full bg-white dark:bg-slate-900 text-emerald-600 border border-slate-200/90 dark:border-slate-700 hover:bg-emerald-50 transition-colors shrink-0 shadow-2xs cursor-pointer"
                                title={t('work_order_detail.mark_completed_btn', 'Marquer comme terminé')}
                            >
                                <CheckCircle2 className="w-4 h-4" />
                            </button>
                        )}
                        <button 
                            onClick={() => setShowDeleteConfirm(true)}
                            className="flex items-center justify-center w-9.5 h-9.5 rounded-full bg-white dark:bg-slate-900 text-rose-600 border border-slate-200/90 dark:border-slate-700 hover:bg-rose-50 transition-colors shrink-0 shadow-2xs cursor-pointer"
                            title={t('common.delete', 'Supprimer')}
                        >
                            <Trash2 className="w-4 h-4" />
                        </button>

                        {(wo.client_email || wo.client_phone) && (
                            <button
                                onClick={() => openQuoteSendModal()}
                                className="relative flex items-center justify-center w-9.5 h-9.5 rounded-full bg-white dark:bg-slate-900 text-[color:var(--tenant-bg)] border border-slate-200/90 dark:border-slate-700 hover:bg-sky-50 transition-colors shrink-0 shadow-2xs cursor-pointer"
                                title={
                                    hasUnsentQuoteChanges
                                        ? t('work_order_detail.resend_updated_title', 'Renvoyer le devis mis à jour (Email & WhatsApp)')
                                        : t('work_order_detail.send_quote_title', 'Envoyer le devis (Email & WhatsApp)')
                                }
                            >
                                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" /></svg>
                                {hasUnsentQuoteChanges && (
                                    <span className="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-amber-500 ring-2 ring-white dark:ring-slate-900" />
                                )}
                            </button>
                        )}
                        {isLiveTrackEligibleToday && (
                            <button
                                type="button"
                                onClick={handleQuickLiveTrackAction}
                                className={`flex items-center justify-center w-9.5 h-9.5 rounded-full transition-colors shrink-0 shadow-2xs cursor-pointer border ${
                                    copiedLiveTrack
                                        ? 'bg-emerald-600 text-white border-emerald-600'
                                        : 'bg-white dark:bg-slate-900 text-sky-600 dark:text-sky-400 border-sky-400/80 dark:border-sky-700 hover:bg-sky-50 dark:hover:bg-sky-950/60'
                                }`}
                                title={t('planning.quick_live_link_tooltip', 'Copier / partager le lien live client (suivi camion)')}
                            >
                                {copiedLiveTrack ? <Check className="w-4 h-4 stroke-[2.6]" /> : <Share2 className="w-4 h-4" />}
                            </button>
                        )}
                        {!isPastOrCompletedWorkOrder && (wo.client_phone || wo.client_email) && (
                            <button
                                type="button"
                                onClick={handleOpenReminderModal}
                                className={`relative flex items-center justify-center w-9.5 h-9.5 rounded-full transition-colors shrink-0 shadow-2xs cursor-pointer border ${
                                    isReminderConfirmed
                                        ? 'bg-emerald-600 hover:bg-emerald-700 text-white border-emerald-700'
                                        : isReminderSent
                                            ? 'bg-sky-500 hover:bg-sky-600 text-white border-sky-600'
                                            : 'bg-white dark:bg-slate-900 hover:bg-emerald-50 text-emerald-600 border-emerald-500/90'
                                }`}
                                title={
                                    isReminderConfirmed
                                        ? t('planning.reminder_status_confirmed', 'CONFIRMÉ par le client ✓✓')
                                        : isReminderSent
                                            ? t('planning.reminder_status_sent', 'Rappel ENVOYÉ ✈️✓ (en attente de confirmation du client)')
                                            : t('planning.send_whatsapp_reminder', 'Non envoyé — Cliquez pour envoyer un rappel WhatsApp & Email au client')
                                }
                            >
                                {isReminderConfirmed ? (
                                    <CheckCheck className="w-4.5 h-4.5 stroke-[2.6]" />
                                ) : isReminderSent ? (
                                    <>
                                        <Send className="w-3.5 h-3.5 stroke-[2.4] -ml-0.5" />
                                        <span className="absolute -bottom-0.5 -right-0.5 w-3.5 h-3.5 rounded-full bg-amber-400 text-slate-950 flex items-center justify-center border border-white">
                                            <Check className="w-2.5 h-2.5 stroke-[3.2]" />
                                        </span>
                                    </>
                                ) : (
                                    <svg className="w-4.5 h-4.5 fill-current" viewBox="0 0 24 24">
                                        <path d="M12.031 6.172c-3.181 0-5.767 2.586-5.768 5.766-.001 1.298.38 2.27 1.019 3.287l-.582 2.128 2.182-.573c.978.58 1.911.928 3.145.929 3.178 0 5.767-2.587 5.768-5.766.001-3.187-2.575-5.77-5.764-5.771zm3.392 8.244c-.144.405-.837.774-1.17.824-.299.045-.677.063-1.092-.069-.252-.08-.575-.187-.988-.365-1.739-.751-2.874-2.502-2.961-2.617-.087-.116-.708-.94-.708-1.793s.448-1.273.607-1.446c.159-.173.346-.217.462-.217l.332.006c.106.005.249-.04.39.298.144.347.491 1.2.534 1.287.043.087.072.188.014.304-.058.116-.087.188-.173.289l-.26.304c-.087.086-.177.18-.076.354.101.174.449.741.964 1.201.662.591 1.221.774 1.394.86s.274.072.376-.043c.101-.116.433-.506.549-.68.116-.173.231-.145.39-.087s1.011.477 1.184.564.289.13.332.202c.045.072.045.419-.1.824zm-3.423-14.416c-6.627 0-12 5.373-12 12 0 2.126.556 4.122 1.532 5.854l-1.532 5.596 5.736-1.505c1.694.922 3.633 1.447 5.698 1.447 6.627 0 12-5.373 12-12 0-6.627-5.373-12-12-12z"/>
                                    </svg>
                                )}
                            </button>
                        )}
                    </div>
                </div>
            </div>

            {/* ── Apple macOS Tahoe Segmented Tab Bar (Top — Full-Page Tabs) ── */}
            {(() => {
                let tabNetVal = 0;
                let tabGrossVal = 0;
                let tabVatRate = 0;
                try {
                    const qBuilt = buildQuoteItems(wo, pricingSettings);
                    tabNetVal = Number(qBuilt?.net || qBuilt?.total || 0);
                    tabVatRate = Number(qBuilt?.vatRate || 0);
                    tabGrossVal = Number(qBuilt?.totalGross || (tabNetVal * (1 + tabVatRate / 100)));
                } catch {}
                if (!(tabNetVal > 0)) {
                    tabNetVal = parseFloat(wo.estimated_price) || 0;
                    tabGrossVal = tabNetVal * (1 + tabVatRate / 100);
                }
                const tabPriceDisplay = tabNetVal > 0
                    ? (tabVatRate > 0
                        ? `${Math.round(tabGrossVal).toLocaleString('de-DE')} € ${t('work_order_detail.kpi.ttc_short', 'TTC')}`
                        : `${Math.round(tabNetVal).toLocaleString('de-DE')} € ${t('work_order_detail.kpi.ht_short', 'HT')}`)
                    : null;
                const mediaCount = photos.length + (wo.documents?.length || 0);
                const visibleMessagesCount = messages.filter(m => m.message !== '[reaction]').length;
                const detailTabs = [
                    {
                        id: 'overview',
                        label: t('work_order_detail.tabs.overview', 'Exécution & Détails'),
                        icon: ClipboardList,
                        badge: volumeTotal > 0 ? `${volumeTotal} ${volSub}` : null,
                    },
                    {
                        id: 'pricing',
                        label: t('work_order_detail.tabs.pricing', 'Prix & Facture'),
                        icon: Calculator,
                        badge: tabPriceDisplay,
                    },
                    {
                        id: 'media',
                        label: t('work_order_detail.tabs.media', 'Photos & Documents'),
                        icon: Camera,
                        badge: mediaCount > 0 ? String(mediaCount) : null,
                    },
                    {
                        id: 'chat',
                        label: t('work_order_detail.tabs.chat', 'Chat Client'),
                        icon: MessageSquare,
                        badge: visibleMessagesCount > 0 ? String(visibleMessagesCount) : null,
                        highlightBadge: visibleMessagesCount > 0,
                    },
                ];

                return (
                    <div className="w-full p-1.5 rounded-2xl bg-white/95 dark:bg-[#1C1C1E] border border-slate-200/90 dark:border-zinc-800 shadow-[0_2px_10px_-3px_rgba(15,23,42,0.06)] grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                        {detailTabs.map(tab => {
                            const Icon = tab.icon;
                            const isActive = activeDetailTab === tab.id;
                            return (
                                <button
                                    key={tab.id}
                                    type="button"
                                    onClick={() => setActiveDetailTab(tab.id)}
                                    className={`w-full min-h-[40px] flex items-center justify-center gap-2 px-3 py-2 rounded-xl text-[12.5px] sm:text-[13px] font-extrabold transition-all whitespace-nowrap min-w-0 cursor-pointer ${
                                        isActive
                                            ? 'ui-segment-active shadow-xs'
                                            : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100/80 dark:hover:bg-zinc-800/70'
                                    }`}
                                >
                                    <Icon className="w-4 h-4 shrink-0" />
                                    <span className="truncate">{tab.label}</span>
                                    {tab.badge && (
                                        <span className={`px-2 py-0.5 rounded-full text-[10.5px] font-extrabold tabular-nums leading-none shrink-0 ${
                                            isActive
                                                ? 'bg-white/20 text-current'
                                                : tab.highlightBadge
                                                    ? 'bg-rose-500 text-white'
                                                    : 'bg-slate-100 dark:bg-zinc-800 text-slate-700 dark:text-zinc-300 border border-slate-200/80 dark:border-zinc-700'
                                        }`}>
                                            {tab.badge}
                                        </span>
                                    )}
                                </button>
                            );
                        })}
                    </div>
                );
            })()}

            {/* ── TAB 1: Overview (KPIs + Hartă & Vreme + Detalii Generale) ──── */}
            {activeDetailTab === 'overview' && (
            <div className="space-y-2.5 mb-4">
            {/* ── KPIs: Ultra-Compact Single-Card Strip on Mobile (<640px), 5-Card Row on Desktop ─── */}
            <div className="sm:hidden rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 px-2.5 py-2 shadow-2xs grid grid-cols-5 divide-x divide-slate-100 dark:divide-slate-800 text-center tabular-nums">
                <div className="px-1 min-w-0">
                    <div className="text-[10px] font-bold text-slate-400 uppercase truncate">{t('logistics.col_team', 'Équipe')}</div>
                    <div className="text-[12.5px] font-black text-slate-900 dark:text-white truncate mt-0.5">
                        {String(workersValue).replace(/^echip[aă]\s*/i, '')}
                    </div>
                </div>
                <div className="px-1 min-w-0">
                    <div className="text-[10px] font-bold text-slate-400 uppercase truncate">{t('work_order_detail.kpi.volume', 'Surface')}</div>
                    <div className="text-[12.5px] font-black text-emerald-600 dark:text-emerald-400 truncate mt-0.5">
                        {volumeTotal > 0 ? `${volumeTotal} m²` : '—'}
                    </div>
                </div>
                <div className="px-1 min-w-0">
                    <div className="text-[10px] font-bold text-slate-400 uppercase truncate">{t('work_order_detail.kpi.thickness', 'Épais.')}</div>
                    <div className="text-[12.5px] font-black text-rose-600 dark:text-rose-400 truncate mt-0.5">
                        {maxThickness > 0 ? `${maxThickness.toFixed(0)} cm` : '—'}
                    </div>
                </div>
                <div className="px-1 min-w-0">
                    <div className="text-[10px] font-bold text-slate-400 uppercase truncate">{t('quotes.sand', 'Sable')}</div>
                    <div className="text-[12.5px] font-black text-amber-600 dark:text-amber-400 truncate mt-0.5">
                        {autoSandKg > 0 ? `${(autoSandKg / 1000).toFixed(1)} t` : matValue}
                    </div>
                </div>
                <div className="px-1 min-w-0">
                    <div className="text-[10px] font-bold text-slate-400 uppercase truncate">{t('quotes.distance', 'Dist.')}</div>
                    <div className="text-[12.5px] font-black text-slate-800 dark:text-slate-200 truncate mt-0.5">
                        {wo.route_distance_km ? `${parseFloat(wo.route_distance_km).toFixed(0)} km` : (wo.prices?.distance_km ? `${(parseFloat(wo.prices.distance_km) * 2).toFixed(0)} km` : (
                            (wo.route_segments && wo.route_segments.length > 0) ? `${(((wo.route_segments).reduce((sum, seg) => sum + (parseFloat(seg.km) || 0), 0)) * 2).toFixed(0)} km` : '—'
                        ))}
                    </div>
                </div>
            </div>

            {/* ── Unified Apple macOS Tahoe Metric Strip (Desktop >= 640px) ─── */}
            {(() => {
                const distDisplay = wo.route_distance_km
                    ? `${parseFloat(wo.route_distance_km).toFixed(1)} km`
                    : (wo.prices?.distance_km
                        ? `${(parseFloat(wo.prices.distance_km) * 2).toFixed(1)} km`
                        : ((wo.route_segments && wo.route_segments.length > 0)
                            ? `${(((wo.route_segments).reduce((sum, seg) => sum + (parseFloat(seg.km) || 0), 0)) * 2).toFixed(1)} km`
                            : '—'));
                let headerTotalNet = 0;
                let headerVatRate = 0;
                let headerTotalGross = 0;
                try {
                    const qBuilt = buildQuoteItems(wo, pricingSettings);
                    headerTotalNet = Number(qBuilt?.net || qBuilt?.total || 0);
                    headerVatRate = Number(qBuilt?.vatRate || 0);
                    headerTotalGross = Number(qBuilt?.totalGross || (headerTotalNet * (1 + headerVatRate / 100)));
                } catch {}
                if (!(headerTotalNet > 0)) {
                    headerTotalNet = parseFloat(wo.estimated_price) || 0;
                    headerTotalGross = headerTotalNet * (1 + headerVatRate / 100);
                }
                const teamDotColor = wo.assigned_team_color || wo.team_color || '#2563eb';
                return (
                    <div className="hidden sm:grid sm:grid-cols-6 rounded-2xl bg-white dark:bg-zinc-900 border border-slate-200/80 dark:border-zinc-800 shadow-[0_2px_10px_-3px_rgba(15,23,42,0.06)] divide-x divide-slate-200/70 dark:divide-zinc-800 overflow-hidden tabular-nums">
                        <div className="px-3.5 py-2.5 min-w-0">
                            <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400 dark:text-zinc-500 truncate">
                                {t('work_order_detail.kpi.employees', 'Équipe')}
                            </p>
                            <p className="mt-0.5 text-[14.5px] font-black text-slate-900 dark:text-white flex items-center gap-1.5 truncate">
                                <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: teamDotColor }} />
                                <span className="truncate">{workersValue}</span>
                            </p>
                            <p className="text-[10.5px] font-medium text-slate-400 dark:text-zinc-500 truncate">{workersSub}</p>
                        </div>

                        <div className="px-3.5 py-2.5 min-w-0">
                            <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400 dark:text-zinc-500 truncate">
                                {matLabel}
                            </p>
                            <p className="mt-0.5 text-[14.5px] font-black text-amber-600 dark:text-amber-400 truncate whitespace-nowrap">
                                {matValue}
                            </p>
                            <p className="text-[10.5px] font-medium text-slate-400 dark:text-zinc-500 truncate">{matSub}</p>
                        </div>

                        <div className="px-3.5 py-2.5 min-w-0">
                            <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400 dark:text-zinc-500 truncate">
                                {t('work_order_detail.kpi.volume', 'Surface')}
                            </p>
                            <p className="mt-0.5 text-[14.5px] font-black text-emerald-600 dark:text-emerald-400 truncate whitespace-nowrap">
                                {volumeTotal > 0 ? `${volumeTotal} ${volSub}` : '—'}
                            </p>
                            <p className="text-[10.5px] font-medium text-slate-400 dark:text-zinc-500 truncate whitespace-nowrap">
                                {wo.actual_surface_m2 ? `${t('reports.real_short', 'Réel')}: ${wo.actual_surface_m2} m²` : volSub}
                            </p>
                        </div>

                        <div className="px-3.5 py-2.5 min-w-0">
                            <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400 dark:text-zinc-500 truncate">
                                {t('work_order_detail.kpi.thickness', 'Épaisseur')}
                            </p>
                            <p className="mt-0.5 text-[14.5px] font-black text-slate-900 dark:text-white truncate whitespace-nowrap">
                                {maxThickness > 0 ? `${maxThickness.toFixed(1)} cm` : '—'}
                            </p>
                            <p className="text-[10.5px] font-medium text-slate-400 dark:text-zinc-500 truncate">
                                {wo.actual_thickness_cm ? `${t('reports.real_short', 'Réel')}: ${Number(wo.actual_thickness_cm).toFixed(1)} cm` : t('work_order_detail.kpi.avg', 'moyenne')}
                            </p>
                        </div>

                        <div className="px-3.5 py-2.5 min-w-0">
                            <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400 dark:text-zinc-500 truncate">
                                {t('work_order_detail.kpi.base_dist', 'Distance Base')}
                            </p>
                            <p className="mt-0.5 text-[14.5px] font-black text-slate-900 dark:text-white truncate whitespace-nowrap">
                                {distDisplay}
                            </p>
                            <p className="text-[10.5px] font-medium text-slate-400 dark:text-zinc-500 truncate">
                                {t('work_order_detail.kpi.round_trip', 'aller-retour')}
                            </p>
                        </div>

                        <button
                            type="button"
                            onClick={() => setActiveDetailTab('pricing')}
                            className="px-3.5 py-2.5 min-w-0 text-left hover:bg-slate-50/90 dark:hover:bg-zinc-800/60 transition-colors cursor-pointer"
                            title={t('work_order_detail.tabs.pricing', 'Prix & Facturation')}
                        >
                            <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400 dark:text-zinc-500 truncate">
                                {headerVatRate > 0
                                    ? t('work_order_detail.kpi.total_ttc', 'Total TTC')
                                    : t('work_order_detail.kpi.total_ht', 'Total HT')}
                            </p>
                            <p className="mt-0.5 text-[14.5px] font-black text-[color:var(--tenant-accent)] dark:text-sky-400 truncate whitespace-nowrap">
                                {headerTotalNet > 0
                                    ? `${Math.round(headerVatRate > 0 ? headerTotalGross : headerTotalNet).toLocaleString('de-DE')} €`
                                    : '—'}
                            </p>
                            <p className="text-[10.5px] font-semibold text-slate-500 dark:text-zinc-400 truncate whitespace-nowrap">
                                {headerTotalNet > 0 && headerVatRate > 0
                                    ? `${t('work_order_detail.kpi.ht_short', 'HT')}: ${Math.round(headerTotalNet).toLocaleString('de-DE')} € · ${t('work_order_detail.kpi.vat_short', 'TVA')} ${headerVatRate}%`
                                    : `${t('work_order_detail.kpi.vat_short', 'TVA')} 0% · ${wo.is_invoiced ? t('invoicing.status_invoiced', 'Facturé') : t('work_order_detail.invoicing.not_invoiced', 'Non facturé')}`}
                            </p>
                        </button>
                    </div>
                );
            })()}

            {/* ── Site Logistics & Sand Control Strip (Estimate #1 → Estimate #2 Morning → Final/Bremat + Grue Alert) ─── */}
            {(() => {
                const sl = wo.site_logistics || wo.prices?.site_logistics || null;
                const brematData = wo.prices?.bremat_data || null;
                const chapeVols = (wo.volumes || []).filter(v => {
                    const lbl = String(v?.label || '').toLowerCase();
                    return !lbl.includes('pur') && !lbl.includes('mousse') && !lbl.includes('eps') && (parseFloat(v?.quantity) || 0) > 0;
                });
                const est1Surf = sl?.grue_alert?.est1_surface_m2 ?? chapeVols.reduce((s, v) => s + (parseFloat(v.quantity) || 0), 0);
                const est1Weighted = chapeVols.reduce((s, v) => s + (parseFloat(v.quantity) || 0) * (parseFloat(v.thickness) || 6), 0);
                const est1Thick = sl?.grue_alert?.est1_thickness_cm ?? (est1Surf > 0 ? Number((est1Weighted / est1Surf).toFixed(1)) : 0);
                const est1Sand = sl?.grue_alert?.est1_sand_tons ?? (est1Weighted > 0 ? Number(((est1Weighted * 16) / 1000).toFixed(2)) : 0);
                const morningM = sl?.morning_measurement || null;
                const finalM = sl?.final_report || sl?.final_measurement || null;
                const grueAlert = sl?.grue_alert || null;
                const brematCheck = sl?.bremat_crosscheck || null;
                const cementDosage = sl?.cement_dosage || null;
                const actualSurf = parseFloat(wo.actual_surface_m2 || finalM?.surface_m2 || 0) || 0;
                const actualThick = parseFloat(wo.actual_thickness_cm || finalM?.thickness_cm || 0) || 0;
                const hasUnbilledIncrease = Boolean(
                    !wo.is_invoiced
                    && est1Surf > 0
                    && actualSurf > 0
                    && ((actualSurf - est1Surf) / est1Surf >= 0.05 || (est1Thick > 0 && actualThick - est1Thick >= 1.0))
                );
                const hasAnyChape = est1Surf > 0 || Boolean(sl) || Boolean(brematData);
                if (!hasAnyChape) return null;

                const needsGrue = Boolean(grueAlert?.needs_grue);
                const hasBrematDiff = Boolean(brematCheck?.has_discrepancy);
                const hasDosageAnomaly = Boolean(cementDosage?.is_anomaly);

                return (
                    <div className={`rounded-2xl border px-3.5 py-2.5 shadow-[0_2px_10px_-3px_rgba(15,23,42,0.06)] transition-colors ${
                        needsGrue
                            ? 'bg-rose-50/75 dark:bg-rose-950/25 border-rose-200/90 dark:border-rose-800/70'
                            : hasBrematDiff
                                ? 'bg-amber-50/70 dark:bg-amber-950/25 border-amber-200/90 dark:border-amber-800/70'
                                : 'bg-white dark:bg-zinc-900 border-slate-200/80 dark:border-zinc-800'
                    }`}>
                        <div className="flex flex-wrap items-center justify-between gap-2.5">
                            {/* Left: 3-stage progression Est. #1 → Est. #2 Matin → Final / Bremat */}
                            <div className="flex flex-wrap items-center gap-2 sm:gap-3 min-w-0 tabular-nums text-[12px]">
                                <div className="flex items-center gap-1.5 shrink-0">
                                    <span className={`w-7 h-7 rounded-xl flex items-center justify-center shrink-0 ${
                                        needsGrue
                                            ? 'bg-rose-500/15 text-rose-600 dark:text-rose-400'
                                            : 'bg-slate-100 dark:bg-zinc-800 text-slate-600 dark:text-zinc-300'
                                    }`}>
                                        <Truck className="w-3.5 h-3.5" />
                                    </span>
                                    <div className="leading-tight">
                                        <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 dark:text-zinc-500 block">
                                            {t('site_logistics.est1_label', 'Est. #1 Devis')}
                                        </span>
                                        <span className="font-extrabold text-slate-900 dark:text-white whitespace-nowrap">
                                            {est1Surf > 0 ? `${est1Surf} m² × ${est1Thick || 6} cm` : '—'}
                                            {est1Sand > 0 ? ` (${est1Sand.toFixed(1)} T)` : ''}
                                        </span>
                                    </div>
                                </div>

                                <span className="text-slate-300 dark:text-zinc-600 font-bold select-none">→</span>

                                <div className="leading-tight">
                                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 dark:text-zinc-500 block">
                                        {t('site_logistics.est2_label', 'Est. #2 Matin')}
                                    </span>
                                    {morningM ? (
                                        <span className="font-extrabold text-slate-900 dark:text-white whitespace-nowrap">
                                            {morningM.surface_m2} m² × {morningM.thickness_cm || est1Thick || 6} cm ({Number(morningM.sand_tons || 0).toFixed(1)} T)
                                            {grueAlert && Number(grueAlert.delta_m2) !== 0 && (
                                                <span className={`ml-1 text-[11px] font-black ${Number(grueAlert.delta_m2) > 0 ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-600 dark:text-emerald-400'}`}>
                                                    {Number(grueAlert.delta_m2) > 0 ? '+' : ''}{grueAlert.delta_m2} m²
                                                </span>
                                            )}
                                        </span>
                                    ) : (
                                        <span className="font-semibold text-slate-400 dark:text-zinc-500 italic">
                                            {t('site_logistics.awaiting_morning', 'En attente équipe')}
                                        </span>
                                    )}
                                </div>

                                {(finalM || brematData?.sand_m3 || brematData?.sand_kg) && (
                                    <>
                                        <span className="text-slate-300 dark:text-zinc-600 font-bold select-none">→</span>
                                        <div className="leading-tight">
                                            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 dark:text-zinc-500 block">
                                                {t('site_logistics.final_bremat_label', 'Final / Bremat')}
                                            </span>
                                            <span className="font-extrabold text-slate-900 dark:text-white whitespace-nowrap">
                                                {finalM ? `${finalM.surface_m2} m² × ${finalM.thickness_cm || est1Thick || 6} cm` : ''}
                                                {finalM && (brematData?.sand_m3 || brematData?.sand_kg) ? ' · ' : ''}
                                                {brematData?.sand_m3 ? `Bremat ${brematData.sand_m3} m³` : (brematData?.sand_kg ? `Bremat ${(Number(brematData.sand_kg) / 1000).toFixed(1)} T` : '')}
                                            </span>
                                        </div>
                                    </>
                                )}
                            </div>

                            {/* Right: Live Grue status badge + Bremat discrepancy pill + Inline measure trigger */}
                            <div className="flex flex-wrap items-center gap-2 ml-auto tabular-nums">
                                {needsGrue && (
                                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11.5px] font-extrabold bg-rose-600 text-white shadow-xs whitespace-nowrap">
                                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                                        <span>
                                            {t('site_logistics.grue_needed_badge', 'Grue nécessaire')} +{Number(grueAlert.deficit_tons || 0).toFixed(1)} T
                                            {' · '}{Number(grueAlert.daily_total_sand_tons || 0).toFixed(1)}/{Number(grueAlert.truck_capacity_tons || 18)} T
                                            {grueAlert.recommended_grue?.team_name ? ` → ${grueAlert.recommended_grue.team_name}${grueAlert.recommended_grue.distance_km != null ? ` (~${grueAlert.recommended_grue.distance_km} km)` : ''}` : ''}
                                        </span>
                                    </span>
                                )}
                                {!needsGrue && grueAlert && morningM && (
                                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-extrabold bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 border border-emerald-500/30 whitespace-nowrap">
                                        <Check className="w-3 h-3 stroke-[2.8] shrink-0" />
                                        <span>
                                            {t('site_logistics.truck_ok_badge', 'Camion OK')} ({Number(grueAlert.daily_total_sand_tons || 0).toFixed(1)}/{Number(grueAlert.truck_capacity_tons || 18)} T)
                                        </span>
                                    </span>
                                )}
                                {hasBrematDiff && (
                                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-extrabold bg-amber-500/20 text-amber-900 dark:text-amber-300 border border-amber-500/40 whitespace-nowrap">
                                        <AlertTriangle className="w-3 h-3 shrink-0" />
                                        <span>
                                            Bremat {brematCheck.bremat_m3} m³ vs {brematCheck.reported_m3} m³ ({brematCheck.diff_pct > 0 ? '+' : ''}{Number(brematCheck.diff_pct).toFixed(0)}%)
                                        </span>
                                    </span>
                                )}
                                {hasDosageAnomaly && (
                                    <span className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-extrabold border whitespace-nowrap ${
                                        cementDosage.status === 'low'
                                            ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/35'
                                            : 'bg-amber-500/20 text-amber-900 dark:text-amber-300 border-amber-500/40'
                                    }`}>
                                        <AlertTriangle className="w-3 h-3 shrink-0" />
                                        <span>
                                            {t('base_calcul.cement_unit', 'ciment')} {cementDosage.kg_per_m3} kg/m³
                                            {cementDosage.status === 'high' && cementDosage.excess_eur > 0 ? ` (+${cementDosage.excess_eur} €)` : ` (${t('base_calcul.dosage_low', 'bas')})`}
                                        </span>
                                    </span>
                                )}
                                {hasUnbilledIncrease && (
                                    <button
                                        type="button"
                                        onClick={() => setActiveDetailTab('pricing')}
                                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-extrabold bg-rose-500/15 hover:bg-rose-500/25 text-rose-700 dark:text-rose-300 border border-rose-500/35 cursor-pointer whitespace-nowrap transition-colors"
                                    >
                                        <AlertTriangle className="w-3 h-3 shrink-0" />
                                        <span>
                                            {t('site_logistics.real_exceeds_quote', 'Réel > Devis')} ({actualSurf > est1Surf ? `+${Number((actualSurf - est1Surf).toFixed(1))} m²` : ''}{actualSurf > est1Surf && actualThick > est1Thick ? ' · ' : ''}{actualThick > est1Thick ? `+${Number((actualThick - est1Thick).toFixed(1))} cm` : ''})
                                        </span>
                                    </button>
                                )}
                                <button
                                    type="button"
                                    onClick={() => {
                                        if (!fieldMeasureOpen) {
                                            setFieldMeasureStage(morningM && !finalM ? 'final' : 'morning');
                                            setFieldMeasureSurface(String(morningM?.surface_m2 || est1Surf || ''));
                                            setFieldMeasureThickness(String(morningM?.thickness_cm || est1Thick || ''));
                                        }
                                        setFieldMeasureOpen(v => !v);
                                    }}
                                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-[11.5px] font-bold bg-slate-100 hover:bg-slate-200/80 dark:bg-zinc-800 dark:hover:bg-zinc-700 text-slate-800 dark:text-zinc-200 border border-slate-200/90 dark:border-zinc-700 transition-colors cursor-pointer whitespace-nowrap"
                                >
                                    <Plus className="w-3.5 h-3.5 shrink-0" />
                                    <span>{t('site_logistics.add_measurement_btn', 'Mesure terrain')}</span>
                                </button>
                            </div>
                        </div>

                        {/* Inline Quick Form for Admin to enter Morning (Est #2) or Final Measurement */}
                        {fieldMeasureOpen && (
                            <div className="mt-2.5 pt-2.5 border-t border-slate-200/80 dark:border-zinc-800 flex flex-wrap items-end gap-2.5">
                                <div className="inline-flex items-center rounded-xl bg-slate-100 dark:bg-zinc-800 p-0.5 border border-slate-200/80 dark:border-zinc-700">
                                    <button
                                        type="button"
                                        onClick={() => setFieldMeasureStage('morning')}
                                        className={`px-3 py-1.5 rounded-[10px] text-[12px] font-bold transition-all cursor-pointer whitespace-nowrap ${
                                            fieldMeasureStage === 'morning'
                                                ? 'bg-[color:var(--tenant-bg)] text-[color:var(--tenant-accent-fg,#ffffff)] shadow-2xs'
                                                : 'text-slate-600 dark:text-zinc-400'
                                        }`}
                                    >
                                        {t('site_logistics.stage_morning', 'Matin (Est. #2)')}
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => setFieldMeasureStage('final')}
                                        className={`px-3 py-1.5 rounded-[10px] text-[12px] font-bold transition-all cursor-pointer whitespace-nowrap ${
                                            fieldMeasureStage === 'final'
                                                ? 'bg-[color:var(--tenant-bg)] text-[color:var(--tenant-accent-fg,#ffffff)] shadow-2xs'
                                                : 'text-slate-600 dark:text-zinc-400'
                                        }`}
                                    >
                                        {t('site_logistics.stage_final', 'Final (exécuté)')}
                                    </button>
                                </div>

                                <div className="w-28">
                                    <label className="block text-[10px] font-bold uppercase text-slate-500 mb-0.5">
                                        {t('site_logistics.surface_input', 'Surface (m²)')}
                                    </label>
                                    <input
                                        type="number"
                                        step="0.5"
                                        min="1"
                                        value={fieldMeasureSurface}
                                        onChange={e => setFieldMeasureSurface(e.target.value)}
                                        placeholder="150"
                                        className="w-full h-9 px-3 rounded-xl border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-800 text-sm font-bold text-slate-900 dark:text-white tabular-nums outline-none focus:ring-2 focus:ring-[color:var(--tenant-bg)]/30"
                                    />
                                </div>

                                <div className="w-28">
                                    <label className="block text-[10px] font-bold uppercase text-slate-500 mb-0.5">
                                        {t('site_logistics.thickness_input', 'Épaisseur (cm)')}
                                    </label>
                                    <input
                                        type="number"
                                        step="0.5"
                                        min="1"
                                        value={fieldMeasureThickness}
                                        onChange={e => setFieldMeasureThickness(e.target.value)}
                                        placeholder={String(est1Thick || 6)}
                                        className="w-full h-9 px-3 rounded-xl border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-800 text-sm font-bold text-slate-900 dark:text-white tabular-nums outline-none focus:ring-2 focus:ring-[color:var(--tenant-bg)]/30"
                                    />
                                </div>

                                <div className="flex items-center gap-1.5 ml-auto">
                                    <button
                                        type="button"
                                        onClick={() => setFieldMeasureOpen(false)}
                                        className="h-9 px-3.5 rounded-xl bg-white dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 text-xs font-bold text-slate-600 dark:text-zinc-300 hover:bg-slate-50 cursor-pointer"
                                    >
                                        {t('common.cancel', 'Annuler')}
                                    </button>
                                    <button
                                        type="button"
                                        disabled={fieldMeasureSaving}
                                        onClick={handleSaveFieldMeasurement}
                                        className="h-9 px-4 rounded-xl bg-[color:var(--tenant-bg)] text-[color:var(--tenant-accent-fg,#ffffff)] text-xs font-extrabold hover:brightness-95 disabled:opacity-50 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                                    >
                                        {fieldMeasureSaving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                                        <span>{t('site_logistics.save_check_grue', 'Enregistrer & vérifier Grue')}</span>
                                    </button>
                                </div>
                            </div>
                        )}
                    </div>
                );
            })()}

            {/* ── Locație & Hartă (Cardul de Vreme în stânga hărții — păstrat 100%) ── */}
            <div className="bg-transparent rounded-2xl border-0 overflow-hidden">
                <div className="px-1 py-0.5 sm:py-1.5 flex flex-row items-center justify-between gap-2 mb-1">
                    {isEditingAddress ? (
                        <div className="flex items-center gap-2 bg-white dark:bg-slate-800 p-1 rounded-lg shadow-sm border border-slate-200 dark:border-slate-700 w-full max-w-md z-50">
                            <div className="flex-1 relative z-50">
                                <AddressAutocomplete
                                    value={editAddressData.address}
                                    onChange={(val) => setEditAddressData({ address: val, lat: null, lon: null })}
                                    onSelect={({ address, lat, lon }) => setEditAddressData({ address, lat, lon })}
                                    placeholder={t('quotes.address', 'Adresse')}
                                    className="!bg-transparent !border-none !text-xs !py-1 !px-2 !shadow-none !h-7 !min-h-0"
                                />
                            </div>
                            <div className="flex shrink-0 gap-1 pr-1">
                                <button 
                                    onClick={handleSaveAddress}
                                    className="p-1 hover:bg-emerald-100 dark:hover:bg-emerald-900/30 text-emerald-600 dark:text-emerald-400 rounded transition-colors"
                                    title={t('common.save', 'Enregistrer')}
                                >
                                    <CheckCircle2 className="w-3.5 h-3.5" />
                                </button>
                                <button 
                                    onClick={() => setIsEditingAddress(false)}
                                    className="p-1 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-500 rounded transition-colors"
                                    title={t('common.cancel', 'Annuler')}
                                >
                                    <X className="w-3.5 h-3.5" />
                                </button>
                            </div>
                        </div>
                    ) : (
                        <div className="flex items-center gap-2 group min-w-0 flex-1">
                            <MapPin className="w-4 h-4 sm:w-5 sm:h-5 text-[color:var(--tenant-bg)] dark:text-sky-400 shrink-0" />
                            <div className="font-black text-slate-900 dark:text-white text-[13.5px] sm:text-[16px] uppercase tracking-wide truncate flex-1">{address || t('work_order_detail.location.no_address', 'Aucune adresse spécifiée')}</div>
                            <button
                                onClick={() => {
                                    setEditAddressData({ address: wo.site_address || '', lat: wo.site_latitude, lon: wo.site_longitude });
                                    setIsEditingAddress(true);
                                }}
                                className="w-7.5 h-7.5 sm:w-9 sm:h-9 flex items-center justify-center rounded-full bg-white dark:bg-slate-800 border border-slate-200/90 dark:border-slate-700 text-slate-500 hover:bg-slate-50 dark:hover:bg-slate-700 hover:text-slate-900 transition-colors shrink-0 cursor-pointer"
                                title={t('common.edit', 'Modifier')}
                            >
                                <Edit2 className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                            </button>
                        </div>
                    )}
                </div>
                
                {(lat || lon || address) && (
                    <div className="p-0">
                        <MapView
                            latitude={lat}
                            longitude={lon}
                            address={address}
                            height={220}
                            zoom={15}
                            geofenceRadius={geoR}
                            label={`${t('work_order_detail.location.loc_label', 'Emplacement : ')}${address}`}
                            baseName={t('work_order_detail.location.base_name', 'Base')}
                            routeSegments={wo.route_segments}
                            onRouteCalculated={handleRouteCalculated}
                            navButtons={(lat || lon || address) ? <NavButtons lat={lat} lon={lon} address={address} /> : null}
                            sandStations={SAND_STATIONS}
                            teamColor={wo.team_color || '#2563eb'}
                            leftPanelContent={
                                <div className="w-full shrink-0">
                                    <HourlyWeather 
                                        lat={lat || 50.8503} 
                                        lon={lon || 4.3517} 
                                        dateStr={wo.start_date || wo.deadline_date || wo.created_at} 
                                        address={address}
                                        orderTime={wo.start_time}
                                        compact={true}
                                    />
                                </div>
                            }
                        />
                    </div>
                )}

                {wo.access_notes && (
                    <div className="px-4 pb-4 pt-3">
                        <div className="p-3 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-xl">
                            <p className="text-[10px] whitespace-nowrap font-bold text-amber-700 dark:text-amber-400 uppercase tracking-wider mb-1">{t('work_order_detail.access_notes', "Notes d'Accès")}</p>
                            <p className="text-xs sm:text-sm text-amber-800 dark:text-amber-300 whitespace-pre-line">{wo.access_notes}</p>
                        </div>
                    </div>
                )}
            </div>

                <div className="flex flex-col gap-4">

                    <Section 
                        className="flex-1" 
                        icon={FileText} 
                        title={t('work_order_detail.general_details.title', 'Détails Généraux')} 
                        headerRight={
                            <div className="flex items-center gap-1.5 flex-nowrap shrink-0">
                                <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-black bg-slate-100 dark:bg-zinc-800 text-slate-900 dark:text-white border border-slate-200/80 dark:border-zinc-700 tabular-nums whitespace-nowrap">
                                    #{wo.quote_number || wo.id?.slice(0, 8).toUpperCase()}
                                </span>
                                <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-extrabold uppercase tracking-wide whitespace-nowrap ${wo.start_date ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300' : 'bg-slate-100 text-slate-500 dark:bg-zinc-800 dark:text-zinc-400'}`}>
                                    <span className={`w-1.5 h-1.5 rounded-full ${wo.start_date ? 'bg-emerald-500' : 'bg-slate-400'}`} />
                                    {t('planning.planned', 'Planifié')}
                                </span>
                                <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-extrabold uppercase tracking-wide whitespace-nowrap ${wo.is_invoiced ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300' : 'bg-amber-500/15 text-amber-800 dark:text-amber-300'}`}>
                                    <span className={`w-1.5 h-1.5 rounded-full ${wo.is_invoiced ? 'bg-emerald-500' : 'bg-amber-500'}`} />
                                    {wo.is_invoiced ? t('invoicing.status_invoiced', 'Facturé') : t('work_order_detail.invoicing.not_invoiced', 'Non facturé')}
                                </span>
                                {wo.billtobox_status === 'sent' && (
                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-extrabold uppercase tracking-wide bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 whitespace-nowrap">
                                        Billtobox ✓
                                    </span>
                                )}
                            </div>
                        }
                        contentClassName="!p-4 flex flex-col gap-3"
                    >
                        {/* Band 1: Client Identity, Contact & Language — Single Unified Apple Inset Card */}
                        <div className="rounded-xl bg-slate-50/90 dark:bg-zinc-900/70 border border-slate-200/70 dark:border-zinc-800 p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                            <div className="min-w-0 flex-1 space-y-1">
                                <div className="flex items-center gap-2 flex-wrap">
                                    <p className="text-[15.5px] font-black text-slate-900 dark:text-white tracking-tight truncate">
                                        {wo.client_name}
                                    </p>
                                    {(wo.client_type === 'pf' || wo.client_type === 'fizica' || wo.client_type === 'pj' || wo.client_type === 'juridica') && (
                                        <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[10.5px] font-bold bg-white dark:bg-zinc-800 border border-slate-200/80 dark:border-zinc-700 text-slate-600 dark:text-zinc-300 whitespace-nowrap">
                                            {(wo.client_type === 'pf' || wo.client_type === 'fizica') ? t('quotes.pf', 'Particulier') : t('quotes.pj', 'Entreprise')}
                                        </span>
                                    )}
                                    {(wo.work_type === 'new' || wo.work_type === 'repair') && (
                                        <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[10.5px] font-bold bg-white dark:bg-zinc-800 border border-slate-200/80 dark:border-zinc-700 text-slate-600 dark:text-zinc-300 whitespace-nowrap">
                                            {wo.work_type === 'new' ? t('quotes.construction_new', 'Nouvelle') : t('quotes.construction_renovation', 'Rénovation')}
                                        </span>
                                    )}
                                    {wo.client_cui && (
                                        <span className="text-[11px] font-bold text-slate-500 dark:text-zinc-400 tabular-nums whitespace-nowrap">
                                            {wo.client_cui}
                                        </span>
                                    )}
                                </div>

                                <div className="flex items-center gap-x-3 gap-y-1.5 flex-wrap text-xs">
                                    {wo.client_phone ? (
                                        <a href={`tel:${wo.client_phone}`} className="font-bold text-slate-800 dark:text-zinc-100 hover:text-[color:var(--tenant-accent)] tabular-nums whitespace-nowrap">
                                            {wo.client_phone}
                                        </a>
                                    ) : (
                                        <span className="text-slate-400 font-medium">{t('common.phone', 'Téléphone')}: —</span>
                                    )}
                                    {wo.client_email && (
                                        <>
                                            <span className="text-slate-300 dark:text-zinc-700">·</span>
                                            <a href={`mailto:${wo.client_email}`} className="font-semibold text-[color:var(--tenant-bg)] hover:underline truncate max-w-[260px]">
                                                {wo.client_email}
                                            </a>
                                        </>
                                    )}
                                    {!isPastOrCompletedWorkOrder && (wo.client_phone || wo.client_email) && (
                                        <button
                                            type="button"
                                            onClick={handleOpenReminderModal}
                                            className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-extrabold shadow-2xs transition-colors cursor-pointer border whitespace-nowrap ${
                                                isReminderConfirmed
                                                    ? 'bg-emerald-600 hover:bg-emerald-700 text-white border-emerald-700'
                                                    : isReminderSent
                                                        ? 'bg-sky-500 hover:bg-sky-600 text-white border-sky-600'
                                                        : 'bg-white dark:bg-zinc-800 hover:bg-emerald-50 text-emerald-600 border-emerald-500'
                                            }`}
                                            title={t('planning.send_whatsapp_reminder', 'Envoyer un rappel WhatsApp & Email au client (avec demande de confirmation)')}
                                        >
                                            {isReminderConfirmed ? (
                                                <>
                                                    <CheckCheck className="w-3 h-3 shrink-0 stroke-[2.6]" />
                                                    <span>{t('planning.reminder_confirmed_short', 'Confirmé ✓✓')}</span>
                                                </>
                                            ) : isReminderSent ? (
                                                <>
                                                    <Send className="w-3 h-3 shrink-0" />
                                                    <span>{t('planning.reminder_sent_short', 'Rappel Envoyé ✓')}</span>
                                                </>
                                            ) : (
                                                <>
                                                    <svg className="w-3 h-3 fill-current shrink-0" viewBox="0 0 24 24">
                                                        <path d="M12.031 6.172c-3.181 0-5.767 2.586-5.768 5.766-.001 1.298.38 2.27 1.019 3.287l-.582 2.128 2.182-.573c.978.58 1.911.928 3.145.929 3.178 0 5.767-2.587 5.768-5.766.001-3.187-2.575-5.77-5.764-5.771zm3.392 8.244c-.144.405-.837.774-1.17.824-.299.045-.677.063-1.092-.069-.252-.08-.575-.187-.988-.365-1.739-.751-2.874-2.502-2.961-2.617-.087-.116-.708-.94-.708-1.793s.448-1.273.607-1.446c.159-.173.346-.217.462-.217l.332.006c.106.005.249-.04.39.298.144.347.491 1.2.534 1.287.043.087.072.188.014.304-.058.116-.087.188-.173.289l-.26.304c-.087.086-.177.18-.076.354.101.174.449.741.964 1.201.662.591 1.221.774 1.394.86s.274.072.376-.043c.101-.116.433-.506.549-.68.116-.173.231-.145.39-.087s1.011.477 1.184.564.289.13.332.202c.045.072.045.419-.1.824zm-3.423-14.416c-6.627 0-12 5.373-12 12 0 2.126.556 4.122 1.532 5.854l-1.532 5.596 5.736-1.505c1.694.922 3.633 1.447 5.698 1.447 6.627 0 12-5.373 12-12 0-6.627-5.373-12-12-12z"/>
                                                    </svg>
                                                    <span>{t('planning.reminder_short_btn', 'Rappel WhatsApp')}</span>
                                                </>
                                            )}
                                        </button>
                                    )}
                                </div>
                            </div>

                            {/* Client Language Compact Pill (Editable inline) */}
                            <div className="shrink-0 flex sm:flex-col items-center sm:items-end justify-between gap-1 sm:border-l sm:border-slate-200/80 dark:sm:border-zinc-800 sm:pl-3">
                                <span className="text-[9.5px] font-bold text-slate-400 dark:text-zinc-500 uppercase tracking-wider whitespace-nowrap">
                                    {t('work_order_detail.general_details.client_language', 'Langue client')}
                                </span>
                                {isEditingLang ? (
                                    <div className="flex items-center gap-1">
                                        <select
                                            value={editLang}
                                            onChange={(e) => setEditLang(e.target.value)}
                                            className="text-xs font-bold bg-white dark:bg-zinc-800 border border-slate-300 dark:border-zinc-600 rounded-md px-1.5 py-0.5"
                                        >
                                            <option value="fr">FR</option>
                                            <option value="nl">NL</option>
                                            <option value="en">EN</option>
                                            <option value="ro">RO</option>
                                            <option value="de">DE</option>
                                        </select>
                                        <button
                                            type="button"
                                            onClick={async () => {
                                                try {
                                                    await api.put(`/admin/work-orders/${id}`, { client_language: editLang });
                                                    wo.client_language = editLang;
                                                    setIsEditingLang(false);
                                                } catch (e) {
                                                    console.error(e);
                                                }
                                            }}
                                            className="p-1 bg-emerald-100 text-emerald-700 rounded-md hover:bg-emerald-200"
                                        >
                                            <CheckCircle2 className="w-3.5 h-3.5" />
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => setIsEditingLang(false)}
                                            className="p-1 bg-slate-100 text-slate-600 rounded-md hover:bg-slate-200"
                                        >
                                            <X className="w-3.5 h-3.5" />
                                        </button>
                                    </div>
                                ) : (
                                    <button
                                        type="button"
                                        onClick={() => { setEditLang(wo.client_language || 'fr'); setIsEditingLang(true); }}
                                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white dark:bg-zinc-800 border border-slate-200/80 dark:border-zinc-700 text-xs font-extrabold text-slate-800 dark:text-zinc-100 hover:border-slate-300 transition-colors uppercase cursor-pointer"
                                        title={t('work_order_detail.general_details.change_language', 'Changer la langue')}
                                    >
                                        <Globe className="w-3 h-3 text-slate-400" />
                                        <span>{wo.client_language || 'FR'}</span>
                                        <Edit2 className="w-2.5 h-2.5 text-slate-400" />
                                    </button>
                                )}
                            </div>
                        </div>

                        {/* Band 2: Key Dates Strip — 3 Equal Inset Tiles */}
                        <div className="grid grid-cols-3 gap-2.5">
                            <div className="min-w-0 rounded-xl bg-slate-50/80 dark:bg-zinc-900/60 border border-slate-200/60 dark:border-zinc-800 px-3 py-2">
                                <div className="flex items-center justify-between gap-1">
                                    <p className="text-[9.5px] font-bold uppercase tracking-wider text-slate-400 dark:text-zinc-500 truncate">
                                        {t('quotes.date', 'Date Devis')}
                                    </p>
                                    <span className={`text-[9px] font-extrabold uppercase tracking-wide px-1.5 py-0.2 rounded-full whitespace-nowrap shrink-0 ${
                                        wo.source_system === 'we-r' || wo.source_system === 'calculator_public'
                                            ? 'text-amber-700 bg-amber-500/15'
                                            : wo.source_system === 'devis_online'
                                                ? 'text-sky-700 bg-sky-500/15'
                                                : wo.source_system === 'robaws'
                                                    ? 'text-indigo-700 bg-indigo-500/15'
                                                    : wo.source_system === 'partner'
                                                        ? 'text-emerald-700 bg-emerald-500/15'
                                                        : 'text-slate-500 bg-slate-200/70 dark:bg-zinc-800 dark:text-zinc-400'
                                    }`}>
                                        {wo.source_system === 'we-r' || wo.source_system === 'calculator_public'
                                            ? t('source.we_r', 'WE-R')
                                            : wo.source_system === 'devis_online'
                                                ? t('source.devis', 'Devis en ligne')
                                                : wo.source_system === 'robaws'
                                                    ? t('source.robaws', 'Robaws')
                                                    : wo.source_system === 'partner'
                                                        ? t('source.partner', 'Partenaire')
                                                        : t('source.manual', 'Manual')}
                                    </span>
                                </div>
                                <p className="mt-0.5 text-[13px] font-extrabold text-slate-900 dark:text-white tabular-nums whitespace-nowrap truncate">
                                    {wo.created_at ? new Date(wo.created_at).toLocaleDateString('ro-RO') : '—'}
                                </p>
                            </div>
                            <div className="min-w-0 rounded-xl bg-slate-50/80 dark:bg-zinc-900/60 border border-slate-200/60 dark:border-zinc-800 px-3 py-2">
                                <p className="text-[9.5px] font-bold uppercase tracking-wider text-slate-400 dark:text-zinc-500 truncate">
                                    {t('quotes.approx_date', 'Date Approx.')}
                                </p>
                                <p className="mt-0.5 text-[13px] font-extrabold text-slate-900 dark:text-white tabular-nums whitespace-nowrap truncate">
                                    {wo.approximate_date ? new Date(wo.approximate_date).toLocaleDateString('ro-RO') : '—'}
                                </p>
                            </div>
                            <div className="min-w-0 rounded-xl bg-slate-50/80 dark:bg-zinc-900/60 border border-slate-200/60 dark:border-zinc-800 px-3 py-2">
                                <p className="text-[9.5px] font-bold uppercase tracking-wider text-slate-400 dark:text-zinc-500 truncate">
                                    {t('work_order_detail.status.confirmed_by_team', 'Confirmé Équipe')}
                                </p>
                                <p className="mt-0.5 text-[13px] font-extrabold text-slate-900 dark:text-white tabular-nums whitespace-nowrap truncate">
                                    {wo.start_date ? `${new Date(wo.start_date).toLocaleDateString('ro-RO')}${wo.start_time ? ` · ${wo.start_time.slice(0, 5)}` : ''}` : '—'}
                                </p>
                            </div>
                        </div>

                        {/* Band 3: Surfaces & Options — Clean Horizontal Rows (skip zero-quantity phantom rows) */}
                        {(wo.volumes && wo.volumes.filter(v => parseFloat(v?.quantity || 0) > 0).length > 0) && (
                            <div className="space-y-1.5">
                                {wo.volumes.filter(v => parseFloat(v?.quantity || 0) > 0).map((v, i) => {
                                    const options = [];
                                    if (v.has_foil) options.push(t('materials.foil', 'Film'));
                                    if (v.has_mesh) options.push(t('materials.mesh', 'Treillis métallique'));
                                    if (v.has_duramint || v.has_fiber) options.push(t('materials.fiber', 'Fibre'));
                                    if (v.has_sound_insulation) options.push(t('materials.sound_insulation', 'Isolation acoustique'));
                                    if (v.has_floor_heating_add) options.push(t('materials.floor_heating_add', 'Additif pour chauffage'));
                                    if (v.pur_aspiration) options.push(t('materials.pur_aspiration', 'Aspiration'));
                                    if (v.pur_niveller) options.push(t('materials.pur_niveller', 'Niveler'));
                                    if (v.pur_poncage) options.push(t('materials.pur_poncage', 'Ponçage'));
                                    if (v.pur_protection) options.push(t('materials.pur_protection', 'Protection'));

                                    return (
                                        <div key={i} className="flex items-center justify-between gap-2 px-3 py-2 bg-slate-50/90 dark:bg-zinc-900/60 rounded-xl border border-slate-200/70 dark:border-zinc-800 flex-wrap">
                                            <div className="flex items-center gap-2 flex-wrap min-w-0">
                                                <span className="text-[12.5px] font-black text-slate-900 dark:text-white uppercase tracking-wide">
                                                    {v.label?.match(/^\d+$/)
                                                        ? t('materials.surface_n', 'Surface {{n}}', { n: v.label })
                                                        : ((v.label || '').toLowerCase().match(/chape|[sșş]ap[aăâ]/) ? t('materials.surface_n', 'Surface {{n}}', { n: i + 1 }) : v.label || t('materials.surface_n', 'Surface {{n}}', { n: i + 1 }))}
                                                </span>
                                                {options.map((opt, j) => (
                                                    <span key={j} className="inline-flex items-center bg-sky-500/12 dark:bg-sky-900/30 text-[color:var(--tenant-bg)] dark:text-sky-300 border border-sky-500/20 px-2 py-0.5 rounded-md text-[10.5px] font-extrabold uppercase tracking-wide whitespace-nowrap">
                                                        {opt}
                                                    </span>
                                                ))}
                                            </div>
                                            <span className="text-[13px] font-extrabold text-slate-900 dark:text-white bg-white dark:bg-zinc-800 px-2.5 py-0.5 rounded-lg border border-slate-200/80 dark:border-zinc-700 tabular-nums shrink-0 whitespace-nowrap">
                                                {v.quantity || 0} {v.unit || 'm²'} <span className="text-slate-300 dark:text-zinc-600 mx-1">·</span> {v.thickness || 0} cm
                                            </span>
                                        </div>
                                    );
                                })}
                            </div>
                        )}

                        {/* Band 4: Client Confirmation & Street View — Balanced Side-by-Side Inset Cards */}
                        <div className={`grid grid-cols-1 ${(!wo.external_id && ((wo.site_latitude && wo.site_longitude) || wo.site_address)) ? 'sm:grid-cols-12' : ''} gap-2.5 items-stretch mt-auto`}>
                            <div className={`${(!wo.external_id && ((wo.site_latitude && wo.site_longitude) || wo.site_address)) ? 'sm:col-span-7' : ''} flex flex-col`}>
                                {wo.reschedule_requested && (
                                    <div className="mb-2 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 rounded-xl p-2.5 flex items-center justify-between gap-2">
                                        <div className="min-w-0">
                                            <div className="flex items-center gap-1.5">
                                                <AlertCircle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                                                <span className="font-extrabold text-amber-800 dark:text-amber-300 uppercase text-[10.5px]">{t('work_order_detail.reschedule_requested', 'Reprogrammation demandée')}</span>
                                            </div>
                                            {wo.reschedule_requested_date && (
                                                <div className="text-xs font-bold text-amber-900 dark:text-amber-200 mt-0.5 tabular-nums">
                                                    {t('work_order_detail.requested_date', 'Date souhaitée :')} {new Date(wo.reschedule_requested_date).toLocaleDateString('fr-FR')}
                                                </div>
                                            )}
                                        </div>
                                        <button
                                            type="button"
                                            onClick={handleOpenReminderModal}
                                            className="px-2.5 py-1.5 rounded-lg bg-[color:var(--tenant-bg)] text-[color:var(--tenant-accent-fg,#ffffff)] text-[11px] font-extrabold hover:brightness-95 transition-all cursor-pointer shrink-0 whitespace-nowrap"
                                        >
                                            {t('planning.date_mismatch_move_btn', 'Reprogrammer')}
                                        </button>
                                    </div>
                                )}

                                {isReminderConfirmed ? (
                                    <div className="flex-1 rounded-xl border border-emerald-200/80 dark:border-emerald-900/60 bg-emerald-50/60 dark:bg-emerald-950/25 px-3 py-2.5 flex items-center justify-between gap-2">
                                        <div className="min-w-0">
                                            <p className="text-[10px] font-extrabold uppercase tracking-wider text-emerald-700 dark:text-emerald-400 flex items-center gap-1">
                                                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                                                {t('work_order_detail.status.date_confirmed_at', 'Confirmé par le client')}
                                            </p>
                                            <p className="mt-0.5 text-xs font-bold text-emerald-900 dark:text-emerald-200 tabular-nums">
                                                {wo.start_date ? `${new Date(wo.start_date).toLocaleDateString('ro-RO')}${wo.start_time ? ` · ${wo.start_time.slice(0, 5)}` : ''}` : fmtFull(validConfirmedAt || wo.date_confirmed_at)}
                                            </p>
                                            <p className="text-[11px] font-medium text-emerald-700/80 dark:text-emerald-300/80 tabular-nums">
                                                {fmtFull(validConfirmedAt || wo.date_confirmed_at)}
                                            </p>
                                        </div>
                                        <div className="flex flex-col items-end gap-1 shrink-0">
                                            {hasSig && (
                                                <div className="bg-white dark:bg-zinc-900 rounded-lg border border-emerald-200 dark:border-emerald-800 p-1">
                                                    <img src={wo.client_signature} alt="Signature" className="h-8 object-contain" />
                                                </div>
                                            )}
                                            {wo.date_history && wo.date_history.length > 0 && (
                                                <button
                                                    type="button"
                                                    onClick={() => setHistoryModalOpen(true)}
                                                    className="text-[10.5px] font-bold text-emerald-700 hover:underline uppercase cursor-pointer"
                                                >
                                                    {t('work_order_detail.btn_history', 'Historique')}
                                                </button>
                                            )}
                                        </div>
                                    </div>
                                ) : (
                                    <div className="flex-1 rounded-xl border border-dashed border-slate-200 dark:border-zinc-700 bg-slate-50/70 dark:bg-zinc-900/50 px-3 py-2.5 flex flex-col justify-between gap-1">
                                        <div className="flex items-center justify-between gap-2">
                                            <span className="text-[10px] font-extrabold uppercase tracking-wider text-slate-400 dark:text-zinc-500">
                                                {t('work_order_detail.general_details.client_beneficiary', 'Confirmation client')}
                                            </span>
                                            {wo.start_date && (
                                                <span className="text-[11.5px] font-extrabold text-amber-700 dark:text-amber-400 tabular-nums whitespace-nowrap">
                                                    {new Date(wo.start_date).toLocaleDateString('ro-RO')}{wo.start_time ? ` · ${wo.start_time.slice(0, 5)}` : ''}
                                                </span>
                                            )}
                                        </div>
                                        <div className="flex items-center justify-between gap-2">
                                            <span className="text-xs font-semibold text-slate-500 dark:text-zinc-400 flex items-center gap-1.5">
                                                <Circle className="w-3 h-3 text-amber-500 shrink-0" />
                                                {t('work_order_detail.status.not_confirmed_by_client', 'En attente de confirmation client')}
                                            </span>
                                            {wo.date_history && wo.date_history.length > 0 && (
                                                <button
                                                    type="button"
                                                    onClick={() => setHistoryModalOpen(true)}
                                                    className="text-[10.5px] font-bold text-slate-500 hover:text-slate-800 dark:hover:text-zinc-200 underline uppercase cursor-pointer shrink-0"
                                                >
                                                    {t('work_order_detail.btn_history', 'Historique')}
                                                </button>
                                            )}
                                        </div>
                                    </div>
                                )}
                            </div>

                            {(!wo.external_id && ((wo.site_latitude && wo.site_longitude) || wo.site_address)) && (
                                <div className="sm:col-span-5 rounded-xl bg-slate-50/80 dark:bg-zinc-900/60 border border-slate-200/60 dark:border-zinc-800 px-3 py-2 flex flex-col justify-center">
                                    <StreetViewPhotos lat={wo.site_latitude} lng={wo.site_longitude} address={wo.site_address} />
                                </div>
                            )}
                        </div>
                    </Section>
                </div>
            </div>
            )}

            {/* ── TAB 4: Chat Client ────────────────────────────────────────── */}
            {activeDetailTab === 'chat' && (
            <div className="mb-4">
                <div className="flex flex-col gap-4 h-full">

                    <Section 
                        className="flex-1 flex flex-col min-h-[440px] max-h-[640px] h-full" 
                        icon={MessageSquare} 
                        title={t('admin.chat_with_client', 'Chat avec le client')}
                        contentClassName="!p-0 flex flex-col flex-1 h-full min-h-0 relative"
                    >
                        <div className="flex-1 overflow-y-auto p-4 flex flex-col gap-4 bg-slate-50/50 dark:bg-slate-900/50 min-h-0">
                            {messages.length === 0 ? (
                                <div className="h-full flex items-center justify-center text-slate-400 text-sm">
                                    {t('admin.no_messages', 'Aucun message')}
                                </div>
                            ) : (
                                messages.filter(msg => msg.message !== '[reaction]').map(msg => {
                                    const isSystem = msg.sender === 'system' || msg.is_hidden;
                                    const isOwn = !isSystem && msg.sender !== 'client';
                                    return (
                                    <div key={msg.id} className="group relative">
                                        <div className={`w-fit min-w-[140px] max-w-[85%] md:max-w-[75%] rounded-2xl p-3 shadow-sm relative ${isOwn && !isSystem ? 'bg-blue-600 text-white rounded-tr-sm ml-auto' : isSystem ? 'bg-slate-100 dark:bg-slate-800 text-slate-500 rounded-lg text-xs italic text-center border border-slate-200 dark:border-slate-700 mx-auto' : 'bg-white dark:bg-slate-800 border border-slate-100 dark:border-slate-700 text-slate-800 dark:text-white rounded-tl-sm mr-auto'}`}>
                                            {editingMessageId === msg.id ? (
                                                <div className="flex flex-col gap-2">
                                                    <textarea 
                                                        value={editMessageText}
                                                        onChange={(e) => setEditMessageText(e.target.value)}
                                                        className="w-full text-sm text-slate-900 bg-white rounded p-1.5 border-none outline-none focus:ring-2 focus:ring-blue-400"
                                                        rows={2}
                                                    />
                                                    <div className="flex justify-end gap-2 mt-1">
                                                        <button onClick={() => setEditingMessageId(null)} className="text-[10px] uppercase font-bold text-blue-200 hover:text-white transition-colors">{t('common.cancel', 'Annuler')}</button>
                                                        <button onClick={() => handleEditMessage(msg.id)} className="text-[10px] uppercase font-bold bg-white text-blue-600 px-2 py-0.5 rounded hover:bg-blue-50 transition-colors">{t('common.save', 'Enregistrer')}</button>
                                                    </div>
                                                </div>
                                            ) : (
                                                <>
                                                    <div className="flex items-center gap-2 mb-1 justify-between">
                                                        <span className={`text-xs font-medium flex items-center gap-1.5 ${isOwn ? 'text-white' : 'text-slate-900 dark:text-white'}`}>
                                                            {msg.sender === 'client' ? (
                                                                <span className="w-5 h-5 rounded-full bg-blue-100 text-blue-600 hidden md:flex items-center justify-center font-bold text-[10px] shrink-0">
                                                                    {(wo?.client_name || '?').charAt(0).toUpperCase()}
                                                                </span>
                                                            ) : msg.sender === 'admin' ? (
                                                                tenant?.favicon_url ? (
                                                                    <img src={getImageUrl(tenant.favicon_url)} alt={tenant?.name || "Company"} className="w-5 h-5 rounded-full object-contain bg-white p-[2px] shrink-0 hidden md:block" />
                                                                ) : (
                                                                    <span className="w-5 h-5 rounded-full bg-white text-blue-600 hidden md:flex items-center justify-center font-bold text-[10px] shrink-0 shadow-sm border border-slate-100">
                                                                        {(tenant?.name || 'DC').substring(0, 2).toUpperCase()}
                                                                    </span>
                                                                )
                                                            ) : null}
                                                            <span className="truncate max-w-[220px] md:max-w-[320px] font-semibold">
                                                                {msg.sender === 'client' ? wo?.client_name : (msg.sender === 'admin' ? (msg.sender_name || (wo?.client_language === 'nl' || wo?.client_language === 'en' ? 'Team Davide Chape' : 'Equipe Davide Chape')) : t('admin.system', 'Sistem'))}
                                                            </span>
                                                        </span>
                                                        <div className={`flex items-center gap-1.5 shrink-0 ${isOwn ? 'bg-white/95 dark:bg-white/95 text-slate-700 px-2 py-0.5 rounded-full shadow-xs' : ''}`}>
                                                            <span className={`text-[10px] ${isOwn ? 'text-slate-600 font-medium' : 'text-slate-500 dark:text-slate-400'}`}>
                                                                {new Date(msg.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                                                            </span>
                                                            {isOwn && (
                                                                <span className="inline-flex items-center" title={
                                                                    (msg.delivery_channel || msg.translations?._delivery_channel) === 'email'
                                                                        ? "Transmis pe Email (clientul nu are WhatsApp)"
                                                                        : (msg.delivery_status || msg.translations?._delivery_status) === 'read'
                                                                        ? "Citit de client pe WhatsApp"
                                                                        : (msg.delivery_status || msg.translations?._delivery_status) === 'delivered'
                                                                        ? "Livrat pe WhatsApp"
                                                                        : "Trimis via WhatsApp"
                                                                }>
                                                                    {(msg.delivery_channel || msg.translations?._delivery_channel) === 'email' ? (
                                                                        <Mail className="w-3.5 h-3.5 text-amber-600 hover:text-amber-700 transition-colors" />
                                                                    ) : (msg.delivery_status || msg.translations?._delivery_status) === 'read' ? (
                                                                        <CheckCheck className="w-3.5 h-3.5 text-sky-600 stroke-[2.5]" />
                                                                    ) : (msg.delivery_status || msg.translations?._delivery_status) === 'delivered' ? (
                                                                        <CheckCheck className="w-3.5 h-3.5 text-slate-400 stroke-[2]" />
                                                                    ) : (
                                                                        <Check className="w-3.5 h-3.5 text-slate-400 stroke-[2]" />
                                                                    )}
                                                                </span>
                                                            )}
                                                        </div>
                                                    </div>
                                                    <div className={`text-[15px] whitespace-pre-wrap break-words leading-relaxed ${isOwn ? 'text-white' : 'text-slate-700 dark:text-slate-200'}`}>
                                                        {msg.message}
                                                    </div>
                                                    
                                                            {msg.attachments && msg.attachments.length > 0 && (
                                                                <div className="mb-2 flex flex-col gap-2">
                                                                    {msg.attachments.map((att, idx) => {
                                                                        const isPdf = att.type === 'pdf' || (att.url && att.url.toLowerCase().endsWith('.pdf'));
                                                                        const isImage = att.type === 'image' || (att.url && att.url.match(/\.(jpeg|jpg|gif|png|webp)$/i));
                                                                        
                                                                        if (isImage || isPdf) {
                                                                            return (
                                                                                <button 
                                                                                    type="button"
                                                                                    key={idx} 
                                                                                    onClick={() => setPreviewAttachment({ ...att, isPdf, isImage })}
                                                                                    className={`flex flex-col text-left rounded-xl overflow-hidden border border-slate-200 dark:border-slate-700 hover:ring-2 hover:ring-blue-500 transition-all shadow-sm ${isImage || isPdf ? 'p-0 w-[200px] sm:w-[240px] bg-white dark:bg-slate-800' : 'p-2.5 bg-white dark:bg-slate-800'}`}
                                                                                >
                                                                                    {isImage ? (
                                                                                        <img src={getImageUrl(att.url)} alt="attachment" className="w-full object-cover" />
                                                                                    ) : isPdf ? (
                                                                                        <div className="flex flex-col w-full h-full">
                                                                                            <div className="w-full h-[140px] bg-white relative">
                                                                                                <PdfThumbnail url={getImageUrl(att.url)} className="w-full h-full" />
                                                                                            </div>
                                                                                            <div className="p-3 bg-slate-50 dark:bg-slate-800/80 flex items-center gap-3 border-t border-slate-200 dark:border-slate-700/50">
                                                                                                <div className="bg-red-500 text-white rounded w-8 h-9 flex items-center justify-center flex-shrink-0 shadow-sm relative overflow-hidden">
                                                                                                    <span className="text-[10px] font-bold mt-1.5">PDF</span>
                                                                                                    <div className="absolute top-0 right-0 w-2.5 h-2.5 bg-red-600 rounded-bl shadow-sm"></div>
                                                                                                </div>
                                                                                                <div className="flex flex-col flex-1 min-w-0">
                                                                                                    <span className="text-sm font-medium text-slate-800 dark:text-slate-100 truncate">{att.name || 'Document'}</span>
                                                                                                    <span className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">Document PDF</span>
                                                                                                </div>
                                                                                            </div>
                                                                                        </div>
                                                                                    ) : (
                                                                                        <div className="flex items-center gap-2 p-2.5">
                                                                                            <FileText className="w-4 h-4 text-slate-500 flex-shrink-0" />
                                                                                            <span className="text-sm font-medium text-slate-700 dark:text-slate-300 truncate max-w-[150px]">{att.name || 'Document'}</span>
                                                                                        </div>
                                                                                    )}
                                                                                </button>
                                                                            )
                                                                        }
                                                                        return (
                                                                            <a key={idx} href={getImageUrl(att.url)} target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 bg-white dark:bg-slate-800 p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors shadow-sm w-fit">
                                                                                <FileText className="w-4 h-4 text-slate-500 flex-shrink-0" />
                                                                                <span className="text-sm font-medium text-slate-700 dark:text-slate-300 truncate max-w-[150px]">{att.name || 'File'}</span>
                                                                            </a>
                                                                        )
                                                                    })}
                                                                </div>
                                                            )}

                                                    {/* Translation Display */}
                                                    {msg.translations && Object.keys(msg.translations).length > 0 && (
                                                        (() => {
                                                            // If message is from client or partner: show translation in Romanian (RO) under the original
                                                            if (msg.sender === 'client' || msg.sender === 'partner') {
                                                                const roText = msg.translations.ro;
                                                                if (!roText || !roText.trim() || roText.includes('Error 500') || roText.includes('Eroare la traducere') || roText.includes("That's an error")) return null;
                                                                if (roText.trim().toLowerCase() === (msg.message || '').trim().toLowerCase()) return null;
                                                                return (
                                                                    <div className="mt-2 pt-2 border-t border-slate-200 dark:border-slate-700/50 text-xs italic text-slate-500 dark:text-slate-400">
                                                                        <span className="font-semibold block mb-0.5">{t('chat.translation', 'Traduction')} (RO):</span>
                                                                        {roText}
                                                                    </div>
                                                                );
                                                            }

                                                            // If message is from admin: show translation in target language (FR, EN, NL)
                                                            const transEntries = Object.entries(msg.translations).filter(([k]) => !k.startsWith('_'));
                                                            if (transEntries.length === 0) return null;
                                                            if (msg.translations._target_lang === 'none') return null;

                                                            const displayLang = msg.translations._target_lang || (targetLang !== 'none' ? targetLang : (wo?.client_language || 'fr').toLowerCase());
                                                            const transText = msg.translations[displayLang] || msg.translations['fr'] || transEntries[0][1] || '';
                                                            if (!transText || transText.includes('Error 500') || transText.includes('Eroare la traducere') || transText.includes("That's an error")) return null;
                                                            if (transText.trim().toLowerCase() === (msg.message || '').trim().toLowerCase()) return null;
                                                            return (
                                                                <div className={`mt-2 pt-2 border-t text-xs italic ${isOwn ? 'border-blue-400 text-blue-100' : 'border-slate-200 dark:border-slate-700/50 text-slate-500 dark:text-slate-400'}`}>
                                                                    <span className="font-semibold block mb-0.5">{t('chat.translation', 'Traduction')} ({displayLang.toUpperCase()}):</span>
                                                                    {transText}
                                                                </div>
                                                            );
                                                        })()
                                                    )}
                                                </>
                                            )}
                                            
                                            {msg.sender !== 'system' && (
                                                <span className={`text-[10px] mt-1 block ${isOwn && !msg.is_hidden ? 'text-blue-200' : 'text-slate-400'}`}>
                                                    {msg.is_hidden && ` • ${t('admin.hidden_from_client', 'Masqué au client')}`}
                                                </span>
                                            )}
                                        
                                        {/* Render Emojis */}
                                        {msg.reactions && Object.keys(msg.reactions).length > 0 && (
                                            <div className={`absolute -bottom-3 ${isOwn ? 'right-2' : 'left-2'} flex gap-1 bg-white dark:bg-slate-800 rounded-full shadow-sm px-1.5 py-0.5 text-xs z-10 border border-slate-100 dark:border-slate-700`}>
                                                {Object.entries(msg.reactions).map(([emoji, users]) => (
                                                    <button 
                                                        key={emoji} 
                                                        onClick={() => handleToggleReaction(msg.id, emoji)}
                                                        className={`hover:bg-slate-100 dark:hover:bg-slate-700 rounded-full px-1 ${users.includes('admin') ? 'bg-blue-50 dark:bg-blue-900/30' : ''}`}
                                                        title={users.join(', ')}
                                                    >
                                                        {emoji} <span className="text-[10px] text-slate-500">{users.length > 1 ? users.length : ''}</span>
                                                    </button>
                                                ))}
                                            </div>
                                        )}
                                        
                                        {/* Reaction Picker Popover */}
                                        {showEmojiPickerFor === msg.id && (
                                            <div className={`absolute -top-10 ${isOwn ? 'right-0' : 'left-0'} flex gap-1 bg-white dark:bg-slate-800 rounded-lg shadow-lg border border-slate-200 dark:border-slate-700 p-1 z-20`}>
                                                {['👍', '❤️', '😂', '😮', '😢', '🙏'].map(em => (
                                                    <button 
                                                        key={em} 
                                                        onClick={() => handleToggleReaction(msg.id, em)}
                                                        className="hover:bg-slate-100 dark:hover:bg-slate-700 rounded p-1 text-base transition-transform hover:scale-110"
                                                    >
                                                        {em}
                                                    </button>
                                                ))}
                                            </div>
                                        )}
                                    </div>

                                    {/* Hover actions */}
                                    <div className={`flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity ${isOwn ? 'flex-row-reverse' : ''} ${msg.reactions && Object.keys(msg.reactions).length > 0 ? 'mt-3.5' : 'mt-0.5'}`}>
                                        <button
                                            onClick={() => setShowEmojiPickerFor(showEmojiPickerFor === msg.id ? null : msg.id)}
                                            className="p-1.5 rounded-full text-slate-400 hover:text-amber-500 hover:bg-slate-100 dark:hover:bg-slate-700"
                                            title={t('admin.react', 'Réagir')}
                                        >
                                            <Smile className="w-3.5 h-3.5" />
                                        </button>
                                        
                                        {!isSystem && isOwn && msg.id !== 'initial-req' && msg.id !== 'reschedule-req' && (
                                            <>
                                                <button
                                                    onClick={() => handleToggleVisibility(msg.id)}
                                                    className="p-1.5 rounded-full text-slate-400 hover:text-amber-500 hover:bg-slate-100 dark:hover:bg-slate-700"
                                                    title={msg.is_hidden ? t('admin.show_to_client', 'Afficher au client') : t('admin.hide_from_client', 'Masquer au client')}
                                                >
                                                    {msg.is_hidden ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                                                </button>
                                                <button
                                                    onClick={() => {
                                                        setEditingMessageId(msg.id);
                                                        setEditMessageText(msg.message);
                                                    }}
                                                    className="p-1.5 rounded-full text-slate-400 hover:text-blue-500 hover:bg-slate-100 dark:hover:bg-slate-700"
                                                    title={t('admin.edit_message', 'Éditer le message')}
                                                >
                                                    <Edit2 className="w-3.5 h-3.5" />
                                                </button>
                                                <button
                                                    onClick={() => handleDeleteMessage(msg.id)}
                                                    className="p-1.5 rounded-full text-slate-400 hover:text-red-500 hover:bg-slate-100 dark:hover:bg-slate-700"
                                                    title={t('admin.delete_message', 'Supprimer le message')}
                                                >
                                                    <Trash2 className="w-3.5 h-3.5" />
                                                </button>
                                            </>
                                        )}
                                        {!isSystem && !isOwn && (
                                                <button
                                                onClick={() => handleMarkUnread(msg.id)}
                                                className="p-1.5 rounded-full text-slate-400 hover:text-blue-500 hover:bg-slate-100 dark:hover:bg-slate-700"
                                                title={t('admin.mark_unread', 'Marquer comme non lu')}
                                            >
                                                <Mail className="w-3.5 h-3.5" />
                                            </button>
                                        )}
                                    </div>
                                    </div>
                                )})
                            )}
                            <div ref={messagesEndRef} />
                        </div>
                        <div className="p-3 md:p-4 bg-white dark:bg-slate-800 border-t border-slate-100 dark:border-slate-700 shrink-0 mt-auto">
                            <form 
                                onSubmit={e => {
                                    e.preventDefault();
                                    handleSendMessage();
                                }} 
                                className="w-full flex flex-col gap-2"
                            >
                                {(aiDraftLoading || aiDraftResult) && (
                                    <div className="rounded-[14px] bg-[#F6F6F8] dark:bg-[#242426] border border-[color:var(--tenant-accent-border)] p-3 space-y-2.5">
                                        <div className="flex items-center justify-between gap-2">
                                            <div className="flex items-center gap-1.5 text-[12px] font-bold text-[color:var(--tenant-accent)]">
                                                {aiDraftLoading ? (
                                                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                                ) : (
                                                    <Sparkles className="w-3.5 h-3.5" />
                                                )}
                                                <span>
                                                    {aiDraftLoading
                                                        ? t('chat.ai_drafting', "L'IA rédige la réponse dans la langue du client...")
                                                        : t('chat.ai_preview_title', 'Réponse IA proposée')}
                                                    {aiDraftResult?.target_lang ? ` (${String(aiDraftResult.target_lang).toUpperCase()})` : ''}
                                                </span>
                                            </div>
                                            {!aiDraftLoading && (
                                                <button
                                                    type="button"
                                                    onClick={() => setAiDraftResult(null)}
                                                    className="w-6 h-6 rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer"
                                                >
                                                    <X className="w-3.5 h-3.5" />
                                                </button>
                                            )}
                                        </div>

                                        {aiDraftResult?.mode === 'draft' && aiDraftResult.reply_client ? (
                                            <div className="space-y-2">
                                                {aiDraftResult.transcript && (
                                                    <p className="text-[11.5px] text-slate-500 dark:text-slate-400 italic">
                                                        « {aiDraftResult.transcript} »
                                                    </p>
                                                )}
                                                <div className="rounded-xl bg-white dark:bg-[#1C1C1E] border border-slate-200/80 dark:border-white/10 p-2.5 space-y-1.5">
                                                    <p className="text-[13.5px] font-semibold text-slate-900 dark:text-white whitespace-pre-wrap">
                                                        {aiDraftResult.reply_client}
                                                    </p>
                                                    {aiDraftResult.reply_ro && (
                                                        <p className="text-[12px] text-slate-500 dark:text-slate-400 border-t border-slate-200/70 dark:border-white/10 pt-1.5">
                                                            RO: {aiDraftResult.reply_ro}
                                                        </p>
                                                    )}
                                                </div>
                                                <div className="flex flex-wrap items-center gap-2">
                                                    <button
                                                        type="button"
                                                        disabled={sendingMessage}
                                                        onClick={() => handleSendAiSuggestedReply(aiDraftResult.reply_client, aiDraftResult.reply_ro)}
                                                        className="h-9 px-3.5 rounded-xl text-[12.5px] font-bold bg-[color:var(--tenant-accent)] text-[color:var(--tenant-accent-fg)] inline-flex items-center gap-1.5 hover:opacity-90 cursor-pointer disabled:opacity-50"
                                                    >
                                                        <Send className="w-3.5 h-3.5" />
                                                        <span>{t('chat.ai_send_to_client', 'Envoyer au client')}</span>
                                                    </button>
                                                    <button
                                                        type="button"
                                                        onClick={() => {
                                                            setChatMessage(aiDraftResult.reply_client)
                                                            setTargetLang('none')
                                                            setAiDraftResult(null)
                                                        }}
                                                        className="h-9 px-3 rounded-xl text-[12.5px] font-bold bg-white dark:bg-[#1C1C1E] text-slate-700 dark:text-slate-200 border border-slate-200/80 dark:border-white/10 hover:border-[color:var(--tenant-accent)] cursor-pointer"
                                                    >
                                                        {t('common.edit', 'Modifier')}
                                                    </button>
                                                </div>
                                            </div>
                                        ) : aiDraftResult?.mode === 'suggestions' && Array.isArray(aiDraftResult.suggestions) ? (
                                            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                                                {aiDraftResult.suggestions.map((sg, sIdx) => (
                                                    <div key={sIdx} className="rounded-xl bg-white dark:bg-[#1C1C1E] border border-slate-200/80 dark:border-white/10 p-2.5 flex flex-col justify-between gap-2">
                                                        <div className="space-y-1">
                                                            {sg.label_ro && (
                                                                <div className="text-[11px] font-extrabold uppercase tracking-wide text-[color:var(--tenant-accent)]">
                                                                    {sg.label_ro}
                                                                </div>
                                                            )}
                                                            <p className="text-[13px] font-medium text-slate-900 dark:text-white whitespace-pre-wrap">
                                                                {sg.reply_client}
                                                            </p>
                                                            {sg.reply_ro && (
                                                                <p className="text-[11.5px] text-slate-500 dark:text-slate-400">
                                                                    RO: {sg.reply_ro}
                                                                </p>
                                                            )}
                                                        </div>
                                                        <div className="flex items-center gap-1.5 pt-1">
                                                            <button
                                                                type="button"
                                                                disabled={sendingMessage}
                                                                onClick={() => handleSendAiSuggestedReply(sg.reply_client, sg.reply_ro)}
                                                                className="h-9 px-3 rounded-xl text-[12.5px] font-bold bg-[color:var(--tenant-accent)] text-[color:var(--tenant-accent-fg)] inline-flex items-center gap-1.5 hover:opacity-90 cursor-pointer disabled:opacity-50"
                                                            >
                                                                <Send className="w-3.5 h-3.5" />
                                                                <span>{t('common.send', 'Envoyer')}</span>
                                                            </button>
                                                            <button
                                                                type="button"
                                                                onClick={() => {
                                                                    setChatMessage(sg.reply_client)
                                                                    setTargetLang('none')
                                                                    setAiDraftResult(null)
                                                                }}
                                                                className="h-9 px-3 rounded-xl text-[12.5px] font-bold bg-[#F6F6F8] dark:bg-[#2C2C2E] text-slate-700 dark:text-slate-200 border border-slate-200/80 dark:border-white/10 cursor-pointer"
                                                            >
                                                                {t('common.edit', 'Modifier')}
                                                            </button>
                                                        </div>
                                                    </div>
                                                ))}
                                            </div>
                                        ) : null}
                                    </div>
                                )}

                                {isVoiceRecording && (
                                    <div className="flex items-center justify-between gap-2 px-3.5 py-2 rounded-[12px] bg-rose-500/10 border border-rose-500/30">
                                        <div className="flex items-center gap-2">
                                            <span className="w-2.5 h-2.5 rounded-full bg-rose-600 animate-pulse" />
                                            <span className="text-[13px] font-bold text-rose-700 dark:text-rose-400 tabular-nums">
                                                {t('chat.ai_recording_ro', 'Dictez en roumain')} · 0:{String(voiceSec).padStart(2, '0')}
                                            </span>
                                        </div>
                                        <div className="flex items-center gap-1.5">
                                            <button
                                                type="button"
                                                onClick={handleCancelVoiceAiReply}
                                                className="h-9 px-3 rounded-xl text-[12.5px] font-bold bg-white dark:bg-[#1C1C1E] border border-slate-200 dark:border-white/10 text-slate-700 dark:text-slate-200 cursor-pointer"
                                            >
                                                {t('common.cancel', 'Annuler')}
                                            </button>
                                            <button
                                                type="button"
                                                onClick={handleToggleVoiceAiReply}
                                                className="h-9 px-3 rounded-xl text-[12.5px] font-bold bg-[color:var(--tenant-accent)] text-[color:var(--tenant-accent-fg)] inline-flex items-center gap-1.5 cursor-pointer"
                                            >
                                                <Square className="w-3.5 h-3.5 fill-current" />
                                                <span>{t('chat.ai_prepare_reply', 'Préparer')}</span>
                                            </button>
                                        </div>
                                    </div>
                                )}

                                {selectedFiles.length > 0 && (
                                    <div className="flex flex-wrap gap-2 mb-1 p-2 bg-slate-50 dark:bg-slate-900/50 rounded-xl border border-slate-200 dark:border-slate-700">
                                        {selectedFiles.map((f, i) => (
                                            <div key={i} className="flex items-center gap-2 bg-white dark:bg-slate-800 px-2 py-1 rounded shadow-sm text-xs border border-slate-200 dark:border-slate-700">
                                                <span className="truncate max-w-[150px] text-slate-700 dark:text-slate-300">{f.name}</span>
                                                <button type="button" onClick={() => setSelectedFiles(prev => prev.filter((_, idx) => idx !== i))} className="text-red-500 hover:bg-red-50 dark:hover:bg-red-900/30 rounded-full p-0.5">
                                                    <X className="w-3 h-3" />
                                                </button>
                                            </div>
                                        ))}
                                    </div>
                                )}

                                <div className="flex gap-2 w-full items-center">
                                    <input
                                        type="file"
                                        multiple
                                        className="hidden"
                                        ref={chatFileInputRef}
                                        accept="image/*,application/pdf,.pdf,.doc,.docx,.xls,.xlsx,.csv,.txt"
                                        onChange={e => {
                                            if (e.target.files) {
                                                setSelectedFiles(prev => [...prev, ...Array.from(e.target.files)])
                                            }
                                        }}
                                    />
                                    
                                    <button
                                        type="button"
                                        onClick={() => chatFileInputRef.current?.click()}
                                        className="w-10 h-10 flex items-center justify-center text-slate-500 hover:text-[color:var(--tenant-accent)] bg-[#F2F2F4] hover:bg-slate-200/70 dark:bg-[#2C2C2E] dark:hover:bg-[#3A3A3C] rounded-[12px] transition-colors shrink-0 cursor-pointer"
                                        title={t('chat.add_attachment', 'Ajouter une pièce jointe')}
                                    >
                                        <Paperclip className="w-4 h-4" />
                                    </button>
                                    
                                    <input
                                        id="chat-input-field"
                                        type="text"
                                        value={chatMessage}
                                        onChange={e => setChatMessage(e.target.value)}
                                        onKeyDown={e => e.key === 'Enter' && !e.shiftKey && handleSendMessage()}
                                        onPaste={handleChatPasteFiles}
                                        placeholder={t('admin.type_message', 'Tapez votre message...')}
                                        className="flex-1 min-w-0 h-10 bg-[#F2F2F4] dark:bg-[#2C2C2E] border border-slate-200/90 dark:border-white/10 rounded-[12px] px-3.5 text-sm font-medium text-slate-900 dark:text-white focus:bg-white dark:focus:bg-[#1C1C1E] focus:outline-none focus:border-[color:var(--tenant-accent)]"
                                    />
                                    <select 
                                        value={targetLang}
                                        onChange={e => setTargetLang(e.target.value)}
                                        className="h-10 bg-[#F2F2F4] dark:bg-[#2C2C2E] border border-slate-200/90 dark:border-white/10 rounded-[12px] px-2.5 text-[13px] font-bold text-slate-700 dark:text-slate-200 outline-none focus:border-[color:var(--tenant-accent)] cursor-pointer shrink-0"
                                        title={t('chat.select_language', 'Langue de traduction')}
                                    >
                                        <option value="none">{t('chat.no_translation', 'Sans trad.')}</option>
                                        <option value="fr">FR (Français)</option>
                                        <option value="en">EN (English)</option>
                                        <option value="nl">NL (Nederlands)</option>
                                    </select>

                                    <button
                                        type="button"
                                        disabled={aiDraftLoading || isVoiceRecording}
                                        onClick={() => handleRequestAiDraft({ instruction: chatMessage })}
                                        aria-label={t('chat.ai_suggest_btn', 'Suggérer une réponse IA')}
                                        title={t('chat.ai_suggest_btn', 'Suggérer / rédiger une réponse IA dans la langue du client')}
                                        className="w-10 h-10 flex items-center justify-center text-[color:var(--tenant-accent)] bg-[color:var(--tenant-accent-subtle)] hover:opacity-85 border border-[color:var(--tenant-accent-border)] rounded-[12px] transition-all shrink-0 cursor-pointer disabled:opacity-45"
                                    >
                                        {aiDraftLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
                                    </button>

                                    <button
                                        type="button"
                                        disabled={aiDraftLoading}
                                        onClick={handleToggleVoiceAiReply}
                                        aria-label={t('chat.ai_voice_btn', 'Dicter la réponse au micro')}
                                        title={t('chat.ai_voice_btn', 'Dicter en roumain — l’IA traduit dans la langue du client')}
                                        className={`w-10 h-10 flex items-center justify-center rounded-[12px] transition-all shrink-0 cursor-pointer disabled:opacity-45 ${
                                            isVoiceRecording
                                                ? 'bg-rose-600 text-white animate-pulse'
                                                : 'text-slate-600 dark:text-slate-200 bg-[#F2F2F4] hover:bg-slate-200/70 dark:bg-[#2C2C2E] dark:hover:bg-[#3A3A3C]'
                                        }`}
                                    >
                                        <Mic className="w-4 h-4" />
                                    </button>

                                    <button
                                        type="submit"
                                        disabled={(!chatMessage.trim() && selectedFiles.length === 0) || sendingMessage || isUploadingFiles}
                                        className="h-10 px-4 bg-[color:var(--tenant-accent)] hover:bg-[color:var(--tenant-accent-hover)] disabled:opacity-45 text-[color:var(--tenant-accent-fg)] rounded-[12px] flex items-center justify-center transition-all shadow-xs cursor-pointer shrink-0"
                                    >
                                        {sendingMessage || isUploadingFiles ? (
                                            <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin"></div>
                                        ) : (
                                            <Send className="w-4 h-4" />
                                        )}
                                    </button>
                                </div>
                            </form>
                        </div>
                    </Section>

                </div>
            </div>
            )}

            {/* ── TAB 3 (Part 1): Documents & Fișiere ───────────────────────── */}
            {activeDetailTab === 'media' && (wo.documents && wo.documents.length > 0) && (
                <div className="mb-5">
                    <Section icon={Paperclip} title={t('work_order_detail.documents.title', 'Documents & Fichiers')}>
                        <div className="mb-4">
                            <p className="text-[10px] whitespace-nowrap font-bold text-slate-400 uppercase tracking-wider mb-2">{t('work_order_detail.documents.attachments', 'Pièces jointes')}</p>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            {wo.documents.map((doc, idx) => {
                                const isImg = doc.content_type?.startsWith('image/');
                                const Icon = isImg ? ImageIcon : FileText;
                                return (
                                    <button
                                        key={doc.id || idx}
                                        onClick={() => {
                                            setPreviewDocIndex(idx);
                                        }}
                                        className="flex items-center gap-3 p-3 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700/50 transition-colors group text-left w-full"
                                    >
                                        <div className="w-10 h-10 rounded-xl bg-blue-50 dark:bg-blue-900/20 flex items-center justify-center shrink-0">
                                            <Icon className="w-5 h-5 text-blue-600 dark:text-blue-400" />
                                        </div>
                                        <div className="min-w-0 flex-1">
                                            <div className="flex items-center gap-2">
                                                <p className="text-sm font-semibold text-slate-800 dark:text-slate-200 truncate" title={doc.filename}>{doc.filename}</p>
                                                {doc.source === 'client' && (
                                                    <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-blue-100 text-blue-700 uppercase tracking-widest shrink-0 border border-blue-200">
                                                        {t('work_order_detail.documents.from_client', 'Du client')}
                                                    </span>
                                                )}
                                                {doc.source === 'partner' && (
                                                    <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-emerald-100 text-emerald-700 uppercase tracking-widest shrink-0 border border-emerald-200">
                                                        Partenaire
                                                    </span>
                                                )}
                                            </div>
                                            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                                                {doc.file_size ? (doc.file_size / 1024).toFixed(0) + ' KB' : t('work_order_detail.documents.attachment', 'Pièce jointe')}
                                            </p>
                                        </div>
                                        <Download 
                                            className="w-4 h-4 text-slate-400 hover:text-blue-500 shrink-0 cursor-pointer" 
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                const rawUrl = doc.file_url || doc.file_path;
                                                const finalUrl = rawUrl?.startsWith('http') ? rawUrl : `${API_BASE}${rawUrl?.startsWith('/') ? '' : '/'}${rawUrl}`;
                                                window.open(finalUrl, '_blank');
                                            }}
                                        />
                                    </button>
                                );
                            })}
                            </div>
                        </div>
                    </Section>
                </div>
            )}

            {/* ── TAB 2: Calcul Cost & Facturare / PDF ──────────────────────── */}
            {activeDetailTab === 'pricing' && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 mb-5">
                {/* ─── Calcul Cost ────────────────────────────────────────── */}
                <div className="flex flex-col h-full">
                    <Section icon={Calculator} title={t('work_order_detail.invoicing.title_calc', 'Calcul des Coûts')} className="h-full">
                        {wo.prices?._modified_by && (
                            <div className="mb-4 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-lg p-3 flex flex-col gap-2">
                                <div className="flex items-center gap-2">
                                    <AlertCircle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0" />
                                    <div>
                                        <p className="text-sm font-bold text-amber-800 dark:text-amber-300">
                                            {t('work_order_detail.prices_modified_title', 'Tarifs modifiés manuellement')}
                                        </p>
                                        <p className="text-xs text-amber-700 dark:text-amber-400">
                                            {t('work_order_detail.prices_modified_desc', 'par')} <strong>{wo.prices._modified_by}</strong> {t('work_order_detail.prices_modified_on', 'le')} <strong>{new Date(wo.prices._modified_at).toLocaleString('fr-FR')}</strong>
                                        </p>
                                    </div>
                                </div>
                                <p className="text-[11px] text-amber-600/80 dark:text-amber-400/80 leading-tight">
                                    {t('work_order_detail.prices_modified_info', 'Ces prix sont bloqués et ne se mettront plus à jour automatiquement avec les tarifs globaux (Étalon).')}
                                </p>
                            </div>
                        )}

                        {wo.estimated_price && !isAuto && (
                            <div className="mb-4">
                                <Row label={t('work_order_detail.general_details.estimated_price', 'Prix Estimé')} value={`${parseFloat(wo.estimated_price).toFixed(2)} EUR`} />
                            </div>
                        )}

                        {isAuto ? (
                            <div className="bg-white dark:bg-slate-900 rounded-xl p-0 border border-slate-200 dark:border-slate-700">
                                <div className="flex justify-between items-center p-4 border-b border-slate-200 dark:border-slate-700">
                                    <div className="flex flex-col">
                                        <p className="text-sm font-bold text-slate-800 dark:text-slate-200 uppercase tracking-wider">
                                            {surfaceForAuto <= 0 && (isoPurSurface > 0 || isoEpsSurface > 0)
                                                ? t('work_order_detail.invoicing.calc_isolation', 'Calcul Isolation')
                                                : (surfaceForAuto > 0 && (isoPurSurface > 0 || isoEpsSurface > 0))
                                                    ? t('work_order_detail.invoicing.calc_chape_isolation', 'Calcul Chape & Isolation')
                                                    : t('work_order_detail.invoicing.calc', 'Calcul Chape')}{' '}
                                            {!wo.proforma_data?.lastModifiedBy && (
                                                <span className="text-slate-400 font-normal normal-case ml-1">({t('work_order_detail.calc_estimatif', 'estimatif')})</span>
                                            )}
                                        </p>
                                        {wo.proforma_data?.lastModifiedBy && (
                                            <div className="flex items-center gap-1.5 mt-1">
                                                <span className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400 text-[10px] font-bold">
                                                    <CheckCircle2 className="w-3 h-3" /> {t('work_order_detail.modified_manually', 'Modifié manuellement')}
                                                </span>
                                                <span className="text-[10px] text-slate-500">
                                                    {t('work_order_detail.modified_by_on', 'par {{user}} le {{date}}', {
                                                        user: wo.proforma_data.lastModifiedBy,
                                                        date: new Date(wo.proforma_data.lastModifiedAt).toLocaleDateString(i18n.language === 'ro' ? 'ro-RO' : i18n.language === 'nl' ? 'nl-BE' : i18n.language === 'en' ? 'en-GB' : i18n.language === 'de' ? 'de-DE' : 'fr-BE')
                                                    })}
                                                </span>
                                            </div>
                                        )}
                                    </div>
                                    <div className="flex items-center gap-2">
                                        <button 
                                            onClick={handleSyncPrices}
                                            disabled={syncingPrices}
                                            className="text-indigo-400 hover:text-indigo-600 transition-colors bg-indigo-50 dark:bg-indigo-900/30 p-1.5 rounded-md border border-indigo-200 dark:border-indigo-800 shadow-sm disabled:opacity-50"
                                            title={t('work_order_detail.sync_prices_title', 'Resynchroniser les prix avec les tarifs globaux actuels')}
                                        >
                                            <RefreshCw className={`w-3.5 h-3.5 ${syncingPrices ? 'animate-spin' : ''}`} />
                                        </button>
                                        <button
                                            onClick={() => setAuditModalOpen(true)}
                                            className="text-indigo-500 hover:text-indigo-700 transition-colors bg-indigo-50 dark:bg-indigo-900/30 p-1.5 rounded-md border border-indigo-200 dark:border-indigo-800 shadow-sm flex items-center gap-1.5"
                                            title={t('audit.button_title', 'Auditer les calculs de prix')}
                                        >
                                            <ShieldCheck className="w-3.5 h-3.5" />
                                            <span className="text-xs font-bold uppercase tracking-wider">{t('audit.btn', 'Audit Prix')}</span>
                                        </button>
                                        <button 
                                            onClick={() => {
                                                const allChapes = (wo.volumes || []).filter(v => parseFloat(v?.quantity || 0) > 0 && /chape|[sșş]ap[aăâ]/i.test((v.label || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')));
                                                const allPurs = (wo.volumes || []).filter(v => parseFloat(v?.quantity || 0) > 0 && /isolation\s*pur/i.test((v.label || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')));
                                                const allEps = (wo.volumes || []).filter(v => parseFloat(v?.quantity || 0) > 0 && /isolation\s*eps/i.test((v.label || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')));

                                                const chapes = allChapes.length > 0 ? allChapes.map((v, i) => ({
                                                    id: v.id || (Date.now() + i),
                                                    label: v.label || 'Șapă',
                                                    surface: v.quantity || '',
                                                    thickness: v.thickness || '',
                                                    has_foil: v.has_foil || false,
                                                    has_mesh: v.has_mesh || false,
                                                    has_fiber: v.has_fiber || false,
                                                    has_duramint: v.has_duramint || false,
                                                    foil_surface: v.foil_surface ?? '',
                                                    mesh_surface: v.mesh_surface ?? '',
                                                    fiber_surface: v.fiber_surface ?? '',
                                                })) : [{ id: Date.now(), label: 'Șapă', surface: surfaceForAuto || '', thickness: '', has_foil: false, has_mesh: false, has_fiber: false, has_duramint: false, foil_surface: '', mesh_surface: '', fiber_surface: '' }];
                                                
                                                const pur_isolations = allPurs.length > 0 ? allPurs.map((v, i) => ({
                                                    id: Date.now() + 1000 + i,
                                                    surface: v.quantity || '',
                                                    thickness: v.thickness || '',
                                                    pur_aspiration: v.pur_aspiration || false,
                                                    pur_niveller: v.pur_niveller || false,
                                                    pur_poncage: v.pur_poncage || false,
                                                    pur_protection: v.pur_protection || false,
                                                    pur_aspiration_surface: v.pur_aspiration_surface ?? '',
                                                    pur_niveller_surface: v.pur_niveller_surface ?? '',
                                                    pur_poncage_surface: v.pur_poncage_surface ?? '',
                                                    pur_protection_surface: v.pur_protection_surface ?? '',
                                                })) : [];
                                                
                                                const eps_isolations = allEps.length > 0 ? allEps.map((v, i) => {
                                                    const eSurf = parseFloat(v.eps_surface || v.quantity || 0) || '';
                                                    const eThick = parseFloat(v.thickness || 0) || '';
                                                    const eVol = v.volume_m3 !== undefined && v.volume_m3 !== null && v.volume_m3 !== ''
                                                        ? v.volume_m3
                                                        : (eSurf && eThick ? ((parseFloat(eSurf) * parseFloat(eThick)) / 100).toFixed(2) : '');
                                                    return {
                                                        id: Date.now() + 2000 + i,
                                                        surface: eSurf,
                                                        thickness: eThick,
                                                        volume_m3: eVol
                                                    };
                                                }) : [];

                                                const psEpsTiers = wo.prices?.eps_volume_thresholds?.length
                                                    ? wo.prices.eps_volume_thresholds
                                                    : (pricingSettings?.eps_volume_thresholds || []);
                                                const psFallback = { ...(pricingSettings || {}), ...(wo.prices || {}) };
                                                const normClientType = (wo.client_type || (wo.client ? wo.client.client_type : 'fizica')) === 'juridica' ? 'pj' : ((wo.client_type || (wo.client ? wo.client.client_type : 'fizica')) === 'pj' ? 'pj' : 'pf');

                                                setCalcEditForm({
                                                    client_type: normClientType,
                                                    work_type: wo.work_type || 'new',
                                                    chapes,
                                                    pur_isolations,
                                                    eps_isolations,
                                                    base_price: wo.prices?.base ?? pricingSettings?.base_price_sqm ?? 12.5,
                                                    extra_price: wo.prices?.extra ?? pricingSettings?.extra_thickness_price_per_cm ?? 1.25,
                                                    foil_price: wo.prices?.foil ?? pricingSettings?.plastic_foil_price_sqm ?? 1.2,
                                                    mesh_price: wo.prices?.mesh ?? pricingSettings?.metal_mesh_price_sqm ?? 2.5,
                                                    fiber_price: wo.prices?.fiber ?? (surfaceForAuto <= 200 ? (pricingSettings?.fiber_price_sqm ?? 2.5) : (pricingSettings?.fiber_price_sqm_large ?? 2.0)),
                                                    discount_pct: wo.prices?.discount_pct ?? 0,
                                                    custom_threshold: wo.prices?.custom_threshold !== undefined && wo.prices.custom_threshold !== null ? parseFloat(wo.prices.custom_threshold) : '',
                                                    custom_eps_price_flat: wo.prices?.custom_eps_price_flat !== undefined && wo.prices.custom_eps_price_flat !== null ? parseFloat(wo.prices.custom_eps_price_flat) : '',
                                                    custom_eps_price_per_m3: wo.prices?.custom_eps_price_per_m3 !== undefined && wo.prices.custom_eps_price_per_m3 !== null ? parseFloat(wo.prices.custom_eps_price_per_m3) : '',
                                                    eps_tier1_flat: psEpsTiers?.[0]?.price_flat ?? 1495,
                                                    eps_tier2_m3: psEpsTiers?.[1]?.price_per_m3 ?? 155,
                                                    eps_tier3_m3: psEpsTiers?.[2]?.price_per_m3 ?? 150,
                                                    eps_tier4_m3: psEpsTiers?.[3]?.price_per_m3 ?? 145,
                                                    pur_base_price_3cm: parseFloat(wo.prices?.pur_base_price_3cm ?? pricingSettings?.pur_base_price_3cm ?? 14.70),
                                                    pur_step_price_up_to_10cm: parseFloat(wo.prices?.pur_step_price_up_to_10cm ?? pricingSettings?.pur_step_price_up_to_10cm ?? 1.65),
                                                    pur_extra_price_above_10cm: parseFloat(wo.prices?.pur_extra_price_above_10cm ?? pricingSettings?.pur_extra_price_above_10cm ?? 2.10),
                                                    pur_opt_aspiration: getPurOptionPrice(psFallback, 'pur_opt_aspiration'),
                                                    pur_opt_niveller: getPurOptionPrice(psFallback, 'pur_opt_niveller'),
                                                    pur_opt_poncage: getPurOptionPrice(psFallback, 'pur_opt_poncage'),
                                                    pur_opt_protection: getPurOptionPrice(psFallback, 'pur_opt_protection'),
                                                    pur_discount_pct: parseFloat(wo.prices?.pur_discount_pct || 0),
                                                    eps_discount_pct: parseFloat(wo.prices?.eps_discount_pct || 0)
                                                });
                                                setCalcEditTab(allChapes.length === 0 && (allPurs.length > 0 || allEps.length > 0) ? 'isolation' : 'chape');
                                                setCalcEditOpen(true);
                                            }}
                                            className="text-slate-400 hover:text-slate-600 transition-colors bg-slate-50 dark:bg-slate-800 p-1.5 rounded-md border border-slate-200 dark:border-slate-700 shadow-sm"
                                            title={t('work_order_detail.edit', 'Modifier le calcul')}
                                        >
                                            <Edit2 className="w-3.5 h-3.5" />
                                        </button>
                                    </div>
                                </div>

                                {/* ── Alert différence majeure ── */}
                                {bigDiff && hasRealData && (
                                    <div className="m-4 mb-0 p-3.5 bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 rounded-xl flex items-start gap-3">
                                        <AlertCircle className="w-5 h-5 text-slate-600 dark:text-slate-400 shrink-0 mt-0.5" />
                                        <div>
                                            <p className="text-[15px] font-bold text-slate-800 dark:text-slate-200">{t('work_order_detail.calc_diff_alert', 'Différence importante détectée')}</p>
                                            <p className="text-[13.5px] text-slate-600 dark:text-slate-400">{t('work_order_detail.calc_diff_pct', 'Écart entre estimatif et réel')}: <b>{diffPct.toFixed(1)}%</b></p>
                                        </div>
                                    </div>
                                )}
                                <div className="p-3.5 space-y-1.5 text-[14.5px]">
                                    {quote.items.map((item, idx) => {
                                        if (item.isHeader) {
                                            return (
                                                <div key={idx} className="font-extrabold text-[12px] uppercase tracking-wider text-slate-500 dark:text-slate-400 mt-2.5 mb-1 border-b border-slate-200 dark:border-slate-700 pb-1">
                                                    {item.headerLabel}
                                                </div>
                                            );
                                        }
                                        if (item.isSubtotal) {
                                            return (
                                                <div key={idx} className="flex justify-between font-extrabold text-slate-800 dark:text-slate-200 py-1.5 px-2.5 bg-slate-100 dark:bg-slate-800/60 rounded-lg text-[13px] uppercase tracking-wider my-1">
                                                    <span>{item.subtotalLabel}</span>
                                                    <span className="tabular-nums font-black">{item.subtotalAmount.toFixed(2)}&nbsp;EUR</span>
                                                </div>
                                            );
                                        }
                                        const isDiscount = item.type === 'discount';
                                        const isTransport = item.type === 'transport';
                                        const isMinAdj = item.id.startsWith('min_invoice_adj') || item.id === 'pur_min_adj';
                                        const isThreshold = item.id.startsWith('threshold');

                                        return (
                                            <div key={idx} className={`flex justify-between ${
                                                isDiscount ? 'text-emerald-600 dark:text-emerald-400 font-bold mt-1' :
                                                isTransport ? 'font-bold mt-2 pt-2 border-t border-slate-100 dark:border-slate-800 text-slate-800 dark:text-slate-200' :
                                                isThreshold || isMinAdj ? 'text-slate-800 dark:text-slate-200 font-bold mt-1.5' :
                                                item.id.endsWith('_base') || item.desc.includes('- Bază') || item.desc.includes('Isolation PUR') || item.desc.includes('Isolation EPS') ? 'text-slate-800 dark:text-slate-200 font-semibold' :
                                                'text-slate-600 dark:text-slate-400 pl-3'
                                            }`}>
                                                <span>{item.desc}</span>
                                                <span className="text-right tabular-nums">
                                                    {item.unit !== 'Forfait' && item.unit !== 'forfait' && item.qty > 1 ? `${item.qty} ${item.unit} × ${item.price.toFixed(2)} = ` : ''}
                                                    <b className="font-extrabold text-slate-900 dark:text-white">{(item.qty * item.price).toFixed(2)}&nbsp;EUR</b>
                                                </span>
                                            </div>
                                        );
                                    })}

                                    {/* TVA Auto-calculated */}
                                    <div className="mt-3 pt-2.5 border-t border-slate-200 dark:border-slate-700 text-[15px]">
                                        <div className="flex justify-between text-slate-700 dark:text-slate-300 font-bold">
                                            <span>{t('work_order_detail.invoicing.net_htva', 'Total Net')}</span>
                                            <span className="tabular-nums font-extrabold text-slate-900 dark:text-white">{autoNet.toFixed(2)}&nbsp;EUR</span>
                                        </div>
                                        
                                        {quote.vatRate > 0 ? (
                                            <div className="flex justify-between text-slate-600 dark:text-slate-400 font-semibold mt-1">
                                                <span>TVA ({quote.vatRate}%)</span>
                                                <span className="tabular-nums font-bold">{autoVat.toFixed(2)}&nbsp;EUR</span>
                                            </div>
                                        ) : (
                                            <div className="flex justify-between text-slate-500 dark:text-slate-500 font-semibold mt-1">
                                                <span>{t('quotes.tva_disabled', 'TVA non appliquée')}</span>
                                                <span className="tabular-nums">0.00&nbsp;EUR</span>
                                            </div>
                                        )}
                                    </div>

                                    <div className="mt-2.5 px-4 py-3 rounded-xl bg-slate-900 dark:bg-slate-950 text-white flex justify-between items-center shadow-sm">
                                        <span className="text-[13px] font-extrabold uppercase tracking-wider text-slate-300">{t('work_order_detail.invoicing.gross', 'TOTAL À PAYER:')}</span>
                                        <span className="text-[19px] font-black tabular-nums whitespace-nowrap">{totalGross.toFixed(2)}&nbsp;EUR</span>
                                    </div>
                                </div>
                            </div>
                        ) : (
                            !wo.estimated_price && <p className="text-sm text-slate-400 py-4">{t('work_order_detail.invoicing.no_calc', 'Aucun calcul disponible.')}</p>
                        )}

                        {/* ── Calcul RÉEL (date de la șeful de echipă) ── */}
                        {isAuto && hasRealData && realCalc && (
                            <div className="mt-4 bg-white dark:bg-slate-900 rounded-xl p-0 border border-slate-200 dark:border-slate-700">
                                <div className="p-4 border-b border-slate-200 dark:border-slate-700 flex justify-between items-center">
                                    <div className="flex items-center gap-2">
                                        <div className="w-5 h-5 rounded-full bg-emerald-100 text-emerald-600 flex items-center justify-center shrink-0">
                                            <CheckCircle2 className="w-3.5 h-3.5" />
                                        </div>
                                        <p className="text-sm font-bold text-slate-800 dark:text-slate-200 uppercase tracking-wider">{t('work_order_detail.invoicing.calc_real', 'Calcul Réel (chef de chantier)')}</p>
                                    </div>
                                    <button 
                                        onClick={() => {
                                            const realPrices = wo.prices?.invoice || wo.prices;
                                            setCalcRealEditForm({
                                                surface: realSurface || '',
                                                thickness: realThickness || '',
                                                has_foil: realChapeFlags?.has_foil || false,
                                                has_mesh: realChapeFlags?.has_mesh || false,
                                                has_fiber: realChapeFlags?.has_fiber || false,
                                                has_duramint: realChapeFlags?.has_duramint || false
                                            });
                                            setCalcRealEditOpen(true);
                                        }}
                                        className="text-slate-400 hover:text-slate-600 transition-colors bg-slate-50 dark:bg-slate-800 p-1.5 rounded-md border border-slate-200 dark:border-slate-700 shadow-sm"
                                        title={t('work_order_detail.edit_real', 'Modifier le calcul réel')}
                                    >
                                        <Edit2 className="w-3.5 h-3.5" />
                                    </button>
                                </div>
                                <div className="p-4 space-y-2 text-sm">
                                    {realCalc.base > 0 && (
                                        <div className="flex justify-between text-slate-700 dark:text-slate-300">
                                            <span className="font-medium">{t('work_order_detail.invoicing.base', 'Chape de base (≤5cm)')}</span>
                                            <span className="text-right tabular-nums">{realSurface || surfaceForAuto} m² × {(realCalc.base / ((realSurface || surfaceForAuto) || 1)).toFixed(2)} = <b>{realCalc.base.toFixed(2)}&nbsp;EUR</b></span>
                                        </div>
                                    )}
                                    {realCalc.extra > 0 && (
                                        <div className="flex justify-between text-slate-700 dark:text-slate-300">
                                            <span className="font-medium">{t('work_order_detail.invoicing.extra', 'Épaisseur extra (>5cm)')} ({realCalc.extraThick} cm)</span>
                                            <span className="text-right tabular-nums">{realSurface} m² × {realCalc.extraThick} cm × {(realCalc.extra / (realSurface * realCalc.extraThick)).toFixed(2)} = <b>{realCalc.extra.toFixed(2)}&nbsp;EUR</b></span>
                                        </div>
                                    )}
                                    {(realCalc.foil > 0 || realChapeFlags.has_foil) && (
                                        <div className="flex justify-between text-slate-700 dark:text-slate-300">
                                            <span className="font-medium">{t('work_order_detail.invoicing.foil', 'Feuille plastique')}</span>
                                            <span className="text-right tabular-nums">{realSurface} m² × {getPrice(wo.prices?.foil, pricingSettings?.plastic_foil_price_sqm, 1.2).toFixed(2)} = <b>{realCalc.foil.toFixed(2)}&nbsp;EUR</b></span>
                                        </div>
                                    )}
                                    {(realCalc.mesh > 0 || realChapeFlags.has_mesh) && (
                                        <div className="flex justify-between text-slate-700 dark:text-slate-300">
                                            <span className="font-medium">{t('work_order_detail.invoicing.mesh', 'Treillis métallique')}</span>
                                            <span className="text-right tabular-nums">{realSurface} m² × {getPrice(wo.prices?.mesh, pricingSettings?.metal_mesh_price_sqm, 2.5).toFixed(2)} = <b>{realCalc.mesh.toFixed(2)}&nbsp;EUR</b></span>
                                        </div>
                                    )}
                                    {(realCalc.fiber > 0 || realChapeFlags.has_fiber || realChapeFlags.has_duramint) && (
                                        <div className="flex justify-between text-slate-700 dark:text-slate-300">
                                            <span className="font-medium">{t('work_order_detail.invoicing.fiber', 'Fibres / Duramint')}</span>
                                            <span className="text-right tabular-nums">
                                                {realSurface} m² × {(wo.prices?.fiber_large !== undefined ? (realSurface > parseFloat(wo.prices.fiber_threshold) ? parseFloat(wo.prices.fiber_large) : parseFloat(wo.prices.fiber)) : getPriceVal(wo.prices?.fiber, 2.5)).toFixed(2)} = <b>{realCalc.fiber.toFixed(2)}&nbsp;EUR</b>
                                            </span>
                                        </div>
                                    )}
                                    
                                    {realCalc.isoPurBase > 0 && (
                                        <div className="flex justify-between text-slate-700 dark:text-slate-300 font-semibold mt-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                                            <span className="font-medium">Isolation PUR</span>
                                            <span className="text-right tabular-nums"><b>{realCalc.isoPurBase.toFixed(2)}&nbsp;EUR</b></span>
                                        </div>
                                    )}
                                    {realPurOpts.aspiration > 0 && (
                                        <div className="flex justify-between text-slate-600 dark:text-slate-400">
                                            <span className="font-medium">↳ Aspiration</span>
                                            <span className="text-right tabular-nums"><b>{realPurOpts.aspiration.toFixed(2)}&nbsp;EUR</b></span>
                                        </div>
                                    )}
                                    {realPurOpts.niveller > 0 && (
                                        <div className="flex justify-between text-slate-600 dark:text-slate-400">
                                            <span className="font-medium">↳ Nivellement au laser</span>
                                            <span className="text-right tabular-nums"><b>{realPurOpts.niveller.toFixed(2)}&nbsp;EUR</b></span>
                                        </div>
                                    )}
                                    {realPurOpts.poncage > 0 && (
                                        <div className="flex justify-between text-slate-600 dark:text-slate-400">
                                            <span className="font-medium">↳ Ponçage de la mousse</span>
                                            <span className="text-right tabular-nums"><b>{realPurOpts.poncage.toFixed(2)}&nbsp;EUR</b></span>
                                        </div>
                                    )}
                                    {realPurOpts.protection > 0 && (
                                        <div className="flex justify-between text-slate-600 dark:text-slate-400">
                                            <span className="font-medium">↳ Protection au-dessus 1M</span>
                                            <span className="text-right tabular-nums"><b>{realPurOpts.protection.toFixed(2)}&nbsp;EUR</b></span>
                                        </div>
                                    )}
                                    {realCalc.purDiscount > 0 && (
                                        <div className="flex justify-between text-emerald-600 dark:text-emerald-400 font-semibold mt-1">
                                            <span className="font-medium">{t('work_order_detail.invoicing.discount_pur', 'Remise PUR')} ({realCalc.purDiscountPct}%)</span>
                                            <span className="text-right tabular-nums">- <b>{realCalc.purDiscount.toFixed(2)}&nbsp;EUR</b></span>
                                        </div>
                                    )}
                                    {realCalc.isoEpsBase > 0 && (
                                        <div className="flex justify-between text-slate-700 dark:text-slate-300 font-semibold mt-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                                            <span className="font-medium">Isolation EPS ({realCalc.isoEpsSurface} m² &times; {realCalc.isoEpsThickness} cm)</span>
                                            <span className="text-right tabular-nums"><b>{realCalc.isoEpsBase.toFixed(2)}&nbsp;EUR</b></span>
                                        </div>
                                    )}
                                    {realCalc.epsDiscount > 0 && (
                                        <div className="flex justify-between text-emerald-600 dark:text-emerald-400 font-semibold mt-1">
                                            <span className="font-medium">{t('work_order_detail.invoicing.discount_eps', 'Remise EPS')} ({realCalc.epsDiscountPct}%)</span>
                                            <span className="text-right tabular-nums">- <b>{realCalc.epsDiscount.toFixed(2)}&nbsp;EUR</b></span>
                                        </div>
                                    )}
                                    
                                    {realCalc.threshold > 0 && (
                                        <div className="flex justify-between text-slate-700 dark:text-slate-300 font-semibold">
                                            <span className="font-medium">{t('work_order_detail.invoicing.threshold', 'Forfait')}</span>
                                            <span className="text-right tabular-nums">+ <b>{realCalc.threshold.toFixed(2)}&nbsp;EUR</b></span>
                                        </div>
                                    )}
                                    {realCalc.purMinAdj > 0 && (
                                        <div className="flex justify-between text-slate-700 dark:text-slate-300 font-semibold">
                                            <span className="font-medium">Ajustement minimum PUR</span>
                                            <span className="text-right tabular-nums">+ <b>{realCalc.purMinAdj.toFixed(2)}&nbsp;EUR</b></span>
                                        </div>
                                    )}
                                    {realCalc.minInvoiceAdj !== 0 && realCalc.minInvoiceAdj !== undefined && (
                                        <div className="flex justify-between text-slate-700 dark:text-slate-300 font-semibold">
                                            <span className="font-medium">Forfait minimum chantier</span>
                                            <span className="text-right tabular-nums">{realCalc.minInvoiceAdj > 0 ? '+ ' : ''}<b>{realCalc.minInvoiceAdj.toFixed(2)}&nbsp;EUR</b></span>
                                        </div>
                                    )}
                                    {realCalc.discount > 0 && (
                                        <div className="flex justify-between text-emerald-600 dark:text-emerald-400 font-semibold mt-1">
                                            <span className="font-medium">{t('work_order_detail.invoicing.discount', 'Remise (Discount)')} ({realCalc.discountPct}%)</span>
                                            <span className="text-right tabular-nums">- <b>{realCalc.discount.toFixed(2)}&nbsp;EUR</b></span>
                                        </div>
                                    )}
                                    {realCalc.truck_cost > 0 && (
                                        <div className={`flex justify-between font-semibold mt-2 pt-2 border-t border-slate-100 dark:border-slate-800 ${realCalc.truck_cost > 0 ? 'text-slate-700 dark:text-slate-300' : 'text-slate-400 dark:text-slate-500'}`}>
                                            <span className="font-medium">{t('work_order_detail.invoicing.transport', 'Transport')}</span>
                                            <span className="text-right tabular-nums">{realCalc.truck_cost > 0 ? `+ ` : ''}<b>{realCalc.truck_cost.toFixed(2)}&nbsp;EUR</b></span>
                                        </div>
                                    )}
                                    {/* TVA Real-calculated */}
                                    <div className="mt-4 pt-3 border-t border-slate-200 dark:border-slate-700">
                                        <div className="flex justify-between text-slate-600 dark:text-slate-400 font-medium">
                                            <span>{t('work_order_detail.invoicing.net_htva', 'Total Net')}</span>
                                            <span className="tabular-nums">{realCalc.net.toFixed(2)}&nbsp;EUR</span>
                                        </div>
                                        
                                        {vatEnabled ? (
                                            <div className="flex justify-between text-slate-600 dark:text-slate-400 font-medium mt-1">
                                                <span>TVA ({vatType}%)</span>
                                                <span className="tabular-nums">{(realCalc.net * vatRate).toFixed(2)}&nbsp;EUR</span>
                                            </div>
                                        ) : (
                                            <div className="flex justify-between text-slate-500 dark:text-slate-500 font-medium mt-1">
                                                <span>{t('quotes.tva_disabled', 'TVA non appliquée')}</span>
                                                <span className="tabular-nums">0.00&nbsp;EUR</span>
                                            </div>
                                        )}
                                    </div>

                                    <div className="mt-3 px-4 py-3 rounded-xl bg-slate-900 dark:bg-slate-950 text-white flex justify-between items-center shadow-sm">
                                        <span className="text-xs font-extrabold uppercase tracking-wider text-slate-300">{t('work_order_detail.invoicing.gross', 'TOTAL RÉEL (TTC):')}</span>
                                        <span className="text-base font-black tabular-nums whitespace-nowrap">{(realCalc.net + realCalc.net * vatRate).toFixed(2)}&nbsp;EUR</span>
                                    </div>
                                    {bigDiff && (
                                        <div className="text-xs text-slate-500 dark:text-slate-400 font-medium mt-2 bg-slate-50 dark:bg-slate-800/50 p-2 rounded border border-slate-200 dark:border-slate-700">
                                            {t('work_order_detail.diff_vs_estim', 'Écart vs estimatif')}: {realCalc.net > autoNet ? '+' : ''}{(realCalc.net - autoNet).toFixed(2)} EUR ({diffPct.toFixed(1)}%)
                                        </div>
                                    )}
                                </div>
                            </div>
                        )}
                    </Section>
                </div>
                {/* ─── Facturare ──────────────────────────────────────────── */}
                <div className="flex flex-col h-full">
                    <Section
                        icon={FileText}
                        title={t('work_order_detail.invoicing.title', 'Facturation')}
                        className="h-full"
                        headerRight={
                            wo.is_invoiced ? (
                                <span className="inline-flex items-center whitespace-nowrap shrink-0 gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-extrabold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25 uppercase tracking-wider">
                                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 inline-block" />
                                    {t('work_order_detail.invoicing.invoiced', 'Facturé')}
                                </span>
                            ) : (
                                <span className="inline-flex items-center whitespace-nowrap shrink-0 gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-extrabold bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300 border border-slate-200 dark:border-slate-700 uppercase tracking-wider">
                                    <span className="w-1.5 h-1.5 rounded-full bg-slate-400 dark:bg-slate-500 inline-block" />
                                    {t('work_order_detail.invoicing.not_invoiced', 'Non facturé')}
                                </span>
                            )
                        }
                    >
                        {/* Single-row toolbar: Document Tabs left, PDF & Share actions right */}
                        <div className="flex items-center justify-between gap-2 mb-3.5 flex-nowrap">
                            <div className="bg-slate-50 dark:bg-slate-800/50 p-1 rounded-full border border-slate-200 dark:border-slate-700 shadow-2xs flex items-center gap-1 min-w-0">
                                <button
                                    type="button"
                                    onClick={() => setActiveDocTab('devis')}
                                    className={`px-3.5 py-1.5 text-[12.5px] font-extrabold rounded-full transition-colors cursor-pointer whitespace-nowrap ${activeDocTab === 'devis' ? 'bg-[color:var(--tenant-bg)] text-[color:var(--tenant-accent-fg,#ffffff)] shadow-xs' : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'}`}
                                >
                                    {t('work_order_detail.invoicing.tab_quote', 'DEVIS')} {wo.quote_number ? `· ${wo.quote_number}` : ''}
                                </button>
                                {wo.is_invoiced && (
                                    <button
                                        type="button"
                                        onClick={() => setActiveDocTab('facture')}
                                        className={`px-3.5 py-1.5 text-[12.5px] font-extrabold rounded-full transition-colors cursor-pointer whitespace-nowrap ${activeDocTab === 'facture' ? 'bg-[color:var(--tenant-bg)] text-[color:var(--tenant-accent-fg,#ffffff)] shadow-xs' : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'}`}
                                    >
                                        {t('work_order_detail.invoicing.tab_invoice', 'FACTURE')} {wo.invoice_number ? `· ${wo.invoice_number}` : ''}
                                    </button>
                                )}
                            </div>

                            <div className="flex items-center gap-2 shrink-0">
                                <button
                                    type="button"
                                    onClick={() => handleDownloadPdf('devis-pdf-iframe')}
                                    disabled={isDownloadingPdf}
                                    aria-label={t('work_order_detail.invoicing.download_pdf', 'Télécharger PDF')}
                                    className="flex items-center justify-center gap-1.5 h-9 px-3 sm:px-3.5 bg-white dark:bg-slate-800 hover:bg-slate-50 border border-slate-200/90 dark:border-slate-700 text-slate-800 dark:text-slate-200 font-bold rounded-full text-[12.5px] shadow-2xs transition-colors shrink-0 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                                    title={t('work_order_detail.invoicing.download_pdf_title', 'Télécharger le fichier PDF')}
                                >
                                    {isDownloadingPdf ? <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" /> : <Download className="w-3.5 h-3.5 shrink-0" />}
                                    <span className="hidden sm:inline">{t('work_order_detail.invoicing.download_pdf', 'Télécharger PDF')}</span>
                                </button>

                                <button
                                    type="button"
                                    onClick={() => handleSharePdf('devis-pdf-iframe')}
                                    disabled={isDownloadingPdf}
                                    aria-label={t('common.share', 'Partager PDF')}
                                    title={t('common.share', 'Partager PDF')}
                                    className="flex items-center justify-center gap-1.5 h-9 px-3 sm:px-3.5 bg-white dark:bg-slate-800 hover:bg-slate-50 border border-slate-200/90 dark:border-slate-700 text-slate-800 dark:text-slate-200 font-bold rounded-full text-[12.5px] shadow-2xs transition-colors shrink-0 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                                >
                                    <Share2 className="w-3.5 h-3.5 shrink-0" />
                                    <span className="hidden sm:inline">{t('common.share', 'Partager')}</span>
                                </button>
                            </div>
                        </div>

                        {/* Preview iframe — click pentru a activa scroll-ul în PDF */}
                        <div className={`relative w-full h-[700px] rounded-xl overflow-hidden border-2 transition-colors ${pdfScrollActive ? 'border-blue-400 shadow-lg shadow-blue-100' : 'border-slate-200'}`}
                            onBlur={() => setPdfScrollActive(false)}
                        >
                                {/* Overlay — vizibil când PDF-ul NU e activ: scroll-ul trece la pagină */}
                                {!pdfScrollActive && (
                                    <div
                                        className="absolute inset-0 z-10 cursor-pointer flex items-center justify-center bg-black/5 hover:bg-black/10 transition-colors"
                                        onClick={() => setPdfScrollActive(true)}
                                        onWheel={(e) => { window.scrollBy(0, e.deltaY); }}
                                    >
                                        <span className="bg-slate-800/80 backdrop-blur-sm text-white px-4 py-2 rounded-full text-xs font-bold shadow-lg">
                                            {t('work_order_detail.invoicing.click_to_scroll_pdf', 'Cliquez pour naviguer dans le PDF')}
                                        </span>
                                    </div>
                                )}
                                {/* Buton close scroll activ */}
                                {pdfScrollActive && (
                                    <button
                                        onClick={() => setPdfScrollActive(false)}
                                        className="absolute top-4 left-4 z-30 bg-blue-600 hover:bg-blue-700 text-white px-3 py-1.5 rounded-lg shadow-lg flex items-center gap-1.5 text-xs font-bold transition-colors"
                                    >
                                        <X className="w-3.5 h-3.5" />
                                        {t('work_order_detail.invoicing.exit_pdf_mode', 'Quitter le mode PDF')}
                                    </button>
                                )}
                                {/* Floating expand button */}
                                <button
                                    onClick={() => setDocDrawerState({ url: activeDocTab === 'facture' ? `${window.location.origin}/proforma/${wo.id}?type=invoice` : `${window.location.origin}/admin/quotes/${wo.id}/pdf`, type: activeDocTab })}
                                    className="absolute top-4 right-4 z-30 bg-slate-800/80 hover:bg-slate-900 backdrop-blur-sm text-white px-3 py-2 rounded-lg shadow-lg flex items-center gap-2 text-xs font-bold transition-colors"
                                >
                                    <ExternalLink className="w-4 h-4" />
                                    {t('work_order_detail.invoicing.open_fullscreen', 'Ouvrir en plein écran')}
                                </button>
                                
                                <iframe
                                    id="devis-pdf-iframe"
                                    src={activeDocTab === 'facture' ? `${window.location.origin}/proforma/${wo.id}?type=invoice&_t=${wo.updated_at || Date.now()}#bottom` : `${window.location.origin}/admin/quotes/${wo.id}/pdf?_t=${wo.updated_at || Date.now()}#bottom`}
                                    className="w-full h-full border-none"
                                    title={activeDocTab === 'facture' ? 'Facture PDF' : 'Devis PDF'}
                                    onLoad={(e) => {
                                        try {
                                            const doc = e.target.contentWindow.document;
                                            const scrollHeight = Math.max(doc.body.scrollHeight, doc.documentElement.scrollHeight);
                                            e.target.contentWindow.scrollTo(0, scrollHeight);
                                        } catch(err) {}
                                    }}
                                />
                            </div>

                            {wo?.is_invoiced && activeDocTab === 'facture' && (
                                <div className="mt-3 flex justify-end">
                                    <button
                                        onClick={handleSendToBilltobox}
                                        disabled={wo?.billtobox_status === 'sent' || wo?.billtobox_status === 'pending'}
                                        className={`px-4 py-2 rounded-lg text-xs font-bold transition-all flex items-center gap-2 ${wo?.billtobox_status === 'sent' ? 'bg-emerald-50 text-emerald-600 border border-emerald-200' : 'bg-slate-100 text-slate-600 hover:bg-slate-200 border border-slate-200'}`}
                                    >
                                        {wo?.billtobox_status === 'pending' ? <div className="w-3.5 h-3.5 border-2 border-slate-400 border-t-slate-600 rounded-full animate-spin" /> : (wo?.billtobox_status === 'sent' ? <CheckCircle2 className="w-3.5 h-3.5" /> : <Send className="w-3.5 h-3.5" />)}
                                        {wo?.billtobox_status === 'sent' ? t('invoicing.sent_to_billtobox', 'Envoyé à Billtobox') : t('invoicing.send_to_billtobox', 'Envoyer à Billtobox')}
                                    </button>
                                </div>
                            )}
                    </Section>
                </div>
            </div>
            )}

            {/* ── TAB 1 (Part 2): Planificare & Echipă + Execuție & Cantități ─ */}
            {activeDetailTab === 'overview' && (
            <>
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-stretch mb-5">
                {/* ── Card 1: Planificare, GPS Real & Traseu ─────────────────── */}
                <div className="h-full flex flex-col">
                    {(() => {
                        const dMin = Number(gpsArrival?.duration_min || 0);
                        const durText = dMin > 0
                            ? (dMin >= 60 ? `${Math.floor(dMin / 60)}h ${String(dMin % 60).padStart(2, '0')}m` : `${dMin} min`)
                            : null;
                        const estWorkMin = estimateOnSiteWorkMinutes(wo);
                        const isTodayOrder = String(wo.start_date || '').split('T')[0] === new Date().toLocaleDateString('en-CA');
                        const totalRouteKm = (wo.route_segments || []).reduce((sum, seg) => sum + (parseFloat(seg.km) || 0), 0);
                        const vehicleLabel = wo.assigned_vehicle_plate
                            ? `${wo.assigned_vehicle_plate}${wo.assigned_vehicle_name ? ' · ' + wo.assigned_vehicle_name : ''}`
                            : (wo.assigned_vehicle_name || null);
                        const teamChipColor = wo.assigned_team_color || wo.team_color || '#2563eb';

                        return (
                            <Section
                                className="flex-1"
                                icon={({ className }) => <TruckSVG color={teamChipColor} className={className} />}
                                title={t('work_order_detail.planning.title', 'Planification & Équipe')}
                                headerRight={
                                    <div className="flex items-center gap-2 flex-wrap justify-end">
                                        {wo.assigned_team_name && (
                                            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold bg-slate-100 dark:bg-zinc-800 text-slate-800 dark:text-zinc-100 border border-slate-200/80 dark:border-zinc-700 whitespace-nowrap">
                                                <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: teamChipColor }} />
                                                {wo.assigned_team_name}
                                                {vehicleLabel && <span className="text-slate-400 dark:text-zinc-400 font-semibold">· {vehicleLabel}</span>}
                                            </span>
                                        )}
                                    </div>
                                }
                                contentClassName="!p-4 flex flex-col gap-3.5"
                            >
                                {/* Top 3-column Apple Inset Metrics Strip: Planificat | GPS Real | Durată */}
                                <div className="grid grid-cols-3 gap-2.5">
                                    <div className="min-w-0 rounded-xl bg-slate-50/90 dark:bg-zinc-900/70 border border-slate-200/70 dark:border-zinc-800 px-3 py-2.5">
                                        <p className="text-[9.5px] font-bold uppercase tracking-wider text-slate-400 dark:text-zinc-500 truncate">
                                            {t('work_order_detail.planning.schedule', 'Horaire planifié')}
                                        </p>
                                        <p className="mt-1 text-[13px] font-extrabold text-slate-900 dark:text-white tabular-nums whitespace-nowrap truncate">
                                            {fmt(wo.start_date)}
                                        </p>
                                        <p className="text-[11px] font-semibold text-slate-500 dark:text-zinc-400 tabular-nums whitespace-nowrap">
                                            {wo.start_time ? wo.start_time.slice(0, 5) : '—'}
                                        </p>
                                    </div>

                                    <div className="min-w-0 rounded-xl bg-slate-50/90 dark:bg-zinc-900/70 border border-slate-200/70 dark:border-zinc-800 px-3 py-2.5">
                                        <p className="text-[9.5px] font-bold uppercase tracking-wider text-slate-400 dark:text-zinc-500 flex items-center gap-1 truncate">
                                            <Navigation className="w-2.5 h-2.5 shrink-0" />
                                            <span className="truncate">{t('work_order_detail.planning.gps_real_times', 'Horaires Réels (GPS)')}</span>
                                        </p>
                                        {loadingGpsArrival && !gpsArrival?.arrived ? (
                                            <p className="mt-1 text-[11.5px] italic text-slate-400 truncate">{t('work_order_detail.planning.gps_checking', 'Vérification...')}</p>
                                        ) : gpsArrival?.arrived ? (
                                            <>
                                                <div className="mt-1 flex items-center gap-1 text-[13px] font-extrabold tabular-nums whitespace-nowrap">
                                                    <span className="text-emerald-600 dark:text-emerald-400">{gpsArrival.arrived}</span>
                                                    <span className="text-slate-400 text-[11px]">→</span>
                                                    {gpsArrival.departed ? (
                                                        <span className="text-slate-900 dark:text-white">{gpsArrival.departed}</span>
                                                    ) : isTodayOrder ? (
                                                        <span className="inline-flex items-center px-1.5 py-0.5 rounded-full bg-emerald-500 text-white text-[9px] font-black leading-none">LIVE</span>
                                                    ) : (
                                                        <span className="text-slate-400">—</span>
                                                    )}
                                                </div>
                                                <p className="text-[10.5px] font-semibold text-slate-500 dark:text-zinc-400 truncate">
                                                    {t('planning.gps_arrived_short', 'Arrivée')} / {t('work_order_detail.planning.gps_departed_short', 'Départ')}
                                                </p>
                                            </>
                                        ) : (
                                            <p className="mt-1 text-[12px] font-semibold text-slate-400">—</p>
                                        )}
                                    </div>

                                    <div className="min-w-0 rounded-xl bg-slate-50/90 dark:bg-zinc-900/70 border border-slate-200/70 dark:border-zinc-800 px-3 py-2.5">
                                        <p className="text-[9.5px] font-bold uppercase tracking-wider text-slate-400 dark:text-zinc-500 flex items-center gap-1 truncate">
                                            <Clock className="w-2.5 h-2.5 shrink-0" />
                                            <span className="truncate">{t('work_order_detail.planning.gps_duration_short', 'Durée sur site')}</span>
                                        </p>
                                        <p className="mt-1 text-[13.5px] font-black text-slate-900 dark:text-white tabular-nums whitespace-nowrap">
                                            {durText || (gpsArrival?.arrived && isTodayOrder ? 'LIVE' : '—')}
                                        </p>
                                        <p className="text-[10.5px] font-semibold text-slate-500 dark:text-zinc-400 tabular-nums whitespace-nowrap truncate">
                                            {estWorkMin > 0 ? `${t('reports.est_short', 'Est.')} ~${formatMinutesHM(estWorkMin)}` : '—'}
                                        </p>
                                    </div>
                                </div>

                                {/* Route Hops — Compact & Clean */}
                                <div className="flex-1 flex flex-col justify-between min-w-0">
                                    <div>
                                        <div className="flex items-center justify-between gap-2 mb-2">
                                            <p className="text-[10px] font-bold text-slate-400 dark:text-zinc-500 uppercase tracking-wider flex items-center gap-1.5">
                                                <TruckSVG color={teamChipColor} className="w-3.5 h-3.5" />
                                                {t('work_order_detail.planning.route_hops', 'Itinéraire (Étapes)')}
                                            </p>
                                            <div className="flex items-center gap-1.5">
                                                {totalRouteKm > 0 && (
                                                    <span className="text-xs font-black text-slate-900 dark:text-white tabular-nums whitespace-nowrap">
                                                        {totalRouteKm.toFixed(1)} km
                                                    </span>
                                                )}
                                                {wo.status !== 'completed' && wo.status !== 'cancelled' && (
                                                    <button
                                                        type="button"
                                                        onClick={handleRecalculateRoute}
                                                        disabled={isRecalculatingRoute}
                                                        title={t('work_order_detail.recalculate', "Recalculer l'itinéraire")}
                                                        className={`p-1 hover:bg-slate-100 dark:hover:bg-zinc-800 rounded-md text-slate-400 hover:text-[color:var(--tenant-accent)] transition-colors ${isRecalculatingRoute ? 'opacity-50 animate-spin' : ''}`}
                                                    >
                                                        <RefreshCw className="w-3.5 h-3.5" />
                                                    </button>
                                                )}
                                            </div>
                                        </div>

                                        {(wo.route_segments && wo.route_segments.length > 0) ? (
                                            <div className="relative pl-4 space-y-1.5 before:absolute before:inset-y-2 before:left-[5px] before:w-px before:bg-slate-200 dark:before:bg-zinc-700">
                                                {wo.route_segments.map((seg, idx) => (
                                                    <div key={idx} className="relative">
                                                        <div className="absolute -left-[15px] top-2.5 w-2 h-2 rounded-full ring-2 ring-white dark:ring-zinc-900" style={{ backgroundColor: teamChipColor }} />
                                                        <div className="bg-slate-50/80 dark:bg-zinc-900/60 rounded-xl px-3 py-1.5 border border-slate-200/60 dark:border-zinc-800 flex items-center justify-between gap-2 min-w-0">
                                                            <p className="text-[11.5px] font-medium text-slate-700 dark:text-zinc-300 leading-snug min-w-0 flex-1 truncate" title={`${seg.from} → ${seg.to}`}>
                                                                <span>{seg.from}</span>
                                                                <span className="mx-1.5 text-slate-400">→</span>
                                                                <span className="font-semibold text-slate-900 dark:text-white">{seg.to}</span>
                                                            </p>
                                                            <span className="text-[10.5px] font-extrabold text-slate-700 dark:text-zinc-200 bg-white dark:bg-zinc-800 border border-slate-200/80 dark:border-zinc-700 px-2 py-0.5 rounded-full shrink-0 tabular-nums whitespace-nowrap">
                                                                {seg.km} km
                                                            </span>
                                                        </div>
                                                    </div>
                                                ))}
                                            </div>
                                        ) : (
                                            <div className="flex items-center justify-between gap-2 px-3 py-2.5 bg-slate-50/70 dark:bg-zinc-900/50 rounded-xl border border-dashed border-slate-200 dark:border-zinc-800">
                                                <span className="text-xs text-slate-400 font-medium">{t('work_order_detail.planning.no_route', 'Aucun itinéraire enregistré')}</span>
                                                {wo.status !== 'completed' && wo.status !== 'cancelled' && (
                                                    <button
                                                        type="button"
                                                        onClick={handleRecalculateRoute}
                                                        disabled={isRecalculatingRoute}
                                                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 text-slate-700 dark:text-zinc-200 text-[11px] font-bold hover:bg-slate-50 transition-colors ${isRecalculatingRoute ? 'opacity-50 cursor-not-allowed' : ''}`}
                                                    >
                                                        <RefreshCw className={`w-3 h-3 ${isRecalculatingRoute ? 'animate-spin' : ''}`} />
                                                        {t('work_order_detail.recalculate', "Recalculer")}
                                                    </button>
                                                )}
                                            </div>
                                        )}
                                    </div>
                                </div>
                            </Section>
                        );
                    })()}
                </div>

                {/* ── Card 2: Execuție & Cantități (Estimat vs Real) ─────────── */}
                <div className="h-full flex flex-col">
                    {(() => {
                        const consumedList = (wo.materials_consumed || []).filter(m => m.name);
                        const hasConsumed = consumedList.length > 0 || Boolean(wo.actual_surface_m2) || Boolean(wo.actual_thickness_cm) || Boolean(wo.actual_sand_quantity);
                        const sectionTitle = t('work_order_detail.team_leader_details.title', 'Exécution & Quantités');
                        const estTotalSqm = (wo.volumes || []).reduce((acc, v) => acc + (parseFloat(v.quantity) || 0), 0);
                        const realDiffSqm = (wo.actual_surface_m2 && estTotalSqm > 0) ? Math.round(parseFloat(wo.actual_surface_m2) - estTotalSqm) : null;

                        let selectedMats = [];
                        if (wo.volumes && wo.volumes.length > 0) {
                            wo.volumes.forEach(v => {
                                if (v.has_foil) selectedMats.push(t('materials.foil', 'Film'));
                                if (v.has_mesh) selectedMats.push(t('materials.mesh', 'Treillis métallique'));
                                if (v.has_duramint || v.has_fiber) selectedMats.push(t('materials.fiber', 'Fibre'));
                                if (v.has_sound_insulation) selectedMats.push(t('materials.sound_insulation', 'Isolation acoustique'));
                                if (v.has_floor_heating_add) selectedMats.push(t('materials.floor_heating_add', 'Additif pour chauffage'));
                            });
                        }
                        selectedMats = [...new Set(selectedMats)];

                        return (
                            <Section
                                className="flex-1"
                                icon={Wrench}
                                title={sectionTitle}
                                headerRight={
                                    wo.team_leader_confirmed_at ? (
                                        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800 whitespace-nowrap tabular-nums">
                                            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                                            {t('work_order_detail.status.confirmed', 'Confirmé')} · {fmtTime(wo.team_leader_confirmed_at)}
                                        </span>
                                    ) : (
                                        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-500 border border-slate-200/80 dark:bg-zinc-800 dark:text-zinc-400 dark:border-zinc-700 whitespace-nowrap">
                                            <Circle className="w-3 h-3 shrink-0" />
                                            {t('work_order_detail.status.awaiting_confirmation', 'En attente')}
                                        </span>
                                    )
                                }
                                contentClassName="!p-4 flex flex-col gap-3"
                            >
                                {/* Clean 2-Column Side-by-Side Comparison: Estimat (Left) vs Real (Right) */}
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 flex-1">
                                    {/* Column 1: PLANIFICAT / ESTIMAT */}
                                    <div className="min-w-0 rounded-xl bg-slate-50/90 dark:bg-zinc-900/70 border border-slate-200/70 dark:border-zinc-800 p-3 flex flex-col gap-2.5">
                                        <div className="flex items-center gap-1.5">
                                            <span className="w-2 h-2 rounded-full bg-blue-500 shrink-0" />
                                            <span className="text-[10px] font-extrabold uppercase tracking-wider text-slate-500 dark:text-zinc-400">
                                                {t('work_order_detail.materials_volumes.planned', 'Planifié / Estimé')}
                                            </span>
                                        </div>

                                        {(wo.volumes || []).filter(v => parseFloat(v?.quantity || 0) > 0).length > 0 && (
                                            <div className="space-y-1.5">
                                                {(wo.volumes || []).filter(v => parseFloat(v?.quantity || 0) > 0).map((v, i) => (
                                                    <div key={i} className="flex items-center justify-between gap-2 text-xs">
                                                        <span className="font-semibold text-slate-600 dark:text-zinc-400 truncate">{translateDynamicLabel(v.label)}</span>
                                                        <span className="font-extrabold text-slate-900 dark:text-white tabular-nums whitespace-nowrap">
                                                            {v.quantity} {v.unit || 'm²'}{v.thickness ? ` · ${v.thickness} cm` : ''}
                                                        </span>
                                                    </div>
                                                ))}
                                            </div>
                                        )}

                                        {(wo.materials?.length > 0 || selectedMats.length > 0 || autoSandKg > 0) && (
                                            <div className="pt-2 border-t border-slate-200/70 dark:border-zinc-800 flex flex-wrap gap-1.5 mt-auto">
                                                {(wo.materials || []).map((m, i) => (
                                                    <span key={`m-${i}`} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white dark:bg-zinc-800 border border-slate-200/80 dark:border-zinc-700 text-[11px] font-semibold text-slate-700 dark:text-zinc-200 tabular-nums whitespace-nowrap">
                                                        {translateDynamicLabel(m.name)} <strong className="font-bold">{m.quantity} {m.unit}</strong>
                                                    </span>
                                                ))}
                                                {selectedMats.map((mat, i) => (
                                                    <span key={`sel-${i}`} className="inline-flex items-center px-2 py-0.5 rounded-md bg-white dark:bg-zinc-800 border border-slate-200/80 dark:border-zinc-700 text-[11px] font-semibold text-slate-700 dark:text-zinc-200 whitespace-nowrap">
                                                        {mat}
                                                    </span>
                                                ))}
                                                {autoSandKg > 0 && (
                                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-50 dark:bg-amber-950/40 border border-amber-200/80 dark:border-amber-800/60 text-[11px] font-bold text-amber-800 dark:text-amber-300 tabular-nums whitespace-nowrap">
                                                        {t('work_order_detail.kpi.sand_est', 'Sable (estimé)')}: {(autoSandKg / 1000).toFixed(1)} t
                                                    </span>
                                                )}
                                            </div>
                                        )}

                                        {!(wo.volumes?.length) && !(wo.materials?.length) && selectedMats.length === 0 && autoSandKg === 0 && (
                                            <p className="text-xs text-slate-400 my-auto">{t('work_order_detail.materials.no_quantity', 'Aucune quantité enregistrée')}</p>
                                        )}
                                    </div>

                                    {/* Column 2: REAL / CONFIRMAT ECHIPĂ */}
                                    <div className={`min-w-0 rounded-xl p-3 flex flex-col gap-2.5 border ${
                                        hasConsumed
                                            ? 'bg-emerald-50/40 dark:bg-emerald-950/20 border-emerald-200/70 dark:border-emerald-900/50'
                                            : 'bg-slate-50/50 dark:bg-zinc-900/40 border-dashed border-slate-200 dark:border-zinc-800'
                                    }`}>
                                        <div className="flex items-center gap-1.5">
                                            <span className={`w-2 h-2 rounded-full shrink-0 ${hasConsumed ? 'bg-emerald-500' : 'bg-slate-300 dark:bg-zinc-600'}`} />
                                            <span className="text-[10px] font-extrabold uppercase tracking-wider text-slate-500 dark:text-zinc-400">
                                                {t('work_order_detail.materials_volumes.consumed', 'Réel (Chef d’équipe)')}
                                            </span>
                                        </div>

                                        {hasConsumed ? (
                                            <div className="space-y-1.5">
                                                {wo.actual_surface_m2 && (
                                                    <div className="flex items-center justify-between gap-2 text-xs">
                                                        <span className="font-semibold text-slate-600 dark:text-zinc-400">{t('work_order_detail.materials_volumes.confirmed_surface', 'Surface réelle')}</span>
                                                        <span className="inline-flex items-center gap-1.5 font-extrabold text-emerald-700 dark:text-emerald-400 tabular-nums whitespace-nowrap">
                                                            {wo.actual_surface_m2} m²
                                                            {realDiffSqm !== null && realDiffSqm !== 0 && (
                                                                <span className={`text-[10px] px-1.5 py-0.2 rounded-full font-bold ${realDiffSqm > 0 ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/50 dark:text-emerald-300' : 'bg-rose-100 text-rose-700 dark:bg-rose-900/50 dark:text-rose-300'}`}>
                                                                    {realDiffSqm > 0 ? `+${realDiffSqm}` : realDiffSqm}
                                                                </span>
                                                            )}
                                                        </span>
                                                    </div>
                                                )}
                                                {wo.actual_thickness_cm && (
                                                    <div className="flex items-center justify-between gap-2 text-xs">
                                                        <span className="font-semibold text-slate-600 dark:text-zinc-400">{t('work_order_detail.materials_volumes.confirmed_thickness', 'Épaisseur réelle')}</span>
                                                        <span className="font-extrabold text-slate-900 dark:text-white tabular-nums whitespace-nowrap">
                                                            {(Math.round(parseFloat(wo.actual_thickness_cm) * 2) / 2).toFixed(1)} cm
                                                        </span>
                                                    </div>
                                                )}
                                                {wo.actual_sand_quantity && (
                                                    <div className="flex items-center justify-between gap-2 text-xs">
                                                        <span className="font-semibold text-slate-600 dark:text-zinc-400">{t('work_order_detail.materials_volumes.confirmed_sand', 'Sable')}</span>
                                                        <span className="font-extrabold text-slate-900 dark:text-white tabular-nums whitespace-nowrap">
                                                            {Number(wo.actual_sand_quantity).toLocaleString('fr-FR')} kg
                                                        </span>
                                                    </div>
                                                )}
                                                {consumedList.length > 0 && (
                                                    <div className="pt-1.5 border-t border-emerald-200/50 dark:border-emerald-900/40 flex flex-wrap gap-1.5">
                                                        {consumedList.map((m, i) => (
                                                            <span key={i} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white dark:bg-zinc-800 border border-slate-200/80 dark:border-zinc-700 text-[11px] font-semibold text-slate-700 dark:text-zinc-200 tabular-nums whitespace-nowrap">
                                                                {m.name}{m.note ? ` (${m.note})` : ''}: <strong className="font-bold">{m.quantity} {m.unit}</strong>
                                                            </span>
                                                        ))}
                                                    </div>
                                                )}
                                            </div>
                                        ) : (
                                            <div className="flex-1 flex flex-col items-center justify-center text-center py-3 gap-1">
                                                <span className="text-xs font-semibold text-slate-400 dark:text-zinc-500">
                                                    {t('work_order_detail.materials_volumes.awaiting_real', 'En attente de saisie terrain')}
                                                </span>
                                            </div>
                                        )}
                                    </div>
                                </div>

                                {wo.team_leader_confirmation_note && (
                                    <div className="px-3 py-2 bg-slate-50 dark:bg-zinc-900/60 border border-slate-200/70 dark:border-zinc-800 rounded-xl flex items-start gap-2">
                                        <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 shrink-0 mt-0.5">{t('common.note', 'Note')}:</span>
                                        <p className="text-xs text-slate-700 dark:text-zinc-300 leading-relaxed">{wo.team_leader_confirmation_note}</p>
                                    </div>
                                )}
                            </Section>
                        );
                    })()}
                </div>
            </div>




            {/* ── Date Bremat (Calculator Camion) — salvate separat ─────────── */}
            {(() => {
                const machinePhotos = photos.filter(p => p.photo_type === 'machine_computer');
                const latestMachinePhoto = machinePhotos.length > 0 ? machinePhotos[machinePhotos.length - 1] : null;
                const bd = wo.bremat_data || wo.prices?.bremat_data || null;
                const sandKg = bd?.sand_kg ?? wo.ai_sand_kg ?? null;
                const sandLiters = bd?.sand_liters ?? null;
                const sandM3 = bd?.sand_m3 ?? (sandLiters ? Number((sandLiters / 1000).toFixed(2)) : (sandKg ? Number((sandKg / 1500).toFixed(2)) : null));
                const cementKg = bd?.cement_kg ?? wo.ai_cement_kg ?? null;
                const waterKg = bd?.water_kg ?? null;
                const mixCount = bd?.mix_count ?? null;
                const screenDate = bd?.screen_date ?? null;
                const verifiedMath = Boolean(bd?.verified_by_math);
                const hasReadings = sandKg != null || cementKg != null || waterKg != null || mixCount != null;

                if (!hasReadings && machinePhotos.length === 0) return null;

                const fmtInt = (n) => (n != null && !Number.isNaN(Number(n))) ? Math.round(Number(n)).toLocaleString('fr-FR') : '—';

                return (
                    <Section
                        icon={Calculator}
                        title={t('work_order_detail.bremat.title', 'Données Bremat (Ordinateur Camion)')}
                        headerRight={
                            <div className="flex items-center gap-2 flex-wrap">
                                {verifiedMath && (
                                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800 whitespace-nowrap">
                                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                                        {t('work_order_detail.bremat.verified', 'Vérifié mathématiquement')}
                                    </span>
                                )}
                                {latestMachinePhoto?.id && (
                                    <button
                                        type="button"
                                        onClick={() => handleReOcrBremat(latestMachinePhoto.id)}
                                        disabled={reOcrLoading}
                                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-800 text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-zinc-700 transition-colors disabled:opacity-50 whitespace-nowrap"
                                    >
                                        {reOcrLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                                        {reOcrLoading
                                            ? t('work_order_detail.bremat.reading', 'Lecture IA...')
                                            : t('work_order_detail.bremat.reread_ai', 'Re-lire IA')}
                                    </button>
                                )}
                            </div>
                        }
                    >
                        {hasReadings ? (
                            <div className="space-y-3">
                                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
                                    <div className="min-w-0 rounded-xl border border-slate-200/80 dark:border-zinc-800 bg-slate-50/70 dark:bg-zinc-900/60 p-3">
                                        <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-zinc-400">
                                            {t('work_order_detail.bremat.sand', 'Sable')}
                                        </p>
                                        <p className="mt-1 text-lg font-bold text-slate-900 dark:text-white tabular-nums whitespace-nowrap">
                                            {sandKg != null ? `${fmtInt(sandKg)} kg` : '—'}
                                        </p>
                                        {(sandM3 != null || sandLiters != null) && (
                                            <p className="mt-0.5 text-[11px] font-medium text-slate-500 dark:text-zinc-400 tabular-nums whitespace-nowrap">
                                                {sandM3 != null ? `${Number(sandM3).toFixed(2)} m³` : ''}
                                                {sandM3 != null && sandLiters != null ? ' · ' : ''}
                                                {sandLiters != null ? `${fmtInt(sandLiters)} l` : ''}
                                            </p>
                                        )}
                                    </div>

                                    <div className="min-w-0 rounded-xl border border-slate-200/80 dark:border-zinc-800 bg-slate-50/70 dark:bg-zinc-900/60 p-3">
                                        <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-zinc-400">
                                            {t('work_order_detail.bremat.cement', 'Ciment')}
                                        </p>
                                        <p className="mt-1 text-lg font-bold text-slate-900 dark:text-white tabular-nums whitespace-nowrap">
                                            {cementKg != null ? `${fmtInt(cementKg)} kg` : '—'}
                                        </p>
                                        {sandM3 > 0 && cementKg != null && (
                                            <p className="mt-0.5 text-[11px] font-medium text-slate-500 dark:text-zinc-400 tabular-nums whitespace-nowrap">
                                                ~{Math.round(Number(cementKg) / Number(sandM3))} kg/m³
                                            </p>
                                        )}
                                    </div>

                                    <div className="min-w-0 rounded-xl border border-slate-200/80 dark:border-zinc-800 bg-slate-50/70 dark:bg-zinc-900/60 p-3">
                                        <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-zinc-400">
                                            {t('work_order_detail.bremat.water', 'Eau')}
                                        </p>
                                        <p className="mt-1 text-lg font-bold text-slate-900 dark:text-white tabular-nums whitespace-nowrap">
                                            {waterKg != null ? `${fmtInt(waterKg)} kg` : '—'}
                                        </p>
                                    </div>

                                    <div className="min-w-0 rounded-xl border border-slate-200/80 dark:border-zinc-800 bg-slate-50/70 dark:bg-zinc-900/60 p-3">
                                        <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-zinc-400">
                                            {t('work_order_detail.bremat.mix', 'Mix')}
                                        </p>
                                        <p className="mt-1 text-lg font-bold text-slate-900 dark:text-white tabular-nums whitespace-nowrap">
                                            {mixCount != null ? fmtInt(mixCount) : '—'}
                                        </p>
                                    </div>

                                    <div className="min-w-0 rounded-xl border border-slate-200/80 dark:border-zinc-800 bg-slate-50/70 dark:bg-zinc-900/60 p-3">
                                        <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-zinc-400">
                                            {t('work_order_detail.bremat.screen_date', 'Date écran')}
                                        </p>
                                        <p className="mt-1 text-base font-bold text-slate-900 dark:text-white tabular-nums whitespace-nowrap">
                                            {screenDate || '—'}
                                        </p>
                                    </div>
                                </div>

                                {(wo.actual_sand_quantity || autoSandKg > 0) && sandKg != null && (
                                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500 dark:text-zinc-400 pt-1">
                                        <span className="tabular-nums whitespace-nowrap">
                                            {t('work_order_detail.bremat.bremat_tonnage', 'Bremat')}: <strong className="text-slate-700 dark:text-zinc-200">{(Number(sandKg) / 1000).toFixed(2)} T</strong>
                                        </span>
                                        {autoSandKg > 0 && (
                                            <span className="tabular-nums whitespace-nowrap">
                                                {t('work_order_detail.bremat.estimated_tonnage', 'Estimé devis')}: <strong className="text-slate-700 dark:text-zinc-200">{(Number(autoSandKg) / 1000).toFixed(2)} T</strong>
                                            </span>
                                        )}
                                        {wo.actual_sand_quantity && (
                                            <span className="tabular-nums whitespace-nowrap">
                                                {t('work_order_detail.bremat.manual_sand', 'Saisi chef équipe')}: <strong className="text-slate-700 dark:text-zinc-200">{fmtInt(wo.actual_sand_quantity)} kg</strong>
                                            </span>
                                        )}
                                    </div>
                                )}
                            </div>
                        ) : (
                            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-slate-300 dark:border-zinc-700 bg-slate-50/50 dark:bg-zinc-900/40 px-4 py-3 text-xs text-slate-600 dark:text-zinc-400">
                                <span>
                                    {t('work_order_detail.bremat.not_read_yet', "Photo d'écran Bremat disponible, mais pas encore analysée par IA.")}
                                </span>
                            </div>
                        )}
                    </Section>
                );
            })()}
            </>
            )}

{/* ── TAB 3 (Part 2): Fotografii ──────────────────────────────────── */}
            <input type="file" ref={fileInputRef} onChange={handlePhotoUpload} accept="image/*" className="hidden" />
            {activeDetailTab === 'media' && (
            <Section 
                icon={Camera} 
                title={`${t('work_order_detail.photos.title', 'Photos')} (${photos.length})`}
                headerRight={
                    <button 
                        onClick={() => fileInputRef.current?.click()}
                        disabled={isUploadingPhoto}
                        className="flex items-center gap-1.5 px-3 py-1.5 bg-blue-50 text-blue-600 hover:bg-blue-100 dark:bg-blue-900/30 dark:text-blue-400 dark:hover:bg-blue-900/50 rounded-lg text-xs font-bold transition-colors"
                    >
                        {isUploadingPhoto ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Camera className="w-3.5 h-3.5" />}
                        {t('common.add_photo', 'Ajouter une Photo')}
                    </button>
                }
            >
                {photos.length > 0 ? (
                    <div className="space-y-6">
                        {/* Poze Calculator Masina (OCR) */}
                        {photos.filter(p => p.photo_type === 'machine_computer').length > 0 && (
                            <div>
                                <p className="text-xs font-bold text-indigo-600 uppercase tracking-wider mb-3 flex items-center gap-2">
                                    <Camera className="w-4 h-4" /> {t('work_order_detail.photos.ai_verification', 'Vérification IA (Écrans Bremat)')}
                                </p>
                                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3">
                                    {photos.filter(p => p.photo_type === 'machine_computer').map((p, i) => {
                                        const rawSrc = p.url || p.file_url || p.path || '';
                                        const src = rawSrc.startsWith('http') ? rawSrc : `${API_BASE}${rawSrc.startsWith('/') ? '' : '/'}${rawSrc}`;
                                        const fallbackSrc = `https://cmr.up.railway.app${rawSrc.startsWith('/') ? '' : '/'}${rawSrc}`;
                                        return (
                                            <div key={`mc-${i}`}
                                                className="relative aspect-square rounded-xl overflow-hidden border-2 border-indigo-400 cursor-zoom-in hover:shadow-lg transition-all"
                                                onClick={() => {
                                                    const idx = photos.findIndex(px => px.id === p.id || px === p);
                                                    setLightbox(idx >= 0 ? idx : 0);
                                                }}>
                                                <img src={src} onError={(e) => { if (e.target.src !== fallbackSrc) e.target.src = fallbackSrc; }} alt="Ecran Masina" className="w-full h-full object-cover hover:scale-105 transition-transform duration-300" />
                                                <div className="absolute bottom-0 left-0 right-0 bg-indigo-900/80 backdrop-blur-sm p-1.5 text-center">
                                                    <span className="text-white text-[10px] font-bold">{t('work_order_detail.photos.machine_screen', 'ÉCRAN MACHINE')}</span>
                                                </div>
                                            </div>
                                        )
                                    })}
                                </div>
                            </div>
                        )}

                        {/* Poze Finalizare (Client) */}
                        {photos.filter(p => p.photo_type === 'completion').length > 0 && (
                            <div>
                                <p className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-3">{t('work_order_detail.photos.completion_photos', 'Photos de Finalisation (Client)')}</p>
                                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3">
                                    {photos.filter(p => p.photo_type === 'completion').map((p, i) => {
                                        const rawSrc = p.url || p.file_url || p.path || '';
                                        const src = rawSrc.startsWith('http') ? rawSrc : `${API_BASE}${rawSrc.startsWith('/') ? '' : '/'}${rawSrc}`;
                                        const fallbackSrc = `https://cmr.up.railway.app${rawSrc.startsWith('/') ? '' : '/'}${rawSrc}`;
                                        return (
                                            <div key={`comp-${i}`}
                                                className="relative aspect-square rounded-xl overflow-hidden border border-slate-200 dark:border-slate-700 cursor-zoom-in hover:border-blue-400 hover:shadow-md transition-all"
                                                onClick={() => {
                                                    const idx = photos.findIndex(px => px.id === p.id || px === p);
                                                    setLightbox(idx >= 0 ? idx : 0);
                                                }}>
                                                <img src={src} onError={(e) => { if (e.target.src !== fallbackSrc) e.target.src = fallbackSrc; }} alt={`Finalizare ${i + 1}`} className="w-full h-full object-cover hover:scale-105 transition-transform duration-300" />
                                                <span className="absolute top-2 right-2 px-2 py-1 bg-blue-600 text-white text-[10px] font-bold rounded-xl shadow-sm">
                                                    {t('work_order_detail.photos.final', 'FINAL')}
                                                </span>
                                            </div>
                                        )
                                    })}
                                </div>
                            </div>
                        )}

                        {/* Alte poze */}
                        {photos.filter(p => p.photo_type !== 'machine_computer' && p.photo_type !== 'completion').length > 0 && (
                            <div>
                                <p className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-3">{t('work_order_detail.photos.other_photos', 'Autres Photos (Internes)')}</p>
                                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3">
                                    {photos.filter(p => p.photo_type !== 'machine_computer' && p.photo_type !== 'completion').map((p, i) => {
                                        const rawSrc = p.url || p.file_url || p.path || '';
                                        const src = rawSrc.startsWith('http') ? rawSrc : `${API_BASE}${rawSrc.startsWith('/') ? '' : '/'}${rawSrc}`;
                                        const fallbackSrc = `https://cmr.up.railway.app${rawSrc.startsWith('/') ? '' : '/'}${rawSrc}`;
                                        const isPdf = rawSrc.toLowerCase().endsWith('.pdf');
                                        
                                        if (p.photo_type === 'partner_document' || rawSrc.toLowerCase().endsWith('.pdf')) {
                                            return (
                                                <a key={`pdoc-${i}`}
                                                    href={src}
                                                    target="_blank"
                                                    rel="noopener noreferrer"
                                                    className="flex flex-col gap-2 p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:border-emerald-400 transition-colors group"
                                                >
                                                    <div className="flex items-center gap-3">
                                                        <div className="w-10 h-10 rounded-lg bg-emerald-500/10 flex items-center justify-center shrink-0">
                                                            {isPdf ? <FileText className="w-5 h-5 text-emerald-600" /> : <Camera className="w-5 h-5 text-emerald-600" />}
                                                        </div>
                                                        <div className="flex-1 min-w-0">
                                                            <p className="text-sm font-semibold text-slate-800 dark:text-white truncate">{p.description || rawSrc.split('/').pop()}</p>
                                                            <p className="text-[10px] text-slate-400">{isPdf ? 'PDF' : 'Image'}</p>
                                                        </div>
                                                    </div>
                                                    {p.source === 'partner' && (
                                                        <span className="text-[10px] uppercase font-bold text-emerald-600 bg-emerald-100 dark:bg-emerald-900/30 px-2 py-0.5 rounded-md self-start">
                                                            {t('source.partner', 'Partenaire')}
                                                        </span>
                                                    )}
                                                </a>
                                            );
                                        }

                                        return (
                                            <div key={`alt-${i}`}
                                                className="relative aspect-square rounded-xl overflow-hidden border border-slate-200 dark:border-slate-700 cursor-zoom-in hover:shadow-md transition-all"
                                                onClick={() => {
                                                    const idx = photos.findIndex(px => px.id === p.id || px === p);
                                                    setLightbox(idx >= 0 ? idx : 0);
                                                }}>
                                                <img src={src} onError={(e) => { if (e.target.src !== fallbackSrc) e.target.src = fallbackSrc; }} alt={`Interna ${i + 1}`} className="w-full h-full object-cover hover:scale-105 transition-transform duration-300" />
                                                <span className="absolute bottom-1 left-1 px-1.5 py-0.5 bg-black/60 text-white text-[9px] font-bold rounded uppercase">
                                                    {p.photo_type || t('work_order_detail.photos.internal', 'interne')}
                                                </span>
                                            </div>
                                        )
                                    })}
                                </div>
                            </div>
                        )}
                    </div>
                ) : (
                    <div className="flex flex-col items-center py-10 gap-3">
                        <Camera className="w-10 h-10 text-slate-300 dark:text-slate-600" />
                        <p className="text-sm text-slate-400">{t('work_order_detail.photos.no_photos', 'Aucune photo associée.')}</p>
                    </div>
                )}
            </Section>
            )}

            {/* ── Modal Editare Calcul (focalizat) ─────────────────────────── */}
            {calcEditOpen && calcEditForm && createPortal(
                <div className="fixed inset-0 bg-slate-950/45 backdrop-blur-md z-[99998] flex items-center justify-center p-4" onClick={(e) => { if (e.target === e.currentTarget) setCalcEditOpen(false); }}>
                    <div className="bg-white dark:bg-slate-900 backdrop-blur-3xl saturate-150 rounded-[24px] shadow-[0_28px_64px_-12px_rgba(15,23,42,0.38),0_8px_24px_-4px_rgba(15,23,42,0.18),inset_0_1px_0_rgba(255,255,255,0.95)] w-full max-w-2xl border-[1.5px] border-slate-300/95 dark:border-slate-600/85 ring-1 ring-slate-900/10 dark:ring-white/10 overflow-hidden flex flex-col max-h-[95vh]">
                        <div className="px-6 py-4 border-b border-slate-200/85 dark:border-zinc-800 flex items-center justify-between shrink-0 bg-slate-50/90 dark:bg-zinc-900/90">
                            <div className="flex items-center gap-2.5">
                                <div className="w-8 h-8 rounded-full bg-[color-mix(in_srgb,var(--tenant-accent)_14%,transparent)] text-[var(--tenant-accent)] border border-[color-mix(in_srgb,var(--tenant-accent)_28%,transparent)] flex items-center justify-center shadow-2xs">
                                    <Calculator className="w-4 h-4" />
                                </div>
                                <h3 className="font-black text-slate-900 dark:text-white text-[16px] tracking-tight">Éditer le Calcul</h3>
                            </div>
                            <button onClick={() => setCalcEditOpen(false)} className="w-8 h-8 flex items-center justify-center rounded-full bg-white dark:bg-zinc-800 hover:bg-slate-100 dark:hover:bg-zinc-700 border border-slate-300/80 dark:border-zinc-700 text-slate-500 transition-colors shadow-2xs cursor-pointer">
                                <X className="w-4 h-4" />
                            </button>
                        </div>
                        
                        {/* Segmented Tabs — 100% Tenant Color Engine, fără dublu chenar */}
                        <div className="px-6 py-3 border-b border-slate-200/80 dark:border-zinc-800 shrink-0 bg-white dark:bg-zinc-900 sticky top-0 z-10">
                            <div className="inline-flex items-center gap-1 p-1 rounded-full bg-slate-100 dark:bg-zinc-800/90 border border-slate-200/80 dark:border-zinc-700">
                                <button
                                    type="button"
                                    onClick={() => setCalcEditTab('chape')}
                                    className={`px-4 py-1.5 rounded-full text-xs font-bold uppercase tracking-wider flex items-center gap-1.5 transition-all cursor-pointer ${calcEditTab === 'chape' ? 'bg-[var(--tenant-accent)] text-[var(--tenant-accent-fg)] shadow-2xs' : 'text-slate-600 dark:text-zinc-300 hover:text-slate-900 dark:hover:text-white'}`}
                                >
                                    <span>Chape</span>
                                    {(calcEditForm.chapes || []).filter(c => parseFloat(c.surface) > 0).length > 0 && (
                                        <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-extrabold tabular-nums ${calcEditTab === 'chape' ? 'bg-white/25 text-current' : 'bg-slate-200/90 dark:bg-zinc-700 text-slate-600 dark:text-zinc-200'}`}>
                                            {(calcEditForm.chapes || []).filter(c => parseFloat(c.surface) > 0).length}
                                        </span>
                                    )}
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setCalcEditTab('isolation')}
                                    className={`px-4 py-1.5 rounded-full text-xs font-bold uppercase tracking-wider flex items-center gap-1.5 transition-all cursor-pointer ${calcEditTab === 'isolation' ? 'bg-[var(--tenant-accent)] text-[var(--tenant-accent-fg)] shadow-2xs' : 'text-slate-600 dark:text-zinc-300 hover:text-slate-900 dark:hover:text-white'}`}
                                >
                                    <span>Isolation (PUR / EPS)</span>
                                    {((calcEditForm.pur_isolations || []).length + (calcEditForm.eps_isolations || []).length) > 0 && (
                                        <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-extrabold tabular-nums ${calcEditTab === 'isolation' ? 'bg-white/25 text-current' : 'bg-slate-200/90 dark:bg-zinc-700 text-slate-600 dark:text-zinc-200'}`}>
                                            {(calcEditForm.pur_isolations || []).length + (calcEditForm.eps_isolations || []).length}
                                        </span>
                                    )}
                                </button>
                            </div>
                        </div>

                        <div className="p-6 overflow-y-auto custom-scrollbar flex flex-col gap-6 relative">
                            
                            {/* TAB: CHAPE */}
                            {calcEditTab === 'chape' && (
                                <div className="space-y-6 animate-in fade-in slide-in-from-left-2 duration-300">
                                    <div className="grid grid-cols-2 gap-4 pb-4 border-b border-slate-100 dark:border-slate-800">
                                        <div>
                                            <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1.5">{t('work_order_detail.project_info.client_type', 'Type de Client')}</label>
                                            <select
                                                value={calcEditForm.client_type}
                                                onChange={e => setCalcEditForm(f => ({ ...f, client_type: e.target.value }))}
                                                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-800 text-slate-900 dark:text-white font-bold text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                                            >
                                                <option value="pf">{t('quotes.pf', 'Particulier')}</option>
                                                <option value="pj">{t('quotes.pj', 'Entreprise')}</option>
                                            </select>
                                        </div>
                                        <div>
                                            <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1.5">{t('work_order_detail.project_info.construction_type', 'Type de Construction')}</label>
                                            <select
                                                value={calcEditForm.work_type}
                                                onChange={e => setCalcEditForm(f => ({ ...f, work_type: e.target.value }))}
                                                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-800 text-slate-900 dark:text-white font-bold text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                                            >
                                                <option value="new">{t('quotes.construction_new', 'Nouvelle Construction')}</option>
                                                <option value="repair">{t('quotes.construction_renovation', 'Rénovation')}</option>
                                            </select>
                                        </div>
                                    </div>

                                    <div className="space-y-4">
                                        {(calcEditForm.chapes || []).map((chape, idx) => (
                                            <div key={chape.id} className="p-4 bg-slate-50/50 dark:bg-slate-800/30 border border-slate-200 dark:border-slate-700 rounded-xl relative">
                                                <div className="flex justify-between items-center mb-3">
                                                    <h4 className="text-xs font-bold text-slate-500 uppercase">Chape {idx + 1}</h4>
                                                    {calcEditForm.chapes.length > 1 && (
                                                        <button 
                                                            onClick={() => setCalcEditForm(f => ({ ...f, chapes: f.chapes.filter((_, i) => i !== idx) }))}
                                                            className="text-red-500 hover:text-red-600 transition-colors"
                                                            title={t('common.delete', 'Supprimer')}
                                                        >
                                                            <Trash2 className="w-4 h-4" />
                                                        </button>
                                                    )}
                                                </div>
                                                <div className="grid grid-cols-2 gap-4 mb-4">
                                                    <div>
                                                        <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1.5">{t('work_order_detail.calc_edit.surface', 'Surface (m²)')} *</label>
                                                        <input
                                                            type="number" min="0" step="0.5"
                                                            value={chape.surface}
                                                            onChange={e => {
                                                                const nextSurf = e.target.value;
                                                                const maxS = parseFloat(nextSurf) || 0;
                                                                const newChapes = [...calcEditForm.chapes];
                                                                const updated = { ...newChapes[idx], surface: nextSurf };
                                                                if (maxS > 0) {
                                                                    ['foil_surface', 'mesh_surface', 'fiber_surface'].forEach(sk => {
                                                                        if (updated[sk] !== '' && updated[sk] !== undefined && parseFloat(updated[sk]) > maxS) {
                                                                            updated[sk] = String(maxS);
                                                                        }
                                                                    });
                                                                }
                                                                newChapes[idx] = updated;
                                                                setCalcEditForm({ ...calcEditForm, chapes: newChapes });
                                                            }}
                                                            className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-slate-900 dark:text-white font-bold text-sm focus:outline-none focus:ring-2 focus:ring-[var(--tenant-accent)] tabular-nums"
                                                            placeholder="ex: 130"
                                                        />
                                                    </div>
                                                    <div>
                                                        <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1.5">{t('work_order_detail.calc_edit.thickness', 'Épaisseur (cm)')}</label>
                                                        <input
                                                            type="number" min="0" step="0.5"
                                                            value={chape.thickness}
                                                            onChange={e => {
                                                                const newChapes = [...calcEditForm.chapes];
                                                                newChapes[idx].thickness = e.target.value;
                                                                setCalcEditForm({ ...calcEditForm, chapes: newChapes });
                                                            }}
                                                            className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-800 text-slate-900 dark:text-white font-bold text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                                                            placeholder="ex: 10"
                                                        />
                                                    </div>
                                                </div>
                                                <div>
                                                    <div className="flex items-center justify-between mb-2">
                                                        <p className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">{t('work_order_detail.calc_edit.options', 'Options incluses')}</p>
                                                        <span className="text-[10px] text-slate-400 tabular-nums">Max {chape.surface || '0'} m²</span>
                                                    </div>
                                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                                        {[
                                                            { key: 'has_foil',     surfKey: 'foil_surface',  label: t('work_order_detail.calc_edit.foil',     'Feuille') },
                                                            { key: 'has_mesh',     surfKey: 'mesh_surface',  label: t('work_order_detail.calc_edit.mesh',     'Treillis') },
                                                            { key: 'has_fiber',    surfKey: 'fiber_surface', label: t('work_order_detail.calc_edit.fiber',    'Fibres') },
                                                            { key: 'has_duramint', surfKey: 'fiber_surface', label: t('work_order_detail.calc_edit.duramint', 'Duramint') },
                                                        ].map(({ key, surfKey, label }) => {
                                                            const checked = !!chape[key];
                                                            const maxS = parseFloat(chape.surface) || 0;
                                                            const showSurfInput = checked && !(key === 'has_duramint' && chape.has_fiber);
                                                            return (
                                                                <div key={key} className={`flex items-center justify-between gap-2 p-2 rounded-xl border transition-colors ${checked ? 'bg-[color-mix(in_srgb,var(--tenant-accent)_8%,transparent)] border-[color-mix(in_srgb,var(--tenant-accent)_35%,transparent)]' : 'bg-white dark:bg-zinc-900/60 border-slate-200/80 dark:border-zinc-700'}`}>
                                                                    <label className="flex items-center gap-2 cursor-pointer flex-1 min-w-0">
                                                                        <input
                                                                            type="checkbox"
                                                                            checked={checked}
                                                                            onChange={e => {
                                                                                const isNowChecked = e.target.checked;
                                                                                const newChapes = [...calcEditForm.chapes];
                                                                                const nextItem = { ...newChapes[idx], [key]: isNowChecked };
                                                                                if (isNowChecked && (!nextItem[surfKey] || nextItem[surfKey] === '') && maxS > 0) {
                                                                                    nextItem[surfKey] = String(maxS);
                                                                                }
                                                                                if (!isNowChecked && !(surfKey === 'fiber_surface' && (nextItem.has_fiber || nextItem.has_duramint))) {
                                                                                    nextItem[surfKey] = '';
                                                                                }
                                                                                newChapes[idx] = nextItem;
                                                                                setCalcEditForm({ ...calcEditForm, chapes: newChapes });
                                                                            }}
                                                                            className="w-3.5 h-3.5 rounded accent-[var(--tenant-accent)] border-slate-300 focus:ring-[var(--tenant-accent)] cursor-pointer shrink-0"
                                                                        />
                                                                        <span className="text-[11.5px] font-semibold text-slate-700 dark:text-zinc-200 truncate">{label}</span>
                                                                    </label>
                                                                    {showSurfInput && (
                                                                        <div className="flex items-center gap-1 shrink-0">
                                                                            <input
                                                                                type="number" min="0" max={maxS || undefined} step="0.5"
                                                                                value={chape[surfKey] ?? ''}
                                                                                onChange={e => {
                                                                                    let v = e.target.value;
                                                                                    if (v !== '' && maxS > 0 && parseFloat(v) > maxS) v = String(maxS);
                                                                                    if (v !== '' && parseFloat(v) < 0) v = '0';
                                                                                    const newChapes = [...calcEditForm.chapes];
                                                                                    newChapes[idx] = { ...newChapes[idx], [surfKey]: v };
                                                                                    setCalcEditForm({ ...calcEditForm, chapes: newChapes });
                                                                                }}
                                                                                placeholder={maxS > 0 ? String(maxS) : 'm²'}
                                                                                title={`Surface pour ${label} (max ${maxS || 0} m²)`}
                                                                                className="w-16 px-2 py-1 text-xs font-bold text-right rounded-lg border border-[color-mix(in_srgb,var(--tenant-accent)_35%,transparent)] bg-white dark:bg-zinc-900 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[var(--tenant-accent)] tabular-nums"
                                                                            />
                                                                            <span className="text-[10.5px] font-bold text-slate-400">m²</span>
                                                                        </div>
                                                                    )}
                                                                </div>
                                                            );
                                                        })}
                                                    </div>
                                                </div>
                                            </div>
                                        ))}
                                        <button 
                                            type="button" 
                                            onClick={() => setCalcEditForm(f => ({ ...f, chapes: [...(f.chapes || []), { id: Date.now(), surface: '', thickness: '', has_foil: false, has_mesh: false, has_fiber: false, has_duramint: false, foil_surface: '', mesh_surface: '', fiber_surface: '' }] }))}
                                            className="w-full flex items-center justify-center gap-2 px-4 py-2 border-2 border-dashed border-slate-200 dark:border-zinc-700 rounded-xl text-slate-500 hover:text-[var(--tenant-accent)] hover:border-[var(--tenant-accent)] hover:bg-[color-mix(in_srgb,var(--tenant-accent)_6%,transparent)] font-bold text-xs transition-colors cursor-pointer"
                                        >
                                            <Plus className="w-4 h-4" /> Ajouter une surface Chape
                                        </button>
                                    </div>

                                    <div className="pt-4 border-t border-slate-100 dark:border-slate-700">
                                        <p className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-4">{t('work_order_detail.calc_edit.prices', 'Grille de Tarifs Personnalisée')} (Chape)</p>
                                        <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
                                            {[
                                                { key: 'base_price', label: t('work_order_detail.calc_edit.base_price', 'Base /m²') },
                                                { key: 'extra_price', label: t('work_order_detail.calc_edit.extra_price', 'Extra /m²/cm') },
                                                { key: 'foil_price', label: t('work_order_detail.calc_edit.foil_price', 'Feuille /m²') },
                                                { key: 'mesh_price', label: t('work_order_detail.calc_edit.mesh_price', 'Treillis /m²') },
                                                { key: 'fiber_price', label: t('work_order_detail.calc_edit.fiber_price', 'Fibres /m²') },
                                                { key: 'custom_threshold', label: t('work_order_detail.invoicing.threshold', 'Forfait') },
                                                { key: 'discount_pct', label: t('work_order_detail.calc_edit.discount_chape', 'Remise Chape (%)') }
                                            ].map(({ key, label }) => (
                                                <div key={key}>
                                                    <label className="text-[10px] font-bold text-slate-500 uppercase mb-1.5 block">{label}</label>
                                                    <input
                                                        type="number" min="0" step="0.01"
                                                        value={calcEditForm[key]}
                                                        onChange={e => setCalcEditForm(f => ({ ...f, [key]: e.target.value }))}
                                                        className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-600 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white font-semibold text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                                                        placeholder={key === 'custom_threshold' ? 'Auto' : ''}
                                                    />
                                                </div>
                                            ))}
                                        </div>
                                    </div>
                                </div>
                            )}

                            {/* TAB: ISOLATION (PUR + EPS — mereu accesibil pentru a putea adăuga izolare pe orice deviz) */}
                            {calcEditTab === 'isolation' && (
                                <div className="space-y-6 animate-in fade-in slide-in-from-right-2 duration-300">
                                    {/* ISOLATION PUR */}
                                    <div className="bg-slate-50/50 dark:bg-slate-800/30 p-4 rounded-xl border border-slate-200/80 dark:border-slate-700/70 space-y-4">
                                        <div className="flex justify-between items-center">
                                            <div>
                                                <p className="text-sm font-black text-slate-800 dark:text-slate-100 uppercase tracking-wider">Isolation PUR</p>
                                                <p className="text-[11px] font-medium text-slate-500">m² & cm (max 20 cm) · options par isolation</p>
                                            </div>
                                            <button 
                                                type="button" 
                                                onClick={() => setCalcEditForm(f => ({
                                                    ...f,
                                                    pur_isolations: [
                                                        ...(f.pur_isolations || []),
                                                        {
                                                            id: Date.now() + Math.random(),
                                                            surface: '',
                                                            thickness: '10',
                                                            pur_aspiration: !!pricingSettings?.is_pur_aspiration_mandatory,
                                                            pur_niveller: !!pricingSettings?.is_pur_niveller_mandatory,
                                                            pur_poncage: !!pricingSettings?.is_pur_poncage_mandatory,
                                                            pur_protection: !!pricingSettings?.is_pur_protection_mandatory,
                                                            pur_aspiration_surface: '',
                                                            pur_niveller_surface: '',
                                                            pur_poncage_surface: '',
                                                            pur_protection_surface: ''
                                                        }
                                                    ]
                                                }))}
                                                className="flex items-center gap-1.5 px-3.5 py-1.5 bg-[var(--tenant-accent)] text-[var(--tenant-accent-fg)] hover:brightness-95 rounded-full text-xs font-bold transition-all shadow-2xs cursor-pointer"
                                            >
                                                <Plus className="w-3.5 h-3.5" /> Ajouter PUR
                                            </button>
                                        </div>

                                        {(calcEditForm.pur_isolations || []).length === 0 ? (
                                            <p className="text-xs text-slate-400 italic py-2">
                                                Aucune isolation PUR sur ce devis. Cliquez sur « + Ajouter PUR » pour en ajouter.
                                            </p>
                                        ) : (
                                            <>
                                                <div className="space-y-3 pb-4 border-b border-slate-200 dark:border-zinc-700">
                                                    {(calcEditForm.pur_isolations || []).map((pur, idx) => {
                                                        const maxS = parseFloat(pur.surface) || 0;
                                                        return (
                                                        <div key={pur.id} className="relative p-3.5 bg-white dark:bg-zinc-900 rounded-xl border border-slate-200 dark:border-zinc-700">
                                                            <div className="flex items-center justify-between mb-2.5">
                                                                <span className="text-[11px] font-black uppercase tracking-wider text-[var(--tenant-accent)]">
                                                                    Isolation PUR {calcEditForm.pur_isolations.length > 1 ? `#${idx + 1}` : ''}
                                                                </span>
                                                                <button 
                                                                    type="button"
                                                                    onClick={() => setCalcEditForm(f => ({ ...f, pur_isolations: f.pur_isolations.filter((_, i) => i !== idx) }))}
                                                                    className="text-slate-400 hover:text-red-500 transition-colors cursor-pointer p-1"
                                                                    title={t('common.delete', 'Supprimer')}
                                                                >
                                                                    <Trash2 className="w-3.5 h-3.5" />
                                                                </button>
                                                            </div>
                                                            <div className="grid grid-cols-2 gap-4">
                                                                <div>
                                                                    <label className="block text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-1.5">Surface PUR (m²)</label>
                                                                    <input
                                                                        type="number" min="0" step="0.5"
                                                                        value={pur.surface}
                                                                        onChange={e => {
                                                                            const nextSurf = e.target.value;
                                                                            const nextMax = parseFloat(nextSurf) || 0;
                                                                            const newPurs = [...calcEditForm.pur_isolations];
                                                                            const updated = { ...newPurs[idx], surface: nextSurf };
                                                                            if (nextMax > 0) {
                                                                                ['pur_aspiration_surface', 'pur_niveller_surface', 'pur_poncage_surface', 'pur_protection_surface'].forEach(sk => {
                                                                                    if (updated[sk] !== '' && updated[sk] !== undefined && parseFloat(updated[sk]) > nextMax) {
                                                                                        updated[sk] = String(nextMax);
                                                                                    }
                                                                                });
                                                                            }
                                                                            newPurs[idx] = updated;
                                                                            setCalcEditForm({ ...calcEditForm, pur_isolations: newPurs });
                                                                        }}
                                                                        className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-950 text-slate-900 dark:text-white font-bold text-sm focus:outline-none focus:ring-2 focus:ring-[var(--tenant-accent)] tabular-nums"
                                                                        placeholder="ex: 130"
                                                                    />
                                                                </div>
                                                                <div>
                                                                    <label className="block text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-1.5">Épaisseur PUR (cm · max 20)</label>
                                                                    <input
                                                                        type="number" min="3" max="20" step="0.5"
                                                                        value={pur.thickness}
                                                                        onChange={e => {
                                                                            let val = e.target.value;
                                                                            if (val !== '' && parseFloat(val) > 20) val = '20';
                                                                            const newPurs = [...calcEditForm.pur_isolations];
                                                                            newPurs[idx] = { ...newPurs[idx], thickness: val };
                                                                            setCalcEditForm({ ...calcEditForm, pur_isolations: newPurs });
                                                                        }}
                                                                        className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-950 text-slate-900 dark:text-white font-bold text-sm focus:outline-none focus:ring-2 focus:ring-[var(--tenant-accent)] tabular-nums"
                                                                        placeholder="ex: 10"
                                                                    />
                                                                </div>
                                                            </div>
                                                            <div className="mt-3 pt-2.5 border-t border-slate-100 dark:border-zinc-800">
                                                                <div className="flex items-center justify-between mb-2">
                                                                    <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">Options pour cette isolation PUR</p>
                                                                    <span className="text-[10px] text-slate-400 tabular-nums">Max {maxS || 0} m²</span>
                                                                </div>
                                                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                                                    {[
                                                                        { key: 'pur_aspiration', surfKey: 'pur_aspiration_surface', label: 'Nettoyage / Asp.' },
                                                                        { key: 'pur_niveller',   surfKey: 'pur_niveller_surface',   label: 'Laser / Niveller' },
                                                                        { key: 'pur_poncage',    surfKey: 'pur_poncage_surface',    label: 'Rabotage / Ponçage' },
                                                                        { key: 'pur_protection', surfKey: 'pur_protection_surface', label: 'Protection >1m' }
                                                                    ].map(({ key, surfKey, label }) => {
                                                                        const checked = !!pur[key];
                                                                        return (
                                                                            <div key={key} className={`flex items-center justify-between gap-2 p-2 rounded-xl border transition-colors ${checked ? 'bg-[color-mix(in_srgb,var(--tenant-accent)_8%,transparent)] border-[color-mix(in_srgb,var(--tenant-accent)_35%,transparent)]' : 'bg-slate-50/70 dark:bg-zinc-950/50 border-slate-200/80 dark:border-zinc-700'}`}>
                                                                                <label className="flex items-center gap-2 cursor-pointer flex-1 min-w-0">
                                                                                    <input
                                                                                        type="checkbox"
                                                                                        checked={checked}
                                                                                        onChange={e => {
                                                                                            const isNowChecked = e.target.checked;
                                                                                            const newPurs = [...calcEditForm.pur_isolations];
                                                                                            const nextItem = { ...newPurs[idx], [key]: isNowChecked };
                                                                                            if (isNowChecked && (!nextItem[surfKey] || nextItem[surfKey] === '') && maxS > 0) {
                                                                                                nextItem[surfKey] = String(maxS);
                                                                                            }
                                                                                            if (!isNowChecked) nextItem[surfKey] = '';
                                                                                            newPurs[idx] = nextItem;
                                                                                            setCalcEditForm({ ...calcEditForm, pur_isolations: newPurs });
                                                                                        }}
                                                                                        className="w-3.5 h-3.5 rounded accent-[var(--tenant-accent)] border-slate-300 focus:ring-[var(--tenant-accent)] cursor-pointer shrink-0"
                                                                                    />
                                                                                    <span className="text-[11.5px] font-semibold text-slate-700 dark:text-zinc-200 truncate">{label}</span>
                                                                                </label>
                                                                                {checked && (
                                                                                    <div className="flex items-center gap-1 shrink-0">
                                                                                        <input
                                                                                            type="number" min="0" max={maxS || undefined} step="0.5"
                                                                                            value={pur[surfKey] ?? ''}
                                                                                            onChange={e => {
                                                                                                let v = e.target.value;
                                                                                                if (v !== '' && maxS > 0 && parseFloat(v) > maxS) v = String(maxS);
                                                                                                if (v !== '' && parseFloat(v) < 0) v = '0';
                                                                                                const newPurs = [...calcEditForm.pur_isolations];
                                                                                                newPurs[idx] = { ...newPurs[idx], [surfKey]: v };
                                                                                                setCalcEditForm({ ...calcEditForm, pur_isolations: newPurs });
                                                                                            }}
                                                                                            placeholder={maxS > 0 ? String(maxS) : 'm²'}
                                                                                            title={`Surface pour ${label} (max ${maxS || 0} m²)`}
                                                                                            className="w-16 px-2 py-1 text-xs font-bold text-right rounded-lg border border-[color-mix(in_srgb,var(--tenant-accent)_35%,transparent)] bg-white dark:bg-zinc-900 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[var(--tenant-accent)] tabular-nums"
                                                                                        />
                                                                                        <span className="text-[10.5px] font-bold text-slate-400">m²</span>
                                                                                    </div>
                                                                                )}
                                                                            </div>
                                                                        );
                                                                    })}
                                                                </div>
                                                            </div>
                                                        </div>
                                                        );
                                                    })}
                                                </div>

                                                <p className="text-xs font-bold text-slate-500 uppercase tracking-wider">Tarifs & Remises PUR</p>
                                                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                                                    {[
                                                        { key: 'pur_opt_aspiration', label: 'Nettoyage /m²' },
                                                        { key: 'pur_opt_niveller', label: 'Laser /m²' },
                                                        { key: 'pur_opt_poncage', label: 'Rabotage /m²' },
                                                        { key: 'pur_opt_protection', label: 'Protection /m²' },
                                                        { key: 'pur_base_price_3cm', label: 'Base 3cm /m²' },
                                                        { key: 'pur_step_price_up_to_10cm', label: 'Extra ≤10cm' },
                                                        { key: 'pur_extra_price_above_10cm', label: 'Extra >10cm' },
                                                        { key: 'pur_discount_pct', label: 'Remise PUR (%)' }
                                                    ].map(({ key, label }) => (
                                                        <div key={key}>
                                                            <label className="text-[10px] font-bold text-slate-500 uppercase mb-1 block">{label}</label>
                                                            <input
                                                                type="number" min="0" step="0.01"
                                                                value={calcEditForm[key]}
                                                                onChange={e => setCalcEditForm(f => ({ ...f, [key]: e.target.value }))}
                                                                className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-800 text-slate-900 dark:text-white font-semibold text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 tabular-nums"
                                                            />
                                                        </div>
                                                    ))}
                                                </div>
                                            </>
                                        )}
                                    </div>

                                    {/* ISOLATION EPS */}
                                    <div className="bg-slate-50/50 dark:bg-slate-800/30 p-4 rounded-xl border border-slate-200/80 dark:border-slate-700/70 space-y-4">
                                        <div className="flex justify-between items-center">
                                            <div>
                                                <p className="text-sm font-black text-slate-800 dark:text-slate-100 uppercase tracking-wider">Isolation EPS</p>
                                                <p className="text-[11px] font-medium text-slate-500">m² · cm · volume m³ calculé automatiquement</p>
                                            </div>
                                            <button
                                                type="button"
                                                onClick={() => setCalcEditForm(f => ({
                                                    ...f,
                                                    eps_isolations: [
                                                        ...(f.eps_isolations || []),
                                                        { id: Date.now() + Math.random(), surface: '', thickness: '8', volume_m3: '' }
                                                    ]
                                                }))}
                                                className="flex items-center gap-1.5 px-3.5 py-1.5 bg-[var(--tenant-accent)] text-[var(--tenant-accent-fg)] hover:brightness-95 rounded-full text-xs font-bold transition-all shadow-2xs cursor-pointer"
                                            >
                                                <Plus className="w-3.5 h-3.5" /> Ajouter EPS
                                            </button>
                                        </div>

                                        {(calcEditForm.eps_isolations || []).length === 0 ? (
                                            <p className="text-xs text-slate-400 italic py-2">
                                                Aucune isolation EPS sur ce devis. Cliquez sur « + Ajouter EPS » pour en ajouter.
                                            </p>
                                        ) : (
                                            <>
                                                <div className="space-y-3 pb-4 border-b border-slate-200 dark:border-zinc-700">
                                                    {(calcEditForm.eps_isolations || []).map((eps, idx) => (
                                                        <div key={eps.id} className="relative p-3.5 bg-white dark:bg-zinc-900 rounded-xl border border-slate-200 dark:border-zinc-700">
                                                            <div className="flex items-center justify-between mb-2.5">
                                                                <span className="text-[11px] font-black uppercase tracking-wider text-[var(--tenant-accent)]">
                                                                    Isolation EPS {calcEditForm.eps_isolations.length > 1 ? `#${idx + 1}` : ''}
                                                                </span>
                                                                <button
                                                                    type="button"
                                                                    onClick={() => setCalcEditForm(f => ({ ...f, eps_isolations: f.eps_isolations.filter((_, i) => i !== idx) }))}
                                                                    className="text-slate-400 hover:text-red-500 transition-colors cursor-pointer p-1"
                                                                    title={t('common.delete', 'Supprimer')}
                                                                >
                                                                    <Trash2 className="w-3.5 h-3.5" />
                                                                </button>
                                                            </div>
                                                            <div className="grid grid-cols-3 gap-3">
                                                                <div>
                                                                    <label className="block text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-1.5">Surface (m²)</label>
                                                                    <input
                                                                        type="number" min="0" step="0.5"
                                                                        value={eps.surface}
                                                                        onChange={e => {
                                                                            const s = e.target.value;
                                                                            const tVal = parseFloat(eps.thickness) || 0;
                                                                            const sVal = parseFloat(s) || 0;
                                                                            const newEps = [...calcEditForm.eps_isolations];
                                                                            newEps[idx] = { ...newEps[idx], surface: s, volume_m3: sVal > 0 && tVal > 0 ? ((sVal * tVal) / 100).toFixed(2) : '' };
                                                                            setCalcEditForm({ ...calcEditForm, eps_isolations: newEps });
                                                                        }}
                                                                        className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-950 text-slate-900 dark:text-white font-bold text-sm focus:outline-none focus:ring-2 focus:ring-[var(--tenant-accent)] tabular-nums"
                                                                        placeholder="ex: 130"
                                                                    />
                                                                </div>
                                                                <div>
                                                                    <label className="block text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-1.5">Épaisseur (cm)</label>
                                                                    <input
                                                                        type="number" min="0" step="0.5"
                                                                        value={eps.thickness}
                                                                        onChange={e => {
                                                                            const th = e.target.value;
                                                                            const sVal = parseFloat(eps.surface) || 0;
                                                                            const tVal = parseFloat(th) || 0;
                                                                            const newEps = [...calcEditForm.eps_isolations];
                                                                            newEps[idx] = { ...newEps[idx], thickness: th, volume_m3: sVal > 0 && tVal > 0 ? ((sVal * tVal) / 100).toFixed(2) : '' };
                                                                            setCalcEditForm({ ...calcEditForm, eps_isolations: newEps });
                                                                        }}
                                                                        className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-950 text-slate-900 dark:text-white font-bold text-sm focus:outline-none focus:ring-2 focus:ring-[var(--tenant-accent)] tabular-nums"
                                                                        placeholder="ex: 8"
                                                                    />
                                                                </div>
                                                                <div>
                                                                    <label className="block text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-1.5">Volume (m³)</label>
                                                                    <input
                                                                        type="number" min="0" step="0.01"
                                                                        value={eps.volume_m3 ?? ''}
                                                                        onChange={e => {
                                                                            const newEps = [...calcEditForm.eps_isolations];
                                                                            newEps[idx] = { ...newEps[idx], volume_m3: e.target.value };
                                                                            setCalcEditForm({ ...calcEditForm, eps_isolations: newEps });
                                                                        }}
                                                                        className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-950 text-slate-900 dark:text-white font-bold text-sm focus:outline-none focus:ring-2 focus:ring-[var(--tenant-accent)] tabular-nums"
                                                                        placeholder="ex: 10.40"
                                                                    />
                                                                </div>
                                                            </div>
                                                        </div>
                                                    ))}
                                                </div>

                                                <p className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-1">Tarifs & Remises EPS</p>
                                                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-3">
                                                    {[
                                                        { key: 'eps_tier1_flat', label: 'Forfait ≤10m³' },
                                                        { key: 'eps_tier2_m3', label: 'Tarif ≤20m³ /m³' },
                                                        { key: 'eps_tier3_m3', label: 'Tarif ≤40m³ /m³' },
                                                        { key: 'eps_tier4_m3', label: 'Tarif >40m³ /m³' }
                                                    ].map(({ key, label }) => (
                                                        <div key={key}>
                                                            <label className="text-[10px] font-bold text-slate-500 uppercase mb-1 block">{label}</label>
                                                            <input
                                                                type="number" min="0" step="0.01"
                                                                value={calcEditForm[key]}
                                                                onChange={e => setCalcEditForm(f => ({ ...f, [key]: e.target.value }))}
                                                                className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-slate-900 dark:text-white font-semibold text-sm focus:outline-none focus:ring-2 focus:ring-[var(--tenant-accent)] tabular-nums"
                                                            />
                                                        </div>
                                                    ))}
                                                </div>
                                                <p className="text-[10px] font-semibold text-slate-500 dark:text-zinc-400 mb-2">Remplissez ci-dessous UNIQUEMENT pour forcer un prix unique ignorant la grille.</p>
                                                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                                                    <div>
                                                        <label className="text-[10px] font-bold text-slate-500 uppercase mb-1 block">Prix Fixe (Forfait)</label>
                                                        <input
                                                            type="number" min="0" step="0.01"
                                                            value={calcEditForm.custom_eps_price_flat}
                                                            onChange={e => setCalcEditForm(f => ({ ...f, custom_eps_price_flat: e.target.value }))}
                                                            className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-slate-900 dark:text-white font-semibold text-sm focus:outline-none focus:ring-2 focus:ring-[var(--tenant-accent)] tabular-nums"
                                                            placeholder="Laisser vide"
                                                        />
                                                    </div>
                                                    <div>
                                                        <label className="text-[10px] font-bold text-slate-500 uppercase mb-1 block">Ou Tarif / m³</label>
                                                        <input
                                                            type="number" min="0" step="0.01"
                                                            value={calcEditForm.custom_eps_price_per_m3}
                                                            onChange={e => setCalcEditForm(f => ({ ...f, custom_eps_price_per_m3: e.target.value }))}
                                                            className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-slate-900 dark:text-white font-semibold text-sm focus:outline-none focus:ring-2 focus:ring-[var(--tenant-accent)] tabular-nums"
                                                            placeholder="Laisser vide"
                                                        />
                                                    </div>
                                                    <div>
                                                        <label className="text-[10px] font-bold text-slate-500 uppercase mb-1 block">Remise EPS (%)</label>
                                                        <input
                                                            type="number" min="0" step="0.01"
                                                            value={calcEditForm.eps_discount_pct}
                                                            onChange={e => setCalcEditForm(f => ({ ...f, eps_discount_pct: e.target.value }))}
                                                            className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-slate-900 dark:text-white font-semibold text-sm focus:outline-none focus:ring-2 focus:ring-[var(--tenant-accent)] tabular-nums"
                                                        />
                                                    </div>
                                                </div>
                                            </>
                                        )}
                                    </div>
                                </div>
                            )}
                        </div>

                        {/* Live Preview — 100% din buildQuoteItems (Sursa Unică de Adevăr: Chape + PUR + EPS) */}
                        <div className="px-5 pb-4">
                            {(() => {
                                const validChapes = (calcEditForm.chapes || []).filter(c => (parseFloat(c.surface) || 0) > 0);
                                const validPurs = (calcEditForm.pur_isolations || []).filter(p => (parseFloat(p.surface) || 0) > 0);
                                const validEps = (calcEditForm.eps_isolations || []).filter(e => (parseFloat(e.surface) || 0) > 0 || (parseFloat(e.volume_m3) || 0) > 0);
                                if (validChapes.length === 0 && validPurs.length === 0 && validEps.length === 0) return null;

                                const previewOptSurf = (val) => {
                                    const n = parseFloat(val);
                                    return (!isNaN(n) && n > 0) ? n : null;
                                };
                                const previewVolumes = [
                                    ...validChapes.map((c, idx) => ({
                                        label: validChapes.length > 1 ? `Chape ${idx + 1}` : 'Chape',
                                        quantity: parseFloat(c.surface) || 0,
                                        unit: 'm²',
                                        thickness: parseFloat(c.thickness) || 5,
                                        has_foil: !!c.has_foil,
                                        has_mesh: !!c.has_mesh,
                                        has_fiber: !!c.has_fiber,
                                        has_duramint: !!c.has_duramint,
                                        foil_surface: c.has_foil ? previewOptSurf(c.foil_surface) : null,
                                        mesh_surface: c.has_mesh ? previewOptSurf(c.mesh_surface) : null,
                                        fiber_surface: (c.has_fiber || c.has_duramint) ? previewOptSurf(c.fiber_surface) : null,
                                    })),
                                    ...validPurs.map((p, idx) => ({
                                        label: validPurs.length > 1 ? `Isolation PUR ${idx + 1}` : 'Isolation PUR',
                                        quantity: parseFloat(p.surface) || 0,
                                        unit: 'm²',
                                        thickness: Math.min(20, parseFloat(p.thickness) || 3),
                                        pur_aspiration: !!p.pur_aspiration,
                                        pur_niveller: !!p.pur_niveller,
                                        pur_poncage: !!p.pur_poncage,
                                        pur_protection: !!p.pur_protection,
                                        pur_aspiration_surface: p.pur_aspiration ? previewOptSurf(p.pur_aspiration_surface) : null,
                                        pur_niveller_surface: p.pur_niveller ? previewOptSurf(p.pur_niveller_surface) : null,
                                        pur_poncage_surface: p.pur_poncage ? previewOptSurf(p.pur_poncage_surface) : null,
                                        pur_protection_surface: p.pur_protection ? previewOptSurf(p.pur_protection_surface) : null,
                                    })),
                                    ...validEps.map((e, idx) => {
                                        const surf = parseFloat(e.surface) || 0;
                                        const thick = parseFloat(e.thickness) || 5;
                                        const volM3 = (e.volume_m3 !== undefined && e.volume_m3 !== '' && !isNaN(parseFloat(e.volume_m3)))
                                            ? parseFloat(e.volume_m3)
                                            : Number(((surf * thick) / 100).toFixed(2));
                                        return {
                                            label: validEps.length > 1 ? `Isolation EPS ${idx + 1}` : 'Isolation EPS',
                                            quantity: surf,
                                            eps_surface: surf,
                                            unit: 'm³',
                                            thickness: thick,
                                            volume_m3: volM3,
                                        };
                                    }),
                                ];

                                const livePrices = {
                                    ...(wo.prices || {}),
                                    ...(pricingSettings?.pur_price_matrix && !wo.prices?.pur_price_matrix ? { pur_price_matrix: pricingSettings.pur_price_matrix } : {}),
                                    base: parseFloat(calcEditForm.base_price) || 0,
                                    extra: parseFloat(calcEditForm.extra_price) || 0,
                                    extra_thickness_price_per_cm: parseFloat(calcEditForm.extra_price) || 0,
                                    foil: parseFloat(calcEditForm.foil_price) || 0,
                                    mesh: parseFloat(calcEditForm.mesh_price) || 0,
                                    fiber: parseFloat(calcEditForm.fiber_price) || 0,
                                    discount_pct: parseFloat(calcEditForm.discount_pct) || 0,
                                    custom_threshold: calcEditForm.custom_threshold !== '' ? parseFloat(calcEditForm.custom_threshold) : null,
                                    pur_base_price_3cm: parseFloat(calcEditForm.pur_base_price_3cm) || 0,
                                    pur_step_price_up_to_10cm: parseFloat(calcEditForm.pur_step_price_up_to_10cm) || 0,
                                    pur_extra_price_above_10cm: parseFloat(calcEditForm.pur_extra_price_above_10cm) || 0,
                                    pur_opt_aspiration: parseFloat(calcEditForm.pur_opt_aspiration) || 0,
                                    pur_opt_niveller: parseFloat(calcEditForm.pur_opt_niveller) || 0,
                                    pur_opt_poncage: parseFloat(calcEditForm.pur_opt_poncage) || 0,
                                    pur_opt_protection: parseFloat(calcEditForm.pur_opt_protection) || 0,
                                    pur_discount_pct: parseFloat(calcEditForm.pur_discount_pct) || 0,
                                    eps_discount_pct: parseFloat(calcEditForm.eps_discount_pct) || 0,
                                    eps_volume_thresholds: [
                                        { max_m3: 10, price_flat: parseFloat(calcEditForm.eps_tier1_flat) || 1495, price_per_m3: null },
                                        { max_m3: 20, price_flat: null, price_per_m3: parseFloat(calcEditForm.eps_tier2_m3) || 160 },
                                        { max_m3: 40, price_flat: null, price_per_m3: parseFloat(calcEditForm.eps_tier3_m3) || 155 },
                                        { max_m3: 99999, price_flat: null, price_per_m3: parseFloat(calcEditForm.eps_tier4_m3) || 150 }
                                    ],
                                };
                                delete livePrices.base_price_sqm;
                                delete livePrices.base_price_sqm_large;
                                delete livePrices.base_large;
                                delete livePrices.base_threshold;
                                delete livePrices.extra_large;
                                delete livePrices.extra_threshold;
                                delete livePrices.fiber_price_sqm;
                                delete livePrices.fiber_price_sqm_large;
                                delete livePrices.fiber_large;
                                delete livePrices.fiber_threshold;
                                if (calcEditForm.custom_eps_price_flat !== '') livePrices.custom_eps_price_flat = parseFloat(calcEditForm.custom_eps_price_flat);
                                else delete livePrices.custom_eps_price_flat;
                                if (calcEditForm.custom_eps_price_per_m3 !== '') livePrices.custom_eps_price_per_m3 = parseFloat(calcEditForm.custom_eps_price_per_m3);
                                else delete livePrices.custom_eps_price_per_m3;

                                const previewCalc = buildQuoteItems(
                                    { ...wo, volumes: previewVolumes, prices: livePrices, client_type: calcEditForm.client_type, work_type: calcEditForm.work_type },
                                    pricingSettings
                                );
                                const isoItems = (previewCalc.items || []).filter(i => !i.isHeader && !i.isSubtotal && (i.type === 'pur' || i.type === 'eps'));
                                const totalIso = Math.max(0, isoItems.reduce((s, i) => s + (i.qty * i.price), 0) - (previewCalc.breakdown?.purDiscountAmt || 0) - (previewCalc.breakdown?.epsDiscountAmt || 0));
                                const grandTotal = previewCalc.net || 0;
                                const totalChape = Math.max(0, grandTotal - totalIso);

                                return (
                                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 w-full">
                                        <div className="bg-slate-50 dark:bg-slate-800/50 rounded-xl p-3 border border-slate-200 dark:border-slate-700 w-full flex flex-col justify-center items-center text-center">
                                            <p className="text-[10px] font-bold text-slate-500 uppercase tracking-wider mb-0.5">Total Chape</p>
                                            <p className="text-base font-black text-slate-800 dark:text-slate-200 tabular-nums whitespace-nowrap">{totalChape.toFixed(2)} €</p>
                                        </div>
                                        <div className="bg-slate-50 dark:bg-slate-800/50 rounded-xl p-3 border border-slate-200 dark:border-slate-700 w-full flex flex-col justify-center items-center text-center">
                                            <p className="text-[10px] font-bold text-slate-500 uppercase tracking-wider mb-0.5">Total Isolation</p>
                                            <p className="text-base font-black text-slate-800 dark:text-slate-200 tabular-nums whitespace-nowrap">{totalIso.toFixed(2)} €</p>
                                            {(validPurs.length > 0 || validEps.length > 0) && (
                                                <p className="text-[10px] font-semibold text-slate-400 mt-0.5">
                                                    {[validPurs.length > 0 ? `${validPurs.length} PUR` : '', validEps.length > 0 ? `${validEps.length} EPS` : ''].filter(Boolean).join(' · ')}
                                                </p>
                                            )}
                                        </div>
                                        <div className="bg-[color-mix(in_srgb,var(--tenant-accent)_10%,transparent)] rounded-xl p-3 border border-[color-mix(in_srgb,var(--tenant-accent)_30%,transparent)] w-full flex flex-col justify-center items-center text-center">
                                            <p className="text-[11px] font-bold text-[var(--tenant-accent)] uppercase tracking-wider mb-0.5">Total Net HT</p>
                                            <p className="text-lg font-black text-[var(--tenant-accent)] tabular-nums whitespace-nowrap">{grandTotal.toFixed(2)} €</p>
                                        </div>
                                    </div>
                                );
                            })()}
                        </div>
                        <div className="px-5 py-4 border-t border-slate-100 dark:border-zinc-800 flex gap-3 shrink-0">
                            <button onClick={() => setCalcEditOpen(false)} className="flex-1 px-4 py-2 rounded-full border border-slate-200 dark:border-zinc-700 text-slate-600 dark:text-zinc-300 text-sm font-bold hover:bg-slate-50 dark:hover:bg-zinc-800 transition-colors cursor-pointer">
                                {t('common.cancel', 'Annuler')}
                            </button>
                            <button
                                onClick={handleCalcEditSave}
                                disabled={
                                    calcEditSaving || (
                                        (calcEditForm.chapes || []).reduce((sum, c) => sum + (parseFloat(c.surface) || 0), 0) === 0 &&
                                        (calcEditForm.pur_isolations || []).reduce((sum, p) => sum + (parseFloat(p.surface) || 0), 0) === 0 &&
                                        (calcEditForm.eps_isolations || []).reduce((sum, e) => sum + (parseFloat(e.surface) || 0) + (parseFloat(e.volume_m3) || 0), 0) === 0
                                    )
                                }
                                className="flex-1 px-4 py-2 rounded-full bg-[var(--tenant-accent)] text-[var(--tenant-accent-fg)] text-sm font-bold hover:brightness-95 transition-all disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2 cursor-pointer"
                            >
                                {calcEditSaving && <div className="w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin" />}
                                {t('common.save', 'Enregistrer')}
                            </button>
                        </div>
                    </div>
                </div>,
                document.body
            )}

            {/* ── Modal Editare Calcul Real ────────────────────────────────────────── */}
            {calcRealEditOpen && calcRealEditForm && createPortal(
                <div className="fixed inset-0 bg-slate-950/45 backdrop-blur-md z-[99999] flex items-center justify-center p-4">
                    <div className="bg-white dark:bg-slate-900 backdrop-blur-3xl saturate-150 rounded-[24px] border-[1.5px] border-slate-300/95 dark:border-slate-600/85 ring-1 ring-slate-900/10 dark:ring-white/10 shadow-[0_28px_64px_-12px_rgba(15,23,42,0.38),0_8px_24px_-4px_rgba(15,23,42,0.18),inset_0_1px_0_rgba(255,255,255,0.95)] w-full max-w-md overflow-hidden flex flex-col max-h-[90vh]">
                        <div className="px-6 py-4 border-b border-slate-200/85 dark:border-slate-700 flex justify-between items-center bg-[#F2F4F8] dark:bg-slate-800/80">
                            <h3 className="font-black text-slate-900 dark:text-white text-[16px] tracking-tight flex items-center gap-2.5">
                                <div className="w-8 h-8 rounded-full bg-emerald-100/90 text-emerald-600 border border-emerald-200/80 flex items-center justify-center shadow-2xs">
                                    <Calculator className="w-4 h-4" />
                                </div>
                                {t('work_order_detail.calc_edit_real.title', 'Modifier Calcul Réel')}
                            </h3>
                            <button onClick={() => setCalcRealEditOpen(false)} className="w-8 h-8 rounded-full bg-white dark:bg-slate-700 hover:bg-slate-100 border border-slate-300/80 dark:border-slate-600 flex items-center justify-center text-slate-500 transition-colors shadow-2xs">
                                <X className="w-4 h-4" />
                            </button>
                        </div>
                        <div className="p-6 overflow-y-auto space-y-4 custom-scrollbar">
                            <div>
                                <label className="block text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-1">{t('work_order_detail.calc_edit.surface', 'Surface (m²)')} *</label>
                                <input
                                    type="number" min="0" step="0.5"
                                    value={calcRealEditForm.surface}
                                    onChange={e => setCalcRealEditForm(f => ({ ...f, surface: e.target.value }))}
                                    className="w-full px-3.5 py-2.5 rounded-[13px] border border-slate-200/90 dark:border-slate-600 bg-white dark:bg-slate-800 text-slate-900 dark:text-white font-semibold text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
                                    placeholder="ex: 130"
                                />
                            </div>
                            <div>
                                <label className="block text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-1">{t('work_order_detail.calc_edit.thickness', 'Épaisseur (cm)')}</label>
                                <input
                                    type="number" min="0" step="0.5"
                                    value={calcRealEditForm.thickness}
                                    onChange={e => setCalcRealEditForm(f => ({ ...f, thickness: e.target.value }))}
                                    className="w-full px-3.5 py-2.5 rounded-[13px] border border-slate-200/90 dark:border-slate-600 bg-white dark:bg-slate-800 text-slate-900 dark:text-white font-semibold text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
                                    placeholder="ex: 10"
                                />
                            </div>
                            <div>
                                <p className="text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-2">{t('work_order_detail.calc_edit.options', 'Options incluses')}</p>
                                <div className="space-y-2">
                                    {[
                                        { key: 'has_foil',     label: t('work_order_detail.calc_edit.foil',     'Feuille plastique') },
                                        { key: 'has_mesh',     label: t('work_order_detail.calc_edit.mesh',     'Treillis métallique') },
                                        { key: 'has_fiber',    label: t('work_order_detail.calc_edit.fiber',    'Fibres') },
                                        { key: 'has_duramint', label: t('work_order_detail.calc_edit.duramint', 'Duramint') },
                                    ].map(({ key, label }) => (
                                        <label key={key} className="flex items-center gap-3 cursor-pointer group">
                                            <input
                                                type="checkbox"
                                                checked={!!calcRealEditForm[key]}
                                                onChange={e => setCalcRealEditForm(f => ({ ...f, [key]: e.target.checked }))}
                                                className="w-4 h-4 rounded text-emerald-600 border-slate-300 focus:ring-emerald-500 cursor-pointer"
                                            />
                                            <span className="text-sm font-semibold text-slate-700 dark:text-slate-300 group-hover:text-emerald-600 transition-colors">{label}</span>
                                        </label>
                                    ))}
                                </div>
                            </div>
                            <div className="pt-2 border-t border-slate-100 dark:border-slate-700">
                                <p className="text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-2">{t('work_order_detail.calc_edit.note_prices', 'Les prix unitaires et les remises sont hérités du devis initial.')}</p>
                            </div>
                            {parseFloat(calcRealEditForm.surface) > 0 && (() => {
                                const livePrices = {
                                    ...wo.prices
                                };
                                const prev = computeChapeTotal(parseFloat(calcRealEditForm.surface), parseFloat(calcRealEditForm.thickness) || 0, calcRealEditForm, livePrices);
                                return (
                                    <div className="bg-emerald-50 dark:bg-emerald-900/20 rounded-[14px] p-3 border border-emerald-200/80 dark:border-emerald-800">
                                        <p className="text-[11px] font-bold text-emerald-600 dark:text-emerald-400 uppercase tracking-wider mb-1">{t('work_order_detail.calc_edit.preview', 'Aperçu du total estimatif')}</p>
                                        <p className="text-lg font-black text-emerald-700 dark:text-emerald-300">{prev.net.toFixed(2)} EUR</p>
                                    </div>
                                );
                            })()}
                        </div>
                        <div className="px-6 py-4 bg-[#F2F4F8] dark:bg-slate-800/80 border-t border-slate-200/85 dark:border-slate-700 flex gap-3">
                            <button onClick={() => setCalcRealEditOpen(false)} className="flex-1 h-[42px] px-4 rounded-[13px] bg-white dark:bg-slate-800 border border-slate-300/90 dark:border-slate-600 text-slate-700 dark:text-slate-300 text-[14px] font-bold hover:bg-slate-50 dark:hover:bg-slate-700 shadow-2xs transition-all active:scale-[0.98]">
                                {t('common.cancel', 'Annuler')}
                            </button>
                            <button onClick={handleCalcRealEditSave} disabled={calcRealEditSaving || !parseFloat(calcRealEditForm.surface)} className="flex-1 h-[42px] px-4 rounded-[13px] bg-emerald-600 text-white text-[14px] font-bold hover:bg-emerald-700 shadow-[0_8px_18px_-4px_rgba(16,185,129,0.45)] transition-all active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2">
                                {calcRealEditSaving && <div className="w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin" />}
                                {t('common.save', 'Enregistrer')}
                            </button>
                        </div>
                    </div>
                </div>,
                document.body
            )}

            {/* ── Lightbox ────────────────────────────────────────────────────── */}
            {lightbox !== null && typeof lightbox === 'number' && photos[lightbox] && createPortal(
                <div className="fixed inset-0 bg-black/95 z-[99999] flex flex-col items-center justify-center p-4 cursor-zoom-out backdrop-blur-sm" onClick={() => setLightbox(null)}>
                    
                    <button onClick={(e) => { e.stopPropagation(); setLightbox(null) }}
                        className="absolute top-4 right-4 sm:top-6 sm:right-6 w-12 h-12 bg-white/10 hover:bg-white/25 rounded-full flex items-center justify-center text-white transition-colors z-50">
                        <X className="w-6 h-6" />
                    </button>

                    {photos.length > 1 && (
                        <button onClick={(e) => { e.stopPropagation(); setLightbox(prev => (prev - 1 + photos.length) % photos.length) }}
                            className="absolute left-2 sm:left-6 w-12 h-12 bg-white/10 hover:bg-white/25 rounded-full flex items-center justify-center text-white transition-colors z-50">
                            <ChevronLeft className="w-8 h-8" />
                        </button>
                    )}

                    <div className="relative max-w-5xl w-full h-full flex flex-col items-center justify-center" onClick={(e) => e.stopPropagation()}>
                        {(() => {
                            const p = photos[lightbox];
                            const rawSrc = p.url || p.file_url || p.path || '';
                            const src = rawSrc.startsWith('http') ? rawSrc : `${API_BASE}${rawSrc.startsWith('/') ? '' : '/'}${rawSrc}`;
                            const fallbackSrc = `https://cmr.up.railway.app${rawSrc.startsWith('/') ? '' : '/'}${rawSrc}`;
                            return (
                                <img 
                                    src={src} 
                                    onError={(e) => { if (e.target.src !== fallbackSrc) e.target.src = fallbackSrc; }} 
                                    alt="Preview" 
                                    className="max-w-full max-h-[85vh] object-contain rounded-xl shadow-2xl" 
                                />
                            );
                        })()}
                        
                        <div className="absolute bottom-4 left-1/2 -translate-x-1/2 bg-black/60 text-white px-4 py-2 rounded-full text-sm font-bold tracking-widest">
                            {lightbox + 1} / {photos.length}
                        </div>
                    </div>

                    {photos.length > 1 && (
                        <button onClick={(e) => { e.stopPropagation(); setLightbox(prev => (prev + 1) % photos.length) }}
                            className="absolute right-2 sm:right-6 w-12 h-12 bg-white/10 hover:bg-white/25 rounded-full flex items-center justify-center text-white transition-colors z-50">
                            <ChevronRight className="w-8 h-8" />
                        </button>
                    )}
                </div>,
                document.body
            )}
            {toast.message && createPortal(
                <div className={`fixed bottom-4 right-4 z-[100000] px-4 py-3 rounded-full backdrop-blur-3xl saturate-150 shadow-[0_20px_44px_-8px_rgba(15,23,42,0.32),inset_0_1px_0_rgba(255,255,255,0.9)] flex items-center gap-3 animate-in slide-in-from-bottom-4 border-[1.5px] ${
                    toast.type === 'error' 
                        ? 'bg-white/95 text-red-800 border-red-400/90' 
                        : 'bg-white/95 text-emerald-800 border-emerald-400/90'
                }`}>
                    {toast.type === 'error' ? (
                        <XCircle className="w-5 h-5 text-red-500" />
                    ) : (
                        <CheckCircle2 className="w-5 h-5 text-emerald-500" />
                    )}
                    <span className="font-bold text-sm">{toast.message}</span>
                </div>,
                document.body
            )}

            {previewDocIndex !== null && wo?.documents && (
                <DocumentPreviewModal 
                    documents={wo.documents} 
                    initialIndex={previewDocIndex}
                    onClose={() => setPreviewDocIndex(null)} 
                />
            )}

            {/* FULL PAGE PREVIEW MODAL pentru Facturi si Devize PDF */}
            {docDrawerState && createPortal(
                <div className="fixed inset-0 z-[99999] flex flex-col bg-slate-100 dark:bg-slate-950">
                    <div className="h-16 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-center justify-between px-6 shrink-0 shadow-sm">
                        <div className="flex items-center gap-4">
                            <button 
                                onClick={() => setDocDrawerState(null)}
                                className="p-2 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-full transition-colors text-slate-500 hover:text-slate-700 dark:hover:text-slate-300"
                            >
                                <X className="w-6 h-6" />
                            </button>
                            <div>
                                <h2 className="text-xl font-black text-slate-800 dark:text-white uppercase tracking-tight">PRÉVISUALISATION {docDrawerState.type === 'facture' ? 'FACTURE' : docDrawerState.type === 'proforma' ? 'PROFORMA' : 'DEVIS'}</h2>
                                <p className="text-xs font-bold text-slate-500 uppercase tracking-widest">{wo?.client?.name || wo?.client_name || t('work_order_detail.documents.no_client', 'Sans Client')}</p>
                            </div>
                        </div>

                        <div className="flex items-center gap-3">
                            <button
                                onClick={() => handleDownloadPdf('drawer-pdf-iframe')}
                                disabled={isDownloadingPdf}
                                className="px-5 py-2.5 rounded-full font-bold bg-emerald-600 text-white hover:bg-emerald-700 shadow-lg shadow-emerald-600/20 transition-all flex items-center gap-2 text-sm disabled:opacity-50"
                            >
                                {isDownloadingPdf ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
                                {t('work_order_detail.invoicing.download_pdf', 'Télécharger PDF')}
                            </button>
                            {!wo?.is_invoiced && (
                                <button
                                    onClick={() => {
                                        setDocDrawerState(null);
                                        handleToggleInvoiced(true);
                                    }}
                                    className="px-6 py-2.5 rounded-full font-bold bg-blue-600 text-white hover:bg-blue-700 shadow-lg shadow-blue-500/30 transition-all flex items-center gap-2"
                                >
                                    <CheckCircle2 className="w-5 h-5" />
                                    {t('work_order_detail.invoicing.issue_invoice', 'Émettre la Facture')}
                                </button>
                            )}
                            <button 
                                onClick={() => setDocDrawerState(null)}
                                className="px-6 py-2.5 rounded-full font-bold bg-slate-200 text-slate-700 hover:bg-slate-300 transition-colors"
                            >
                                {t('common.close', 'Fermer')}
                            </button>
                        </div>
                    </div>
                    <div className="flex-1 overflow-hidden p-6 relative flex justify-center items-center bg-slate-50 dark:bg-slate-900/50">
                        <div className="w-full h-full max-w-5xl bg-white rounded-2xl shadow-2xl overflow-hidden ring-1 ring-slate-200/50">
                            <iframe 
                                id="drawer-pdf-iframe"
                                src={docDrawerState.url} 
                                className="w-full h-full border-none"
                                title={docDrawerState.type === 'facture' ? 'Facture PDF' : 'Devis PDF'}
                            />
                        </div>
                    </div>
                </div>,
                document.body
            )}

            <ConfirmModal
                isOpen={showSyncConfirm}
                onClose={() => setShowSyncConfirm(false)}
                onConfirm={executeSyncPrices}
                title={t('work_order_detail.sync_prices_title_modal', 'Resynchronisation des Tarifs')}
                message={t('work_order_detail.sync_prices_confirm', 'Êtes-vous sûr de vouloir resynchroniser cette commande avec les tarifs globaux actuels ? Cela modifiera définitivement les prix historiques de la commande.')}
                confirmText={t('common.confirm', 'Confirmer')}
                cancelText={t('common.cancel', 'Annuler')}
                type="danger"
            />

            <ConfirmModal
                isOpen={showDiscountNotifyPrompt}
                onClose={() => setShowDiscountNotifyPrompt(false)}
                onConfirm={async () => {
                    setShowDiscountNotifyPrompt(false);
                    try {
                        const discPct = parseFloat(wo.prices?.discount_pct || 0);
                        const proformaUrl = `${window.location.origin}/public/proforma/${wo.token}`;
                        // Send chat message + email notification
                        await api.post(`/admin/work-orders/${id}/messages`, {
                            message: `Bonjour, l'équipe Davide Chape vous a accordé une remise de ${discPct}% sur votre devis. Veuillez vérifier l'offre actualisée: ${proformaUrl}`,
                            sender: 'admin'
                        });
                        showToast(t('work_order_detail.discount_notify_sent', 'Notification envoyée au client avec succès.'));
                    } catch (e) {
                        console.error('Discount notify error:', e);
                        showToast(t('work_order_detail.discount_notify_error', 'Erreur lors de la notification.'), 'error');
                    }
                }}
                title={t('work_order_detail.discount_notify_title', 'Notifier le client ?')}
                message={t('work_order_detail.discount_notify_msg', 'La remise a été mise à jour. Voulez-vous envoyer un message au client pour l\'informer de la nouvelle offre ?')}
                confirmText={t('work_order_detail.discount_notify_yes', 'Oui, notifier')}
                cancelText={t('work_order_detail.discount_notify_no', 'Non, pas maintenant')}
                type="info"
            />
            
            <ConfirmModal
                isOpen={showDeleteConfirm}
                onClose={() => setShowDeleteConfirm(false)}
                onConfirm={() => {
                    api.put(`/admin/work-orders/${id}`, { status: 'deleted' })
                       .then(() => {
                           prunePlanningCaches(id);
                           if (window.history?.length > 2) {
                               navigate(-1);
                           } else {
                               navigate('/admin/planning');
                           }
                       })
                       .catch((err) => {
                           console.error(err);
                           showToast(t('common.error', 'Erreur'), 'error');
                       })
                }}
                title={t('common.delete', 'Supprimer')}
                message={t('work_order_detail.delete_confirm', 'Êtes-vous sûr de vouloir supprimer ceci définitivement ?')}
                confirmText={t('common.delete', 'Supprimer')}
                cancelText={t('common.cancel', 'Annuler')}
                type="danger"
            />

            <ConfirmModal
                isOpen={showCompleteConfirm}
                onClose={() => setShowCompleteConfirm(false)}
                onConfirm={() => {
                    api.put(`/admin/work-orders/${id}`, { status: 'completed' })
                       .then(() => {
                           setWo(prev => ({ ...prev, status: 'completed' }));
                           showToast(t('work_order_detail.marked_completed', 'Commande marquée comme terminée !'), 'success');
                           setShowCompleteConfirm(false);
                       })
                       .catch((e) => {
                           console.error(e);
                           showToast(t('common.error', 'Erreur'), 'error');
                       })
                }}
                title={t('work_order_detail.mark_completed_btn', 'Marquer comme terminé')}
                message={t('work_order_detail.confirm_complete', 'Êtes-vous sûr de vouloir marquer cette commande comme terminée ?')}
                confirmText={t('common.confirm', 'Confirmer')}
                cancelText={t('common.cancel', 'Annuler')}
            />

            <ConfirmModal
                isOpen={showConvertConfirm}
                onClose={() => setShowConvertConfirm(false)}
                onConfirm={executeConvertToOrder}
                title={t('quotes.convert', 'Transformer')}
                message={t('quotes.confirm_convert', 'Êtes-vous sûr de vouloir transformer ce devis en intervention ?')}
                confirmText={t('quotes.convert', 'Transformer')}
                cancelText={t('common.cancel', 'Annuler')}
            />

            

            {historyModalOpen && createPortal(
                <div className="fixed inset-0 z-[99999] flex items-center justify-center p-4">
                    <div className="absolute inset-0 bg-slate-950/45 backdrop-blur-md" onClick={() => setHistoryModalOpen(false)}></div>
                    <div className="bg-white dark:bg-slate-900 backdrop-blur-3xl saturate-150 rounded-[24px] border-[1.5px] border-slate-300/95 dark:border-slate-600/85 ring-1 ring-slate-900/10 shadow-[0_28px_64px_-12px_rgba(15,23,42,0.38),0_8px_24px_-4px_rgba(15,23,42,0.18),inset_0_1px_0_rgba(255,255,255,0.95)] w-full max-w-lg relative z-10 flex flex-col overflow-hidden max-h-[85vh]">
                        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200/85 bg-[#F2F4F8] dark:bg-slate-800/80">
                            <h3 className="font-black text-slate-900 dark:text-white text-[16px] tracking-tight">{t('work_order_detail.history.title', 'Historique des dates')}</h3>
                            <button onClick={() => setHistoryModalOpen(false)} className="w-8 h-8 rounded-full bg-white hover:bg-slate-100 border border-slate-300/80 flex items-center justify-center text-slate-500 transition-colors shadow-2xs">
                                <X className="w-4 h-4" />
                            </button>
                        </div>
                        <div className="flex-1 overflow-y-auto p-5 space-y-4 bg-slate-50/50 relative">
                            <div className="absolute left-7 top-8 bottom-4 w-0.5 bg-slate-200"></div>
                            {wo?.date_history && wo.date_history.map((hist, idx) => {
                                const isLast = idx === wo.date_history.length - 1;
                                const isConfirmed = hist.action === 'confirmed_by_client';
                                return (
                                    <div key={idx} className={`relative flex gap-4 ${!isLast ? 'opacity-70' : ''}`}>
                                        <div className={`w-5 h-5 rounded-full flex items-center justify-center relative z-10 mt-1 shrink-0 ${isConfirmed ? 'bg-emerald-500 text-white' : 'bg-slate-300 text-slate-600'}`}>
                                            {isConfirmed ? <CheckCircle2 className="w-3 h-3" /> : <CalendarDays className="w-3 h-3" />}
                                        </div>
                                        <div className={`flex-1 p-3.5 rounded-[14px] border ${isLast && isConfirmed ? 'bg-emerald-50 border-emerald-200/80' : 'bg-white border-slate-200/90'}`}>
                                            <p className={`text-xs font-bold uppercase mb-1 ${isConfirmed ? 'text-emerald-700' : 'text-slate-500'}`}>
                                                {isConfirmed 
                                                    ? t('work_order_detail.history.action_confirmed', 'Confirmé par client')
                                                    : t('work_order_detail.history.action_changed', 'Modifié par Admin')}
                                            </p>
                                            <p className="text-sm font-medium text-slate-700">
                                                {isConfirmed ? (
                                                    <span>{hist.client_name}</span>
                                                ) : (
                                                    <span>{t('work_order_detail.history.new_date', 'Nouvelle date:')} {hist.new_date ? new Date(hist.new_date).toLocaleDateString('fr-BE') : t('general.none', 'N/A')}</span>
                                                )}
                                            </p>
                                            <p className="text-[10px] text-slate-400 mt-2">{fmtFull(hist.timestamp)}</p>
                                        </div>
                                    </div>
                                )
                            })}
                        </div>
                    </div>
                </div>,
                document.body
            )}


            
            {/* Unified Send / Resend Quote Modal (Email + WhatsApp PDF) */}
            {showEmailPreview && createPortal(
                <div className="fixed inset-0 z-[100000] flex items-center justify-center p-4 md:p-8">
                    <div className="absolute inset-0 bg-black/50 backdrop-blur-md" onClick={() => !isResendingQuote && setShowEmailPreview(false)}></div>
                    <div className="relative w-full max-w-3xl max-h-[88vh] h-[82vh] bg-white dark:bg-[#1C1C1E] rounded-[24px] border border-black/10 dark:border-white/15 shadow-[0_28px_64px_-12px_rgba(0,0,0,0.42)] flex flex-col overflow-hidden">
                        <div className="flex items-center justify-between px-6 py-4 border-b border-black/8 dark:border-white/10 bg-[#F2F2F4] dark:bg-[#242426]">
                            <div className="flex items-center gap-2.5 min-w-0">
                                <div className="w-8.5 h-8.5 rounded-full bg-[color:var(--tenant-bg)]/12 text-[color:var(--tenant-bg)] border border-[color:var(--tenant-bg)]/25 flex items-center justify-center shrink-0">
                                    <Send className="w-4 h-4" />
                                </div>
                                <div className="min-w-0">
                                    <h3 className="font-black text-[#111113] dark:text-white text-[15.5px] tracking-tight truncate">
                                        {resendIsUpdated
                                            ? t('work_order_detail.resend_updated_title', 'Renvoyer le devis mis à jour')
                                            : t('work_order_detail.send_quote_title', 'Envoyer le devis au client')}
                                    </h3>
                                    <p className="text-[11.5px] font-semibold text-neutral-500 dark:text-neutral-400 truncate">
                                        {wo.client_name}{wo.quote_number ? ` · ${wo.quote_number}` : ''} · {t('work_order_detail.same_link_note', 'Même lien public + PDF régénéré')}
                                    </p>
                                </div>
                            </div>
                            <button
                                type="button"
                                disabled={isResendingQuote}
                                onClick={() => setShowEmailPreview(false)}
                                className="w-8 h-8 rounded-full bg-white dark:bg-[#2C2C2E] hover:bg-neutral-100 dark:hover:bg-[#3A3A3C] border border-black/10 dark:border-white/10 flex items-center justify-center text-neutral-500 dark:text-neutral-300 transition-colors cursor-pointer shrink-0"
                            >
                                <X className="w-4 h-4" />
                            </button>
                        </div>

                        {/* Channel & Update-Notice Controls (Single Row on Desktop) */}
                        <div className="px-5 py-3 border-b border-black/8 dark:border-white/10 bg-white dark:bg-[#1C1C1E] flex flex-wrap sm:flex-nowrap items-center justify-between gap-2">
                            <div className="flex flex-wrap sm:flex-nowrap items-center gap-2 min-w-0">
                                <label className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border text-[12px] font-bold transition-colors select-none min-w-0 whitespace-nowrap ${
                                    !(wo.client_email || wo.client?.email)
                                        ? 'opacity-45 cursor-not-allowed border-black/10 dark:border-white/10 bg-neutral-50 dark:bg-[#242426] text-neutral-400'
                                        : resendSendEmail
                                            ? 'cursor-pointer border-[color:var(--tenant-bg)] bg-[color:var(--tenant-bg)]/10 text-[#111113] dark:text-white'
                                            : 'cursor-pointer border-black/10 dark:border-white/15 bg-white dark:bg-[#242426] text-neutral-600 dark:text-neutral-300'
                                }`}>
                                    <input
                                        type="checkbox"
                                        checked={resendSendEmail}
                                        disabled={!(wo.client_email || wo.client?.email) || isResendingQuote}
                                        onChange={(e) => setResendSendEmail(e.target.checked)}
                                        className="w-3.5 h-3.5 accent-[color:var(--tenant-bg)] rounded shrink-0"
                                    />
                                    <Mail className="w-3.5 h-3.5 shrink-0" />
                                    <span>Email</span>
                                    <span className="text-[11px] font-medium text-neutral-500 dark:text-neutral-400 max-w-[140px] truncate">
                                        {wo.client_email || wo.client?.email || t('common.missing', 'Manquant')}
                                    </span>
                                </label>

                                <label className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border text-[12px] font-bold transition-colors select-none shrink-0 whitespace-nowrap ${
                                    !(wo.client_phone || wo.client?.phone)
                                        ? 'opacity-45 cursor-not-allowed border-black/10 dark:border-white/10 bg-neutral-50 dark:bg-[#242426] text-neutral-400'
                                        : resendSendWhatsapp
                                            ? 'cursor-pointer border-emerald-500 bg-emerald-500/10 text-emerald-900 dark:text-emerald-200'
                                            : 'cursor-pointer border-black/10 dark:border-white/15 bg-white dark:bg-[#242426] text-neutral-600 dark:text-neutral-300'
                                }`}>
                                    <input
                                        type="checkbox"
                                        checked={resendSendWhatsapp}
                                        disabled={!(wo.client_phone || wo.client?.phone) || isResendingQuote}
                                        onChange={(e) => setResendSendWhatsapp(e.target.checked)}
                                        className="w-3.5 h-3.5 accent-emerald-600 rounded shrink-0"
                                    />
                                    <MessageSquare className="w-3.5 h-3.5 shrink-0" />
                                    <span>WhatsApp PDF</span>
                                    <span className="text-[11px] font-medium text-neutral-500 dark:text-neutral-400 tabular-nums">
                                        {wo.client_phone || wo.client?.phone || t('common.missing', 'Manquant')}
                                    </span>
                                </label>
                            </div>

                            <label
                                title={t('work_order_detail.mention_updated_toggle', 'Mentionner « Devis mis à jour »')}
                                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border border-black/10 dark:border-white/15 bg-[#F2F2F4] dark:bg-[#242426] text-[12px] font-bold text-[#111113] dark:text-neutral-200 cursor-pointer select-none shrink-0 whitespace-nowrap sm:ml-auto"
                            >
                                <input
                                    type="checkbox"
                                    checked={resendIsUpdated}
                                    disabled={isResendingQuote}
                                    onChange={(e) => handleToggleResendUpdated(e.target.checked)}
                                    className="w-3.5 h-3.5 accent-[color:var(--tenant-bg)] rounded shrink-0"
                                />
                                <span>{t('work_order_detail.mention_updated_short', 'Devis mis à jour')}</span>
                            </label>
                        </div>

                        <div className="flex-1 overflow-hidden bg-white relative">
                            {emailPreviewLoading && (
                                <div className="absolute inset-0 bg-white/75 flex items-center justify-center z-10">
                                    <Loader2 className="w-6 h-6 animate-spin text-neutral-500" />
                                </div>
                            )}
                            <iframe 
                                className="w-full h-full border-0" 
                                srcDoc={emailPreviewContent} 
                                title="Email Preview"
                            />
                        </div>

                        <div className="px-6 py-4 border-t border-black/8 dark:border-white/10 bg-[#F2F2F4] dark:bg-[#242426] flex flex-wrap items-center justify-between gap-3">
                            <p className="text-[11.5px] font-medium text-neutral-500 dark:text-neutral-400">
                                {resendSendWhatsapp
                                    ? t('work_order_detail.whatsapp_pdf_fresh_hint', 'Un nouveau PDF actualisé sera généré et joint automatiquement.')
                                    : t('work_order_detail.email_only_hint', 'Le client recevra le lien actualisé par e-mail (avec PDF joint).')}
                            </p>
                            <div className="flex items-center gap-2.5 ml-auto">
                                <button
                                    type="button"
                                    disabled={isResendingQuote}
                                    onClick={() => setShowEmailPreview(false)}
                                    className="h-[42px] px-5 bg-white dark:bg-[#2C2C2E] border border-black/12 dark:border-white/15 rounded-[13px] text-[13.5px] font-bold text-[#111113] dark:text-white hover:bg-neutral-50 dark:hover:bg-[#3A3A3C] transition-all active:scale-[0.98] cursor-pointer disabled:opacity-50"
                                >
                                    {t('common.cancel', 'Annuler')}
                                </button>
                                <button
                                    type="button"
                                    disabled={isResendingQuote || (!resendSendEmail && !resendSendWhatsapp)}
                                    onClick={async () => {
                                        if (isResendingQuote) return;
                                        setIsResendingQuote(true);
                                        try {
                                            const res = await api.post(`/admin/work-orders/${id}/resend-quote`, {
                                                send_email: resendSendEmail,
                                                send_whatsapp: resendSendWhatsapp,
                                                is_updated: resendIsUpdated,
                                            });
                                            if (res.data?.work_order) {
                                                setWo(res.data.work_order);
                                            }
                                            setShowEmailPreview(false);
                                            const channelsSent = [
                                                res.data?.email_sent ? 'Email' : null,
                                                res.data?.whatsapp_sent ? 'WhatsApp PDF' : null,
                                            ].filter(Boolean).join(' + ');
                                            showToast(
                                                resendIsUpdated
                                                    ? `${t('work_order_detail.quote_update_sent_toast', 'Modification envoyée au client')} (${channelsSent}) !`
                                                    : `${t('work_order_detail.quote_sent_toast', 'Devis envoyé au client')} (${channelsSent}) !`,
                                                'success'
                                            );
                                        } catch (err) {
                                            showToast(
                                                err?.response?.data?.detail || t('work_order_detail.email_err', 'Erreur lors de l\'envoi au client.'),
                                                'error'
                                            );
                                        } finally {
                                            setIsResendingQuote(false);
                                        }
                                    }}
                                    className="h-[42px] px-5 bg-[color:var(--tenant-bg)] hover:opacity-95 text-[color:var(--tenant-accent-fg,#ffffff)] text-[13.5px] font-extrabold rounded-[13px] shadow-xs transition-all active:scale-[0.98] inline-flex items-center gap-2 cursor-pointer disabled:opacity-50"
                                >
                                    {isResendingQuote ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                                    <span>
                                        {isResendingQuote
                                            ? t('common.sending', 'Envoi...')
                                            : resendIsUpdated
                                                ? t('work_order_detail.send_updated_quote_btn', 'Envoyer la modification')
                                                : t('work_order_detail.send_quote_btn', 'Envoyer le devis')}
                                    </span>
                                </button>
                            </div>
                        </div>
                    </div>
                </div>,
                document.body
            )}

            {/* Attachment Preview Modal */}
            {previewAttachment && createPortal(
                <div className="fixed inset-0 z-[99999] flex items-center justify-center p-4 md:p-8">
                    <div className="absolute inset-0 bg-slate-950/60 backdrop-blur-md" onClick={() => setPreviewAttachment(null)}></div>
                    <div className="relative w-full max-w-5xl max-h-[90vh] bg-white dark:bg-slate-900 backdrop-blur-3xl saturate-150 rounded-[24px] border-[1.5px] border-slate-300/95 dark:border-slate-600/85 ring-1 ring-slate-900/10 shadow-[0_28px_64px_-12px_rgba(15,23,42,0.45)] flex flex-col overflow-hidden">
                        
                        {/* Header */}
                        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200/85 dark:border-slate-800 bg-[#F2F4F8] dark:bg-slate-800/80">
                            <div className="flex items-center gap-3 truncate pr-4">
                                <div className="w-8 h-8 rounded-full bg-blue-100/90 text-blue-600 border border-blue-200/80 flex items-center justify-center shrink-0 shadow-2xs">
                                    <FileText className="w-4 h-4" />
                                </div>
                                <h3 className="font-black text-slate-900 dark:text-white text-[16px] tracking-tight truncate">
                                    {previewAttachment.name || 'Aperçu du fichier'}
                                </h3>
                            </div>
                            
                            <div className="flex items-center gap-2 flex-shrink-0">
                                {!previewAttachment.isInternalUrl && (
                                    <a 
                                        href={getImageUrl(previewAttachment.url)} 
                                        download 
                                        target="_blank" 
                                        rel="noopener noreferrer"
                                        className="px-3.5 py-2 bg-white dark:bg-blue-900/30 text-blue-600 dark:text-blue-400 hover:bg-blue-50 border border-slate-300/80 rounded-[11px] transition-colors flex items-center gap-2 font-bold text-xs shadow-2xs"
                                        title="Télécharger le fichier"
                                    >
                                        <Download className="w-4 h-4" />
                                        <span className="hidden sm:inline">Télécharger</span>
                                    </a>
                                )}
                                <button
                                    onClick={() => setPreviewAttachment(null)}
                                    className="w-8 h-8 rounded-full bg-white hover:bg-slate-100 border border-slate-300/80 text-slate-500 flex items-center justify-center transition-colors shadow-2xs"
                                >
                                    <X className="w-4 h-4" />
                                </button>
                            </div>
                        </div>

                        {/* Content Area */}
                        <div className="flex-1 overflow-auto flex items-center justify-center bg-slate-100 dark:bg-black/50 p-4">
                            {previewAttachment.isImage ? (
                                <img 
                                    src={getImageUrl(previewAttachment.url)} 
                                    alt={previewAttachment.name} 
                                    className="max-w-full max-h-[70vh] object-contain rounded shadow-sm"
                                />
                            ) : previewAttachment.isPdf ? (
                                <iframe
                                    src={previewAttachment.isInternalUrl ? previewAttachment.url : getImageUrl(previewAttachment.url)}
                                    title="PDF Preview"
                                    className="w-full h-[70vh] rounded shadow-sm bg-white"
                                />
                            ) : (
                                <div className="text-center p-8 text-slate-500">
                                    Format nesuportat pentru previzualizare directă.
                                </div>
                            )}
                        </div>
                    </div>
                </div>,
                document.body
            )}

            <PricingAuditModal
                isOpen={auditModalOpen}
                onClose={() => setAuditModalOpen(false)}
                wo={wo}
                pricingSettings={pricingSettings}
                activePrices={wo.prices || {}}
                totals={{
                    total_gross: totalGross,
                    total_net: autoNet
                }}
            />

            {/* Client Reminder & Confirmation Request Modal — Apple HIG Sheet / Alert */}
            {showReminderModal && createPortal(
                <div className="fixed inset-0 z-[99999] flex items-center justify-center bg-slate-950/45 backdrop-blur-md p-4 animate-in fade-in duration-200" onClick={() => !sendingReminder && setShowReminderModal(false)}>
                    <div className="w-full max-w-[440px] rounded-[24px] bg-[#F2F4F8] dark:bg-slate-900 text-slate-900 dark:text-white backdrop-blur-3xl saturate-150 border-[1.5px] border-slate-300/95 dark:border-slate-600/85 ring-1 ring-slate-900/10 dark:ring-white/10 shadow-[0_28px_64px_-12px_rgba(15,23,42,0.38),0_8px_24px_-4px_rgba(15,23,42,0.18),inset_0_1px_0_rgba(255,255,255,0.95)] p-3.5 overflow-hidden animate-in zoom-in-95 duration-200" onClick={e => e.stopPropagation()}>
                        <div className="rounded-[16px] bg-white dark:bg-slate-800/90 border border-slate-200/90 dark:border-slate-700/85 shadow-[0_1px_2px_rgba(15,23,42,0.05)] p-5">
                            <div className="w-12 h-12 rounded-full bg-emerald-500/15 dark:bg-emerald-500/20 border border-emerald-500/25 flex items-center justify-center mx-auto mb-3 text-emerald-600 dark:text-emerald-400">
                                <svg className="w-6 h-6 fill-current" viewBox="0 0 24 24">
                                    <path d="M12.031 6.172c-3.181 0-5.767 2.586-5.768 5.766-.001 1.298.38 2.27 1.019 3.287l-.582 2.128 2.182-.573c.978.58 1.911.928 3.145.929 3.178 0 5.767-2.587 5.768-5.766.001-3.187-2.575-5.77-5.764-5.771zm3.392 8.244c-.144.405-.837.774-1.17.824-.299.045-.677.063-1.092-.069-.252-.08-.575-.187-.988-.365-1.739-.751-2.874-2.502-2.961-2.617-.087-.116-.708-.94-.708-1.793s.448-1.273.607-1.446c.159-.173.346-.217.462-.217l.332.006c.106.005.249-.04.39.298.144.347.491 1.2.534 1.287.043.087.072.188.014.304-.058.116-.087.188-.173.289l-.26.304c-.087.086-.177.18-.076.354.101.174.449.741.964 1.201.662.591 1.221.774 1.394.86s.274.072.376-.043c.101-.116.433-.506.549-.68.116-.173.231-.145.39-.087s1.011.477 1.184.564.289.13.332.202c.045.072.045.419-.1.824zm-3.423-14.416c-6.627 0-12 5.373-12 12 0 2.126.556 4.122 1.532 5.854l-1.532 5.596 5.736-1.505c1.694.922 3.633 1.447 5.698 1.447 6.627 0 12-5.373 12-12 0-6.627-5.373-12-12-12z"/>
                                </svg>
                            </div>
                            <h3 className="text-[17px] font-bold tracking-tight text-slate-900 dark:text-white text-center">
                                {t('planning.reminder_modal_title', 'Rappel Client & Demande de Confirmation')}
                            </h3>
                            <p className="text-[12.5px] font-semibold text-slate-500 dark:text-slate-400 text-center mt-0.5 truncate">
                                {(wo.client_name && wo.client_name !== 'None') ? wo.client_name : wo.title}
                                {wo.quote_number ? ` • ${wo.quote_number}` : ''}
                            </p>

                            <div className="flex flex-wrap items-center justify-center gap-1.5 mt-3">
                                {wo.client_phone ? (
                                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 border border-emerald-500/25 tabular-nums">
                                        WhatsApp: {wo.client_phone}
                                    </span>
                                ) : (
                                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-amber-500/15 text-amber-800 dark:text-amber-300 border border-amber-500/25">
                                        {t('planning.no_phone_on_order', 'Sans téléphone WhatsApp')}
                                    </span>
                                )}
                                {wo.client_email && (
                                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-sky-500/15 text-sky-800 dark:text-sky-300 border border-sky-500/25 truncate max-w-[210px]">
                                        {wo.client_email}
                                    </span>
                                )}
                            </div>

                            {/* Quick 1-Tap Live Track Bar (today's unarrived orders without active issue) */}
                            {isLiveTrackEligibleToday && !reminderIssueType && (
                                <div className="mt-3 p-2.5 rounded-[14px] bg-sky-500/10 dark:bg-sky-500/15 border border-sky-500/25 flex flex-col gap-2">
                                    <div className="flex items-center justify-between gap-2">
                                        <span className="inline-flex items-center gap-1.5 text-[11.5px] font-extrabold text-sky-900 dark:text-sky-200 tracking-tight min-w-0">
                                            <MapPin className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400 shrink-0" />
                                            <span className="truncate">{t('planning.quick_live_link_title', 'Lien Live Client (suivi camion)')}</span>
                                        </span>
                                        <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-white/85 dark:bg-slate-800 text-sky-700 dark:text-sky-300 border border-sky-200/80 dark:border-sky-700/60 uppercase shrink-0">
                                            {reminderLang.toUpperCase()}
                                        </span>
                                    </div>
                                    <div className="grid grid-cols-2 gap-1.5">
                                        <button
                                            type="button"
                                            onClick={async () => {
                                                await copyTextFallback(getLiveTrackUrl(wo, reminderLang))
                                                setCopiedLiveTrack(true)
                                                setTimeout(() => setCopiedLiveTrack(false), 2200)
                                                showToast(t('planning.live_link_copied', 'Lien live copié !'), 'success')
                                            }}
                                            className={`h-9 px-2.5 rounded-[10px] text-[12px] font-bold transition-all flex items-center justify-center gap-1.5 cursor-pointer border ${
                                                copiedLiveTrack
                                                    ? 'bg-emerald-600 text-white border-emerald-700 shadow-2xs'
                                                    : 'bg-white dark:bg-slate-800 hover:bg-sky-50 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100 border-slate-200/90 dark:border-slate-700 shadow-2xs'
                                            }`}
                                        >
                                            {copiedLiveTrack ? <Check className="w-3.5 h-3.5 stroke-[2.6] shrink-0" /> : <Copy className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400 shrink-0" />}
                                            <span className="truncate">
                                                {copiedLiveTrack
                                                    ? t('planning.live_link_copied_short', 'Copié !')
                                                    : t('planning.copy_live_link', 'Copier le lien')}
                                            </span>
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => handleShareLiveTrackFromModal(reminderLang)}
                                            className="h-9 px-2.5 rounded-[10px] text-[12px] font-bold transition-all flex items-center justify-center gap-1.5 cursor-pointer bg-emerald-600 hover:bg-emerald-700 text-white border border-emerald-700 shadow-2xs"
                                        >
                                            <Share2 className="w-3.5 h-3.5 shrink-0" />
                                            <span className="truncate">{t('planning.share_live_whatsapp', 'Partager / WhatsApp')}</span>
                                        </button>
                                    </div>
                                </div>
                            )}

                            {/* Live Status Banner + Manual Confirmation Toggle */}
                            <div className={`mt-3.5 p-2.5 rounded-[12px] border flex flex-col gap-1.5 ${
                                reminderIssueType
                                    ? 'bg-rose-500/15 border-rose-500/35 text-rose-900 dark:text-rose-200'
                                    : isReminderConfirmed
                                        ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-900 dark:text-emerald-200'
                                        : isReminderSent
                                            ? 'bg-sky-500/15 border-sky-500/30 text-sky-900 dark:text-sky-200'
                                            : 'bg-slate-100 dark:bg-slate-900/70 border-slate-200/90 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                            }`}>
                                <div className="flex items-center justify-between gap-2">
                                    <div className="flex items-center gap-2 min-w-0">
                                        {reminderIssueType ? (
                                            <AlertTriangle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 stroke-[2.6]" />
                                        ) : isReminderConfirmed ? (
                                            <CheckCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 stroke-[2.6]" />
                                        ) : isReminderSent ? (
                                            <Send className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" />
                                        ) : (
                                            <Clock className="w-4 h-4 text-slate-400 shrink-0" />
                                        )}
                                        <span className="text-[11.5px] font-bold leading-snug">
                                            {reminderIssueType === 'cancel'
                                                ? t('planning.status_cancel_banner', "Le client demande l'ANNULATION du chantier !")
                                                : reminderIssueType === 'reschedule'
                                                    ? `${t('planning.status_reschedule_banner', 'Le client demande un REPORT')}${reminderRequestedDate ? ` → ${reminderRequestedDate}` : ''}`
                                                    : isReminderConfirmed
                                                        ? t('planning.status_confirmed_banner', 'Confirmé par le client ✓✓')
                                                        : isReminderSent
                                                            ? t('planning.status_sent_banner', 'Rappel envoyé — en attente de confirmation')
                                                            : t('planning.status_not_sent_banner', 'Rappel non envoyé')}
                                        </span>
                                    </div>
                                    {!reminderIssueType && (
                                        <button
                                            type="button"
                                            disabled={togglingConfirm}
                                            onClick={() => handleToggleReminderConfirm(!isReminderConfirmed)}
                                            className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-all shrink-0 cursor-pointer border ${
                                                isReminderConfirmed
                                                    ? 'bg-white/90 hover:bg-rose-50 text-slate-700 hover:text-rose-600 border-slate-300/80'
                                                    : 'bg-emerald-600 hover:bg-emerald-700 text-white border-emerald-700 shadow-2xs'
                                            }`}
                                        >
                                            {isReminderConfirmed
                                                ? t('planning.unmark_confirmed_btn', 'Annuler')
                                                : t('planning.mark_confirmed_btn', '✓✓ Marquer confirmé')}
                                        </button>
                                    )}
                                </div>
                                {reminderIssueType && reminderIssueMessage && (
                                    <div className="text-[11px] font-semibold text-rose-800 dark:text-rose-300 bg-white/70 dark:bg-slate-900/60 px-2.5 py-1.5 rounded-lg border border-rose-500/20">
                                        💬 "{reminderIssueMessage}"
                                    </div>
                                )}
                                {reminderIssueType === 'cancel' && (
                                    <div className="flex items-center justify-end pt-1">
                                        <button
                                            type="button"
                                            disabled={reschedulingFromGuard}
                                            onClick={async () => {
                                                setReschedulingFromGuard(true)
                                                try {
                                                    const res = await api.put(`/admin/work-orders/${wo.id}`, { status: 'cancelled' })
                                                    setWo(prev => prev ? { ...prev, ...(res?.data || {}), status: 'cancelled' } : prev)
                                                    setShowReminderModal(false)
                                                    showToast(t('planning.cancel_order_success', 'Chantier annulé.'), 'success')
                                                } catch (err) {
                                                    showToast(err?.response?.data?.detail || t('common.error', 'Erreur'), 'error')
                                                } finally {
                                                    setReschedulingFromGuard(false)
                                                }
                                            }}
                                            className="h-9 px-3.5 rounded-lg bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white text-[12px] font-extrabold inline-flex items-center gap-1.5 shadow-2xs transition-all cursor-pointer whitespace-nowrap"
                                        >
                                            {reschedulingFromGuard ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <X className="w-3.5 h-3.5 shrink-0" />}
                                            <span>{t('planning.cancel_order_btn', 'Annuler le chantier')}</span>
                                        </button>
                                    </div>
                                )}
                                {reminderIssueType === 'reschedule' && (
                                    <div className="flex items-center gap-1.5 pt-1">
                                        <input
                                            type="date"
                                            value={quickRescheduleDate}
                                            onChange={(e) => setQuickRescheduleDate(e.target.value)}
                                            disabled={reschedulingFromGuard}
                                            className="flex-1 min-w-0 h-9 px-2.5 rounded-lg bg-white dark:bg-slate-900 border border-rose-300/90 dark:border-rose-700/70 text-[13px] font-bold text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-[color:var(--tenant-bg)]/40 tabular-nums"
                                        />
                                        <button
                                            type="button"
                                            disabled={reschedulingFromGuard || !quickRescheduleDate}
                                            onClick={() => handleRescheduleFromGuard(quickRescheduleDate)}
                                            className="h-9 px-3 rounded-lg bg-[color:var(--tenant-bg)] hover:brightness-95 disabled:opacity-50 text-[color:var(--tenant-accent-fg,#ffffff)] text-[12px] font-extrabold inline-flex items-center gap-1.5 shadow-2xs transition-all cursor-pointer whitespace-nowrap shrink-0"
                                        >
                                            {reschedulingFromGuard ? (
                                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                            ) : (
                                                <Calendar className="w-3.5 h-3.5 shrink-0" />
                                            )}
                                            <span>{t('planning.date_mismatch_move_btn', 'Reprogrammer')}</span>
                                        </button>
                                    </div>
                                )}
                            </div>

                            {/* Mode Switcher: ONLY show Live Truck tab when job is scheduled TODAY without active issue */}
                            {isLiveTrackEligibleToday && !reminderIssueType && (
                                <div className="grid grid-cols-2 gap-1 p-1 mt-3.5 rounded-[12px] bg-slate-100 dark:bg-slate-900 border border-slate-200/90 dark:border-slate-700">
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setReminderMode('reminder');
                                            setReminderText(buildReminderMessage(wo, reminderLang));
                                        }}
                                        className={`h-8 px-2.5 rounded-[9px] text-[11.5px] font-bold transition-all cursor-pointer flex items-center justify-center gap-1.5 ${
                                            reminderMode === 'reminder'
                                                ? 'bg-white dark:bg-slate-800 text-slate-950 dark:text-white shadow-2xs'
                                                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                                        }`}
                                    >
                                        <MessageSquare className="w-3.5 h-3.5 shrink-0" />
                                        <span className="truncate">{t('planning.whatsapp_mode_reminder', 'Rappel & Confirmation')}</span>
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setReminderMode('live_track');
                                            setReminderText(buildLiveTrackMessage(wo, reminderLang));
                                        }}
                                        className={`h-8 px-2.5 rounded-[9px] text-[11.5px] font-bold transition-all cursor-pointer flex items-center justify-center gap-1.5 ${
                                            reminderMode === 'live_track'
                                                ? 'bg-white dark:bg-slate-800 text-sky-700 dark:text-sky-300 shadow-2xs'
                                                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                                        }`}
                                    >
                                        <Truck className="w-3.5 h-3.5 shrink-0" />
                                        <span className="truncate">{t('planning.whatsapp_mode_live_track', 'Position Live (Uber)')}</span>
                                    </button>
                                </div>
                            )}

                            {reminderMode === 'live_track' && (
                                <div className="mt-2.5 px-2.5 py-2 rounded-[10px] bg-sky-500/10 border border-sky-500/25 flex items-center justify-between gap-2">
                                    <span className="text-[11px] font-semibold text-sky-900 dark:text-sky-200 leading-snug">
                                        {t('planning.live_track_temp_hint', "Page dédiée sans prix — valable uniquement le jour du chantier jusqu'à l'arrivée du camion.")}
                                    </span>
                                    <button
                                        type="button"
                                        onClick={() => {
                                            const url = getLiveTrackUrl(wo, reminderLang);
                                            navigator.clipboard?.writeText(url);
                                            showToast(t('planning.live_link_copied', 'Lien live copié !'), 'success');
                                        }}
                                        className="px-2 py-1 rounded-lg bg-white dark:bg-slate-800 hover:bg-sky-50 border border-sky-300/80 dark:border-sky-600/60 text-sky-700 dark:text-sky-300 text-[10.5px] font-bold inline-flex items-center gap-1 shrink-0 cursor-pointer"
                                    >
                                        <Copy className="w-3 h-3" />
                                        <span>{t('planning.copy_live_link', 'Copier le lien')}</span>
                                    </button>
                                </div>
                            )}

                            <div className="flex items-center justify-between mt-3.5 mb-2">
                                <span className="text-[11.5px] font-bold text-slate-600 dark:text-slate-300 uppercase tracking-wider">
                                    {t('planning.reminder_language', 'Langue du message')}
                                </span>
                                <div className="inline-flex items-center gap-0.5 bg-slate-100 dark:bg-slate-900 p-0.5 rounded-full border border-slate-200/90 dark:border-slate-700">
                                    {[
                                        { code: 'fr', label: 'FR' },
                                        { code: 'nl', label: 'NL' },
                                        { code: 'en', label: 'EN' }
                                    ].map(l => (
                                        <button
                                            key={l.code}
                                            type="button"
                                            onClick={() => {
                                                setReminderLang(l.code);
                                                setReminderText(
                                                    reminderMode === 'live_track'
                                                        ? buildLiveTrackMessage(wo, l.code)
                                                        : buildReminderMessage(wo, l.code)
                                                );
                                            }}
                                            className={`min-w-[44px] h-6 px-2.5 rounded-full text-[11px] font-bold transition-all cursor-pointer ${
                                                reminderLang === l.code
                                                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-2xs'
                                                    : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-white'
                                            }`}
                                        >
                                            {l.label}
                                        </button>
                                    ))}
                                </div>
                            </div>

                            <textarea
                                rows={6}
                                value={reminderText}
                                onChange={(e) => setReminderText(e.target.value)}
                                className="w-full p-3 rounded-[12px] bg-slate-50 dark:bg-slate-950 border border-slate-300/90 dark:border-slate-700 text-[12.5px] font-medium text-slate-800 dark:text-slate-100 leading-relaxed outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-500 resize-none"
                            />
                        </div>

                        <div className="flex items-center gap-2.5 mt-3">
                            <button
                                type="button"
                                disabled={sendingReminder}
                                onClick={() => setShowReminderModal(false)}
                                className="flex-1 h-10 px-4 bg-white hover:bg-slate-100 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-300/90 dark:border-slate-600/80 rounded-[14px] text-[13.5px] font-semibold transition-all cursor-pointer"
                            >
                                {t('common.cancel', 'Annuler')}
                            </button>
                            <button
                                type="button"
                                disabled={sendingReminder || !reminderText.trim() || (!wo.client_phone && !wo.client_email)}
                                onClick={handleSendReminder}
                                className="flex-[1.35] h-10 px-4 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded-[14px] text-[13.5px] font-semibold shadow-sm shadow-emerald-600/20 transition-all flex items-center justify-center gap-2 cursor-pointer"
                            >
                                {sendingReminder ? (
                                    <Loader2 className="w-4 h-4 animate-spin" />
                                ) : (
                                    <>
                                        {reminderMode === 'live_track' ? <Truck className="w-4 h-4" /> : <Send className="w-3.5 h-3.5" />}
                                        <span>
                                            {reminderMode === 'live_track'
                                                ? t('planning.send_live_track_btn', 'Envoyer le suivi live')
                                                : t('planning.send_reminder_btn', 'Envoyer le rappel')}
                                        </span>
                                    </>
                                )}
                            </button>
                        </div>
                    </div>
                </div>,
                document.body
            )}

            <DateMismatchGuardModal
                open={Boolean(dateMismatchGuard)}
                wo={wo}
                mismatch={dateMismatchGuard}
                busy={sendingReminder || reschedulingFromGuard}
                onCancel={() => setDateMismatchGuard(null)}
                onSendAnyway={async () => {
                    setDateMismatchGuard(null)
                    await executeSendReminder()
                }}
                onReschedule={handleRescheduleFromGuard}
            />

        </div>
    );
    
    if (isEmbedded) {
        return createPortal(
            <div className="fixed inset-0 z-[99999] bg-slate-50 dark:bg-slate-950 overflow-y-auto w-full h-full">
                {pageContent}
            </div>,
            document.body
        )
    }
    return pageContent;
}