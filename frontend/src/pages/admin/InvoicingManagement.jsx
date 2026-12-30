import React, { useState, useEffect, useMemo } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate, Link } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import {
    FileText, Search, ExternalLink, FileOutput, CheckCircle2, CircleDot, AlertTriangle,
    Loader2, X, User, Copy, Clock, Pencil, MoreVertical, XCircle, CalendarDays, Send,
    RefreshCw, FileSpreadsheet, ShieldCheck, Building2, Download, FileCode, Euro, Users, Camera, Calculator, ChevronLeft, ChevronRight, TrendingUp, ChevronDown
} from 'lucide-react'
import api from '../../lib/api'
import DataTable from '../../components/DataTable'
import ProformaView from './ProformaView'
import PeppolPreflightModal from '../../components/PeppolPreflightModal'
import SearchableSelect from '../../components/SearchableSelect'
import AddressAutocomplete from '../../components/AddressAutocomplete'
import { buildQuoteItems } from '../../utils/priceCalculator'

const API_BASE = import.meta.env.VITE_API_URL?.replace('/api', '') || ''

import i18n from '../../i18n'

const toLocalISO = (d) => {
    const tzOffset = d.getTimezoneOffset() * 60000
    return new Date(d.getTime() - tzOffset).toISOString().split('T')[0]
}

const INVOICING_PREFS_KEY = 'invoicing_user_prefs_v1'

const computePresetDates = (presetKey) => {
    const now = new Date()
    let start = new Date(now)
    let end = new Date(now)

    if (presetKey === 'all') {
        return { dateFrom: '', dateTo: '' }
    } else if (presetKey === 'today') {
        // start & end = today
    } else if (presetKey === 'last_7') {
        start.setDate(now.getDate() - 7)
    } else if (presetKey === 'last_30') {
        start.setDate(now.getDate() - 30)
    } else if (presetKey === 'current_month') {
        start = new Date(now.getFullYear(), now.getMonth(), 1)
        end = new Date(now.getFullYear(), now.getMonth() + 1, 0)
    } else if (presetKey === 'prev_month') {
        start = new Date(now.getFullYear(), now.getMonth() - 1, 1)
        end = new Date(now.getFullYear(), now.getMonth(), 0)
    } else if (presetKey === 'current_year') {
        start = new Date(now.getFullYear(), 0, 1)
        end = new Date(now.getFullYear(), 11, 31)
    } else {
        return null
    }
    return { dateFrom: toLocalISO(start), dateTo: toLocalISO(end) }
}

const loadInvoicingPrefs = () => {
    const fallbackRange = computePresetDates('current_month')
    const defaults = {
        activeTab: 'invoicing',
        activePreset: 'current_month',
        dateFrom: fallbackRange.dateFrom,
        dateTo: fallbackRange.dateTo,
        selectedTeams: [],
    }
    if (typeof window === 'undefined') return defaults
    try {
        const raw = window.localStorage.getItem(INVOICING_PREFS_KEY)
        if (!raw) return defaults
        const saved = JSON.parse(raw)
        if (!saved || typeof saved !== 'object') return defaults
        const activeTab = saved.activeTab === 'base_calcul' ? 'base_calcul' : 'invoicing'
        const activePreset = typeof saved.activePreset === 'string' ? saved.activePreset : 'current_month'
        const computed = computePresetDates(activePreset)
        const dateFrom = computed ? computed.dateFrom : (typeof saved.dateFrom === 'string' ? saved.dateFrom : fallbackRange.dateFrom)
        const dateTo = computed ? computed.dateTo : (typeof saved.dateTo === 'string' ? saved.dateTo : fallbackRange.dateTo)
        const selectedTeams = Array.isArray(saved.selectedTeams) ? saved.selectedTeams.filter(Boolean) : []
        return { activeTab, activePreset, dateFrom, dateTo, selectedTeams }
    } catch {
        return defaults
    }
}

const _orderFinancialsMemo = new Map()

function computeOrderFinancials(wo, pricingSettings) {
    const cacheKey = `${wo.id}:${wo.updated_at || ''}:${wo.is_invoiced ? 1 : 0}:${pricingSettings ? 'ps' : 'nops'}`
    if (_orderFinancialsMemo.has(cacheKey)) {
        return _orderFinancialsMemo.get(cacheKey)
    }
    const p = wo.prices || {}
    const pdata = wo.proforma_data || {}
    let net = 0
    let vatRate = 0

    // 1. Check saved proforma_data.items
    const pRaw = pdata.items
    if (Array.isArray(pRaw) && pRaw.length > 0) {
        const d0 = String(pRaw[0].desc || '').toLowerCase().trim()
        const isPlaceholder = pRaw.length === 1 && (
            pRaw[0].id === 'default' ||
            d0.includes('conform deviz') ||
            d0.includes('manoper') ||
            d0 === 'chape' || d0 === 'sapa'
        )
        if (!isPlaceholder) {
            const totalItems = pRaw
                .filter(i => !i.isHeader && !i.isSubtotal)
                .reduce((s, i) => s + (parseFloat(i.qty ?? 1) * parseFloat(i.price || 0)), 0)
            const discount = parseFloat(p.discount || 0)
            net = Math.max(0, totalItems - discount)
        }
    }

    // 2. Fallback: buildQuoteItems
    if (net <= 0 && Array.isArray(wo.volumes) && wo.volumes.length > 0) {
        try {
            const calc = buildQuoteItems(wo, pricingSettings, {
                isInvoice: Boolean(wo.is_invoiced),
                useInvoiceData: Boolean(wo.is_invoiced)
            })
            if (calc && calc.net > 0) {
                net = parseFloat(calc.net) || 0
            }
        } catch {
            // fallback below
        }
    }

    // 3. Fallback: computed_total / estimated_price
    if (net <= 0) {
        const rawEst = String(wo.estimated_price || '0').replace(/[^0-9.]/g, '')
        net = parseFloat(wo.computed_total) || parseFloat(rawEst) || 0
    }

    // VAT determination
    const useVat = pdata.useVat !== undefined ? pdata.useVat : (p.useVat !== false)
    if (useVat !== false) {
        if (pdata.vatRate !== undefined && pdata.vatRate !== null) {
            vatRate = parseFloat(pdata.vatRate) || 0
        } else if (p.vat_type !== undefined && p.vat_type !== null) {
            vatRate = parseFloat(p.vat_type) || 0
        } else if (wo.client_type === 'pj' || wo.client_type === 'juridica') {
            vatRate = 0
        } else {
            vatRate = wo.work_type === 'repair' ? 6 : 21
        }
    }

    const vatAmount = net * (vatRate / 100)
    const gross = net + vatAmount

    // Extract VAT / CBE number for Peppol
    const rawVat = String(
        pdata.client_company_vat ||
        wo.client_company_vat ||
        wo.client_cui ||
        wo.client_company_reg_number ||
        ''
    ).trim()

    const cleanDigits = rawVat.replace(/[^0-9A-Za-z]/g, '').toUpperCase()
    const isB2B = wo.client_type === 'pj' || wo.client_type === 'juridica' || Boolean(cleanDigits)
    const peppolEndpoint = cleanDigits
        ? (cleanDigits.startsWith('BE') ? `0208:${cleanDigits.replace(/^BE/, '')}` : `9956:${cleanDigits}`)
        : null

    const finResult = {
        net: Number(net.toFixed(2)),
        vatRate,
        vatAmount: Number(vatAmount.toFixed(2)),
        gross: Number(gross.toFixed(2)),
        rawVat,
        isB2B,
        peppolEndpoint,
        isPeppolReady: Boolean(cleanDigits)
    }
    _orderFinancialsMemo.set(cacheKey, finResult)
    return finResult
}

const ActionMenu = ({ wo, onEdit, onMarkInvoiced, onStorno, onCopyLink, copiedToken, onSendToBilltobox, onDownloadPeppolXml, onCheckPeppol, onPreviewPdf }) => {
    const { t } = useTranslation();
    const navigate = useNavigate();
    const [isOpen, setIsOpen] = useState(false);
    const btnRef = React.useRef(null);
    const [coords, setCoords] = useState({ top: 0, left: 0 });

    const toggle = (e) => {
        e.stopPropagation();
        if (!isOpen) {
            const rect = btnRef.current.getBoundingClientRect();
            setCoords({ top: rect.bottom, left: rect.right - 240 }); 
        }
        setIsOpen(!isOpen);
    };

    useEffect(() => {
        const handleScrollOrClick = () => setIsOpen(false);
        if (isOpen) {
            window.addEventListener('click', handleScrollOrClick);
            window.addEventListener('scroll', handleScrollOrClick, true);
        }
        return () => {
            window.removeEventListener('click', handleScrollOrClick);
            window.removeEventListener('scroll', handleScrollOrClick, true);
        };
    }, [isOpen]);

    return (
        <>
            <button 
                ref={btnRef} 
                onClick={toggle} 
                className="w-9 h-9 flex items-center justify-center bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:text-slate-900 hover:bg-slate-50 rounded-full transition-colors border border-slate-200/90 dark:border-slate-700 shadow-2xs cursor-pointer"
                title={t('invoicing.menu_actions', 'Menu Actions')}
            >
                <MoreVertical className="w-4 h-4" />
            </button>
            {isOpen && createPortal(
                <div 
                    className="fixed z-[99999] w-60 bg-white dark:bg-slate-900 rounded-[18px] shadow-2xl border border-slate-200/90 dark:border-slate-700 py-2 flex flex-col gap-0.5"
                    style={{ top: coords.top + 6, left: Math.max(12, coords.left) }}
                    onClick={(e) => e.stopPropagation()}
                >
                    <button 
                        onClick={() => { navigate(`/admin/invoices/${wo.id}`); setIsOpen(false); }}
                        className="w-full text-left px-4 py-2 text-[14px] font-bold text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-2.5"
                    >
                        <FileText className="w-4 h-4 text-[color:var(--tenant-bg)]" />
                        {t('invoicing.open_invoice_view', 'Ouvrir Devis / Facture')}
                    </button>

                    {wo.proforma_path ? (
                        <>
                            <button 
                                onClick={() => { onPreviewPdf({ url: (wo.is_quote || !wo.is_invoiced) ? `/admin/quotes/${wo.id}/pdf` : wo.proforma_path, wo }); setIsOpen(false); }}
                                className="w-full text-left px-4 py-2 text-[14px] font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-2.5"
                            >
                                <FileOutput className="w-4 h-4 text-slate-400" />
                                {t('invoicing.view_pdf', 'Télécharger / Voir PDF')}
                            </button>
                            <button 
                                onClick={() => { onEdit(wo); setIsOpen(false); }}
                                className="w-full text-left px-4 py-2 text-[14px] font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-2.5"
                            >
                                <Pencil className="w-4 h-4 text-slate-400" />
                                {t('invoicing.edit_doc', 'Éditer le Document')}
                            </button>
                        </>
                    ) : (
                        <button 
                            onClick={() => { onEdit(wo); setIsOpen(false); }}
                            className="w-full text-left px-4 py-2 text-[14px] font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-2.5"
                        >
                            <FileOutput className="w-4 h-4 text-slate-400" />
                            {t('invoicing.generate_proforma', 'Générer la Proforma')}
                        </button>
                    )}

                    <button
                        onClick={() => { onCopyLink(wo); setIsOpen(false); }}
                        className="w-full text-left px-4 py-2 text-[14px] font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-2.5"
                    >
                        {copiedToken === wo.token ? <CheckCircle2 className="w-4 h-4 text-emerald-500" /> : <Copy className="w-4 h-4 text-slate-400" />}
                        {t('invoicing.copy_link', 'Copier le Lien Client')}
                    </button>

                    <div className="border-t border-slate-100 dark:border-slate-800 my-1" />

                    <button
                        onClick={() => { onCheckPeppol(wo); setIsOpen(false); }}
                        className="w-full text-left px-4 py-2 text-[14px] font-bold text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50/70 dark:hover:bg-slate-800 flex items-center gap-2.5"
                    >
                        <ShieldCheck className="w-4 h-4" />
                        {t('peppol.preflight_btn', 'Contrôle Peppol (EN 16931)')}
                    </button>

                    <button
                        onClick={() => { onSendToBilltobox(wo.id); setIsOpen(false); }}
                        className="w-full text-left px-4 py-2 text-[14px] font-bold text-[color:var(--tenant-bg)] hover:bg-blue-50/70 dark:hover:bg-slate-800 flex items-center gap-2.5"
                    >
                        <Send className="w-4 h-4" />
                        {wo.billtobox_status === 'sent'
                            ? t('invoicing.resend_billtobox', 'Retransmettre Peppol / Billtobox')
                            : t('invoicing.send_billtobox', 'Transmettre Peppol / Billtobox')}
                    </button>

                    <button
                        onClick={() => { onDownloadPeppolXml(wo); setIsOpen(false); }}
                        className="w-full text-left px-4 py-2 text-[14px] font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-2.5"
                    >
                        <FileCode className="w-4 h-4 text-indigo-500" />
                        {t('invoicing.download_ubl', 'Télécharger XML Peppol (UBL 2.1)')}
                    </button>
                    
                    {!wo.is_invoiced ? (
                        <button 
                            onClick={() => { onMarkInvoiced(wo.id); setIsOpen(false); }}
                            className="w-full text-left px-4 py-2 text-[14px] text-emerald-600 hover:bg-emerald-50 flex items-center gap-2.5 border-t border-slate-100 dark:border-slate-800 mt-1 pt-2 font-bold"
                        >
                            <CheckCircle2 className="w-4 h-4 text-emerald-500" />
                            {t('invoicing.mark_invoiced', 'Émettre la Facture')}
                        </button>
                    ) : (
                        <button
                            onClick={() => { onStorno(wo.id); setIsOpen(false); }}
                            className="w-full text-left px-4 py-2 text-[14px] font-semibold text-red-600 hover:bg-red-50 flex items-center gap-2.5 border-t border-slate-100 dark:border-slate-800 mt-1 pt-2"
                        >
                            <XCircle className="w-4 h-4 text-red-500" />
                            {t('invoicing.storno', 'Annuler la Facture (Storno)')}
                        </button>
                    )}

                    <div className="border-t border-slate-100 dark:border-slate-800 my-1" />
                    <button 
                        onClick={() => { navigate(`/admin/work-orders/${wo.id}`); setIsOpen(false); }}
                        className="w-full text-left px-4 py-2 text-[13.5px] font-medium text-slate-500 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-2.5"
                    >
                        <ExternalLink className="w-4 h-4 text-slate-400" />
                        {t('invoicing.view_details', 'Voir la Fiche Chantier')}
                    </button>
                </div>,
                document.body
            )}
        </>
    );
};

let _invoicingMemoryCache = {
    workOrders: (typeof window !== 'undefined' && window.__adminInvoiceOrdersCache) || null,
    clients: (typeof window !== 'undefined' && window.__adminClientsCache) || null,
    pricingSettings: (typeof window !== 'undefined' && window.__adminPricingSettingsCache) || null,
    lastUpdated: ''
}

export default function InvoicingManagement() {
    const { t } = useTranslation()
    const navigate = useNavigate()

    const [toast, setToast] = useState(null)
    const showToast = (msg, type = 'error') => {
        setToast({ msg, type })
        setTimeout(() => setToast(null), 3000)
    }

    const [workOrders, setWorkOrders] = useState(() => (typeof window !== 'undefined' && window.__adminInvoiceOrdersCache) || _invoicingMemoryCache.workOrders || [])
    const [clients, setClients] = useState(() => (typeof window !== 'undefined' && window.__adminClientsCache) || _invoicingMemoryCache.clients || [])
    const [teamsMeta, setTeamsMeta] = useState([])
    const [pnlOpen, setPnlOpen] = useState(false)
    const [pnlCosts, setPnlCosts] = useState(() => {
        try {
            const raw = window.localStorage.getItem('davide_pnl_costs_v1')
            if (raw) {
                const parsed = JSON.parse(raw)
                return {
                    sandPerTon: Number(parsed.sandPerTon ?? 25),
                    cementPerTon: Number(parsed.cementPerTon ?? 170),
                    laborPerSqm: Number(parsed.laborPerSqm ?? 4),
                    defaultDailyFixed: Number(parsed.defaultDailyFixed ?? 1200),
                }
            }
        } catch {}
        return { sandPerTon: 25, cementPerTon: 170, laborPerSqm: 4, defaultDailyFixed: 1200 }
    })
    useEffect(() => {
        try {
            window.localStorage.setItem('davide_pnl_costs_v1', JSON.stringify(pnlCosts))
        } catch {}
    }, [pnlCosts])
    const [loading, setLoading] = useState(() => !((typeof window !== 'undefined' && window.__adminInvoiceOrdersCache) || _invoicingMemoryCache.workOrders))
    const [previewWo, setPreviewWo] = useState(null)
    const [generatingId, setGeneratingId] = useState(null)
    const [copiedToken, setCopiedToken] = useState(null)
    const [pdfPreviewUrl, setPdfPreviewUrl] = useState(null)
    const [isSearchingVies, setIsSearchingVies] = useState(false)
    const initialPrefs = useMemo(() => loadInvoicingPrefs(), [])
    const [activeTab, setActiveTab] = useState(initialPrefs.activeTab)   // 'invoicing' | 'base_calcul'
    const [baseCalculFilter, setBaseCalculFilter] = useState('all') // 'all' | 'closed' | 'open' | 'missing_photo'
    const [photoModalWo, setPhotoModalWo] = useState(null)
    const [selectedTeams, setSelectedTeams] = useState(initialPrefs.selectedTeams)   // array de team names
    const [statusFilter, setStatusFilter] = useState(null)    // null | 'unfactured' | 'proforma' | 'invoiced' | 'quote'
    const [peppolFilter, setPeppolFilter] = useState('all')   // 'all' | 'sent' | 'unsent' | 'error' | 'b2b'
    const [peppolCheckWo, setPeppolCheckWo] = useState(null)
    const [confirmAction, setConfirmAction] = useState(null)  // { type: 'invoice' | 'peppol' | 'storno', wo }
    const [confirmBusy, setConfirmBusy] = useState(false)
    const [activePreset, setActivePreset] = useState(initialPrefs.activePreset)
    const [dateFrom, setDateFrom] = useState(initialPrefs.dateFrom)
    const [dateTo, setDateTo] = useState(initialPrefs.dateTo)

    useEffect(() => {
        try {
            window.localStorage.setItem(INVOICING_PREFS_KEY, JSON.stringify({
                activeTab,
                activePreset,
                dateFrom,
                dateTo,
                selectedTeams,
            }))
        } catch {
            // ignore storage errors
        }
    }, [activeTab, activePreset, dateFrom, dateTo, selectedTeams])
    const [lastUpdated, setLastUpdated] = useState(() => _invoicingMemoryCache.lastUpdated || '')
    const [proformaConfig, setProformaConfig] = useState({ 
        useVat: true, 
        discountPct: 0, 
        items: [],
        client_mode: 'existing',
        client_id: '',
        client_type: 'fizica',
        client_country: 'RO',
        client_company_vat: '',
        client_company_reg_number: '',
        client_phone: '',
        client_email: '',
        client_address: ''
    })

    const [pricingSettings, setPricingSettings] = useState(() => (typeof window !== 'undefined' && window.__adminPricingSettingsCache) || _invoicingMemoryCache.pricingSettings || null)

    const calculateItems = (wo, config, pSettings) => {
        const ps = pSettings || pricingSettings;
        const tFunc = i18n.getFixedT(config.lang);
        
        if (config.useAutoCalc) {
            const calcRes = buildQuoteItems(wo, ps, {
                isInvoice: true,
                useInvoiceData: true,
                surface: config.surface,
                thickness: config.thickness
            });
            const validItems = (calcRes.items || []).filter(i => i.type !== 'discount' && !i.isHeader && !i.isSubtotal).map((it, idx) => ({
                id: it.id || `${Date.now()}-${idx}`,
                desc: it.desc,
                qty: it.qty,
                price: it.price
            }));
            if (validItems.length > 0) return validItems;
        }

        // Mode forfetar / Fallback
        const priceRaw = parseFloat(wo.estimated_price?.replace(/[^0-9.]/g, '') || '0');
        return [{
            id: Date.now().toString(),
            desc: `${tFunc('proforma.items.custom_work', 'Travaux selon devis')} (${wo.title || tFunc('proforma.items.labor_materials', 'Main-d\'œuvre et matériaux')})`,
            qty: 1,
            price: priceRaw > 0 ? priceRaw : 0
        }];
    };

    const handleOpenPreview = async (wo) => {
        let activePs = pricingSettings;
        if (wo.client_id) {
            try {
                const psRes = await api.get(`/admin/pricing-settings?client_id=${wo.client_id}`);
                if (psRes.data) {
                    activePs = psRes.data;
                    setPricingSettings(activePs);
                }
            } catch (e) {
                console.error("Error fetching client pricing settings:", e);
            }
        }

        if (wo.proforma_data) {
            let data = { ...wo.proforma_data };
            let shouldUseFallback = !data.items || data.items.length === 0;
            if (data.items?.length === 1 && (String(data.items[0].id).includes('default') || String(data.items[0].desc).includes('Lucrări conform deviz') || String(data.items[0].desc).includes('Manoperă') || String(data.items[0].desc).toLowerCase() === 'chape')) {
                shouldUseFallback = true;
            }
            if (shouldUseFallback) {
                data.items = calculateItems(wo, data, activePs);
            }
            setProformaConfig(data);
            setPreviewWo(wo);
            return;
        }

        const titleLower = (wo.title || '').toLowerCase();
        const isAuto = wo.work_type === 'sapa_mecanizata' || wo.work_type === 'isoflex' || titleLower.includes('isoflex') || (!wo.estimated_price && (wo.actual_surface_m2 > 0 || wo.surface_m2 > 0));
        
        let extractedSurface = 0;
        let extractedThickness = 0;
        let hasFoil = false;
        let hasMesh = false;
        let hasSapa = false;

        if (wo.volumes && Array.isArray(wo.volumes)) {
            wo.volumes.forEach(vol => {
                const surface = parseFloat(vol.quantity) || 0;
                const thickness = parseFloat(vol.thickness) || 0;
                const labelSafe = (vol.label || '').toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
                if ((labelSafe.includes('sapa') || labelSafe.includes('chape')) && surface > 0) {
                    extractedSurface += surface;
                    if (thickness > extractedThickness) extractedThickness = thickness;
                    if (vol.has_foil) hasFoil = true;
                    if (vol.has_mesh) hasMesh = true;
                    hasSapa = true;
                }
            });
        }

        // Prioritate absolută datelor reale confirmate de băieți / șeful de șantier din teren
        const realSurface = parseFloat(wo.actual_surface_m2) || 0;
        const realThickness = parseFloat(wo.actual_thickness_cm) || 0;

        const surfaceForAuto = realSurface > 0 ? realSurface : (extractedSurface > 0 ? extractedSurface : parseFloat(wo.surface_m2 || 0));
        const thicknessForAuto = realThickness > 0 ? realThickness : (extractedThickness > 0 ? extractedThickness : parseFloat(wo.thickness_cm || 5));

        const cDetailsParts = [];
        if (wo.client_email) cDetailsParts.push(wo.client_email);
        if (wo.client_phone) cDetailsParts.push(wo.client_phone);
        if (wo.client_cui || wo.client_company_vat) cDetailsParts.push(`VAT: ${wo.client_cui || wo.client_company_vat}`);
        if (wo.client_reg_com) cDetailsParts.push(`Reg: ${wo.client_reg_com}`);
        if (wo.client_address) cDetailsParts.push(wo.client_address);

        const config = {
            clientName: wo.client_name || '',
            clientDetails: cDetailsParts.join('\n'),
            useVat: wo.client_type === 'fizica',
            discountPct: 0,
            lang: localStorage.getItem('proformaLang') || wo.client_language || localStorage.getItem('i18nextLng') || 'fr',
            useAutoCalc: isAuto,
            surface: surfaceForAuto,
            thickness: thicknessForAuto,
            hasFoilFromVol: hasFoil,
            hasMeshFromVol: hasMesh,
            hasSapaFromVol: hasSapa,
            client_mode: wo.client_id ? 'existing' : 'new',
            client_id: wo.client_id || '',
            client_type: wo.client_type || 'fizica',
            client_country: wo.client_country || 'RO',
            client_company_vat: wo.client_cui || wo.client_company_vat || '',
            client_company_reg_number: wo.client_reg_com || '',
            client_phone: wo.client_phone || '',
            client_email: wo.client_email || '',
            client_address: wo.client_address || ''
        };
        
        // Ensure initial items use correct lang and pricing
        config.items = calculateItems(wo, config, activePs);
        
        setProformaConfig(config);
        setPreviewWo(wo);
    }

    const applyPreset = (presetKey) => {
        const range = computePresetDates(presetKey)
        setActivePreset(presetKey)
        if (range) {
            setDateFrom(range.dateFrom)
            setDateTo(range.dateTo)
        }
    }

    const handleSelectTab = (tab) => {
        setActiveTab(tab)
    }

    const shiftMonthPeriod = (deltaMonths) => {
        const base = dateFrom ? new Date(`${dateFrom}T00:00:00`) : new Date()
        const target = new Date(base.getFullYear(), base.getMonth() + deltaMonths, 1)
        const start = new Date(target.getFullYear(), target.getMonth(), 1)
        const end = new Date(target.getFullYear(), target.getMonth() + 1, 0)
        const now = new Date()
        if (target.getFullYear() === now.getFullYear() && target.getMonth() === now.getMonth()) {
            setActivePreset('current_month')
        } else if (
            target.getFullYear() === new Date(now.getFullYear(), now.getMonth() - 1, 1).getFullYear() &&
            target.getMonth() === new Date(now.getFullYear(), now.getMonth() - 1, 1).getMonth()
        ) {
            setActivePreset('prev_month')
        } else {
            setActivePreset('month_nav')
        }
        setDateFrom(toLocalISO(start))
        setDateTo(toLocalISO(end))
    }

    const activeMonthLabel = useMemo(() => {
        const base = dateFrom ? new Date(`${dateFrom}T00:00:00`) : new Date()
        const lang = (i18n.language || 'fr').slice(0, 2)
        const localeMap = { ro: 'ro-RO', fr: 'fr-BE', en: 'en-GB', nl: 'nl-BE', de: 'de-DE' }
        const label = base.toLocaleDateString(localeMap[lang] || 'fr-BE', { month: 'long', year: 'numeric' })
        return label.charAt(0).toUpperCase() + label.slice(1)
    }, [dateFrom, i18n.language])

    const fetchOrdersAndClients = async (isBackground = false) => {
        const hasCache = Boolean((typeof window !== 'undefined' && window.__adminInvoiceOrdersCache) || _invoicingMemoryCache.workOrders)
        if (!isBackground && !hasCache) setLoading(true)
        try {
            const [woRes, clRes, psRes, teamsRes] = await Promise.all([
                api.get('/admin/work-orders?limit=1000&invoice_mode=true'),
                api.get('/admin/clients'),
                api.get('/admin/pricing-settings').catch(() => ({ data: null })),
                api.get('/admin/teams/').catch(() => ({ data: { teams: [] } })),
            ])
            const wos = Array.isArray(woRes.data) ? woRes.data : (woRes.data?.items || woRes.data || [])
            const cls = Array.isArray(clRes.data) ? clRes.data : (clRes.data?.items || [])
            const ps = psRes.data || (typeof window !== 'undefined' && window.__adminPricingSettingsCache) || _invoicingMemoryCache.pricingSettings || null
            const tms = Array.isArray(teamsRes.data?.teams) ? teamsRes.data.teams : []
            const nowStr = new Date().toLocaleTimeString('ro-RO', { hour: '2-digit', minute: '2-digit', second: '2-digit' })

            _invoicingMemoryCache = { workOrders: wos, clients: cls, pricingSettings: ps, lastUpdated: nowStr }
            if (typeof window !== 'undefined') {
                window.__adminInvoiceOrdersCache = wos
                window.__adminClientsCache = cls
                if (ps) window.__adminPricingSettingsCache = ps
            }
            setWorkOrders(wos)
            setClients(cls)
            setTeamsMeta(tms)
            if (ps) setPricingSettings(ps)
            setLastUpdated(nowStr)
        } catch (error) {
            console.error('Error fetching data for invoicing:', error)
        } finally {
            setLoading(false)
        }
    }

    useEffect(() => {
        fetchOrdersAndClients()
    }, [])

    const handleViesSearch = async () => {
        const vatNum = proformaConfig.client_company_vat?.replace(/[^0-9A-Za-z]/g, '');
        if (!vatNum) return;
        setIsSearchingVies(true);
        try {
            const country = proformaConfig.client_country || 'RO';
            const res = await api.get(`/admin/clients/vies/${country}/${vatNum}`);
            if (res.data) {
                setProformaConfig(p => ({
                    ...p,
                    clientName: res.data.name || p.clientName,
                    client_address: res.data.address || p.client_address
                }));
            }
        } catch (error) {
            console.error('VIES Error:', error);
            showToast(t('clients.vies_error', 'L\'entreprise n\'a pas été trouvée ou le service VIES est indisponible. Vérifiez le code TVA.'), 'error');
        } finally {
            setIsSearchingVies(false);
        }
    }

    const confirmGeneration = async () => {
        if (!previewWo) return
        const woId = previewWo.id
        setGeneratingId(woId)
        try {
            const res = await api.post(`/admin/work-orders/${woId}/generate-proforma`, proformaConfig)
            if (res.data.proforma_path) {
                setWorkOrders(prev => prev.map(wo => 
                    wo.id === woId ? { 
                        ...wo, 
                        proforma_path: res.data.proforma_path, 
                        proforma_issued_at: new Date().toISOString()
                    } : wo
                ))
            }
            showToast(t('invoicing.proforma_generated_success', 'Proforma générée avec succès !'), 'success')
            setPreviewWo(null)
            navigate(`/admin/invoices/${woId}`)
        } catch (error) {
            console.error('Failed to generate proforma:', error)
            showToast(t('invoicing.proforma_generation_error', 'Une erreur est survenue lors de la génération de la proforma.'), 'error')
        } finally {
            setGeneratingId(null)
        }
    }

    const executeMarkInvoiced = async (woId) => {
        try {
            const res = await api.patch(`/admin/work-orders/${woId}/invoice-status`, { is_invoiced: true })
            const updated = res?.data || {}
            setWorkOrders(prev => prev.map(wo => 
                wo.id === woId ? {
                    ...wo,
                    is_invoiced: true,
                    invoice_number: updated.invoice_number || wo.invoice_number,
                    invoiced_at: updated.invoiced_at || new Date().toISOString()
                } : wo
            ))
            showToast(t('invoicing.mark_invoiced_success', 'Le travail a été marqué comme facturé !'), 'success')
        } catch (error) {
            console.error('Failed to update invoice status:', error)
            showToast(error?.response?.data?.detail || t('invoicing.mark_invoiced_error', 'Une erreur est survenue.'), 'error')
        }
    }

    const executeStornoInvoice = async (woId) => {
        try {
            await api.patch(`/admin/work-orders/${woId}/invoice-status`, { is_invoiced: false })
            setWorkOrders(prev => prev.map(wo => 
                wo.id === woId ? { ...wo, is_invoiced: false } : wo
            ))
            showToast(t('invoicing.storno_success', 'La facture a été annulée (Storno) et est revenue au stade de Proforma.'), 'success')
        } catch (error) {
            console.error('Failed to storno invoice status:', error)
            showToast(t('invoicing.storno_error', 'Une erreur est survenue lors de l\'annulation de la facture.'), 'error')
        }
    }

    const requestConfirmAction = (type, woOrId) => {
        const wo = typeof woOrId === 'object' && woOrId
            ? woOrId
            : enrichedOrders.find(o => o.id === woOrId) || workOrders.find(o => o.id === woOrId) || { id: woOrId }
        setConfirmAction({ type, wo })
    }

    const handleMarkInvoiced = (woOrId) => requestConfirmAction('invoice', woOrId)
    const handleStornoInvoice = (woOrId) => requestConfirmAction('storno', woOrId)
    const handleSendToBilltobox = (woOrId) => requestConfirmAction('peppol', woOrId)

    const handleCopyLink = (wo) => {
        if (wo.token) {
            const link = `${window.location.origin}/public/proforma/${wo.token}`;
            navigator.clipboard.writeText(link);
            setCopiedToken(wo.token);
            setTimeout(() => setCopiedToken(null), 2000);
            showToast(t('invoicing.link_copied', 'Lien copié dans le presse-papiers !'), 'success');
        } else {
            showToast(t('invoicing.token_unavailable', 'Jeton indisponible pour ce travail.'), 'error');
        }
    };

    const executeSendToBilltobox = async (woId) => {
        try {
            setWorkOrders(prev => prev.map(wo => 
                wo.id === woId ? { ...wo, billtobox_status: 'pending' } : wo
            ))
            showToast(t('invoicing.sending_billtobox', 'Transmitere factură UBL în Peppol / Billtobox...'), 'success')
            
            const res = await api.post(`/admin/work-orders/${woId}/billtobox`)
            
            setWorkOrders(prev => prev.map(wo => 
                wo.id === woId ? {
                    ...wo,
                    is_invoiced: true,
                    billtobox_status: res.data.status || 'sent',
                    billtobox_sent_at: res.data.sent_at || new Date().toISOString(),
                    billtobox_error: null
                } : wo
            ))
            showToast(t('invoicing.billtobox_success', 'Factura a fost transmisă cu succes în Peppol / Billtobox !'), 'success')
        } catch (error) {
            console.error('Failed to send invoice to Billtobox:', error)
            const msg = error.response?.data?.detail || t('invoicing.billtobox_error', 'Eroare la transmiterea în Peppol / Billtobox.')
            showToast(msg, 'error')
            
            setWorkOrders(prev => prev.map(wo => 
                wo.id === woId ? { ...wo, billtobox_status: 'error', billtobox_error: msg } : wo
            ))
        }
    }

    const handleDownloadPeppolXml = async (wo) => {
        try {
            const res = await api.get(`/admin/work-orders/${wo.id}/peppol-xml`, { responseType: 'blob' })
            const docNum = (wo.is_invoiced && wo.invoice_number) ? wo.invoice_number : (wo.quote_number || String(wo.id || '').slice(0, 8).toUpperCase())
            const blob = new Blob([res.data], { type: 'application/xml' })
            const url = window.URL.createObjectURL(blob)
            const link = document.createElement('a')
            link.href = url
            link.download = `Peppol_UBL_BIS3_${docNum}.xml`
            document.body.appendChild(link)
            link.click()
            link.remove()
            window.URL.revokeObjectURL(url)
            showToast(`XML Peppol UBL (${docNum}) descărcat cu succes!`, 'success')
        } catch (err) {
            console.error('Error downloading Peppol XML:', err)
            showToast('Eroare la generarea fișierului XML Peppol UBL.', 'error')
        }
    }

    // Pre-calculate financials & Peppol metadata for every work order
    const enrichedOrders = useMemo(() => {
        return workOrders.map(wo => {
            const fin = computeOrderFinancials(wo, pricingSettings)
            const rawDate = (wo.invoiced_at || wo.start_date || wo.deadline_date || wo.approximate_date || wo.created_at || '').split('T')[0]
            const workDate = (wo.start_date || '').split('T')[0]
            return {
                ...wo,
                _fin: fin,
                _effectiveDate: rawDate,
                _workDate: workDate
            }
        })
    }, [workOrders, pricingSettings])

    // Filter by Date Period first (so KPIs reflect the selected period!)
    const periodOrders = useMemo(() => {
        if (!dateFrom && !dateTo) return enrichedOrders
        const startStr = dateFrom ? dateFrom.replace(/-/g, '') : '00000000'
        const endStr = dateTo ? dateTo.replace(/-/g, '') : '99999999'
        return enrichedOrders.filter(wo => {
            if (!wo._effectiveDate) return false
            const d = wo._effectiveDate.replace(/-/g, '')
            return d >= startStr && d <= endStr
        })
    }, [enrichedOrders, dateFrom, dateTo])

    const allTeamNames = useMemo(() => [...new Set(periodOrders.map(w => w.assigned_team_name).filter(Boolean))], [periodOrders])
    const teamColorByName = useMemo(() => {
        const map = {}
        periodOrders.forEach(w => {
            if (w.assigned_team_name && w.assigned_team_color && !map[w.assigned_team_name]) {
                map[w.assigned_team_name] = w.assigned_team_color
            }
        })
        return map
    }, [periodOrders])
    const toggleTeam = (name) => setSelectedTeams(prev => prev.includes(name) ? prev.filter(t => t !== name) : [...prev, name])

    // Filter by selected teams so KPIs dynamically match the active team selection too
    const teamPeriodOrders = useMemo(() => {
        if (selectedTeams.length === 0) return periodOrders
        return periodOrders.filter(wo => selectedTeams.includes(wo.assigned_team_name))
    }, [periodOrders, selectedTeams])

    // Compute Period & Team Smart KPIs
    const kpiStats = useMemo(() => {
        let totalNet = 0
        let totalGross = 0
        let totalSurface = 0
        let totalVolumeM3 = 0
        let surfaceJobCount = 0
        let totalThickness = 0
        let thicknessJobCount = 0
        let toInvoiceCount = 0
        let toInvoiceNet = 0
        let invoicedCount = 0
        let invoicedNet = 0
        let b2bCount = 0
        let b2bNet = 0
        let b2cCount = 0
        let b2cNet = 0
        let peppolSentCount = 0
        let peppolSentNet = 0
        let peppolUnsentCount = 0
        let peppolUnsentNet = 0
        let peppolErrorCount = 0
        let b2bMissingVatCount = 0

        teamPeriodOrders.forEach(wo => {
            const net = wo._fin.net || 0
            const gross = wo._fin.gross || 0
            totalNet += net
            totalGross += gross

            // Extract best surface (real > volumes sum > surface_m2) & thickness
            const vols = Array.isArray(wo.volumes) ? wo.volumes : []
            const volSurface = vols.reduce((s, v) => s + (parseFloat(v?.quantity) || 0), 0)
            const volThick = vols.reduce((m, v) => Math.max(m, parseFloat(v?.thickness) || 0), 0)
            const surf = (parseFloat(wo.actual_surface_m2) || 0) > 0
                ? parseFloat(wo.actual_surface_m2)
                : (volSurface > 0 ? volSurface : (parseFloat(wo.surface_m2) || 0))
            const thick = (parseFloat(wo.actual_thickness_cm) || 0) > 0
                ? parseFloat(wo.actual_thickness_cm)
                : (volThick > 0 ? volThick : (parseFloat(wo.thickness_cm) || 0))

            if (surf > 0) {
                totalSurface += surf
                surfaceJobCount += 1
                if (thick > 0) {
                    totalVolumeM3 += (surf * thick) / 100
                }
            }
            if (thick > 0) {
                totalThickness += thick
                thicknessJobCount += 1
            }

            if (wo.is_invoiced) {
                invoicedCount++
                invoicedNet += net
            } else {
                toInvoiceCount++
                toInvoiceNet += net
            }

            if (wo._fin.isB2B) {
                b2bCount++
                b2bNet += net
            } else {
                b2cCount++
                b2cNet += net
            }

            if (wo.billtobox_status === 'sent') {
                peppolSentCount++
                peppolSentNet += net
            } else if (wo.billtobox_status === 'error') {
                peppolErrorCount++
                peppolUnsentCount++
                peppolUnsentNet += net
            } else {
                peppolUnsentCount++
                peppolUnsentNet += net
            }

            if (wo._fin.isB2B && !wo._fin.isPeppolReady) {
                b2bMissingVatCount++
            }
        })

        const totalCount = teamPeriodOrders.length
        return {
            totalCount,
            totalNet: Math.round(totalNet),
            totalGross: Math.round(totalGross),
            totalSurface: Math.round(totalSurface),
            totalVolumeM3: Math.round(totalVolumeM3),
            avgSurface: surfaceJobCount > 0 ? Math.round(totalSurface / surfaceJobCount) : 0,
            avgThickness: thicknessJobCount > 0 ? Number((totalThickness / thicknessJobCount).toFixed(1)) : 0,
            avgNet: totalCount > 0 ? Math.round(totalNet / totalCount) : 0,
            avgPricePerSqm: totalSurface > 0 ? Number((totalNet / totalSurface).toFixed(1)) : 0,
            avgPricePerM3: totalVolumeM3 > 0 ? Math.round(totalNet / totalVolumeM3) : 0,
            toInvoiceCount,
            toInvoiceNet: Math.round(toInvoiceNet),
            invoicedCount,
            invoicedNet: Math.round(invoicedNet),
            invoicedPct: totalCount > 0 ? Math.round((invoicedCount / totalCount) * 100) : 0,
            b2bCount,
            b2bNet: Math.round(b2bNet),
            b2cCount,
            b2cNet: Math.round(b2cNet),
            b2bPct: totalCount > 0 ? Math.round((b2bCount / totalCount) * 100) : 0,
            peppolSentCount,
            peppolSentNet: Math.round(peppolSentNet),
            peppolUnsentCount,
            peppolUnsentNet: Math.round(peppolUnsentNet),
            peppolErrorCount,
            b2bMissingVatCount
        }
    }, [teamPeriodOrders])

    const STATUS_FILTERS = [
        { key: 'invoiced', label: t('invoicing.status_invoiced', 'Facturées'), count: kpiStats.invoicedCount },
        { key: 'proforma', label: 'PDF', count: teamPeriodOrders.filter(w => w.proforma_path).length, title: t('invoicing.filter_proforma_pdf', 'Proforma / Devis PDF') },
        { key: 'unfactured', label: t('invoicing.status_notinvoiced', 'Non facturées'), count: kpiStats.toInvoiceCount },
        { key: 'quote', label: t('invoicing.filter_planned_quote', 'Devis Planifié'), count: teamPeriodOrders.filter(w => w.is_quote && w.status === 'planning').length },
    ]

    const PEPPOL_FILTERS = [
        { key: 'all', label: 'Peppol', title: t('invoicing.peppol_filter_all', 'Tous Peppol'), icon: ShieldCheck, iconClass: 'text-indigo-500' },
        { key: 'sent', label: `${t('invoicing.peppol_sent_unit', 'Envoyées')} (${kpiStats.peppolSentCount})`, title: t('invoicing.peppol_filter_sent', 'Envoyées Peppol'), icon: CheckCircle2, iconClass: 'text-emerald-500' },
        { key: 'unsent', label: `${t('invoicing.peppol_filter_unsent', 'Non envoyées')} (${kpiStats.peppolUnsentCount})`, icon: Clock, iconClass: 'text-amber-500' },
        { key: 'error', label: `${t('invoicing.peppol_filter_error', 'Erreurs')} (${kpiStats.peppolErrorCount})`, icon: AlertTriangle, iconClass: 'text-rose-500' },
        { key: 'b2b', label: 'B2B', title: t('invoicing.peppol_filter_b2b', 'Clients B2B (TVA/BCE)'), icon: Building2, iconClass: 'text-indigo-500' },
        ...(kpiStats.b2bMissingVatCount > 0 ? [{ key: 'b2b_no_vat', label: `${t('invoicing.peppol_filter_b2b_no_vat', 'B2B sans TVA')} (${kpiStats.b2bMissingVatCount})`, icon: AlertTriangle, iconClass: 'text-amber-500' }] : [])
    ]

    const filteredOrders = useMemo(() => {
        return teamPeriodOrders.filter(wo => {
            if (statusFilter === 'unfactured' && wo.is_invoiced) return false
            if (statusFilter === 'proforma' && !wo.proforma_path) return false
            if (statusFilter === 'invoiced' && !wo.is_invoiced) return false
            if (statusFilter === 'quote' && !(wo.is_quote && wo.status === 'planning')) return false

            if (peppolFilter === 'sent' && wo.billtobox_status !== 'sent') return false
            if (peppolFilter === 'unsent' && wo.billtobox_status === 'sent') return false
            if (peppolFilter === 'error' && wo.billtobox_status !== 'error') return false
            if (peppolFilter === 'b2b' && !wo._fin.isB2B) return false
            if (peppolFilter === 'b2b_no_vat' && !(wo._fin.isB2B && !wo._fin.isPeppolReady)) return false

            return true
        })
    }, [teamPeriodOrders, statusFilter, peppolFilter])

    const handleExportCSV = () => {
        if (activeTab === 'base_calcul') {
            handleExportBaseCalculCSV()
            return
        }
        const headers = ['Nr Document', 'Data', 'Client', 'Tip Client', 'Cod TVA / BCE', 'Peppol Endpoint', 'Adresa', 'Echipa', 'Valoare HT (EUR)', 'TVA (%)', 'Total TTC (EUR)', 'Status Factura', 'Status Peppol / Billtobox', 'Data Transmiterii Peppol']
        const rows = filteredOrders.map(wo => [
            (wo.is_invoiced && wo.invoice_number) ? wo.invoice_number : (wo.quote_number || '—'),
            wo._effectiveDate || '',
            `"${String(wo.client_name || '').replace(/"/g, '""')}"`,
            wo._fin.isB2B ? 'B2B' : 'B2C',
            `"${wo._fin.rawVat || ''}"`,
            `"${wo._fin.peppolEndpoint || ''}"`,
            `"${String(wo.site_address || wo.site_name || '').replace(/"/g, '""')}"`,
            `"${String(wo.assigned_team_name || '').replace(/"/g, '""')}"`,
            wo._fin.net.toFixed(2),
            wo._fin.vatRate,
            wo._fin.gross.toFixed(2),
            wo.is_invoiced ? 'FACTURAT' : (wo.proforma_path ? 'PROFORMA' : 'NEFACTURAT'),
            wo.billtobox_status === 'sent' ? 'TRIMIS PEPPOL' : (wo.billtobox_status === 'error' ? 'EROARE PEPPOL' : 'NETRIMIS'),
            wo.billtobox_sent_at ? new Date(wo.billtobox_sent_at).toLocaleString('ro-RO') : ''
        ])
        const csv = 'data:text/csv;charset=utf-8,\uFEFF' + [headers.join(','), ...rows.map(r => r.join(','))].join('\n')
        const a = document.createElement('a')
        a.href = encodeURI(csv)
        a.download = `facturare_peppol_${dateFrom || 'toate'}_${dateTo || 'toate'}.csv`
        a.click()
    }

    // ── BASE DE CALCUL (PRODUCTION RÉELLE) — date reale de la șefii de echipă + tarife reale (strict pe data lucrării start_date) ──
    const baseCalculRows = useMemo(() => {
        const startStr = dateFrom ? dateFrom.replace(/-/g, '') : '00000000'
        const endStr = dateTo ? dateTo.replace(/-/g, '') : '99999999'
        const list = enrichedOrders.filter(wo => {
            if (!wo._workDate) return false
            if (wo.status === 'cancelled' || wo.status === 'deleted') return false
            if (dateFrom || dateTo) {
                const d = wo._workDate.replace(/-/g, '')
                if (d < startStr || d > endStr) return false
            }
            if (selectedTeams.length > 0 && !selectedTeams.includes(wo.assigned_team_name)) return false
            return true
        })

        return list.map(wo => {
            const vols = Array.isArray(wo.volumes) ? wo.volumes : []
            const estSurface = vols.reduce((s, v) => s + (parseFloat(v?.quantity || 0) || 0), 0)
            const estThickness = vols.length > 0 ? (parseFloat(vols[0]?.thickness || 0) || 0) : 0

            const realSurface = parseFloat(wo.actual_surface_m2 || 0) || 0
            const realThickness = parseFloat(wo.actual_thickness_cm || 0) || 0
            const sandKg = parseFloat(wo.actual_sand_quantity || 0) || parseFloat(wo.ai_sand_kg || 0) || 0

            let cementKg = parseFloat(wo.ai_cement_kg || 0) || 0
            if (cementKg <= 0 && Array.isArray(wo.materials_consumed)) {
                const cemItem = wo.materials_consumed.find(m => String(m?.name || '').toLowerCase().includes('ciment'))
                if (cemItem) cementKg = parseFloat(cemItem.quantity || 0) || 0
            }

            const invPrices = wo.prices?.invoice || {}
            const hasMesh = invPrices.has_mesh !== undefined
                ? Boolean(invPrices.has_mesh)
                : Boolean(wo.actual_has_mesh || vols.some(v => v?.has_mesh))
            const hasFoil = invPrices.has_foil !== undefined
                ? Boolean(invPrices.has_foil)
                : Boolean(wo.actual_has_foil || vols.some(v => v?.has_foil))

            const todayISO = toLocalISO(new Date())
            const isFuture = Boolean(wo._workDate && wo._workDate > todayISO)
            const isClosed = wo.status === 'completed' || (realSurface > 0 && sandKg > 0) || (realSurface === 0 && sandKg > 0 && !isFuture)
            const machinePhotosCount = parseInt(wo.machine_photos_count || 0, 10)
            const completionPhotosCount = parseInt(wo.completion_photos_count || 0, 10)
            const hasMachinePhoto = machinePhotosCount > 0

            const effectiveSurfForPrice = realSurface > 0 ? realSurface : estSurface
            const metalicM2 = (isFuture && !isClosed)
                ? 0
                : (invPrices.mesh_m2 !== undefined && invPrices.mesh_m2 !== null
                    ? (parseFloat(invPrices.mesh_m2) || 0)
                    : (hasMesh ? effectiveSurfForPrice : 0))
            const plasticM2 = (isFuture && !isClosed)
                ? 0
                : (invPrices.foil_m2 !== undefined && invPrices.foil_m2 !== null
                    ? (parseFloat(invPrices.foil_m2) || 0)
                    : (hasFoil ? effectiveSurfForPrice : 0))

            // Compute exact price on REAL data using client's preferential pricing (if any) or global pricingSettings
            const ps = wo.effective_pricing || pricingSettings
            let realNet = wo._fin.net || 0
            let realVatRate = wo._fin.vatRate ?? (wo._fin.isB2B ? 0 : (wo.work_type === 'repair' ? 6 : 21))
            let realGross = wo._fin.gross || 0

            if (realSurface === 0 && sandKg > 0 && isClosed) {
                // Multi-day job day 1 (0 m² billed, sand/cement only — full m² billed on final day)
                realNet = 0
                realGross = 0
            } else if (ps && effectiveSurfForPrice > 0) {
                try {
                    const effectiveThickForPrice = realThickness > 0 ? realThickness : (estThickness || 5)
                    const nonChapeVols = vols.filter(v => {
                        const lbl = String(v?.label || '').toLowerCase()
                        return !(lbl.includes('sapa') || /[sșş]ap[aăâ]/i.test(v?.label || '') || /chape/i.test(v?.label || ''))
                    })
                    const realVolumes = [
                        {
                            label: 'Chape',
                            quantity: effectiveSurfForPrice,
                            thickness: effectiveThickForPrice,
                            has_mesh: hasMesh,
                            has_foil: hasFoil,
                            has_duramint: invPrices.has_duramint !== undefined ? Boolean(invPrices.has_duramint) : true,
                        },
                        ...nonChapeVols
                    ]
                    const woPricesForCalc = {
                        standard_thickness: ps.standard_thickness_cm ?? wo.prices?.standard_thickness ?? 5,
                        base: ps.base_price_sqm,
                        extra: ps.extra_thickness_price_per_cm,
                        extra_large: ps.extra_thickness_price_large,
                        extra_threshold: ps.extra_thickness_large_threshold_sqm,
                        fiber: ps.fiber_price_sqm,
                        mesh: ps.metal_mesh_price_sqm,
                        foil: ps.plastic_foil_price_sqm,
                        surface_thresholds: ps.surface_thresholds,
                        min_invoice_threshold_sqm: ps.min_invoice_threshold_sqm,
                        min_invoice_fixed_price_under: ps.min_invoice_fixed_price_under,
                        min_invoice_min_price_over: ps.min_invoice_min_price_over,
                        distance_km: wo.prices?.distance_km ?? wo.route_distance_km ?? 0,
                        discount_pct: wo.prices?.discount_pct ?? 0,
                        useVat: !wo._fin.isB2B,
                    }
                    const woForCalc = {
                        ...wo,
                        volumes: realVolumes,
                        actual_surface_m2: effectiveSurfForPrice,
                        actual_thickness_cm: effectiveThickForPrice,
                        prices: woPricesForCalc,
                    }
                    const calc = buildQuoteItems(woForCalc, ps, { isInvoice: true })
                    if (calc && Number.isFinite(calc.netAfterDiscount)) {
                        let netVal = parseFloat(calc.netAfterDiscount) || 0
                        // Adjust if partial mesh/foil m² differs from full surface
                        if (invPrices.mesh_m2 !== undefined && invPrices.mesh_m2 !== null) {
                            const meshRate = parseFloat(ps.metal_mesh_price_sqm ?? 2.5) || 0
                            const fullMesh = hasMesh ? effectiveSurfForPrice * meshRate : 0
                            netVal = netVal - fullMesh + (metalicM2 * meshRate)
                        }
                        if (invPrices.foil_m2 !== undefined && invPrices.foil_m2 !== null) {
                            const foilRate = parseFloat(ps.plastic_foil_price_sqm ?? 1.2) || 0
                            const fullFoil = hasFoil ? effectiveSurfForPrice * foilRate : 0
                            netVal = netVal - fullFoil + (plasticM2 * foilRate)
                        }
                        realNet = Math.max(0, Number(netVal.toFixed(2)))
                        realVatRate = wo._fin.isB2B
                            ? (parseFloat(ps.vat_legal_entity ?? 0) || 0)
                            : (wo.work_type === 'repair'
                                ? (parseFloat(ps.vat_physical_repair ?? 6) || 6)
                                : (parseFloat(ps.vat_physical_new ?? 21) || 21))
                        realGross = Number((realNet * (1 + realVatRate / 100)).toFixed(2))
                    }
                } catch {
                    // keep fallback from _fin
                }
            }

            const shortLoc = String(wo.site_address || wo.site_name || '—')
                .replace(/,\s*(Belgi[eë]|Belgique|Belgium)\s*$/i, '')
                .trim()

            // Cement dosage check (normal calibrated range 165–215 kg/m³, target 190 kg/m³)
            const volM3ForDosage = (realSurface > 0 && realThickness > 0)
                ? (realSurface * realThickness) / 100
                : (sandKg > 0 ? sandKg / 1600 : 0)
            const cementDosage = (volM3ForDosage >= 0.8 && cementKg > 0)
                ? Math.round(cementKg / volM3ForDosage)
                : 0
            const dosageStatus = cementDosage > 0
                ? (cementDosage < 165 ? 'low' : (cementDosage > 215 ? 'high' : 'ok'))
                : null
            const dosageExcessEur = dosageStatus === 'high'
                ? Math.round((Math.max(0, cementKg - volM3ForDosage * 190) / 1000) * (pnlCosts.cementPerTon || 170))
                : 0

            // Billing gap vs signed quote (unbilled extra m² / cm executed on site)
            const quotedNet = Number(wo._fin?.net || 0)
            const deltaSurf = (realSurface > 0 && estSurface > 0) ? Number((realSurface - estSurface).toFixed(1)) : 0
            const deltaThick = (realThickness > 0 && estThickness > 0) ? Number((realThickness - estThickness).toFixed(1)) : 0
            const billingGapEur = Number((realNet - quotedNet).toFixed(2))
            const hasBillingGap = Boolean(
                !wo.is_invoiced
                && realSurface > 0
                && estSurface > 0
                && quotedNet > 0
                && (billingGapEur >= 50 || (deltaSurf / estSurface >= 0.05 && billingGapEur >= 25))
            )

            return {
                ...wo,
                _bc: {
                    shortLoc,
                    estSurface,
                    estThickness,
                    realSurface,
                    realThickness,
                    sandKg,
                    cementKg,
                    cementDosage,
                    dosageStatus,
                    dosageExcessEur,
                    deltaSurf,
                    deltaThick,
                    billingGapEur,
                    hasBillingGap,
                    hasMesh,
                    hasFoil,
                    metalicM2,
                    plasticM2,
                    isFuture,
                    isClosed,
                    machinePhotosCount,
                    completionPhotosCount,
                    hasMachinePhoto,
                    hasPreferentialPricing: Boolean(wo.effective_pricing),
                    realNet,
                    realVatRate,
                    realGross,
                }
            }
        })
    }, [enrichedOrders, dateFrom, dateTo, selectedTeams, pricingSettings, pnlCosts.cementPerTon])

    const filteredBaseCalculRows = useMemo(() => {
        return baseCalculRows.filter(r => {
            if (baseCalculFilter === 'closed' && !r._bc.isClosed) return false
            if (baseCalculFilter === 'open' && (r._bc.isClosed || r._bc.isFuture)) return false
            if (baseCalculFilter === 'missing_photo' && (r._bc.hasMachinePhoto || r._bc.isFuture)) return false
            if (baseCalculFilter === 'dosage_alert' && (!r._bc.dosageStatus || r._bc.dosageStatus === 'ok')) return false
            if (baseCalculFilter === 'billing_gap' && !r._bc.hasBillingGap) return false
            return true
        })
    }, [baseCalculRows, baseCalculFilter])

    // Real P&L Profitability breakdown per truck/team (matching Davide Chape's Nov 2026 Excel structure)
    const baseCalculPnl = useMemo(() => {
        const teamCostMap = {}
        teamsMeta.forEach(tm => {
            if (tm.name && Number(tm.daily_fixed_cost_eur) > 0) {
                teamCostMap[tm.name] = Number(tm.daily_fixed_cost_eur)
            }
        })
        const byTeam = {}
        filteredBaseCalculRows.forEach(r => {
            const bc = r._bc
            if (bc.isFuture && !bc.isClosed) return
            const tName = r.assigned_team_name || t('common.unassigned', 'Non assigné')
            if (!byTeam[tName]) {
                byTeam[tName] = {
                    teamName: tName,
                    teamColor: r.assigned_team_color || '#64748b',
                    daysSet: new Set(),
                    jobs: 0,
                    m2: 0,
                    sandKg: 0,
                    cementKg: 0,
                    revenueHT: 0,
                    dailyFixedRate: teamCostMap[tName] ?? pnlCosts.defaultDailyFixed,
                }
            }
            const g = byTeam[tName]
            if (r._workDate) g.daysSet.add(r._workDate)
            g.jobs += 1
            g.m2 += bc.realSurface
            g.sandKg += bc.sandKg
            g.cementKg += bc.cementKg
            if (bc.realSurface > 0 || bc.isClosed) g.revenueHT += bc.realNet
        })

        const rows = Object.values(byTeam).map(g => {
            const days = g.daysSet.size
            const sandCost = (g.sandKg / 1000) * pnlCosts.sandPerTon
            const cementCost = (g.cementKg / 1000) * pnlCosts.cementPerTon
            const laborCost = g.m2 * pnlCosts.laborPerSqm
            const fixedCost = days * g.dailyFixedRate
            const totalCost = sandCost + cementCost + laborCost + fixedCost
            const netProfit = g.revenueHT - totalCost
            const marginPct = g.revenueHT > 0 ? Math.round((netProfit / g.revenueHT) * 100) : 0
            return {
                teamName: g.teamName,
                teamColor: g.teamColor,
                days,
                jobs: g.jobs,
                m2: Math.round(g.m2),
                sandTons: Number((g.sandKg / 1000).toFixed(1)),
                cementTons: Number((g.cementKg / 1000).toFixed(1)),
                revenueHT: Math.round(g.revenueHT),
                sandCost: Math.round(sandCost),
                cementCost: Math.round(cementCost),
                laborCost: Math.round(laborCost),
                fixedCost: Math.round(fixedCost),
                dailyFixedRate: g.dailyFixedRate,
                totalCost: Math.round(totalCost),
                netProfit: Math.round(netProfit),
                marginPct,
            }
        }).sort((a, b) => b.revenueHT - a.revenueHT)

        const totals = rows.reduce((acc, r) => {
            acc.days += r.days
            acc.revenueHT += r.revenueHT
            acc.sandCost += r.sandCost
            acc.cementCost += r.cementCost
            acc.laborCost += r.laborCost
            acc.fixedCost += r.fixedCost
            acc.totalCost += r.totalCost
            acc.netProfit += r.netProfit
            return acc
        }, { days: 0, revenueHT: 0, sandCost: 0, cementCost: 0, laborCost: 0, fixedCost: 0, totalCost: 0, netProfit: 0 })
        totals.marginPct = totals.revenueHT > 0 ? Math.round((totals.netProfit / totals.revenueHT) * 100) : 0

        return { rows, totals }
    }, [filteredBaseCalculRows, teamsMeta, pnlCosts, t])

    const baseCalculTotals = useMemo(() => {
        const raw = filteredBaseCalculRows.reduce((acc, r) => {
            acc.count += 1
            if (r._bc.isClosed) acc.closedCount += 1
            else if (!r._bc.isFuture) acc.openCount += 1
            if (!r._bc.hasMachinePhoto && !r._bc.isFuture) acc.missingPhotoCount += 1
            acc.surface += r._bc.realSurface
            if (r._bc.realSurface > 0) {
                acc.surfaceCount += 1
                if (r._bc.realThickness > 0) {
                    acc.volumeM3 += (r._bc.realSurface * r._bc.realThickness) / 100
                }
            }
            if (r._bc.realThickness > 0) {
                acc.thicknessSum += r._bc.realThickness
                acc.thicknessCount += 1
            }
            acc.sandKg += r._bc.sandKg
            acc.cementKg += r._bc.cementKg
            acc.metalicM2 += r._bc.metalicM2
            acc.plasticM2 += r._bc.plasticM2
            if (r._bc.realSurface > 0 || r._bc.isClosed) {
                acc.net += r._bc.realNet
                acc.gross += r._bc.realGross
            }
            return acc
        }, { count: 0, closedCount: 0, openCount: 0, missingPhotoCount: 0, surface: 0, surfaceCount: 0, volumeM3: 0, thicknessSum: 0, thicknessCount: 0, sandKg: 0, cementKg: 0, metalicM2: 0, plasticM2: 0, net: 0, gross: 0 })
        return {
            ...raw,
            volumeM3: Math.round(raw.volumeM3),
            avgSurface: raw.surfaceCount > 0 ? Math.round(raw.surface / raw.surfaceCount) : 0,
            avgThickness: raw.thicknessCount > 0 ? Number((raw.thicknessSum / raw.thicknessCount).toFixed(1)) : 0,
            avgPricePerSqm: raw.surface > 0 ? Number((raw.net / raw.surface).toFixed(1)) : 0,
            avgNetPerJob: raw.surfaceCount > 0 ? Math.round(raw.net / raw.surfaceCount) : (raw.count > 0 ? Math.round(raw.net / raw.count) : 0),
            cementPerM3: raw.volumeM3 > 0 ? Math.round(raw.cementKg / raw.volumeM3) : 0,
            metalicPct: raw.surface > 0 ? Math.round((raw.metalicM2 / raw.surface) * 100) : 0,
            plasticPct: raw.surface > 0 ? Math.round((raw.plasticM2 / raw.surface) * 100) : 0,
            closedPct: raw.count > 0 ? Math.round((raw.closedCount / raw.count) * 100) : 0,
        }
    }, [filteredBaseCalculRows])

    const handleExportBaseCalculCSV = () => {
        const headers = ['DATA', 'Client', 'Tip', 'Loc', 'Echipa', 'CM', 'Suprafata reala (m2)', 'NISIP (kg)', 'CIMENT (kg)', 'Metalic (m2)', 'Plastic (m2)', 'Pret HT (EUR)', 'TVA (%)', 'Pret TTC (EUR)', 'Stare', 'Poze Camion']
        const rows = filteredBaseCalculRows.map(r => {
            const bc = r._bc
            return [
                r._workDate || '',
                `"${String(r.client_name || '').replace(/"/g, '""')}"`,
                r._fin.isB2B ? 'B2B' : 'B2C',
                `"${String(bc.shortLoc || '').replace(/"/g, '""')}"`,
                `"${String(r.assigned_team_name || '').replace(/"/g, '""')}"`,
                bc.realThickness > 0 ? bc.realThickness : '',
                bc.realSurface > 0 ? bc.realSurface : 0,
                bc.sandKg > 0 ? Math.round(bc.sandKg) : 0,
                bc.cementKg > 0 ? Math.round(bc.cementKg) : 0,
                bc.metalicM2 > 0 ? bc.metalicM2 : 0,
                bc.plasticM2 > 0 ? bc.plasticM2 : 0,
                bc.realNet.toFixed(2),
                bc.realVatRate,
                bc.realGross.toFixed(2),
                bc.isClosed ? 'INCHISA' : 'NEINCHISA',
                bc.machinePhotosCount
            ]
        })
        rows.push([
            'TOTAL',
            `${baseCalculTotals.count} lucrari`,
            '', '', '', '',
            baseCalculTotals.surface.toFixed(1),
            Math.round(baseCalculTotals.sandKg),
            Math.round(baseCalculTotals.cementKg),
            baseCalculTotals.metalicM2.toFixed(1),
            baseCalculTotals.plasticM2.toFixed(1),
            baseCalculTotals.net.toFixed(2),
            '',
            baseCalculTotals.gross.toFixed(2),
            '', ''
        ])
        const csv = 'data:text/csv;charset=utf-8,\uFEFF' + [headers.join(','), ...rows.map(r => r.join(','))].join('\n')
        const a = document.createElement('a')
        a.href = encodeURI(csv)
        a.download = `base_calcul_${dateFrom || 'toate'}_${dateTo || 'toate'}.csv`
        a.click()
    }

    const baseCalculColumns = [
        {
            key: 'date',
            label: t('base_calcul.col_date', 'Date / Équipe'),
            sortable: true,
            sortValue: (r) => r._workDate || '',
            render: (r) => {
                const explicitRefMatch = (!r.quote_number && r.client_name)
                    ? String(r.client_name).match(/\b(?:devis?|dev)[\s#:-]*(\d{3,6})\b/i)
                    : null
                const devNum = r.quote_number
                    ? r.quote_number.replace(/^#/, '')
                    : (explicitRefMatch ? `DEV${explicitRefMatch[1]}` : null)
                return (
                    <div className="flex flex-col items-start gap-0.5 whitespace-nowrap">
                        <button
                            type="button"
                            onClick={() => navigate(`/admin/work-orders/${r.id}`)}
                            className="font-extrabold text-[13.5px] text-slate-900 dark:text-white hover:text-[color:var(--tenant-bg)] tabular-nums text-left cursor-pointer leading-tight"
                        >
                            {r._workDate ? new Date(`${r._workDate}T00:00:00`).toLocaleDateString('fr-BE', { day: '2-digit', month: '2-digit', year: '2-digit' }) : '—'}
                        </button>
                        {devNum && (
                            <span className="px-1.5 py-0.5 rounded-md text-[10.5px] font-extrabold tabular-nums bg-sky-500/12 text-sky-700 dark:text-sky-300 border border-sky-500/25 leading-none">
                                #{devNum}
                            </span>
                        )}
                        {r.assigned_team_name && (
                            <span className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-500 dark:text-slate-400 mt-0.5">
                                <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: r.assigned_team_color || '#2563EB' }} />
                                {r.assigned_team_name}
                            </span>
                        )}
                    </div>
                )
            }
        },
        {
            key: 'client',
            label: t('base_calcul.col_client_loc', 'Client & Lieu'),
            sortable: true,
            sortValue: (r) => (r.client_name || '').toLowerCase(),
            render: (r) => (
                <div className="min-w-0 max-w-[230px]">
                    <div className="flex items-center gap-1.5 flex-wrap">
                        <button
                            type="button"
                            onClick={() => navigate(`/admin/work-orders/${r.id}`)}
                            className="font-extrabold text-[13.5px] text-slate-900 dark:text-white hover:text-[color:var(--tenant-bg)] text-left truncate cursor-pointer"
                        >
                            {r.client_name || '—'}
                        </button>
                        <span className={`px-1.5 py-0.2 rounded-full text-[10px] font-extrabold ${r._fin.isB2B ? 'bg-indigo-500/10 text-indigo-700 dark:text-indigo-300' : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'}`}>
                            {r._fin.isB2B ? 'B2B' : 'B2C'}
                        </span>
                    </div>
                    <div className="text-[12px] text-slate-500 dark:text-slate-400 truncate" title={r._bc.shortLoc}>
                        {r._bc.shortLoc}
                    </div>
                </div>
            )
        },
        {
            key: 'cm_m2',
            label: t('base_calcul.col_surface_thickness', 'Surface / Épaisseur'),
            sortable: true,
            sortValue: (r) => r._bc.realSurface,
            render: (r) => (
                <div className="flex flex-col whitespace-nowrap tabular-nums leading-tight">
                    {r._bc.realSurface > 0 ? (
                        <span className="font-black text-[14px] text-slate-900 dark:text-white">{r._bc.realSurface.toLocaleString('de-DE', { maximumFractionDigits: 1 })} m²</span>
                    ) : r._bc.isClosed ? (
                        <span className="font-bold text-[13px] text-slate-400">0 m²</span>
                    ) : r._bc.estSurface > 0 ? (
                        <span className="text-[12.5px] font-bold text-slate-400">{t('base_calcul.est_short', 'est.')} {r._bc.estSurface.toLocaleString('de-DE', { maximumFractionDigits: 1 })} m²</span>
                    ) : (
                        <span className="text-slate-400 font-semibold">—</span>
                    )}
                    {r._bc.realThickness > 0 ? (
                        <span className="text-[12px] font-bold text-slate-500 dark:text-slate-400 mt-0.5">{r._bc.realThickness} cm</span>
                    ) : r._bc.estThickness > 0 && !r._bc.isClosed ? (
                        <span className="text-[11.5px] font-semibold text-slate-400 mt-0.5">{t('base_calcul.est_short', 'est.')} {r._bc.estThickness} cm</span>
                    ) : null}
                </div>
            )
        },
        {
            key: 'sand_cement',
            label: t('base_calcul.col_sand_cement', 'Sable / Ciment (kg)'),
            sortable: true,
            sortValue: (r) => r._bc.sandKg,
            render: (r) => {
                if (r._bc.sandKg <= 0 && r._bc.cementKg <= 0) {
                    return <span className="text-slate-400 font-semibold">—</span>
                }
                return (
                    <div className="flex flex-col whitespace-nowrap tabular-nums text-[12.5px]">
                        {r._bc.sandKg > 0 && (
                            <span className="font-extrabold text-slate-800 dark:text-slate-100">
                                {Math.round(r._bc.sandKg).toLocaleString('de-DE')} kg
                                <span className="text-[10.5px] font-semibold text-slate-400 ml-1">{t('base_calcul.sand_unit', 'sable')}</span>
                            </span>
                        )}
                        {r._bc.cementKg > 0 && (
                            <span className="font-bold text-slate-600 dark:text-slate-300">
                                {Math.round(r._bc.cementKg).toLocaleString('de-DE')} kg
                                <span className="text-[10.5px] font-semibold text-slate-400 ml-1">{t('base_calcul.cement_unit', 'ciment')}</span>
                            </span>
                        )}
                        {r._bc.dosageStatus === 'low' && (
                            <span
                                title={t('base_calcul.dosage_low_tip', 'Sous-dosage ciment (< 165 kg/m³) — risque de fissuration')}
                                className="mt-0.5 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-extrabold bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-500/30 w-fit"
                            >
                                <AlertTriangle className="w-2.5 h-2.5 shrink-0" />
                                {r._bc.cementDosage} kg/m³ ({t('base_calcul.dosage_low', 'bas')})
                            </span>
                        )}
                        {r._bc.dosageStatus === 'high' && (
                            <span
                                title={t('base_calcul.dosage_high_tip', 'Surdosage ciment (> 215 kg/m³) — surcoût matière')}
                                className="mt-0.5 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-extrabold bg-amber-500/15 text-amber-800 dark:text-amber-300 border border-amber-500/35 w-fit"
                            >
                                <AlertTriangle className="w-2.5 h-2.5 shrink-0" />
                                {r._bc.cementDosage} kg/m³ (+{r._bc.dosageExcessEur} €)
                            </span>
                        )}
                    </div>
                )
            }
        },
        {
            key: 'options_m2',
            label: t('base_calcul.col_mesh_foil', 'Métallique / Plastique'),
            sortable: false,
            render: (r) => {
                if (r._bc.metalicM2 <= 0 && r._bc.plasticM2 <= 0) {
                    return <span className="text-slate-400 font-semibold">—</span>
                }
                return (
                    <div className="flex flex-col gap-0.5 whitespace-nowrap tabular-nums text-[12px]">
                        {r._bc.metalicM2 > 0 && (
                            <span className="font-extrabold text-indigo-700 dark:text-indigo-300">
                                {t('base_calcul.mesh_label', 'Métallique')}: {r._bc.metalicM2.toLocaleString('de-DE', { maximumFractionDigits: 1 })} m²
                            </span>
                        )}
                        {r._bc.plasticM2 > 0 && (
                            <span className="font-extrabold text-amber-700 dark:text-amber-300">
                                {t('base_calcul.foil_label', 'Plastique')}: {r._bc.plasticM2.toLocaleString('de-DE', { maximumFractionDigits: 1 })} m²
                            </span>
                        )}
                    </div>
                )
            }
        },
        {
            key: 'price',
            label: t('base_calcul.col_price', 'Prix calculé'),
            sortable: true,
            sortValue: (r) => r._bc.realNet,
            render: (r) => (
                <div className="flex flex-col whitespace-nowrap tabular-nums">
                    <span className="font-black text-[14px] text-slate-900 dark:text-white">
                        {r._bc.realNet.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €
                    </span>
                    <span className="text-[11.5px] font-bold text-slate-500 dark:text-slate-400">
                        TTC ({r._bc.realVatRate}%): {r._bc.realGross.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €
                    </span>
                    {r._bc.hasBillingGap && (
                        <button
                            type="button"
                            onClick={() => handleOpenPreview(r)}
                            title={t('base_calcul.billing_gap_tip', 'Surface/épaisseur réelle supérieure au devis — cliquez pour mettre à jour la facture')}
                            className="mt-1 inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-extrabold bg-rose-500/15 hover:bg-rose-500/25 text-rose-700 dark:text-rose-300 border border-rose-500/30 w-fit cursor-pointer transition-colors"
                        >
                            <AlertTriangle className="w-2.5 h-2.5 shrink-0" />
                            <span>+{Math.round(r._bc.billingGapEur).toLocaleString('de-DE')} € {t('base_calcul.vs_quote_short', 'vs devis')}</span>
                        </button>
                    )}
                </div>
            )
        },
        {
            key: 'control',
            label: t('base_calcul.col_status_photos', 'Statut & Photos'),
            sortable: true,
            sortValue: (r) => r._bc.isFuture ? 3 : ((r._bc.isClosed ? 2 : 0) + (r._bc.hasMachinePhoto ? 1 : 0)),
            render: (r) => {
                if (r._bc.isFuture && !r._bc.isClosed) {
                    return (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 border border-slate-200/80 dark:border-slate-700 whitespace-nowrap">
                            <Clock className="w-3 h-3 shrink-0" />
                            {t('base_calcul.scheduled', 'Planifié')}
                        </span>
                    )
                }
                return (
                    <div className="flex flex-col items-start gap-1 whitespace-nowrap">
                        {r._bc.isClosed ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-extrabold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25">
                                <CheckCircle2 className="w-3 h-3 shrink-0" />
                                {t('base_calcul.closed', 'Clôturé')}
                            </span>
                        ) : (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-extrabold bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-500/25">
                                <AlertTriangle className="w-3 h-3 shrink-0" />
                                {t('base_calcul.not_closed', 'Non clôturé')}
                            </span>
                        )}
                        {r._bc.hasMachinePhoto ? (
                            <button
                                type="button"
                                onClick={() => setPhotoModalWo(r)}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-extrabold bg-sky-500/15 text-sky-700 dark:text-sky-300 border border-sky-500/25 hover:bg-sky-500/25 cursor-pointer"
                            >
                                <Camera className="w-3 h-3 shrink-0" />
                                {r._bc.machinePhotosCount} {t('base_calcul.truck_photo_ok', 'photo camion')}
                            </button>
                        ) : (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-extrabold bg-amber-500/15 text-amber-800 dark:text-amber-300 border border-amber-500/25">
                                <Camera className="w-3 h-3 shrink-0" />
                                {t('base_calcul.missing_truck_photo', 'Photo camion manquante')}
                            </span>
                        )}
                    </div>
                )
            }
        }
    ]

    const columns = [
        {
            key: 'date',
            label: t('invoicing.col_date_doc', 'Date / Document'),
            sortable: true,
            sortValue: (wo) => wo._effectiveDate || '',
            render: (wo) => {
                const invNum = (wo.is_invoiced && wo.invoice_number) ? wo.invoice_number.replace(/^#/, '') : null
                const explicitRefMatch = (!wo.quote_number && wo.client_name)
                    ? String(wo.client_name).match(/\b(?:devis?|dev)[\s#:-]*(\d{3,6})\b/i)
                    : null
                const devNum = wo.quote_number
                    ? wo.quote_number.replace(/^#/, '')
                    : (explicitRefMatch ? `DEV${explicitRefMatch[1]}` : null)
                const dateLabel = wo._effectiveDate
                    ? new Date(wo._effectiveDate).toLocaleDateString('fr-BE', { day: '2-digit', month: '2-digit', year: 'numeric' })
                    : '—'
                return (
                    <div className="flex flex-col items-start gap-1 whitespace-nowrap">
                        <button
                            type="button"
                            onClick={() => navigate(`/admin/invoices/${wo.id}`)}
                            className="flex flex-col items-start gap-0.5 text-left cursor-pointer group"
                        >
                            <span className="font-black text-[14px] text-slate-900 dark:text-white group-hover:text-[color:var(--tenant-bg)] tabular-nums tracking-tight leading-tight">
                                {dateLabel}
                            </span>
                            {invNum ? (
                                <span className="px-1.5 py-0.5 rounded-md text-[11px] font-black tabular-nums bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25 leading-none">
                                    #{invNum}
                                </span>
                            ) : devNum ? (
                                <span className="px-1.5 py-0.5 rounded-md text-[11px] font-extrabold tabular-nums bg-sky-500/12 text-sky-700 dark:text-sky-300 border border-sky-500/25 leading-none">
                                    #{devNum}
                                </span>
                            ) : null}
                        </button>
                        {invNum && devNum && (
                            <span className="text-[11px] font-bold text-slate-400 dark:text-slate-500 tabular-nums leading-none">
                                #{devNum}
                            </span>
                        )}
                        {wo.assigned_team_name && (
                            <span className="inline-flex items-center gap-1.5 text-[11.5px] font-extrabold text-slate-600 dark:text-slate-400">
                                <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: wo.assigned_team_color || '#2563EB' }} />
                                {wo.assigned_team_name}
                            </span>
                        )}
                    </div>
                )
            }
        },
        {
            key: 'client',
            label: t('invoicing.col_client', 'Client & TVA / BCE (Peppol)'),
            sortable: true,
            sortValue: (wo) => (wo.client_name || '').toLowerCase(),
            render: (wo) => (
                <div className="flex flex-col max-w-[280px]">
                    <div className="flex items-center gap-1.5 flex-wrap">
                        <button 
                            onClick={() => navigate(`/admin/invoices/${wo.id}`)}
                            className="font-extrabold text-slate-900 hover:text-[color:var(--tenant-bg)] dark:text-white transition-colors text-left text-[14.5px] cursor-pointer truncate max-w-[175px]" 
                            title={wo.client_name || t('invoicing.no_client', 'Sans Client')}
                        >
                            {wo.client_name || t('invoicing.no_client', 'Sans Client')}
                        </button>
                        <span className={`px-2 py-0.5 rounded-full text-[11px] font-extrabold uppercase whitespace-nowrap ${
                            wo._fin.isB2B
                                ? 'bg-indigo-500/12 text-indigo-700 dark:text-indigo-300 border border-indigo-500/20'
                                : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400'
                        }`}>
                            {wo._fin.isB2B ? 'B2B' : 'B2C'}
                        </span>
                        {wo._fin.rawVat ? (
                            <span className="px-2 py-0.5 rounded-md text-[11px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 tabular-nums border border-slate-200/80 dark:border-slate-700 whitespace-nowrap">
                                TVA: {wo._fin.rawVat}
                            </span>
                        ) : wo._fin.isB2B ? (
                            <span className="px-2 py-0.5 rounded-md text-[11px] font-bold bg-amber-50 text-amber-700 border border-amber-200 whitespace-nowrap">
                                {t('invoicing.peppol_filter_b2b_no_vat', 'TVA manquant')}
                            </span>
                        ) : null}
                    </div>
                    <span className="text-[12.5px] font-medium text-slate-500 truncate mt-0.5" title={wo.site_name || wo.site_address}>
                        {wo.site_name || wo.site_address || t('invoicing.no_address', 'Sans adresse')}
                    </span>
                </div>
            )
        },
        {
            key: 'details',
            label: t('invoicing.col_details', 'Suprafață / Grosime'),
            sortable: true,
            sortValue: (wo) => parseFloat(wo.volumes?.[0]?.quantity || wo.surface_m2 || 0),
            render: (wo) => {
                const vol = wo.volumes?.[0]
                const estSurf = parseFloat(vol?.quantity || wo.surface_m2 || 0)
                const estThick = parseFloat(vol?.thickness || wo.thickness_cm || 0)
                const realSurf = parseFloat(wo.actual_surface_m2 || 0)
                const realThick = parseFloat(wo.actual_thickness_cm || 0)

                if (!estSurf && !realSurf) return <span className="text-slate-400">—</span>

                return (
                    <div className="flex flex-col gap-0.5 tabular-nums whitespace-nowrap leading-tight">
                        {estSurf > 0 && (
                            <span className="font-black text-slate-900 dark:text-slate-100 text-[14px] whitespace-nowrap">
                                {estSurf.toLocaleString('de-DE', { maximumFractionDigits: 1 })} m²
                            </span>
                        )}
                        {estThick > 0 && (
                            <span className="text-[12px] font-bold text-slate-500 dark:text-slate-400 whitespace-nowrap">
                                {estThick} cm
                            </span>
                        )}
                        {(realSurf > 0 || realThick > 0) && (
                            <div className="flex items-center gap-1 mt-0.5">
                                <span className="text-[10px] font-black text-emerald-700 dark:text-emerald-300 uppercase tracking-wider px-1.5 py-0.2 rounded bg-emerald-500/12">
                                    {t('invoicing.real_short', 'Réel')}
                                </span>
                                <span className="text-[12px] font-extrabold text-emerald-700 dark:text-emerald-400 whitespace-nowrap">
                                    {realSurf > 0 ? `${realSurf.toLocaleString('de-DE', { maximumFractionDigits: 1 })} m²` : ''}{realSurf > 0 && realThick > 0 ? ' · ' : ''}{realThick > 0 ? `${realThick} cm` : ''}
                                </span>
                            </div>
                        )}
                    </div>
                )
            }
        },
        {
            key: 'price',
            label: t('invoicing.col_price', 'Valoare (€ HT / TTC)'),
            sortable: true,
            sortValue: (wo) => wo._fin?.net || 0,
            render: (wo) => {
                const { net, vatRate, gross } = wo._fin
                const bcMatch = baseCalculRows.find(r => r.id === wo.id)
                const gap = bcMatch?._bc
                return (
                    <div className="tabular-nums whitespace-nowrap">
                        <div className="text-[15.5px] font-black text-slate-900 dark:text-white leading-tight">
                            {net > 0 ? `${net.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €` : '—'}
                        </div>
                        {net > 0 && (
                            <div className="text-[12px] font-semibold text-slate-500 mt-0.5">
                                TTC ({vatRate}%): <strong className="text-slate-700 dark:text-slate-300">{gross.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €</strong>
                            </div>
                        )}
                        {gap?.hasBillingGap && (
                            <button
                                type="button"
                                onClick={() => handleOpenPreview(wo)}
                                title={t('base_calcul.billing_gap_tip', 'Surface/épaisseur réelle supérieure au devis — cliquez pour mettre à jour la facture')}
                                className="mt-1 inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-extrabold bg-rose-500/15 hover:bg-rose-500/25 text-rose-700 dark:text-rose-300 border border-rose-500/30 cursor-pointer transition-colors"
                            >
                                <AlertTriangle className="w-2.5 h-2.5 shrink-0" />
                                <span>
                                    +{Math.round(gap.billingGapEur).toLocaleString('de-DE')} € {t('base_calcul.vs_quote_short', 'vs devis')}
                                    {gap.deltaSurf > 0 ? ` (+${gap.deltaSurf} m²)` : ''}
                                </span>
                            </button>
                        )}
                    </div>
                )
            }
        },
        {
            key: 'status',
            label: t('invoicing.col_status', 'Status Factură'),
            sortable: true,
            sortValue: (wo) => wo.is_invoiced ? 3 : wo.proforma_path ? 2 : wo.confirmed_at ? 1 : 0,
            render: (wo) => {
                const confirmedBadge = wo.confirmed_at ? (
                    <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-600 mt-1 whitespace-nowrap">
                        <CheckCircle2 className="w-3 h-3 shrink-0" />
                        {t('invoicing.client_confirmed', 'Confirmé client')}
                    </span>
                ) : null

                if (wo.is_invoiced) {
                    return (
                        <div className="flex flex-col items-start">
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[12px] font-extrabold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25 whitespace-nowrap">
                                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                                {t('invoicing.status_invoiced', 'Facturé')}
                            </span>
                            {confirmedBadge}
                        </div>
                    )
                }
                if (wo.proforma_path) {
                    return (
                        <div className="flex flex-col items-start">
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[12px] font-extrabold bg-sky-500/12 text-sky-700 dark:text-sky-300 border border-sky-500/25 whitespace-nowrap">
                                <Clock className="w-3.5 h-3.5 shrink-0" />
                                {t('invoicing.status_proforma', 'Proforma')}
                            </span>
                            {confirmedBadge}
                        </div>
                    )
                }
                if (wo.is_quote && wo.status === 'planning') {
                    return (
                        <div className="flex flex-col items-start">
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[12px] font-extrabold bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200 border border-slate-200/90 whitespace-nowrap">
                                <CalendarDays className="w-3.5 h-3.5 shrink-0" />
                                {t('invoicing.filter_planned_quote', 'Devis Planifié')}
                            </span>
                            {confirmedBadge}
                        </div>
                    )
                }
                return (
                    <div className="flex flex-col items-start">
                        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[12px] font-extrabold bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400 border border-slate-200/80 whitespace-nowrap">
                            <CircleDot className="w-3.5 h-3.5 shrink-0" />
                            {t('invoicing.status_notinvoiced', 'Non facturé')}
                        </span>
                        {confirmedBadge}
                    </div>
                )
            }
        },
        {
            key: 'peppol',
            label: 'Peppol',
            sortable: true,
            sortValue: (wo) => wo.billtobox_status === 'sent' ? 3 : wo.billtobox_status === 'error' ? 2 : wo.billtobox_status === 'pending' ? 1 : 0,
            render: (wo) => {
                const status = wo.billtobox_status || 'none'
                const sentAt = wo.billtobox_sent_at ? new Date(wo.billtobox_sent_at).toLocaleString('fr-BE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : null
                const endpointHint = wo._fin.peppolEndpoint ? ` · ${wo._fin.peppolEndpoint}` : ''

                if (status === 'sent') {
                    return (
                        <div className="flex items-center gap-1.5 whitespace-nowrap">
                            <span
                                className="inline-flex items-center gap-1 h-7.5 px-2.5 rounded-full text-[12px] font-extrabold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25"
                                title={`${sentAt || 'OK'}${endpointHint}`}
                            >
                                <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                                {t('invoicing.peppol_sent_badge', 'Envoyé')}
                            </span>
                            <button
                                type="button"
                                onClick={(e) => { e.stopPropagation(); handleSendToBilltobox(wo.id) }}
                                className="w-7.5 h-7.5 rounded-full bg-white hover:bg-slate-100 dark:bg-slate-800 border border-slate-200/90 dark:border-slate-700 text-slate-500 hover:text-slate-900 flex items-center justify-center transition-colors cursor-pointer shrink-0"
                                title={t('invoicing.peppol_resend_tooltip', 'Retransmettre via Peppol / Billtobox')}
                            >
                                <Send className="w-3.5 h-3.5" />
                            </button>
                        </div>
                    )
                }

                if (status === 'pending') {
                    return (
                        <span className="inline-flex items-center gap-1 h-7.5 px-2.5 rounded-full text-[12px] font-bold bg-amber-500/15 text-amber-700 border border-amber-500/25 whitespace-nowrap">
                            <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                            {t('invoicing.peppol_sending_badge', 'Envoi...')}
                        </span>
                    )
                }

                if (status === 'error') {
                    return (
                        <div className="flex items-center gap-1.5 whitespace-nowrap">
                            <span
                                className="inline-flex items-center gap-1 h-7.5 px-2.5 rounded-full text-[12px] font-extrabold bg-rose-500/15 text-rose-700 border border-rose-500/25"
                                title={wo.billtobox_error || 'Error'}
                            >
                                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                                {t('invoicing.peppol_error_badge', 'Erreur')}
                            </span>
                            <button
                                type="button"
                                onClick={(e) => { e.stopPropagation(); handleSendToBilltobox(wo.id) }}
                                className="w-7.5 h-7.5 rounded-full bg-[color:var(--tenant-bg)] hover:brightness-95 text-white flex items-center justify-center transition-all cursor-pointer shrink-0"
                                title={t('invoicing.peppol_resend_tooltip', 'Retransmettre via Peppol / Billtobox')}
                            >
                                <Send className="w-3.5 h-3.5" />
                            </button>
                        </div>
                    )
                }

                if (!wo.is_invoiced) {
                    return (
                        <span
                            className="text-[12px] font-semibold text-slate-400 dark:text-slate-500 whitespace-nowrap select-none"
                            title={t('invoicing.peppol_requires_invoice', 'Émettre la facture avant l’envoi Peppol')}
                        >
                            —
                        </span>
                    )
                }

                return (
                    <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); handleSendToBilltobox(wo.id) }}
                        className="h-7.5 px-3 rounded-full text-[12px] font-bold bg-slate-100/90 hover:bg-[color:var(--tenant-bg)] text-slate-700 dark:bg-slate-800 dark:text-slate-200 hover:text-white border border-slate-200/80 dark:border-slate-700 hover:border-transparent inline-flex items-center gap-1.5 transition-all cursor-pointer whitespace-nowrap"
                        title={`${t('invoicing.peppol_send_tooltip', 'Transmettre via Peppol / Billtobox')}${endpointHint}`}
                    >
                        <Send className="w-3 h-3 shrink-0" />
                        {t('invoicing.peppol_send_btn', 'Envoyer')}
                    </button>
                )
            }
        },
        {
            key: 'actions',
            label: t('invoicing.col_actions', 'Acțiuni'),
            render: (wo) => (
                <div className="flex items-center justify-end gap-1.5 pr-1">
                    {!wo.is_invoiced && (
                        <button
                            onClick={(e) => { e.stopPropagation(); handleMarkInvoiced(wo.id) }}
                            className="h-8.5 px-3 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white text-[12px] font-extrabold flex items-center gap-1 shadow-2xs transition-all cursor-pointer whitespace-nowrap"
                            title="Emite Factura Fiscală"
                        >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            {t('invoicing.btn_invoice', 'Facturer')}
                        </button>
                    )}
                    <ActionMenu 
                        wo={wo} 
                        onEdit={handleOpenPreview} 
                        onMarkInvoiced={handleMarkInvoiced} 
                        onStorno={handleStornoInvoice}
                        onCopyLink={handleCopyLink}
                        copiedToken={copiedToken}
                        onSendToBilltobox={handleSendToBilltobox}
                        onDownloadPeppolXml={handleDownloadPeppolXml}
                        onCheckPeppol={(item) => setPeppolCheckWo(item)}
                        onPreviewPdf={setPdfPreviewUrl}
                    />
                </div>
            )
        }
    ]

    const handleUpdateItem = (id, field, value) => {
        setProformaConfig(p => ({
            ...p,
            items: p.items.map(it => it.id === id ? { ...it, [field]: value } : it)
        }))
    }

    const handleAddItem = () => {
        setProformaConfig(p => ({
            ...p,
            items: [...p.items, { id: Date.now().toString(), desc: t('invoicing.new_item_default', 'Nouveau matériel/service'), qty: 1, price: 0 }]
        }))
    }

    const handleRemoveItem = (id) => {
        setProformaConfig(p => ({
            ...p,
            items: p.items.filter(it => it.id !== id)
        }))
    }

    return (
        <div className="w-full space-y-4">
            {/* ── 1. HEADER DISPATCH LIVE (Apple HIG uniform height controls) ─────────── */}
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                <div>
                    <div className="flex items-center gap-2.5 flex-wrap">
                        <h1 className="text-[24px] font-black text-slate-900 dark:text-slate-100 tracking-tight leading-none">
                            {t('nav.invoicing', 'Facturation, Proformas & Peppol (Belgique)')}
                        </h1>
                    </div>
                    <p className="text-[13.5px] font-semibold text-slate-500 dark:text-slate-400 mt-1">
                        {t('invoicing.page_desc', 'Gestiunea facturilor, proformelor și evidența transmiterii electronice în rețeaua Peppol / Billtobox Belgia')}
                    </p>
                </div>

                <div className="flex items-center gap-2.5 flex-wrap">
                    <div role="tablist" className="inline-flex items-center p-1 bg-slate-200/80 dark:bg-slate-800 rounded-full border border-slate-200/80 dark:border-slate-700 shadow-inner">
                        <button
                            type="button"
                            role="tab"
                            aria-selected={activeTab === 'invoicing'}
                            onClick={() => handleSelectTab('invoicing')}
                            className={`h-8 px-3.5 rounded-full text-[13px] font-bold inline-flex items-center gap-1.5 transition-all cursor-pointer whitespace-nowrap ${
                                activeTab === 'invoicing'
                                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900'
                            }`}
                        >
                            <FileText className="w-3.5 h-3.5 shrink-0" />
                            <span>{t('invoicing.tab_invoicing', 'Facturation')}</span>
                        </button>
                        <button
                            type="button"
                            role="tab"
                            aria-selected={activeTab === 'base_calcul'}
                            onClick={() => handleSelectTab('base_calcul')}
                            className={`h-8 px-3.5 rounded-full text-[13px] font-bold inline-flex items-center gap-1.5 transition-all cursor-pointer whitespace-nowrap ${
                                activeTab === 'base_calcul'
                                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900'
                            }`}
                        >
                            <Calculator className="w-3.5 h-3.5 shrink-0" />
                            <span>{t('invoicing.tab_base_calcul', 'Base de Calcul')}</span>
                        </button>
                    </div>
                    <button
                        type="button"
                        onClick={fetchOrdersAndClients}
                        className="h-10 px-4 rounded-full bg-white hover:bg-slate-50 dark:bg-slate-800 border border-slate-200/90 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-[13.5px] font-bold inline-flex items-center justify-center gap-2 shadow-2xs transition-all cursor-pointer whitespace-nowrap"
                    >
                        <RefreshCw className={`w-4 h-4 shrink-0 ${loading ? 'animate-spin' : ''}`} />
                        <span>{t('common.refresh', 'Actualiser')}</span>
                    </button>
                    <button
                        type="button"
                        onClick={handleExportCSV}
                        className="h-10 px-4 rounded-full bg-[color:var(--tenant-bg)] hover:brightness-95 text-white text-[13.5px] font-bold inline-flex items-center justify-center gap-2 shadow-xs transition-all cursor-pointer whitespace-nowrap"
                    >
                        <FileSpreadsheet className="w-4 h-4 shrink-0" />
                        <span>{activeTab === 'base_calcul' ? t('base_calcul.export_csv', 'Exporter Base de Calcul') : t('invoicing.export_csv', 'Export CSV & Peppol')}</span>
                    </button>
                </div>
            </div>

            {/* ── 2. UNIFIED SINGLE-ROW PERIOD & TEAM FILTER BAR ── */}
            <div className="bg-white dark:bg-slate-900 rounded-[20px] shadow-[0_4px_16px_-4px_rgba(15,23,42,0.06)] border border-slate-200/90 dark:border-slate-800 px-3 py-2.5">
                <div className="flex items-center justify-between gap-2 flex-nowrap overflow-x-auto hide-scrollbar">
                    {/* Left: Month Stepper (Base de Calcul) + Period Presets */}
                    <div className="flex items-center gap-2 shrink-0">
                        {activeTab === 'base_calcul' && (
                            <div className="inline-flex items-center gap-0.5 bg-slate-100/90 dark:bg-slate-800 p-1 rounded-full border border-slate-200/80 dark:border-slate-700 h-[40px] shrink-0">
                                <button
                                    type="button"
                                    onClick={() => shiftMonthPeriod(-1)}
                                    title={t('base_calcul.prev_month', 'Mois précédent')}
                                    aria-label={t('base_calcul.prev_month', 'Mois précédent')}
                                    className="w-7 h-7 rounded-full flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-700 transition-colors cursor-pointer"
                                >
                                    <ChevronLeft className="w-4 h-4" />
                                </button>
                                <span className="px-1.5 text-[12.5px] font-black text-slate-900 dark:text-white whitespace-nowrap min-w-[105px] text-center">
                                    {activeMonthLabel}
                                </span>
                                <button
                                    type="button"
                                    onClick={() => shiftMonthPeriod(1)}
                                    title={t('base_calcul.next_month', 'Mois suivant')}
                                    aria-label={t('base_calcul.next_month', 'Mois suivant')}
                                    className="w-7 h-7 rounded-full flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-700 transition-colors cursor-pointer"
                                >
                                    <ChevronRight className="w-4 h-4" />
                                </button>
                            </div>
                        )}
                        <div className="inline-flex items-center gap-0.5 bg-slate-100/90 dark:bg-slate-800 p-1 rounded-full border border-slate-200/80 dark:border-slate-700 h-[40px] shrink-0">
                            {[
                                { id: 'all', label: t('invoicing.preset_all', 'Tout') },
                                { id: 'today', label: t('invoicing.preset_today', "Aujourd'hui") },
                                { id: 'last_7', label: t('invoicing.preset_last_7', '7 jours') },
                                { id: 'last_30', label: t('invoicing.preset_last_30', '30 jours') },
                                { id: 'current_month', label: t('invoicing.preset_current_month', 'Mois en cours') },
                                { id: 'prev_month', label: t('invoicing.preset_prev_month', 'Mois dernier') },
                                { id: 'current_year', label: t('invoicing.preset_current_year', 'Année en cours') }
                            ].map(p => (
                                <button
                                    key={p.id}
                                    type="button"
                                    onClick={() => applyPreset(p.id)}
                                    className={`h-7.5 px-2.5 rounded-full text-[12.5px] font-bold inline-flex items-center justify-center transition-all whitespace-nowrap cursor-pointer ${
                                        activePreset === p.id
                                            ? 'bg-[color:var(--tenant-bg)] text-white shadow-xs'
                                            : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 hover:bg-white/70'
                                    }`}
                                >
                                    {p.label}
                                </button>
                            ))}
                        </div>

                        {/* Middle: Team Filter Pills (inline on same row) */}
                        {allTeamNames.length > 0 && (
                            <div className="inline-flex items-center gap-0.5 bg-slate-100/90 dark:bg-slate-800 p-1 rounded-full border border-slate-200/80 dark:border-slate-700 h-[40px] shrink-0">
                                <span className="pl-2 pr-1 text-slate-400 flex items-center" title={t('invoicing.teams_label', 'Équipes :')}>
                                    <Users className="w-3.5 h-3.5 shrink-0" />
                                </span>
                                <button
                                    type="button"
                                    onClick={() => setSelectedTeams([])}
                                    className={`h-7.5 px-2.5 rounded-full text-[12.5px] font-bold inline-flex items-center justify-center transition-all whitespace-nowrap cursor-pointer ${
                                        selectedTeams.length === 0
                                            ? 'bg-[color:var(--tenant-bg)] text-white shadow-xs'
                                            : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 hover:bg-white/70'
                                    }`}
                                >
                                    {t('common.all', 'Tous')}
                                </button>
                                {allTeamNames.map(name => {
                                    const active = selectedTeams.includes(name)
                                    const dotColor = teamColorByName[name] || '#2563EB'
                                    return (
                                        <button
                                            key={name}
                                            type="button"
                                            onClick={() => toggleTeam(name)}
                                            title={name}
                                            className={`h-7.5 px-2.5 rounded-full text-[12.5px] font-bold inline-flex items-center justify-center gap-1.5 transition-all whitespace-nowrap cursor-pointer ${
                                                active
                                                    ? 'bg-[color:var(--tenant-bg)] text-white shadow-xs'
                                                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 hover:bg-white/70'
                                            }`}
                                        >
                                            <span
                                                className={`w-2 h-2 rounded-full shrink-0 ${active ? 'ring-1 ring-white/80' : ''}`}
                                                style={{ backgroundColor: dotColor }}
                                            />
                                            {name.replace(/^echipa\s+/i, '')}
                                        </button>
                                    )
                                })}
                            </div>
                        )}
                    </div>

                    {/* Right: Custom Date Range Picker (same row, h-[40px]) */}
                    <div className="flex items-center gap-1.5 bg-slate-100/90 dark:bg-slate-800 border border-slate-200/80 dark:border-slate-700 rounded-full px-3 h-[40px] shrink-0">
                        <CalendarDays className="w-3.5 h-3.5 text-[color:var(--tenant-bg)] shrink-0" />
                        <input
                            type="date"
                            value={dateFrom}
                            onChange={(e) => { setDateFrom(e.target.value); setActivePreset('custom') }}
                            className="ui-date-input bg-transparent text-[12.5px] font-bold text-slate-800 dark:text-slate-200 outline-none tabular-nums"
                        />
                        <span className="text-slate-400 font-bold">–</span>
                        <input
                            type="date"
                            value={dateTo}
                            onChange={(e) => { setDateTo(e.target.value); setActivePreset('custom') }}
                            className="ui-date-input bg-transparent text-[12.5px] font-bold text-slate-800 dark:text-slate-200 outline-none tabular-nums"
                        />
                        {(dateFrom || dateTo) && (
                            <button
                                type="button"
                                onClick={() => applyPreset('all')}
                                className="p-0.5 text-slate-400 hover:text-slate-700 rounded-full cursor-pointer"
                                title={t('invoicing.reset_period', 'Réinitialiser la période')}
                            >
                                <X className="w-3.5 h-3.5" />
                            </button>
                        )}
                    </div>
                </div>
            </div>

            {activeTab === 'base_calcul' ? (
                <>
                    {/* ── BASE DE CALCUL: 5 SMART EXECUTIVE PRODUCTION KPI CARDS ── */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-3.5">
                        {/* 1. Total Production (€) */}
                        <div
                            onClick={() => setBaseCalculFilter('all')}
                            className="bg-white dark:bg-slate-900 p-4 rounded-[20px] border border-slate-200/90 dark:border-slate-800 hover:border-slate-300 shadow-[0_4px_16px_-4px_rgba(15,23,42,0.06)] flex flex-col justify-between cursor-pointer transition-all min-w-0"
                        >
                            <div className="flex items-center justify-between gap-2 mb-1">
                                <p className="text-[13.5px] font-bold text-slate-700 dark:text-slate-200 whitespace-nowrap">{t('base_calcul.kpi_production', 'Total Production')}</p>
                                {baseCalculTotals.avgPricePerSqm > 0 && (
                                    <span className="text-[11.5px] font-extrabold text-emerald-600 dark:text-emerald-400 tabular-nums whitespace-nowrap">
                                        Ø {baseCalculTotals.avgPricePerSqm.toLocaleString('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} €/m²
                                    </span>
                                )}
                            </div>
                            <p className="text-[24px] font-black text-emerald-700 dark:text-emerald-400 leading-none tabular-nums my-2 whitespace-nowrap">
                                {Math.round(baseCalculTotals.net).toLocaleString('de-DE')} <span className="text-[14px] font-bold text-emerald-600/70">€</span>
                            </p>
                            <div className="flex items-center justify-between gap-1.5 text-[11px] font-bold text-slate-500 tabular-nums">
                                <span className="whitespace-nowrap">TTC: {Math.round(baseCalculTotals.gross).toLocaleString('de-DE')} €</span>
                                {baseCalculTotals.avgNetPerJob > 0 && (
                                    <span className="text-slate-600 dark:text-slate-300 whitespace-nowrap">Ø {baseCalculTotals.avgNetPerJob.toLocaleString('de-DE')} €</span>
                                )}
                            </div>
                        </div>

                        {/* 2. Surface & Volume */}
                        <div className="bg-white dark:bg-slate-900 p-4 rounded-[20px] border border-slate-200/90 dark:border-slate-800 shadow-[0_4px_16px_-4px_rgba(15,23,42,0.06)] flex flex-col justify-between min-w-0">
                            <div className="flex items-center justify-between gap-2 mb-1">
                                <p className="text-[13.5px] font-bold text-slate-700 dark:text-slate-200 whitespace-nowrap">{t('base_calcul.kpi_surface_vol', 'Surface & Volume')}</p>
                                {baseCalculTotals.avgThickness > 0 && (
                                    <span className="text-[11.5px] font-extrabold text-slate-500 dark:text-slate-400 tabular-nums whitespace-nowrap">
                                        Ø {baseCalculTotals.avgThickness.toLocaleString('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} cm
                                    </span>
                                )}
                            </div>
                            <p className="text-[24px] font-black text-slate-950 dark:text-white leading-none tabular-nums my-2 whitespace-nowrap">
                                {Math.round(baseCalculTotals.surface).toLocaleString('de-DE')} <span className="text-[14px] font-bold text-slate-400">m²</span>
                            </p>
                            <div className="flex items-center justify-between gap-1.5 tabular-nums">
                                <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-extrabold bg-sky-500/12 text-sky-700 dark:text-sky-300 border border-sky-500/25 whitespace-nowrap">
                                    Ø {baseCalculTotals.avgSurface.toLocaleString('de-DE')} m²
                                </span>
                                <span className="text-[11.5px] font-bold text-slate-500 dark:text-slate-400 whitespace-nowrap">
                                    {baseCalculTotals.volumeM3.toLocaleString('de-DE')} m³ · {baseCalculTotals.count}
                                </span>
                            </div>
                        </div>

                        {/* 3. Sand & Cement + Real Dosage */}
                        <div className="bg-white dark:bg-slate-900 p-4 rounded-[20px] border border-slate-200/90 dark:border-slate-800 shadow-[0_4px_16px_-4px_rgba(15,23,42,0.06)] flex flex-col justify-between min-w-0">
                            <div className="flex items-center justify-between gap-2 mb-1">
                                <p className="text-[13.5px] font-bold text-slate-700 dark:text-slate-200 whitespace-nowrap">{t('base_calcul.kpi_materials', 'Sable & Ciment')}</p>
                                {baseCalculTotals.cementPerM3 > 0 && (
                                    <span className="text-[11px] font-extrabold text-[color:var(--tenant-bg)] tabular-nums whitespace-nowrap">
                                        {baseCalculTotals.cementPerM3} {t('base_calcul.dosage_unit', 'kg ciment/m³')}
                                    </span>
                                )}
                            </div>
                            <div className="flex items-baseline justify-between gap-2 my-2 tabular-nums">
                                <span className="text-[20px] font-black text-slate-950 dark:text-white leading-none whitespace-nowrap">
                                    {(baseCalculTotals.sandKg / 1000).toLocaleString('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} <span className="text-[12px] font-bold text-slate-400">t {t('base_calcul.sand_short', 'sable')}</span>
                                </span>
                                <span className="text-[17px] font-black text-slate-700 dark:text-slate-200 leading-none whitespace-nowrap">
                                    {(baseCalculTotals.cementKg / 1000).toLocaleString('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} <span className="text-[12px] font-bold text-slate-400">t</span>
                                </span>
                            </div>
                            <div className="flex items-center justify-between gap-1 text-[11px] font-semibold text-slate-500 tabular-nums">
                                <span className="whitespace-nowrap">{Math.round(baseCalculTotals.sandKg).toLocaleString('de-DE')} kg</span>
                                <span className="whitespace-nowrap">{Math.round(baseCalculTotals.cementKg).toLocaleString('de-DE')} kg {t('base_calcul.cement_short', 'ciment')}</span>
                            </div>
                        </div>

                        {/* 4. Reinforcement: Metallic + Plastic combined */}
                        <div className="bg-white dark:bg-slate-900 p-4 rounded-[20px] border border-slate-200/90 dark:border-slate-800 shadow-[0_4px_16px_-4px_rgba(15,23,42,0.06)] flex flex-col justify-between min-w-0">
                            <div className="flex items-center justify-between gap-2 mb-1">
                                <p className="text-[13.5px] font-bold text-slate-700 dark:text-slate-200 whitespace-nowrap">{t('base_calcul.kpi_reinforcement', 'Armature')}</p>
                                <span className="text-[11px] font-extrabold text-slate-400 tabular-nums whitespace-nowrap">
                                    {baseCalculTotals.metalicPct}% / {baseCalculTotals.plasticPct}%
                                </span>
                            </div>
                            <div className="flex items-baseline justify-between gap-2 my-2 tabular-nums">
                                <span className="text-[20px] font-black text-indigo-700 dark:text-indigo-300 leading-none whitespace-nowrap">
                                    {Math.round(baseCalculTotals.metalicM2).toLocaleString('de-DE')} <span className="text-[12px] font-bold text-indigo-400">m²</span>
                                </span>
                                <span className="text-[20px] font-black text-amber-700 dark:text-amber-300 leading-none whitespace-nowrap">
                                    {Math.round(baseCalculTotals.plasticM2).toLocaleString('de-DE')} <span className="text-[12px] font-bold text-amber-500/80">m²</span>
                                </span>
                            </div>
                            <div className="flex items-center justify-between gap-1 text-[11px] font-bold tabular-nums">
                                <span className="text-indigo-600 dark:text-indigo-400 whitespace-nowrap">{t('base_calcul.mesh_short', 'métallique')} ({baseCalculTotals.metalicPct}%)</span>
                                <span className="text-amber-600 dark:text-amber-400 whitespace-nowrap">{t('base_calcul.foil_short', 'plastique')} ({baseCalculTotals.plasticPct}%)</span>
                            </div>
                        </div>

                        {/* 5. Interactive Site Control */}
                        <div
                            onClick={() => {
                                const target = baseCalculTotals.openCount > 0 ? 'open' : (baseCalculTotals.missingPhotoCount > 0 ? 'missing_photo' : 'all')
                                setBaseCalculFilter(baseCalculFilter === target ? 'all' : target)
                            }}
                            className={`bg-white dark:bg-slate-900 p-4 rounded-[20px] border shadow-[0_4px_16px_-4px_rgba(15,23,42,0.06)] flex flex-col justify-between cursor-pointer transition-all min-w-0 ${
                                baseCalculFilter === 'open' || baseCalculFilter === 'missing_photo'
                                    ? 'border-[color:var(--tenant-bg)] ring-1 ring-sky-500/20'
                                    : 'border-slate-200/90 dark:border-slate-800 hover:border-slate-300'
                            }`}
                        >
                            <div className="flex items-center justify-between gap-2 mb-1">
                                <p className="text-[13.5px] font-bold text-slate-700 dark:text-slate-200 whitespace-nowrap">{t('base_calcul.kpi_control_title', 'Contrôle Chantiers')}</p>
                                <span className="text-[12px] font-extrabold text-emerald-600 dark:text-emerald-400 tabular-nums whitespace-nowrap">{baseCalculTotals.closedPct}%</span>
                            </div>
                            <p className="text-[22px] font-black text-slate-950 dark:text-white leading-none tabular-nums my-2 whitespace-nowrap">
                                {baseCalculTotals.closedCount}<span className="text-[14px] font-bold text-slate-400">/{baseCalculTotals.count}</span> <span className="text-[12px] font-semibold text-slate-400">{t('base_calcul.closed_short', 'clôturés')}</span>
                            </p>
                            <div className="space-y-1">
                                <div className="w-full h-1.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                                    <div className="h-full rounded-full bg-emerald-500 transition-all" style={{ width: `${baseCalculTotals.closedPct}%` }} />
                                </div>
                                <div className="flex items-center justify-between gap-1 text-[11px] font-bold tabular-nums">
                                    <span className="text-rose-600 dark:text-rose-400 whitespace-nowrap">{baseCalculTotals.openCount} {t('base_calcul.open_short', 'non clôturés')}</span>
                                    <span className="text-amber-700 dark:text-amber-400 whitespace-nowrap">{baseCalculTotals.missingPhotoCount} {t('base_calcul.no_photo_short', 'sans photo')}</span>
                                </div>
                            </div>
                        </div>
                    </div>

                    {/* ── REAL PROFITABILITY P&L STRIP PER TRUCK (Collapsible Apple HIG Card) ── */}
                    {baseCalculPnl.rows.length > 0 && (
                        <div className="bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 rounded-[20px] shadow-[0_4px_16px_-4px_rgba(15,23,42,0.06)] overflow-hidden">
                            <button
                                type="button"
                                onClick={() => setPnlOpen(v => !v)}
                                className="w-full px-5 py-3 flex flex-wrap items-center justify-between gap-3 hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition-colors cursor-pointer text-left"
                            >
                                <div className="flex items-center gap-2.5 min-w-0">
                                    <span className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 ${
                                        baseCalculPnl.totals.netProfit >= 0
                                            ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400'
                                            : 'bg-rose-500/15 text-rose-700 dark:text-rose-400'
                                    }`}>
                                        <TrendingUp className="w-4 h-4" />
                                    </span>
                                    <div className="min-w-0">
                                        <div className="flex items-center gap-2 flex-wrap">
                                            <span className="text-[13.5px] font-black text-slate-900 dark:text-white tracking-tight">
                                                {t('base_calcul.pnl_title', 'Rentabilité réelle par camion (P&L)')}
                                            </span>
                                            <span className={`px-2 py-0.5 rounded-full text-[11.5px] font-black tabular-nums whitespace-nowrap ${
                                                baseCalculPnl.totals.netProfit >= 0
                                                    ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25'
                                                    : 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-500/25'
                                            }`}>
                                                {baseCalculPnl.totals.netProfit >= 0 ? '+' : ''}{baseCalculPnl.totals.netProfit.toLocaleString('de-DE')} € ({baseCalculPnl.totals.marginPct}%)
                                            </span>
                                        </div>
                                        <p className="text-[11.5px] font-semibold text-slate-500 dark:text-slate-400 tabular-nums truncate">
                                            {t('base_calcul.pnl_revenue', 'Revenu HT')}: {baseCalculPnl.totals.revenueHT.toLocaleString('de-DE')} € − {t('base_calcul.pnl_costs', 'Coûts')}: {baseCalculPnl.totals.totalCost.toLocaleString('de-DE')} €
                                            {' '}({t('base_calcul.sand_short', 'sable')} {baseCalculPnl.totals.sandCost.toLocaleString('de-DE')} € · {t('base_calcul.cement_short', 'ciment')} {baseCalculPnl.totals.cementCost.toLocaleString('de-DE')} € · {t('base_calcul.pnl_labor', 'MO')} {baseCalculPnl.totals.laborCost.toLocaleString('de-DE')} € · {t('base_calcul.pnl_fixed', 'fixe')} {baseCalculPnl.totals.fixedCost.toLocaleString('de-DE')} €)
                                        </p>
                                    </div>
                                </div>
                                <div className="flex items-center gap-1.5 text-[12px] font-bold text-slate-500 dark:text-slate-400 shrink-0">
                                    <span>{pnlOpen ? t('common.hide', 'Masquer') : t('base_calcul.pnl_details', 'Détails par camion')}</span>
                                    <ChevronDown className={`w-4 h-4 transition-transform ${pnlOpen ? 'rotate-180' : ''}`} />
                                </div>
                            </button>

                            {pnlOpen && (
                                <div className="px-5 pb-4 pt-2 border-t border-slate-200/80 dark:border-slate-800 space-y-3">
                                    {/* Editable Unit Costs Bar */}
                                    <div className="flex flex-wrap items-center gap-3 p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700/70 text-[12px]">
                                        <span className="font-extrabold text-slate-600 dark:text-slate-300 uppercase tracking-wider text-[10.5px]">
                                            {t('base_calcul.pnl_unit_costs', 'Coûts unitaires')}:
                                        </span>
                                        {[
                                            { key: 'sandPerTon', label: t('base_calcul.pnl_sand_rate', 'Sable (€/T)') },
                                            { key: 'cementPerTon', label: t('base_calcul.pnl_cement_rate', 'Ciment (€/T)') },
                                            { key: 'laborPerSqm', label: t('base_calcul.pnl_labor_rate', 'Main-d’œuvre (€/m²)') },
                                            { key: 'defaultDailyFixed', label: t('base_calcul.pnl_fixed_rate', 'Fixe défaut (€/jour)') },
                                        ].map(field => (
                                            <label key={field.key} className="inline-flex items-center gap-1.5 font-bold text-slate-700 dark:text-slate-200">
                                                <span className="whitespace-nowrap">{field.label}</span>
                                                <input
                                                    type="number"
                                                    step="any"
                                                    min="0"
                                                    value={pnlCosts[field.key]}
                                                    onChange={e => setPnlCosts(prev => ({ ...prev, [field.key]: parseFloat(e.target.value) || 0 }))}
                                                    className="w-20 h-7 px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white font-extrabold text-[12px] tabular-nums text-right outline-none focus:ring-2 focus:ring-[color:var(--tenant-bg)]/30"
                                                />
                                            </label>
                                        ))}
                                    </div>

                                    {/* Per-Truck P&L Grid (Apple Inset Grouped — zero raw HTML tables) */}
                                    <div className="space-y-1.5 tabular-nums">
                                        <div className="hidden md:grid md:grid-cols-12 gap-2 px-3 py-1 text-[10.5px] font-extrabold uppercase tracking-wider text-slate-400">
                                            <div className="col-span-3">{t('logistics.col_team', 'Équipe / Camion')}</div>
                                            <div className="col-span-1 text-right">{t('base_calcul.pnl_days', 'Jours')}</div>
                                            <div className="col-span-1 text-right">m²</div>
                                            <div className="col-span-2 text-right">{t('base_calcul.pnl_revenue', 'Revenu HT')}</div>
                                            <div className="col-span-2 text-right">{t('base_calcul.pnl_mat_labor', 'Mat. + MO')}</div>
                                            <div className="col-span-1 text-right">{t('base_calcul.pnl_fixed', 'Fixe')}</div>
                                            <div className="col-span-2 text-right">{t('base_calcul.pnl_net_profit', 'Profit Net')}</div>
                                        </div>
                                        {baseCalculPnl.rows.map(tr => (
                                            <div
                                                key={tr.teamName}
                                                className="grid grid-cols-2 md:grid-cols-12 gap-2 items-center px-3 py-2.5 rounded-xl bg-slate-50/75 dark:bg-slate-800/45 border border-slate-200/70 dark:border-slate-700/60 text-[12.5px]"
                                            >
                                                <div className="col-span-2 md:col-span-3 flex items-center gap-2 min-w-0">
                                                    <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: tr.teamColor }} />
                                                    <div className="min-w-0">
                                                        <span className="font-extrabold text-slate-900 dark:text-white truncate block">{tr.teamName}</span>
                                                        <span className="text-[10.5px] font-semibold text-slate-400 whitespace-nowrap">
                                                            {tr.jobs} {t('invoicing.jobs_short', 'chantiers')} · {tr.sandTons} T / {tr.cementTons} T
                                                        </span>
                                                    </div>
                                                </div>
                                                <div className="md:col-span-1 md:text-right font-bold text-slate-600 dark:text-slate-300 whitespace-nowrap">
                                                    {tr.days} j
                                                </div>
                                                <div className="md:col-span-1 md:text-right font-bold text-slate-700 dark:text-slate-200 whitespace-nowrap">
                                                    {tr.m2.toLocaleString('de-DE')}
                                                </div>
                                                <div className="md:col-span-2 md:text-right font-black text-slate-900 dark:text-white whitespace-nowrap">
                                                    {tr.revenueHT.toLocaleString('de-DE')} €
                                                </div>
                                                <div className="md:col-span-2 md:text-right font-semibold text-slate-600 dark:text-slate-300 whitespace-nowrap" title={`${t('base_calcul.sand_short', 'sable')} ${tr.sandCost}€ + ${t('base_calcul.cement_short', 'ciment')} ${tr.cementCost}€ + ${t('base_calcul.pnl_labor', 'MO')} ${tr.laborCost}€`}>
                                                    −{(tr.sandCost + tr.cementCost + tr.laborCost).toLocaleString('de-DE')} €
                                                </div>
                                                <div className="md:col-span-1 md:text-right font-semibold text-slate-500 whitespace-nowrap" title={`${tr.days} × ${tr.dailyFixedRate} €/j`}>
                                                    −{tr.fixedCost.toLocaleString('de-DE')} €
                                                </div>
                                                <div className="col-span-2 md:col-span-2 md:text-right whitespace-nowrap">
                                                    <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[12px] font-black ${
                                                        tr.netProfit >= 0
                                                            ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                                            : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                                                    }`}>
                                                        {tr.netProfit >= 0 ? '+' : ''}{tr.netProfit.toLocaleString('de-DE')} € ({tr.marginPct}%)
                                                    </span>
                                                </div>
                                            </div>
                                        ))}
                                    </div>
                                </div>
                            )}
                        </div>
                    )}

                    {/* ── BASE DE CALCUL DATATABLE (Filters + Search merged on ONE single row) ── */}
                    <div className="bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 rounded-[20px] shadow-[0_4px_16px_-4px_rgba(15,23,42,0.06)] overflow-hidden flex flex-col">
                        <DataTable
                            key={`base_calcul_${activePreset}`}
                            data={filteredBaseCalculRows}
                            columns={baseCalculColumns}
                            loading={loading}
                            searchable
                            compact
                            searchPlaceholder={t('base_calcul.search', 'Rechercher par client, lieu, équipe...')}
                            defaultSortKey="date"
                            defaultSortDir={activePreset === 'all' ? 'desc' : 'asc'}
                            toolbarLeft={
                                <div className="inline-flex flex-nowrap overflow-x-auto hide-scrollbar items-center gap-0.5 bg-slate-100/90 dark:bg-slate-800 p-1 rounded-full border border-slate-200/80 dark:border-slate-700 h-[40px]">
                                    {[
                                        { key: 'all', label: `${t('common.all', 'Tous')} (${baseCalculRows.length})` },
                                        { key: 'closed', label: `${t('base_calcul.closed_plural', 'Clôturés')} (${baseCalculRows.filter(r => r._bc.isClosed).length})` },
                                        { key: 'open', label: `${t('base_calcul.not_closed_plural', 'Non clôturés')} (${baseCalculRows.filter(r => !r._bc.isClosed && !r._bc.isFuture).length})` },
                                        { key: 'missing_photo', label: `${t('base_calcul.missing_truck_photo_plural', 'Sans photo camion')} (${baseCalculRows.filter(r => !r._bc.hasMachinePhoto && !r._bc.isFuture).length})` },
                                        ...(baseCalculRows.some(r => r._bc.dosageStatus && r._bc.dosageStatus !== 'ok') ? [{ key: 'dosage_alert', label: `${t('base_calcul.dosage_filter', 'Dosage ⚠')} (${baseCalculRows.filter(r => r._bc.dosageStatus && r._bc.dosageStatus !== 'ok').length})` }] : []),
                                        ...(baseCalculRows.some(r => r._bc.hasBillingGap) ? [{ key: 'billing_gap', label: `${t('base_calcul.billing_gap_filter', 'Écart devis')} (${baseCalculRows.filter(r => r._bc.hasBillingGap).length})` }] : []),
                                    ].map(f => (
                                        <button
                                            key={f.key}
                                            type="button"
                                            onClick={() => setBaseCalculFilter(f.key)}
                                            className={`h-7.5 px-3 rounded-full text-[12.5px] font-bold inline-flex items-center justify-center transition-all cursor-pointer whitespace-nowrap ${
                                                baseCalculFilter === f.key
                                                    ? 'bg-[color:var(--tenant-bg)] text-white shadow-xs'
                                                    : 'text-slate-600 dark:text-slate-300 hover:bg-white'
                                            }`}
                                        >
                                            {f.label}
                                        </button>
                                    ))}
                                </div>
                            }
                        />
                    </div>
                </>
            ) : (
                <>
                    {/* ── 3. 6 SMART EXECUTIVE KPI CARDS (zero duplication, 100% i18n, team + period reactive) ── */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-3.5">
                {/* KPI 1: Total Volume */}
                <div
                    onClick={() => { setStatusFilter(null); setPeppolFilter('all') }}
                    className="bg-white dark:bg-slate-900 p-4 rounded-[20px] border border-slate-200/90 dark:border-slate-800 hover:border-slate-300 shadow-[0_4px_16px_-4px_rgba(15,23,42,0.06)] flex flex-col justify-between cursor-pointer transition-all min-w-0"
                >
                    <div className="flex items-center justify-between gap-2 mb-1">
                        <p className="text-[13.5px] font-bold text-slate-700 dark:text-slate-200 truncate">{t('invoicing.kpi_total_volume', 'Volume Total')}</p>
                        <span className="w-2.5 h-2.5 rounded-full bg-[color:var(--tenant-bg)] shrink-0" />
                    </div>
                    <p className="text-[24px] font-black text-slate-950 dark:text-slate-100 leading-none tabular-nums my-2 whitespace-nowrap">
                        {kpiStats.totalNet.toLocaleString('de-DE')} <span className="text-[14px] font-bold text-slate-400">€</span>
                    </p>
                    <div className="flex items-center justify-between gap-1 text-[11.5px] font-bold text-slate-500 tabular-nums">
                        <span className="whitespace-nowrap">{kpiStats.totalCount} {t('invoicing.jobs_short', 'chantiers')}</span>
                        <span className="text-[color:var(--tenant-bg)] whitespace-nowrap">TTC: {kpiStats.totalGross.toLocaleString('de-DE')} €</span>
                    </div>
                </div>

                {/* KPI 2: Surface, Average & Volume m³ */}
                <div className="bg-white dark:bg-slate-900 p-4 rounded-[20px] border border-slate-200/90 dark:border-slate-800 shadow-[0_4px_16px_-4px_rgba(15,23,42,0.06)] flex flex-col justify-between min-w-0">
                    <div className="flex items-center justify-between gap-1.5 mb-1">
                        <p className="text-[13.5px] font-bold text-slate-700 dark:text-slate-200 whitespace-nowrap">{t('invoicing.kpi_surface_avg', 'Surface')}</p>
                        {kpiStats.avgThickness > 0 && (
                            <span className="text-[11.5px] font-extrabold text-slate-500 dark:text-slate-400 tabular-nums whitespace-nowrap">
                                Ø {kpiStats.avgThickness.toLocaleString('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} cm
                            </span>
                        )}
                    </div>
                    <p className="text-[24px] font-black text-slate-950 dark:text-slate-100 leading-none tabular-nums my-2 whitespace-nowrap">
                        {kpiStats.totalSurface.toLocaleString('de-DE')} <span className="text-[14px] font-bold text-slate-400">m²</span>
                    </p>
                    <div className="flex items-center justify-between gap-1.5 tabular-nums">
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-extrabold bg-sky-500/12 text-sky-700 dark:text-sky-300 border border-sky-500/25 whitespace-nowrap">
                            Ø {kpiStats.avgSurface.toLocaleString('de-DE')} m²
                        </span>
                        {kpiStats.totalVolumeM3 > 0 && (
                            <span className="text-[11.5px] font-bold text-slate-500 dark:text-slate-400 whitespace-nowrap">
                                {kpiStats.totalVolumeM3.toLocaleString('de-DE')} m³
                            </span>
                        )}
                    </div>
                </div>

                {/* KPI 3: Average Price per Job, €/m² & €/m³ */}
                <div className="bg-white dark:bg-slate-900 p-4 rounded-[20px] border border-slate-200/90 dark:border-slate-800 shadow-[0_4px_16px_-4px_rgba(15,23,42,0.06)] flex flex-col justify-between min-w-0">
                    <div className="flex items-center justify-between gap-1.5 mb-1">
                        <p className="text-[13.5px] font-bold text-slate-700 dark:text-slate-200 whitespace-nowrap">{t('invoicing.kpi_avg_price', 'Prix Moyen')}</p>
                        <span className="text-[11.5px] font-extrabold text-emerald-600 dark:text-emerald-400 tabular-nums whitespace-nowrap">
                            / {t('invoicing.per_job', 'chantier')}
                        </span>
                    </div>
                    <p className="text-[24px] font-black text-slate-950 dark:text-slate-100 leading-none tabular-nums my-2 whitespace-nowrap">
                        {kpiStats.avgNet.toLocaleString('de-DE')} <span className="text-[14px] font-bold text-slate-400">€</span>
                    </p>
                    <div className="flex items-center justify-between gap-1.5 tabular-nums">
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-extrabold bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25 whitespace-nowrap">
                            {kpiStats.avgPricePerSqm.toLocaleString('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} €/m²
                        </span>
                        {kpiStats.avgPricePerM3 > 0 && (
                            <span className="text-[11.5px] font-bold text-slate-500 dark:text-slate-400 whitespace-nowrap">
                                {kpiStats.avgPricePerM3.toLocaleString('de-DE')} €/m³
                            </span>
                        )}
                    </div>
                </div>

                {/* KPI 4: Invoicing Progress (Invoiced vs To Invoice combined) */}
                <div
                    onClick={() => setStatusFilter(statusFilter === 'unfactured' ? null : 'unfactured')}
                    className={`bg-white dark:bg-slate-900 p-4 rounded-[20px] border shadow-[0_4px_16px_-4px_rgba(15,23,42,0.06)] flex flex-col justify-between cursor-pointer transition-all min-w-0 ${
                        statusFilter === 'unfactured'
                            ? 'border-[color:var(--tenant-bg)] ring-1 ring-sky-500/20'
                            : 'border-slate-200/90 dark:border-slate-800 hover:border-slate-300'
                    }`}
                >
                    <div className="flex items-center justify-between gap-2 mb-1">
                        <p className="text-[13.5px] font-bold text-slate-700 dark:text-slate-200 truncate">{t('invoicing.kpi_invoicing_progress', 'Facturation')}</p>
                        <span className="text-[12px] font-extrabold text-emerald-600 dark:text-emerald-400 tabular-nums whitespace-nowrap">{kpiStats.invoicedPct}%</span>
                    </div>
                    <p className="text-[24px] font-black text-slate-950 dark:text-slate-100 leading-none tabular-nums my-2 whitespace-nowrap">
                        {kpiStats.invoicedCount}<span className="text-[15px] font-bold text-slate-400">/{kpiStats.totalCount}</span> <span className="text-[12.5px] font-semibold text-slate-400">{t('invoicing.invoiced_short', 'facturés')}</span>
                    </p>
                    <div className="space-y-1.5">
                        <div className="w-full h-1.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                            <div
                                className="h-full rounded-full bg-emerald-500 transition-all"
                                style={{ width: `${kpiStats.invoicedPct}%` }}
                            />
                        </div>
                        <p className="text-[11.5px] font-bold text-amber-700 dark:text-amber-400 tabular-nums whitespace-nowrap truncate">
                            {kpiStats.toInvoiceNet.toLocaleString('de-DE')} € {t('invoicing.to_invoice_short', 'à facturer')}
                        </p>
                    </div>
                </div>

                {/* KPI 5: Client Mix B2B / B2C */}
                <div
                    onClick={() => setPeppolFilter(peppolFilter === 'b2b' ? 'all' : 'b2b')}
                    className={`bg-white dark:bg-slate-900 p-4 rounded-[20px] border shadow-[0_4px_16px_-4px_rgba(15,23,42,0.06)] flex flex-col justify-between cursor-pointer transition-all min-w-0 ${
                        peppolFilter === 'b2b'
                            ? 'border-[color:var(--tenant-bg)] ring-1 ring-sky-500/20'
                            : 'border-slate-200/90 dark:border-slate-800 hover:border-slate-300'
                    }`}
                >
                    <div className="flex items-center justify-between gap-2 mb-1">
                        <p className="text-[13.5px] font-bold text-slate-700 dark:text-slate-200 truncate">{t('invoicing.kpi_client_mix', 'Mix B2B / B2C')}</p>
                        <span className="text-[11.5px] font-extrabold text-indigo-600 dark:text-indigo-400 tabular-nums whitespace-nowrap">
                            {kpiStats.b2bCount} / {kpiStats.b2cCount}
                        </span>
                    </div>
                    <p className="text-[24px] font-black text-slate-950 dark:text-slate-100 leading-none tabular-nums my-2 whitespace-nowrap">
                        {kpiStats.b2bPct}% <span className="text-[13px] font-bold text-indigo-500">B2B</span>
                    </p>
                    <div className="space-y-1.5">
                        <div className="w-full h-1.5 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden flex">
                            <div className="h-full bg-indigo-500 transition-all" style={{ width: `${kpiStats.b2bPct}%` }} />
                        </div>
                        <p className="text-[10.5px] font-bold text-slate-500 tabular-nums whitespace-nowrap truncate" title={`B2B ${kpiStats.b2bNet.toLocaleString('de-DE')} € · B2C ${kpiStats.b2cNet.toLocaleString('de-DE')} €`}>
                            {kpiStats.b2bNet.toLocaleString('de-DE')} € / {kpiStats.b2cNet.toLocaleString('de-DE')} €
                        </p>
                    </div>
                </div>

                {/* KPI 6: VAT & Peppol Control */}
                <div
                    onClick={() => {
                        const target = kpiStats.peppolErrorCount > 0 ? 'error' : (kpiStats.b2bMissingVatCount > 0 ? 'b2b_no_vat' : 'b2b')
                        setPeppolFilter(peppolFilter === target ? 'all' : target)
                    }}
                    className={`bg-white dark:bg-slate-900 p-4 rounded-[20px] border shadow-[0_4px_16px_-4px_rgba(15,23,42,0.06)] flex flex-col justify-between cursor-pointer transition-all min-w-0 ${
                        peppolFilter === 'error' || peppolFilter === 'b2b_no_vat'
                            ? 'border-[color:var(--tenant-bg)] ring-1 ring-sky-500/20'
                            : 'border-slate-200/90 dark:border-slate-800 hover:border-slate-300'
                    }`}
                >
                    <div className="flex items-center justify-between gap-2 mb-1">
                        <p className="text-[13.5px] font-bold text-slate-700 dark:text-slate-200 truncate">{t('invoicing.kpi_vat_peppol', 'Contrôle TVA & Peppol')}</p>
                        <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                            kpiStats.peppolErrorCount > 0 ? 'bg-rose-500' : (kpiStats.b2bMissingVatCount > 0 ? 'bg-amber-500' : 'bg-emerald-500')
                        }`} />
                    </div>
                    <p className="text-[24px] font-black text-slate-950 dark:text-slate-100 leading-none tabular-nums my-2 whitespace-nowrap">
                        {kpiStats.peppolErrorCount > 0
                            ? <>{kpiStats.peppolErrorCount} <span className="text-[13px] font-semibold text-rose-500">{t('invoicing.peppol_errors_unit', 'erreurs')}</span></>
                            : kpiStats.b2bMissingVatCount > 0
                                ? <>{kpiStats.b2bMissingVatCount} <span className="text-[12.5px] font-semibold text-amber-600">{t('invoicing.b2b_missing_vat', 'B2B sans TVA')}</span></>
                                : <span className="text-[18px] text-emerald-600 dark:text-emerald-400">{t('invoicing.all_ok', 'Tout conforme')}</span>}
                    </p>
                    <div className="flex items-center justify-between gap-1 text-[11.5px] font-bold tabular-nums">
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25 whitespace-nowrap">
                            <ShieldCheck className="w-3 h-3 shrink-0" /> {kpiStats.peppolSentCount} {t('invoicing.peppol_sent_short', 'Peppol OK')}
                        </span>
                        <span className="text-slate-400 whitespace-nowrap">
                            {kpiStats.peppolErrorCount} {t('invoicing.peppol_errors_unit', 'erreurs')}
                        </span>
                    </div>
                </div>
            </div>

            {/* ── 4. UNIFIED TABLE CONTAINER (Status Filters + Search merged on ONE single row) ───── */}
            <div className="bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 rounded-[20px] shadow-[0_4px_16px_-4px_rgba(15,23,42,0.06)] overflow-hidden flex flex-col">
                <DataTable
                    data={filteredOrders}
                    columns={columns}
                    loading={loading}
                    searchable
                    compact
                    searchPlaceholder={t('invoicing.search', 'Rechercher facture/client...')}
                    defaultSortKey="date"
                    defaultSortDir="desc"
                    toolbarLeft={
                        <div className="flex items-center gap-2 flex-nowrap overflow-x-auto hide-scrollbar">
                            <div className="inline-flex flex-nowrap items-center gap-0.5 bg-slate-100/90 dark:bg-slate-800 p-1 rounded-full border border-slate-200/80 dark:border-slate-700 h-[40px] shrink-0">
                                <button
                                    type="button"
                                    onClick={() => { setStatusFilter(null); setPeppolFilter('all') }}
                                    className={`h-7.5 px-3 rounded-full text-[12.5px] font-bold inline-flex items-center justify-center gap-1 transition-all cursor-pointer whitespace-nowrap ${
                                        !statusFilter && peppolFilter === 'all'
                                            ? 'bg-[color:var(--tenant-bg)] text-white shadow-xs'
                                            : 'bg-transparent text-slate-600 dark:text-slate-300 hover:bg-white'
                                    }`}
                                >
                                    <span>{t('common.all', 'Tous')}</span>
                                    <span className="opacity-85 tabular-nums">({teamPeriodOrders.length})</span>
                                </button>
                                {STATUS_FILTERS.map(sf => (
                                    <button
                                        key={sf.key}
                                        type="button"
                                        title={sf.title}
                                        onClick={() => setStatusFilter(prev => prev === sf.key ? null : sf.key)}
                                        className={`h-7.5 px-3 rounded-full text-[12.5px] font-bold inline-flex items-center justify-center gap-1 transition-all cursor-pointer whitespace-nowrap ${
                                            statusFilter === sf.key
                                                ? 'bg-[color:var(--tenant-bg)] text-white shadow-xs'
                                                : 'bg-transparent text-slate-600 dark:text-slate-300 hover:bg-white'
                                        }`}
                                    >
                                        <span>{sf.label}</span>
                                        <span className="opacity-80 tabular-nums">{sf.count}</span>
                                    </button>
                                ))}
                            </div>
                            {peppolFilter !== 'all' && (
                                <button
                                    type="button"
                                    onClick={() => setPeppolFilter('all')}
                                    className="h-8 px-3 rounded-full bg-amber-500/15 border border-amber-500/30 text-amber-800 dark:text-amber-300 text-[12px] font-bold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
                                >
                                    <span>{PEPPOL_FILTERS.find(p => p.key === peppolFilter)?.label || peppolFilter}</span>
                                    <X className="w-3.5 h-3.5" />
                                </button>
                            )}
                        </div>
                    }
                />
            </div>
                </>
            )}

            {/* CONFIRMATION MODAL FOR CRITICAL ACTIONS (Facturează / Peppol / Storno) */}
            {confirmAction && createPortal(
                <div
                    className="fixed inset-0 z-[99999] bg-black/55 backdrop-blur-sm flex items-center justify-center p-4"
                    onClick={() => !confirmBusy && setConfirmAction(null)}
                >
                    <div
                        className="bg-white dark:bg-slate-900 rounded-[22px] max-w-md w-full p-6 shadow-2xl border border-slate-200/90 dark:border-slate-700 space-y-4"
                        onClick={e => e.stopPropagation()}
                    >
                        <div className="flex items-start gap-3">
                            <span className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 ${
                                confirmAction.type === 'storno'
                                    ? 'bg-rose-500/15 text-rose-600'
                                    : confirmAction.type === 'peppol'
                                        ? 'bg-sky-500/15 text-sky-600'
                                        : 'bg-emerald-500/15 text-emerald-600'
                            }`}>
                                {confirmAction.type === 'storno'
                                    ? <XCircle className="w-5 h-5" />
                                    : confirmAction.type === 'peppol'
                                        ? <Send className="w-5 h-5" />
                                        : <CheckCircle2 className="w-5 h-5" />}
                            </span>
                            <div className="min-w-0 flex-1">
                                <h3 className="text-[17px] font-black text-slate-900 dark:text-white leading-snug">
                                    {confirmAction.type === 'storno'
                                        ? t('invoicing.confirm_storno_title', 'Confirmer l\'annulation (Storno)')
                                        : confirmAction.type === 'peppol'
                                            ? t('invoicing.confirm_peppol_title', 'Confirmer l\'envoi vers Peppol')
                                            : t('invoicing.confirm_invoice_title', 'Confirmer l\'émission de la facture')}
                                </h3>
                                <p className="text-[13.5px] font-medium text-slate-500 dark:text-slate-400 mt-1">
                                    {confirmAction.type === 'storno'
                                        ? t('invoicing.confirm_storno_msg', 'La facture sera annulée (Storno) et reviendra au statut Proforma.')
                                        : confirmAction.type === 'peppol'
                                            ? t('invoicing.confirm_peppol_msg', 'Voulez-vous vraiment transmettre ce document vers Peppol / Billtobox ?')
                                            : t('invoicing.confirm_invoice_msg', 'Voulez-vous vraiment marquer ce chantier comme facturé ?')}
                                </p>
                                {confirmAction.type === 'storno' && confirmAction.wo?.billtobox_status === 'sent' && (
                                    <p className="mt-2 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 px-3 py-2 text-[12px] font-bold text-rose-700 dark:text-rose-300">
                                        {t('invoicing.storno_peppol_warning', 'Attention : cette facture a déjà été transmise via Peppol / Billtobox. Vous devrez également émettre une note de crédit légale pour votre comptable.')}
                                    </p>
                                )}
                            </div>
                        </div>

                        <div className="rounded-[14px] bg-slate-50 dark:bg-slate-800/80 border border-slate-200/80 dark:border-slate-700 px-4 py-3 flex items-center justify-between gap-3">
                            <div className="min-w-0">
                                <p className="text-[14px] font-extrabold text-slate-900 dark:text-white truncate">
                                    {confirmAction.wo?.client_name || '—'}
                                </p>
                                {(confirmAction.wo?.quote_number || confirmAction.wo?.invoice_number) && (
                                    <p className="text-[12px] font-bold text-slate-500 tabular-nums mt-0.5">
                                        #{confirmAction.wo.invoice_number || confirmAction.wo.quote_number}
                                    </p>
                                )}
                            </div>
                            {confirmAction.wo?._fin?.net > 0 && (
                                <div className="text-right shrink-0 tabular-nums">
                                    <p className="text-[15px] font-black text-slate-900 dark:text-white whitespace-nowrap">
                                        {confirmAction.wo._fin.net.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €
                                    </p>
                                    <p className="text-[11px] font-semibold text-slate-500 whitespace-nowrap">
                                        TTC: {confirmAction.wo._fin.gross.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €
                                    </p>
                                </div>
                            )}
                        </div>

                        <div className="flex items-center justify-end gap-2 pt-1">
                            <button
                                type="button"
                                disabled={confirmBusy}
                                onClick={() => setConfirmAction(null)}
                                className="h-10 px-4 rounded-full bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-[13.5px] font-bold transition-colors cursor-pointer"
                            >
                                {t('common.cancel', 'Annuler')}
                            </button>
                            <button
                                type="button"
                                disabled={confirmBusy}
                                onClick={async () => {
                                    const { type, wo } = confirmAction
                                    setConfirmBusy(true)
                                    try {
                                        if (type === 'invoice') await executeMarkInvoiced(wo.id)
                                        else if (type === 'storno') await executeStornoInvoice(wo.id)
                                        else if (type === 'peppol') await executeSendToBilltobox(wo.id)
                                    } finally {
                                        setConfirmBusy(false)
                                        setConfirmAction(null)
                                    }
                                }}
                                className={`h-10 px-5 rounded-full text-white text-[13.5px] font-extrabold inline-flex items-center gap-2 shadow-sm transition-all cursor-pointer disabled:opacity-60 ${
                                    confirmAction.type === 'storno'
                                        ? 'bg-rose-600 hover:bg-rose-700'
                                        : confirmAction.type === 'peppol'
                                            ? 'bg-[color:var(--tenant-bg)] hover:brightness-95'
                                            : 'bg-emerald-600 hover:bg-emerald-700'
                                }`}
                            >
                                {confirmBusy && <Loader2 className="w-4 h-4 animate-spin" />}
                                {confirmAction.type === 'storno'
                                    ? t('invoicing.confirm_storno_btn', 'Oui, annuler la facture')
                                    : confirmAction.type === 'peppol'
                                        ? t('invoicing.confirm_peppol_btn', 'Oui, transmettre')
                                        : t('invoicing.confirm_invoice_btn', 'Oui, facturer')}
                            </button>
                        </div>
                    </div>
                </div>,
                document.body
            )}

            {/* TRUCK PHOTO PREVIEW MODAL (createPortal z-[99999]) */}
            {photoModalWo && createPortal(
                <div
                    className="fixed inset-0 z-[99999] bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
                    onClick={() => setPhotoModalWo(null)}
                >
                    <div
                        className="bg-white dark:bg-slate-900 rounded-2xl max-w-3xl w-full max-h-[85vh] overflow-hidden shadow-2xl border border-slate-200 dark:border-slate-700 flex flex-col"
                        onClick={e => e.stopPropagation()}
                    >
                        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                            <div>
                                <h3 className="text-[16px] font-black text-slate-900 dark:text-white">
                                    {t('base_calcul.truck_photos_title', 'Photos compteur camion')} — {photoModalWo.client_name}
                                </h3>
                                <p className="text-[12px] font-semibold text-slate-500">{photoModalWo._bc?.shortLoc}</p>
                            </div>
                            <button
                                type="button"
                                onClick={() => setPhotoModalWo(null)}
                                className="p-2 rounded-full hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 cursor-pointer"
                            >
                                <X className="w-5 h-5" />
                            </button>
                        </div>
                        <div className="p-4 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 gap-3">
                            {(photoModalWo.machine_photo_urls || []).map((url, idx) => (
                                <a
                                    key={idx}
                                    href={url.startsWith('http') ? url : `${API_BASE}${url}`}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="block rounded-xl overflow-hidden border border-slate-200 dark:border-slate-700 bg-slate-50"
                                >
                                    <img
                                        src={url.startsWith('http') ? url : `${API_BASE}${url}`}
                                        alt={`Camion ${idx + 1}`}
                                        className="w-full h-64 object-contain bg-slate-950"
                                    />
                                </a>
                            ))}
                        </div>
                    </div>
                </div>,
                document.body
            )}

            {/* FULL PAGE PREVIEW MODAL */}
            {previewWo && createPortal(
                <div className="fixed inset-0 z-[99999] flex flex-col bg-slate-100 dark:bg-slate-950">
                    {/* Header */}
                    <div className="h-16 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-center justify-between px-6 shrink-0 shadow-sm">
                        <div className="flex items-center gap-4">
                            <button 
                                onClick={() => setPreviewWo(null)}
                                className="p-2 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-full transition-colors text-slate-500 hover:text-slate-700 dark:hover:text-slate-300"
                            >
                                <X className="w-6 h-6" />
                            </button>
                            <div>
                                <h2 className="text-xl font-black text-slate-800 dark:text-white uppercase tracking-tight">{t('invoicing.preview_title', 'APERÇU PROFORMA')}</h2>
                                <p className="text-xs font-bold text-slate-500 uppercase tracking-widest">{previewWo.client_name || t('invoicing.no_client', 'Sans Client')}</p>
                            </div>
                        </div>

                        <div className="flex items-center gap-3">
                            <button 
                                onClick={() => setPreviewWo(null)}
                                className="px-6 py-2.5 rounded-full font-bold text-slate-600 hover:bg-slate-100 transition-colors"
                            >
                                {t('invoicing.cancel', 'Annuler')}
                            </button>
                            <button 
                                onClick={confirmGeneration}
                                disabled={generatingId === previewWo.id}
                                className="px-6 py-2.5 rounded-full font-bold bg-blue-600 hover:bg-blue-700 text-white shadow-lg shadow-blue-500/30 transition-all flex items-center gap-2"
                            >
                                {generatingId === previewWo.id ? (
                                    <><Loader2 className="w-5 h-5 animate-spin" /> ...</>
                                ) : (
                                    <><CheckCircle2 className="w-5 h-5" /> {t('invoicing.confirm_issue', 'Confirmer et Émettre')}</>
                                )}
                            </button>
                        </div>
                    </div>
                    
                    {/* Body */}
                    <div className="flex-1 flex flex-col md:flex-row overflow-hidden">
                        {/* Left sidebar - Settings */}
                        <div className="w-full md:w-[350px] bg-white border-r border-slate-200 p-4 flex flex-col gap-3 overflow-y-auto shrink-0 z-20 shadow-[2px_0_10px_rgba(0,0,0,0.02)]">
                            <div>
                                <h3 className="text-[10px] font-black text-slate-800 uppercase tracking-widest mb-2">{t('invoicing.settings_title', 'Paramètres Proforma')}</h3>
                                
                                {/* Deviz Info */}
                                <div className="mb-3 p-2 bg-slate-50 rounded-lg border border-slate-100">
                                    <p className="text-[9px] font-bold text-slate-500 uppercase tracking-wider mb-1">{t('invoicing.initial_quote', 'Détails du Devis initial')}</p>
                                    <div className="text-[11px] text-slate-700 font-medium space-y-0.5">
                                        <p className="line-clamp-1" title={previewWo.title}>{previewWo.title}</p>
                                        <p className="text-slate-500">
                                            {t('invoicing.surface', 'Surface')}: {
                                                previewWo.actual_surface_m2 ? previewWo.actual_surface_m2 : 
                                                previewWo.surface_m2 ? previewWo.surface_m2 : 
                                                (() => {
                                                    if (previewWo.volumes && Array.isArray(previewWo.volumes)) {
                                                        const surfVol = previewWo.volumes.find(v => v.unit === 'm²' || v.unit === 'm2' || v.label?.toLowerCase().includes('suprafa'));
                                                        if (surfVol) return parseFloat(surfVol.quantity) || '-';
                                                    }
                                                    return '-';
                                                })()
                                            } m²
                                        </p>
                                        <p className="text-slate-500">{t('invoicing.gross_price', 'Prix Brut :')} {previewWo.estimated_price ? parseFloat(previewWo.estimated_price.replace(/[^0-9.]/g, '')).toFixed(2) : '0.00'} €</p>
                                    </div>
                                </div>

                                {/* Client Selection */}
                                <div className="space-y-2 mb-3 bg-slate-50 p-2 rounded-lg border border-slate-100">
                                    <p className="text-[9px] font-bold text-slate-500 uppercase tracking-wider mb-1">{t('invoicing.client_billing', 'Données de Facturation Client')}</p>
                                    
                                    <div className="flex items-center gap-2 flex-wrap mb-2">
                                        <div className="flex gap-0.5 bg-slate-200 dark:bg-slate-800 p-0.5 rounded-full">
                                            {[['existing', t('proforma.client_mode.existing', 'Existant')], ['new', t('proforma.client_mode.new', 'Nouveau')]].map(([m, label]) => (
                                                <button key={m} type="button" onClick={() => setProformaConfig(p => ({ ...p, client_mode: m }))}
                                                    className={`px-2 h-5 rounded-full text-[10px] font-bold transition-all ${proformaConfig.client_mode === m ? 'bg-white shadow-sm text-blue-600' : 'text-slate-500 hover:text-slate-700'}`}>
                                                    {label}
                                                </button>
                                            ))}
                                        </div>
                                        {proformaConfig.client_mode === 'new' && (
                                            <div className="flex gap-0.5 bg-slate-200 dark:bg-slate-800 p-0.5 rounded-full">
                                                {[['fizica', t('proforma.client_type.individual', 'Particulier')], ['juridica', t('proforma.client_type.company', 'Entreprise')]].map(([m, label]) => (
                                                    <button key={m} type="button" onClick={() => setProformaConfig(p => ({ ...p, client_type: m }))}
                                                        className={`px-2 h-5 rounded-full text-[10px] font-bold transition-all ${proformaConfig.client_type === m ? 'bg-white shadow-sm text-emerald-600' : 'text-slate-500 hover:text-slate-700'}`}>
                                                        {label}
                                                    </button>
                                                ))}
                                            </div>
                                        )}
                                    </div>

                                    {proformaConfig.client_mode === 'existing' ? (
                                        <div className="space-y-1.5">
                                            <div>
                                                <label className="block text-[8px] font-bold text-slate-400 uppercase tracking-wider mb-0.5">{t('proforma.select_client', 'Sélectionner Client')}</label>
                                                <SearchableSelect
                                                    value={proformaConfig.client_id}
                                                    onChange={id => {
                                                        const cl = clients.find(c => c.id === id);
                                                        if (cl) {
                                                            const details = [cl.address, cl.company_vat ? `CIF: ${cl.company_vat}` : null, cl.email, cl.phone].filter(Boolean).join('\n');
                                                            setProformaConfig(p => ({
                                                                ...p,
                                                                client_id: id,
                                                                clientName: cl.name,
                                                                clientDetails: details,
                                                                client_email: cl.email || '',
                                                                client_phone: cl.phone || '',
                                                                client_address: cl.address || ''
                                                            }));
                                                        } else {
                                                            setProformaConfig(p => ({ ...p, client_id: id }));
                                                        }
                                                    }}
                                                    options={clients.map(c => ({ value: c.id, label: c.name }))}
                                                    placeholder={t('proforma.search_client', 'Rechercher un client...')}
                                                />
                                            </div>
                                        </div>
                                    ) : (
                                        <div className="space-y-1.5">
                                            {proformaConfig.client_type === 'juridica' && (
                                                <div className="flex gap-1 items-end">
                                                    <div className="flex-1">
                                                        <label className="block text-[8px] font-bold text-slate-400 uppercase tracking-wider mb-0.5">{t('proforma.cui_vat', 'CUI / VAT (VIES)')}</label>
                                                        <input type="text" value={proformaConfig.client_company_vat} onChange={e => setProformaConfig(p => ({ ...p, client_company_vat: e.target.value.toUpperCase() }))} className="w-full px-2 py-1 h-7 text-[11px] bg-white border border-slate-200 rounded focus:border-blue-500 outline-none uppercase" placeholder="RO123456" />
                                                    </div>
                                                    <button type="button" onClick={handleViesSearch} disabled={isSearchingVies || !proformaConfig.client_company_vat} className="h-7 px-2 bg-blue-50 text-blue-600 rounded border border-blue-100 hover:bg-blue-100 disabled:opacity-50 flex items-center justify-center shrink-0">
                                                        {isSearchingVies ? <Loader2 className="w-3 h-3 animate-spin" /> : <Search className="w-3 h-3" />}
                                                    </button>
                                                </div>
                                            )}
                                            
                                            <div>
                                                <label className="block text-[8px] font-bold text-slate-400 uppercase tracking-wider mb-0.5">{proformaConfig.client_type === 'juridica' ? t('proforma.company_name', 'Nom de l\'entreprise *') : t('proforma.client_name', 'Nom du client *')}</label>
                                                <input type="text" value={proformaConfig.clientName || ''} onChange={e => setProformaConfig(p => ({ ...p, clientName: e.target.value }))} className="w-full px-2 py-1 text-[11px] bg-white border border-slate-200 rounded focus:border-blue-500 outline-none" />
                                            </div>
                                            
                                            <div>
                                                <label className="block text-[8px] font-bold text-slate-400 uppercase tracking-wider mb-0.5">{t('proforma.address_google', 'Adresse (Google)')}</label>
                                                <AddressAutocomplete
                                                    value={proformaConfig.client_address || ''}
                                                    onChange={(val) => {
                                                        const details = [val, proformaConfig.client_company_vat ? `CIF: ${proformaConfig.client_company_vat}` : null].filter(Boolean).join('\n');
                                                        setProformaConfig(p => ({ ...p, client_address: val, clientDetails: details }))
                                                    }}
                                                    onSelect={({ address }) => {
                                                        const details = [address, proformaConfig.client_company_vat ? `CIF: ${proformaConfig.client_company_vat}` : null].filter(Boolean).join('\n');
                                                        setProformaConfig(p => ({ ...p, client_address: address, clientDetails: details }))
                                                    }}
                                                    placeholder={t('proforma.search_address', 'Rechercher l\'adresse...')}
                                                    className="w-full px-2 py-1 h-7 text-[11px] bg-white border border-slate-200 rounded focus:border-blue-500 outline-none"
                                                />
                                            </div>
                                        </div>
                                    )}

                                    <div className="mt-2">
                                        <label className="block text-[8px] font-bold text-slate-400 uppercase tracking-wider mb-0.5">{t('invoicing.client_details', 'Détails (Adresse, TVA, Email)')}</label>
                                        <textarea 
                                            value={proformaConfig.clientDetails || ''} 
                                            onChange={e => setProformaConfig(p => ({ ...p, clientDetails: e.target.value }))} 
                                            rows={3}
                                            className="w-full px-2 py-1 text-[11px] bg-white border border-slate-200 rounded focus:border-blue-500 outline-none resize-none"
                                        />
                                    </div>
                                </div>

                                {/* Language selection */}
                                <div className="space-y-1.5 mb-3">
                                    <label className="block text-[8px] font-bold text-slate-400 uppercase tracking-wider mb-0.5">{t('invoicing.proforma_lang', 'Langue Proforma')}</label>
                                    <select 
                                        value={proformaConfig.lang}
                                        onChange={(e) => {
                                            const newLang = e.target.value;
                                            localStorage.setItem('proformaLang', newLang);
                                            const newConfig = { ...proformaConfig, lang: newLang };
                                            newConfig.items = calculateItems(previewWo, newConfig);
                                            setProformaConfig(newConfig);
                                        }}
                                        className="w-full px-2 py-1 text-[11px] bg-white border border-slate-200 rounded focus:border-blue-500 outline-none"
                                    >
                                        <option value="ro">Roumain</option>
                                        <option value="fr">Français</option>
                                        <option value="en">Anglais</option>
                                        <option value="de">Allemand</option>
                                        <option value="nl">Néerlandais</option>
                                    </select>
                                </div>

                                {/* Calculation Mode */}
                                <div className="space-y-1.5 mb-3">
                                    <p className="text-[9px] font-bold text-slate-500 uppercase tracking-wider">{t('invoicing.calc_mode', 'Mode de Calcul (Détails/Devis)')}</p>
                                    <label className="flex items-center gap-1.5 p-1.5 border border-slate-200 rounded cursor-pointer hover:bg-slate-50 transition-colors">
                                        <input 
                                            type="checkbox" 
                                            checked={proformaConfig.useAutoCalc}
                                            onChange={(e) => {
                                                const newConfig = { ...proformaConfig, useAutoCalc: e.target.checked };
                                                newConfig.items = calculateItems(previewWo, newConfig);
                                                setProformaConfig(newConfig);
                                            }}
                                            className="w-3.5 h-3.5 rounded text-blue-600 focus:ring-blue-500"
                                        />
                                        <span className="text-[10px] font-bold text-slate-700">{t('invoicing.detailed_calc', 'Calcul Détaillé (Chape / Matériaux)')}</span>
                                    </label>

                                    {proformaConfig.useAutoCalc && (
                                        <div className="flex gap-2 mt-1.5">
                                            <div className="flex-1">
                                                <label className="block text-[8px] font-bold text-slate-400 uppercase tracking-wider mb-0.5">{t('invoicing.surface', 'Surface')} (m²)</label>
                                                <input 
                                                    type="number" 
                                                    value={proformaConfig.surface}
                                                    onChange={(e) => {
                                                        const newConfig = { ...proformaConfig, surface: parseFloat(e.target.value) || 0 };
                                                        newConfig.items = calculateItems(previewWo, newConfig);
                                                        setProformaConfig(newConfig);
                                                    }}
                                                    className="w-full px-2 py-1 text-[11px] bg-white border border-slate-200 rounded focus:border-blue-500 outline-none"
                                                />
                                            </div>
                                            <div className="flex-1">
                                                <label className="block text-[9px] font-bold text-slate-400 uppercase tracking-wider mb-0.5">{t('invoicing.thickness', 'Épaisseur (cm)')}</label>
                                                <input 
                                                    type="number" 
                                                    value={proformaConfig.thickness}
                                                    onChange={(e) => {
                                                        const newConfig = { ...proformaConfig, thickness: parseFloat(e.target.value) || 0 };
                                                        newConfig.items = calculateItems(previewWo, newConfig);
                                                        setProformaConfig(newConfig);
                                                    }}
                                                    className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-lg focus:border-blue-500 outline-none"
                                                />
                                            </div>
                                        </div>
                                    )}
                                </div>

                                {/* Editor Options */}
                                <div className="space-y-2 mb-3">
                                    <label className="flex items-center gap-1.5 p-1.5 border border-slate-200 rounded cursor-pointer hover:bg-slate-50 transition-colors">
                                        <input 
                                            type="checkbox" 
                                            checked={proformaConfig.useVat}
                                            onChange={(e) => setProformaConfig(p => ({ ...p, useVat: e.target.checked }))}
                                            className="w-3.5 h-3.5 rounded text-blue-600 focus:ring-blue-500"
                                        />
                                        <span className="text-[10px] font-bold text-slate-700">{t('invoicing.apply_vat', 'Appliquer la TVA (Selon le régime)')}</span>
                                    </label>

                                    <div>
                                        <label className="block text-[8px] font-bold text-slate-500 uppercase tracking-wider mb-0.5">{t('invoicing.discount', 'Remise (%)')}</label>
                                        <div className="relative">
                                            <input 
                                                type="number" 
                                                min="0" max="100"
                                                value={proformaConfig.discountPct}
                                                onChange={(e) => setProformaConfig(p => ({ ...p, discountPct: Number(e.target.value) }))}
                                                className="w-full pl-2 pr-6 py-1 text-[11px] bg-white border border-slate-200 rounded text-slate-900 font-bold focus:ring-1 focus:ring-blue-500 focus:border-transparent outline-none transition-all"
                                            />
                                            <span className="absolute right-2 top-1/2 -translate-y-1/2 text-[10px] text-slate-400 font-bold">%</span>
                                        </div>
                                    </div>
                                </div>

                                {/* Items Editor */}
                                <div className="space-y-2">
                                    <div className="flex justify-between items-center">
                                        <h3 className="text-[9px] font-bold text-slate-500 uppercase tracking-wider">{t('invoicing.materials_services', 'Matériaux / Services')}</h3>
                                        <button 
                                            onClick={handleAddItem}
                                            className="text-[9px] font-bold text-blue-600 hover:text-blue-700 bg-blue-50 hover:bg-blue-100 px-2 py-1 rounded transition-colors"
                                        >
                                            {t('invoicing.add_row', '+ Ajouter une ligne')}
                                        </button>
                                    </div>

                                    <div className="space-y-1.5">
                                        {proformaConfig.items.map((item, idx) => (
                                            <div key={item.id} className="p-2 bg-slate-50 border border-slate-200 rounded relative group">
                                                <button 
                                                    onClick={() => handleRemoveItem(item.id)}
                                                    className="absolute -top-1 -right-1 bg-red-100 text-red-600 p-0.5 rounded-full opacity-0 group-hover:opacity-100 transition-opacity z-10"
                                                >
                                                    <X className="w-2.5 h-2.5" />
                                                </button>
                                                <div className="space-y-1.5">
                                                    <div>
                                                        <label className="block text-[8px] font-bold text-slate-400 uppercase tracking-wider mb-0.5">{t('invoicing.desc', 'Description')}</label>
                                                        <input 
                                                            type="text" 
                                                            value={item.desc}
                                                            onChange={(e) => handleUpdateItem(item.id, 'desc', e.target.value)}
                                                            className="w-full px-1.5 py-0.5 text-[10px] bg-white border border-slate-200 rounded focus:border-blue-500 outline-none"
                                                        />
                                                    </div>
                                                    <div className="flex gap-2">
                                                        <div className="flex-1">
                                                            <label className="block text-[8px] font-bold text-slate-400 uppercase tracking-wider mb-0.5">{t('invoicing.qty', 'Quantité')}</label>
                                                            <input 
                                                                type="number" 
                                                                min="0.01" step="0.01"
                                                                value={item.qty}
                                                                onChange={(e) => handleUpdateItem(item.id, 'qty', Number(e.target.value))}
                                                                className="w-full px-1.5 py-0.5 text-[10px] bg-white border border-slate-200 rounded focus:border-blue-500 outline-none"
                                                            />
                                                        </div>
                                                        <div className="flex-1">
                                                            <label className="block text-[8px] font-bold text-slate-400 uppercase tracking-wider mb-0.5">{t('invoicing.unit_price', 'Prix Unitaire (€)')}</label>
                                                            <input 
                                                                type="number" 
                                                                min="0" step="0.01"
                                                                value={item.price}
                                                                onChange={(e) => handleUpdateItem(item.id, 'price', Number(e.target.value))}
                                                                className="w-full px-1.5 py-0.5 text-[10px] bg-white border border-slate-200 rounded focus:border-blue-500 outline-none"
                                                            />
                                                        </div>
                                                    </div>
                                                </div>
                                            </div>
                                        ))}
                                    </div>
                                </div>
                            </div>
                        </div>

                        {/* Right area - Live Preview */}
                        <div className="flex-1 bg-slate-200 dark:bg-slate-900 overflow-y-auto p-4 md:p-8 flex justify-center">
                            <div className="w-full max-w-[800px] h-max bg-white shadow-xl rounded-xl border border-slate-200 overflow-hidden shrink-0">
                                    <ProformaView workOrderData={previewWo} config={proformaConfig} />
                            </div>
                        </div>
                    </div>
                </div>, document.body
            )}

            {toast && (
                <div className="fixed top-20 right-4 z-[9999] animate-in slide-in-from-top-4">
                    <div className={`px-4 py-2 rounded-full shadow-lg text-[11px] font-bold uppercase tracking-wide border 
                        ${toast.type === 'success' ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-red-50 text-red-700 border-red-200'}`}>
                        {toast.msg}
                    </div>
                </div>
            )}
            {pdfPreviewUrl && createPortal(
                <div className="fixed inset-0 z-[99999] flex flex-col bg-slate-100 dark:bg-slate-950">
                    <div className="h-16 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-center justify-between px-6 shrink-0 shadow-sm">
                        <div className="flex items-center gap-4">
                            <h2 className="text-xl font-black text-slate-800 dark:text-white uppercase tracking-wider">
                                {t('work_order_detail.pdf_preview', 'APERÇU DU DEVIS')}
                            </h2>
                        </div>
                        <div className="flex items-center gap-3">
                            {(!pdfPreviewUrl.wo?.is_invoiced && (pdfPreviewUrl.wo?.proforma_path || pdfPreviewUrl.wo?.is_quote)) && (
                                <button
                                    onClick={() => {
                                        handleMarkInvoiced(pdfPreviewUrl.wo.id);
                                        setPdfPreviewUrl(null);
                                    }}
                                    className="px-6 py-2.5 rounded-full font-bold bg-emerald-600 text-white hover:bg-emerald-700 shadow-lg shadow-emerald-500/30 transition-all flex items-center gap-2"
                                >
                                    <CheckCircle2 className="w-5 h-5" />
                                    {t('work_order_detail.invoicing.issue_invoice', 'Émettre la Facture')}
                                </button>
                            )}
                            {pdfPreviewUrl.wo?.is_invoiced && (
                                <button
                                    onClick={() => {
                                        handleSendToBilltobox(pdfPreviewUrl.wo.id);
                                        setPdfPreviewUrl(null);
                                    }}
                                    disabled={pdfPreviewUrl.wo?.billtobox_status === 'sent' || pdfPreviewUrl.wo?.billtobox_status === 'pending'}
                                    className={`px-6 py-2.5 rounded-full font-bold shadow-lg transition-all flex items-center gap-2 ${pdfPreviewUrl.wo?.billtobox_status === 'sent' ? 'bg-emerald-100 text-emerald-700' : 'bg-blue-600 text-white hover:bg-blue-700 shadow-blue-500/30'}`}
                                >
                                    {pdfPreviewUrl.wo?.billtobox_status === 'pending' ? <div className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin" /> : (pdfPreviewUrl.wo?.billtobox_status === 'sent' ? <CheckCircle2 className="w-5 h-5" /> : <Send className="w-5 h-5" />)}
                                    {pdfPreviewUrl.wo?.billtobox_status === 'sent' ? t('invoicing.sent_to_billtobox', 'Envoyé à Billtobox') : t('invoicing.send_to_billtobox', 'Envoyer à Billtobox')}
                                </button>
                            )}
                            <button 
                                onClick={() => setPdfPreviewUrl(null)}
                                className="px-6 py-2.5 rounded-full font-bold bg-slate-200 text-slate-700 hover:bg-slate-300 transition-colors"
                            >
                                {t('common.close', 'Fermer')}
                            </button>
                        </div>
                    </div>
                    <iframe
                        src={pdfPreviewUrl.url}
                        className="w-full flex-1 border-none bg-slate-100"
                        title="Document Preview"
                    />
                </div>,
                document.body
            )}
            {peppolCheckWo && (
                <PeppolPreflightModal
                    wo={peppolCheckWo}
                    onClose={() => setPeppolCheckWo(null)}
                    onDownloadXml={handleDownloadPeppolXml}
                    onSendPeppol={handleSendToBilltobox}
                />
            )}
        </div>
    )
}
