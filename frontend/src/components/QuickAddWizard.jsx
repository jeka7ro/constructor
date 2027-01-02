import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { 
    X, User, Building2, Search, Loader2, ChevronRight, ChevronLeft, 
    Save, Plus, Check, Layers, Grid3x3, Wind, Thermometer, Trash2, MapPin 
} from 'lucide-react';
import api from '../lib/api';
import SearchableSelect from './SearchableSelect';
import AddressAutocomplete from './AddressAutocomplete';
import { buildQuoteItems } from '../utils/priceCalculator';

const EMPTY_CLIENTS = [];

export default function QuickAddWizard({ onClose, onSuccess, clients = EMPTY_CLIENTS, showToast }) {
    const { t } = useTranslation();
    const [step, setStep] = useState(1);
    const [isSaving, setIsSaving] = useState(false);
    
    const [clientMode, setClientMode] = useState('existing'); // 'existing' or 'new'
    const [pricingSettings, setPricingSettings] = useState(null);
    const [priceManuallyEdited, setPriceManuallyEdited] = useState(false);
    const [form, setForm] = useState({
        client_id: '',
        approximate_date: new Date().toISOString().split('T')[0],
        work_type: 'new', // 'new' = 21%, 'repair' = 6%
        site_address: '',
        site_latitude: null,
        site_longitude: null,
        notes: '',
        estimated_price: ''
    });

    const [newClient, setNewClient] = useState({
        client_type: 'fizica',
        name: '',
        email: '',
        phone: '',
        cui: ''
    });

    const [sapa, setSapa] = useState({
        enabled: true,
        surfaces: [
            {
                id: 's-1',
                surface: '',
                thickness: '5',
                has_foil: false,
                has_mesh: false,
                has_fiber: false,
                has_duramint: true,
                foil_surface: '',
                mesh_surface: '',
                fiber_surface: ''
            }
        ]
    });

    const [isolation, setIsolation] = useState({
        enabled: false,
        items: [
            {
                id: 'iso-1',
                type: 'PUR',
                surface: '',
                thickness: '6',
                pur_aspiration: false,
                pur_niveller: false,
                pur_poncage: false,
                pur_protection: false,
                pur_aspiration_surface: '',
                pur_niveller_surface: '',
                pur_poncage_surface: '',
                pur_protection_surface: ''
            }
        ]
    });

    // Helper to add/remove surfaces
    const addSurface = () => {
        setSapa(prev => ({
            ...prev,
            surfaces: [...prev.surfaces, {
                id: `s-${Date.now()}`,
                surface: '',
                thickness: '5',
                has_foil: false,
                has_mesh: false,
                has_fiber: false,
                has_duramint: true,
                foil_surface: '',
                mesh_surface: '',
                fiber_surface: ''
            }]
        }));
    };

    const removeSurface = (id) => {
        setSapa(prev => ({
            ...prev,
            surfaces: prev.surfaces.filter(s => s.id !== id)
        }));
    };

    const updateSurface = (index, field, value) => {
        setSapa(prev => {
            const next = [...prev.surfaces];
            next[index] = { ...next[index], [field]: value };
            return { ...prev, surfaces: next };
        });
    };

    // Helper to add/remove isolations
    const addIsolation = () => {
        setIsolation(prev => ({
            ...prev,
            items: [
                ...prev.items,
                {
                    id: `iso-${Date.now()}`,
                    type: 'PUR',
                    surface: '',
                    thickness: '6',
                    pur_aspiration: false,
                    pur_niveller: false,
                    pur_poncage: false,
                    pur_protection: false,
                    pur_aspiration_surface: '',
                    pur_niveller_surface: '',
                    pur_poncage_surface: '',
                    pur_protection_surface: ''
                }
            ]
        }));
    };

    const removeIsolation = (id) => {
        setIsolation(prev => ({
            ...prev,
            items: prev.items.filter(item => item.id !== id)
        }));
    };

    const updateIsolation = (index, field, value) => {
        setIsolation(prev => {
            const next = [...prev.items];
            next[index] = { ...next[index], [field]: value };
            return { ...prev, items: next };
        });
    };

    const isNextDisabled = () => {
        if (step === 1) {
            if (clientMode === 'existing' && !form.client_id) return true;
            if (clientMode === 'new' && !newClient.name.trim()) return true;
        }
        if (step === 2) {
            if (sapa.enabled && sapa.surfaces.some(s => !s.surface || parseFloat(s.surface) <= 0)) {
                return true;
            }
        }
        if (step === 3) {
            if (isolation.enabled && isolation.items.some(iso => !iso.surface || parseFloat(iso.surface) <= 0)) {
                return true;
            }
        }
        return false;
    };

    // Effective client type (covers BOTH new client & existing selected client)
    const selectedExistingClient = useMemo(
        () => (clientMode === 'existing' ? clients.find(c => String(c.id) === String(form.client_id)) : null),
        [clientMode, clients, form.client_id]
    );
    const effectiveClientType = clientMode === 'new'
        ? (newClient.client_type || 'fizica')
        : (selectedExistingClient?.client_type || 'fizica');
    const isCompany = effectiveClientType === 'juridica' || effectiveClientType === 'pj';

    // Load pricing settings (with preferential tariffs when an existing client is selected)
    useEffect(() => {
        let cancelled = false;
        const clientId = clientMode === 'existing' && form.client_id ? form.client_id : null;
        const url = clientId ? `/admin/pricing-settings?client_id=${clientId}` : '/admin/pricing-settings';
        api.get(url)
            .then(res => {
                if (!cancelled && res?.data) {
                    setPricingSettings(res.data);
                }
            })
            .catch(() => {});
        return () => { cancelled = true; };
    }, [clientMode, form.client_id]);

    // Single source of truth for building volumes[] (used by BOTH Step 4 preview AND handleSave)
    const buildVolumes = useCallback(() => {
        const optSurf = (val, maxS) => {
            const n = parseFloat(val);
            if (isNaN(n) || n <= 0) return null;
            return maxS > 0 ? Math.min(maxS, n) : n;
        };
        const volumes = [];
        if (sapa.enabled) {
            const validSapaSurfaces = sapa.surfaces.filter(s => parseFloat(s.surface) > 0);
            validSapaSurfaces.forEach((s, idx) => {
                const q = parseFloat(s.surface) || 0;
                volumes.push({
                    label: validSapaSurfaces.length > 1 ? `Chape ${idx + 1}` : 'Chape',
                    quantity: q,
                    thickness: parseFloat(s.thickness) || 0,
                    unit: 'm²',
                    has_foil: !!s.has_foil,
                    has_mesh: !!s.has_mesh,
                    has_fiber: !!s.has_fiber,
                    has_duramint: !!s.has_duramint,
                    foil_surface: s.has_foil ? optSurf(s.foil_surface, q) : null,
                    mesh_surface: s.has_mesh ? optSurf(s.mesh_surface, q) : null,
                    fiber_surface: (s.has_fiber || s.has_duramint) ? optSurf(s.fiber_surface, q) : null,
                });
            });
        }
        if (isolation.enabled) {
            const validIsoItems = isolation.items.filter(iso => parseFloat(iso.surface) > 0);
            validIsoItems.forEach((iso, idx) => {
                const iSurf = parseFloat(iso.surface) || 0;
                const iThick = iso.type === 'PUR' ? Math.min(20, parseFloat(iso.thickness) || 3) : (parseFloat(iso.thickness) || 5);
                if (iso.type === 'EPS') {
                    volumes.push({
                        label: validIsoItems.length > 1 ? `Isolation EPS ${idx + 1}` : 'Isolation EPS',
                        quantity: iSurf,
                        eps_surface: iSurf,
                        thickness: iThick,
                        volume_m3: Number(((iSurf * iThick) / 100).toFixed(2)),
                        unit: 'm³',
                    });
                } else {
                    volumes.push({
                        label: validIsoItems.length > 1 ? `Isolation PUR ${idx + 1}` : 'Isolation PUR',
                        quantity: iSurf,
                        thickness: iThick,
                        unit: 'm²',
                        pur_aspiration: !!iso.pur_aspiration,
                        pur_niveller: !!iso.pur_niveller,
                        pur_poncage: !!iso.pur_poncage,
                        pur_protection: !!iso.pur_protection,
                        pur_aspiration_surface: iso.pur_aspiration ? optSurf(iso.pur_aspiration_surface, iSurf) : null,
                        pur_niveller_surface: iso.pur_niveller ? optSurf(iso.pur_niveller_surface, iSurf) : null,
                        pur_poncage_surface: iso.pur_poncage ? optSurf(iso.pur_poncage_surface, iSurf) : null,
                        pur_protection_surface: iso.pur_protection ? optSurf(iso.pur_protection_surface, iSurf) : null,
                    });
                }
            });
        }
        return volumes;
    }, [sapa, isolation]);

    // Single Source of Truth pricing calculation (includes base, extra cm, options, surface thresholds / Forfait, B2B 0% VAT!)
    const quoteCalc = useMemo(() => {
        const volumes = buildVolumes();
        const vatType = isCompany ? 0 : (form.work_type === 'repair' ? 6 : 21);
        const mockWo = {
            volumes,
            client_type: effectiveClientType,
            work_type: form.work_type,
            prices: {
                useVat: !isCompany,
                vat_type: vatType,
            },
        };
        return buildQuoteItems(mockWo, pricingSettings || {});
    }, [buildVolumes, isCompany, effectiveClientType, form.work_type, pricingSettings]);

    const forfaitItem = useMemo(
        () => (quoteCalc?.items || []).find(it => it.id === 'threshold' && it.price > 0) || null,
        [quoteCalc]
    );

    // Reset manual price override whenever inputs that affect pricing change
    useEffect(() => {
        setPriceManuallyEdited(false);
    }, [sapa, isolation, form.work_type, effectiveClientType, form.client_id, pricingSettings]);

    // Keep estimated_price (HT / Net, matching DB & WorkOrderDetail TOTAL HT) synced automatically
    useEffect(() => {
        if (step === 4 && !priceManuallyEdited) {
            const nextNet = quoteCalc?.totalNet > 0 ? quoteCalc.totalNet.toFixed(2) : '';
            setForm(prev => (prev.estimated_price === nextNet ? prev : { ...prev, estimated_price: nextNet }));
        }
    }, [step, priceManuallyEdited, quoteCalc]);

    const handleSave = async () => {
        setIsSaving(true);
        try {
            let finalClientId = form.client_id;
            
            // 1. Save new client if needed
            if (clientMode === 'new') {
                const clientRes = await api.post('/admin/clients', {
                    name: newClient.name,
                    client_type: newClient.client_type,
                    first_name: newClient.client_type === 'fizica' ? newClient.name.split(' ')[0] : '',
                    last_name: newClient.client_type === 'fizica' ? newClient.name.split(' ').slice(1).join(' ') : '',
                    company_name: newClient.client_type === 'juridica' ? newClient.name : null,
                    cui: newClient.cui || null,
                    email: newClient.email || null,
                    phone: newClient.phone || null
                });
                finalClientId = clientRes.data.id;
            }

            // 2. Prepare Volumes from shared builder
            const volumes = buildVolumes();

            // 3. Save Quote (including site address & coordinates + client_type for B2B 0% VAT)
            await api.post('/admin/work-orders', {
                title: volumes[0]?.label || 'Devis',
                client_id: finalClientId,
                client_type: effectiveClientType,
                approximate_date: form.approximate_date,
                work_type: form.work_type,
                site_address: form.site_address?.trim() || null,
                site_latitude: form.site_latitude != null && form.site_latitude !== '' ? parseFloat(form.site_latitude) : null,
                site_longitude: form.site_longitude != null && form.site_longitude !== '' ? parseFloat(form.site_longitude) : null,
                estimated_price: form.estimated_price ? String(form.estimated_price) : null,
                notes: form.notes,
                status: 'pending',
                is_quote: true,
                volumes: volumes
            });

            onSuccess();
        } catch (err) {
            console.error('Error saving quote:', err);
            const errMsg = err.response?.data?.detail 
                ? (typeof err.response.data.detail === 'string' ? err.response.data.detail : JSON.stringify(err.response.data.detail))
                : t('quotes.err_create', 'Erreur lors de la création');
            if (showToast) {
                showToast(errMsg, 'error');
            }
        } finally {
            setIsSaving(false);
        }
    };

    return createPortal(
        <div className="fixed inset-0 z-[99999] flex items-center justify-center p-4 bg-slate-950/45 backdrop-blur-md overflow-y-auto animate-in fade-in duration-200" onClick={onClose}>
            <div className="bg-white dark:bg-slate-900 rounded-[24px] backdrop-blur-3xl saturate-150 border-[1.5px] border-slate-300/95 dark:border-slate-600/85 ring-1 ring-slate-900/10 dark:ring-white/10 shadow-[0_28px_64px_-12px_rgba(15,23,42,0.38),0_8px_24px_-4px_rgba(15,23,42,0.18),inset_0_1px_0_rgba(255,255,255,0.95)] w-full max-w-3xl relative animate-in zoom-in-95 duration-200 my-auto flex flex-col max-h-[90vh] overflow-hidden" onClick={e => e.stopPropagation()}>
                
                {/* Header */}
                <div className="p-5 sm:px-6 border-b border-slate-200/80 dark:border-slate-800 bg-[#F2F4F8]/90 dark:bg-slate-900 flex items-center justify-between shrink-0">
                    <h3 className="text-[18px] font-bold text-slate-900 dark:text-white tracking-tight flex items-center gap-3">
                        <div className="w-9 h-9 rounded-full bg-sky-500/15 border border-sky-500/25 flex items-center justify-center text-sky-600">
                            <Plus className="w-5 h-5" />
                        </div>
                        {t('quotes.quick_add_title', 'Ajout Rapide Devis')}
                    </h3>
                    <button 
                        type="button"
                        onClick={onClose} 
                        className="text-slate-500 hover:text-slate-800 bg-white hover:bg-slate-100 border border-slate-300/80 rounded-full w-8 h-8 flex items-center justify-center transition-colors cursor-pointer"
                        title={t('quotes.btn_cancel', 'Annuler')}
                    >
                        <X className="w-4 h-4" />
                    </button>
                </div>

                {/* Progress Bar */}
                <div className="px-6 py-4 bg-slate-50/80 border-b border-slate-100 shrink-0">
                    <div className="flex items-center justify-between mb-2">
                        <span className="text-xs font-bold text-slate-500 uppercase tracking-wider">
                            {t('quotes.step_counter', 'Étape {{step}} / 4', { step })}
                        </span>
                        <span className="text-xs font-bold text-blue-600 uppercase tracking-wider">
                            {step === 1 ? t('quotes.step_client_details', 'Client & Détails') : 
                             step === 2 ? t('quotes.step_chape', 'Chape') : 
                             step === 3 ? t('quotes.step_isolation', 'Isolation') : 
                             t('quotes.step_summary', 'Résumé')}
                        </span>
                    </div>
                    <div className="h-1.5 bg-slate-200 rounded-xl overflow-hidden flex gap-1">
                        <div className={`h-full rounded-xl transition-all duration-300 flex-1 ${step >= 1 ? 'bg-blue-600' : 'bg-transparent'}`}></div>
                        <div className={`h-full rounded-xl transition-all duration-300 flex-1 ${step >= 2 ? 'bg-blue-600' : 'bg-transparent'}`}></div>
                        <div className={`h-full rounded-xl transition-all duration-300 flex-1 ${step >= 3 ? 'bg-blue-600' : 'bg-transparent'}`}></div>
                        <div className={`h-full rounded-xl transition-all duration-300 flex-1 ${step >= 4 ? 'bg-blue-600' : 'bg-transparent'}`}></div>
                    </div>
                </div>

                {/* Body */}
                <div className="p-6 overflow-y-auto flex-1">
                    
                    {/* STEP 1: CLIENT & DETAILS */}
                    {step === 1 && (
                        <div className="space-y-6 min-h-[360px]">
                            <div className="flex gap-2 bg-slate-100 p-1 rounded-xl w-full max-w-sm mx-auto mb-6">
                                <button 
                                    type="button" 
                                    onClick={() => setClientMode('existing')}
                                    className={`flex-1 py-2 text-xs sm:text-sm font-bold rounded-lg transition-all flex items-center justify-center gap-2 ${clientMode === 'existing' ? 'bg-white text-blue-600 shadow-sm' : 'text-slate-500 hover:text-slate-800'}`}
                                >
                                    <Search className="w-4 h-4" /> {t('quotes.client_mode_existing', 'Client Existant')}
                                </button>
                                <button 
                                    type="button" 
                                    onClick={() => setClientMode('new')}
                                    className={`flex-1 py-2 text-xs sm:text-sm font-bold rounded-lg transition-all flex items-center justify-center gap-2 ${clientMode === 'new' ? 'bg-white text-blue-600 shadow-sm' : 'text-slate-500 hover:text-slate-800'}`}
                                >
                                    <Plus className="w-4 h-4" /> {t('quotes.client_mode_new', 'Nouveau Client')}
                                </button>
                            </div>

                            {clientMode === 'existing' ? (
                                <div className="space-y-2">
                                    <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider">
                                        {t('quotes.select_client', 'Sélectionner un Client *')}
                                    </label>
                                    <SearchableSelect
                                        value={form.client_id}
                                        onChange={val => setForm({...form, client_id: val})}
                                        options={clients.map(c => ({
                                            value: c.id,
                                            label: c.name || c.company_name || `${c.first_name || ''} ${c.last_name || ''}`.trim(),
                                            subLabel: c.phone || c.email
                                        }))}
                                        placeholder={t('quotes.search_client_placeholder', '- Chercher un client -')}
                                        buttonClassName="h-12 text-sm rounded-xl border-slate-200 bg-white"
                                    />
                                </div>
                            ) : (
                                <div className="bg-slate-50 p-5 rounded-xl border border-slate-200 space-y-4">
                                    <div className="flex gap-2 bg-white p-1 rounded-xl max-w-xs border border-slate-200">
                                        <button 
                                            type="button" 
                                            onClick={() => setNewClient({ ...newClient, client_type: 'fizica' })}
                                            className={`flex-1 py-1.5 text-xs font-bold rounded-lg transition-all flex items-center justify-center gap-1.5 ${newClient.client_type === 'fizica' ? 'bg-blue-600 text-white shadow-sm' : 'text-slate-600 hover:bg-slate-100'}`}
                                        >
                                            <User className="w-3.5 h-3.5" /> {t('quotes.client_particular', 'Particulier')}
                                        </button>
                                        <button 
                                            type="button" 
                                            onClick={() => setNewClient({ ...newClient, client_type: 'juridica' })}
                                            className={`flex-1 py-1.5 text-xs font-bold rounded-lg transition-all flex items-center justify-center gap-1.5 ${newClient.client_type === 'juridica' ? 'bg-blue-600 text-white shadow-sm' : 'text-slate-600 hover:bg-slate-100'}`}
                                        >
                                            <Building2 className="w-3.5 h-3.5" /> {t('quotes.client_company', 'Entreprise')}
                                        </button>
                                    </div>
                                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                        <div>
                                            <label className="block text-xs font-medium text-slate-500 mb-1">{t('quotes.client_name_company', 'Nom / Raison Sociale *')}</label>
                                            <input type="text" className="w-full h-10 border border-slate-200 rounded-xl px-3 text-sm focus:ring-2 focus:ring-blue-500 outline-none" value={newClient.name} onChange={e => setNewClient({...newClient, name: e.target.value})} />
                                        </div>
                                        {newClient.client_type === 'juridica' && (
                                            <div>
                                                <label className="block text-xs font-medium text-slate-500 mb-1">{t('quotes.client_vat_optional', 'TVA (Optionnel)')}</label>
                                                <input type="text" className="w-full h-10 border border-slate-200 rounded-xl px-3 text-sm focus:ring-2 focus:ring-blue-500 outline-none" value={newClient.cui} onChange={e => setNewClient({...newClient, cui: e.target.value})} />
                                            </div>
                                        )}
                                        <div>
                                            <label className="block text-xs font-medium text-slate-500 mb-1">{t('quotes.client_phone', 'Téléphone')}</label>
                                            <input type="text" className="w-full h-10 border border-slate-200 rounded-xl px-3 text-sm focus:ring-2 focus:ring-blue-500 outline-none" value={newClient.phone} onChange={e => setNewClient({...newClient, phone: e.target.value})} />
                                        </div>
                                        <div>
                                            <label className="block text-xs font-medium text-slate-500 mb-1">{t('quotes.client_email', 'Email')}</label>
                                            <input type="email" className="w-full h-10 border border-slate-200 rounded-xl px-3 text-sm focus:ring-2 focus:ring-blue-500 outline-none" value={newClient.email} onChange={e => setNewClient({...newClient, email: e.target.value})} />
                                        </div>
                                    </div>
                                </div>
                            )}

                            {/* Site Address (Google Places portal autocomplete) */}
                            <div className="pt-4 border-t border-slate-100">
                                <label className="flex items-center gap-1.5 text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">
                                    <MapPin className="w-3.5 h-3.5 text-[color:var(--tenant-accent)]" />
                                    {t('quotes.site_address', 'Adresse du chantier')}
                                </label>
                                <AddressAutocomplete
                                    value={form.site_address}
                                    onChange={(val, lat, lon) => setForm(prev => ({
                                        ...prev,
                                        site_address: val,
                                        site_latitude: lat !== undefined ? lat : prev.site_latitude,
                                        site_longitude: lon !== undefined ? lon : prev.site_longitude,
                                    }))}
                                    onSelect={({ address, lat, lon }) => setForm(prev => ({
                                        ...prev,
                                        site_address: address,
                                        site_latitude: lat ?? null,
                                        site_longitude: lon ?? null,
                                    }))}
                                    placeholder={t('quotes.address', 'Adresse')}
                                    className="h-11 rounded-xl bg-white"
                                />
                            </div>

                            {/* VAT & Date */}
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pt-4 border-t border-slate-100">
                                <div>
                                    <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">
                                        {t('quotes.vat_project_type', 'Type de Projet (TVA) *')}
                                    </label>
                                    {isCompany ? (
                                        <div className="h-[46px] px-3.5 rounded-xl border border-emerald-200 bg-emerald-50/80 text-emerald-800 flex items-center gap-2 text-xs sm:text-sm font-bold whitespace-nowrap">
                                            <Check className="w-4 h-4 shrink-0 text-emerald-600" />
                                            <span className="truncate">{t('quotes.vat_b2b_zero', 'TVA 0% — Autoliquidation (B2B)')}</span>
                                        </div>
                                    ) : (
                                        <div className="flex gap-2">
                                            <button 
                                                type="button" 
                                                onClick={() => setForm({ ...form, work_type: 'new' })}
                                                className={`flex-1 py-3 text-sm font-bold rounded-xl transition-all border ${form.work_type === 'new' ? 'bg-blue-50 border-blue-300 text-blue-700 shadow-sm' : 'bg-white border-slate-200 text-slate-600 hover:border-slate-300'}`}
                                            >
                                                {t('quotes.type_new_vat', 'Neuf (21%)')}
                                            </button>
                                            <button 
                                                type="button" 
                                                onClick={() => setForm({ ...form, work_type: 'repair' })}
                                                className={`flex-1 py-3 text-sm font-bold rounded-xl transition-all border ${form.work_type === 'repair' ? 'bg-blue-50 border-blue-300 text-blue-700 shadow-sm' : 'bg-white border-slate-200 text-slate-600 hover:border-slate-300'}`}
                                            >
                                                {t('quotes.type_renovation_vat', 'Rénovation (6%)')}
                                            </button>
                                        </div>
                                    )}
                                </div>
                                <div>
                                    <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">
                                        {t('quotes.approx_work_date', 'Date aprox. travaux')}
                                    </label>
                                    <input 
                                        type="date"
                                        className="w-full h-[46px] border border-slate-200 rounded-xl px-3 text-sm focus:ring-2 focus:ring-blue-500 outline-none bg-white"
                                        value={form.approximate_date}
                                        onChange={e => setForm({...form, approximate_date: e.target.value})}
                                    />
                                </div>
                            </div>
                        </div>
                    )}

                    {/* STEP 2: CHAPE (MULTIPLE SURFACES) */}
                    {step === 2 && (
                        <div className="space-y-6">
                            <label className="flex items-center gap-3 p-4 bg-slate-50 rounded-xl border border-slate-200 cursor-pointer hover:bg-slate-100 transition-colors">
                                <input 
                                    type="checkbox" 
                                    checked={sapa.enabled} 
                                    onChange={e => setSapa({...sapa, enabled: e.target.checked})} 
                                    className="w-5 h-5 rounded border-slate-300 text-blue-600 focus:ring-blue-500" 
                                />
                                <div className="flex items-center gap-2">
                                    <Layers className="w-5 h-5 text-blue-600" />
                                    <span className="font-extrabold text-slate-800 text-base">{t('quotes.include_chape', 'Inclure Chape')}</span>
                                </div>
                            </label>

                            {sapa.enabled && (
                                <div className="space-y-4 animate-in fade-in duration-200">
                                    {/* Multiple Surface Rows */}
                                    <div className="space-y-3">
                                        {sapa.surfaces.map((s, idx) => (
                                            <div key={s.id} className="p-4 bg-slate-50/70 border border-slate-200 rounded-xl relative space-y-2">
                                                {sapa.surfaces.length > 1 && (
                                                    <div className="flex items-center justify-between border-b border-slate-200/60 pb-1.5 mb-2">
                                                        <span className="text-[11px] font-extrabold uppercase tracking-wide text-blue-800 bg-blue-100 px-2 py-0.5 rounded-lg">
                                                            {t('quotes.chape_n', 'Chape {{n}}', { n: idx + 1 })}
                                                        </span>
                                                        <button 
                                                            type="button" 
                                                            onClick={() => removeSurface(s.id)}
                                                            className="text-red-500 hover:text-white hover:bg-red-500 p-1 rounded-lg transition-colors"
                                                            title="Supprimer"
                                                        >
                                                            <Trash2 className="w-3.5 h-3.5" />
                                                        </button>
                                                    </div>
                                                )}
                                                <div className="grid grid-cols-2 gap-4">
                                                    <div>
                                                        <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1.5">
                                                            {t('quotes.surface_m2', 'Surface (m²) *')}
                                                        </label>
                                                        <input 
                                                            type="number" 
                                                            min="1" 
                                                            className="w-full h-11 text-base font-bold bg-white border border-slate-200 rounded-xl px-3 focus:ring-2 focus:ring-blue-500 outline-none" 
                                                            placeholder="ex: 120" 
                                                            value={s.surface} 
                                                            onChange={e => updateSurface(idx, 'surface', e.target.value)} 
                                                        />
                                                    </div>
                                                    <div>
                                                        <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1.5">
                                                            {t('quotes.thickness_cm', 'Épaisseur (cm) *')}
                                                        </label>
                                                        <input 
                                                            type="number" 
                                                            step="0.5" 
                                                            min="3" 
                                                            className="w-full h-11 text-base font-bold bg-white border border-slate-200 rounded-xl px-3 focus:ring-2 focus:ring-blue-500 outline-none" 
                                                            placeholder="ex: 5" 
                                                            value={s.thickness} 
                                                            onChange={e => updateSurface(idx, 'thickness', e.target.value)} 
                                                        />
                                                    </div>
                                                </div>

                                                {/* Per-Surface Chape Options with optional partial m² (max = surface) */}
                                                <div className="pt-2.5 border-t border-slate-200/70 space-y-2">
                                                    <div className="flex items-center justify-between">
                                                        <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider">
                                                            {t('quotes.options_chape', 'Options supplémentaires')}
                                                        </span>
                                                        <span className="text-[10px] text-slate-400 tabular-nums">
                                                            Max {s.surface || '0'} m²
                                                        </span>
                                                    </div>
                                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                                        {[
                                                            { key: 'has_foil',     surfKey: 'foil_surface',  label: t('quotes.foil_polyane', 'Film Polyane'), Icon: Layers },
                                                            { key: 'has_mesh',     surfKey: 'mesh_surface',  label: t('quotes.wire_mesh', 'Treillis métallique'), Icon: Grid3x3 },
                                                            { key: 'has_fiber',    surfKey: 'fiber_surface', label: t('quotes.fibers', 'Fibres'), Icon: Layers },
                                                            { key: 'has_duramint', surfKey: 'fiber_surface', label: 'Duramint', Icon: Layers },
                                                        ].map(({ key, surfKey, label, Icon }) => {
                                                            const checked = !!s[key];
                                                            const maxS = parseFloat(s.surface) || 0;
                                                            const showSurfInput = checked && !(key === 'has_duramint' && s.has_fiber);
                                                            return (
                                                                <div key={key} className={`flex items-center justify-between gap-2 p-2.5 rounded-xl border transition-all ${checked ? 'border-[color-mix(in_srgb,var(--tenant-accent)_40%,transparent)] bg-[color-mix(in_srgb,var(--tenant-accent)_8%,transparent)]' : 'border-slate-200 bg-white hover:bg-slate-50'}`}>
                                                                    <label className="flex items-center gap-2 cursor-pointer flex-1 min-w-0">
                                                                        <input
                                                                            type="checkbox"
                                                                            checked={checked}
                                                                            onChange={e => {
                                                                                const next = e.target.checked;
                                                                                updateSurface(idx, key, next);
                                                                                if (next && (!s[surfKey] || s[surfKey] === '') && maxS > 0) updateSurface(idx, surfKey, String(maxS));
                                                                                if (!next && !(surfKey === 'fiber_surface' && (key === 'has_fiber' ? s.has_duramint : s.has_fiber))) updateSurface(idx, surfKey, '');
                                                                            }}
                                                                            className="w-4 h-4 rounded border-slate-300 accent-[var(--tenant-accent)] shrink-0"
                                                                        />
                                                                        <Icon className={`w-3.5 h-3.5 shrink-0 ${checked ? 'text-[var(--tenant-accent)]' : 'text-slate-400'}`} />
                                                                        <span className="text-xs font-bold text-slate-800 truncate">{label}</span>
                                                                    </label>
                                                                    {showSurfInput && (
                                                                        <div className="flex items-center gap-1 shrink-0">
                                                                            <input
                                                                                type="number"
                                                                                min="0"
                                                                                max={maxS || undefined}
                                                                                step="0.5"
                                                                                value={s[surfKey] ?? ''}
                                                                                onChange={e => {
                                                                                    let v = e.target.value;
                                                                                    if (v !== '' && maxS > 0 && parseFloat(v) > maxS) v = String(maxS);
                                                                                    if (v !== '' && parseFloat(v) < 0) v = '0';
                                                                                    updateSurface(idx, surfKey, v);
                                                                                }}
                                                                                placeholder={maxS > 0 ? String(maxS) : 'm²'}
                                                                                title={`Surface pour ${label} (max ${maxS || 0} m²)`}
                                                                                className="w-16 h-7 px-2 text-xs font-bold text-right bg-white border border-[color-mix(in_srgb,var(--tenant-accent)_35%,transparent)] rounded-lg focus:outline-none focus:ring-2 focus:ring-[var(--tenant-accent)] tabular-nums"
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
                                            onClick={addSurface}
                                            className="w-full py-2.5 border-2 border-dashed border-slate-200 hover:border-blue-400 hover:bg-blue-50/40 text-slate-600 hover:text-blue-700 rounded-xl font-bold text-xs flex items-center justify-center gap-2 transition-all"
                                        >
                                            <Plus className="w-4 h-4" /> {t('quotes.add_surface', '+ Ajouter une autre surface')}
                                        </button>
                                    </div>
                                </div>
                            )}
                        </div>
                    )}

                    {/* STEP 3: ISOLATION (PUR / EPS) */}
                    {step === 3 && (
                        <div className="space-y-6">
                            <label className="flex items-center gap-3 p-4 bg-slate-50 rounded-xl border border-slate-200 cursor-pointer hover:bg-slate-100 transition-colors">
                                <input 
                                    type="checkbox" 
                                    checked={isolation.enabled} 
                                    onChange={e => setIsolation({...isolation, enabled: e.target.checked})} 
                                    className="w-5 h-5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500" 
                                />
                                <div className="flex items-center gap-2">
                                    <Wind className="w-5 h-5 text-indigo-600" />
                                    <span className="font-extrabold text-slate-800 text-base">{t('quotes.include_isolation', 'Inclure Isolation')}</span>
                                </div>
                            </label>

                            {isolation.enabled && (
                                <div className="space-y-4 animate-in fade-in duration-200">
                                    {isolation.items.map((iso, idx) => (
                                        <div key={iso.id} className="p-4 bg-slate-50/70 border border-slate-200 rounded-xl space-y-4 relative">
                                            {isolation.items.length > 1 && (
                                                <div className="flex items-center justify-between border-b border-slate-200/60 pb-1.5">
                                                    <span className="text-[11px] font-extrabold uppercase tracking-wide text-indigo-800 bg-indigo-100 px-2 py-0.5 rounded-lg">
                                                        {t('quotes.isolation_n', 'Isolation {{n}}', { n: idx + 1 })}
                                                    </span>
                                                    <button 
                                                        type="button" 
                                                        onClick={() => removeIsolation(iso.id)}
                                                        className="text-red-500 hover:text-white hover:bg-red-500 p-1 rounded-lg transition-colors"
                                                        title="Supprimer"
                                                    >
                                                        <Trash2 className="w-3.5 h-3.5" />
                                                    </button>
                                                </div>
                                            )}

                                            {/* Type Selector (PUR vs EPS) */}
                                            <div>
                                                <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">
                                                    {t('quotes.isolation_type', "Type d'isolation *")}
                                                </label>
                                                <div className="grid grid-cols-2 gap-3">
                                                    <button 
                                                        type="button" 
                                                        onClick={() => updateIsolation(idx, 'type', 'PUR')}
                                                        className={`p-3 rounded-xl border-2 transition-all flex items-center justify-center gap-2.5 font-bold text-sm cursor-pointer ${iso.type === 'PUR' ? 'border-[var(--tenant-accent)] bg-[color-mix(in_srgb,var(--tenant-accent)_10%,transparent)] text-[var(--tenant-accent)] shadow-2xs' : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300'}`}
                                                    >
                                                        <Wind className={`w-5 h-5 ${iso.type === 'PUR' ? 'text-[var(--tenant-accent)]' : 'text-slate-400'}`} />
                                                        {t('quotes.isolation_pur', 'Isolation PUR')}
                                                    </button>
                                                    <button 
                                                        type="button" 
                                                        onClick={() => updateIsolation(idx, 'type', 'EPS')}
                                                        className={`p-3 rounded-xl border-2 transition-all flex items-center justify-center gap-2.5 font-bold text-sm cursor-pointer ${iso.type === 'EPS' ? 'border-[var(--tenant-accent)] bg-[color-mix(in_srgb,var(--tenant-accent)_10%,transparent)] text-[var(--tenant-accent)] shadow-2xs' : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300'}`}
                                                    >
                                                        <Thermometer className={`w-5 h-5 ${iso.type === 'EPS' ? 'text-[var(--tenant-accent)]' : 'text-slate-400'}`} />
                                                        {t('quotes.isolation_eps', 'Isolation EPS')}
                                                    </button>
                                                </div>
                                            </div>

                                            {/* Surface & Thickness */}
                                            <div className="grid grid-cols-2 gap-4">
                                                <div>
                                                    <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1.5">
                                                        {t('quotes.surface_m2', 'Surface (m²) *')}
                                                    </label>
                                                    <input 
                                                        type="number" 
                                                        min="1" 
                                                        className="w-full h-11 text-base font-bold bg-white border border-slate-200 rounded-xl px-3 focus:ring-2 focus:ring-indigo-500 outline-none" 
                                                        placeholder={sapa.surfaces[0]?.surface || "120"} 
                                                        value={iso.surface} 
                                                        onChange={e => updateIsolation(idx, 'surface', e.target.value)} 
                                                    />
                                                </div>
                                                <div>
                                                    <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-1.5">
                                                        {iso.type === 'PUR' ? 'Épaisseur (cm · max 20) *' : t('quotes.thickness_cm', 'Épaisseur (cm) *')}
                                                    </label>
                                                    <input 
                                                        type="number" 
                                                        step="0.5" 
                                                        min={iso.type === 'PUR' ? '3' : '1'}
                                                        max={iso.type === 'PUR' ? '20' : undefined}
                                                        className="w-full h-11 text-base font-bold bg-white border border-slate-200 rounded-xl px-3 focus:ring-2 focus:ring-indigo-500 outline-none" 
                                                        placeholder="ex: 6" 
                                                        value={iso.thickness} 
                                                        onChange={e => {
                                                            let v = e.target.value;
                                                            if (iso.type === 'PUR' && v !== '' && parseFloat(v) > 20) v = '20';
                                                            updateIsolation(idx, 'thickness', v);
                                                        }} 
                                                    />
                                                </div>
                                            </div>

                                            {/* PUR Specific Options with optional partial m² (max = iso.surface) */}
                                            {iso.type === 'PUR' && (
                                                <div className="p-3.5 bg-white border border-slate-200 rounded-xl space-y-2.5">
                                                    <div className="flex items-center justify-between">
                                                        <label className="block text-[11px] font-bold text-slate-500 uppercase tracking-wider">
                                                            {t('quotes.options_pur', 'Options PUR')}
                                                        </label>
                                                        <span className="text-[10px] text-slate-400 tabular-nums">
                                                            Max {iso.surface || '0'} m²
                                                        </span>
                                                    </div>
                                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                                        {[
                                                            { key: 'pur_aspiration', surfKey: 'pur_aspiration_surface', label: t('quotes.pur_aspiration', 'Aspiration') },
                                                            { key: 'pur_niveller',   surfKey: 'pur_niveller_surface',   label: t('quotes.pur_niveller', 'Niveller') },
                                                            { key: 'pur_poncage',    surfKey: 'pur_poncage_surface',    label: t('quotes.pur_poncage', 'Ponçage') },
                                                            { key: 'pur_protection', surfKey: 'pur_protection_surface', label: t('quotes.pur_protection', 'Protection') },
                                                        ].map(({ key, surfKey, label }) => {
                                                            const checked = !!iso[key];
                                                            const maxS = parseFloat(iso.surface) || 0;
                                                            return (
                                                                <div key={key} className={`flex items-center justify-between gap-2 p-2 rounded-lg border transition-colors ${checked ? 'border-[color-mix(in_srgb,var(--tenant-accent)_40%,transparent)] bg-[color-mix(in_srgb,var(--tenant-accent)_8%,transparent)]' : 'border-slate-200 hover:bg-slate-50'}`}>
                                                                    <label className="flex items-center gap-2 cursor-pointer text-xs font-semibold text-slate-700 flex-1 min-w-0">
                                                                        <input
                                                                            type="checkbox"
                                                                            checked={checked}
                                                                            onChange={e => {
                                                                                const next = e.target.checked;
                                                                                updateIsolation(idx, key, next);
                                                                                if (next && (!iso[surfKey] || iso[surfKey] === '') && maxS > 0) updateIsolation(idx, surfKey, String(maxS));
                                                                                if (!next) updateIsolation(idx, surfKey, '');
                                                                            }}
                                                                            className="w-4 h-4 rounded border-slate-300 accent-[var(--tenant-accent)] shrink-0"
                                                                        />
                                                                        <span className="truncate">{label}</span>
                                                                    </label>
                                                                    {checked && (
                                                                        <div className="flex items-center gap-1 shrink-0">
                                                                            <input
                                                                                type="number"
                                                                                min="0"
                                                                                max={maxS || undefined}
                                                                                step="0.5"
                                                                                value={iso[surfKey] ?? ''}
                                                                                onChange={e => {
                                                                                    let v = e.target.value;
                                                                                    if (v !== '' && maxS > 0 && parseFloat(v) > maxS) v = String(maxS);
                                                                                    if (v !== '' && parseFloat(v) < 0) v = '0';
                                                                                    updateIsolation(idx, surfKey, v);
                                                                                }}
                                                                                placeholder={maxS > 0 ? String(maxS) : 'm²'}
                                                                                title={`Surface pour ${label} (max ${maxS || 0} m²)`}
                                                                                className="w-16 h-7 px-2 text-xs font-bold text-right bg-white border border-[color-mix(in_srgb,var(--tenant-accent)_35%,transparent)] rounded-lg focus:outline-none focus:ring-2 focus:ring-[var(--tenant-accent)] tabular-nums"
                                                                            />
                                                                            <span className="text-[10.5px] font-bold text-slate-400">m²</span>
                                                                        </div>
                                                                    )}
                                                                </div>
                                                            );
                                                        })}
                                                    </div>
                                                </div>
                                            )}
                                        </div>
                                    ))}

                                    <button 
                                        type="button" 
                                        onClick={addIsolation}
                                        className="w-full py-2.5 border-2 border-dashed border-slate-200 hover:border-indigo-400 hover:bg-indigo-50/40 text-slate-600 hover:text-indigo-700 rounded-xl font-bold text-xs flex items-center justify-center gap-2 transition-all"
                                    >
                                        <Plus className="w-4 h-4" /> {t('quotes.add_isolation', '+ Ajouter une isolation')}
                                    </button>
                                </div>
                            )}
                        </div>
                    )}

                    {/* STEP 4: SUMMARY */}
                    {step === 4 && (
                        <div className="space-y-6 animate-in fade-in duration-200">
                            <div className="bg-blue-50/50 rounded-xl p-5 border border-blue-100 text-center space-y-1.5">
                                <h4 className="text-base font-black text-slate-800">
                                    {t('quotes.ready_to_save', 'Prêt à enregistrer')}
                                </h4>
                                <p className="text-slate-500 text-xs sm:text-sm">
                                    {t('quotes.ready_to_save_desc', "Ce devis sera ajouté dans la liste 'En attente' pour que vous puissiez lui générer un prix ou le planifier.")}
                                </p>
                            </div>

                            <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-4">
                                <h4 className="text-xs font-bold text-slate-500 uppercase tracking-wider border-b border-slate-100 pb-2">
                                    {t('quotes.summary_recap', 'Récapitulatif')}
                                </h4>
                                
                                <div className="space-y-3">
                                    {/* Chape recap */}
                                    {sapa.enabled && (
                                        <div className="p-3 bg-slate-50 rounded-xl space-y-2">
                                            <div className="flex items-center justify-between text-xs sm:text-sm font-bold text-slate-800">
                                                <span className="flex items-center gap-2">
                                                    <Layers className="w-4 h-4 text-blue-600" />
                                                    {t('quotes.step_chape', 'Chape')}
                                                </span>
                                                <span className="tabular-nums text-slate-600 bg-white px-2 py-0.5 rounded-lg border border-slate-200 text-xs">
                                                    {sapa.surfaces.reduce((acc, s) => acc + (parseFloat(s.surface) || 0), 0)} m² total
                                                </span>
                                            </div>
                                            {sapa.surfaces.map((s, idx) => (
                                                <div key={s.id} className="space-y-1 pl-6">
                                                    <div className="text-xs text-slate-600 flex justify-between">
                                                        <span>{t('quotes.chape_n', 'Chape {{n}}', { n: idx + 1 })}</span>
                                                        <span className="tabular-nums font-medium">{s.surface} m² · {s.thickness} cm</span>
                                                    </div>
                                                    <div className="flex flex-wrap gap-1.5">
                                                        {s.has_foil && <span className="text-[10px] bg-[color-mix(in_srgb,var(--tenant-accent)_12%,transparent)] text-[var(--tenant-accent)] px-2 py-0.5 rounded-lg font-bold">{t('quotes.foil_polyane', 'Film Polyane')}{s.foil_surface ? ` (${s.foil_surface} m²)` : ''}</span>}
                                                        {s.has_mesh && <span className="text-[10px] bg-[color-mix(in_srgb,var(--tenant-accent)_12%,transparent)] text-[var(--tenant-accent)] px-2 py-0.5 rounded-lg font-bold">{t('quotes.wire_mesh', 'Treillis métallique')}{s.mesh_surface ? ` (${s.mesh_surface} m²)` : ''}</span>}
                                                        {s.has_fiber && <span className="text-[10px] bg-[color-mix(in_srgb,var(--tenant-accent)_12%,transparent)] text-[var(--tenant-accent)] px-2 py-0.5 rounded-lg font-bold">{t('quotes.fibers', 'Fibres')}{s.fiber_surface ? ` (${s.fiber_surface} m²)` : ''}</span>}
                                                        {s.has_duramint && <span className="text-[10px] bg-[color-mix(in_srgb,var(--tenant-accent)_12%,transparent)] text-[var(--tenant-accent)] px-2 py-0.5 rounded-lg font-bold">Duramint{s.fiber_surface ? ` (${s.fiber_surface} m²)` : ''}</span>}
                                                    </div>
                                                </div>
                                            ))}
                                        </div>
                                    )}

                                    {/* Isolation recap */}
                                    {isolation.enabled && (
                                        <div className="p-3 bg-slate-50 rounded-xl space-y-2">
                                            <div className="flex items-center justify-between text-xs sm:text-sm font-bold text-slate-800">
                                                <span className="flex items-center gap-2">
                                                    <Wind className="w-4 h-4 text-indigo-600" />
                                                    {t('quotes.step_isolation', 'Isolation')}
                                                </span>
                                                <span className="tabular-nums text-slate-600 bg-white px-2 py-0.5 rounded-lg border border-slate-200 text-xs">
                                                    {isolation.items.reduce((acc, i) => acc + (parseFloat(i.surface) || 0), 0)} m² total
                                                </span>
                                            </div>
                                            {isolation.items.map((iso, idx) => (
                                                <div key={iso.id} className="text-xs text-slate-600 flex justify-between pl-6">
                                                    <span>{iso.type} {isolation.items.length > 1 ? `#${idx + 1}` : ''}</span>
                                                    <span className="tabular-nums font-medium">{iso.surface} m² · {iso.thickness} cm</span>
                                                </div>
                                            ))}
                                        </div>
                                    )}

                                    {/* Forfait (Surface Threshold) Line */}
                                    {forfaitItem && (
                                        <div className="flex justify-between items-center text-xs sm:text-sm pt-2 border-t border-slate-100">
                                            <span className="font-bold text-slate-700">{t('quotes.forfait_included', 'Forfait (seuil surface)')}</span>
                                            <span className="font-bold text-amber-700 bg-amber-50 border border-amber-200 px-2.5 py-1 rounded-lg text-xs tabular-nums whitespace-nowrap">
                                                +{Number(forfaitItem.price || 0).toFixed(2)} €
                                            </span>
                                        </div>
                                    )}

                                    {/* VAT Line */}
                                    <div className="flex justify-between items-center text-xs sm:text-sm pt-2 border-t border-slate-100">
                                        <span className="font-bold text-slate-700">{t('quotes.vat_applicable', 'TVA Applicable')}</span>
                                        {isCompany ? (
                                            <span className="text-emerald-700 font-bold bg-emerald-50 border border-emerald-200 px-2.5 py-1 rounded-lg text-xs whitespace-nowrap">
                                                {t('quotes.vat_b2b_zero', 'TVA 0% — Autoliquidation (B2B)')}
                                            </span>
                                        ) : (
                                            <span className="text-blue-700 font-bold bg-blue-50 border border-blue-200 px-2.5 py-1 rounded-lg text-xs whitespace-nowrap">
                                                {form.work_type === 'new' ? t('quotes.type_new_vat', 'Neuf (21%)') : t('quotes.type_renovation_vat', 'Rénovation (6%)')}
                                            </span>
                                        )}
                                    </div>

                                    {/* Estimated Price (HT / Net) */}
                                    <div className="flex justify-between items-center pt-2">
                                        <span className="font-black text-slate-800 text-sm uppercase tracking-tight">
                                            {t('quotes.estimated_price_ht', 'Prix estimé (HT)')}
                                        </span>
                                        <div className="relative w-36">
                                            <input 
                                                type="number" 
                                                step="0.01"
                                                className="w-full text-right font-black text-lg bg-blue-50/70 border border-blue-200 text-blue-700 rounded-xl py-2 pr-8 pl-3 focus:outline-none focus:ring-2 focus:ring-blue-500 tabular-nums"
                                                value={form.estimated_price}
                                                onChange={e => {
                                                    setPriceManuallyEdited(true);
                                                    setForm({ ...form, estimated_price: e.target.value });
                                                }}
                                            />
                                            <span className="absolute right-3 top-1/2 -translate-y-1/2 text-blue-600 font-bold">€</span>
                                        </div>
                                    </div>

                                    {/* Total TTC readout */}
                                    <div className="flex justify-between items-center text-xs sm:text-sm pt-2 border-t border-slate-100">
                                        <span className="font-bold text-slate-600">{t('quotes.total_ttc_label', 'Total TTC')}</span>
                                        <span className="font-black text-slate-900 text-sm tabular-nums whitespace-nowrap">
                                            {(() => {
                                                const netVal = parseFloat(form.estimated_price) || 0;
                                                const vRate = isCompany ? 0 : (form.work_type === 'repair' ? 6 : 21);
                                                return `${(netVal * (1 + vRate / 100)).toFixed(2)} €`;
                                            })()}
                                        </span>
                                    </div>
                                    <p className="text-[10px] text-slate-400 italic text-right">
                                        {t('quotes.truck_extra_notice', 'Si distance > 125 km → +250 € déplacement camion (auto)')}
                                    </p>
                                </div>
                            </div>

                            <div>
                                <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">
                                    {t('quotes.internal_notes_opt', 'Notes Internes (Optionnel)')}
                                </label>
                                <textarea 
                                    className="w-full h-24 border border-slate-200 rounded-xl p-3 text-sm focus:ring-2 focus:ring-blue-500 outline-none resize-none bg-white"
                                    placeholder={t('quotes.details_notes', 'Détails supplémentaires...')}
                                    value={form.notes}
                                    onChange={e => setForm({...form, notes: e.target.value})}
                                ></textarea>
                            </div>
                        </div>
                    )}
                </div>

                {/* Footer */}
                <div className="p-4 sm:p-5 border-t border-slate-100 bg-slate-50 rounded-b-2xl flex items-center justify-between shrink-0">
                    {step > 1 ? (
                        <button 
                            type="button" 
                            onClick={() => setStep(step - 1)} 
                            className="h-11 px-5 text-sm font-bold text-slate-700 bg-white hover:bg-slate-100 border border-slate-200 rounded-xl transition-colors flex items-center gap-1.5"
                        >
                            <ChevronLeft className="w-4 h-4" /> {t('quotes.btn_back', 'Retour')}
                        </button>
                    ) : (
                        <button 
                            type="button" 
                            onClick={onClose} 
                            className="h-11 px-5 text-sm font-bold text-slate-600 bg-white hover:bg-slate-100 border border-slate-200 rounded-xl transition-colors"
                        >
                            {t('quotes.btn_cancel', 'Annuler')}
                        </button>
                    )}

                    {step < 4 ? (
                        <button 
                            type="button" 
                            onClick={() => setStep(step + 1)} 
                            disabled={isNextDisabled()}
                            className="h-11 px-6 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-sm font-bold rounded-xl shadow-sm transition-all flex items-center gap-2 ml-auto"
                        >
                            {t('quotes.btn_next', 'Suivant')} <ChevronRight className="w-4 h-4" />
                        </button>
                    ) : (
                        <button 
                            type="button" 
                            onClick={handleSave} 
                            disabled={isSaving}
                            className="h-11 px-7 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-sm font-bold rounded-xl shadow-sm transition-all flex items-center gap-2 ml-auto"
                        >
                            {isSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                            {t('quotes.btn_create_quote', 'Créer le Devis')}
                        </button>
                    )}
                </div>
            </div>
        </div>,
        document.body
    );
}
