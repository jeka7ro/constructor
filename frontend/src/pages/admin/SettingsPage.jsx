import { useState, useRef, useEffect } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Save, Building2, Clock, Bell, Globe, Upload, Image, X, LayoutDashboard, ClipboardCheck, MessageCircle, Truck, ShieldCheck, Mail, Mic, RefreshCw, Send } from 'lucide-react'
import PeppolSettingsPanel from '../../components/PeppolSettingsPanel'
import EmailInboxSettingsPanel from '../../components/EmailInboxSettingsPanel'
import api from '../../lib/api'
import { useUIStore } from '../../store/uiStore'
import { useTranslation } from 'react-i18next'
import { useTenantStore } from '../../store/tenantStore'

const API_BASE = import.meta.env.VITE_API_URL?.replace('/api', '') || ''

export default function SettingsPage() {
    const { t } = useTranslation()
    const { showDialog, showToast } = useUIStore()
    const { tenant } = useTenantStore()
    const tenantFeatures = tenant?.features || []
    const hasTimesheets = !tenantFeatures.includes('disable_timesheets')
    const [settings, setSettings] = useState({
        // Organization
        org_name: '',
        org_logo: '',
        org_contact: '',
        org_phone: '',

        // Timesheet
        work_hours_start: '08:00',
        work_hours_end: '17:00',
        break_duration: 30,
        auto_approve_managers: true,
        require_photos: false,

        // Notifications
        email_notifications: true,
        approval_reminders: true,
        rejection_notifications: true,

        // System
        date_format: 'DD/MM/YYYY',
        time_format: '24h',
        language: 'ro',
        timezone: 'Europe/Bucharest'
    })

    const [dashboardLayout, setDashboardLayout] = useState(() => {
        try {
            const saved = localStorage.getItem('pontaj_dashboard_layout')
            if (saved) return JSON.parse(saved)
        } catch {}
        return {
            recent_work_orders: { visible: true, size: 'L', label: 'Comenzi Recente (Lucrări Scurte)' },
            hours_chart: { visible: false, size: 'M', label: 'Ore Lucrate (Grafic 7 Zile)' },
            live_sites: { visible: true, size: 'S', label: 'Șantiere Live (Distribuție)' },
            hourly_activity: { visible: true, size: 'S', label: 'Activitate pe Ore (Azi)' },
            top_performers: { visible: true, size: 'S', label: 'Top Performanți & Sosiri Târzii' },
            alerts_production: { visible: true, size: 'M', label: 'Alerte & Producție (Documente, Activități)' },
            worker_complaints: { visible: true, size: 'S', label: 'Sesizări Muncitori' },
            warehouse_requests: { visible: true, size: 'S', label: 'Cereri Magazie' },
            warehouse_status: { visible: true, size: 'S', label: 'Status Livrări Magazie' },
            live_workers: { visible: true, size: 'L', label: 'Muncitori Activi (Tabel)' }
        }
    })

    const [searchParams] = useSearchParams()
    const [activeTab, setActiveTab] = useState(() => {
        const urlTab = searchParams.get('tab')
        return ['organization', 'timesheet', 'notifications', 'system', 'dashboard', 'peppol', 'email_inbox', 'terms'].includes(urlTab)
            ? urlTab
            : 'organization'
    })

    useEffect(() => {
        const urlTab = searchParams.get('tab')
        if (urlTab && ['organization', 'timesheet', 'notifications', 'system', 'dashboard', 'peppol', 'email_inbox', 'terms'].includes(urlTab)) {
            setActiveTab(urlTab)
        }
    }, [searchParams])
    const [logoFile, setLogoFile] = useState(null)
    const [logoPreview, setLogoPreview] = useState(null)
    const [uploading, setUploading] = useState(false)
    const logoInputRef = useRef(null)

    const [gpsNotifyAll, setGpsNotifyAll] = useState(false)
    const [gpsGroupId, setGpsGroupId] = useState('')
    const [gpsDefaultGroupId, setGpsDefaultGroupId] = useState('')
    const [truckStartTime, setTruckStartTime] = useState('07:00')
    const [truckEndTime, setTruckEndTime] = useState('20:00')
    const [dailySummaryEnabled, setDailySummaryEnabled] = useState(true)
    const [dailySummaryTime, setDailySummaryTime] = useState('16:00')
    const [dailySummarySaving, setDailySummarySaving] = useState(false)
    const [voiceQuoteEnabled, setVoiceQuoteEnabled] = useState(true)
    const [voiceQuoteGroupId, setVoiceQuoteGroupId] = useState('')
    const [voiceQuoteAllowedPhones, setVoiceQuoteAllowedPhones] = useState('')
    const [voiceQuoteSaving, setVoiceQuoteSaving] = useState(false)
    const [tgAssistantEnabled, setTgAssistantEnabled] = useState(false)
    const [tgBotTokenInput, setTgBotTokenInput] = useState('')
    const [tgBotTokenConfigured, setTgBotTokenConfigured] = useState(false)
    const [tgChatIds, setTgChatIds] = useState('')
    const [tgSaving, setTgSaving] = useState(false)
    const [tgConnecting, setTgConnecting] = useState(false)
    const [tgConnectedBot, setTgConnectedBot] = useState('')
    const [waGroups, setWaGroups] = useState([])
    const [waGroupsLoading, setWaGroupsLoading] = useState(false)
    const [avgTruckSpeedKmh, setAvgTruckSpeedKmh] = useState(52)
    const [speedSamples, setSpeedSamples] = useState(0)
    const [teamProfiles, setTeamProfiles] = useState([])
    const [gpsNotifyLoading, setGpsNotifyLoading] = useState(true)
    const [gpsNotifySaving, setGpsNotifySaving] = useState(false)
    const [truckScheduleSaving, setTruckScheduleSaving] = useState(false)

    useEffect(() => {
        let cancelled = false
        const loadGpsSettings = async () => {
            try {
                const res = await api.get('/admin/gps-presence-settings')
                if (!cancelled && res?.data) {
                    setGpsNotifyAll(Boolean(res.data.notify_group_all))
                    setGpsGroupId(res.data.whatsapp_group_id || '')
                    setGpsDefaultGroupId(res.data.default_group_id || '')
                    if (res.data.truck_work_start_time) setTruckStartTime(res.data.truck_work_start_time)
                    if (res.data.truck_work_end_time) setTruckEndTime(res.data.truck_work_end_time)
                    if (typeof res.data.daily_tomorrow_summary_enabled === 'boolean') setDailySummaryEnabled(res.data.daily_tomorrow_summary_enabled)
                    if (res.data.daily_tomorrow_summary_time) setDailySummaryTime(res.data.daily_tomorrow_summary_time)
                    if (typeof res.data.voice_quote_enabled === 'boolean') setVoiceQuoteEnabled(res.data.voice_quote_enabled)
                    if (typeof res.data.voice_quote_group_id === 'string') setVoiceQuoteGroupId(res.data.voice_quote_group_id)
                    if (typeof res.data.voice_quote_allowed_phones === 'string') setVoiceQuoteAllowedPhones(res.data.voice_quote_allowed_phones)
                    if (typeof res.data.telegram_assistant_enabled === 'boolean') setTgAssistantEnabled(res.data.telegram_assistant_enabled)
                    if (typeof res.data.telegram_bot_token_configured === 'boolean') setTgBotTokenConfigured(res.data.telegram_bot_token_configured)
                    if (typeof res.data.telegram_assistant_chat_ids === 'string') setTgChatIds(res.data.telegram_assistant_chat_ids)
                    if (res.data.avg_truck_speed_kmh) setAvgTruckSpeedKmh(res.data.avg_truck_speed_kmh)
                    if (res.data.speed_samples) setSpeedSamples(res.data.speed_samples)
                    if (Array.isArray(res.data.team_profiles)) setTeamProfiles(res.data.team_profiles)
                }
            } catch (err) {
                console.error('Failed to load GPS presence settings:', err)
            } finally {
                if (!cancelled) setGpsNotifyLoading(false)
            }
        }
        loadGpsSettings()
        return () => { cancelled = true }
    }, [])

    const saveGpsPresenceSettings = async (nextEnabled = gpsNotifyAll, nextGroupId = gpsGroupId) => {
        try {
            setGpsNotifySaving(true)
            const res = await api.put('/admin/gps-presence-settings', {
                notify_group_all: Boolean(nextEnabled),
                whatsapp_group_id: (nextGroupId || '').trim(),
            })
            if (res?.data) {
                setGpsNotifyAll(Boolean(res.data.notify_group_all))
                setGpsGroupId(res.data.whatsapp_group_id || '')
                if (res.data.default_group_id) setGpsDefaultGroupId(res.data.default_group_id)
            }
            showToast(t('settings.gps_notify_saved', 'Notifications GPS WhatsApp enregistrées'), 'success')
        } catch (err) {
            showToast(err.response?.data?.detail || t('common.error', 'Erreur lors de la sauvegarde'), 'error')
        } finally {
            setGpsNotifySaving(false)
        }
    }

    const saveTruckScheduleSettings = async (nextStart = truckStartTime, nextEnd = truckEndTime) => {
        try {
            setTruckScheduleSaving(true)
            const res = await api.put('/admin/gps-presence-settings', {
                truck_work_start_time: nextStart,
                truck_work_end_time: nextEnd,
            })
            if (res?.data) {
                if (res.data.truck_work_start_time) setTruckStartTime(res.data.truck_work_start_time)
                if (res.data.truck_work_end_time) setTruckEndTime(res.data.truck_work_end_time)
                if (res.data.avg_truck_speed_kmh) setAvgTruckSpeedKmh(res.data.avg_truck_speed_kmh)
            }
            showToast(t('settings.truck_schedule_saved', 'Horaire des camions enregistré'), 'success')
        } catch (err) {
            showToast(err.response?.data?.detail || t('common.error', 'Erreur lors de la sauvegarde'), 'error')
        } finally {
            setTruckScheduleSaving(false)
        }
    }

    const saveDailySummarySettings = async (nextEnabled = dailySummaryEnabled, nextTime = dailySummaryTime) => {
        try {
            setDailySummarySaving(true)
            const res = await api.put('/admin/gps-presence-settings', {
                daily_tomorrow_summary_enabled: Boolean(nextEnabled),
                daily_tomorrow_summary_time: nextTime,
            })
            if (res?.data) {
                if (typeof res.data.daily_tomorrow_summary_enabled === 'boolean') setDailySummaryEnabled(res.data.daily_tomorrow_summary_enabled)
                if (res.data.daily_tomorrow_summary_time) setDailySummaryTime(res.data.daily_tomorrow_summary_time)
            }
            showToast(t('settings.daily_summary_saved', 'Résumé quotidien du planning enregistré'), 'success')
        } catch (err) {
            showToast(err.response?.data?.detail || t('common.error', 'Erreur lors de la sauvegarde'), 'error')
        } finally {
            setDailySummarySaving(false)
        }
    }

    const loadWaGroups = async () => {
        try {
            setWaGroupsLoading(true)
            const res = await api.get('/admin/teams/whatsapp-groups')
            setWaGroups(Array.isArray(res?.data?.groups) ? res.data.groups : [])
        } catch (err) {
            console.error('Failed to load WhatsApp groups:', err)
        } finally {
            setWaGroupsLoading(false)
        }
    }

    useEffect(() => {
        loadWaGroups()
    }, [])

    const saveVoiceQuoteSettings = async (nextEnabled = voiceQuoteEnabled) => {
        try {
            setVoiceQuoteSaving(true)
            const res = await api.put('/admin/gps-presence-settings', {
                voice_quote_enabled: Boolean(nextEnabled),
                voice_quote_group_id: (voiceQuoteGroupId || '').trim(),
                voice_quote_allowed_phones: (voiceQuoteAllowedPhones || '').trim(),
            })
            if (res?.data) {
                if (typeof res.data.voice_quote_enabled === 'boolean') setVoiceQuoteEnabled(res.data.voice_quote_enabled)
                setVoiceQuoteGroupId(res.data.voice_quote_group_id || '')
                setVoiceQuoteAllowedPhones(res.data.voice_quote_allowed_phones || '')
            }
            showToast(t('settings.voice_quote_saved', 'Configuration Devis Vocaux WhatsApp enregistrée'), 'success')
        } catch (err) {
            showToast(err.response?.data?.detail || t('common.error', 'Erreur lors de la sauvegarde'), 'error')
        } finally {
            setVoiceQuoteSaving(false)
        }
    }

    const saveTelegramAssistantSettings = async (nextEnabled = tgAssistantEnabled, autoRegister = false) => {
        try {
            setTgSaving(true)
            const bodyPayload = {
                telegram_assistant_enabled: Boolean(nextEnabled),
                telegram_assistant_chat_ids: (tgChatIds || '').trim(),
            }
            if ((tgBotTokenInput || '').trim()) {
                bodyPayload.telegram_assistant_bot_token = tgBotTokenInput.trim()
            }
            const res = await api.put('/admin/gps-presence-settings', bodyPayload)
            if (res?.data) {
                if (typeof res.data.telegram_assistant_enabled === 'boolean') setTgAssistantEnabled(res.data.telegram_assistant_enabled)
                if (typeof res.data.telegram_bot_token_configured === 'boolean') setTgBotTokenConfigured(res.data.telegram_bot_token_configured)
                setTgChatIds(res.data.telegram_assistant_chat_ids || '')
                setTgBotTokenInput('')
            }
            if (autoRegister) {
                setTgConnecting(true)
                const rWh = await api.post('/admin/telegram-assistant/register-webhook')
                const bUser = rWh?.data?.bot_username || ''
                setTgConnectedBot(bUser)
                showToast(
                    bUser
                        ? `${t('settings.telegram_connected', 'Assistant Telegram connecté')} (@${bUser})`
                        : t('settings.telegram_connected', 'Assistant Telegram connecté'),
                    'success'
                )
            } else {
                showToast(t('settings.telegram_saved', 'Configuration Assistant Telegram enregistrée'), 'success')
            }
        } catch (err) {
            showToast(err.response?.data?.detail || t('common.error', 'Erreur lors de la sauvegarde'), 'error')
        } finally {
            setTgSaving(false)
            setTgConnecting(false)
        }
    }

    const handleLogoSelect = (e) => {
        const file = e.target.files[0]
        if (!file) return
        setLogoFile(file)
        const reader = new FileReader()
        reader.onload = (ev) => setLogoPreview(ev.target.result)
        reader.readAsDataURL(file)
    }

    const handleLogoUpload = async () => {
        if (!logoFile) return
        try {
            setUploading(true)
            const fd = new FormData()
            fd.append('file', logoFile)
            const resp = await api.post('/admin/upload-logo', fd, {
                headers: { 'Content-Type': 'multipart/form-data' }
            })
            setSettings(prev => ({ ...prev, org_logo: resp.data.logo_url }))
            setLogoFile(null)
            showDialog({ type: 'info', title: 'Succes', message: 'Logo încărcat cu succes!', confirmText: 'OK', cancelText: null })
        } catch (err) {
            showDialog({ type: 'danger', title: 'Eroare Încărcare', message: 'Eroare la încărcare: ' + (err.response?.data?.detail || err.message), confirmText: 'OK', cancelText: null })
        } finally {
            setUploading(false)
        }
    }

    const handleSave = async () => {
        localStorage.setItem('pontaj_dashboard_layout', JSON.stringify(dashboardLayout))
        if (activeTab === 'notifications') {
            await saveGpsPresenceSettings(gpsNotifyAll, gpsGroupId)
            return
        }
        if (activeTab === 'organization') {
            await saveTruckScheduleSettings(truckStartTime, truckEndTime)
            return
        }
        showToast(t('settings.saved_success', 'Paramètres enregistrés avec succès !'), 'success')
    }

    return (
        <div className="w-full space-y-5">
            {/* Header */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                    <div className="flex items-center gap-3">
                        <h1 className="text-[28px] font-black text-slate-900 dark:text-white tracking-tight leading-none">{t('nav.settings', 'Paramètres')}</h1>
                    </div>
                    <p className="text-[15.5px] font-medium text-slate-500 dark:text-slate-400 mt-1">{t('settings.subtitle', 'Configuration générale de l\'application')}</p>
                </div>
            </div>

            {/* Tabs */}
            <div className="inline-flex flex-wrap items-center gap-1.5 p-1 bg-slate-100/90 dark:bg-slate-800 rounded-full border border-slate-200/80 dark:border-slate-700">
                    <TabButton
                        active={activeTab === 'organization'}
                        onClick={() => setActiveTab('organization')}
                        icon={Building2}
                        label="Organizație"
                    />
                    {hasTimesheets && (
                        <TabButton
                            active={activeTab === 'timesheet'}
                            onClick={() => setActiveTab('timesheet')}
                            icon={Clock}
                            label="Pontaje"
                        />
                    )}
                    <TabButton
                        active={activeTab === 'notifications'}
                        onClick={() => setActiveTab('notifications')}
                        icon={Bell}
                        label="Notificări"
                    />
                    <TabButton
                        active={activeTab === 'system'}
                        onClick={() => setActiveTab('system')}
                        icon={Globe}
                        label="Sistem"
                    />
                    <TabButton
                        active={activeTab === 'dashboard'}
                        onClick={() => setActiveTab('dashboard')}
                        icon={LayoutDashboard}
                        label="Dashboard"
                    />
                    <TabButton
                        active={activeTab === 'peppol'}
                        onClick={() => setActiveTab('peppol')}
                        icon={ShieldCheck}
                        label={t('peppol.tab_label', 'Peppol / e-Facture')}
                    />
                    <TabButton
                        active={activeTab === 'email_inbox'}
                        onClick={() => setActiveTab('email_inbox')}
                        icon={Mail}
                        label={t('email_inbox.tab_label', 'Boîte E-mail (IMAP)')}
                    />
                    <TabButton
                        active={activeTab === 'terms'}
                        onClick={() => setActiveTab('terms')}
                        icon={ClipboardCheck}
                        label={t('settings.terms', 'Termes & Conditions')}
                    />
            </div>

            {/* Content */}
            <div className="bg-white dark:bg-slate-900 rounded-[24px] border border-slate-200/90 dark:border-slate-800 shadow-[0_4px_16px_-4px_rgba(15,23,42,0.06)] p-6">
                {activeTab === 'organization' && (
                    <div className="space-y-6">
                        <h2 className="text-xl font-bold text-slate-900 mb-4">Informații Organizație</h2>

                        {/* Logo Upload Section */}
                        <div>
                            <label className="block text-sm font-medium text-slate-700 mb-3">Logo Organizație</label>
                            <div className="flex items-start gap-6">
                                {/* Preview */}
                                <div className="w-24 h-24 rounded-xl border-2 border-dashed border-slate-300 bg-slate-50 flex items-center justify-center overflow-hidden flex-shrink-0">
                                    {(logoPreview || settings.org_logo) ? (
                                        <img
                                            src={logoPreview || `${API_BASE}${settings.org_logo}`}
                                            alt="Logo"
                                            className="w-full h-full object-contain p-1"
                                        />
                                    ) : (
                                        <Image className="w-8 h-8 text-slate-400" />
                                    )}
                                </div>
                                {/* Upload controls */}
                                <div className="flex-1 space-y-2">
                                    <input
                                        ref={logoInputRef}
                                        type="file"
                                        accept="image/*"
                                        onChange={handleLogoSelect}
                                        className="hidden"
                                    />
                                    <div className="flex gap-2">
                                        <button
                                            onClick={() => logoInputRef.current?.click()}
                                            className="flex items-center gap-2 px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-full transition-colors text-sm font-medium"
                                        >
                                            <Upload className="w-4 h-4" />
                                            Alege fișier
                                        </button>
                                        {logoFile && (
                                            <>
                                                <button
                                                    onClick={handleLogoUpload}
                                                    disabled={uploading}
                                                    className="flex items-center gap-2 px-4 py-2 bg-blue-500 hover:bg-blue-600 text-white rounded-full transition-colors text-sm font-medium disabled:opacity-50"
                                                >
                                                    {uploading ? 'Se încarcă...' : 'Încarcă'}
                                                </button>
                                                <button
                                                    onClick={() => { setLogoFile(null); setLogoPreview(null) }}
                                                    className="p-2 text-slate-400 hover:text-red-500 transition-colors"
                                                >
                                                    <X className="w-4 h-4" />
                                                </button>
                                            </>
                                        )}
                                    </div>
                                    {logoFile && (
                                        <p className="text-xs text-slate-500">{logoFile.name}</p>
                                    )}
                                    <p className="text-xs text-slate-400">Formate: JPG, PNG, SVG, WebP. Max 2MB.</p>
                                </div>
                            </div>
                        </div>

                        <div>
                            <label className="block text-sm font-medium text-slate-700 mb-2">Nume Companie</label>
                            <input
                                type="text"
                                value={settings.org_name}
                                onChange={(e) => setSettings({ ...settings, org_name: e.target.value })}
                                className="w-full px-4 py-2 border border-slate-300 rounded-full focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                            />
                        </div>

                        <div>
                            <label className="block text-sm font-medium text-slate-700 mb-2">Email Contact</label>
                            <input
                                type="email"
                                value={settings.org_contact}
                                onChange={(e) => setSettings({ ...settings, org_contact: e.target.value })}
                                className="w-full px-4 py-2 border border-slate-300 rounded-full focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                            />
                        </div>

                        <div>
                            <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-2">Telefon</label>
                            <input
                                type="tel"
                                value={settings.org_phone}
                                onChange={(e) => setSettings({ ...settings, org_phone: e.target.value })}
                                className="w-full px-4 py-2 border border-slate-300 dark:border-slate-700 rounded-full focus:ring-2 focus:ring-blue-500 focus:border-blue-500 dark:bg-slate-900 dark:text-white"
                            />
                        </div>

                        {/* Configurable Legal Truck Operating Window — Apple Tahoe Inset Card */}
                        <div className="rounded-[20px] border border-slate-200/90 dark:border-slate-700/80 bg-slate-50/80 dark:bg-slate-800/60 p-5 space-y-4">
                            <div className="flex items-start justify-between gap-3">
                                <div className="flex items-start gap-3 min-w-0">
                                    <div className="w-10 h-10 rounded-2xl bg-[color:var(--tenant-bg,#2563eb)]/15 text-[color:var(--tenant-bg,#2563eb)] flex items-center justify-center shrink-0">
                                        <Truck className="w-5 h-5" />
                                    </div>
                                    <div className="min-w-0">
                                        <h3 className="text-[15.5px] font-bold text-slate-900 dark:text-white leading-snug">
                                            {t('settings.truck_schedule_title', 'Horaire légal des camions (Planification)')}
                                        </h3>
                                        <p className="text-[13px] text-slate-600 dark:text-slate-300 mt-0.5 leading-relaxed">
                                            {t('settings.truck_schedule_desc', 'Plage horaire autorisée pour la circulation et le travail des camions. Utilisée pour les estimations et alertes de dépassement dans le calendrier et les devis.')}
                                        </p>
                                    </div>
                                </div>
                                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[12px] font-bold text-slate-700 dark:text-slate-200 tabular-nums whitespace-nowrap shrink-0">
                                    <Clock className="w-3.5 h-3.5 text-emerald-500" />
                                    {truckStartTime} – {truckEndTime}
                                </span>
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end pt-3 border-t border-slate-200/80 dark:border-slate-700/70">
                                <div>
                                    <label className="block text-[12.5px] font-bold text-slate-700 dark:text-slate-300 mb-1.5">
                                        {t('settings.truck_start_label', 'Heure de début')}
                                    </label>
                                    <input
                                        type="time"
                                        value={truckStartTime}
                                        onChange={(e) => setTruckStartTime(e.target.value)}
                                        className="w-full px-3.5 py-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[14px] font-bold text-slate-900 dark:text-white tabular-nums focus:outline-none focus:ring-2 focus:ring-[color:var(--tenant-bg)]"
                                    />
                                </div>
                                <div>
                                    <label className="block text-[12.5px] font-bold text-slate-700 dark:text-slate-300 mb-1.5">
                                        {t('settings.truck_end_label', 'Heure de fin')}
                                    </label>
                                    <input
                                        type="time"
                                        value={truckEndTime}
                                        onChange={(e) => setTruckEndTime(e.target.value)}
                                        className="w-full px-3.5 py-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[14px] font-bold text-slate-900 dark:text-white tabular-nums focus:outline-none focus:ring-2 focus:ring-[color:var(--tenant-bg)]"
                                    />
                                </div>
                                <button
                                    type="button"
                                    disabled={truckScheduleSaving}
                                    onClick={() => saveTruckScheduleSettings(truckStartTime, truckEndTime)}
                                    className="px-4 py-2.5 rounded-xl bg-[color:var(--tenant-bg)] text-[color:var(--tenant-accent-fg,#ffffff)] text-[13.5px] font-bold shadow-xs hover:opacity-90 transition-opacity cursor-pointer whitespace-nowrap disabled:opacity-60"
                                >
                                    {truckScheduleSaving ? t('common.saving', 'Enregistrement...') : t('common.save', 'Enregistrer')}
                                </button>
                            </div>

                            <div className="space-y-2 text-[12px] text-slate-500 dark:text-slate-400">
                                <div>
                                    {t('settings.truck_speed_auto_note', 'Vitesse moyenne calculée automatiquement depuis l’historique GPS Flespi :')} <strong className="text-slate-800 dark:text-slate-200 tabular-nums">~{Math.round(avgTruckSpeedKmh)} km/h</strong>
                                    {speedSamples > 0 ? ` (${speedSamples.toLocaleString()} GPS)` : ''}
                                </div>
                                {teamProfiles.length > 0 && (
                                    <div className="flex flex-wrap gap-1.5 pt-1">
                                        {teamProfiles.map(tp => (
                                            <span
                                                key={tp.team_id}
                                                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-700 text-[11.5px] font-semibold text-slate-700 dark:text-slate-200 tabular-nums"
                                            >
                                                <span className="font-extrabold text-slate-900 dark:text-white">{tp.team_name || '—'}</span>
                                                <span>~{Math.round(tp.avg_speed_kmh)} km/h</span>
                                                {tp.sqm_per_hour ? <span>· {tp.sqm_per_hour} m²/h</span> : null}
                                            </span>
                                        ))}
                                    </div>
                                )}
                            </div>
                        </div>
                    </div>
                )}

                {activeTab === 'timesheet' && (
                    <div className="space-y-6">
                        <h2 className="text-xl font-bold text-slate-900 mb-4">Setări Pontaje</h2>

                        <div className="grid grid-cols-2 gap-4">
                            <div>
                                <label className="block text-sm font-medium text-slate-700 mb-2">Oră Start Implicit</label>
                                <input
                                    type="time"
                                    value={settings.work_hours_start}
                                    onChange={(e) => setSettings({ ...settings, work_hours_start: e.target.value })}
                                    className="w-full px-4 py-2 border border-slate-300 rounded-full focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                                />
                            </div>
                            <div>
                                <label className="block text-sm font-medium text-slate-700 mb-2">Oră Sfârșit Implicit</label>
                                <input
                                    type="time"
                                    value={settings.work_hours_end}
                                    onChange={(e) => setSettings({ ...settings, work_hours_end: e.target.value })}
                                    className="w-full px-4 py-2 border border-slate-300 rounded-full focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                                />
                            </div>
                        </div>

                        <div>
                            <label className="block text-sm font-medium text-slate-700 mb-2">Durată Pauză (minute)</label>
                            <input
                                type="number"
                                value={settings.break_duration}
                                onChange={(e) => setSettings({ ...settings, break_duration: parseInt(e.target.value) })}
                                className="w-full px-4 py-2 border border-slate-300 rounded-full focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                            />
                        </div>

                        <div className="space-y-3">
                            <label className="flex items-center gap-3">
                                <input
                                    type="checkbox"
                                    checked={settings.auto_approve_managers}
                                    onChange={(e) => setSettings({ ...settings, auto_approve_managers: e.target.checked })}
                                    className="w-4 h-4 rounded border-slate-300"
                                />
                                <span className="text-sm font-medium text-slate-700">Auto-aprobare pentru manageri</span>
                            </label>

                            <label className="flex items-center gap-3">
                                <input
                                    type="checkbox"
                                    checked={settings.require_photos}
                                    onChange={(e) => setSettings({ ...settings, require_photos: e.target.checked })}
                                    className="w-4 h-4 rounded border-slate-300"
                                />
                                <span className="text-sm font-medium text-slate-700">Obligă încărcarea fotografiilor</span>
                            </label>
                        </div>
                    </div>
                )}

                {activeTab === 'notifications' && (
                    <div className="space-y-6">
                        <h2 className="text-xl font-bold text-slate-900 dark:text-white mb-4">
                            {t('settings.notifications_title', 'Paramètres de notifications')}
                        </h2>

                        {/* GPS WhatsApp Group Arrival & Departure Notifications — Apple Tahoe Inset Card */}
                        <div className="rounded-[20px] border border-slate-200/90 dark:border-slate-700/80 bg-slate-50/80 dark:bg-slate-800/60 p-5 space-y-4">
                            <div className="flex items-start justify-between gap-4">
                                <div className="flex items-start gap-3 min-w-0">
                                    <div className="w-10 h-10 rounded-2xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                                        <MessageCircle className="w-5 h-5" />
                                    </div>
                                    <div className="min-w-0">
                                        <h3 className="text-[15.5px] font-bold text-slate-900 dark:text-white leading-snug">
                                            {t('settings.gps_notify_title', 'Notifications GPS sur le groupe WhatsApp')}
                                        </h3>
                                        <p className="text-[13px] text-slate-600 dark:text-slate-300 mt-0.5 leading-relaxed">
                                            {t('settings.gps_notify_desc', 'Envoie automatiquement 1 message à l’arrivée de l’équipe sur chantier et 1 message au départ (détection GPS).')}
                                        </p>
                                    </div>
                                </div>

                                <button
                                    type="button"
                                    role="switch"
                                    aria-checked={gpsNotifyAll}
                                    disabled={gpsNotifyLoading || gpsNotifySaving}
                                    onClick={() => {
                                        const nextVal = !gpsNotifyAll
                                        setGpsNotifyAll(nextVal)
                                        saveGpsPresenceSettings(nextVal, gpsGroupId)
                                    }}
                                    className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors cursor-pointer touch-manipulation ${
                                        gpsNotifyAll ? 'bg-emerald-500' : 'bg-slate-300 dark:bg-slate-600'
                                    } ${gpsNotifyLoading || gpsNotifySaving ? 'opacity-60' : ''}`}
                                >
                                    <span
                                        className={`inline-block h-5.5 w-5.5 transform rounded-full bg-white shadow-sm transition-transform ${
                                            gpsNotifyAll ? 'translate-x-5.5' : 'translate-x-1'
                                        }`}
                                        style={{
                                            width: '22px',
                                            height: '22px',
                                            transform: gpsNotifyAll ? 'translateX(23px)' : 'translateX(3px)',
                                        }}
                                    />
                                </button>
                            </div>

                            <div className="pt-3 border-t border-slate-200/80 dark:border-slate-700/70 space-y-2">
                                <label className="block text-[12.5px] font-bold text-slate-700 dark:text-slate-300">
                                    {t('settings.gps_notify_group_label', 'ID du groupe WhatsApp (optionnel)')}
                                </label>
                                <div className="flex flex-col sm:flex-row gap-2">
                                    <input
                                        type="text"
                                        value={gpsGroupId}
                                        onChange={(e) => setGpsGroupId(e.target.value)}
                                        placeholder={gpsDefaultGroupId ? `${t('settings.gps_notify_default_placeholder', 'Groupe principal')} (${gpsDefaultGroupId})` : '120363...@g.us'}
                                        className="flex-1 min-w-0 px-3.5 py-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[14px] text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[color:var(--tenant-bg)]"
                                    />
                                    <button
                                        type="button"
                                        disabled={gpsNotifySaving}
                                        onClick={() => saveGpsPresenceSettings(gpsNotifyAll, gpsGroupId)}
                                        className="px-4 py-2.5 rounded-xl bg-[color:var(--tenant-bg)] text-[color:var(--tenant-accent-fg,#ffffff)] text-[13.5px] font-bold shadow-xs hover:opacity-90 transition-opacity cursor-pointer whitespace-nowrap disabled:opacity-60"
                                    >
                                        {gpsNotifySaving ? t('common.saving', 'Enregistrement...') : t('common.save', 'Enregistrer')}
                                    </button>
                                </div>
                                <p className="text-[12px] text-slate-500 dark:text-slate-400">
                                    {t('settings.gps_notify_safe_note', 'Laissez vide pour utiliser le groupe principal. Ne modifie pas le statut de clôture du chef de chantier (m² réels et photos inchangés).')}
                                </p>
                            </div>

                            {/* Daily Tomorrow Planning Summary (Sites + Sand Tonnage by Team) */}
                            <div className="pt-4 border-t border-slate-200/80 dark:border-slate-700/70 space-y-3">
                                <div className="flex items-start justify-between gap-4">
                                    <div className="flex items-start gap-3 min-w-0">
                                        <div className="w-9 h-9 rounded-2xl bg-sky-500/15 text-sky-600 dark:text-sky-400 flex items-center justify-center shrink-0">
                                            <ClipboardCheck className="w-4.5 h-4.5" />
                                        </div>
                                        <div className="min-w-0">
                                            <h4 className="text-[14.5px] font-bold text-slate-900 dark:text-white leading-snug">
                                                {t('settings.daily_summary_title', 'Résumé quotidien du planning de demain')}
                                            </h4>
                                            <p className="text-[12.5px] text-slate-600 dark:text-slate-300 mt-0.5 leading-relaxed">
                                                {t('settings.daily_summary_desc', 'Envoie chaque jour sur le groupe WhatsApp les chantiers et tonnes de sable répartis par équipe pour le lendemain (ou lundi le vendredi).')}
                                            </p>
                                        </div>
                                    </div>
                                    <button
                                        type="button"
                                        role="switch"
                                        aria-checked={dailySummaryEnabled}
                                        disabled={gpsNotifyLoading || dailySummarySaving}
                                        onClick={() => {
                                            const nextVal = !dailySummaryEnabled
                                            setDailySummaryEnabled(nextVal)
                                            saveDailySummarySettings(nextVal, dailySummaryTime)
                                        }}
                                        className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors cursor-pointer touch-manipulation ${
                                            dailySummaryEnabled ? 'bg-emerald-500' : 'bg-slate-300 dark:bg-slate-600'
                                        } ${gpsNotifyLoading || dailySummarySaving ? 'opacity-60' : ''}`}
                                    >
                                        <span
                                            className="inline-block rounded-full bg-white shadow-sm transition-transform"
                                            style={{
                                                width: '22px',
                                                height: '22px',
                                                transform: dailySummaryEnabled ? 'translateX(23px)' : 'translateX(3px)',
                                            }}
                                        />
                                    </button>
                                </div>

                                <div className="flex flex-wrap items-center gap-2.5 pl-0 sm:pl-12">
                                    <label className="text-[12.5px] font-bold text-slate-700 dark:text-slate-300 inline-flex items-center gap-1.5">
                                        <Clock className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
                                        <span>{t('settings.daily_summary_time_label', 'Heure d’envoi (Belgique)')}</span>
                                    </label>
                                    <input
                                        type="time"
                                        value={dailySummaryTime}
                                        onChange={(e) => setDailySummaryTime(e.target.value)}
                                        className="px-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[14px] font-bold tabular-nums text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[color:var(--tenant-bg)]"
                                    />
                                    <button
                                        type="button"
                                        disabled={dailySummarySaving}
                                        onClick={() => saveDailySummarySettings(dailySummaryEnabled, dailySummaryTime)}
                                        className="px-4 py-2 rounded-xl bg-[color:var(--tenant-bg)] text-[color:var(--tenant-accent-fg,#ffffff)] text-[13px] font-bold shadow-xs hover:opacity-90 transition-opacity cursor-pointer whitespace-nowrap disabled:opacity-60"
                                    >
                                        {dailySummarySaving ? t('common.saving', 'Enregistrement...') : t('common.save', 'Enregistrer')}
                                    </button>
                                </div>
                            </div>

                            {/* Voice & Quick Text Quotes via Dedicated WhatsApp Group (Hands-free in car) */}
                            <div className="pt-4 border-t border-slate-200/80 dark:border-slate-700/70 space-y-3">
                                <div className="flex items-start justify-between gap-4">
                                    <div className="flex items-start gap-3 min-w-0">
                                        <div className="w-9 h-9 rounded-2xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                                            <Mic className="w-4.5 h-4.5" />
                                        </div>
                                        <div className="min-w-0">
                                            <h4 className="text-[14.5px] font-bold text-slate-900 dark:text-white leading-snug">
                                                {t('settings.voice_quote_title', 'Devis rapides par message vocal / texte (WhatsApp)')}
                                            </h4>
                                            <p className="text-[12.5px] text-slate-600 dark:text-slate-300 mt-0.5 leading-relaxed">
                                                {t('settings.voice_quote_desc', 'Envoyez un vocal ou texte sur un groupe dédié : l’application vérifie la charge du planning à la date souhaitée, affiche le récapitulatif, crée le devis + PDF après « OK », puis l’envoie au client après « TRIMITE ».')}
                                            </p>
                                        </div>
                                    </div>
                                    <button
                                        type="button"
                                        role="switch"
                                        aria-checked={voiceQuoteEnabled}
                                        disabled={gpsNotifyLoading || voiceQuoteSaving}
                                        onClick={() => {
                                            const nextVal = !voiceQuoteEnabled
                                            setVoiceQuoteEnabled(nextVal)
                                            saveVoiceQuoteSettings(nextVal)
                                        }}
                                        className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors cursor-pointer touch-manipulation ${
                                            voiceQuoteEnabled ? 'bg-emerald-500' : 'bg-slate-300 dark:bg-slate-600'
                                        } ${gpsNotifyLoading || voiceQuoteSaving ? 'opacity-60' : ''}`}
                                    >
                                        <span
                                            className="inline-block rounded-full bg-white shadow-sm transition-transform"
                                            style={{
                                                width: '22px',
                                                height: '22px',
                                                transform: voiceQuoteEnabled ? 'translateX(23px)' : 'translateX(3px)',
                                            }}
                                        />
                                    </button>
                                </div>

                                <div className="pl-0 sm:pl-12 space-y-2.5">
                                    <div className="flex items-center gap-2">
                                        {waGroups.length > 0 && (
                                            <select
                                                value={waGroups.some(g => g.id === voiceQuoteGroupId) ? voiceQuoteGroupId : ''}
                                                onChange={(e) => {
                                                    if (e.target.value) setVoiceQuoteGroupId(e.target.value)
                                                }}
                                                className="flex-1 min-w-0 px-3.5 py-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[13.5px] font-semibold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[color:var(--tenant-bg)]"
                                            >
                                                <option value="">{t('teams.whatsapp_select_group', 'Choisir un groupe WhatsApp connecté...')}</option>
                                                {waGroups.map(g => (
                                                    <option key={g.id} value={g.id}>{g.name} ({g.id})</option>
                                                ))}
                                            </select>
                                        )}
                                        <button
                                            type="button"
                                            onClick={loadWaGroups}
                                            disabled={waGroupsLoading}
                                            className="inline-flex items-center gap-1.5 px-3 py-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[12px] font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-50 cursor-pointer shrink-0 disabled:opacity-50"
                                        >
                                            <RefreshCw className={`w-3.5 h-3.5 ${waGroupsLoading ? 'animate-spin' : ''}`} />
                                            <span>{t('teams.whatsapp_refresh_groups', 'Actualiser')}</span>
                                        </button>
                                    </div>
                                    <div className="flex flex-col sm:flex-row gap-2">
                                        <input
                                            type="text"
                                            value={voiceQuoteGroupId}
                                            onChange={(e) => setVoiceQuoteGroupId(e.target.value)}
                                            placeholder={t('settings.voice_quote_group_placeholder', 'ID Groupe WhatsApp (ex: 120363...@g.us)')}
                                            className="flex-1 min-w-0 px-3.5 py-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[13.5px] font-mono text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[color:var(--tenant-bg)]"
                                        />
                                        <input
                                            type="text"
                                            value={voiceQuoteAllowedPhones}
                                            onChange={(e) => setVoiceQuoteAllowedPhones(e.target.value)}
                                            placeholder={t('settings.voice_quote_phones_placeholder', 'Téléphones autorisés (optionnel, séparés par virgule)')}
                                            className="flex-1 min-w-0 px-3.5 py-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[13.5px] text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[color:var(--tenant-bg)]"
                                        />
                                        <button
                                            type="button"
                                            disabled={voiceQuoteSaving}
                                            onClick={() => saveVoiceQuoteSettings(voiceQuoteEnabled)}
                                            className="px-4 py-2.5 rounded-xl bg-[color:var(--tenant-bg)] text-[color:var(--tenant-accent-fg,#ffffff)] text-[13.5px] font-bold shadow-xs hover:opacity-90 transition-opacity cursor-pointer whitespace-nowrap disabled:opacity-60"
                                        >
                                            {voiceQuoteSaving ? t('common.saving', 'Enregistrement...') : t('common.save', 'Enregistrer')}
                                        </button>
                                    </div>
                                    <p className="text-[11.5px] text-slate-500 dark:text-slate-400">
                                        {t('settings.voice_quote_hint', 'Laissez les téléphones vides pour autoriser tous les membres de ce groupe privé. Laissez l’ID groupe vide pour désactiver.')}
                                    </p>
                                </div>
                            </div>

                            {/* Assistant Vocal & Dispatch Telegram (ON/OFF + Token + Chat IDs + 1-click Webhook) */}
                            <div className="pt-4 border-t border-slate-200/80 dark:border-slate-700/70 space-y-3">
                                <div className="flex items-start justify-between gap-4">
                                    <div className="flex items-start gap-3 min-w-0">
                                        <div className="w-9 h-9 rounded-2xl bg-sky-500/15 text-sky-600 dark:text-sky-400 flex items-center justify-center shrink-0">
                                            <Send className="w-4.5 h-4.5" />
                                        </div>
                                        <div className="min-w-0">
                                            <div className="flex flex-wrap items-center gap-2">
                                                <h4 className="text-[14.5px] font-bold text-slate-900 dark:text-white leading-snug">
                                                    {t('settings.telegram_assistant_title', 'Assistant Vocal & Dispatch (Telegram)')}
                                                </h4>
                                                {tgBotTokenConfigured && (
                                                    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
                                                        {tgConnectedBot ? `@${tgConnectedBot}` : t('settings.telegram_token_set', 'Token configuré')}
                                                    </span>
                                                )}
                                            </div>
                                            <p className="text-[12.5px] text-slate-600 dark:text-slate-300 mt-0.5 leading-relaxed">
                                                {t('settings.telegram_assistant_desc', 'Même cerveau IA que WhatsApp (vocaux, devis PDF, planning, météo, contacts, GPS) avec boutons rapides 1-tap directement sous chaque message Telegram.')}
                                            </p>
                                        </div>
                                    </div>
                                    <button
                                        type="button"
                                        role="switch"
                                        aria-checked={tgAssistantEnabled}
                                        disabled={gpsNotifyLoading || tgSaving}
                                        onClick={() => {
                                            const nextVal = !tgAssistantEnabled
                                            setTgAssistantEnabled(nextVal)
                                            saveTelegramAssistantSettings(nextVal, false)
                                        }}
                                        className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors cursor-pointer touch-manipulation ${
                                            tgAssistantEnabled ? 'bg-emerald-500' : 'bg-slate-300 dark:bg-slate-600'
                                        } ${gpsNotifyLoading || tgSaving ? 'opacity-60' : ''}`}
                                    >
                                        <span
                                            className="inline-block rounded-full bg-white shadow-sm transition-transform"
                                            style={{
                                                width: '22px',
                                                height: '22px',
                                                transform: tgAssistantEnabled ? 'translateX(23px)' : 'translateX(3px)',
                                            }}
                                        />
                                    </button>
                                </div>

                                <div className="pl-0 sm:pl-12 space-y-2.5">
                                    <div className="flex flex-col sm:flex-row gap-2">
                                        <input
                                            type="password"
                                            value={tgBotTokenInput}
                                            onChange={(e) => setTgBotTokenInput(e.target.value)}
                                            placeholder={
                                                tgBotTokenConfigured
                                                    ? t('settings.telegram_token_replace_placeholder', '•••••••• (laisser vide pour conserver le token actuel)')
                                                    : t('settings.telegram_token_placeholder', 'Token Bot Telegram (@BotFather)')
                                            }
                                            className="flex-1 min-w-0 px-3.5 py-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[13.5px] font-mono text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[color:var(--tenant-bg)]"
                                        />
                                        <input
                                            type="text"
                                            value={tgChatIds}
                                            onChange={(e) => setTgChatIds(e.target.value)}
                                            placeholder={t('settings.telegram_chat_ids_placeholder', 'Chat / Group IDs autorisés (ex: -100..., 123456)')}
                                            className="flex-1 min-w-0 px-3.5 py-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[13.5px] font-mono text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[color:var(--tenant-bg)]"
                                        />
                                    </div>
                                    <div className="flex flex-wrap items-center gap-2">
                                        <button
                                            type="button"
                                            disabled={tgSaving || tgConnecting}
                                            onClick={() => saveTelegramAssistantSettings(tgAssistantEnabled, false)}
                                            className="px-4 py-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[13px] font-bold text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap disabled:opacity-60"
                                        >
                                            {tgSaving && !tgConnecting ? t('common.saving', 'Enregistrement...') : t('common.save', 'Enregistrer')}
                                        </button>
                                        <button
                                            type="button"
                                            disabled={tgSaving || tgConnecting || (!tgBotTokenConfigured && !(tgBotTokenInput || '').trim())}
                                            onClick={() => saveTelegramAssistantSettings(true, true)}
                                            className="px-4 py-2.5 rounded-xl bg-[color:var(--tenant-bg)] text-[color:var(--tenant-accent-fg,#ffffff)] text-[13px] font-bold shadow-xs hover:opacity-90 transition-opacity cursor-pointer whitespace-nowrap disabled:opacity-50"
                                        >
                                            {tgConnecting
                                                ? t('settings.telegram_connecting', 'Connexion webhook...')
                                                : t('settings.telegram_connect_webhook', 'Enregistrer & Connecter Webhook')}
                                        </button>
                                    </div>
                                    <p className="text-[11.5px] text-slate-500 dark:text-slate-400">
                                        {t('settings.telegram_assistant_hint', 'Créez un bot via @BotFather, collez le token ci-dessus et cliquez sur « Enregistrer & Connecter Webhook ». Envoyez ensuite /id au bot (ou dans votre groupe Telegram) pour obtenir instantanément le Chat ID à coller ici.')}
                                    </p>
                                </div>
                            </div>
                        </div>

                        <div className="space-y-4">
                            <label className="flex items-center gap-3">
                                <input
                                    type="checkbox"
                                    checked={settings.email_notifications}
                                    onChange={(e) => setSettings({ ...settings, email_notifications: e.target.checked })}
                                    className="w-4 h-4 rounded border-slate-300"
                                />
                                <div>
                                    <p className="text-sm font-medium text-slate-700 dark:text-slate-200">{t('settings.email_notifications', 'Notifications Email')}</p>
                                    <p className="text-xs text-slate-500 dark:text-slate-400">{t('settings.email_notifications_desc', 'Recevoir des notifications par email')}</p>
                                </div>
                            </label>

                            <label className="flex items-center gap-3">
                                <input
                                    type="checkbox"
                                    checked={settings.approval_reminders}
                                    onChange={(e) => setSettings({ ...settings, approval_reminders: e.target.checked })}
                                    className="w-4 h-4 rounded border-slate-300"
                                />
                                <div>
                                    <p className="text-sm font-medium text-slate-700 dark:text-slate-200">{t('settings.approval_reminders', 'Rappels d’approbation')}</p>
                                    <p className="text-xs text-slate-500 dark:text-slate-400">{t('settings.approval_reminders_desc', 'Notifications pour les pointages non approuvés')}</p>
                                </div>
                            </label>

                            <label className="flex items-center gap-3">
                                <input
                                    type="checkbox"
                                    checked={settings.rejection_notifications}
                                    onChange={(e) => setSettings({ ...settings, rejection_notifications: e.target.checked })}
                                    className="w-4 h-4 rounded border-slate-300"
                                />
                                <div>
                                    <p className="text-sm font-medium text-slate-700 dark:text-slate-200">{t('settings.rejection_notifications', 'Notifications de refus')}</p>
                                    <p className="text-xs text-slate-500 dark:text-slate-400">{t('settings.rejection_notifications_desc', 'Prévenir les employés lorsque les pointages sont refusés')}</p>
                                </div>
                            </label>
                        </div>
                    </div>
                )}

                {activeTab === 'system' && (
                    <div className="space-y-6">
                        <h2 className="text-xl font-bold text-slate-900 mb-4">Setări Sistem</h2>

                        <div>
                            <label className="block text-sm font-medium text-slate-700 mb-2">Format Dată</label>
                            <select
                                value={settings.date_format}
                                onChange={(e) => setSettings({ ...settings, date_format: e.target.value })}
                                className="w-full px-4 py-2 border border-slate-300 rounded-full focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                            >
                                <option value="DD/MM/YYYY">DD/MM/YYYY (17/02/2026)</option>
                                <option value="MM/DD/YYYY">MM/DD/YYYY (02/17/2026)</option>
                                <option value="YYYY-MM-DD">YYYY-MM-DD (2026-02-17)</option>
                            </select>
                        </div>

                        <div>
                            <label className="block text-sm font-medium text-slate-700 mb-2">Format Oră</label>
                            <select
                                value={settings.time_format}
                                onChange={(e) => setSettings({ ...settings, time_format: e.target.value })}
                                className="w-full px-4 py-2 border border-slate-300 rounded-full focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                            >
                                <option value="24h">24 ore (14:30)</option>
                                <option value="12h">12 ore (2:30 PM)</option>
                            </select>
                        </div>

                        <div>
                            <label className="block text-sm font-medium text-slate-700 mb-2">Limbă</label>
                            <select
                                value={settings.language}
                                onChange={(e) => setSettings({ ...settings, language: e.target.value })}
                                className="w-full px-4 py-2 border border-slate-300 rounded-full focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                            >
                                <option value="ro">Română</option>
                                <option value="en">English</option>
                            </select>
                        </div>

                        <div>
                            <label className="block text-sm font-medium text-slate-700 mb-2">Fus Orar</label>
                            <select
                                value={settings.timezone}
                                onChange={(e) => setSettings({ ...settings, timezone: e.target.value })}
                                className="w-full px-4 py-2 border border-slate-300 rounded-full focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                            >
                                <option value="Europe/Bucharest">Europe/Bucharest (GMT+2)</option>
                                <option value="Europe/London">Europe/London (GMT+0)</option>
                                <option value="America/New_York">America/New_York (GMT-5)</option>
                            </select>
                        </div>
                    </div>
                )}

                {activeTab === 'dashboard' && (
                    <div className="space-y-6">
                        <h2 className="text-xl font-bold text-slate-900 mb-2">Aspect Dashboard</h2>
                        <p className="text-sm text-slate-500 mb-6">Alege ce module vrei să vezi pe prima pagină și ce dimensiune să aibă.</p>

                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                            {Object.entries(dashboardLayout).map(([key, config]) => (
                                <div key={key} className="p-4 rounded-xl border border-slate-200 bg-slate-50 flex flex-col gap-3">
                                    <div className="flex items-center justify-between">
                                        <label className="flex items-center gap-3 cursor-pointer">
                                            <input
                                                type="checkbox"
                                                checked={config.visible}
                                                onChange={(e) => setDashboardLayout(prev => ({
                                                    ...prev,
                                                    [key]: { ...prev[key], visible: e.target.checked }
                                                }))}
                                                className="w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                                            />
                                            <span className="text-sm font-semibold text-slate-700">{config.label}</span>
                                        </label>
                                    </div>
                                    <div className="flex items-center gap-2 pl-7">
                                        <span className="text-xs text-slate-500">Mărime:</span>
                                        {['S', 'M', 'L'].map(size => (
                                            <button
                                                key={size}
                                                onClick={() => setDashboardLayout(prev => ({
                                                    ...prev,
                                                    [key]: { ...prev[key], size }
                                                }))}
                                                disabled={!config.visible}
                                                className={`w-8 h-8 rounded-full text-xs font-bold transition-colors ${
                                                    !config.visible ? 'bg-slate-200 text-slate-400 cursor-not-allowed' :
                                                    config.size === size 
                                                        ? 'bg-blue-600 text-white shadow-md' 
                                                        : 'bg-white border border-slate-300 text-slate-600 hover:bg-slate-100'
                                                }`}
                                            >
                                                {size}
                                            </button>
                                        ))}
                                    </div>
                                </div>
                            ))}
                        </div>
                    </div>
                )}

                {activeTab === 'peppol' && <PeppolSettingsPanel />}
                {activeTab === 'email_inbox' && <EmailInboxSettingsPanel />}
                {activeTab === 'terms' && <TermsAcceptancePanel />}

                {/* Save Button */}
                {activeTab !== 'email_inbox' && (
                <div className="mt-8 pt-6 border-t border-slate-200">
                    <button
                        onClick={handleSave}
                        className="flex items-center gap-2 px-6 py-3 bg-gradient-to-r from-blue-500 to-indigo-600 text-white rounded-xl font-semibold hover:from-blue-600 hover:to-indigo-700 transition-all shadow-lg hover:shadow-xl"
                    >
                        <Save className="w-5 h-5" />
                        Enregistrer Setările
                    </button>
                </div>
                )}
            </div>
        </div>
    )
}

function TabButton({ active, onClick, icon: Icon, label }) {
    return (
        <button
            onClick={onClick}
            className={`flex items-center gap-2 px-4 h-9.5 rounded-full text-[15px] font-bold transition-all cursor-pointer ${active
                ? 'bg-[color:var(--tenant-bg)] text-white shadow-sm'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-400'
                }`}
        >
            <Icon className="w-4 h-4" />
            <span>{label}</span>
        </button>
    )
}

function TermsAcceptancePanel() {
    const { t } = useTranslation()
    const [users, setUsers] = useState([])
    const [loading, setLoading] = useState(true)

    useEffect(() => {
        const fetchUsers = async () => {
            try {
                const res = await api.get('/admin/users/', { params: { page_size: 1000 } })
                setUsers(res.data.users || [])
            } catch (err) {
                console.error("Failed to load users", err)
            } finally {
                setLoading(false)
            }
        }
        fetchUsers()
    }, [])

    return (
        <div className="space-y-6">
            <h2 className="text-xl font-bold text-slate-900 mb-2">{t('settings.terms_acceptance_title', 'Acceptation des Conditions Générales')}</h2>
            <p className="text-sm text-slate-500 mb-6">{t('settings.terms_acceptance_desc', 'Liste des utilisateurs et la date à laquelle ils ont accepté les conditions.')}</p>
            
            {loading ? (
                <div className="text-center text-slate-500 p-8">{t('common.loading', 'Chargement...')}</div>
            ) : (
                <div className="overflow-x-auto rounded-xl border border-slate-200">
                    <table className="w-full text-left text-sm">
                        <thead className="bg-slate-50 border-b border-slate-200 text-slate-700">
                            <tr>
                                <th className="px-4 py-3 font-semibold">{t('common.name_role', 'Nom & Rôle')}</th>
                                <th className="px-4 py-3 font-semibold">{t('common.status', 'Statut')}</th>
                                <th className="px-4 py-3 font-semibold">{t('common.acceptance_date', 'Date d\'acceptation')}</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 bg-white">
                            {users.map(user => (
                                <tr key={user.id} className="hover:bg-slate-50 transition-colors">
                                    <td className="px-4 py-3">
                                        <div className="font-medium text-slate-900">{user.full_name}</div>
                                        <div className="text-xs text-slate-500">{user.role_name} • {user.employee_code}</div>
                                    </td>
                                    <td className="px-4 py-3">
                                        {user.accepted_terms_at ? (
                                            <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-green-100 text-green-800">
                                                {t('common.accepted', 'Accepté')}
                                            </span>
                                        ) : (
                                            <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-amber-100 text-amber-800">
                                                {t('common.not_accepted', 'Non accepté')}
                                            </span>
                                        )}
                                    </td>
                                    <td className="px-4 py-3 text-slate-600 font-medium">
                                        {user.accepted_terms_at ? new Date(user.accepted_terms_at).toLocaleString('fr-FR') : '-'}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
        </div>
    )
}

