import React, { useState, useEffect, useRef, useCallback } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import {
    Sparkles,
    Mic,
    Square,
    Send,
    ImagePlus,
    MapPin,
    CalendarDays,
    Clock,
    CloudSun,
    FileText,
    Truck,
    Users,
    Plus,
    Trash2,
    Check,
    X,
    ExternalLink,
    Mail,
    MessageCircle,
    Loader2,
    Phone,
    Reply,
    Copy,
    PanelLeft,
    Pencil,
    Search,
    Volume2,
    VolumeX,
    User,
    Download,
    Eye,
    Smartphone,
    Maximize2,
    Minimize2,
    Paperclip,
    Car,
    Keyboard,
    ChevronLeft,
    CheckCircle2,
    AlertTriangle,
    BarChart3,
    Ruler,
    HardHat,
    ClipboardList,
    Snowflake,
    CloudRain,
    Sun,
    Cloud,
    Euro,
    Navigation,
    Radio,
    Package,
    ArrowRight,
    ArrowUp,
    ArrowDown,
    ListOrdered,
} from 'lucide-react'
import api from '../../lib/api'
import { useUIStore } from '../../store/uiStore'
import { useTenantStore } from '../../store/tenantStore'
import { useAdminStore } from '../../store/adminStore'

const ACTION_ICONS = {
    'external-link': ExternalLink,
    clock: Clock,
    calendar: CalendarDays,
    truck: Truck,
    x: X,
    send: Send,
    message: MessageCircle,
    mail: Mail,
    check: Check,
    file: FileText,
    'list-ordered': ListOrdered,
}

function formatDuration(sec) {
    const m = Math.floor(sec / 60)
    const s = sec % 60
    return `${m}:${String(s).padStart(2, '0')}`
}

function getInitials(name) {
    const parts = String(name || 'A').trim().split(/\s+/).filter(Boolean)
    if (parts.length >= 2) return `${parts[0][0]}${parts[1][0]}`.toUpperCase()
    return String(parts[0] || 'A').slice(0, 2).toUpperCase()
}

function formatFileSize(bytes) {
    const n = Number(bytes || 0)
    if (!n || n <= 0) return ''
    if (n < 1024) return `${n} B`
    if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`
    return `${(n / (1024 * 1024)).toFixed(1)} MB`
}

// Authenticated inline image preview (WhatsApp-style) cached per attachment id
const _ATTACHMENT_BLOB_CACHE = new Map()

function AssistantInlineImage({ attachment, localUrl, onZoom, compact = false }) {
    const [srcUrl, setSrcUrl] = useState(
        localUrl || (attachment?.id ? _ATTACHMENT_BLOB_CACHE.get(attachment.id) || '' : '')
    )
    const [loading, setLoading] = useState(!srcUrl && Boolean(attachment?.id))

    useEffect(() => {
        if (localUrl) {
            setSrcUrl(localUrl)
            setLoading(false)
            return
        }
        const aid = attachment?.id
        if (!aid) return
        if (_ATTACHMENT_BLOB_CACHE.has(aid)) {
            setSrcUrl(_ATTACHMENT_BLOB_CACHE.get(aid))
            setLoading(false)
            return
        }
        let cancelled = false
        setLoading(true)
        api.get(`/admin/assistant/attachments/${aid}`, { responseType: 'blob', timeout: 20000 })
            .then((res) => {
                if (cancelled || !res?.data) return
                const u = URL.createObjectURL(res.data)
                _ATTACHMENT_BLOB_CACHE.set(aid, u)
                setSrcUrl(u)
            })
            .catch(() => {})
            .finally(() => {
                if (!cancelled) setLoading(false)
            })
        return () => {
            cancelled = true
        }
    }, [attachment?.id, localUrl])

    if (loading) {
        return (
            <div className={`${compact ? 'w-full h-28 sm:h-32' : 'w-52 h-36 mb-1.5'} rounded-xl bg-black/15 flex items-center justify-center`}>
                <Loader2 className="w-5 h-5 animate-spin opacity-80" />
            </div>
        )
    }
    if (!srcUrl) return null

    return (
        <button
            type="button"
            onClick={() => onZoom?.({ url: srcUrl, filename: attachment?.filename || 'photo.jpg' })}
            className={`no-pill block rounded-xl overflow-hidden border border-black/15 dark:border-white/15 bg-black/5 dark:bg-black/25 cursor-zoom-in hover:opacity-95 transition-opacity ${
                compact ? 'w-full h-28 sm:h-32' : 'mb-1.5 max-w-[280px] sm:max-w-[320px]'
            }`}
        >
            <img
                src={srcUrl}
                alt={attachment?.filename || 'Photo'}
                className={compact ? 'w-full h-full object-contain block' : 'w-auto max-w-full max-h-[360px] object-contain block'}
            />
        </button>
    )
}

function cleanTextForBrowserSpeech(text) {
    return String(text || '')
        .replace(/https?:\/\/\S+/g, '')
        .replace(/[*_`]/g, ' ')
        .replace(/[^\p{L}\p{N}\s.,:;!?%€+\-/()]/gu, ' ')
        .replace(/\bDEV\d{4}-0*(\d+)\b/gi, 'devizul $1')
        .replace(/m²|m2/gi, ' metri pătrați')
        .replace(/€\s*HT\b/gi, ' euro fără TVA')
        .replace(/€\s*TTC\b/gi, ' euro cu TVA')
        .replace(/€/g, ' euro')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 650)
}

function formatMsgTime(iso) {
    if (!iso) return ''
    try {
        return new Date(iso).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })
    } catch {
        return ''
    }
}

function formatThreadDate(iso, lang = 'fr') {
    if (!iso) return ''
    try {
        const d = new Date(iso)
        const now = new Date()
        const sameDay =
            d.getFullYear() === now.getFullYear() &&
            d.getMonth() === now.getMonth() &&
            d.getDate() === now.getDate()
        if (sameDay) {
            return d.toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' })
        }
        return d.toLocaleDateString(lang, { day: '2-digit', month: 'short' })
    } catch {
        return ''
    }
}

const CHAT_EMOJI_ICON_MAP = {
    '✅': { Icon: CheckCircle2, cls: 'text-emerald-600 dark:text-emerald-400' },
    '☑️': { Icon: CheckCircle2, cls: 'text-emerald-600 dark:text-emerald-400' },
    '❌': { Icon: X, cls: 'text-rose-600 dark:text-rose-400' },
    '⛔': { Icon: X, cls: 'text-rose-600 dark:text-rose-400' },
    '🚫': { Icon: X, cls: 'text-rose-600 dark:text-rose-400' },
    '⚠️': { Icon: AlertTriangle, cls: 'text-amber-500' },
    '⚠': { Icon: AlertTriangle, cls: 'text-amber-500' },
    '🟢': { dot: 'bg-emerald-500' },
    '🔴': { dot: 'bg-rose-500' },
    '🟡': { dot: 'bg-amber-400' },
    '🟠': { dot: 'bg-amber-500' },
    '👷‍♂️': { Icon: HardHat, cls: 'text-[color:var(--tenant-bg)]' },
    '👷‍♀️': { Icon: HardHat, cls: 'text-[color:var(--tenant-bg)]' },
    '👷': { Icon: HardHat, cls: 'text-[color:var(--tenant-bg)]' },
    '📊': { Icon: BarChart3, cls: 'text-[color:var(--tenant-bg)]' },
    '📈': { Icon: BarChart3, cls: 'text-[color:var(--tenant-bg)]' },
    '📐': { Icon: Ruler, cls: 'text-[#636366] dark:text-[#AEAEB2]' },
    '📏': { Icon: Ruler, cls: 'text-[#636366] dark:text-[#AEAEB2]' },
    '📋': { Icon: ClipboardList, cls: 'text-[color:var(--tenant-bg)]' },
    '📝': { Icon: ClipboardList, cls: 'text-[color:var(--tenant-bg)]' },
    '📅': { Icon: CalendarDays, cls: 'text-[color:var(--tenant-bg)]' },
    '📆': { Icon: CalendarDays, cls: 'text-[color:var(--tenant-bg)]' },
    '🗓️': { Icon: CalendarDays, cls: 'text-[color:var(--tenant-bg)]' },
    '🗓': { Icon: CalendarDays, cls: 'text-[color:var(--tenant-bg)]' },
    '📄': { Icon: FileText, cls: 'text-[color:var(--tenant-bg)]' },
    '📑': { Icon: FileText, cls: 'text-[color:var(--tenant-bg)]' },
    '🧾': { Icon: FileText, cls: 'text-[color:var(--tenant-bg)]' },
    '💬': { Icon: MessageCircle, cls: 'text-[color:var(--tenant-bg)]' },
    '📩': { Icon: MessageCircle, cls: 'text-[color:var(--tenant-bg)]' },
    '🚛': { Icon: Truck, cls: 'text-[color:var(--tenant-bg)]' },
    '🚚': { Icon: Truck, cls: 'text-[color:var(--tenant-bg)]' },
    '🚗': { Icon: Car, cls: 'text-[color:var(--tenant-bg)]' },
    '❄️': { Icon: Snowflake, cls: 'text-sky-500' },
    '❄': { Icon: Snowflake, cls: 'text-sky-500' },
    '🥶': { Icon: Snowflake, cls: 'text-sky-500' },
    '🌧️': { Icon: CloudRain, cls: 'text-sky-500' },
    '🌧': { Icon: CloudRain, cls: 'text-sky-500' },
    '🌦️': { Icon: CloudRain, cls: 'text-sky-500' },
    '🌦': { Icon: CloudRain, cls: 'text-sky-500' },
    '⛈️': { Icon: CloudRain, cls: 'text-sky-500' },
    '⛈': { Icon: CloudRain, cls: 'text-sky-500' },
    '☀️': { Icon: Sun, cls: 'text-amber-500' },
    '☀': { Icon: Sun, cls: 'text-amber-500' },
    '⛅': { Icon: CloudSun, cls: 'text-amber-500' },
    '🌤️': { Icon: CloudSun, cls: 'text-amber-500' },
    '🌤': { Icon: CloudSun, cls: 'text-amber-500' },
    '☁️': { Icon: Cloud, cls: 'text-[#8E8E93]' },
    '☁': { Icon: Cloud, cls: 'text-[#8E8E93]' },
    '🌫️': { Icon: Cloud, cls: 'text-[#8E8E93]' },
    '🌫': { Icon: Cloud, cls: 'text-[#8E8E93]' },
    '🗺️': { Icon: Navigation, cls: 'text-[color:var(--tenant-bg)]' },
    '🗺': { Icon: Navigation, cls: 'text-[color:var(--tenant-bg)]' },
    '🧭': { Icon: Navigation, cls: 'text-[color:var(--tenant-bg)]' },
    '📍': { Icon: MapPin, cls: 'text-rose-500' },
    '📌': { Icon: MapPin, cls: 'text-rose-500' },
    '💶': { Icon: Euro, cls: 'text-emerald-600 dark:text-emerald-400' },
    '💰': { Icon: Euro, cls: 'text-emerald-600 dark:text-emerald-400' },
    '💵': { Icon: Euro, cls: 'text-emerald-600 dark:text-emerald-400' },
    '🪨': { Icon: Package, cls: 'text-[#636366] dark:text-[#AEAEB2]' },
    '📦': { Icon: Package, cls: 'text-[#636366] dark:text-[#AEAEB2]' },
    '🧱': { Icon: Package, cls: 'text-[#636366] dark:text-[#AEAEB2]' },
    '📞': { Icon: Phone, cls: 'text-[color:var(--tenant-bg)]' },
    '☎️': { Icon: Phone, cls: 'text-[color:var(--tenant-bg)]' },
    '☎': { Icon: Phone, cls: 'text-[color:var(--tenant-bg)]' },
    '📱': { Icon: Smartphone, cls: 'text-[color:var(--tenant-bg)]' },
    '📧': { Icon: Mail, cls: 'text-[color:var(--tenant-bg)]' },
    '✉️': { Icon: Mail, cls: 'text-[color:var(--tenant-bg)]' },
    '✉': { Icon: Mail, cls: 'text-[color:var(--tenant-bg)]' },
    '👉': { Icon: ArrowRight, cls: 'text-[color:var(--tenant-bg)]' },
    '➡️': { Icon: ArrowRight, cls: 'text-[color:var(--tenant-bg)]' },
    '➡': { Icon: ArrowRight, cls: 'text-[color:var(--tenant-bg)]' },
    '✨': { Icon: Sparkles, cls: 'text-[color:var(--tenant-bg)]' },
    '⭐': { Icon: Sparkles, cls: 'text-amber-500' },
    '🌟': { Icon: Sparkles, cls: 'text-amber-500' },
    '⏰': { Icon: Clock, cls: 'text-[#636366] dark:text-[#AEAEB2]' },
    '⏱️': { Icon: Clock, cls: 'text-[#636366] dark:text-[#AEAEB2]' },
    '🕒': { Icon: Clock, cls: 'text-[#636366] dark:text-[#AEAEB2]' },
    '👤': { Icon: User, cls: 'text-[#636366] dark:text-[#AEAEB2]' },
    '👥': { Icon: Users, cls: 'text-[#636366] dark:text-[#AEAEB2]' },
}

const CHAT_EMOJI_KEYS_SORTED = Object.keys(CHAT_EMOJI_ICON_MAP).sort((a, b) => b.length - a.length)
const CHAT_EMOJI_MATCH_RE = new RegExp(
    `(${CHAT_EMOJI_KEYS_SORTED.map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')}|[\\p{Extended_Pictographic}\\uFE0F\\u200D]+)`,
    'gu'
)

function stripAllEmojis(str) {
    return String(str || '')
        .replace(/[\p{Extended_Pictographic}\uFE0F\u200D]+/gu, '')
        .replace(/\s{2,}/g, ' ')
        .trim()
}

function renderTextWithLucideIcons(str, keyPrefix) {
    if (!str) return null
    const out = []
    let last = 0
    let idx = 0
    CHAT_EMOJI_MATCH_RE.lastIndex = 0
    let m
    while ((m = CHAT_EMOJI_MATCH_RE.exec(str)) !== null) {
        if (m.index > last) {
            out.push(str.slice(last, m.index))
        }
        const raw = m[0]
        const spec = CHAT_EMOJI_ICON_MAP[raw]
        if (spec?.Icon) {
            const IconComp = spec.Icon
            out.push(
                <IconComp
                    key={`${keyPrefix}-ic-${idx++}`}
                    className={`inline-block w-[15px] h-[15px] align-[-2.5px] mr-0.5 shrink-0 ${spec.cls}`}
                    strokeWidth={2.1}
                    aria-hidden="true"
                />
            )
        } else if (spec?.dot) {
            out.push(
                <span
                    key={`${keyPrefix}-dt-${idx++}`}
                    className={`inline-block w-2.5 h-2.5 rounded-full align-middle mr-1 shrink-0 ${spec.dot}`}
                    aria-hidden="true"
                />
            )
        }
        // Unmapped emojis (e.g. 👋, 🎉, etc.) are cleanly omitted so ZERO cartoonish emojis appear
        last = m.index + raw.length
    }
    if (last < str.length) {
        out.push(str.slice(last))
    }
    return out.length === 1 && typeof out[0] === 'string' ? out[0] : out
}

function RichAssistantText({ text, onOpenInternal, openQuoteLabel }) {
    const lines = String(text || '').split('\n')

    const renderInline = (line, lineIdx) => {
        const tokenRegex = /(\*[^*\n]+?\*|_[^_\n]+?_|https?:\/\/[^\s]+)/g
        const parts = []
        let lastIdx = 0
        let m
        let keyIdx = 0
        while ((m = tokenRegex.exec(line)) !== null) {
            if (m.index > lastIdx) {
                parts.push(renderTextWithLucideIcons(line.slice(lastIdx, m.index), `${lineIdx}-p-${keyIdx++}`))
            }
            const tok = m[0]
            if (tok.startsWith('*') && tok.endsWith('*') && tok.length > 2) {
                parts.push(
                    <strong key={`${lineIdx}-${keyIdx++}`} className="font-bold text-[#1D1D1F] dark:text-[#F5F5F7]">
                        {renderTextWithLucideIcons(tok.slice(1, -1), `${lineIdx}-b-${keyIdx}`)}
                    </strong>
                )
            } else if (tok.startsWith('_') && tok.endsWith('_') && tok.length > 2) {
                parts.push(
                    <em key={`${lineIdx}-${keyIdx++}`} className="italic opacity-80">
                        {renderTextWithLucideIcons(tok.slice(1, -1), `${lineIdx}-i-${keyIdx}`)}
                    </em>
                )
            } else if (tok.startsWith('http')) {
                const woMatch = tok.match(/\/admin\/work-orders\/([0-9a-fA-F-]{36})/)
                const woShortMatch = tok.match(/\/w\/([0-9a-fA-F]{6,12})\b/)
                if (woMatch || woShortMatch) {
                    const internalPath = woMatch ? `/admin/work-orders/${woMatch[1]}` : `/w/${woShortMatch[1]}`
                    parts.push(
                        <button
                            key={`${lineIdx}-${keyIdx++}`}
                            type="button"
                            onClick={() => onOpenInternal(internalPath)}
                            className="inline-flex items-center gap-1 underline decoration-[color:var(--tenant-bg)] underline-offset-2 font-semibold text-[color:var(--tenant-bg)] hover:opacity-80 cursor-pointer break-all"
                        >
                            <span>{openQuoteLabel}</span>
                            <ExternalLink className="w-3 h-3 shrink-0" />
                        </button>
                    )
                } else {
                    parts.push(
                        <a
                            key={`${lineIdx}-${keyIdx++}`}
                            href={tok}
                            target="_blank"
                            rel="noreferrer"
                            className="underline decoration-current/50 hover:opacity-80 break-all"
                        >
                            {tok}
                        </a>
                    )
                }
            }
            lastIdx = m.index + tok.length
        }
        if (lastIdx < line.length) {
            parts.push(renderTextWithLucideIcons(line.slice(lastIdx), `${lineIdx}-t-${keyIdx++}`))
        }
        return parts
    }

    return (
        <div className="space-y-1 text-[14.5px] leading-[1.55] text-[#1D1D1F] dark:text-[#F5F5F7] break-words">
            {lines.map((ln, idx) => {
                if (!ln.trim()) return <div key={idx} className="h-1.5" />
                return (
                    <p key={idx} className="whitespace-pre-wrap">
                        {renderInline(ln, idx)}
                    </p>
                )
            })}
        </div>
    )
}

export default function AdminAssistant({ compact = false, onClose = null, onExpand = null } = {}) {
    const { t, i18n } = useTranslation()
    const navigate = useNavigate()
    const [searchParams] = useSearchParams()
    const { showDialog, showToast } = useUIStore()
    const { tenant } = useTenantStore()
    const { admin: currentAdminStore } = useAdminStore()

    const initialPromptParam = !compact ? (searchParams.get('prompt') || '').trim() : ''
    const initialPromptSentRef = useRef(false)
    // Only start a blank thread automatically for 1-tap Dynamic Island prompts (?prompt=...) or explicit ?new=force.
    // Opening from iPhone Shortcut (?new=1&speak=1 or ?speak=1) resumes the latest active conversation so memory is NEVER lost!
    const isNewLaunch =
        !compact &&
        (Boolean(initialPromptParam) || searchParams.get('new') === 'force')
    const isSpeakLaunch =
        !compact &&
        (searchParams.get('speak') === '1' ||
            searchParams.get('car') === '1')
    const [carMode, setCarMode] = useState(() => isSpeakLaunch)
    const [isFullScreen, setIsFullScreen] = useState(false)
    const [carKeyboardOpen, setCarKeyboardOpen] = useState(false)

    const toggleFullScreen = useCallback(() => {
        setIsFullScreen((prev) => {
            const next = !prev
            try {
                if (next && document.documentElement?.requestFullscreen) {
                    document.documentElement.requestFullscreen().catch(() => {})
                } else if (!next && document.fullscreenElement && document.exitFullscreen) {
                    document.exitFullscreen().catch(() => {})
                }
            } catch {}
            return next
        })
    }, [])

    useEffect(() => {
        const onFsChange = () => {
            if (!document.fullscreenElement) {
                // Keep overlay controllable independently; only sync if user pressed Esc
                setIsFullScreen(false)
            }
        }
        document.addEventListener('fullscreenchange', onFsChange)
        return () => document.removeEventListener('fullscreenchange', onFsChange)
    }, [])

    // Multi-conversation threads state (ChatGPT style)
    const [threads, setThreads] = useState([])
    const [activeThreadId, setActiveThreadId] = useState(null)
    const [messages, setMessages] = useState([])
    const [loadingInit, setLoadingInit] = useState(true)
    const [loadingThread, setLoadingThread] = useState(false)
    const [sidebarOpenDesktop, setSidebarOpenDesktop] = useState(!compact)
    const [sidebarOpenMobile, setSidebarOpenMobile] = useState(false)
    const [threadSearch, setThreadSearch] = useState('')
    const [renamingId, setRenamingId] = useState(null)
    const [renameValue, setRenameValue] = useState('')

    const [sending, setSending] = useState(false)
    const [activeModelLabel, setActiveModelLabel] = useState('Gemini 3.1 Pro')
    const [activeModelId, setActiveModelId] = useState('')
    const [adminName, setAdminName] = useState('')
    const [currentAdminId, setCurrentAdminId] = useState('')
    const [currentAdminName, setCurrentAdminName] = useState('')

    const [inputText, setInputText] = useState('')
    const [quotedMsg, setQuotedMsg] = useState(null)
    const [pendingImages, setPendingImages] = useState([])
    const pendingImagesRef = useRef([])
    pendingImagesRef.current = pendingImages
    const [pendingDoc, setPendingDoc] = useState(null)
    const pendingDocRef = useRef(null)
    pendingDocRef.current = pendingDoc
    const [dragOver, setDragOver] = useState(false)
    const [gpsLoading, setGpsLoading] = useState(false)
    const [lightboxImage, setLightboxImage] = useState(null)
    const [pdfViewer, setPdfViewer] = useState(null)
    const [reorderModal, setReorderModal] = useState(null) // { date, dateDisplay, isPast, loading, saving, groups }
    const [loadingDocId, setLoadingDocId] = useState(null)
    const [copiedMsgId, setCopiedMsgId] = useState(null)
    const [openDatePickerKey, setOpenDatePickerKey] = useState(null)
    const [datePickerVal, setDatePickerVal] = useState('')
    const [deletingWoId, setDeletingWoId] = useState(null)
    const [sendingTrackWoId, setSendingTrackWoId] = useState(null)
    const [openChatCardKey, setOpenChatCardKey] = useState(null)
    const [cardChatText, setCardChatText] = useState('')
    const [sendingCardChatWoId, setSendingCardChatWoId] = useState(null)

    // Inline Quick-Quote Wizard (Client existent / Client nou -> Adresă/GPS -> Chape/PUR/EPS)
    const [quoteWizardMode, setQuoteWizardMode] = useState(null) // null | 'existing' | 'new'
    const [clientsList, setClientsList] = useState([])
    const [clientsLoading, setClientsLoading] = useState(false)
    const [clientSearch, setClientSearch] = useState('')
    const [qwClientId, setQwClientId] = useState('')
    const [qwClientName, setQwClientName] = useState('')
    const [qwClientPhone, setQwClientPhone] = useState('')
    const [qwClientEmail, setQwClientEmail] = useState('')
    const [qwAddress, setQwAddress] = useState('')
    const [qwCoords, setQwCoords] = useState(null)
    const [qwGpsLoading, setQwGpsLoading] = useState(false)
    const [qwHasChape, setQwHasChape] = useState(true)
    const [qwChapeM2, setQwChapeM2] = useState('')
    const [qwChapeCm, setQwChapeCm] = useState('8')
    const [qwChapeMesh, setQwChapeMesh] = useState(false)
    const [qwChapeFoil, setQwChapeFoil] = useState(false)
    const [qwHasPur, setQwHasPur] = useState(false)
    const [qwPurM2, setQwPurM2] = useState('')
    const [qwPurCm, setQwPurCm] = useState('8')
    const [qwHasEps, setQwHasEps] = useState(false)
    const [qwEpsM2, setQwEpsM2] = useState('')
    const [qwEpsCm, setQwEpsCm] = useState('8')
    const [qwDate, setQwDate] = useState('')

    const openQuoteWizard = useCallback(async (mode) => {
        setQuoteWizardMode(mode)
        if (mode === 'existing' && clientsList.length === 0 && !clientsLoading) {
            try {
                setClientsLoading(true)
                const res = await api.get('/admin/clients')
                const arr = Array.isArray(res?.data) ? res.data : (res?.data?.items || [])
                setClientsList(arr)
            } catch {} finally {
                setClientsLoading(false)
            }
        }
    }, [clientsList.length, clientsLoading])

    const handleQwGrabGps = () => {
        if (qwGpsLoading) return
        if (!navigator.geolocation) {
            showToast(t('assistant.gps_unsupported', 'La géolocalisation n’est pas disponible sur cet appareil'), 'error')
            return
        }
        setQwGpsLoading(true)
        navigator.geolocation.getCurrentPosition(
            (pos) => {
                setQwGpsLoading(false)
                setQwCoords({ lat: pos.coords.latitude, lng: pos.coords.longitude })
                setQwAddress('')
            },
            () => {
                setQwGpsLoading(false)
                showToast(t('assistant.gps_denied', 'Autorisez la localisation GPS dans le navigateur'), 'error')
            },
            { enableHighAccuracy: true, timeout: 12000, maximumAge: 15000 }
        )
    }

    const handleSubmitQuoteWizard = (e) => {
        e?.preventDefault()
        const parts = []
        if (quoteWizardMode === 'new') {
            if (!qwClientName.trim()) {
                showToast(t('assistant.qw_need_client', 'Introdu numele clientului'), 'error')
                return
            }
            parts.push(`Fă un deviz nou pentru client nou ${qwClientName.trim()}`)
            if (qwClientPhone.trim()) parts.push(`telefon ${qwClientPhone.trim()}`)
            if (qwClientEmail.trim()) parts.push(`email ${qwClientEmail.trim()}`)
        } else {
            if (!qwClientName.trim()) {
                showToast(t('assistant.qw_pick_client', 'Alege un client existent din listă'), 'error')
                return
            }
            parts.push(`Fă un deviz nou pentru clientul ${qwClientName.trim()}`)
        }

        const workBits = []
        if (qwHasChape && parseFloat(qwChapeM2) > 0) {
            const opts = []
            if (qwChapeMesh) opts.push('plasă')
            if (qwChapeFoil) opts.push('folie')
            workBits.push(`Chape ${qwChapeM2} m² grosime ${qwChapeCm || 8} cm${opts.length ? ` cu ${opts.join(' și ')}` : ''}`)
        }
        if (qwHasPur && parseFloat(qwPurM2) > 0) {
            workBits.push(`izolație PUR ${qwPurM2} m² grosime ${qwPurCm || 8} cm`)
        }
        if (qwHasEps && parseFloat(qwEpsM2) > 0) {
            workBits.push(`izolație EPS ${qwEpsM2} m² grosime ${qwEpsCm || 8} cm`)
        }
        if (workBits.length === 0) {
            showToast(t('assistant.qw_need_surface', 'Introdu cel puțin o suprafață (m²)'), 'error')
            return
        }
        parts.push(workBits.join(', '))
        if (qwAddress.trim()) {
            parts.push(`adresa șantierului ${qwAddress.trim()}`)
        } else if (qwCoords) {
            parts.push('adresa unde mă aflu acum (GPS)')
        }
        if (qwDate) {
            parts.push(`data ${qwDate}`)
        }

        const promptText = parts.join(', ') + '.'
        const usedCoords = !qwAddress.trim() ? qwCoords : null
        setQuoteWizardMode(null)
        setClientSearch('')
        setQwClientId('')
        setQwClientName('')
        setQwClientPhone('')
        setQwClientEmail('')
        setQwAddress('')
        setQwCoords(null)
        setQwChapeM2('')
        setQwPurM2('')
        setQwEpsM2('')
        setQwDate('')
        sendPayload({ textVal: promptText, coords: usedCoords })
    }

    const handleCopyMessage = useCallback(
        (msg) => {
            const txt = String(msg?.content || '').trim()
            if (!txt) return
            navigator.clipboard?.writeText(txt)
            setCopiedMsgId(msg.id)
            showToast(t('common.copied', 'Copié'), 'success')
            setTimeout(() => {
                setCopiedMsgId((cur) => (cur === msg.id ? null : cur))
            }, 1500)
        },
        [showToast, t]
    )

    // Voice TTS (Hands-free Auto-read Mode — OFF by default; persisted in localStorage + PostgreSQL per admin across all devices)
    const [autoSpeak, setAutoSpeak] = useState(() => {
        try {
            const saved = localStorage.getItem('assistant_auto_speak')
            if (saved === '1') return true
            if (saved === '0') return false
        } catch {}
        return false
    })
    const autoSpeakRef = useRef(autoSpeak)
    const userToggledAutoSpeakRef = useRef(false)
    const [prefsLoaded, setPrefsLoaded] = useState(false)
    const carGreetingPlayedRef = useRef(false)
    useEffect(() => {
        autoSpeakRef.current = autoSpeak
    }, [autoSpeak])
    useEffect(() => {
        const onSynced = (e) => {
            if (userToggledAutoSpeakRef.current) return
            const val = e?.detail?.assistant_auto_speak
            if (typeof val === 'boolean') {
                autoSpeakRef.current = val
                setAutoSpeak(val)
            }
        }
        window.addEventListener('assistant-prefs-synced', onSynced)
        return () => window.removeEventListener('assistant-prefs-synced', onSynced)
    }, [])
    const [speakingMsgId, setSpeakingMsgId] = useState(null)
    const [loadingTtsId, setLoadingTtsId] = useState(null)
    const audioPlayerRef = useRef(null)
    const audioBlobUrlRef = useRef('')
    const speakSeqRef = useRef(0)

    // Voice recorder state (WebM Chrome/Android + MP4 fallback iOS Safari)
    const [isRecording, setIsRecording] = useState(false)
    const [recordSec, setRecordSec] = useState(0)
    const mediaRecorderRef = useRef(null)
    const mediaStreamRef = useRef(null)
    const audioChunksRef = useRef([])
    const recordTimerRef = useRef(null)

    const messagesViewportRef = useRef(null)
    const textareaRef = useRef(null)
    const fileInputRef = useRef(null)
    const wappyFileInputRef = useRef(null)

    const scrollToBottom = useCallback((smooth = true) => {
        requestAnimationFrame(() => {
            const el = messagesViewportRef.current
            if (!el) return
            el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' })
        })
    }, [])

    const loadInitial = useCallback(async () => {
        try {
            setLoadingInit(true)
            const res = await api.get('/admin/assistant/history?limit=80')
            if (res?.data) {
                const list = Array.isArray(res.data.threads) ? res.data.threads : []
                setThreads(list)
                const initialMsgs = Array.isArray(res.data.messages) ? res.data.messages : []
                const activeId = res.data.active_thread_id || null
                const activeThreadMeta = activeId ? list.find((th) => th.id === activeId) : null
                const lastActivityRaw =
                    (initialMsgs.length > 0 ? initialMsgs[initialMsgs.length - 1]?.created_at : null) ||
                    activeThreadMeta?.updated_at ||
                    activeThreadMeta?.created_at ||
                    null
                let isSameDayAsToday = false
                if (lastActivityRaw) {
                    const lastDt = new Date(lastActivityRaw)
                    if (!Number.isNaN(lastDt.getTime())) {
                        const nowDt = new Date()
                        isSameDayAsToday =
                            lastDt.getFullYear() === nowDt.getFullYear() &&
                            lastDt.getMonth() === nowDt.getMonth() &&
                            lastDt.getDate() === nowDt.getDate()
                    }
                }
                if (isNewLaunch || (activeId && !isSameDayAsToday)) {
                    setActiveThreadId(null)
                    setMessages([])
                    setSidebarOpenMobile(false)
                } else {
                    setActiveThreadId(activeId)
                    setMessages(initialMsgs)
                }
                const serverPrefs = res.data.preferences || {}
                if (!userToggledAutoSpeakRef.current && typeof serverPrefs.assistant_auto_speak === 'boolean') {
                    autoSpeakRef.current = serverPrefs.assistant_auto_speak
                    setAutoSpeak(serverPrefs.assistant_auto_speak)
                    try {
                        localStorage.setItem('assistant_auto_speak', serverPrefs.assistant_auto_speak ? '1' : '0')
                    } catch {}
                }
                if (serverPrefs.ui_language && i18n.language !== serverPrefs.ui_language) {
                    try {
                        localStorage.setItem('user_ui_language', serverPrefs.ui_language)
                        localStorage.setItem('language', serverPrefs.ui_language)
                    } catch {}
                    i18n.changeLanguage(serverPrefs.ui_language)
                }
                if (res.data.active_model_label) setActiveModelLabel(res.data.active_model_label)
                if (res.data.active_model) setActiveModelId(res.data.active_model)
                if (res.data.admin_name) setAdminName(res.data.admin_name)
                if (res.data.current_admin_id) setCurrentAdminId(res.data.current_admin_id)
                if (res.data.current_admin_name) setCurrentAdminName(res.data.current_admin_name)
            }
        } catch (err) {
            console.error('Failed loading assistant threads:', err)
        } finally {
            setPrefsLoaded(true)
            setLoadingInit(false)
            setTimeout(() => scrollToBottom(false), 60)
        }
    }, [scrollToBottom, isNewLaunch, i18n])

    useEffect(() => {
        loadInitial()
    }, [loadInitial])

    // Auto-run 1-tap prompt launched from Dynamic Island (e.g. ?new=1&prompt=Briefing+complet+pentru+azi)
    useEffect(() => {
        if (!initialPromptParam || loadingInit || initialPromptSentRef.current) return
        initialPromptSentRef.current = true
        const pText = initialPromptParam
        navigate('/admin/assistant', { replace: true })
        sendPayload({ textVal: pText })
    }, [initialPromptParam, loadingInit, navigate])

    // iPhone Action Button / Car Mode spoken greeting: plays ONCE on `?new=1&speak=1` ONLY AFTER DB prefs load AND ONLY when Auto-read is explicitly ON
    const buildSpokenGreetingText = useCallback(
        (nameVal) => {
            const first = String(nameVal || adminName || '').trim()
            const baseL = (i18n.language || 'ro').slice(0, 2).toLowerCase()
            if (baseL === 'fr') {
                return first
                    ? `Salut ${first} ! Comment puis-je t'aider aujourd'hui ?`
                    : `Salut ! Comment puis-je t'aider aujourd'hui ?`
            }
            if (baseL === 'nl') {
                return first
                    ? `Hallo ${first}! Waarmee kan ik je vandaag helpen?`
                    : `Hallo! Waarmee kan ik je vandaag helpen?`
            }
            if (baseL === 'en') {
                return first
                    ? `Hi ${first}! How can I help you today?`
                    : `Hi! How can I help you today?`
            }
            if (baseL === 'de') {
                return first
                    ? `Hallo ${first}! Womit kann ich dir heute helfen?`
                    : `Hallo! Womit kann ich dir heute helfen?`
            }
            return first
                ? `Salut, ${first}! Cu ce pot să te ajut astăzi?`
                : `Salut! Cu ce pot să te ajut astăzi?`
        },
        [adminName, i18n.language]
    )

    useEffect(() => {
        if (!isSpeakLaunch || !prefsLoaded || loadingInit || carGreetingPlayedRef.current) return
        carGreetingPlayedRef.current = true
        // Strict gate: NEVER call TTS or speak if Auto-read is OFF
        if (!autoSpeak || !autoSpeakRef.current) return

        const greetText = buildSpokenGreetingText(adminName)
        const baseL = (i18n.language || 'ro').slice(0, 2).toLowerCase()
        let cancelled = false

        api.post(
            '/admin/assistant/tts',
            { text: greetText, lang: baseL },
            { responseType: 'blob', timeout: 20000 }
        )
            .then(async (res) => {
                if (cancelled || !autoSpeakRef.current || res.status !== 200 || !res.data || res.data.size <= 400) return
                const url = URL.createObjectURL(res.data)
                if (audioBlobUrlRef.current) {
                    URL.revokeObjectURL(audioBlobUrlRef.current)
                }
                audioBlobUrlRef.current = url
                if (!audioPlayerRef.current) {
                    audioPlayerRef.current = new Audio()
                    audioPlayerRef.current.playsInline = true
                }
                const p = audioPlayerRef.current
                p.onended = () => {
                    setSpeakingMsgId(null)
                    p.onended = null
                    p.onerror = null
                    p.removeAttribute('src')
                    if (audioBlobUrlRef.current === url) {
                        URL.revokeObjectURL(url)
                        audioBlobUrlRef.current = ''
                    }
                }
                p.onerror = () => {
                    setSpeakingMsgId(null)
                    p.onerror = null
                }
                p.src = url
                try {
                    setSpeakingMsgId('car-greeting')
                    await p.play()
                } catch {
                    // iOS Safari may block autoplay prior to first tap; user can tap mic directly without interference
                    setSpeakingMsgId(null)
                }
            })
            .catch(() => {})

        return () => {
            cancelled = true
        }
    }, [isSpeakLaunch, prefsLoaded, loadingInit, autoSpeak, adminName, i18n.language, buildSpokenGreetingText])

    const handleCopyPhoneShortcutLink = () => {
        const shortcutUrl = `${window.location.origin}/admin/assistant?speak=1`
        navigator.clipboard?.writeText(shortcutUrl)
        showToast(t('assistant.shortcut_copied', 'Lien raccourci iPhone copié'), 'success')
    }

    const stopSpeaking = useCallback(() => {
        speakSeqRef.current += 1
        try {
            const p = audioPlayerRef.current
            if (p) {
                p.onended = null
                p.onerror = null
                p.pause()
                p.removeAttribute('src')
                p.load()
            }
        } catch {}
        if (audioBlobUrlRef.current) {
            URL.revokeObjectURL(audioBlobUrlRef.current)
            audioBlobUrlRef.current = ''
        }
        try {
            if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
                window.speechSynthesis.cancel()
            }
        } catch {}
        setSpeakingMsgId(null)
        setLoadingTtsId(null)
    }, [])

    // Unlock HTML5 Audio inside a user gesture so iOS Safari permits async playback right after API response
    const unlockAudioForIOS = useCallback(() => {
        try {
            if (!audioPlayerRef.current) {
                audioPlayerRef.current = new Audio()
                audioPlayerRef.current.playsInline = true
            }
            const a = audioPlayerRef.current
            if (a.paused && !a.getAttribute('src')) {
                a.onended = null
                a.onerror = null
                // 1-sample silent WAV to prime iOS Safari audio session cleanly
                a.src = 'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA'
                a.play().then(() => {
                    a.pause()
                    a.removeAttribute('src')
                }).catch(() => {})
            }
        } catch {}
    }, [])

    const speakWithBrowserFallback = useCallback((msgId, rawText) => {
        const cleaned = cleanTextForBrowserSpeech(rawText)
        if (!cleaned || typeof window === 'undefined' || !('speechSynthesis' in window)) {
            setSpeakingMsgId(null)
            setLoadingTtsId(null)
            return
        }
        try {
            window.speechSynthesis.cancel()
            const utt = new SpeechSynthesisUtterance(cleaned)
            const langMap = { ro: 'ro-RO', fr: 'fr-FR', nl: 'nl-BE', en: 'en-US', de: 'de-DE' }
            const baseL = (i18n.language || 'ro').slice(0, 2).toLowerCase()
            utt.lang = langMap[baseL] || 'ro-RO'
            utt.rate = 1.03
            utt.onstart = () => {
                setLoadingTtsId(null)
                setSpeakingMsgId(msgId)
            }
            utt.onend = () => setSpeakingMsgId(null)
            utt.onerror = () => {
                setLoadingTtsId(null)
                setSpeakingMsgId(null)
            }
            setLoadingTtsId(null)
            setSpeakingMsgId(msgId)
            window.speechSynthesis.speak(utt)
        } catch {
            setLoadingTtsId(null)
            setSpeakingMsgId(null)
        }
    }, [i18n.language])

    const speakMessage = useCallback(async (msg) => {
        if (!msg?.content) return
        if (speakingMsgId === msg.id || loadingTtsId === msg.id) {
            stopSpeaking()
            return
        }
        stopSpeaking()
        const mySeq = ++speakSeqRef.current
        setLoadingTtsId(msg.id)
        try {
            const res = await api.post(
                '/admin/assistant/tts',
                { text: msg.content, lang: (i18n.language || 'ro').slice(0, 2) },
                { responseType: 'blob', timeout: 24000 }
            )
            if (speakSeqRef.current !== mySeq) return
            if (res.status === 200 && res.data && res.data.size > 400) {
                const url = URL.createObjectURL(res.data)
                audioBlobUrlRef.current = url
                if (!audioPlayerRef.current) {
                    audioPlayerRef.current = new Audio()
                    audioPlayerRef.current.playsInline = true
                }
                const player = audioPlayerRef.current
                player.onended = null
                player.onerror = null
                player.src = url
                player.onended = () => {
                    if (speakSeqRef.current !== mySeq) return
                    setSpeakingMsgId(null)
                    player.onended = null
                    player.onerror = null
                    player.removeAttribute('src')
                    if (audioBlobUrlRef.current === url) {
                        URL.revokeObjectURL(url)
                        audioBlobUrlRef.current = ''
                    }
                }
                player.onerror = () => {
                    if (speakSeqRef.current !== mySeq) return
                    setLoadingTtsId(null)
                    player.onerror = null
                    speakWithBrowserFallback(msg.id, msg.content)
                }
                setLoadingTtsId(null)
                setSpeakingMsgId(msg.id)
                await player.play()
                return
            }
            if (speakSeqRef.current === mySeq) {
                speakWithBrowserFallback(msg.id, msg.content)
            }
        } catch {
            if (speakSeqRef.current === mySeq) {
                speakWithBrowserFallback(msg.id, msg.content)
            }
        }
    }, [speakingMsgId, loadingTtsId, stopSpeaking, i18n.language, speakWithBrowserFallback])

    const toggleAutoSpeak = () => {
        userToggledAutoSpeakRef.current = true
        const next = !autoSpeakRef.current
        autoSpeakRef.current = next
        setAutoSpeak(next)
        try {
            localStorage.setItem('assistant_auto_speak', next ? '1' : '0')
        } catch {}
        api.put('/admin/assistant/preferences', { assistant_auto_speak: next }).catch(() => {})
        if (next) {
            unlockAudioForIOS()
        } else {
            stopSpeaking()
        }
    }

    useEffect(() => {
        return () => {
            stopSpeaking()
            if (recordTimerRef.current) clearInterval(recordTimerRef.current)
            if (mediaStreamRef.current) {
                mediaStreamRef.current.getTracks().forEach((tr) => tr.stop())
            }
            (pendingImagesRef.current || []).forEach((item) => {
                if (item?.url) URL.revokeObjectURL(item.url)
            })
        }
    }, [stopSpeaking])

    const selectThread = async (tid) => {
        if (!tid || tid === activeThreadId) {
            setSidebarOpenMobile(false)
            return
        }
        try {
            setLoadingThread(true)
            setActiveThreadId(tid)
            setQuotedMsg(null)
            setSidebarOpenMobile(false)
            const res = await api.get(`/admin/assistant/threads/${tid}/messages`)
            setMessages(Array.isArray(res?.data?.messages) ? res.data.messages : [])
            setTimeout(() => scrollToBottom(false), 50)
        } catch (err) {
            showToast(t('common.error', 'Erreur'), 'error')
        } finally {
            setLoadingThread(false)
        }
    }

    const startNewConversation = () => {
        setActiveThreadId(null)
        setMessages([])
        setQuotedMsg(null)
        setSidebarOpenMobile(false)
        setTimeout(() => textareaRef.current?.focus(), 60)
    }

    const handleCommitRename = async (tid) => {
        const clean = (renameValue || '').trim()
        setRenamingId(null)
        if (!clean) return
        try {
            await api.patch(`/admin/assistant/threads/${tid}`, { title: clean })
            setThreads((prev) => prev.map((th) => (th.id === tid ? { ...th, title: clean } : th)))
        } catch {
            showToast(t('common.error', 'Erreur'), 'error')
        }
    }

    const handleDeleteThread = (th, e) => {
        e?.stopPropagation()
        showDialog({
            type: 'confirm',
            title: t('assistant.delete_thread_title', 'Supprimer la conversation'),
            message: t(
                'assistant.delete_thread_confirm',
                'Supprimer définitivement cette conversation et son historique ?'
            ),
            confirmText: t('common.delete', 'Supprimer'),
            onConfirm: async () => {
                try {
                    await api.delete(`/admin/assistant/threads/${th.id}`)
                    const remaining = threads.filter((x) => x.id !== th.id)
                    setThreads(remaining)
                    if (activeThreadId === th.id) {
                        if (remaining.length > 0) {
                            selectThread(remaining[0].id)
                        } else {
                            setActiveThreadId(null)
                            setMessages([])
                        }
                    }
                    showToast(t('assistant.thread_deleted', 'Conversation supprimée'), 'success')
                } catch {
                    showToast(t('common.error', 'Erreur'), 'error')
                }
            },
        })
    }

    const buildCardLiveTrackMessage = (woCtrl) => {
        const lang = String(woCtrl.client_language || 'fr').toLowerCase().slice(0, 2)
        const trackKey = woCtrl.token || woCtrl.id
        const trackUrl = `https://davidechape.pontaj.app/track/${trackKey}?lang=${lang}`
        const clientName = woCtrl.client_name || 'Client'
        if (lang === 'nl') {
            return `Hallo ${clientName},\n\nOns team is onderweg naar uw werf!\n\nVolg de aankomst van onze vrachtwagen live op de kaart (tijdelijke link, enkel vandaag geldig tot aankomst):\n${trackUrl}\n\nMet vriendelijke groet,\nHet Davide Chape Team`
        }
        if (lang === 'en') {
            return `Hello ${clientName},\n\nOur team is on the way to your site!\n\nTrack our truck's arrival live on the map (temporary link, valid today only until arrival):\n${trackUrl}\n\nBest regards,\nThe Davide Chape Team`
        }
        if (lang === 'ro') {
            return `Bună ziua ${clientName},\n\nEchipa noastră este în drum spre șantierul dumneavoastră!\n\nPuteți urmări live sosirea camionului pe hartă (link temporar, valabil doar astăzi până la sosire):\n${trackUrl}\n\nCu stimă,\nEchipa Davide Chape`
        }
        return `Bonjour ${clientName},\n\nNotre équipe est en route vers votre chantier !\n\nSuivez l'arrivée de notre camion en direct sur la carte (lien temporaire, valable uniquement aujourd'hui jusqu'à l'arrivée) :\n${trackUrl}\n\nCordialement,\nL'équipe Davide Chape`
    }

    const handleSendLiveTrackCard = (woCtrl) => {
        if (!woCtrl?.id || sendingTrackWoId) return
        const lang = String(woCtrl.client_language || 'fr').toLowerCase().slice(0, 2)
        const liveMsg = buildCardLiveTrackMessage(woCtrl)
        showDialog({
            type: 'confirm',
            title: t('assistant.send_live_track_title', 'Envoyer le lien de suivi en direct'),
            message: `${woCtrl.quote_number || ''} · ${woCtrl.client_name || ''} (${lang.toUpperCase()})\n\n${liveMsg}`,
            confirmText: t('common.send', 'Envoyer'),
            onConfirm: async () => {
                try {
                    setSendingTrackWoId(woCtrl.id)
                    await api.post(`/admin/work-orders/${woCtrl.id}/messages`, {
                        message: liveMsg,
                        target_lang: 'none',
                        is_reminder: false,
                        reminder_lang: lang,
                    })
                    showToast(
                        t('planning.live_track_sent_success', 'Lien de suivi en direct envoyé au client !'),
                        'success'
                    )
                } catch (err) {
                    showToast(err?.response?.data?.detail || t('common.error', 'Erreur'), 'error')
                } finally {
                    setSendingTrackWoId(null)
                }
            },
        })
    }

    const handleSendCardChatMessage = async (woCtrl) => {
        const clean = (cardChatText || '').trim()
        if (!woCtrl?.id || !clean || sendingCardChatWoId) return
        const lang = String(woCtrl.client_language || 'fr').toLowerCase().slice(0, 2)
        try {
            setSendingCardChatWoId(woCtrl.id)
            await api.post(`/admin/work-orders/${woCtrl.id}/messages`, {
                message: clean,
                target_lang: lang,
            })
            setCardChatText('')
            setOpenChatCardKey(null)
            showToast(t('assistant.wo_chat_sent', 'Message envoyé dans le chat du devis !'), 'success')
        } catch (err) {
            showToast(err?.response?.data?.detail || t('common.error', 'Erreur'), 'error')
        } finally {
            setSendingCardChatWoId(null)
        }
    }

    const handleDeleteWorkOrderCard = (woCtrl) => {
        if (!woCtrl?.id || deletingWoId) return
        showDialog({
            type: 'confirm',
            title: t('assistant.delete_wo_title', 'Supprimer le devis'),
            message: t(
                'assistant.delete_wo_confirm',
                'Voulez-vous vraiment supprimer {{quote}} ({{client}}) ainsi que toutes ses données associées ?',
                { quote: woCtrl.quote_number || '', client: woCtrl.client_name || '' }
            ),
            confirmText: t('common.delete', 'Supprimer'),
            onConfirm: async () => {
                try {
                    setDeletingWoId(woCtrl.id)
                    await api.delete(`/admin/work-orders/${woCtrl.id}`)
                    setMessages((prev) =>
                        prev.map((m) => {
                            const ctrls = m?.meta?.wo_quick_controls
                            if (!Array.isArray(ctrls)) return m
                            const filtered = ctrls.filter((c) => c.id !== woCtrl.id)
                            if (filtered.length === ctrls.length) return m
                            return { ...m, meta: { ...m.meta, wo_quick_controls: filtered } }
                        })
                    )
                    showToast(t('assistant.wo_deleted', 'Devis supprimé'), 'success')
                } catch {
                    showToast(t('common.error', 'Erreur'), 'error')
                } finally {
                    setDeletingWoId(null)
                }
            },
        })
    }

    const autoResizeTextarea = () => {
        const el = textareaRef.current
        if (!el) return
        el.style.height = 'auto'
        el.style.height = `${Math.min(140, Math.max(44, el.scrollHeight))}px`
    }

    const openDayReorderModal = useCallback(
        async (isoDate) => {
            if (!isoDate) return
            const parts = String(isoDate).split('-')
            const fallbackDisplay = parts.length === 3 ? `${parts[2]}.${parts[1]}.${parts[0]}` : isoDate
            setReorderModal({
                date: isoDate,
                dateDisplay: fallbackDisplay,
                isPast: false,
                loading: true,
                saving: false,
                groups: [],
            })
            try {
                const res = await api.get(`/admin/assistant/day-order?date=${encodeURIComponent(isoDate)}`)
                const d = res?.data || {}
                setReorderModal({
                    date: d.date || isoDate,
                    dateDisplay: d.date_display || fallbackDisplay,
                    isPast: Boolean(d.is_past),
                    loading: false,
                    saving: false,
                    groups: Array.isArray(d.groups) ? d.groups : [],
                })
            } catch (err) {
                showToast(
                    err?.response?.data?.detail || t('common.error', 'Erreur'),
                    'error'
                )
                setReorderModal(null)
            }
        },
        [showToast, t]
    )

    const moveReorderJob = useCallback((groupIdx, jobIdx, delta) => {
        setReorderModal((prev) => {
            if (!prev || !Array.isArray(prev.groups)) return prev
            const nextGroups = prev.groups.map((g, gi) => {
                if (gi !== groupIdx) return g
                const nextJobs = [...(g.jobs || [])]
                const targetIdx = jobIdx + delta
                if (targetIdx < 0 || targetIdx >= nextJobs.length) return g
                const tmp = nextJobs[jobIdx]
                nextJobs[jobIdx] = nextJobs[targetIdx]
                nextJobs[targetIdx] = tmp
                return { ...g, jobs: nextJobs }
            })
            return { ...prev, groups: nextGroups }
        })
    }, [])

    const handleSaveDayOrder = useCallback(async () => {
        if (!reorderModal || reorderModal.saving || reorderModal.isPast) return
        setReorderModal((prev) => (prev ? { ...prev, saving: true } : prev))
        try {
            await api.post('/admin/assistant/day-order', {
                date: reorderModal.date,
                groups: (reorderModal.groups || []).map((g) => ({
                    team_id: g.team_id || null,
                    work_order_ids: (g.jobs || []).map((j) => j.id),
                })),
            })
            const dDisp = reorderModal.dateDisplay
            setReorderModal(null)
            showToast(`${t('assistant.reorder_saved', 'Ordre enregistré dans le Planning')} (${dDisp})`, 'success')
            sendPayload({ textVal: `Ce avem pe ${dDisp}?` })
        } catch (err) {
            showToast(
                err?.response?.data?.detail || t('assistant.reorder_past_error', 'Impossible de réorganiser une date passée.'),
                'error'
            )
            setReorderModal((prev) => (prev ? { ...prev, saving: false } : prev))
        }
    }, [reorderModal, showToast, t])

    const handleOpenOrDownloadAttachment = async (att, { download = false } = {}) => {
        if (!att?.id) return
        try {
            setLoadingDocId(att.id)
            let blobUrl = _ATTACHMENT_BLOB_CACHE.get(att.id)
            if (!blobUrl) {
                const res = await api.get(`/admin/assistant/attachments/${att.id}`, {
                    responseType: 'blob',
                    timeout: 25000,
                })
                blobUrl = URL.createObjectURL(res.data)
                _ATTACHMENT_BLOB_CACHE.set(att.id, blobUrl)
            }
            if (download) {
                const a = document.createElement('a')
                a.href = blobUrl
                a.download = att.filename || 'Devis.pdf'
                document.body.appendChild(a)
                a.click()
                a.remove()
            } else {
                setPdfViewer({ url: blobUrl, filename: att.filename || 'Devis.pdf' })
            }
        } catch {
            showToast(t('common.error', 'Erreur'), 'error')
        } finally {
            setLoadingDocId(null)
        }
    }

    const handlePreviewDraftPdf = async (draftId) => {
        if (!draftId) return
        const key = `draft-${draftId}`
        try {
            setLoadingDocId(key)
            const res = await api.get(`/admin/assistant/drafts/${draftId}/preview-pdf`, {
                responseType: 'blob',
                timeout: 30000,
            })
            const blobUrl = URL.createObjectURL(res.data)
            setPdfViewer({ url: blobUrl, filename: 'Apercu_Devis.pdf' })
        } catch {
            showToast(t('common.error', 'Erreur'), 'error')
        } finally {
            setLoadingDocId(null)
        }
    }

    const sendPayload = async ({ textVal = '', audioBlob = null, audioMime = 'audio/webm', imageFiles = null, imageFile = null, docFile = null, coords = null } = {}) => {
        if (sending) return
        const cleanTxt = (textVal || '').trim()
        const imgs = Array.isArray(imageFiles) ? imageFiles.filter(Boolean) : (imageFile ? [imageFile] : [])
        if (!cleanTxt && !audioBlob && imgs.length === 0 && !docFile && !coords) return
        if (autoSpeakRef.current) unlockAudioForIOS()
        stopSpeaking()

        const optimisticImgPreviews = imgs.map((f) => URL.createObjectURL(f))
        const optimisticImgPreview = optimisticImgPreviews[0] || ''
        const tempId = `temp-${Date.now()}`
        const optimisticUser = {
            id: tempId,
            role: 'user',
            admin_id: currentAdminId,
            admin_name: currentAdminName || adminName,
            is_mine: true,
            content:
                cleanTxt ||
                (coords
                    ? `GPS (${coords.lat.toFixed(5)}, ${coords.lng.toFixed(5)})`
                    : audioBlob
                      ? t('assistant.voice_sending', 'Message vocal en cours de transcription...')
                      : ''),
            meta: {
                attachment_type: coords ? 'location' : audioBlob ? 'audio' : imgs.length > 0 ? 'image' : docFile ? 'document' : undefined,
                local_preview_url: optimisticImgPreview || undefined,
                local_preview_urls: optimisticImgPreviews.length > 1 ? optimisticImgPreviews : undefined,
                attachment: docFile ? { kind: 'document', filename: docFile.name, size_bytes: docFile.size } : undefined,
                optimistic: true,
            },
            created_at: new Date().toISOString(),
        }

        setMessages((prev) => [...prev, optimisticUser])
        setInputText('')
        if (textareaRef.current) textareaRef.current.style.height = 'auto'
        const usedQuote = quotedMsg
        setQuotedMsg(null)
        pendingImagesRef.current.forEach((it) => {
            if (it?.url) URL.revokeObjectURL(it.url)
        })
        setPendingImages([])
        setPendingDoc(null)
        setSending(true)
        scrollToBottom(true)

        try {
            const fd = new FormData()
            if (activeThreadId) fd.append('thread_id', activeThreadId)
            if (cleanTxt) fd.append('text', cleanTxt)
            if (usedQuote?.content) fd.append('quoted_text', usedQuote.content)
            if (coords) {
                fd.append('latitude', String(coords.lat))
                fd.append('longitude', String(coords.lng))
            }
            if (audioBlob) {
                const ext = audioMime.includes('mp4') ? 'm4a' : audioMime.includes('ogg') ? 'ogg' : 'webm'
                fd.append('audio', audioBlob, `voice.${ext}`)
            }
            if (imgs.length > 0) {
                imgs.forEach((f, i) => fd.append('images', f, f.name || `image_${i + 1}.jpg`))
            }
            if (docFile) {
                fd.append('document', docFile, docFile.name || 'document.pdf')
            }

            const res = await api.post('/admin/assistant/message', fd, {
                headers: { 'Content-Type': 'multipart/form-data' },
                timeout: imgs.length > 1 ? 150000 : 95000,
            })

            const data = res?.data || {}
            if (data.active_model_label) setActiveModelLabel(data.active_model_label)
            if (data.active_model) setActiveModelId(data.active_model)
            if (data.thread?.id) setActiveThreadId(data.thread.id)
            if (Array.isArray(data.threads)) setThreads(data.threads)

            setMessages((prev) => {
                const withoutTemp = prev.filter((m) => m.id !== tempId)
                const next = [...withoutTemp]
                if (data.user_message) next.push(data.user_message)
                if (Array.isArray(data.assistant_messages)) {
                    next.push(...data.assistant_messages)
                }
                return next
            })
            scrollToBottom(true)
            // Strictly obey Auto-read ON/OFF toggle (never force speech when user turned Auto-read OFF)
            if (autoSpeakRef.current && Array.isArray(data.assistant_messages) && data.assistant_messages.length > 0) {
                const mainReply = data.assistant_messages.find((m) => m?.content && m?.meta?.kind !== 'contact') || data.assistant_messages[0]
                if (mainReply?.content) {
                    speakMessage(mainReply)
                }
            }
        } catch (err) {
            console.error('Assistant send failed:', err)
            setMessages((prev) => prev.filter((m) => m.id !== tempId))
            showToast(
                err?.response?.data?.detail || t('assistant.send_error', 'Erreur lors de la communication avec l’assistant'),
                'error'
            )
        } finally {
            setSending(false)
        }
    }

    const handleFormSubmit = (e) => {
        e?.preventDefault()
        sendPayload({ textVal: inputText, imageFiles: pendingImages.map((it) => it.file), docFile: pendingDoc })
    }

    const handleKeyDown = (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault()
            handleFormSubmit()
        }
    }

    const handleToggleRecording = async () => {
        stopSpeaking()
        if (isRecording) {
            try {
                mediaRecorderRef.current?.stop()
            } catch {}
            setIsRecording(false)
            if (recordTimerRef.current) clearInterval(recordTimerRef.current)
            return
        }

        if (!navigator.mediaDevices?.getUserMedia) {
            showToast(t('assistant.mic_unsupported', 'Le microphone n’est pas disponible dans ce navigateur'), 'error')
            return
        }

        try {
            const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
            mediaStreamRef.current = stream
            audioChunksRef.current = []

            let mime = ''
            const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg']
            if (typeof MediaRecorder !== 'undefined' && typeof MediaRecorder.isTypeSupported === 'function') {
                mime = candidates.find((c) => MediaRecorder.isTypeSupported(c)) || ''
            }
            const mr = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream)
            mediaRecorderRef.current = mr

            mr.ondataavailable = (ev) => {
                if (ev.data && ev.data.size > 0) audioChunksRef.current.push(ev.data)
            }
            mr.onstop = () => {
                stream.getTracks().forEach((tr) => tr.stop())
                mediaStreamRef.current = null
                const finalMime = mr.mimeType || mime || 'audio/webm'
                const blob = new Blob(audioChunksRef.current, { type: finalMime })
                audioChunksRef.current = []
                setRecordSec(0)
                if (blob.size > 500) {
                    sendPayload({
                        textVal: inputText,
                        audioBlob: blob,
                        audioMime: finalMime,
                        imageFiles: (pendingImagesRef.current || []).map((it) => it.file),
                        docFile: pendingDocRef.current,
                    })
                }
            }

            mr.start()
            setIsRecording(true)
            setRecordSec(0)
            recordTimerRef.current = setInterval(() => {
                setRecordSec((s) => s + 1)
            }, 1000)
        } catch (err) {
            console.error('Mic permission denied:', err)
            showToast(t('assistant.mic_denied', 'Autorisez l’accès au microphone pour dicter un message'), 'error')
        }
    }

    const handleCancelRecording = () => {
        if (recordTimerRef.current) clearInterval(recordTimerRef.current)
        if (mediaRecorderRef.current) {
            mediaRecorderRef.current.onstop = null
            try {
                mediaRecorderRef.current.stop()
            } catch {}
        }
        if (mediaStreamRef.current) {
            mediaStreamRef.current.getTracks().forEach((tr) => tr.stop())
            mediaStreamRef.current = null
        }
        audioChunksRef.current = []
        setIsRecording(false)
        setRecordSec(0)
    }

    const handleShareGps = () => {
        if (gpsLoading || sending) return
        if (!navigator.geolocation) {
            showToast(t('assistant.gps_unsupported', 'La géolocalisation n’est pas disponible sur cet appareil'), 'error')
            return
        }
        setGpsLoading(true)
        navigator.geolocation.getCurrentPosition(
            (pos) => {
                setGpsLoading(false)
                sendPayload({
                    textVal: inputText,
                    coords: { lat: pos.coords.latitude, lng: pos.coords.longitude },
                })
            },
            (err) => {
                setGpsLoading(false)
                showToast(
                    err?.code === 1
                        ? t('assistant.gps_denied', 'Autorisez la localisation GPS dans le navigateur')
                        : t('assistant.gps_error', 'Impossible de récupérer la position GPS'),
                    'error'
                )
            },
            { enableHighAccuracy: true, timeout: 12000, maximumAge: 15000 }
        )
    }

    const attachFiles = useCallback((fileList) => {
        const arr = Array.from(fileList || []).filter(Boolean)
        if (arr.length === 0) return
        const imgs = arr.filter(
            (f) => String(f.type || '').startsWith('image/') || /\.(png|jpe?g|webp|gif|heic)$/i.test(f.name || '')
        )
        const docs = arr.filter(
            (f) => !(String(f.type || '').startsWith('image/') || /\.(png|jpe?g|webp|gif|heic)$/i.test(f.name || ''))
        )
        if (imgs.length > 0) {
            setPendingDoc(null)
            setPendingImages((prev) => {
                const room = Math.max(0, 10 - prev.length)
                const added = imgs.slice(0, room).map((file, idx) => ({
                    id: `${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 7)}`,
                    file,
                    url: URL.createObjectURL(file),
                }))
                return [...prev, ...added]
            })
        } else if (docs[0]) {
            pendingImagesRef.current.forEach((it) => {
                if (it?.url) URL.revokeObjectURL(it.url)
            })
            setPendingImages([])
            setPendingDoc(docs[0])
        }
    }, [])

    const handleImageSelect = (e) => {
        const files = Array.from(e.target.files || [])
        e.target.value = ''
        if (files.length > 0) attachFiles(files)
    }

    const handleWappyFileSelect = (e) => {
        const files = Array.from(e.target.files || [])
        e.target.value = ''
        if (files.length === 0 || sending) return
        const imgs = files.filter(
            (f) => String(f.type || '').startsWith('image/') || /\.(png|jpe?g|webp|gif|heic)$/i.test(f.name || '')
        )
        if (imgs.length > 0) {
            sendPayload({
                textVal:
                    imgs.length > 1
                        ? t('assistant.wappy_multi_prompt', `Wappy → ${imgs.length} fiches / ordre en attente (BV ISOFLEX)`)
                        : t('assistant.wappy_auto_prompt', 'Wappy → Devis en attente (BV ISOFLEX)'),
                imageFiles: imgs.slice(0, 10),
            })
        } else {
            sendPayload({
                textVal: t('assistant.wappy_auto_prompt', 'Wappy → Devis en attente (BV ISOFLEX)'),
                docFile: files[0],
            })
        }
    }

    const handleClipboardPaste = useCallback((e) => {
        const cd = e.clipboardData
        if (!cd) return
        if (cd.files && cd.files.length > 0) {
            e.preventDefault()
            attachFiles(cd.files)
            return
        }
        if (cd.items && cd.items.length > 0) {
            const pasted = []
            for (const item of cd.items) {
                if (item.kind === 'file') {
                    const f = item.getAsFile()
                    if (f) {
                        pasted.push(f.name ? f : new File([f], `clipboard_${Date.now()}_${pasted.length}.png`, { type: f.type || 'image/png' }))
                    }
                }
            }
            if (pasted.length > 0) {
                e.preventDefault()
                attachFiles(pasted)
                return
            }
        }
    }, [attachFiles])

    const quickPrompts = [
        {
            icon: Sparkles,
            title: t('assistant.qp_briefing', 'Briefing du jour'),
            subtitle: t('assistant.qp_briefing_sub', 'Chantiers, Grue, gel, devis & messages'),
            prompt: 'Briefing complet pentru azi',
        },
        {
            icon: CalendarDays,
            title: t('assistant.qp_tomorrow', 'Planning demain'),
            subtitle: t('assistant.qp_tomorrow_sub', 'Équipes & alertes grue'),
            prompt: 'Ce avem mâine în planning?',
        },
        {
            icon: CalendarDays,
            title: t('assistant.qp_next_week', 'Semaine prochaine'),
            subtitle: t('assistant.qp_next_week_sub', 'Vue globale par jour'),
            prompt: 'Ce avem săptămâna viitoare?',
        },
        {
            icon: Clock,
            title: t('assistant.qp_pending', 'Devis en attente'),
            subtitle: t('assistant.qp_pending_sub', 'Offres non planifiées'),
            prompt: 'Câte devize avem în așteptare?',
        },
        {
            icon: CloudSun,
            title: t('assistant.qp_weather', 'Météo chantiers (BE)'),
            subtitle: t('assistant.qp_weather_sub', 'Températures & risque gel'),
            prompt: 'Care este vremea azi și mâine în Belgia?',
        },
        {
            icon: Users,
            title: t('assistant.qp_clients', 'Nouveaux clients'),
            subtitle: t('assistant.qp_clients_sub', 'Derniers contacts ajoutés'),
            prompt: 'Ce clienți noi avem?',
        },
    ]

    const filteredQwClients = clientsList
        .filter((c) => {
            const q = clientSearch.trim().toLowerCase()
            if (!q) return true
            return (
                String(c.name || '').toLowerCase().includes(q) ||
                String(c.phone || '').toLowerCase().includes(q) ||
                String(c.email || '').toLowerCase().includes(q)
            )
        })
        .slice(0, 8)

    const renderInlineQuoteWizard = () => (
        <form
            onSubmit={handleSubmitQuoteWizard}
            className="w-full max-w-xl mx-auto rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.09] dark:border-white/[0.12] shadow-sm p-3.5 sm:p-4 space-y-3 text-left"
        >
            <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 p-1 rounded-xl bg-[#F2F2F4] dark:bg-[#262629]">
                    <button
                        type="button"
                        onClick={() => openQuoteWizard('existing')}
                        style={
                            quoteWizardMode === 'existing'
                                ? { backgroundColor: 'var(--tenant-bg, #18181B)', color: 'var(--tenant-accent-fg, #FFFFFF)' }
                                : undefined
                        }
                        className={`h-8 px-3 rounded-lg text-[12.5px] font-bold transition-all cursor-pointer touch-manipulation ${
                            quoteWizardMode === 'existing' ? 'shadow-2xs' : 'text-[#48484A] dark:text-[#AEAEB2]'
                        }`}
                    >
                        {t('assistant.qw_existing_client', 'Client existant')}
                    </button>
                    <button
                        type="button"
                        onClick={() => {
                            setQuoteWizardMode('new')
                            setQwClientId('')
                            setQwClientName('')
                        }}
                        style={
                            quoteWizardMode === 'new'
                                ? { backgroundColor: 'var(--tenant-bg, #18181B)', color: 'var(--tenant-accent-fg, #FFFFFF)' }
                                : undefined
                        }
                        className={`h-8 px-3 rounded-lg text-[12.5px] font-bold transition-all cursor-pointer touch-manipulation ${
                            quoteWizardMode === 'new' ? 'shadow-2xs' : 'text-[#48484A] dark:text-[#AEAEB2]'
                        }`}
                    >
                        {t('assistant.qw_new_client', 'Nouveau client')}
                    </button>
                </div>
                <button
                    type="button"
                    onClick={() => setQuoteWizardMode(null)}
                    className="w-8 h-8 rounded-lg flex items-center justify-center text-[#636366] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
                >
                    <X className="w-4 h-4" />
                </button>
            </div>

            {quoteWizardMode === 'existing' ? (
                <div className="space-y-1.5">
                    <div className="relative">
                        <Search className="w-3.5 h-3.5 text-[#8E8E93] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                            type="text"
                            value={clientSearch}
                            onChange={(e) => {
                                setClientSearch(e.target.value)
                                if (qwClientId) {
                                    setQwClientId('')
                                    setQwClientName('')
                                }
                            }}
                            placeholder={t('assistant.qw_search_client', 'Rechercher un client par nom, téléphone...')}
                            className="w-full h-10 pl-8.5 pr-3 rounded-xl bg-[#F6F6F8] dark:bg-[#262629] border border-black/[0.08] dark:border-white/[0.1] text-[14px] text-[#1D1D1F] dark:text-[#F5F5F7] focus:outline-none focus:border-[color:var(--tenant-bg)]"
                        />
                    </div>
                    {qwClientName && (
                        <div className="flex items-center justify-between px-3 py-2 rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-[13px] font-bold text-emerald-700 dark:text-emerald-300">
                            <span className="truncate">✓ {qwClientName}</span>
                            <button
                                type="button"
                                onClick={() => {
                                    setQwClientId('')
                                    setQwClientName('')
                                }}
                                className="text-xs underline ml-2 shrink-0 cursor-pointer"
                            >
                                {t('common.change', 'Schimbă')}
                            </button>
                        </div>
                    )}
                    {!qwClientName && (
                        <div className="max-h-36 overflow-y-auto rounded-xl border border-black/[0.07] dark:border-white/[0.08] divide-y divide-black/[0.05] dark:divide-white/[0.06]">
                            {clientsLoading ? (
                                <div className="p-3 text-center text-[12px] text-[#8E8E93]">
                                    <Loader2 className="w-4 h-4 animate-spin inline mr-1" />
                                    {t('common.loading', 'Chargement...')}
                                </div>
                            ) : filteredQwClients.length === 0 ? (
                                <div className="p-3 text-center text-[12px] text-[#8E8E93]">
                                    {t('common.no_results', 'Aucun résultat')}
                                </div>
                            ) : (
                                filteredQwClients.map((cl) => (
                                    <button
                                        key={cl.id}
                                        type="button"
                                        onClick={() => {
                                            setQwClientId(cl.id)
                                            setQwClientName(cl.name || '')
                                            setClientSearch(cl.name || '')
                                        }}
                                        className="w-full text-left px-3 py-2 hover:bg-[#F6F6F8] dark:hover:bg-[#262629] flex items-center justify-between gap-2 cursor-pointer"
                                    >
                                        <span className="text-[13px] font-bold text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                                            {cl.name}
                                        </span>
                                        <span className="text-[11.5px] text-[#8E8E93] tabular-nums shrink-0">
                                            {cl.phone || cl.email || ''}
                                        </span>
                                    </button>
                                ))
                            )}
                        </div>
                    )}
                </div>
            ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <input
                        type="text"
                        value={qwClientName}
                        onChange={(e) => setQwClientName(e.target.value)}
                        placeholder={t('assistant.qw_client_name', 'Nom & Prénom / Société *')}
                        className="sm:col-span-2 h-10 px-3 rounded-xl bg-[#F6F6F8] dark:bg-[#262629] border border-black/[0.08] dark:border-white/[0.1] text-[14px] text-[#1D1D1F] dark:text-[#F5F5F7] focus:outline-none focus:border-[color:var(--tenant-bg)]"
                    />
                    <input
                        type="tel"
                        value={qwClientPhone}
                        onChange={(e) => setQwClientPhone(e.target.value)}
                        placeholder={t('assistant.qw_client_phone', 'Téléphone')}
                        className="h-10 px-3 rounded-xl bg-[#F6F6F8] dark:bg-[#262629] border border-black/[0.08] dark:border-white/[0.1] text-[14px] text-[#1D1D1F] dark:text-[#F5F5F7] focus:outline-none focus:border-[color:var(--tenant-bg)]"
                    />
                    <input
                        type="email"
                        value={qwClientEmail}
                        onChange={(e) => setQwClientEmail(e.target.value)}
                        placeholder="Email"
                        className="h-10 px-3 rounded-xl bg-[#F6F6F8] dark:bg-[#262629] border border-black/[0.08] dark:border-white/[0.1] text-[14px] text-[#1D1D1F] dark:text-[#F5F5F7] focus:outline-none focus:border-[color:var(--tenant-bg)]"
                    />
                </div>
            )}

            {/* Address / 1-tap GPS */}
            <div className="flex items-center gap-2">
                <input
                    type="text"
                    value={qwAddress}
                    onChange={(e) => {
                        setQwAddress(e.target.value)
                        if (e.target.value.trim()) setQwCoords(null)
                    }}
                    placeholder={
                        qwCoords
                            ? `✓ GPS (${qwCoords.lat.toFixed(4)}, ${qwCoords.lng.toFixed(4)})`
                            : t('assistant.qw_address', 'Adresse du chantier (ou GPS)')
                    }
                    className="flex-1 min-w-0 h-10 px-3 rounded-xl bg-[#F6F6F8] dark:bg-[#262629] border border-black/[0.08] dark:border-white/[0.1] text-[14px] text-[#1D1D1F] dark:text-[#F5F5F7] focus:outline-none focus:border-[color:var(--tenant-bg)]"
                />
                <button
                    type="button"
                    onClick={handleQwGrabGps}
                    disabled={qwGpsLoading}
                    className={`h-10 px-3 rounded-xl text-[12.5px] font-bold inline-flex items-center gap-1.5 border shrink-0 cursor-pointer touch-manipulation ${
                        qwCoords
                            ? 'bg-emerald-500/12 border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
                            : 'bg-[#F6F6F8] dark:bg-[#262629] border-black/[0.08] dark:border-white/[0.1] text-[#1D1D1F] dark:text-[#F5F5F7]'
                    }`}
                >
                    {qwGpsLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <MapPin className="w-4 h-4 text-[color:var(--tenant-bg)]" />}
                    <span>GPS</span>
                </button>
            </div>

            {/* Work types: Chape / PUR / EPS */}
            <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-1.5">
                    {[
                        { key: 'chape', label: 'Chape', active: qwHasChape, toggle: () => setQwHasChape((v) => !v) },
                        { key: 'pur', label: 'Isolation PUR', active: qwHasPur, toggle: () => setQwHasPur((v) => !v) },
                        { key: 'eps', label: 'Isolation EPS', active: qwHasEps, toggle: () => setQwHasEps((v) => !v) },
                    ].map((s) => (
                        <button
                            key={s.key}
                            type="button"
                            onClick={s.toggle}
                            style={
                                s.active
                                    ? { backgroundColor: 'var(--tenant-bg, #18181B)', color: 'var(--tenant-accent-fg, #FFFFFF)' }
                                    : undefined
                            }
                            className={`h-8 px-3 rounded-lg text-[12.5px] font-bold border transition-all cursor-pointer touch-manipulation ${
                                s.active
                                    ? 'border-transparent shadow-2xs'
                                    : 'bg-[#F6F6F8] dark:bg-[#262629] border-black/[0.08] dark:border-white/[0.1] text-[#48484A] dark:text-[#AEAEB2]'
                            }`}
                        >
                            {s.label}
                        </button>
                    ))}
                </div>

                {qwHasChape && (
                    <div className="flex flex-wrap items-center gap-2 p-2 rounded-xl bg-[#F6F6F8] dark:bg-[#262629]">
                        <span className="text-[12px] font-extrabold text-[#48484A] dark:text-[#AEAEB2] w-12">Chape</span>
                        <input
                            type="number"
                            inputMode="decimal"
                            step="any"
                            value={qwChapeM2}
                            onChange={(e) => setQwChapeM2(e.target.value)}
                            placeholder="m²"
                            className="w-20 h-9 px-2.5 rounded-lg bg-white dark:bg-[#1C1C1E] border border-black/[0.08] dark:border-white/[0.1] text-[14px] font-bold tabular-nums"
                        />
                        <input
                            type="number"
                            inputMode="decimal"
                            step="any"
                            value={qwChapeCm}
                            onChange={(e) => setQwChapeCm(e.target.value)}
                            placeholder="cm"
                            className="w-16 h-9 px-2.5 rounded-lg bg-white dark:bg-[#1C1C1E] border border-black/[0.08] dark:border-white/[0.1] text-[14px] font-bold tabular-nums"
                        />
                        <label className="inline-flex items-center gap-1 text-[12px] font-bold text-[#48484A] dark:text-[#E5E5EA] cursor-pointer">
                            <input type="checkbox" checked={qwChapeMesh} onChange={(e) => setQwChapeMesh(e.target.checked)} />
                            <span>{t('assistant.qw_mesh', 'Treillis')}</span>
                        </label>
                        <label className="inline-flex items-center gap-1 text-[12px] font-bold text-[#48484A] dark:text-[#E5E5EA] cursor-pointer">
                            <input type="checkbox" checked={qwChapeFoil} onChange={(e) => setQwChapeFoil(e.target.checked)} />
                            <span>{t('assistant.qw_foil', 'Film')}</span>
                        </label>
                    </div>
                )}

                {qwHasPur && (
                    <div className="flex items-center gap-2 p-2 rounded-xl bg-[#F6F6F8] dark:bg-[#262629]">
                        <span className="text-[12px] font-extrabold text-[#48484A] dark:text-[#AEAEB2] w-12">PUR</span>
                        <input
                            type="number"
                            inputMode="decimal"
                            step="any"
                            value={qwPurM2}
                            onChange={(e) => setQwPurM2(e.target.value)}
                            placeholder="m²"
                            className="w-20 h-9 px-2.5 rounded-lg bg-white dark:bg-[#1C1C1E] border border-black/[0.08] dark:border-white/[0.1] text-[14px] font-bold tabular-nums"
                        />
                        <input
                            type="number"
                            inputMode="decimal"
                            step="any"
                            value={qwPurCm}
                            onChange={(e) => setQwPurCm(e.target.value)}
                            placeholder="cm"
                            className="w-16 h-9 px-2.5 rounded-lg bg-white dark:bg-[#1C1C1E] border border-black/[0.08] dark:border-white/[0.1] text-[14px] font-bold tabular-nums"
                        />
                    </div>
                )}

                {qwHasEps && (
                    <div className="flex items-center gap-2 p-2 rounded-xl bg-[#F6F6F8] dark:bg-[#262629]">
                        <span className="text-[12px] font-extrabold text-[#48484A] dark:text-[#AEAEB2] w-12">EPS</span>
                        <input
                            type="number"
                            inputMode="decimal"
                            step="any"
                            value={qwEpsM2}
                            onChange={(e) => setQwEpsM2(e.target.value)}
                            placeholder="m²"
                            className="w-20 h-9 px-2.5 rounded-lg bg-white dark:bg-[#1C1C1E] border border-black/[0.08] dark:border-white/[0.1] text-[14px] font-bold tabular-nums"
                        />
                        <input
                            type="number"
                            inputMode="decimal"
                            step="any"
                            value={qwEpsCm}
                            onChange={(e) => setQwEpsCm(e.target.value)}
                            placeholder="cm"
                            className="w-16 h-9 px-2.5 rounded-lg bg-white dark:bg-[#1C1C1E] border border-black/[0.08] dark:border-white/[0.1] text-[14px] font-bold tabular-nums"
                        />
                    </div>
                )}
            </div>

            <div className="flex items-center justify-between gap-2 pt-1">
                <input
                    type="date"
                    value={qwDate}
                    onChange={(e) => setQwDate(e.target.value)}
                    className="h-10 px-2.5 rounded-xl bg-[#F6F6F8] dark:bg-[#262629] border border-black/[0.08] dark:border-white/[0.1] text-[13px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]"
                />
                <button
                    type="submit"
                    disabled={sending}
                    style={{ backgroundColor: 'var(--tenant-bg, #18181B)', color: 'var(--tenant-accent-fg, #FFFFFF)' }}
                    className="h-10 px-4 rounded-xl text-[13px] font-extrabold inline-flex items-center gap-1.5 shadow-xs hover:opacity-90 cursor-pointer touch-manipulation"
                >
                    <FileText className="w-4 h-4" />
                    <span>{t('assistant.qw_submit', 'Calculer le devis')}</span>
                </button>
            </div>
        </form>
    )

    const orgDisplayName = tenant?.name || 'Davide Chape'
    const hrNow = new Date().getHours()
    const timeGreeting =
        hrNow < 11
            ? t('assistant.welcome_morning', 'Bonjour')
            : hrNow < 18
              ? t('assistant.welcome_afternoon', 'Bonjour')
              : t('assistant.welcome_evening', 'Bonsoir')

    const translateActionLabel = (act) => {
        if (act.preview_draft_id) return t('assistant.open_pdf', 'Voir PDF')
        if (act.href) {
            if (String(act.href).includes('/admin/work-orders/')) return t('assistant.open_quote', 'Ouvrir la fiche')
            if (String(act.href).includes('/admin/chats')) return t('assistant.act_open_chats', 'Chat Clients')
            if (String(act.href).includes('/admin/quotes')) return t('assistant.act_open_quotes', 'Ouvrir les devis')
            if (String(act.href).includes('/admin/clients')) return t('assistant.act_open_clients', 'Clients')
            if (String(act.href).includes('/admin/reports')) return t('assistant.act_open_reports', 'Rapports')
            return act.label
        }
        const lbl = String(act.label || '')
        if (lbl === 'Envoyer WhatsApp + Email') return t('assistant.act_send_both', 'WhatsApp + Email')
        if (lbl === 'Voir PDF') return t('assistant.open_pdf', 'Voir PDF')
        if (lbl === 'Envoyer à un client') return t('assistant.act_send_to_client', 'Envoyer à un client')
        if (lbl === 'Envoyer un message') return t('assistant.act_send_message', 'Envoyer un message')
        const c = String(act.cmd || '').toUpperCase()
        if (c === 'ÎN AȘTEPTARE') return t('assistant.act_pending', 'En attente')
        if (c === 'PLANNING') return t('assistant.act_planning', 'Direct Planning')
        if (c === 'ANULEAZĂ') return t('assistant.act_cancel', 'Annuler')
        if (c === 'TRIMITE') return t('assistant.act_send_both', 'WhatsApp + Email')
        if (c === 'OK' && lbl.toLowerCase().includes('envoi')) {
            return t('assistant.act_confirm_send', 'Confirmer l’envoi')
        }
        if (c === 'OK' && lbl.toLowerCase().includes('planning')) {
            return t('assistant.act_apply_route', 'Appliquer dans le Planning (07/08/09)')
        }
        return act.label
    }

    const filteredThreads = threadSearch.trim()
        ? threads.filter((th) =>
              `${th.title} ${th.preview}`
                  .toLowerCase()
                  .includes(threadSearch.trim().toLowerCase())
          )
        : threads

    const activeThreadObj = threads.find((th) => th.id === activeThreadId) || null

    const renderSidebarContent = () => (
        <div className="flex flex-col h-full bg-[#F6F6F8] dark:bg-[#161618] border-r border-black/[0.075] dark:border-white/[0.085]">
            <div className="p-3 space-y-2 border-b border-black/[0.06] dark:border-white/[0.08] shrink-0">
                <button
                    type="button"
                    onClick={startNewConversation}
                    style={{
                        backgroundColor: 'var(--tenant-bg, #18181B)',
                        color: 'var(--tenant-accent-fg, #FFFFFF)',
                    }}
                    className="w-full h-9 inline-flex items-center justify-center gap-1.5 px-3 rounded-full text-[12.5px] font-bold shadow-xs hover:opacity-90 transition-opacity cursor-pointer touch-manipulation"
                >
                    <Plus className="w-4 h-4 shrink-0" />
                    <span>{t('assistant.new_chat_btn', 'Nouvelle conversation')}</span>
                </button>
                {threads.length > 3 && (
                    <div className="relative">
                        <Search className="w-3.5 h-3.5 text-[#8E8E93] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                            type="text"
                            value={threadSearch}
                            onChange={(e) => setThreadSearch(e.target.value)}
                            placeholder={t('assistant.search_threads', 'Rechercher...')}
                            className="w-full pl-8 pr-3 py-1.5 rounded-xl bg-white dark:bg-[#1C1C1E] border border-black/[0.07] dark:border-white/[0.1] text-[13px] text-[#1D1D1F] dark:text-[#F5F5F7] placeholder:text-[#8E8E93] focus:outline-none focus:ring-2 focus:ring-[color:var(--tenant-bg)]"
                        />
                    </div>
                )}
            </div>

            <div className="px-3 pt-2.5 pb-1 text-[11px] font-bold uppercase tracking-wider text-[#8E8E93] shrink-0">
                {t('assistant.conversations_label', 'Conversations')} ({filteredThreads.length})
            </div>

            <div className="flex-1 overflow-y-auto px-2 pb-3 space-y-1" style={{ overscrollBehavior: 'contain' }}>
                {filteredThreads.length === 0 ? (
                    <div className="px-3 py-8 text-center text-[12.5px] text-[#8E8E93]">
                        {t('assistant.no_threads', 'Aucune conversation enregistrée')}
                    </div>
                ) : (
                    filteredThreads.map((th) => {
                        const isActive = th.id === activeThreadId
                        const isRenaming = renamingId === th.id
                        const authorLabel = th.admin_name || 'Admin'
                        const canManage = th.can_manage !== false
                        return (
                            <div
                                key={th.id}
                                onClick={() => !isRenaming && selectThread(th.id)}
                                style={
                                    isActive
                                        ? {
                                              backgroundColor: 'color-mix(in oklch, var(--tenant-bg, #18181B) 12%, transparent)',
                                              borderColor: 'color-mix(in oklch, var(--tenant-bg, #18181B) 30%, transparent)',
                                          }
                                        : undefined
                                }
                                className={`group relative flex items-center gap-2.5 px-2.5 py-2 rounded-xl border cursor-pointer transition-colors touch-manipulation ${
                                    isActive
                                        ? 'font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]'
                                        : 'border-transparent text-[#48484A] dark:text-[#AEAEB2] hover:bg-black/[0.04] dark:hover:bg-white/[0.06]'
                                }`}
                            >
                                <div
                                    title={authorLabel}
                                    style={
                                        isActive && !(th.admin_avatar || (th.is_mine && currentAdminStore?.avatar_path))
                                            ? {
                                                  backgroundColor: 'var(--tenant-bg, #18181B)',
                                                  color: 'var(--tenant-accent-fg, #FFFFFF)',
                                              }
                                            : undefined
                                    }
                                    className={`w-8 h-8 rounded-full overflow-hidden flex items-center justify-center text-[11px] font-extrabold shrink-0 ring-1 ${
                                        isActive
                                            ? 'shadow-2xs ring-[color:var(--tenant-bg)]/40'
                                            : 'bg-black/[0.065] dark:bg-white/[0.1] text-[#48484A] dark:text-[#E5E5EA] ring-black/[0.06] dark:ring-white/[0.1]'
                                    }`}
                                >
                                    {th.admin_avatar || (th.is_mine && currentAdminStore?.avatar_path) ? (
                                        <img
                                            src={th.admin_avatar || currentAdminStore.avatar_path}
                                            alt={authorLabel}
                                            className="w-full h-full object-cover object-center rounded-full block"
                                        />
                                    ) : (
                                        getInitials(authorLabel)
                                    )}
                                </div>
                                <div className="min-w-0 flex-1">
                                    {isRenaming ? (
                                        <input
                                            type="text"
                                            autoFocus
                                            value={renameValue}
                                            onClick={(e) => e.stopPropagation()}
                                            onChange={(e) => setRenameValue(e.target.value)}
                                            onBlur={() => handleCommitRename(th.id)}
                                            onKeyDown={(e) => {
                                                if (e.key === 'Enter') handleCommitRename(th.id)
                                                if (e.key === 'Escape') setRenamingId(null)
                                            }}
                                            className="w-full px-1.5 py-0.5 rounded bg-white dark:bg-[#1C1C1E] border border-[color:var(--tenant-bg)] text-[13px] text-[#1D1D1F] dark:text-[#F5F5F7] focus:outline-none"
                                        />
                                    ) : (
                                        <>
                                            <div className="text-[13px] leading-snug truncate">
                                                {stripAllEmojis(th.title) || t('assistant.untitled_thread', 'Nouvelle conversation')}
                                            </div>
                                            <div className="flex items-center gap-1.5 text-[11px] text-[#8E8E93] mt-0.5 min-w-0">
                                                <span className="font-semibold text-[#636366] dark:text-[#AEAEB2] truncate">
                                                    {authorLabel}
                                                </span>
                                                <span className="shrink-0">·</span>
                                                <span className="tabular-nums shrink-0">
                                                    {formatThreadDate(th.updated_at, i18n.language || 'fr')}
                                                </span>
                                            </div>
                                        </>
                                    )}
                                </div>
                                {!isRenaming && canManage && (
                                    <div className="flex items-center gap-0.5 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity shrink-0">
                                        <button
                                            type="button"
                                            title={t('common.rename', 'Renommer')}
                                            onClick={(e) => {
                                                e.stopPropagation()
                                                setRenamingId(th.id)
                                                setRenameValue(th.title || '')
                                            }}
                                            className="p-1.5 rounded-lg hover:bg-black/[0.08] dark:hover:bg-white/[0.12] text-[#636366] dark:text-[#AEAEB2] cursor-pointer"
                                        >
                                            <Pencil className="w-3.5 h-3.5" />
                                        </button>
                                        <button
                                            type="button"
                                            title={t('common.delete', 'Supprimer')}
                                            onClick={(e) => handleDeleteThread(th, e)}
                                            className="p-1.5 rounded-lg hover:bg-rose-500/15 text-[#636366] hover:text-rose-600 dark:text-[#AEAEB2] dark:hover:text-rose-400 cursor-pointer"
                                        >
                                            <Trash2 className="w-3.5 h-3.5" />
                                        </button>
                                    </div>
                                )}
                            </div>
                        )
                    })
                )}
            </div>

            <div className="p-2.5 border-t border-black/[0.06] dark:border-white/[0.08] shrink-0">
                <button
                    type="button"
                    onClick={handleCopyPhoneShortcutLink}
                    className="w-full h-9 inline-flex items-center justify-center gap-1.5 px-3 rounded-full text-[12.5px] font-bold bg-white dark:bg-[#1C1C1E] border border-black/[0.08] dark:border-white/[0.11] text-[#48484A] dark:text-[#E5E5EA] hover:border-[color:var(--tenant-bg)] hover:text-[color:var(--tenant-bg)] transition-colors cursor-pointer touch-manipulation"
                >
                    <Smartphone className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">{t('assistant.copy_iphone_shortcut', 'Lien iPhone / Action Button')}</span>
                </button>
            </div>
        </div>
    )

    const assistantShell = (
        <div
            onPaste={handleClipboardPaste}
            onDragOver={(e) => {
                e.preventDefault()
                if (!dragOver) setDragOver(true)
            }}
            onDragLeave={(e) => {
                if (e.currentTarget === e.target) setDragOver(false)
            }}
            onDrop={(e) => {
                e.preventDefault()
                setDragOver(false)
                const f = e.dataTransfer?.files?.[0]
                if (f) attachFile(f)
            }}
            className={`${
                compact
                    ? 'relative flex h-full w-full bg-[#FFFFFF] dark:bg-[#1C1C1E] overflow-hidden'
                    : carMode || isFullScreen
                      ? 'pwa-fullscreen-root fixed inset-0 z-[9994] flex h-[100dvh] w-screen bg-[#FFFFFF] dark:bg-[#141416] overflow-hidden'
                      : 'relative flex flex-1 h-full min-h-0 w-full bg-[#FFFFFF] dark:bg-[#1C1C1E] rounded-none md:rounded-2xl border-0 md:border border-black/[0.08] dark:border-white/[0.09] shadow-none md:shadow-sm overflow-hidden'
            } ${dragOver ? 'ring-2 ring-[color:var(--tenant-bg)]' : ''}`}
        >
            {/* ── Desktop Conversations Sidebar ── */}
            {!compact && sidebarOpenDesktop && (
                <aside className="hidden lg:block w-[264px] shrink-0 h-full">
                    {renderSidebarContent()}
                </aside>
            )}

            {/* ── Mobile / Compact Conversations Drawer ── */}
            {sidebarOpenMobile && (
                <div className={`${compact ? '' : 'lg:hidden'} absolute inset-0 z-30 flex`}>
                    <div className="w-[280px] max-w-[84%] h-full shadow-2xl">
                        {renderSidebarContent()}
                    </div>
                    <div
                        className="flex-1 bg-black/35 backdrop-blur-[2px]"
                        onClick={() => setSidebarOpenMobile(false)}
                    />
                </div>
            )}

            {/* ── Main Chat Column ── */}
            <div className="flex flex-col flex-1 min-w-0 h-full">
                {/* Top Bar */}
                <div
                    className={`shrink-0 flex items-center justify-between gap-2 px-3 sm:px-4 border-b border-black/[0.075] dark:border-white/[0.085] bg-white dark:bg-[#1C1C1E] ${
                        carMode || isFullScreen
                            ? 'pwa-fullscreen-topbar pt-[calc(env(safe-area-inset-top,0px)+10px)] pb-2.5'
                            : 'py-2.5'
                    }`}
                >
                    <div className="flex items-center gap-2 min-w-0">
                        {carMode ? (
                            <button
                                type="button"
                                onClick={() => {
                                    stopSpeaking()
                                    setCarMode(false)
                                }}
                                title={t('common.back', 'Retour')}
                                className="w-10 h-10 rounded-full flex items-center justify-center bg-[#F6F6F8] dark:bg-[#262629] border border-black/[0.08] dark:border-white/[0.12] text-[#1D1D1F] dark:text-[#F5F5F7] cursor-pointer touch-manipulation shrink-0"
                            >
                                <ChevronLeft className="w-5 h-5" />
                            </button>
                        ) : (
                            <button
                                type="button"
                                onClick={() => {
                                    if (!compact && window.innerWidth >= 1024) {
                                        setSidebarOpenDesktop((v) => !v)
                                    } else {
                                        setSidebarOpenMobile((v) => !v)
                                    }
                                }}
                                title={t('assistant.toggle_sidebar', 'Conversations')}
                                className="w-9 h-9 rounded-full flex items-center justify-center bg-[#F6F6F8] dark:bg-[#262629] border border-black/[0.07] dark:border-white/[0.1] text-[#48484A] dark:text-[#E5E5EA] hover:border-[color:var(--tenant-bg)] transition-colors cursor-pointer touch-manipulation shrink-0"
                            >
                                <PanelLeft className="w-4 h-4" />
                            </button>
                        )}
                        <div className="min-w-0">
                            <div className="flex items-center gap-1.5 min-w-0">
                                <h1 className="text-[14px] sm:text-[14.5px] font-extrabold text-[#1D1D1F] dark:text-[#F5F5F7] tracking-tight truncate">
                                    {compact || carMode
                                        ? `${orgDisplayName} AI`
                                        : stripAllEmojis(activeThreadObj?.title) || `${t('assistant.title', 'Assistant IA')} · ${orgDisplayName}`}
                                </h1>
                                {!compact && !carMode && activeThreadObj?.admin_name && (
                                    <span className="hidden md:inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-black/[0.05] dark:bg-white/[0.08] text-[#48484A] dark:text-[#AEAEB2] shrink-0 whitespace-nowrap">
                                        <User className="w-3 h-3 shrink-0" />
                                        <span>{activeThreadObj.admin_name}</span>
                                    </span>
                                )}
                                <span
                                    title={activeModelId || activeModelLabel}
                                    className="hidden sm:inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-500/12 text-emerald-700 dark:text-emerald-400 shrink-0 whitespace-nowrap"
                                >
                                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                                    <span>{activeModelLabel}</span>
                                </span>
                            </div>
                            {!compact && !carMode && (
                                <p className="text-[11.5px] text-[#636366] dark:text-[#AEAEB2] truncate hidden sm:block">
                                    {t('assistant.subtitle', 'Devis vocaux, planning, itinéraires optimaux, météo & clients')}
                                </p>
                            )}
                        </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                        {!compact && !carMode && (
                            <button
                                type="button"
                                onClick={() => setCarMode(true)}
                                title={t('assistant.car_mode_btn', 'Mode Voiture (Mains libres)')}
                                className="inline-flex items-center justify-center gap-1.5 h-9 w-9 sm:w-auto sm:px-3.5 rounded-full text-[12.5px] font-bold border border-black/[0.08] dark:border-white/[0.12] bg-[#F6F6F8] dark:bg-[#262629] text-[#1D1D1F] dark:text-[#F5F5F7] hover:border-[color:var(--tenant-bg)] transition-colors cursor-pointer touch-manipulation shrink-0"
                            >
                                <Car className="w-4 h-4 shrink-0" />
                                <span className="hidden md:inline">{t('assistant.car_mode_short', 'Mașină')}</span>
                            </button>
                        )}
                        <button
                            type="button"
                            onClick={toggleAutoSpeak}
                            title={t('assistant.voice_reply_tooltip', 'Lecture vocale automatique des réponses (Auto-read)')}
                            style={
                                autoSpeak
                                    ? {
                                          backgroundColor: 'var(--tenant-bg, #18181B)',
                                          color: 'var(--tenant-accent-fg, #FFFFFF)',
                                      }
                                    : undefined
                            }
                            className={`inline-flex items-center justify-center gap-1.5 h-9 ${compact || carMode ? 'w-10 h-10 sm:w-9 sm:h-9' : 'w-9 sm:w-auto sm:px-3.5'} rounded-full text-[12.5px] font-bold transition-all cursor-pointer touch-manipulation whitespace-nowrap ${
                                autoSpeak
                                    ? 'shadow-xs'
                                    : 'border border-black/[0.08] dark:border-white/[0.12] bg-[#F6F6F8] dark:bg-[#262629] text-[#48484A] dark:text-[#AEAEB2]'
                            }`}
                        >
                            {autoSpeak ? (
                                <Volume2 className={`w-4 h-4 shrink-0 ${speakingMsgId ? 'animate-pulse' : ''}`} />
                            ) : (
                                <VolumeX className="w-4 h-4 shrink-0" />
                            )}
                            {!compact && !carMode && (
                                <span className="hidden sm:inline">
                                    {autoSpeak
                                        ? t('assistant.voice_reply_on', 'Auto-read ON')
                                        : t('assistant.voice_reply_off', 'Auto-read OFF')}
                                </span>
                            )}
                        </button>
                        {carMode && (
                            <button
                                type="button"
                                onClick={() => setSidebarOpenMobile(true)}
                                title={t('assistant.toggle_sidebar', 'Conversations')}
                                className="w-10 h-10 sm:w-9 sm:h-9 rounded-full inline-flex items-center justify-center border border-black/[0.08] dark:border-white/[0.12] bg-[#F6F6F8] dark:bg-[#262629] text-[#1D1D1F] dark:text-[#F5F5F7] cursor-pointer touch-manipulation"
                            >
                                <PanelLeft className="w-4 h-4" />
                            </button>
                        )}
                        <button
                            type="button"
                            onClick={startNewConversation}
                            title={t('assistant.new_chat_btn', 'Nouvelle conversation')}
                            className={`${!compact && !carMode && sidebarOpenDesktop ? 'lg:hidden ' : ''}inline-flex items-center justify-center gap-1.5 ${carMode ? 'w-10 h-10 sm:w-9 sm:h-9' : compact ? 'w-9 h-9' : 'w-9 h-9 sm:w-auto sm:px-3.5'} rounded-full text-[12.5px] font-bold border border-black/[0.08] dark:border-white/[0.12] bg-[#F6F6F8] dark:bg-[#262629] text-[#1D1D1F] dark:text-[#F5F5F7] hover:border-[color:var(--tenant-bg)] transition-colors cursor-pointer touch-manipulation`}
                        >
                            <Plus className="w-4 h-4 shrink-0" />
                            {!compact && !carMode && <span className="hidden sm:inline">{t('assistant.new_chat_short', 'Nouveau chat')}</span>}
                        </button>
                        {!compact && (
                            <button
                                type="button"
                                onClick={toggleFullScreen}
                                title={
                                    isFullScreen
                                        ? t('common.exit_fullscreen', 'Quitter le plein écran')
                                        : t('common.fullscreen', 'Plein écran')
                                }
                                className={`${carMode ? 'w-10 h-10 sm:w-9 sm:h-9' : 'w-9 h-9'} rounded-full inline-flex items-center justify-center border border-black/[0.08] dark:border-white/[0.12] bg-[#F6F6F8] dark:bg-[#262629] text-[#1D1D1F] dark:text-[#F5F5F7] hover:border-[color:var(--tenant-bg)] transition-colors cursor-pointer touch-manipulation shrink-0`}
                            >
                                {isFullScreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
                            </button>
                        )}
                        {compact && onExpand && (
                            <button
                                type="button"
                                onClick={onExpand}
                                title={t('assistant.open_new_tab', 'Ouvrir')}
                                className="w-9 h-9 rounded-full inline-flex items-center justify-center border border-black/[0.08] dark:border-white/[0.12] bg-[#F6F6F8] dark:bg-[#262629] text-[#1D1D1F] dark:text-[#F5F5F7] hover:border-[color:var(--tenant-bg)] transition-colors cursor-pointer touch-manipulation"
                            >
                                <Maximize2 className="w-4 h-4" />
                            </button>
                        )}
                        {compact && onClose && (
                            <button
                                type="button"
                                onClick={() => {
                                    stopSpeaking()
                                    onClose()
                                }}
                                title={t('common.close', 'Fermer')}
                                className="w-9 h-9 rounded-full inline-flex items-center justify-center border border-black/[0.08] dark:border-white/[0.12] bg-[#F6F6F8] dark:bg-[#262629] text-[#1D1D1F] dark:text-[#F5F5F7] hover:bg-rose-500/15 hover:text-rose-600 transition-colors cursor-pointer touch-manipulation"
                            >
                                <X className="w-4 h-4" />
                            </button>
                        )}
                    </div>
                </div>

                {/* Messages Scroll Viewport */}
                <div
                    ref={messagesViewportRef}
                    className="flex-1 overflow-y-auto px-2 sm:px-6 py-4 sm:py-5 space-y-4 bg-[#F6F6F8]/60 dark:bg-[#141416]"
                    style={{ overscrollBehavior: 'contain' }}
                >
                    {loadingInit || loadingThread ? (
                        <div className="h-full flex flex-col items-center justify-center gap-2 text-[#636366] dark:text-[#AEAEB2]">
                            <Loader2 className="w-5 h-5 animate-spin" />
                            <span className="text-[13px] font-medium">
                                {t('assistant.loading', 'Chargement de l’assistant...')}
                            </span>
                        </div>
                    ) : messages.length === 0 ? (
                        carMode ? (
                            <div className="min-h-full max-w-md mx-auto flex flex-col items-center justify-center text-center px-2 py-6 space-y-5">
                                <div className="space-y-2.5">
                                    <div className="w-20 h-20 rounded-full mx-auto overflow-hidden shadow-lg ring-4 ring-white dark:ring-[#262629]">
                                        <img
                                            src="/davide_ai_assistant.svg"
                                            alt="Davide Chape AI"
                                            className="w-full h-full object-cover block"
                                        />
                                    </div>
                                    <h2 className="text-[24px] font-black text-[#1D1D1F] dark:text-[#F5F5F7] tracking-tight leading-tight">
                                        {adminName
                                            ? t('assistant.car_greeting_title', 'Salut, {{name}} !', { name: adminName })
                                            : t('assistant.welcome_default', 'Assistant IA prêt')}
                                    </h2>
                                    <p className="text-[16px] font-medium text-[#636366] dark:text-[#AEAEB2]">
                                        {t('assistant.car_greeting_sub', 'Cu ce pot să te ajut astăzi?')}
                                    </p>
                                </div>

                                {quoteWizardMode ? (
                                    renderInlineQuoteWizard()
                                ) : (
                                    <div className="w-full space-y-2.5">
                                        <div className="p-3 rounded-2xl bg-white dark:bg-[#1C1C1E] border border-[color:var(--tenant-accent-border)] shadow-2xs space-y-2 text-left">
                                            <div className="flex items-center gap-2 text-[14px] font-extrabold text-[#1D1D1F] dark:text-[#F5F5F7]">
                                                <FileText className="w-4.5 h-4.5 text-[color:var(--tenant-bg)] shrink-0" />
                                                <span>{t('assistant.qw_title', 'Créer un nouveau devis')}</span>
                                            </div>
                                            <div className="grid grid-cols-2 gap-2">
                                                <button
                                                    type="button"
                                                    onClick={() => openQuoteWizard('existing')}
                                                    style={{ backgroundColor: 'var(--tenant-bg, #18181B)', color: 'var(--tenant-accent-fg, #FFFFFF)' }}
                                                    className="h-11 px-3.5 rounded-full text-[13.5px] font-bold inline-flex items-center justify-center gap-1.5 shadow-2xs active:scale-[0.98] cursor-pointer touch-manipulation"
                                                >
                                                    <User className="w-4 h-4 shrink-0" />
                                                    <span>{t('assistant.qw_existing_client', 'Client existant')}</span>
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => openQuoteWizard('new')}
                                                    className="h-11 px-3.5 rounded-full text-[13.5px] font-bold inline-flex items-center justify-center gap-1.5 bg-[#F6F6F8] dark:bg-[#262629] border border-black/[0.08] dark:border-white/[0.12] text-[#1D1D1F] dark:text-[#F5F5F7] active:scale-[0.98] cursor-pointer touch-manipulation"
                                                >
                                                    <Plus className="w-4 h-4 shrink-0" />
                                                    <span>{t('assistant.qw_new_client', 'Nouveau client')}</span>
                                                </button>
                                            </div>
                                            <button
                                                type="button"
                                                disabled={sending}
                                                onClick={() => wappyFileInputRef.current?.click()}
                                                title={t('assistant.wappy_btn_title', 'Importer depuis Wappy directement dans Devis en attente (client BV ISOFLEX)')}
                                                className="w-full h-11 px-4 rounded-full text-[13.5px] font-bold inline-flex items-center justify-center gap-2 bg-[color:var(--tenant-accent-subtle)] border border-[color:var(--tenant-accent-border)] text-[color:var(--tenant-bg)] active:scale-[0.98] transition-all cursor-pointer touch-manipulation disabled:opacity-45"
                                            >
                                                <ImagePlus className="w-4 h-4 shrink-0" />
                                                <span className="truncate">{t('assistant.wappy_btn', 'Ajouter Wappy → Devis')}</span>
                                            </button>
                                        </div>

                                        <div className="w-full grid grid-cols-2 gap-2.5">
                                            {quickPrompts.slice(0, 4).map((qp, i) => {
                                                const Icon = qp.icon
                                                return (
                                                    <button
                                                        key={i}
                                                        type="button"
                                                        onClick={() => {
                                                            unlockAudioForIOS()
                                                            sendPayload({ textVal: qp.prompt })
                                                        }}
                                                        className="flex items-center gap-2.5 px-3.5 py-3.5 rounded-2xl text-left bg-white dark:bg-[#1C1C1E] border border-black/[0.08] dark:border-white/[0.1] shadow-2xs active:scale-[0.98] transition-all cursor-pointer touch-manipulation min-w-0"
                                                    >
                                                        <Icon className="w-5 h-5 text-[color:var(--tenant-bg)] shrink-0" />
                                                        <span className="text-[14px] font-bold text-[#1D1D1F] dark:text-[#F5F5F7] leading-tight line-clamp-2">
                                                            {qp.title}
                                                        </span>
                                                    </button>
                                                )
                                            })}
                                        </div>
                                    </div>
                                )}
                            </div>
                        ) : (
                        <div className="max-w-2xl mx-auto pt-5 sm:pt-8 pb-6 space-y-5 sm:space-y-6">
                            <div className="text-center space-y-2.5">
                                <div className="w-16 h-16 rounded-full mx-auto overflow-hidden shadow-md ring-2 ring-black/[0.06] dark:ring-white/[0.12]">
                                    <img
                                        src="/davide_ai_assistant.svg"
                                        alt="Davide Chape AI"
                                        className="w-full h-full object-cover block"
                                    />
                                </div>
                                <h2 className="text-[20px] sm:text-[22px] font-extrabold text-[#1D1D1F] dark:text-[#F5F5F7] tracking-tight">
                                    {adminName
                                        ? t('assistant.car_greeting_title', 'Salut, {{name}} !', { name: adminName })
                                        : t('assistant.welcome_default', 'Assistant IA prêt')}
                                </h2>
                                <p className="text-[14px] text-[#636366] dark:text-[#AEAEB2] max-w-md mx-auto leading-relaxed">
                                    {t(
                                        'assistant.car_greeting_sub',
                                        'Cu ce pot să te ajut astăzi?'
                                    )}
                                </p>
                                <div className="pt-1 flex flex-wrap items-center justify-center gap-2">
                                    <button
                                        type="button"
                                        onClick={() => {
                                            stopSpeaking()
                                            unlockAudioForIOS()
                                            handleToggleRecording()
                                        }}
                                        style={{
                                            backgroundColor: 'var(--tenant-bg, #18181B)',
                                            color: 'var(--tenant-accent-fg, #FFFFFF)',
                                        }}
                                        className="inline-flex items-center justify-center gap-2.5 h-12 sm:h-10 px-6 sm:px-5 rounded-full text-[15px] sm:text-[13px] font-extrabold shadow-sm hover:opacity-92 active:scale-[0.98] transition-all cursor-pointer touch-manipulation"
                                    >
                                        <Mic className={`w-5 h-5 sm:w-4 sm:h-4 shrink-0 ${isRecording ? 'animate-pulse' : ''}`} />
                                        <span>{t('assistant.speak_now', 'Apasă și vorbește')}</span>
                                    </button>
                                </div>
                            </div>

                            {quoteWizardMode ? (
                                renderInlineQuoteWizard()
                            ) : (
                                <>
                                    <div className="p-3.5 rounded-2xl bg-white dark:bg-[#1C1C1E] border border-[color:var(--tenant-accent-border)] shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                                        <div className="flex items-center gap-3 min-w-0">
                                            <div className="w-9 h-9 rounded-xl bg-[color:var(--tenant-accent-subtle)] text-[color:var(--tenant-bg)] flex items-center justify-center shrink-0">
                                                <FileText className="w-4.5 h-4.5" />
                                            </div>
                                            <div className="min-w-0">
                                                <div className="text-[14px] font-extrabold text-[#1D1D1F] dark:text-[#F5F5F7]">
                                                    {t('assistant.qw_title', 'Créer un nouveau devis')}
                                                </div>
                                                <div className="text-[12px] text-[#636366] dark:text-[#AEAEB2]">
                                                    {t('assistant.qw_subtitle', 'Client existant ou nouveau · GPS · Chape / PUR / EPS')}
                                                </div>
                                            </div>
                                        </div>
                                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                                            <button
                                                type="button"
                                                onClick={() => openQuoteWizard('existing')}
                                                style={{ backgroundColor: 'var(--tenant-bg, #18181B)', color: 'var(--tenant-accent-fg, #FFFFFF)' }}
                                                className="flex-1 sm:flex-initial h-9 px-4 rounded-full text-[12.5px] font-bold inline-flex items-center justify-center gap-1.5 shadow-2xs hover:opacity-90 cursor-pointer touch-manipulation whitespace-nowrap"
                                            >
                                                <User className="w-3.5 h-3.5 shrink-0" />
                                                <span>{t('assistant.qw_existing_client', 'Client existant')}</span>
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => openQuoteWizard('new')}
                                                className="flex-1 sm:flex-initial h-9 px-4 rounded-full text-[12.5px] font-bold inline-flex items-center justify-center gap-1.5 bg-[#F6F6F8] dark:bg-[#262629] border border-black/[0.08] dark:border-white/[0.12] text-[#1D1D1F] dark:text-[#F5F5F7] hover:border-[color:var(--tenant-bg)] cursor-pointer touch-manipulation whitespace-nowrap"
                                            >
                                                <Plus className="w-3.5 h-3.5 shrink-0" />
                                                <span>{t('assistant.qw_new_client', 'Nouveau client')}</span>
                                            </button>
                                            <button
                                                type="button"
                                                disabled={sending}
                                                onClick={() => wappyFileInputRef.current?.click()}
                                                title={t('assistant.wappy_btn_title', 'Importer depuis Wappy directement dans Devis en attente (client BV ISOFLEX)')}
                                                className="w-full sm:w-auto h-9 px-4 rounded-full text-[12.5px] font-bold inline-flex items-center justify-center gap-1.5 bg-[color:var(--tenant-accent-subtle)] border border-[color:var(--tenant-accent-border)] text-[color:var(--tenant-bg)] hover:border-[color:var(--tenant-bg)] cursor-pointer touch-manipulation whitespace-nowrap disabled:opacity-45"
                                            >
                                                <ImagePlus className="w-3.5 h-3.5 shrink-0" />
                                                <span>{t('assistant.wappy_btn', 'Ajouter Wappy → Devis')}</span>
                                            </button>
                                        </div>
                                    </div>

                                    <div className="grid grid-cols-2 gap-2 sm:gap-2.5">
                                        {quickPrompts.map((qp, i) => {
                                            const Icon = qp.icon
                                            return (
                                                <button
                                                    key={i}
                                                    type="button"
                                                    onClick={() => sendPayload({ textVal: qp.prompt })}
                                                    className="flex flex-col sm:flex-row items-start gap-2 sm:gap-3 p-3 sm:p-3.5 rounded-2xl text-left bg-white dark:bg-[#1C1C1E] border border-black/[0.075] dark:border-white/[0.09] hover:border-[color:var(--tenant-bg)] transition-all shadow-2xs cursor-pointer touch-manipulation group min-w-0"
                                                >
                                                    <div className="w-8 h-8 sm:w-9 sm:h-9 rounded-xl bg-[#F6F6F8] dark:bg-[#262629] text-[#48484A] dark:text-[#E5E5EA] group-hover:text-[color:var(--tenant-bg)] flex items-center justify-center shrink-0 transition-colors">
                                                        <Icon className="w-4 h-4 sm:w-4.5 sm:h-4.5" />
                                                    </div>
                                                    <div className="min-w-0 w-full flex-1">
                                                        <div className="text-[13px] sm:text-[13.5px] font-bold text-[#1D1D1F] dark:text-[#F5F5F7] leading-snug line-clamp-2 sm:truncate">
                                                            {qp.title}
                                                        </div>
                                                        <div className="text-[11.5px] sm:text-[12px] text-[#636366] dark:text-[#AEAEB2] truncate mt-0.5 hidden sm:block">
                                                            {qp.subtitle}
                                                        </div>
                                                    </div>
                                                </button>
                                            )
                                        })}
                                    </div>
                                </>
                            )}
                        </div>
                        )
                    ) : (
                        <div className="max-w-3xl mx-auto space-y-4">
                            {messages.map((msg, msgIdx) => {
                                const isUser = msg.role === 'user'
                                const meta = msg.meta || {}
                                const rawActions = Array.isArray(meta.actions) ? meta.actions : []
                                const isLatestAssistantMsg = !messages.slice(msgIdx + 1).some((m2) => m2.role === 'assistant')
                                const isExpiredConfirmation =
                                    !isLatestAssistantMsg &&
                                    /VERIFICĂ DEVIZUL|VERIFICĂ COMANDA|VERIFICĂ LOTUL|VERIFICĂ MESAJUL CĂTRE CLIENT|VERIFICĂ MODIFICAREA|Confirmi modificarea|Confirmi să-l trimit clientului|Aranjează-le așa/i.test(
                                        String(msg.content || '')
                                    )
                                const actions = rawActions.filter(
                                    (a) => !isExpiredConfirmation || a.preview_draft_id || a.href
                                )
                                const contact = meta.contact

                                if (isUser) {
                                    const senderName = msg.admin_name || meta.author_name || currentAdminName || 'Admin'
                                    const isOwnMsg =
                                        msg.is_mine !== undefined
                                            ? Boolean(msg.is_mine)
                                            : !currentAdminId || !msg.admin_id || msg.admin_id === currentAdminId
                                    return (
                                        <div key={msg.id} className="flex justify-end">
                                            <div className="max-w-[85%] sm:max-w-[75%] space-y-1">
                                                <div className="flex items-center justify-end gap-1.5 pr-1 text-[11px] font-semibold text-[#636366] dark:text-[#AEAEB2]">
                                                    <span className="w-5 h-5 rounded-full overflow-hidden bg-black/[0.07] dark:bg-white/[0.12] text-[#1D1D1F] dark:text-[#F5F5F7] text-[9.5px] font-extrabold inline-flex items-center justify-center shrink-0 ring-1 ring-black/[0.06] dark:ring-white/[0.1]">
                                                        {msg.admin_avatar || (isOwnMsg && currentAdminStore?.avatar_path) ? (
                                                            <img
                                                                src={msg.admin_avatar || currentAdminStore.avatar_path}
                                                                alt={senderName}
                                                                className="w-full h-full object-cover object-center rounded-full block"
                                                            />
                                                        ) : (
                                                            getInitials(senderName)
                                                        )}
                                                    </span>
                                                    <span className="truncate">{senderName}</span>
                                                </div>
                                                <div
                                                    className={`px-4 py-2.5 rounded-2xl rounded-br-md shadow-xs text-[14.5px] leading-relaxed break-words ${
                                                        isOwnMsg
                                                            ? ''
                                                            : 'bg-[#E9E9EE] dark:bg-[#2C2C2E] text-[#1D1D1F] dark:text-[#F5F5F7] border border-black/[0.07] dark:border-white/[0.09]'
                                                    }`}
                                                    style={
                                                        isOwnMsg
                                                            ? {
                                                                  backgroundColor: 'var(--tenant-bg, #18181B)',
                                                                  color: 'var(--tenant-accent-fg, #FFFFFF)',
                                                              }
                                                            : undefined
                                                    }
                                                >
                                                    {meta.attachment_type === 'audio' && (
                                                        <div className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider opacity-80 mb-1">
                                                            <Mic className="w-3 h-3" />
                                                            <span>{t('assistant.voice_badge', 'Message vocal')}</span>
                                                        </div>
                                                    )}
                                                    {meta.attachment_type === 'location' && (
                                                        <div className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider opacity-80 mb-1">
                                                            <MapPin className="w-3 h-3" />
                                                            <span>GPS</span>
                                                        </div>
                                                    )}
                                                    {meta.attachment_type === 'document' && meta.attachment && (
                                                        <div className="flex items-center justify-between gap-2.5 p-2 rounded-xl bg-black/15 mb-1.5">
                                                            <div className="flex items-center gap-2 min-w-0">
                                                                <FileText className="w-4.5 h-4.5 shrink-0" />
                                                                <div className="min-w-0">
                                                                    <div className="text-[12.5px] font-bold truncate max-w-[200px]">
                                                                        {meta.attachment.filename || 'Document'}
                                                                    </div>
                                                                    {meta.attachment.size_bytes ? (
                                                                        <div className="text-[10.5px] opacity-80 tabular-nums">
                                                                            {formatFileSize(meta.attachment.size_bytes)}
                                                                        </div>
                                                                    ) : null}
                                                                </div>
                                                            </div>
                                                            {meta.attachment.id && (
                                                                <div className="flex items-center gap-1 shrink-0">
                                                                    {String(meta.attachment.mime_type || meta.attachment.filename || '').toLowerCase().includes('pdf') && (
                                                                        <button
                                                                            type="button"
                                                                            onClick={() => handleOpenOrDownloadAttachment(meta.attachment, { download: false })}
                                                                            title={t('assistant.open_pdf', 'Voir PDF')}
                                                                            className="w-8 h-8 rounded-lg bg-white/20 hover:bg-white/30 flex items-center justify-center cursor-pointer"
                                                                        >
                                                                            <Eye className="w-3.5 h-3.5" />
                                                                        </button>
                                                                    )}
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => handleOpenOrDownloadAttachment(meta.attachment, { download: true })}
                                                                        title={t('assistant.download_pdf', 'Télécharger')}
                                                                        className="w-8 h-8 rounded-lg bg-white/20 hover:bg-white/30 flex items-center justify-center cursor-pointer"
                                                                    >
                                                                        <Download className="w-3.5 h-3.5" />
                                                                    </button>
                                                                </div>
                                                            )}
                                                        </div>
                                                    )}
                                                    {(meta.attachment_type === 'image' || meta.attachment?.kind === 'image' || (Array.isArray(meta.attachments) && meta.attachments.length > 0)) && (Array.isArray(meta.attachments) && meta.attachments.length > 1) ? (
                                                        <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5 mb-1.5">
                                                            {meta.attachments.map((att, ai) => (
                                                                <AssistantInlineImage
                                                                    key={att.id || ai}
                                                                    attachment={att}
                                                                    compact
                                                                    onZoom={(imgObj) => setLightboxImage(imgObj)}
                                                                />
                                                            ))}
                                                        </div>
                                                    ) : (Array.isArray(meta.local_preview_urls) && meta.local_preview_urls.length > 1) ? (
                                                        <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5 mb-1.5">
                                                            {meta.local_preview_urls.map((lu, li) => (
                                                                <AssistantInlineImage
                                                                    key={li}
                                                                    localUrl={lu}
                                                                    compact
                                                                    onZoom={(imgObj) => setLightboxImage(imgObj)}
                                                                />
                                                            ))}
                                                        </div>
                                                    ) : (meta.attachment_type === 'image' || meta.attachment?.kind === 'image' || meta.local_preview_url) && (meta.attachment?.id || meta.local_preview_url) ? (
                                                        <AssistantInlineImage
                                                            attachment={meta.attachment}
                                                            localUrl={meta.local_preview_url}
                                                            onZoom={(imgObj) => setLightboxImage(imgObj)}
                                                        />
                                                    ) : meta.attachment_type === 'image' ? (
                                                        <div className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider opacity-80 mb-1">
                                                            <ImagePlus className="w-3 h-3" />
                                                            <span>{t('assistant.image_badge', 'Image')}</span>
                                                        </div>
                                                    ) : null}
                                                    {msg.content ? <p className="whitespace-pre-wrap">{msg.content}</p> : null}
                                                </div>
                                                <div className="flex items-center justify-end gap-2 text-[11px] text-[#8E8E93] tabular-nums pr-1">
                                                    {msg.content && (
                                                        <button
                                                            type="button"
                                                            onClick={() => handleCopyMessage(msg)}
                                                            title={t('common.copy', 'Copier')}
                                                            className="inline-flex items-center gap-1 hover:text-[#1D1D1F] dark:hover:text-[#F5F5F7] transition-colors cursor-pointer touch-manipulation"
                                                        >
                                                            {copiedMsgId === msg.id ? (
                                                                <Check className="w-3 h-3 text-emerald-500" />
                                                            ) : (
                                                                <Copy className="w-3 h-3" />
                                                            )}
                                                            <span>{t('common.copy', 'Copier')}</span>
                                                        </button>
                                                    )}
                                                    <span>{formatMsgTime(msg.created_at)}</span>
                                                </div>
                                            </div>
                                        </div>
                                    )
                                }

                                return (
                                    <div key={msg.id} className="flex items-start gap-0 sm:gap-3">
                                        <div className="hidden sm:block w-8 h-8 rounded-full overflow-hidden ring-1 ring-black/[0.08] dark:ring-white/[0.12] shrink-0 mt-0.5 shadow-2xs">
                                            <img
                                                src="/davide_ai_assistant.svg"
                                                alt="Davide Chape AI"
                                                className="w-full h-full object-cover block"
                                            />
                                        </div>
                                        <div className="min-w-0 flex-1 w-full max-w-full sm:max-w-[86%] space-y-1.5">
                                            <div className="flex items-end gap-0 sm:gap-2">
                                                <div className="min-w-0 flex-1 w-full px-2.5 py-2.5 sm:px-4 sm:py-3 rounded-2xl sm:rounded-tl-md bg-white dark:bg-[#1C1C1E] border border-black/[0.075] dark:border-white/[0.09] shadow-2xs space-y-2.5">
                                                    {meta.attachment?.kind === 'image' && meta.attachment?.id && (
                                                        <div className="space-y-1.5">
                                                            <AssistantInlineImage
                                                                attachment={meta.attachment}
                                                                onZoom={(imgObj) => setLightboxImage(imgObj)}
                                                            />
                                                            <div className="flex items-center gap-1.5">
                                                                <button
                                                                    type="button"
                                                                    disabled={loadingDocId === meta.attachment.id}
                                                                    onClick={() => handleOpenOrDownloadAttachment(meta.attachment, { download: true })}
                                                                    className="inline-flex items-center gap-1.5 h-9 px-3 rounded-xl text-[12.5px] font-bold bg-[#F6F6F8] dark:bg-[#262629] border border-black/[0.08] dark:border-white/[0.12] text-[#1D1D1F] dark:text-[#F5F5F7] hover:border-[color:var(--tenant-bg)] cursor-pointer touch-manipulation"
                                                                >
                                                                    <Download className="w-3.5 h-3.5" />
                                                                    <span>{t('assistant.download_pdf', 'Télécharger')}</span>
                                                                </button>
                                                            </div>
                                                        </div>
                                                    )}
                                                    {meta.attachment?.kind === 'document' && (
                                                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 p-2.5 rounded-xl bg-[#F6F6F8] dark:bg-[#262629] border border-black/[0.07] dark:border-white/[0.1]">
                                                            <div className="flex items-center gap-2.5 min-w-0">
                                                                <div className="w-9 h-9 rounded-xl bg-rose-500/12 text-rose-600 dark:text-rose-400 flex items-center justify-center shrink-0">
                                                                    <FileText className="w-4.5 h-4.5" />
                                                                </div>
                                                                <div className="min-w-0">
                                                                    <div className="text-[13px] font-bold text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                                                                        {meta.attachment.filename || meta.filename || 'Devis.pdf'}
                                                                    </div>
                                                                    <div className="text-[11px] font-medium text-[#636366] dark:text-[#AEAEB2] tabular-nums">
                                                                        PDF{meta.attachment.size_bytes ? ` · ${formatFileSize(meta.attachment.size_bytes)}` : ''}
                                                                    </div>
                                                                </div>
                                                            </div>
                                                            <div className="flex items-center gap-1.5 shrink-0">
                                                                <button
                                                                    type="button"
                                                                    disabled={loadingDocId === meta.attachment.id}
                                                                    onClick={() => handleOpenOrDownloadAttachment(meta.attachment, { download: false })}
                                                                    style={{
                                                                        backgroundColor: 'var(--tenant-bg, #18181B)',
                                                                        color: 'var(--tenant-accent-fg, #FFFFFF)',
                                                                    }}
                                                                    className="inline-flex items-center gap-1.5 h-9 px-3 rounded-xl text-[12.5px] font-bold shadow-2xs hover:opacity-90 transition-opacity cursor-pointer touch-manipulation"
                                                                >
                                                                    {loadingDocId === meta.attachment.id ? (
                                                                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                                                    ) : (
                                                                        <Eye className="w-3.5 h-3.5" />
                                                                    )}
                                                                    <span>{t('assistant.open_pdf', 'Voir PDF')}</span>
                                                                </button>
                                                                <button
                                                                    type="button"
                                                                    disabled={loadingDocId === meta.attachment.id}
                                                                    onClick={() => handleOpenOrDownloadAttachment(meta.attachment, { download: true })}
                                                                    title={t('assistant.download_pdf', 'Télécharger')}
                                                                    className="inline-flex items-center justify-center w-9 h-9 rounded-xl bg-white dark:bg-[#1C1C1E] border border-black/[0.08] dark:border-white/[0.12] text-[#1D1D1F] dark:text-[#F5F5F7] hover:border-[color:var(--tenant-bg)] cursor-pointer touch-manipulation"
                                                                >
                                                                    <Download className="w-3.5 h-3.5" />
                                                                </button>
                                                            </div>
                                                        </div>
                                                    )}
                                                    {contact ? (
                                                        <div className="flex items-center justify-between gap-3 p-2.5 rounded-xl bg-[#F6F6F8] dark:bg-[#262629] border border-black/[0.06] dark:border-white/[0.08]">
                                                            <div className="min-w-0">
                                                                <div className="text-[13.5px] font-bold text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                                                                    {contact.name}
                                                                </div>
                                                                <div className="text-[12.5px] text-[#636366] dark:text-[#AEAEB2] flex items-center gap-1.5 mt-0.5 tabular-nums">
                                                                    <Phone className="w-3.5 h-3.5 shrink-0" />
                                                                    <span>{contact.phone}</span>
                                                                </div>
                                                            </div>
                                                            <button
                                                                type="button"
                                                                onClick={() => {
                                                                    navigator.clipboard?.writeText(contact.phone || '')
                                                                    showToast(t('common.copied', 'Copié'), 'success')
                                                                }}
                                                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[12px] font-bold bg-white dark:bg-[#1C1C1E] border border-black/[0.08] dark:border-white/[0.12] text-[#1D1D1F] dark:text-[#F5F5F7] cursor-pointer shrink-0"
                                                            >
                                                                <Copy className="w-3.5 h-3.5" />
                                                                <span>{t('common.copy', 'Copier')}</span>
                                                            </button>
                                                        </div>
                                                    ) : (
                                                        <RichAssistantText
                                                            text={msg.content}
                                                            onOpenInternal={(p) => navigate(p)}
                                                            openQuoteLabel={t('assistant.open_quote', 'Ouvrir la fiche')}
                                                        />
                                                    )}

                                                    {Array.isArray(meta.wo_quick_controls) && meta.wo_quick_controls.length > 0 && (
                                                        <div className="space-y-2 pt-2 border-t border-black/[0.06] dark:border-white/[0.08]">
                                                            {meta.wo_quick_controls.map((woCtrl) => {
                                                                const dpKey = `${msg.id}:${woCtrl.id}`
                                                                const isPickerOpen = openDatePickerKey === dpKey
                                                                const isChatOpen = openChatCardKey === dpKey
                                                                const curTeamLower = String(woCtrl.team_name || '').trim().toLowerCase()
                                                                const woClientLang = String(woCtrl.client_language || 'fr').toUpperCase()
                                                                return (
                                                                    <div
                                                                        key={woCtrl.id}
                                                                        className="rounded-2xl bg-[#F6F6F8] dark:bg-[#262629] border border-black/[0.06] dark:border-white/[0.08] px-2 py-2 sm:px-3 sm:py-2.5 space-y-2"
                                                                    >
                                                                        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1.5 sm:gap-2">
                                                                            <div className="min-w-0 flex-1 flex items-center gap-1.5 overflow-hidden">
                                                                                <button
                                                                                    type="button"
                                                                                    onClick={() => navigate(`/admin/work-orders/${woCtrl.id}`)}
                                                                                    style={{ color: 'var(--tenant-bg, #007BA7)' }}
                                                                                    className="text-[12px] font-extrabold hover:underline cursor-pointer shrink-0 tabular-nums whitespace-nowrap"
                                                                                >
                                                                                    {woCtrl.quote_number}
                                                                                </button>
                                                                                <span className="text-[11px] text-[#8E8E93] shrink-0">·</span>
                                                                                <span className="text-[12px] font-semibold text-[#48484A] dark:text-[#D1D1D6] truncate min-w-0">
                                                                                    {woCtrl.client_name}
                                                                                </span>
                                                                            </div>
                                                                            <div className="flex items-center justify-between sm:justify-end gap-1.5 shrink-0">
                                                                                <button
                                                                                    type="button"
                                                                                    disabled={sending}
                                                                                    onClick={() => {
                                                                                        if (isPickerOpen) {
                                                                                            setOpenDatePickerKey(null)
                                                                                        } else {
                                                                                            setOpenChatCardKey(null)
                                                                                            setOpenDatePickerKey(dpKey)
                                                                                            setDatePickerVal(
                                                                                                woCtrl.start_date ||
                                                                                                    new Date().toISOString().slice(0, 10)
                                                                                            )
                                                                                        }
                                                                                    }}
                                                                                    title={t('assistant.change_date', 'Changer la date')}
                                                                                    aria-label={t('assistant.change_date', 'Changer la date')}
                                                                                    style={
                                                                                        isPickerOpen
                                                                                            ? {
                                                                                                  backgroundColor: 'var(--tenant-bg, #18181B)',
                                                                                                  color: 'var(--tenant-accent-fg, #FFFFFF)',
                                                                                              }
                                                                                            : undefined
                                                                                    }
                                                                                    className={`inline-flex items-center justify-center ${
                                                                                        woCtrl.start_date_display
                                                                                            ? 'gap-1.5 h-8 px-2.5 sm:px-3 text-[11.5px] sm:text-[12px] font-bold tabular-nums whitespace-nowrap'
                                                                                            : 'w-8 h-8'
                                                                                    } rounded-full transition-all cursor-pointer touch-manipulation shrink-0 ${
                                                                                        isPickerOpen
                                                                                            ? 'shadow-2xs'
                                                                                            : 'bg-white dark:bg-[#1C1C1E] text-[#636366] dark:text-[#AEAEB2] border border-black/[0.08] dark:border-white/[0.12] hover:border-[color:var(--tenant-bg)] hover:text-[#1D1D1F] dark:hover:text-[#F5F5F7]'
                                                                                    }`}
                                                                                >
                                                                                    <CalendarDays className="w-3.5 h-3.5 shrink-0" />
                                                                                    {woCtrl.start_date_display ? (
                                                                                        <span className="text-[#1D1D1F] dark:text-[#F5F5F7]">{woCtrl.start_date_display}</span>
                                                                                    ) : null}
                                                                                </button>
                                                                                <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
                                                                                    {(woCtrl.site_address ||
                                                                                        (woCtrl.site_latitude != null &&
                                                                                            woCtrl.site_longitude != null)) && (
                                                                                        <a
                                                                                            href={
                                                                                                woCtrl.site_address
                                                                                                    ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(woCtrl.site_address)}`
                                                                                                    : `https://www.google.com/maps/search/?api=1&query=${woCtrl.site_latitude},${woCtrl.site_longitude}`
                                                                                            }
                                                                                            target="_blank"
                                                                                            rel="noopener noreferrer"
                                                                                            title={t('assistant.open_google_maps', 'Ouvrir dans Google Maps')}
                                                                                            aria-label={t('assistant.open_google_maps', 'Ouvrir dans Google Maps')}
                                                                                            className="inline-flex items-center justify-center w-8 h-8 rounded-full bg-white dark:bg-[#1C1C1E] text-[#636366] dark:text-[#AEAEB2] border border-black/[0.08] dark:border-white/[0.12] hover:border-[color:var(--tenant-bg)] hover:text-[color:var(--tenant-bg)] transition-colors cursor-pointer touch-manipulation shrink-0"
                                                                                        >
                                                                                            <MapPin className="w-3.5 h-3.5" />
                                                                                        </a>
                                                                                    )}
                                                                                    {!woCtrl.no_outreach && (
                                                                                        <>
                                                                                            <button
                                                                                                type="button"
                                                                                                disabled={sendingTrackWoId === woCtrl.id}
                                                                                                onClick={() => handleSendLiveTrackCard(woCtrl)}
                                                                                                title={t('assistant.send_live_track_title', 'Envoyer le lien de suivi en direct')}
                                                                                                aria-label={t('assistant.send_live_track_title', 'Envoyer le lien de suivi en direct')}
                                                                                                className="inline-flex items-center justify-center w-8 h-8 rounded-full bg-white dark:bg-[#1C1C1E] text-[#636366] dark:text-[#AEAEB2] border border-black/[0.08] dark:border-white/[0.12] hover:border-[color:var(--tenant-bg)] hover:text-[color:var(--tenant-bg)] transition-colors cursor-pointer touch-manipulation disabled:opacity-50 shrink-0"
                                                                                            >
                                                                                                {sendingTrackWoId === woCtrl.id ? (
                                                                                                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                                                                                ) : (
                                                                                                    <Radio className="w-3.5 h-3.5" />
                                                                                                )}
                                                                                            </button>
                                                                                            <button
                                                                                                type="button"
                                                                                                onClick={() => {
                                                                                                    if (isChatOpen) {
                                                                                                        setOpenChatCardKey(null)
                                                                                                    } else {
                                                                                                        setOpenDatePickerKey(null)
                                                                                                        setOpenChatCardKey(dpKey)
                                                                                                        setCardChatText('')
                                                                                                    }
                                                                                                }}
                                                                                                title={t('assistant.wo_chat_btn', 'Chat client du devis')}
                                                                                                aria-label={t('assistant.wo_chat_btn', 'Chat client du devis')}
                                                                                                style={
                                                                                                    isChatOpen
                                                                                                        ? {
                                                                                                              backgroundColor: 'var(--tenant-bg, #18181B)',
                                                                                                              color: 'var(--tenant-accent-fg, #FFFFFF)',
                                                                                                          }
                                                                                                        : undefined
                                                                                                }
                                                                                                className={`inline-flex items-center justify-center w-8 h-8 rounded-full transition-colors cursor-pointer touch-manipulation shrink-0 ${
                                                                                                    isChatOpen
                                                                                                        ? 'shadow-2xs'
                                                                                                        : 'bg-white dark:bg-[#1C1C1E] text-[#636366] dark:text-[#AEAEB2] border border-black/[0.08] dark:border-white/[0.12] hover:border-[color:var(--tenant-bg)] hover:text-[color:var(--tenant-bg)]'
                                                                                                }`}
                                                                                            >
                                                                                                <MessageCircle className="w-3.5 h-3.5" />
                                                                                            </button>
                                                                                        </>
                                                                                    )}
                                                                                    <button
                                                                                        type="button"
                                                                                        onClick={() => navigate(`/admin/work-orders/${woCtrl.id}`)}
                                                                                        title={t('assistant.open_quote', 'Ouvrir la fiche')}
                                                                                        className="inline-flex items-center justify-center w-8 h-8 rounded-full bg-white dark:bg-[#1C1C1E] text-[#636366] dark:text-[#AEAEB2] border border-black/[0.08] dark:border-white/[0.12] hover:border-[color:var(--tenant-bg)] hover:text-[#1D1D1F] dark:hover:text-[#F5F5F7] cursor-pointer touch-manipulation shrink-0"
                                                                                    >
                                                                                        <ExternalLink className="w-3.5 h-3.5" />
                                                                                    </button>
                                                                                </div>
                                                                            </div>
                                                                        </div>

                                                                        {isPickerOpen && (
                                                                            <div className="flex items-center gap-1.5 pt-0.5">
                                                                                <input
                                                                                    type="date"
                                                                                    value={datePickerVal}
                                                                                    onChange={(e) => setDatePickerVal(e.target.value)}
                                                                                    className="h-9 flex-1 min-w-0 px-3 rounded-full bg-white dark:bg-[#1C1C1E] border border-black/[0.1] dark:border-white/[0.14] text-[13px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7] tabular-nums"
                                                                                />
                                                                                <button
                                                                                    type="button"
                                                                                    disabled={sending || !datePickerVal}
                                                                                    onClick={() => {
                                                                                        const parts = String(datePickerVal || '').split('-')
                                                                                        if (parts.length !== 3) return
                                                                                        const dmy = `${parts[2]}.${parts[1]}.${parts[0]}`
                                                                                        setOpenDatePickerKey(null)
                                                                                        sendPayload({
                                                                                            textVal: `Mută ${woCtrl.quote_number} pe ${dmy}`,
                                                                                        })
                                                                                    }}
                                                                                    style={{
                                                                                        backgroundColor: 'var(--tenant-bg, #18181B)',
                                                                                        color: 'var(--tenant-accent-fg, #FFFFFF)',
                                                                                    }}
                                                                                    className="inline-flex items-center gap-1 h-9 px-3.5 rounded-full text-[12px] font-bold shadow-2xs hover:opacity-90 cursor-pointer touch-manipulation disabled:opacity-50"
                                                                                >
                                                                                    <Check className="w-3.5 h-3.5 shrink-0" />
                                                                                    <span>{t('common.apply', 'Appliquer')}</span>
                                                                                </button>
                                                                                <button
                                                                                    type="button"
                                                                                    onClick={() => setOpenDatePickerKey(null)}
                                                                                    title={t('common.cancel', 'Annuler')}
                                                                                    className="inline-flex items-center justify-center w-8 h-8 rounded-full bg-white dark:bg-[#1C1C1E] border border-black/[0.08] dark:border-white/[0.12] text-[#636366] dark:text-[#AEAEB2] cursor-pointer touch-manipulation"
                                                                                >
                                                                                    <X className="w-3.5 h-3.5" />
                                                                                </button>
                                                                            </div>
                                                                        )}

                                                                        {isChatOpen && (
                                                                            <form
                                                                                onSubmit={(e) => {
                                                                                    e.preventDefault()
                                                                                    handleSendCardChatMessage(woCtrl)
                                                                                }}
                                                                                className="flex items-center gap-1.5 pt-0.5"
                                                                            >
                                                                                <input
                                                                                    type="text"
                                                                                    value={cardChatText}
                                                                                    onChange={(e) => setCardChatText(e.target.value)}
                                                                                    placeholder={t(
                                                                                        'assistant.wo_chat_placeholder',
                                                                                        'Message pour {{client}} (traduit auto en {{lang}})...',
                                                                                        { client: woCtrl.client_name || 'Client', lang: woClientLang }
                                                                                    )}
                                                                                    className="h-9 flex-1 min-w-0 px-3.5 rounded-full bg-white dark:bg-[#1C1C1E] border border-black/[0.1] dark:border-white/[0.14] text-[13px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7] placeholder:text-[#8E8E93] focus:outline-none focus:border-[color:var(--tenant-bg)]"
                                                                                />
                                                                                <button
                                                                                    type="submit"
                                                                                    disabled={sendingCardChatWoId === woCtrl.id || !cardChatText.trim()}
                                                                                    style={{
                                                                                        backgroundColor: 'var(--tenant-bg, #18181B)',
                                                                                        color: 'var(--tenant-accent-fg, #FFFFFF)',
                                                                                    }}
                                                                                    className="inline-flex items-center justify-center gap-1 h-9 px-3.5 rounded-full text-[12px] font-bold shadow-2xs hover:opacity-90 cursor-pointer touch-manipulation disabled:opacity-50 shrink-0"
                                                                                >
                                                                                    {sendingCardChatWoId === woCtrl.id ? (
                                                                                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                                                                    ) : (
                                                                                        <Send className="w-3.5 h-3.5 shrink-0" />
                                                                                    )}
                                                                                    <span>{t('common.send', 'Envoyer')}</span>
                                                                                </button>
                                                                                <button
                                                                                    type="button"
                                                                                    onClick={() => setOpenChatCardKey(null)}
                                                                                    title={t('common.cancel', 'Annuler')}
                                                                                    className="inline-flex items-center justify-center w-8 h-8 rounded-full bg-white dark:bg-[#1C1C1E] border border-black/[0.08] dark:border-white/[0.12] text-[#636366] dark:text-[#AEAEB2] cursor-pointer touch-manipulation shrink-0"
                                                                                >
                                                                                    <X className="w-3.5 h-3.5" />
                                                                                </button>
                                                                            </form>
                                                                        )}

                                                                        {((Array.isArray(woCtrl.team_items) && woCtrl.team_items.length > 0) ||
                                                                            (Array.isArray(woCtrl.teams) && woCtrl.teams.length > 0)) && (() => {
                                                                            const teamList =
                                                                                Array.isArray(woCtrl.team_items) && woCtrl.team_items.length > 0
                                                                                    ? woCtrl.team_items
                                                                                    : woCtrl.teams.map((nm) => ({ name: nm, color: null }))
                                                                            const gridColsCls =
                                                                                teamList.length <= 2
                                                                                    ? 'grid-cols-2'
                                                                                    : teamList.length === 3
                                                                                      ? 'grid-cols-3'
                                                                                      : teamList.length === 4
                                                                                        ? 'grid-cols-4'
                                                                                        : teamList.length === 5
                                                                                          ? 'grid-cols-5'
                                                                                          : 'grid-cols-3 sm:grid-cols-6'
                                                                            return (
                                                                                <div className="flex items-center gap-1.5">
                                                                                    <div className={`flex-1 min-w-0 grid ${gridColsCls} gap-1 sm:gap-1.5`}>
                                                                                        {teamList.map((tmItem) => {
                                                                                            const tmLabel = String(tmItem.name || '').trim()
                                                                                            const tmColor = tmItem.color || ''
                                                                                            const isActiveTeam =
                                                                                                Boolean(curTeamLower) &&
                                                                                                curTeamLower === tmLabel.toLowerCase()
                                                                                            return (
                                                                                                <button
                                                                                                    key={tmLabel}
                                                                                                    type="button"
                                                                                                    disabled={sending}
                                                                                                    onClick={() =>
                                                                                                        sendPayload({
                                                                                                            textVal: `Pune ${woCtrl.quote_number} la Echipa ${tmLabel}`,
                                                                                                        })
                                                                                                    }
                                                                                                    style={
                                                                                                        isActiveTeam
                                                                                                            ? {
                                                                                                                  backgroundColor:
                                                                                                                      'var(--tenant-bg, #18181B)',
                                                                                                                  color: 'var(--tenant-accent-fg, #FFFFFF)',
                                                                                                              }
                                                                                                            : undefined
                                                                                                    }
                                                                                                    className={`w-full min-w-0 inline-flex items-center justify-center gap-1 sm:gap-1.5 h-8 px-1 sm:px-2 rounded-full text-[10.5px] sm:text-[12px] font-bold whitespace-nowrap transition-all cursor-pointer touch-manipulation disabled:opacity-50 ${
                                                                                                        isActiveTeam
                                                                                                            ? 'shadow-2xs'
                                                                                                            : 'bg-white dark:bg-[#1C1C1E] text-[#1D1D1F] dark:text-[#F5F5F7] border border-black/[0.08] dark:border-white/[0.12] hover:border-[color:var(--tenant-bg)]'
                                                                                                    }`}
                                                                                                >
                                                                                                    {tmColor ? (
                                                                                                        <span
                                                                                                            aria-hidden="true"
                                                                                                            style={{ backgroundColor: tmColor }}
                                                                                                            className={`w-2 h-2 sm:w-2.5 sm:h-2.5 rounded-full shrink-0 ${
                                                                                                                isActiveTeam
                                                                                                                    ? 'ring-2 ring-white/90'
                                                                                                                    : 'ring-1 ring-black/15 dark:ring-white/20'
                                                                                                            }`}
                                                                                                        />
                                                                                                    ) : (
                                                                                                        <Truck className="w-3 h-3 shrink-0 opacity-65" />
                                                                                                    )}
                                                                                                    <span className="truncate">{tmLabel}</span>
                                                                                                </button>
                                                                                            )
                                                                                        })}
                                                                                    </div>
                                                                                    <button
                                                                                        type="button"
                                                                                        disabled={deletingWoId === woCtrl.id}
                                                                                        onClick={() => handleDeleteWorkOrderCard(woCtrl)}
                                                                                        title={t('assistant.delete_wo_title', 'Supprimer le devis')}
                                                                                        aria-label={t('assistant.delete_wo_title', 'Supprimer le devis')}
                                                                                        className="inline-flex items-center justify-center w-8 h-8 rounded-full bg-rose-50/70 dark:bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/60 hover:bg-rose-500/20 hover:border-rose-500 transition-colors cursor-pointer touch-manipulation disabled:opacity-50 shrink-0"
                                                                                    >
                                                                                        {deletingWoId === woCtrl.id ? (
                                                                                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                                                                        ) : (
                                                                                            <Trash2 className="w-3.5 h-3.5" />
                                                                                        )}
                                                                                    </button>
                                                                                </div>
                                                                            )
                                                                        })()}
                                                                    </div>
                                                                )
                                                            })}
                                                        </div>
                                                    )}

                                                    {actions.length > 0 && (() => {
                                                        const mainActions = actions.filter((a) => !a.is_team && !a.dot_color)
                                                        const teamActions = actions.filter((a) => a.is_team || a.dot_color)
                                                        const actGridCls =
                                                            mainActions.length === 1
                                                                ? 'grid-cols-1 sm:grid-cols-2'
                                                                : mainActions.length === 2
                                                                  ? 'grid-cols-2'
                                                                  : mainActions.length === 3
                                                                    ? 'grid-cols-1 sm:grid-cols-3'
                                                                    : mainActions.length === 4
                                                                      ? 'grid-cols-2 sm:grid-cols-4'
                                                                      : 'grid-cols-2 sm:grid-cols-3'
                                                        const teamGridCls =
                                                            teamActions.length <= 2
                                                                ? 'grid-cols-2'
                                                                : teamActions.length === 3
                                                                  ? 'grid-cols-3'
                                                                  : teamActions.length === 4
                                                                    ? 'grid-cols-4'
                                                                    : teamActions.length === 5
                                                                      ? 'grid-cols-5'
                                                                      : 'grid-cols-3 sm:grid-cols-6'
                                                        return (
                                                            <div className="space-y-1.5 pt-2 border-t border-black/[0.06] dark:border-white/[0.08]">
                                                                {mainActions.length > 0 && (
                                                                    <div className={`grid ${actGridCls} gap-1.5`}>
                                                                        {mainActions.map((act, aIdx) => {
                                                                            const AIcon = ACTION_ICONS[act.icon] || Check
                                                                            const isPrimary = act.variant === 'primary'
                                                                            const isDanger = act.variant === 'danger'
                                                                            const isDraftPdfLoading = Boolean(
                                                                                act.preview_draft_id && loadingDocId === `draft-${act.preview_draft_id}`
                                                                            )
                                                                            return (
                                                                                <button
                                                                                    key={aIdx}
                                                                                    type="button"
                                                                                    disabled={sending || isDraftPdfLoading}
                                                                                    onClick={() => {
                                                                                        if (act.preview_draft_id) {
                                                                                            handlePreviewDraftPdf(act.preview_draft_id)
                                                                                        } else if (act.reorder_date) {
                                                                                            openDayReorderModal(act.reorder_date)
                                                                                        } else if (act.prefill) {
                                                                                            setInputText(act.prefill)
                                                                                            setTimeout(() => {
                                                                                                textareaRef.current?.focus()
                                                                                                autoResizeTextarea()
                                                                                            }, 30)
                                                                                        } else if (act.href) {
                                                                                            navigate(act.href)
                                                                                        } else if (act.cmd) {
                                                                                            sendPayload({ textVal: act.cmd })
                                                                                        }
                                                                                    }}
                                                                                    style={
                                                                                        isPrimary
                                                                                            ? {
                                                                                                  backgroundColor: 'var(--tenant-bg, #18181B)',
                                                                                                  color: 'var(--tenant-accent-fg, #FFFFFF)',
                                                                                              }
                                                                                            : undefined
                                                                                    }
                                                                                    className={`w-full min-w-0 inline-flex items-center justify-center gap-1.5 h-9 px-2.5 rounded-full text-[12px] font-bold whitespace-nowrap transition-all cursor-pointer touch-manipulation disabled:opacity-50 ${
                                                                                        isPrimary
                                                                                            ? 'shadow-xs hover:opacity-90'
                                                                                            : isDanger
                                                                                              ? 'bg-rose-500/10 text-rose-700 dark:text-rose-400 hover:bg-rose-500/20'
                                                                                              : 'bg-[#F6F6F8] dark:bg-[#262629] text-[#1D1D1F] dark:text-[#F5F5F7] border border-black/[0.07] dark:border-white/[0.1] hover:border-[color:var(--tenant-bg)]'
                                                                                    }`}
                                                                                >
                                                                                    {isDraftPdfLoading ? (
                                                                                        <Loader2 className="w-3.5 h-3.5 shrink-0 animate-spin" />
                                                                                    ) : (
                                                                                        <AIcon className="w-3.5 h-3.5 shrink-0" />
                                                                                    )}
                                                                                    <span className="truncate">{translateActionLabel(act)}</span>
                                                                                </button>
                                                                            )
                                                                        })}
                                                                    </div>
                                                                )}
                                                                {teamActions.length > 0 && (
                                                                    <div className={`grid ${teamGridCls} gap-1 sm:gap-1.5`}>
                                                                        {teamActions.map((act, tIdx) => (
                                                                            <button
                                                                                key={act.cmd || tIdx}
                                                                                type="button"
                                                                                disabled={sending}
                                                                                onClick={() => act.cmd && sendPayload({ textVal: act.cmd })}
                                                                                className="w-full min-w-0 inline-flex items-center justify-center gap-1 sm:gap-1.5 h-8 px-1 sm:px-2 rounded-full text-[10.5px] sm:text-[12px] font-bold whitespace-nowrap transition-all cursor-pointer touch-manipulation disabled:opacity-50 bg-white dark:bg-[#1C1C1E] text-[#1D1D1F] dark:text-[#F5F5F7] border border-black/[0.08] dark:border-white/[0.12] hover:border-[color:var(--tenant-bg)]"
                                                                            >
                                                                                {act.dot_color ? (
                                                                                    <span
                                                                                        aria-hidden="true"
                                                                                        style={{ backgroundColor: act.dot_color }}
                                                                                        className="w-2 h-2 sm:w-2.5 sm:h-2.5 rounded-full shrink-0 ring-1 ring-black/15 dark:ring-white/20"
                                                                                    />
                                                                                ) : (
                                                                                    <Truck className="w-3 h-3 shrink-0 opacity-65" />
                                                                                )}
                                                                                <span className="truncate">{act.label}</span>
                                                                            </button>
                                                                        ))}
                                                                    </div>
                                                                )}
                                                            </div>
                                                        )
                                                    })()}
                                                </div>

                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        unlockAudioForIOS()
                                                        speakMessage(msg)
                                                    }}
                                                    title={
                                                        speakingMsgId === msg.id
                                                            ? t('assistant.stop_audio', 'Arrêter')
                                                            : t('assistant.listen', 'Écouter')
                                                    }
                                                    style={
                                                        speakingMsgId === msg.id || loadingTtsId === msg.id
                                                            ? {
                                                                  backgroundColor: 'var(--tenant-bg, #18181B)',
                                                                  color: 'var(--tenant-accent-fg, #FFFFFF)',
                                                              }
                                                            : undefined
                                                    }
                                                    className={`hidden sm:inline-flex items-center justify-center gap-1.5 h-9 px-3.5 rounded-full text-[12.5px] font-bold transition-all cursor-pointer touch-manipulation shrink-0 ${
                                                        speakingMsgId === msg.id || loadingTtsId === msg.id
                                                            ? 'shadow-xs'
                                                            : 'bg-white dark:bg-[#1C1C1E] border border-black/[0.08] dark:border-white/[0.11] text-[#48484A] dark:text-[#E5E5EA] hover:border-[color:var(--tenant-bg)] hover:text-[color:var(--tenant-bg)] shadow-2xs'
                                                    }`}
                                                >
                                                    {loadingTtsId === msg.id ? (
                                                        <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                                                    ) : speakingMsgId === msg.id ? (
                                                        <Square className="w-3.5 h-3.5 fill-current shrink-0" />
                                                    ) : (
                                                        <Volume2 className="w-4 h-4 shrink-0" />
                                                    )}
                                                    <span>
                                                        {speakingMsgId === msg.id
                                                            ? t('assistant.stop_audio', 'Arrêter')
                                                            : t('assistant.listen', 'Écouter')}
                                                    </span>
                                                </button>
                                            </div>

                                            <div className="flex flex-wrap items-center gap-3 px-1 text-[11px] text-[#8E8E93]">
                                                <span className="tabular-nums">{formatMsgTime(msg.created_at)}</span>
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        unlockAudioForIOS()
                                                        speakMessage(msg)
                                                    }}
                                                    className={`sm:hidden inline-flex items-center gap-1 font-semibold transition-colors cursor-pointer touch-manipulation ${
                                                        speakingMsgId === msg.id || loadingTtsId === msg.id
                                                            ? 'text-[color:var(--tenant-bg)]'
                                                            : 'hover:text-[#1D1D1F] dark:hover:text-[#F5F5F7]'
                                                    }`}
                                                >
                                                    {loadingTtsId === msg.id ? (
                                                        <Loader2 className="w-3 h-3 animate-spin" />
                                                    ) : speakingMsgId === msg.id ? (
                                                        <Square className="w-2.5 h-2.5 fill-current" />
                                                    ) : (
                                                        <Volume2 className="w-3 h-3" />
                                                    )}
                                                    <span>
                                                        {speakingMsgId === msg.id
                                                            ? t('assistant.stop_audio', 'Arrêter')
                                                            : t('assistant.listen', 'Écouter')}
                                                    </span>
                                                </button>
                                                {meta.model_used && (
                                                    <span className="font-medium opacity-75 hidden sm:inline">{meta.model_used}</span>
                                                )}
                                                {msg.content && (
                                                    <button
                                                        type="button"
                                                        onClick={() => handleCopyMessage(msg)}
                                                        title={t('common.copy', 'Copier')}
                                                        className="inline-flex items-center gap-1 hover:text-[#1D1D1F] dark:hover:text-[#F5F5F7] transition-colors cursor-pointer touch-manipulation"
                                                    >
                                                        {copiedMsgId === msg.id ? (
                                                            <Check className="w-3 h-3 text-emerald-500" />
                                                        ) : (
                                                            <Copy className="w-3 h-3" />
                                                        )}
                                                        <span>{t('common.copy', 'Copier')}</span>
                                                    </button>
                                                )}
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        setQuotedMsg(msg)
                                                        textareaRef.current?.focus()
                                                    }}
                                                    className="inline-flex items-center gap-1 hover:text-[#1D1D1F] dark:hover:text-[#F5F5F7] transition-colors cursor-pointer touch-manipulation"
                                                >
                                                    <Reply className="w-3 h-3" />
                                                    <span>{t('assistant.reply', 'Répondre')}</span>
                                                </button>
                                            </div>
                                        </div>
                                    </div>
                                )
                            })}

                            {sending && (
                                <div className="flex items-start gap-2.5 sm:gap-3">
                                    <div className="w-8 h-8 rounded-full overflow-hidden ring-2 ring-[color:var(--tenant-bg)]/50 animate-pulse shrink-0">
                                        <img
                                            src="/davide_ai_assistant.svg"
                                            alt="Davide Chape AI"
                                            className="w-full h-full object-cover block"
                                        />
                                    </div>
                                    <div className="px-4 py-3 rounded-2xl rounded-tl-md bg-white dark:bg-[#1C1C1E] border border-black/[0.075] dark:border-white/[0.09] text-[13.5px] text-[#636366] dark:text-[#AEAEB2] flex items-center gap-2">
                                        <Loader2 className="w-3.5 h-3.5 animate-spin text-[color:var(--tenant-bg)] shrink-0" />
                                        <span>{t('assistant.thinking', 'L’assistant analyse votre demande...')}</span>
                                    </div>
                                </div>
                            )}
                        </div>
                    )}
                </div>

                {/* Pro Composer Dock — Giant Car Voice Mode OR Clean WhatsApp-Style Mobile/Desktop Composer */}
                <div
                    className={`shrink-0 border-t border-black/[0.075] dark:border-white/[0.085] bg-white dark:bg-[#1C1C1E] ${
                        carMode
                            ? 'px-4 pt-3 pb-[max(env(safe-area-inset-bottom),16px)]'
                            : 'px-2.5 sm:px-5 pt-2 pb-[max(env(safe-area-inset-bottom),10px)] sm:py-3'
                    }`}
                >
                    <input
                        ref={fileInputRef}
                        type="file"
                        multiple
                        accept="image/*,application/pdf,.pdf,.doc,.docx,.xls,.xlsx,.csv,.txt"
                        onChange={handleImageSelect}
                        className="hidden"
                    />
                    <input
                        ref={wappyFileInputRef}
                        type="file"
                        multiple
                        accept="image/*,application/pdf,.pdf"
                        onChange={handleWappyFileSelect}
                        className="hidden"
                    />
                    <div className="max-w-3xl mx-auto space-y-2">
                        {quotedMsg && (
                            <div className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-xl bg-[#F6F6F8] dark:bg-[#262629] border-l-2 border-[color:var(--tenant-bg)] text-[12px] text-[#48484A] dark:text-[#AEAEB2]">
                                <span className="truncate flex-1">{quotedMsg.content}</span>
                                <button
                                    type="button"
                                    onClick={() => setQuotedMsg(null)}
                                    className="p-1 hover:text-[#1D1D1F] dark:hover:text-white cursor-pointer shrink-0"
                                >
                                    <X className="w-3.5 h-3.5" />
                                </button>
                            </div>
                        )}

                        {pendingImages.length > 0 && (
                            <div className="flex items-center gap-2.5 overflow-x-auto pt-2.5 pb-1 px-1">
                                {pendingImages.map((item, idx) => (
                                    <div key={item.id} className="relative shrink-0">
                                        <img
                                            src={item.url}
                                            alt={`Preview ${idx + 1}`}
                                            className="w-14 h-14 rounded-xl object-cover border border-black/10 dark:border-white/15 bg-black/5"
                                        />
                                        <span className="absolute bottom-1 left-1 min-w-[16px] h-4 px-1 rounded-full bg-black/65 text-white text-[10px] font-bold flex items-center justify-center tabular-nums">
                                            {idx + 1}
                                        </span>
                                        <button
                                            type="button"
                                            onClick={() => {
                                                URL.revokeObjectURL(item.url)
                                                setPendingImages((prev) => prev.filter((p) => p.id !== item.id))
                                            }}
                                            className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-[#1D1D1F] text-white dark:bg-[#F5F5F7] dark:text-[#1D1D1F] flex items-center justify-center shadow-xs cursor-pointer"
                                        >
                                            <X className="w-3 h-3" />
                                        </button>
                                    </div>
                                ))}
                                {pendingImages.length < 10 && (
                                    <button
                                        type="button"
                                        onClick={() => fileInputRef.current?.click()}
                                        title={t('assistant.add_more_images', 'Ajouter des photos')}
                                        className="no-pill w-14 h-14 rounded-xl border border-dashed border-black/20 dark:border-white/25 bg-[#F6F6F8] dark:bg-[#262629] text-[#636366] dark:text-[#AEAEB2] flex flex-col items-center justify-center shrink-0 cursor-pointer hover:border-[color:var(--tenant-bg)]"
                                    >
                                        <Plus className="w-4 h-4" />
                                        <span className="text-[9.5px] font-bold tabular-nums">{pendingImages.length}/10</span>
                                    </button>
                                )}
                            </div>
                        )}

                        {pendingDoc && (
                            <div className="flex items-center gap-2.5 px-3 py-2 rounded-xl bg-[#F6F6F8] dark:bg-[#262629] border border-black/[0.07] dark:border-white/[0.1] w-fit max-w-full">
                                <div className="w-9 h-9 rounded-lg bg-rose-500/12 text-rose-600 dark:text-rose-400 flex items-center justify-center shrink-0">
                                    <FileText className="w-4.5 h-4.5" />
                                </div>
                                <div className="min-w-0">
                                    <div className="text-[12.5px] font-bold text-[#1D1D1F] dark:text-[#F5F5F7] max-w-[220px] truncate">
                                        {pendingDoc.name}
                                    </div>
                                    <div className="text-[11px] text-[#636366] dark:text-[#AEAEB2] tabular-nums">
                                        {formatFileSize(pendingDoc.size)}
                                    </div>
                                </div>
                                <button
                                    type="button"
                                    onClick={() => setPendingDoc(null)}
                                    className="p-1 rounded-lg hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer shrink-0"
                                >
                                    <X className="w-3.5 h-3.5" />
                                </button>
                            </div>
                        )}

                        {carMode && !carKeyboardOpen ? (
                            <div className="space-y-2.5">
                                {isRecording ? (
                                    <div className="flex items-center gap-2.5">
                                        <button
                                            type="button"
                                            onClick={handleCancelRecording}
                                            className="h-[58px] w-[58px] rounded-full bg-rose-500/12 text-rose-600 dark:text-rose-400 border border-rose-500/25 font-extrabold text-[15px] flex items-center justify-center shrink-0 cursor-pointer touch-manipulation active:scale-[0.98]"
                                        >
                                            <X className="w-6 h-6" />
                                        </button>
                                        <button
                                            type="button"
                                            onClick={handleToggleRecording}
                                            className="flex-1 h-[58px] rounded-full bg-rose-600 text-white font-black text-[18px] flex items-center justify-center gap-3 shadow-lg shadow-rose-600/30 animate-pulse cursor-pointer touch-manipulation active:scale-[0.99]"
                                        >
                                            <Square className="w-5 h-5 fill-current shrink-0" />
                                            <span className="tabular-nums">
                                                {t('assistant.send_voice', 'Envoyer')} · {formatDuration(recordSec)}
                                            </span>
                                        </button>
                                    </div>
                                ) : (pendingImages.length > 0 || pendingDoc) ? (
                                    <div className="flex items-center gap-2.5">
                                        <button
                                            type="button"
                                            disabled={sending}
                                            onClick={() => {
                                                stopSpeaking()
                                                unlockAudioForIOS()
                                                sendPayload({
                                                    textVal: inputText,
                                                    imageFiles: pendingImages.map((it) => it.file),
                                                    docFile: pendingDoc,
                                                })
                                            }}
                                            style={{
                                                backgroundColor: 'var(--tenant-bg, #18181B)',
                                                color: 'var(--tenant-accent-fg, #FFFFFF)',
                                            }}
                                            className="flex-1 h-[58px] rounded-full font-black text-[17px] flex items-center justify-center gap-2.5 shadow-lg active:scale-[0.98] transition-transform cursor-pointer touch-manipulation disabled:opacity-55"
                                        >
                                            {sending ? (
                                                <>
                                                    <Loader2 className="w-5 h-5 animate-spin shrink-0" />
                                                    <span>{t('assistant.thinking_short', 'Se procesează...')}</span>
                                                </>
                                            ) : (
                                                <>
                                                    <Send className="w-5 h-5 shrink-0" />
                                                    <span>
                                                        {pendingImages.length > 1
                                                            ? t('assistant.send_images_count', 'Envoyer ({{count}} photos)', { count: pendingImages.length })
                                                            : pendingImages.length === 1
                                                              ? t('assistant.send_one_image', 'Envoyer la photo')
                                                              : t('assistant.send_file', 'Envoyer le fichier')}
                                                    </span>
                                                </>
                                            )}
                                        </button>
                                        <button
                                            type="button"
                                            disabled={sending}
                                            onClick={() => {
                                                stopSpeaking()
                                                unlockAudioForIOS()
                                                handleToggleRecording()
                                            }}
                                            title={t('assistant.record_voice_with_files', 'Dicter un message avec les fichiers')}
                                            className="w-[58px] h-[58px] rounded-full bg-[#F6F6F8] dark:bg-[#262629] border border-black/[0.1] dark:border-white/[0.14] text-[color:var(--tenant-bg)] flex items-center justify-center shrink-0 cursor-pointer touch-manipulation active:scale-[0.98] disabled:opacity-45"
                                        >
                                            <Mic className="w-6 h-6" />
                                        </button>
                                    </div>
                                ) : (
                                    <button
                                        type="button"
                                        disabled={sending}
                                        onClick={() => {
                                            stopSpeaking()
                                            unlockAudioForIOS()
                                            handleToggleRecording()
                                        }}
                                        style={{
                                            backgroundColor: 'var(--tenant-bg, #18181B)',
                                            color: 'var(--tenant-accent-fg, #FFFFFF)',
                                        }}
                                        className="w-full h-[58px] rounded-full font-black text-[18px] flex items-center justify-center gap-3 shadow-lg active:scale-[0.98] transition-transform cursor-pointer touch-manipulation disabled:opacity-55"
                                    >
                                        {sending ? (
                                            <>
                                                <Loader2 className="w-6 h-6 animate-spin shrink-0" />
                                                <span>{t('assistant.thinking_short', 'Se procesează...')}</span>
                                            </>
                                        ) : speakingMsgId ? (
                                            <>
                                                <Square className="w-5 h-5 fill-current shrink-0" />
                                                <span>{t('assistant.car_stop_and_speak', 'Oprește și vorbește')}</span>
                                            </>
                                        ) : (
                                            <>
                                                <Mic className="w-6 h-6 shrink-0" />
                                                <span>{t('assistant.speak_now', 'Apasă și vorbește')}</span>
                                            </>
                                        )}
                                    </button>
                                )}

                                <div className="grid grid-cols-3 gap-2">
                                    <button
                                        type="button"
                                        disabled={sending || gpsLoading}
                                        onClick={handleShareGps}
                                        className="h-11 rounded-full bg-[#F6F6F8] dark:bg-[#262629] border border-black/[0.07] dark:border-white/[0.1] text-[#1D1D1F] dark:text-[#F5F5F7] text-[13px] font-bold flex items-center justify-center gap-1.5 cursor-pointer touch-manipulation active:scale-[0.98] disabled:opacity-45"
                                    >
                                        {gpsLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <MapPin className="w-4 h-4 text-[color:var(--tenant-bg)]" />}
                                        <span>GPS</span>
                                    </button>
                                    <button
                                        type="button"
                                        disabled={sending}
                                        onClick={() => fileInputRef.current?.click()}
                                        className="h-11 rounded-full bg-[#F6F6F8] dark:bg-[#262629] border border-black/[0.07] dark:border-white/[0.1] text-[#1D1D1F] dark:text-[#F5F5F7] text-[13px] font-bold flex items-center justify-center gap-1.5 cursor-pointer touch-manipulation active:scale-[0.98] disabled:opacity-45"
                                    >
                                        <Paperclip className="w-4 h-4 text-[color:var(--tenant-bg)]" />
                                        <span>{t('assistant.attach_short', 'Poză / PDF')}</span>
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setCarKeyboardOpen(true)
                                            setTimeout(() => textareaRef.current?.focus(), 60)
                                        }}
                                        className="h-11 rounded-full bg-[#F6F6F8] dark:bg-[#262629] border border-black/[0.07] dark:border-white/[0.1] text-[#1D1D1F] dark:text-[#F5F5F7] text-[13px] font-bold flex items-center justify-center gap-1.5 cursor-pointer touch-manipulation active:scale-[0.98]"
                                    >
                                        <Keyboard className="w-4 h-4 text-[color:var(--tenant-bg)]" />
                                        <span>{t('assistant.type_short', 'Scrie')}</span>
                                    </button>
                                </div>
                                <button
                                    type="button"
                                    disabled={sending}
                                    onClick={() => wappyFileInputRef.current?.click()}
                                    title={t('assistant.wappy_btn_title', 'Importer depuis Wappy directement dans Devis en attente (client BV ISOFLEX)')}
                                    className="w-full h-11 rounded-full bg-[color:var(--tenant-accent-subtle)] border border-[color:var(--tenant-accent-border)] text-[#1D1D1F] dark:text-[#F5F5F7] text-[13px] font-bold flex items-center justify-center gap-2 cursor-pointer touch-manipulation active:scale-[0.98] disabled:opacity-45"
                                >
                                    <ImagePlus className="w-4 h-4 text-[color:var(--tenant-bg)] shrink-0" />
                                    <span className="truncate">{t('assistant.wappy_btn', 'Ajouter Wappy → Devis')}</span>
                                </button>
                            </div>
                        ) : isRecording ? (
                            <div className="flex items-center justify-between gap-2.5 px-3.5 py-2.5 rounded-2xl bg-rose-500/10 border border-rose-500/30">
                                <div className="flex items-center gap-2">
                                    <span className="w-2.5 h-2.5 rounded-full bg-rose-600 animate-pulse" />
                                    <span className="text-[14px] font-bold text-rose-700 dark:text-rose-400 tabular-nums">
                                        {t('assistant.recording', 'Enregistrement')} · {formatDuration(recordSec)}
                                    </span>
                                </div>
                                <div className="flex items-center gap-2">
                                    <button
                                        type="button"
                                        onClick={handleCancelRecording}
                                        className="h-10 px-3 rounded-xl text-[13px] font-bold bg-white dark:bg-[#262629] text-[#48484A] dark:text-[#E5E5EA] border border-black/10 dark:border-white/10 cursor-pointer touch-manipulation"
                                    >
                                        {t('common.cancel', 'Annuler')}
                                    </button>
                                    <button
                                        type="button"
                                        onClick={handleToggleRecording}
                                        style={{
                                            backgroundColor: 'var(--tenant-bg, #18181B)',
                                            color: 'var(--tenant-accent-fg, #FFFFFF)',
                                        }}
                                        className="inline-flex items-center gap-1.5 h-10 px-4 rounded-xl text-[13px] font-bold shadow-xs cursor-pointer touch-manipulation"
                                    >
                                        <Square className="w-3.5 h-3.5 fill-current" />
                                        <span>{t('assistant.send_voice', 'Envoyer')}</span>
                                    </button>
                                </div>
                            </div>
                        ) : (
                            <form
                                onSubmit={handleFormSubmit}
                                className="flex flex-col gap-2 px-3 pt-2.5 pb-2 rounded-2xl bg-[#F6F6F8] dark:bg-[#262629] border border-black/[0.08] dark:border-white/[0.1] focus-within:ring-2 focus-within:ring-[color:var(--tenant-bg)] transition-shadow"
                            >
                                <textarea
                                    ref={textareaRef}
                                    rows={1}
                                    value={inputText}
                                    onChange={(e) => {
                                        setInputText(e.target.value)
                                        autoResizeTextarea()
                                    }}
                                    onKeyDown={handleKeyDown}
                                    onPaste={handleClipboardPaste}
                                    placeholder={t('assistant.placeholder', 'Écrivez ou dictez une commande...')}
                                    className="w-full min-w-0 bg-transparent border-0 resize-none py-0.5 px-0.5 text-[16px] sm:text-[14.5px] leading-snug text-[#1D1D1F] dark:text-[#F5F5F7] placeholder:text-[#8E8E93] focus:outline-none max-h-[140px]"
                                />

                                <div className="flex items-center justify-between gap-2">
                                    <div className="flex items-center gap-1.5 min-w-0">
                                        {carMode && (
                                            <button
                                                type="button"
                                                onClick={() => setCarKeyboardOpen(false)}
                                                title={t('assistant.car_mode_btn', 'Mode Voiture')}
                                                className="w-9 h-9 rounded-full flex items-center justify-center text-[color:var(--tenant-bg)] hover:bg-black/[0.05] dark:hover:bg-white/[0.08] cursor-pointer touch-manipulation shrink-0"
                                            >
                                                <Car className="w-4.5 h-4.5" />
                                            </button>
                                        )}

                                        <button
                                            type="button"
                                            disabled={sending}
                                            onClick={() => fileInputRef.current?.click()}
                                            title={t('assistant.attach_image', 'Joindre une photo, PDF ou document (ou Ctrl/Cmd+V)')}
                                            className="w-9 h-9 rounded-full flex items-center justify-center bg-white dark:bg-[#1C1C1E] border border-black/[0.08] dark:border-white/[0.12] text-[#48484A] dark:text-[#AEAEB2] hover:border-[color:var(--tenant-bg)] transition-colors cursor-pointer touch-manipulation shrink-0 disabled:opacity-40"
                                        >
                                            <Paperclip className="w-4 h-4" />
                                        </button>

                                        <button
                                            type="button"
                                            disabled={sending || gpsLoading}
                                            onClick={handleShareGps}
                                            title={t('assistant.send_gps', 'Envoyer ma position GPS actuelle')}
                                            className="w-9 h-9 rounded-full flex items-center justify-center bg-white dark:bg-[#1C1C1E] border border-black/[0.08] dark:border-white/[0.12] text-[#48484A] dark:text-[#AEAEB2] hover:border-[color:var(--tenant-bg)] transition-colors cursor-pointer touch-manipulation shrink-0 disabled:opacity-40"
                                        >
                                            {gpsLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <MapPin className="w-4 h-4" />}
                                        </button>

                                        <button
                                            type="button"
                                            disabled={sending}
                                            onClick={() => wappyFileInputRef.current?.click()}
                                            title={t('assistant.wappy_btn_title', 'Importer depuis Wappy directement dans Devis en attente (client BV ISOFLEX)')}
                                            className="h-9 px-3 rounded-full bg-white dark:bg-[#1C1C1E] border border-[color:var(--tenant-accent-border)] text-[#1D1D1F] dark:text-[#F5F5F7] hover:border-[color:var(--tenant-bg)] text-[12.5px] font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer touch-manipulation disabled:opacity-40"
                                        >
                                            <ImagePlus className="w-3.5 h-3.5 text-[color:var(--tenant-bg)] shrink-0" />
                                            <span>{t('assistant.wappy_short', 'Wappy')}</span>
                                        </button>
                                    </div>

                                    <div className="flex items-center gap-1.5 shrink-0">
                                        {(!inputText.trim() && pendingImages.length === 0 && !pendingDoc) ? (
                                            <button
                                                type="button"
                                                disabled={sending}
                                                onClick={() => {
                                                    stopSpeaking()
                                                    unlockAudioForIOS()
                                                    handleToggleRecording()
                                                }}
                                                title={t('assistant.record_voice', 'Dicter un message vocal')}
                                                style={{
                                                    backgroundColor: 'var(--tenant-bg, #18181B)',
                                                    color: 'var(--tenant-accent-fg, #FFFFFF)',
                                                }}
                                                className="w-10 h-10 rounded-full flex items-center justify-center shadow-xs hover:opacity-90 transition-opacity cursor-pointer touch-manipulation shrink-0 disabled:opacity-40"
                                            >
                                                {sending ? <Loader2 className="w-5 h-5 animate-spin" /> : <Mic className="w-5 h-5" />}
                                            </button>
                                        ) : (
                                            <>
                                                <button
                                                    type="button"
                                                    disabled={sending}
                                                    onClick={() => {
                                                        stopSpeaking()
                                                        unlockAudioForIOS()
                                                        handleToggleRecording()
                                                    }}
                                                    title={t('assistant.record_voice', 'Dicter un message vocal')}
                                                    className="hidden sm:flex w-10 h-10 rounded-full items-center justify-center text-[#1D1D1F] dark:text-[#F5F5F7] bg-white dark:bg-[#1C1C1E] border border-black/[0.08] dark:border-white/[0.12] hover:border-[color:var(--tenant-bg)] transition-colors cursor-pointer touch-manipulation shrink-0 disabled:opacity-40"
                                                >
                                                    <Mic className="w-4.5 h-4.5" />
                                                </button>

                                                <button
                                                    type="submit"
                                                    disabled={sending}
                                                    title={t('assistant.send', 'Envoyer')}
                                                    style={{
                                                        backgroundColor: 'var(--tenant-bg, #18181B)',
                                                        color: 'var(--tenant-accent-fg, #FFFFFF)',
                                                    }}
                                                    className="w-10 h-10 rounded-full flex items-center justify-center shadow-xs hover:opacity-90 transition-opacity cursor-pointer touch-manipulation shrink-0 disabled:opacity-35"
                                                >
                                                    {sending ? <Loader2 className="w-4.5 h-4.5 animate-spin" /> : <Send className="w-4.5 h-4.5" />}
                                                </button>
                                            </>
                                        )}
                                    </div>
                                </div>
                            </form>
                        )}
                    </div>
                </div>
            </div>

            {/* ── Full-Screen Image Lightbox (Portal z-[99999]) ── */}
            {lightboxImage &&
                createPortal(
                    <div
                        className="fixed inset-0 z-[99999] bg-black/85 backdrop-blur-sm flex flex-col items-center justify-center p-4"
                        style={{ overscrollBehavior: 'contain' }}
                        onClick={() => setLightboxImage(null)}
                    >
                        <div
                            className="w-full max-w-4xl flex items-center justify-between gap-2 pb-3 text-white"
                            onClick={(e) => e.stopPropagation()}
                        >
                            <span className="text-[13.5px] font-bold truncate">{lightboxImage.filename}</span>
                            <div className="flex items-center gap-2 shrink-0">
                                <a
                                    href={lightboxImage.url}
                                    download={lightboxImage.filename || 'photo.jpg'}
                                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white/15 hover:bg-white/25 text-white text-[12.5px] font-bold"
                                >
                                    <Download className="w-4 h-4" />
                                    <span>{t('assistant.download_pdf', 'Télécharger')}</span>
                                </a>
                                <button
                                    type="button"
                                    onClick={() => setLightboxImage(null)}
                                    className="min-w-[38px] min-h-[38px] rounded-xl bg-white/15 hover:bg-white/25 flex items-center justify-center text-white cursor-pointer"
                                >
                                    <X className="w-5 h-5" />
                                </button>
                            </div>
                        </div>
                        <img
                            src={lightboxImage.url}
                            alt={lightboxImage.filename}
                            onClick={(e) => e.stopPropagation()}
                            className="max-h-[82dvh] max-w-full rounded-2xl object-contain shadow-2xl"
                        />
                    </div>,
                    document.body
                )}

            {/* ── Inline PDF Document Preview Modal (Portal z-[99999]) ── */}
            {pdfViewer &&
                createPortal(
                    <div
                        className="fixed inset-0 z-[99999] bg-black/70 backdrop-blur-sm flex items-center justify-center p-2 sm:p-5"
                        style={{ overscrollBehavior: 'contain' }}
                        onClick={() => setPdfViewer(null)}
                    >
                        <div
                            className="w-full max-w-4xl h-[88dvh] bg-white dark:bg-[#1C1C1E] rounded-2xl border border-black/10 dark:border-white/10 shadow-2xl flex flex-col overflow-hidden"
                            onClick={(e) => e.stopPropagation()}
                        >
                            <div className="shrink-0 flex items-center justify-between gap-2 px-4 py-3 border-b border-black/[0.08] dark:border-white/[0.1]">
                                <div className="flex items-center gap-2 min-w-0">
                                    <FileText className="w-4.5 h-4.5 text-rose-600 dark:text-rose-400 shrink-0" />
                                    <span className="text-[14px] font-bold text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                                        {pdfViewer.filename}
                                    </span>
                                </div>
                                <div className="flex items-center gap-1.5 shrink-0">
                                    <a
                                        href={pdfViewer.url}
                                        target="_blank"
                                        rel="noreferrer"
                                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#F6F6F8] dark:bg-[#262629] border border-black/[0.08] dark:border-white/[0.12] text-[#1D1D1F] dark:text-[#F5F5F7] text-[12px] font-bold"
                                    >
                                        <ExternalLink className="w-3.5 h-3.5" />
                                        <span className="hidden sm:inline">{t('assistant.open_new_tab', 'Ouvrir')}</span>
                                    </a>
                                    <a
                                        href={pdfViewer.url}
                                        download={pdfViewer.filename || 'Devis.pdf'}
                                        style={{
                                            backgroundColor: 'var(--tenant-bg, #18181B)',
                                            color: 'var(--tenant-accent-fg, #FFFFFF)',
                                        }}
                                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-[12px] font-bold shadow-2xs"
                                    >
                                        <Download className="w-3.5 h-3.5" />
                                        <span>{t('assistant.download_pdf', 'Télécharger')}</span>
                                    </a>
                                    <button
                                        type="button"
                                        onClick={() => setPdfViewer(null)}
                                        className="min-w-[36px] min-h-[36px] rounded-xl bg-[#F6F6F8] dark:bg-[#262629] flex items-center justify-center text-[#1D1D1F] dark:text-[#F5F5F7] cursor-pointer"
                                    >
                                        <X className="w-4.5 h-4.5" />
                                    </button>
                                </div>
                            </div>
                            <iframe
                                src={pdfViewer.url}
                                title={pdfViewer.filename}
                                className="flex-1 w-full h-full border-0 bg-[#F2F2F4] dark:bg-[#141416]"
                            />
                        </div>
                    </div>,
                    document.body
                )}

            {/* ── Manual Day Job Reorder Sheet (▲ / ▼ per team, saves from 07:00) ── */}
            {reorderModal &&
                createPortal(
                    <div
                        className="fixed inset-0 z-[99999] bg-black/60 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
                        style={{ overscrollBehavior: 'contain' }}
                        onClick={() => !reorderModal.saving && setReorderModal(null)}
                    >
                        <div
                            className="w-full sm:max-w-lg max-h-[86vh] bg-[#F2F2F4] dark:bg-[#1C1C1E] rounded-t-3xl sm:rounded-3xl border border-black/[0.08] dark:border-white/[0.12] shadow-2xl flex flex-col overflow-hidden"
                            onClick={(e) => e.stopPropagation()}
                        >
                            <div className="flex items-center justify-between gap-3 px-4 py-3.5 bg-white dark:bg-[#1C1C1E] border-b border-black/[0.07] dark:border-white/[0.09] shrink-0">
                                <div className="min-w-0">
                                    <h3 className="text-[15px] font-extrabold text-[#1D1D1F] dark:text-[#F5F5F7] flex items-center gap-2">
                                        <ListOrdered className="w-4.5 h-4.5 text-[color:var(--tenant-bg)] shrink-0" />
                                        <span className="truncate">
                                            {t('assistant.reorder_title', 'Ordre des chantiers')} · {reorderModal.dateDisplay}
                                        </span>
                                    </h3>
                                    <p className="text-[11.5px] text-[#636366] dark:text-[#AEAEB2] mt-0.5">
                                        {t('assistant.reorder_sub', 'Déplacez avec les flèches — horaires dès 07:00')}
                                    </p>
                                </div>
                                <button
                                    type="button"
                                    disabled={reorderModal.saving}
                                    onClick={() => setReorderModal(null)}
                                    className="w-9 h-9 rounded-full bg-[#F6F6F8] dark:bg-[#262629] flex items-center justify-center text-[#1D1D1F] dark:text-[#F5F5F7] shrink-0 cursor-pointer touch-manipulation"
                                >
                                    <X className="w-4 h-4" />
                                </button>
                            </div>

                            <div className="flex-1 overflow-y-auto px-3.5 py-3 space-y-3" style={{ overscrollBehavior: 'contain' }}>
                                {reorderModal.loading ? (
                                    <div className="py-10 flex items-center justify-center">
                                        <Loader2 className="w-6 h-6 animate-spin text-[color:var(--tenant-bg)]" />
                                    </div>
                                ) : reorderModal.isPast ? (
                                    <div className="p-4 rounded-2xl bg-rose-500/10 border border-rose-500/30 text-[13px] font-semibold text-rose-700 dark:text-rose-400">
                                        {t('assistant.reorder_past_error', 'Impossible de réorganiser une date passée.')}
                                    </div>
                                ) : (reorderModal.groups || []).length === 0 ? (
                                    <div className="py-8 text-center text-[13px] text-[#636366] dark:text-[#AEAEB2]">
                                        {t('assistant.reorder_empty', 'Aucun chantier actif à réorganiser ce jour.')}
                                    </div>
                                ) : (
                                    reorderModal.groups.map((grp, gIdx) => (
                                        <div key={grp.team_id || `none-${gIdx}`} className="space-y-1.5">
                                            <div className="flex items-center gap-2 px-1">
                                                <span
                                                    aria-hidden="true"
                                                    style={{ backgroundColor: grp.team_color || '#8E8E93' }}
                                                    className="w-2.5 h-2.5 rounded-full shrink-0 ring-1 ring-black/15 dark:ring-white/20"
                                                />
                                                <span className="text-[12.5px] font-extrabold text-[#1D1D1F] dark:text-[#F5F5F7]">
                                                    {grp.team_name}
                                                </span>
                                                <span className="text-[11px] font-semibold text-[#8E8E93] tabular-nums">
                                                    ({(grp.jobs || []).length})
                                                </span>
                                            </div>
                                            <div className="rounded-2xl bg-white dark:bg-[#262629] border border-black/[0.07] dark:border-white/[0.1] divide-y divide-black/[0.06] dark:divide-white/[0.08] overflow-hidden">
                                                {(grp.jobs || []).map((job, jIdx) => {
                                                    const slotHour = `${String(Math.min(7 + jIdx, 18)).padStart(2, '0')}:00`
                                                    return (
                                                        <div key={job.id} className="flex items-center gap-2 px-3 py-2.5">
                                                            <span
                                                                style={{
                                                                    backgroundColor: 'var(--tenant-accent-subtle)',
                                                                    color: 'var(--tenant-bg)',
                                                                }}
                                                                className="px-2 py-0.5 rounded-full text-[11.5px] font-extrabold tabular-nums shrink-0"
                                                            >
                                                                {slotHour}
                                                            </span>
                                                            <div className="flex-1 min-w-0">
                                                                <div className="text-[13px] font-bold text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                                                                    {job.client_name}
                                                                    {job.quote_number ? (
                                                                        <span className="text-[11px] font-semibold text-[#8E8E93] ml-1.5 tabular-nums">
                                                                            {job.quote_number}
                                                                        </span>
                                                                    ) : null}
                                                                </div>
                                                                <div className="text-[11.5px] text-[#636366] dark:text-[#AEAEB2] truncate tabular-nums">
                                                                    {job.site_address || '—'}
                                                                    {job.m2 > 0 ? ` · ${job.m2} m²` : ''}
                                                                </div>
                                                            </div>
                                                            <div className="flex items-center gap-1 shrink-0">
                                                                <button
                                                                    type="button"
                                                                    disabled={jIdx === 0 || reorderModal.saving}
                                                                    onClick={() => moveReorderJob(gIdx, jIdx, -1)}
                                                                    className="w-8 h-8 rounded-full bg-[#F6F6F8] dark:bg-[#1C1C1E] border border-black/[0.08] dark:border-white/[0.12] flex items-center justify-center text-[#1D1D1F] dark:text-[#F5F5F7] disabled:opacity-30 cursor-pointer touch-manipulation"
                                                                    aria-label="Up"
                                                                >
                                                                    <ArrowUp className="w-4 h-4" />
                                                                </button>
                                                                <button
                                                                    type="button"
                                                                    disabled={jIdx === grp.jobs.length - 1 || reorderModal.saving}
                                                                    onClick={() => moveReorderJob(gIdx, jIdx, 1)}
                                                                    className="w-8 h-8 rounded-full bg-[#F6F6F8] dark:bg-[#1C1C1E] border border-black/[0.08] dark:border-white/[0.12] flex items-center justify-center text-[#1D1D1F] dark:text-[#F5F5F7] disabled:opacity-30 cursor-pointer touch-manipulation"
                                                                    aria-label="Down"
                                                                >
                                                                    <ArrowDown className="w-4 h-4" />
                                                                </button>
                                                            </div>
                                                        </div>
                                                    )
                                                })}
                                            </div>
                                        </div>
                                    ))
                                )}
                            </div>

                            {!reorderModal.loading && !reorderModal.isPast && (reorderModal.groups || []).length > 0 && (
                                <div className="flex items-center gap-2 px-4 py-3 pb-[max(env(safe-area-inset-bottom),12px)] bg-white dark:bg-[#1C1C1E] border-t border-black/[0.07] dark:border-white/[0.09] shrink-0">
                                    <button
                                        type="button"
                                        disabled={reorderModal.saving}
                                        onClick={() => {
                                            const dDisp = reorderModal.dateDisplay
                                            setReorderModal(null)
                                            sendPayload({ textVal: `Care ar fi ordinea optimă a lucrărilor pe ${dDisp}?` })
                                        }}
                                        className="flex-1 h-10 px-3 rounded-full bg-[#F6F6F8] dark:bg-[#262629] border border-black/[0.08] dark:border-white/[0.12] text-[#1D1D1F] dark:text-[#F5F5F7] text-[12.5px] font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer touch-manipulation disabled:opacity-45 whitespace-nowrap"
                                    >
                                        <Truck className="w-4 h-4 shrink-0" />
                                        <span className="truncate">{t('assistant.reorder_auto_btn', 'Optimiser automatiquement')}</span>
                                    </button>
                                    <button
                                        type="button"
                                        disabled={reorderModal.saving}
                                        onClick={handleSaveDayOrder}
                                        style={{
                                            backgroundColor: 'var(--tenant-bg, #18181B)',
                                            color: 'var(--tenant-accent-fg, #FFFFFF)',
                                        }}
                                        className="flex-1 h-10 px-4 rounded-full text-[12.5px] font-bold inline-flex items-center justify-center gap-1.5 shadow-sm cursor-pointer touch-manipulation disabled:opacity-50 whitespace-nowrap"
                                    >
                                        {reorderModal.saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4 shrink-0" />}
                                        <span>{t('assistant.reorder_save', "Enregistrer l'ordre")}</span>
                                    </button>
                                </div>
                            )}
                        </div>
                    </div>,
                    document.body
                )}
        </div>
    )

    return (carMode || isFullScreen) ? createPortal(assistantShell, document.body) : assistantShell
}
