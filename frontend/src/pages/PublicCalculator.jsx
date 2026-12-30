import React, { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import {
    Loader2, CheckCircle2, FileText, ChevronRight, ChevronLeft,
    Search, Camera, Trash2, ShieldCheck, Check, Home, HardHat,
    Layers, Grid3x3, Thermometer, Wind, Ruler, Paintbrush, Shield
} from 'lucide-react';
import axios from 'axios';
import { useNavigate } from 'react-router-dom';
import AddressAutocomplete from '../components/AddressAutocomplete';

const publicApi = axios.create({ baseURL: '/api/public/calculator' });

const TOTAL_STEPS = 5;

const PHOTOS = {
    chape: '/devis/chape.jpg',
    isolation: '/devis/isolation-pur.jpg',
    pur: '/devis/isolation-pur.jpg',
    eps: '/devis/isolation-eps-liquide.jpg',
};

export default function PublicCalculator() {
    const { t, i18n } = useTranslation();
    const navigate = useNavigate();

    const [loading, setLoading] = useState(true);
    const [config, setConfig] = useState(null);
    const [availableDates, setAvailableDates] = useState({});
    const [step, setStep] = useState(1);
    const [step1Phase, setStep1Phase] = useState('select'); // 'select' | 'config'
    const isIframe = typeof window !== 'undefined' && (window !== window.top || new URLSearchParams(window.location.search).get('iframe') === 'true');

    useEffect(() => {
        if (!isIframe) return;
        const style = document.createElement('style');
        style.innerHTML = 'body, html, #root { background: transparent !important; margin: 0 !important; padding: 0 !important; }';
        document.head.appendChild(style);
        return () => { document.head.removeChild(style); };
    }, [isIframe]);

    // Always scroll cleanly to top whenever switching steps or sub-steps
    useEffect(() => {
        if (typeof window !== 'undefined') {
            window.scrollTo({ top: 0, left: 0, behavior: 'smooth' });
        }
    }, [step, step1Phase]);

    const [photos, setPhotos] = useState([]);
    const [formData, setFormData] = useState({
        include_chape: false,
        include_isolation: false,
        iso_type: '', // 'pur' | 'eps'
        client_type: 'fizica',
        client_first_name: '',
        client_last_name: '',
        client_company_name: '',
        client_company_vat: '',
        client_email: '',
        client_phone: '',
        client_address: '',
        client_language: i18n.language || 'fr',
        work_type: 'new', // 'new' | 'repair'
        site_address: '',

        // Multiple Chape Surfaces
        surfaces: [{ id: '1', label: 'Chape', surface: '', thickness: '', has_foil: false, has_mesh: false, has_duramint: true }],

        // Multiple Isolation Surfaces
        isolations: [{ id: 'iso-1', surface: '', thickness: '' }],

        // Chape global options (+ optional partial m², capped at total Chape surface)
        has_foil: false,
        has_mesh: false,
        has_duramint: true,
        foil_surface: '',
        mesh_surface: '',

        // PUR global options (+ optional partial m², capped at total PUR surface)
        isolation_pur_aspiration: false,
        isolation_pur_niveller: false,
        isolation_pur_poncage: false,
        isolation_pur_protection: false,
        pur_aspiration_surface: '',
        pur_niveller_surface: '',
        pur_poncage_surface: '',
        pur_protection_surface: '',

        approximate_date: '',
        honeypot: '',
    });

    const [isSearchingVies, setIsSearchingVies] = useState(false);
    const [viesLookupNotice, setViesLookupNotice] = useState('');
    const [calendarMonthOffset, setCalendarMonthOffset] = useState(0);
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState('');
    const [errorField, setErrorField] = useState('');

    useEffect(() => {
        const urlParams = new URLSearchParams(window.location.search);
        const langParam = urlParams.get('lang');
        if (langParam && ['fr', 'nl', 'en'].includes(langParam)) {
            i18n.changeLanguage(langParam);
            setFormData(p => ({ ...p, client_language: langParam }));
        } else {
            i18n.changeLanguage('fr');
            setFormData(p => ({ ...p, client_language: 'fr' }));
        }
        fetchConfig();
    }, []);

    const fetchConfig = async () => {
        try {
            const domain = window.location.hostname;
            const res = await publicApi.get('/config', { params: { domain } });
            setConfig(res.data);
            const datesRes = await publicApi.get('/available-dates', { params: { domain } });
            setAvailableDates(datesRes.data.date_counts || {});
        } catch (err) {
            console.error('Config fetch error', err);
            setError(t('calculator.service_unavailable', 'Le service est temporairement indisponible.'));
        } finally {
            setLoading(false);
        }
    };

    const handleLanguageChange = (lang) => {
        i18n.changeLanguage(lang);
        setFormData(p => ({ ...p, client_language: lang }));
    };

    const handleViesSearch = async () => {
        const vatNum = formData.client_company_vat?.replace(/[^0-9A-Za-z]/g, '');
        if (!vatNum || vatNum.length < 8) return;
        setIsSearchingVies(true);
        setViesLookupNotice('');
        try {
            const hasCountryPrefix = /^[A-Za-z]{2}/.test(vatNum);
            const country = hasCountryPrefix ? vatNum.substring(0, 2).toUpperCase() : 'BE';
            const cleanVat = hasCountryPrefix ? vatNum.substring(2) : vatNum;
            const res = await publicApi.get(`/vies/${country}/${cleanVat}`);
            if (res.data && res.data.valid) {
                setFormData(p => ({
                    ...p,
                    client_company_name: res.data.name || p.client_company_name,
                    client_address: res.data.address || p.client_address,
                }));
                if (errorField === 'client_company_vat') {
                    setErrorField('');
                    setError('');
                }
            } else {
                setViesLookupNotice(
                    t('clients.vies_not_found_optional', "Numéro non trouvé dans la BCE — vous pouvez saisir le nom de l'entreprise manuellement.")
                );
            }
        } catch (err) {
            console.error('BCE/VIES Error:', err);
            setViesLookupNotice(
                t('clients.vies_not_found_optional', "Recherche BCE indisponible — vous pouvez saisir le nom de l'entreprise manuellement.")
            );
        } finally {
            setIsSearchingVies(false);
        }
    };

    const validateStep1 = () => {
        setError('');
        setErrorField('');

        if (!formData.include_chape && !formData.include_isolation) {
            setError(t('calculator.err_select_service', 'Veuillez sélectionner Chape, Isolation ou les deux.'));
            return false;
        }

        if (formData.include_chape) {
            for (let i = 0; i < formData.surfaces.length; i++) {
                const s = formData.surfaces[i];
                if (!s.surface || parseFloat(s.surface) <= 0) {
                    setErrorField(`surface_${i}`);
                    setError(t('calculator.err_chape_required', 'Veuillez compléter la surface et l’épaisseur de chaque zone de chape (min. 5 cm).'));
                    return false;
                }
                if (!s.thickness || parseFloat(s.thickness) < 5) {
                    setErrorField(`thickness_${i}`);
                    setError(t('errors.thickness_min', "L'épaisseur minimale pour la chape est de 5 cm."));
                    return false;
                }
            }
        }

        if (formData.include_isolation) {
            if (!formData.iso_type) {
                setErrorField('iso_type');
                setError(t('calculator.err_iso_type_required', 'Veuillez sélectionner Isolation PUR ou Isolation EPS liquide.'));
                return false;
            }
            for (let i = 0; i < formData.isolations.length; i++) {
                const iso = formData.isolations[i];
                if (!iso.surface || parseFloat(iso.surface) <= 0) {
                    setErrorField(`iso_surface_${i}`);
                    setError(t('calculator.err_iso_required', 'Veuillez compléter la surface et l’épaisseur de chaque zone d’isolation.'));
                    return false;
                }
                if (!iso.thickness || parseFloat(iso.thickness) <= 0) {
                    setErrorField(`iso_thickness_${i}`);
                    setError(t('calculator.err_iso_required', 'Veuillez compléter la surface et l’épaisseur de chaque zone d’isolation.'));
                    return false;
                }
                if (formData.iso_type === 'pur' && parseFloat(iso.thickness) > 20) {
                    setErrorField(`iso_thickness_${i}`);
                    setError(t('errors.pur_max_thickness', "L'épaisseur maximale pour l'isolation PUR est de 20 cm."));
                    return false;
                }
            }
        }

        return true;
    };

    const sumAreas = (list) => (list || []).reduce((acc, item) => acc + (parseFloat(item?.surface) || 0), 0);
    const totalChapeSurface = sumAreas(formData.surfaces);
    const totalIsoSurface = sumAreas(formData.isolations);

    // Sync/clamp active option surfaces whenever zone surfaces change
    const syncOptionSurfaces = (prev, keys, oldTotal, newTotal) => {
        const updates = {};
        keys.forEach(({ flag, surf, mandatory }) => {
            if (!prev[flag] && !mandatory) return;
            const curVal = parseFloat(prev[surf]);
            if (newTotal <= 0) {
                updates[surf] = '';
            } else if (isNaN(curVal) || prev[surf] === '' || Math.abs(curVal - oldTotal) < 0.01 || curVal > newTotal) {
                updates[surf] = String(Number(newTotal.toFixed(2)));
            }
        });
        return updates;
    };

    const CHAPE_OPT_KEYS = [
        { flag: 'has_foil', surf: 'foil_surface' },
        { flag: 'has_mesh', surf: 'mesh_surface' },
    ];
    const PUR_OPT_KEYS = [
        { flag: 'isolation_pur_aspiration', surf: 'pur_aspiration_surface', mandatory: Boolean(config?.pricing?.is_pur_aspiration_mandatory) },
        { flag: 'isolation_pur_niveller', surf: 'pur_niveller_surface', mandatory: Boolean(config?.pricing?.is_pur_niveller_mandatory) },
        { flag: 'isolation_pur_poncage', surf: 'pur_poncage_surface', mandatory: Boolean(config?.pricing?.is_pur_poncage_mandatory) },
        { flag: 'isolation_pur_protection', surf: 'pur_protection_surface', mandatory: Boolean(config?.pricing?.is_pur_protection_mandatory) },
    ];

    const resolveEffectiveOptQty = (rawVal, totalArea) => {
        const n = parseFloat(rawVal);
        if (!isNaN(n) && n > 0) return totalArea > 0 ? Math.min(totalArea, n) : n;
        return totalArea;
    };

    // Allocate a chosen total option m² across multiple zones so total billed === exact chosen m²
    const allocateOptionAcrossZones = (zones, enabled, rawOptVal) => {
        if (!enabled) return zones.map(() => ({ on: false, qty: null }));
        const totalArea = zones.reduce((s, z) => s + (parseFloat(z.surface) || 0), 0);
        const targetQty = resolveEffectiveOptQty(rawOptVal, totalArea);
        if (targetQty <= 0) return zones.map(() => ({ on: false, qty: null }));
        // Full surface: apply to every zone cleanly (null = 100% of each zone)
        if (Math.abs(targetQty - totalArea) < 0.01) {
            return zones.map(() => ({ on: true, qty: null }));
        }
        let remaining = targetQty;
        return zones.map((z) => {
            const zArea = parseFloat(z.surface) || 0;
            if (remaining <= 0.001 || zArea <= 0) return { on: false, qty: null };
            const alloc = Math.min(zArea, remaining);
            remaining = Math.max(0, remaining - alloc);
            const rounded = Number(alloc.toFixed(2));
            return { on: true, qty: Math.abs(rounded - zArea) < 0.01 ? null : rounded };
        });
    };

    const handleSubmit = async (e) => {
        e.preventDefault();
        if (submitting) return;
        setError('');
        if (formData.honeypot || formData.b_name) return;

        const hasChape = Boolean(formData.include_chape);
        const hasIsolation = Boolean(formData.include_isolation);
        const activeSurfaces = hasChape ? (formData.surfaces || []).filter(s => parseFloat(s.surface) > 0) : [];
        const activeIsolations = hasIsolation ? (formData.isolations || []).filter(i => parseFloat(i.surface) > 0) : [];

        if (activeSurfaces.length === 0 && activeIsolations.length === 0) {
            setError(t('calculator.err_select_service', 'Veuillez sélectionner Chape, Isolation ou les deux.'));
            return;
        }

        setSubmitting(true);
        try {
            const domain = window.location.hostname;
            const urlSource = new URLSearchParams(window.location.search).get('source');
            const chosenLang = i18n.language || formData.client_language || 'fr';

            const foilAlloc = allocateOptionAcrossZones(activeSurfaces, Boolean(formData.has_foil), formData.foil_surface);
            const meshAlloc = allocateOptionAcrossZones(activeSurfaces, Boolean(formData.has_mesh), formData.mesh_surface);

            const labeledSurfaces = activeSurfaces.map((s, idx) => ({
                id: s.id,
                label: activeSurfaces.length > 1 ? `Chape ${idx + 1}` : 'Chape',
                surface: parseFloat(s.surface) || 0,
                thickness: parseFloat(s.thickness) || 5,
                has_foil: foilAlloc[idx].on,
                has_mesh: meshAlloc[idx].on,
                has_duramint: true,
                foil_surface: foilAlloc[idx].qty,
                mesh_surface: meshAlloc[idx].qty,
            }));

            const isoType = formData.iso_type || 'pur';
            const purAsp = Boolean(formData.isolation_pur_aspiration || config?.pricing?.is_pur_aspiration_mandatory);
            const purNiv = Boolean(formData.isolation_pur_niveller || config?.pricing?.is_pur_niveller_mandatory);
            const purPon = Boolean(formData.isolation_pur_poncage || config?.pricing?.is_pur_poncage_mandatory);
            const purPro = Boolean(formData.isolation_pur_protection || config?.pricing?.is_pur_protection_mandatory);

            const aspAlloc = allocateOptionAcrossZones(activeIsolations, isoType === 'pur' && purAsp, formData.pur_aspiration_surface);
            const nivAlloc = allocateOptionAcrossZones(activeIsolations, isoType === 'pur' && purNiv, formData.pur_niveller_surface);
            const ponAlloc = allocateOptionAcrossZones(activeIsolations, isoType === 'pur' && purPon, formData.pur_poncage_surface);
            const proAlloc = allocateOptionAcrossZones(activeIsolations, isoType === 'pur' && purPro, formData.pur_protection_surface);

            const labeledIsolations = activeIsolations.map((iso, idx) => {
                const baseLbl = isoType === 'pur' ? 'Isolation PUR' : 'Isolation EPS';
                const lbl = activeIsolations.length > 1 ? `${baseLbl} ${idx + 1}` : baseLbl;
                return {
                    id: iso.id,
                    label: lbl,
                    type: isoType,
                    surface: parseFloat(iso.surface) || 0,
                    thickness: parseFloat(iso.thickness) || (isoType === 'pur' ? 3 : 5),
                    isolation_pur_aspiration: isoType === 'pur' ? aspAlloc[idx].on : false,
                    isolation_pur_niveller: isoType === 'pur' ? nivAlloc[idx].on : false,
                    isolation_pur_poncage: isoType === 'pur' ? ponAlloc[idx].on : false,
                    isolation_pur_protection: isoType === 'pur' ? proAlloc[idx].on : false,
                    pur_aspiration_surface: isoType === 'pur' ? aspAlloc[idx].qty : null,
                    pur_niveller_surface: isoType === 'pur' ? nivAlloc[idx].qty : null,
                    pur_poncage_surface: isoType === 'pur' ? ponAlloc[idx].qty : null,
                    pur_protection_surface: isoType === 'pur' ? proAlloc[idx].qty : null,
                };
            });

            const submitData = {
                client_type: formData.client_type,
                client_first_name: formData.client_first_name,
                client_last_name: formData.client_last_name,
                client_company_name: formData.client_type === 'juridica' ? formData.client_company_name : null,
                client_company_vat: formData.client_type === 'juridica' ? formData.client_company_vat : null,
                client_email: formData.client_email,
                client_phone: formData.client_phone,
                client_address: formData.client_address || null,
                client_language: chosenLang,
                language: chosenLang,
                lang: chosenLang,
                work_type: formData.work_type,
                site_address: formData.site_address,
                approximate_date: formData.approximate_date || null,
                honeypot: formData.honeypot || '',
                surfaces: labeledSurfaces,
                isolations: labeledIsolations,
                surface: labeledSurfaces[0]?.surface || 0,
                thickness: labeledSurfaces[0]?.thickness || 0,
                has_foil: hasChape ? Boolean(formData.has_foil) : false,
                has_mesh: hasChape ? Boolean(formData.has_mesh) : false,
                has_duramint: hasChape,
                needs_isolation: labeledIsolations.length > 0,
                ...(labeledIsolations.length > 0 ? {
                    isolation_type: isoType,
                    isolation_surface: labeledIsolations[0].surface,
                    isolation_thickness: labeledIsolations[0].thickness,
                    isolation_pur_aspiration: isoType === 'pur' ? purAsp : false,
                    isolation_pur_niveller: isoType === 'pur' ? purNiv : false,
                    isolation_pur_poncage: isoType === 'pur' ? purPon : false,
                    isolation_pur_protection: isoType === 'pur' ? purPro : false,
                } : {}),
                domain,
                is_iframe: isIframe,
                source: urlSource,
            };

            const res = await publicApi.post('/submit', submitData);
            if (res.data.token) {
                if (photos.length > 0) {
                    try {
                        const fd = new FormData();
                        photos.forEach(f => fd.append('files', f));
                        await axios.post(`/api/public/work-orders/${res.data.token}/documents`, fd, {
                            headers: { 'Content-Type': 'multipart/form-data' },
                        });
                    } catch (err) {
                        console.error('Failed to upload photos', err);
                    }
                }
                if (isIframe) {
                    if (chosenLang === 'nl') window.top.location.href = 'https://www.davidechape.be/nl/confirmation-contact';
                    else if (chosenLang === 'en') window.top.location.href = 'https://www.davidechape.be/en/confirmation-contact';
                    else window.top.location.href = 'https://www.davidechape.be/confirmation-contact';
                } else {
                    navigate(`/public/proforma/${res.data.token}?lang=${chosenLang}`);
                }
            }
        } catch (err) {
            console.error(err);
            let errMsg = t('errors.generic', 'Une erreur est survenue. Veuillez réessayer.');
            if (err.response?.data?.detail) {
                if (typeof err.response.data.detail === 'string') {
                    errMsg = err.response.data.detail;
                } else if (Array.isArray(err.response.data.detail)) {
                    errMsg = err.response.data.detail.map(d => d.msg).join(', ');
                }
            }
            setError(errMsg);
            setSubmitting(false);
        }
    };

    const renderProjectTypeSelector = () => (
        <div>
            <label className="block text-[11px] font-extrabold uppercase tracking-[0.055em] text-[#6d7889] mb-2">
                {t('calculator.project_type_label', 'Type de projet')}
            </label>
            <div
                role="tablist"
                aria-label={t('calculator.project_type_label', 'Type de projet')}
                className="flex bg-[#f0f2f4] rounded-[28px] p-1 gap-1"
            >
                <button
                    type="button"
                    role="tab"
                    aria-selected={formData.work_type === 'new'}
                    onClick={() => setFormData(p => ({ ...p, work_type: 'new' }))}
                    className={`flex-[1.35] sm:flex-1 flex items-center justify-center gap-1.5 py-2.5 px-1.5 sm:px-3 rounded-[24px] text-[11.5px] sm:text-[13px] font-bold transition-all cursor-pointer min-w-0 ${
                        formData.work_type === 'new'
                            ? 'bg-white text-[#171b28] shadow-[0_1px_5px_rgba(0,0,0,0.08)]'
                            : 'text-[#626d7a] hover:text-[#171b28]'
                    }`}
                >
                    <Home className={`hidden sm:block w-4 h-4 shrink-0 ${formData.work_type === 'new' ? 'text-[#d5a500]' : 'text-[#8a94a2]'}`} />
                    <span className="whitespace-nowrap">{t('calculator.newBuild', 'Nouvelle construction')}</span>
                </button>
                <button
                    type="button"
                    role="tab"
                    aria-selected={formData.work_type === 'repair'}
                    onClick={() => setFormData(p => ({ ...p, work_type: 'repair' }))}
                    className={`flex-1 flex items-center justify-center gap-1.5 py-2.5 px-1.5 sm:px-3 rounded-[24px] text-[11.5px] sm:text-[13px] font-bold transition-all cursor-pointer min-w-0 ${
                        formData.work_type === 'repair'
                            ? 'bg-white text-[#171b28] shadow-[0_1px_5px_rgba(0,0,0,0.08)]'
                            : 'text-[#626d7a] hover:text-[#171b28]'
                    }`}
                >
                    <HardHat className={`hidden sm:block w-4 h-4 shrink-0 ${formData.work_type === 'repair' ? 'text-[#d5a500]' : 'text-[#8a94a2]'}`} />
                    <span className="whitespace-nowrap">{t('calculator.renovation', 'Rénovation')}</span>
                </button>
            </div>
        </div>
    );

    const renderCalendar = () => {
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        const minAvailableDate = new Date(today);
        minAvailableDate.setDate(today.getDate() + 3);
        const targetDate = new Date(today.getFullYear(), today.getMonth() + calendarMonthOffset, 1);
        const year = targetDate.getFullYear();
        const month = targetDate.getMonth();
        const firstDay = new Date(year, month, 1).getDay();
        const daysInMonth = new Date(year, month + 1, 0).getDate();
        const offset = firstDay === 0 ? 6 : firstDay - 1;
        const days = [];
        const weekdays = i18n.language === 'nl' ? ['Ma', 'Di', 'Wo', 'Do', 'Vr', 'Za', 'Zo'] :
                         i18n.language === 'en' ? ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'] :
                         ['Lu', 'Ma', 'Me', 'Je', 'Ve', 'Sa', 'Di'];

        const header = weekdays.map(wd => (
            <div key={wd} className="text-center text-[11px] font-bold text-[#87909c] py-1.5">{wd}</div>
        ));
        for (let i = 0; i < offset; i++) days.push(<div key={`blank-${i}`} />);
        for (let i = 1; i <= daysInMonth; i++) {
            const d = new Date(year, month, i);
            const dStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
            const isPast = d < minAvailableDate;
            const isSunday = d.getDay() === 0;
            const load = availableDates[dStr] || 0;
            const isGreen = load < 3 && (d.getDate() % 5 !== 0);
            const isUnavailable = isPast || isSunday || !isGreen;
            const isSelected = formData.approximate_date === dStr;
            days.push(
                <button
                    key={dStr}
                    type="button"
                    disabled={isUnavailable}
                    onClick={() => setFormData(p => ({ ...p, approximate_date: dStr }))}
                    className={`min-h-[40px] rounded-[9px] flex flex-col items-center justify-center transition-all border text-sm tabular-nums ${
                        isSelected
                            ? 'bg-[#fff2b9] border-[#eeb900] text-[#171b28] font-extrabold shadow-xs ring-2 ring-[#eeb900]/30'
                            : isPast || isSunday
                                ? 'bg-[#f6f7f8] text-[#171b28]/30 border-transparent cursor-not-allowed'
                                : isGreen
                                    ? 'bg-[#effaf5] hover:bg-[#dff4ea] text-[#18724c] border-transparent font-semibold cursor-pointer'
                                    : 'bg-rose-50/70 text-rose-300 border-transparent cursor-not-allowed opacity-70'
                    }`}
                >
                    <span>{i}</span>
                    {!isPast && !isSunday && (
                        <span className={`w-1 h-1 rounded-full mt-0.5 ${isSelected ? 'bg-[#171b28]' : isGreen ? 'bg-[#249b68]' : 'bg-rose-300'}`} />
                    )}
                </button>
            );
        }
        const monthName = new Date(year, month, 1).toLocaleDateString(i18n.language, { month: 'long', year: 'numeric' });
        return (
            <div className="bg-white border border-[#e5e7eb] rounded-[14px] p-4 max-w-[420px] mx-auto">
                <div className="flex items-center justify-between mb-3">
                    <button
                        type="button"
                        onClick={() => setCalendarMonthOffset(p => Math.max(0, p - 1))}
                        disabled={calendarMonthOffset === 0}
                        aria-label={t('calculator.back', 'Retour')}
                        className="w-8 h-8 rounded-full border border-[#e5e7eb] bg-white hover:bg-[#f6f7f8] text-[#171b28] flex items-center justify-center disabled:opacity-30 cursor-pointer"
                    >
                        <ChevronLeft className="w-4 h-4" />
                    </button>
                    <h3 className="text-[15px] font-extrabold text-[#171b28] capitalize">{monthName}</h3>
                    <button
                        type="button"
                        onClick={() => setCalendarMonthOffset(p => Math.min(12, p + 1))}
                        aria-label={t('calculator.continue', 'Continuer')}
                        className="w-8 h-8 rounded-full border border-[#e5e7eb] bg-white hover:bg-[#f6f7f8] text-[#171b28] flex items-center justify-center cursor-pointer"
                    >
                        <ChevronRight className="w-4 h-4" />
                    </button>
                </div>
                <div className="grid grid-cols-7 gap-1.5 text-center">{header}{days}</div>
            </div>
        );
    };

    if (loading) {
        return (
            <div className="min-h-screen flex items-center justify-center bg-[#f2f2f4]">
                <Loader2 className="w-8 h-8 animate-spin text-[#eeb900]" />
            </div>
        );
    }

    const stepLabels = [
        t('calculator.step_prestations', 'Prestations'),
        t('calculator.step_address', 'Adresse'),
        t('calculator.step_date', 'Date'),
        t('calculator.step_contact', 'Contact'),
        t('calculator.step_photos', 'Photos'),
    ];

    const fmtOptWithSurf = (label, rawVal, totalArea) => {
        const eff = resolveEffectiveOptQty(rawVal, totalArea);
        if (totalArea > 0 && eff > 0 && Math.abs(eff - totalArea) >= 0.01) {
            return `${label} (${eff} m²)`;
        }
        return label;
    };

    const chapeOptionsSummary = [
        formData.has_foil ? fmtOptWithSurf(t('calculator.foil', 'Film plastique'), formData.foil_surface, totalChapeSurface) : '',
        formData.has_mesh ? fmtOptWithSurf(t('calculator.mesh_full', 'Treillis métallique'), formData.mesh_surface, totalChapeSurface) : '',
        t('calculator.fibres_included_label', 'Fibres – toujours inclus'),
    ].filter(Boolean).join(', ');

    const isoOptionsSummary = formData.iso_type === 'pur'
        ? [
            (formData.isolation_pur_aspiration || config?.pricing?.is_pur_aspiration_mandatory)
                ? fmtOptWithSurf(t('calculator.pur_aspiration', 'Aspiration'), formData.pur_aspiration_surface, totalIsoSurface) : '',
            (formData.isolation_pur_niveller || config?.pricing?.is_pur_niveller_mandatory)
                ? fmtOptWithSurf(t('calculator.pur_niveller', 'Nivellement au laser'), formData.pur_niveller_surface, totalIsoSurface) : '',
            (formData.isolation_pur_poncage || config?.pricing?.is_pur_poncage_mandatory)
                ? fmtOptWithSurf(t('calculator.pur_poncage', 'Ponçage de la mousse'), formData.pur_poncage_surface, totalIsoSurface) : '',
            (formData.isolation_pur_protection || config?.pricing?.is_pur_protection_mandatory)
                ? fmtOptWithSurf(t('calculator.pur_protection', 'Protection au-dessus de 1 m'), formData.pur_protection_surface, totalIsoSurface) : '',
        ].filter(Boolean).join(', ')
        : '';

    return (
        <div className={`${isIframe ? 'bg-transparent' : 'min-h-screen bg-[#f2f2f4]'} text-[#171b28] flex flex-col font-sans`}>
            {/* ── HEADER (hidden when embedded inside Jordi's Webflow iframe) ── */}
            {!isIframe && (
            <header className="sticky top-0 z-40 h-[58px] sm:h-[68px] w-full bg-white border-b border-[#e8e8eb] px-3.5 sm:px-6 flex items-center">
                <div className="w-full max-w-[1060px] mx-auto flex items-center justify-between gap-3">
                    <img
                        src="https://cdn.prod.website-files.com/67efee5e09c6da428d8d176a/67f784844af92f795caaeedb_Davide%20Chape%20-Logo.svg"
                        alt="Davide Chape"
                        className="h-6 sm:h-8 object-contain"
                    />
                    <div className="flex items-center gap-1 bg-[#f2f3f5] rounded-[22px] p-1">
                        {['fr', 'nl', 'en'].map(lang => (
                            <button
                                key={lang}
                                type="button"
                                onClick={() => handleLanguageChange(lang)}
                                className={`flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-extrabold rounded-[18px] transition-all cursor-pointer ${
                                    i18n.language === lang
                                        ? 'bg-white text-[#171b28] shadow-[0_1px_4px_rgba(0,0,0,0.08)]'
                                        : 'text-[#69717e] hover:text-[#171b28]'
                                }`}
                            >
                                <img
                                    src={`https://flagcdn.com/w20/${lang === 'en' ? 'gb' : lang}.png`}
                                    alt={lang.toUpperCase()}
                                    className="w-4 h-[11px] object-cover rounded-[2px] shadow-2xs"
                                />
                                <span>{lang.toUpperCase()}</span>
                            </button>
                        ))}
                    </div>
                </div>
            </header>
            )}

            {/* ── MAIN CONTAINER (780px matching mockup) ── */}
            <main className={`flex-1 w-full max-w-[780px] mx-auto ${isIframe ? 'px-2 sm:px-3 pt-3 pb-6' : 'px-3 sm:px-[18px] pt-5 sm:pt-9 pb-12'}`}>

                {/* ── 5-STEP PROGRESS BAR ── */}
                <nav aria-label="Progression" className="grid grid-cols-5 max-w-[680px] mx-auto mb-5 sm:mb-6 relative">
                    <div className="absolute left-[10%] right-[10%] top-[13px] h-[2px] bg-[#e1e4e8] z-0" />
                    <div
                        className="absolute left-[10%] top-[13px] h-[2px] bg-[#eeb900] z-0 transition-all duration-300"
                        style={{ width: `${((step - 1) / (TOTAL_STEPS - 1)) * 80}%` }}
                    />
                    {stepLabels.map((label, idx) => {
                        const s = idx + 1;
                        const isDone = s < step;
                        const isActive = s === step;
                        return (
                            <div
                                key={s}
                                className={`relative z-10 text-center text-[8.5px] sm:text-[10px] font-extrabold uppercase tracking-[0.04em] sm:tracking-[0.07em] ${
                                    isActive ? 'text-[#171b28]' : isDone ? 'text-[#b18a00]' : 'text-[#b0b6bf]'
                                }`}
                            >
                                <span
                                    className={`w-[26px] h-[26px] sm:w-[27px] sm:h-[27px] mx-auto mb-1.5 rounded-full border-2 flex items-center justify-center text-[11px] sm:text-[12px] font-extrabold transition-all tabular-nums ${
                                        isDone || isActive
                                            ? 'border-[#eeb900] bg-[#eeb900] text-[#171b28]'
                                            : 'border-[#e1e4e8] bg-white text-[#b0b6bf]'
                                    }`}
                                >
                                    {isDone ? <Check className="w-3.5 h-3.5 stroke-[3]" /> : s}
                                </span>
                                <span className="block truncate px-0.5">{label}</span>
                            </div>
                        );
                    })}
                </nav>

                {/* ── WHITE PANEL CARD ── */}
                <div className="w-full bg-white border border-[#edf0f3] rounded-[20px] p-4 sm:p-6 shadow-[0_12px_35px_rgba(26,43,68,0.06)]">
                    <form onSubmit={handleSubmit} noValidate>
                        {/* Honeypot */}
                        <input
                            type="text"
                            name="b_name"
                            value={formData.b_name || ''}
                            onChange={e => setFormData(p => ({ ...p, b_name: e.target.value }))}
                            style={{ display: 'none' }}
                            tabIndex="-1"
                            autoComplete="off"
                        />

                        {/* ═════════════════════════════════════════════════════════════ */}
                        {/* ÉTAPE 1A — CHOIX DES PRESTATIONS (CHAPE, ISOLATION OU DEUX)   */}
                        {/* ═════════════════════════════════════════════════════════════ */}
                        {step === 1 && step1Phase === 'select' && (
                            <div className="animate-in fade-in duration-200">
                                <p className="text-[11px] font-extrabold uppercase tracking-[0.1em] text-[#7a8494] mb-1.5">
                                    {t('calculator.eyebrow_step1', 'Étape 1 · Votre projet')}
                                </p>
                                <h1 className="text-[21px] sm:text-[26px] font-extrabold leading-[1.2] tracking-[-0.03em] text-[#171b28] mb-1.5">
                                    {t('calculator.hero_title', 'Quels travaux souhaitez-vous réaliser ?')}
                                </h1>
                                <p className="text-[13.5px] sm:text-[14.5px] text-[#737b88] mb-4 sm:mb-5">
                                    {t('calculator.hero_intro_short', 'Sélectionnez une ou les deux prestations.')}
                                </p>

                                {/* Service Choice Photo Cards (Multi-Select) */}
                                <div className="grid grid-cols-2 gap-2.5 sm:gap-3.5">
                                    {/* CHAPE CARD */}
                                    <label
                                        className={`relative flex flex-col items-center text-center rounded-[14px] cursor-pointer transition-all min-w-0 select-none ${
                                            formData.include_chape
                                                ? 'border-2 border-[#eeb900] bg-[#fffaf0] p-2.5 sm:p-[13.5px] pb-3 sm:pb-[15.5px]'
                                                : 'border-[1.5px] border-[#e5e7eb] bg-white hover:border-[#eeb900] p-[10.5px] sm:p-[14px] pb-[12.5px] sm:pb-[16px]'
                                        }`}
                                    >
                                        <input
                                            type="checkbox"
                                            checked={formData.include_chape}
                                            onChange={e => {
                                                setError('');
                                                setErrorField('');
                                                setFormData(p => ({ ...p, include_chape: e.target.checked }));
                                            }}
                                            className="sr-only"
                                        />
                                        <span
                                            className={`absolute top-2.5 right-2.5 sm:top-3 sm:right-3 w-[22px] h-[22px] rounded-[6px] border-[1.5px] flex items-center justify-center transition-colors ${
                                                formData.include_chape
                                                    ? 'bg-[#eeb900] border-[#eeb900] text-[#171b28]'
                                                    : 'bg-white/90 border-[#b8c1cc] text-transparent'
                                            }`}
                                        >
                                            <Check className="w-3.5 h-3.5 stroke-[3]" />
                                        </span>
                                        <img
                                            src={PHOTOS.chape}
                                            alt={t('calculator.chape_title', 'Chape')}
                                            className="w-full h-[108px] sm:h-[155px] object-cover object-center rounded-[10px] mb-2 sm:mb-2.5"
                                        />
                                        <strong className="inline-flex items-center justify-center gap-1.5 text-[16px] sm:text-[18px] font-extrabold text-[#171b28] leading-tight">
                                            <Layers className="w-4 h-4 text-[#d5a500] shrink-0" />
                                            <span>{t('calculator.chape_title', 'Chape')}</span>
                                        </strong>
                                        <small className="block text-[11.5px] sm:text-[12px] text-[#737b88] mt-0.5 sm:mt-1 leading-snug">
                                            {t('calculator.card_chape_desc', 'Chape ciment ou liquide')}
                                        </small>
                                    </label>

                                    {/* ISOLATION CARD */}
                                    <label
                                        className={`relative flex flex-col items-center text-center rounded-[14px] cursor-pointer transition-all min-w-0 select-none ${
                                            formData.include_isolation
                                                ? 'border-2 border-[#eeb900] bg-[#fffaf0] p-2.5 sm:p-[13.5px] pb-3 sm:pb-[15.5px]'
                                                : 'border-[1.5px] border-[#e5e7eb] bg-white hover:border-[#eeb900] p-[10.5px] sm:p-[14px] pb-[12.5px] sm:pb-[16px]'
                                        }`}
                                    >
                                        <input
                                            type="checkbox"
                                            checked={formData.include_isolation}
                                            onChange={e => {
                                                setError('');
                                                setErrorField('');
                                                setFormData(p => ({ ...p, include_isolation: e.target.checked }));
                                            }}
                                            className="sr-only"
                                        />
                                        <span
                                            className={`absolute top-2.5 right-2.5 sm:top-3 sm:right-3 w-[22px] h-[22px] rounded-[6px] border-[1.5px] flex items-center justify-center transition-colors ${
                                                formData.include_isolation
                                                    ? 'bg-[#eeb900] border-[#eeb900] text-[#171b28]'
                                                    : 'bg-white/90 border-[#b8c1cc] text-transparent'
                                            }`}
                                        >
                                            <Check className="w-3.5 h-3.5 stroke-[3]" />
                                        </span>
                                        <img
                                            src={PHOTOS.isolation}
                                            alt={t('calculator.isolation_title', 'Isolation')}
                                            className="w-full h-[108px] sm:h-[155px] object-cover object-center rounded-[10px] mb-2 sm:mb-2.5"
                                        />
                                        <strong className="inline-flex items-center justify-center gap-1.5 text-[16px] sm:text-[18px] font-extrabold text-[#171b28] leading-tight">
                                            <Thermometer className="w-4 h-4 text-[#d5a500] shrink-0" />
                                            <span>{t('calculator.isolation_title', 'Isolation')}</span>
                                        </strong>
                                        <small className="block text-[11.5px] sm:text-[12px] text-[#737b88] mt-0.5 sm:mt-1 leading-snug">
                                            {t('calculator.card_iso_desc', 'PUR ou EPS liquide')}
                                        </small>
                                    </label>
                                </div>

                                {error && (
                                    <div className="mt-4 px-3.5 py-2.5 rounded-[9px] bg-[#fff1f0] border border-[#ffd1ce] text-[#b42318] text-[13px] font-medium">
                                        {error}
                                    </div>
                                )}

                                <div className="mt-5 flex justify-end">
                                    <button
                                        type="button"
                                        onClick={() => {
                                            if (!formData.include_chape && !formData.include_isolation) {
                                                setError(t('calculator.err_select_service', 'Veuillez sélectionner Chape, Isolation ou les deux.'));
                                                return;
                                            }
                                            setError('');
                                            setErrorField('');
                                            setStep1Phase('config');
                                        }}
                                        className="w-full sm:w-auto min-w-[165px] px-6 py-3 rounded-[28px] bg-[#eeb900] hover:bg-[#d5a500] text-[#171b28] text-[14.5px] font-extrabold transition-colors inline-flex items-center justify-center gap-1.5 cursor-pointer"
                                    >
                                        <span>{t('calculator.continue', 'Continuer')}</span>
                                        <ChevronRight className="w-4 h-4 stroke-[2.5]" />
                                    </button>
                                </div>
                            </div>
                        )}

                        {/* ═════════════════════════════════════════════════════════════ */}
                        {/* ÉTAPE 1B — SURFACES & OPTIONS DES PRESTATIONS SÉLECTIONNÉES   */}
                        {/* ═════════════════════════════════════════════════════════════ */}
                        {step === 1 && step1Phase === 'config' && (
                            <div className="animate-in fade-in duration-200">
                                <p className="text-[11px] font-extrabold uppercase tracking-[0.1em] text-[#7a8494] mb-1">
                                    {t('calculator.eyebrow_step1', 'Étape 1 · Votre projet')}
                                </p>
                                <h1 className="text-[21px] sm:text-[26px] font-extrabold leading-[1.2] tracking-[-0.03em] text-[#171b28] mb-1">
                                    {formData.include_chape && formData.include_isolation
                                        ? t('calculator.config_both_title', 'Surfaces & options')
                                        : formData.include_chape
                                            ? t('calculator.config_chape_title', 'Configuration – Chape')
                                            : t('calculator.config_iso_title', 'Configuration – Isolation')}
                                </h1>

                                {/* ── CONFIGURATION – CHAPE ── */}
                                {formData.include_chape && (
                                    <section className="mt-3 border border-[#e5e7eb] rounded-[14px] p-3 sm:p-4 space-y-3 animate-in fade-in duration-200">
                                        {formData.include_isolation && (
                                            <div className="flex items-center justify-between gap-2.5">
                                                <h2 className="text-[17px] sm:text-[18px] font-extrabold text-[#171b28] m-0">
                                                    {t('calculator.config_chape_title', 'Configuration – Chape')}
                                                </h2>
                                                <span className="inline-flex items-center gap-1 text-[11px] font-bold text-[#8a6900] bg-[#fff5cc] px-2.5 py-1 rounded-[20px] shrink-0">
                                                    <Layers className="w-3.5 h-3.5 shrink-0" />
                                                    <span>{t('calculator.chape_title', 'Chape')}</span>
                                                </span>
                                            </div>
                                        )}

                                        {renderProjectTypeSelector()}

                                        {/* Multiple Chape Surfaces */}
                                        <div className="space-y-2">
                                            {(formData.surfaces || []).map((s, idx) => (
                                                <div key={s.id || idx} className="border border-[#edf0f3] rounded-[11px] p-2.5 sm:p-3 bg-white">
                                                    <div className="flex items-center justify-between mb-1.5">
                                                        <span className="font-bold text-[12.5px] text-[#171b28]">
                                                            {t('calculator.surface_n', 'Surface {{n}}', { n: idx + 1 })}
                                                        </span>
                                                        {formData.surfaces.length > 1 && (
                                                            <button
                                                                type="button"
                                                                onClick={() => {
                                                                    setFormData(p => {
                                                                        const oldT = sumAreas(p.surfaces);
                                                                        const nextS = p.surfaces.filter((_, i) => i !== idx);
                                                                        const newT = sumAreas(nextS);
                                                                        return {
                                                                            ...p,
                                                                            surfaces: nextS,
                                                                            ...syncOptionSurfaces(p, CHAPE_OPT_KEYS, oldT, newT),
                                                                        };
                                                                    });
                                                                }}
                                                                className="inline-flex items-center gap-1 bg-[#f6f6f7] hover:bg-rose-50 text-[#69717e] hover:text-rose-600 rounded-[8px] px-2 py-0.5 text-xs font-semibold transition-colors cursor-pointer"
                                                            >
                                                                <Trash2 className="w-3.5 h-3.5" />
                                                                <span>{t('calculator.remove_surface', 'Supprimer')}</span>
                                                            </button>
                                                        )}
                                                    </div>
                                                    <div className="grid grid-cols-2 gap-2.5 sm:gap-3">
                                                        <div className="min-w-0">
                                                            <label className={`block text-[11px] font-extrabold uppercase tracking-[0.055em] mb-1.5 ${errorField === `surface_${idx}` ? 'text-[#b42318]' : 'text-[#6d7889]'}`}>
                                                                {t('calculator.surface', 'Surface (m²)')} *
                                                            </label>
                                                            <input
                                                                type="number"
                                                                min="1"
                                                                step="0.1"
                                                                placeholder="Ex. 120"
                                                                value={s.surface}
                                                                onChange={e => {
                                                                    const val = e.target.value;
                                                                    setFormData(p => {
                                                                        const oldT = sumAreas(p.surfaces);
                                                                        const next = p.surfaces.map((item, i) =>
                                                                            i === idx ? { ...item, surface: val } : item
                                                                        );
                                                                        const newT = sumAreas(next);
                                                                        return {
                                                                            ...p,
                                                                            surfaces: next,
                                                                            ...syncOptionSurfaces(p, CHAPE_OPT_KEYS, oldT, newT),
                                                                        };
                                                                    });
                                                                    if (errorField === `surface_${idx}`) { setErrorField(''); setError(''); }
                                                                }}
                                                                className={`w-full min-h-[44px] rounded-[10px] px-3 py-2.5 text-base sm:text-[15px] text-[#171b28] bg-white border focus:outline-none focus:ring-2 focus:ring-[#eeb900]/40 focus:border-[#eeb900] transition-all tabular-nums ${
                                                                    errorField === `surface_${idx}` ? 'border-[#b42318] bg-[#fff1f0]/40' : 'border-[#e5e7eb]'
                                                                }`}
                                                            />
                                                        </div>
                                                        <div className="min-w-0">
                                                            <label className={`block text-[11px] font-extrabold uppercase tracking-[0.055em] mb-1.5 ${errorField === `thickness_${idx}` ? 'text-[#b42318]' : 'text-[#6d7889]'}`}>
                                                                {t('calculator.thickness', 'Épaisseur (cm)')} *
                                                            </label>
                                                            <input
                                                                type="number"
                                                                min="5"
                                                                step="0.5"
                                                                placeholder="Ex. 6"
                                                                value={s.thickness}
                                                                onChange={e => {
                                                                    const next = formData.surfaces.map((item, i) =>
                                                                        i === idx ? { ...item, thickness: e.target.value } : item
                                                                    );
                                                                    setFormData(p => ({ ...p, surfaces: next }));
                                                                    if (errorField === `thickness_${idx}`) { setErrorField(''); setError(''); }
                                                                }}
                                                                className={`w-full min-h-[44px] rounded-[10px] px-3 py-2.5 text-base sm:text-[15px] text-[#171b28] bg-white border focus:outline-none focus:ring-2 focus:ring-[#eeb900]/40 focus:border-[#eeb900] transition-all tabular-nums ${
                                                                    errorField === `thickness_${idx}` ? 'border-[#b42318] bg-[#fff1f0]/40' : 'border-[#e5e7eb]'
                                                                }`}
                                                            />
                                                        </div>
                                                    </div>
                                                </div>
                                            ))}

                                            <button
                                                type="button"
                                                onClick={() => {
                                                    setFormData(p => ({
                                                        ...p,
                                                        surfaces: [
                                                            ...p.surfaces,
                                                            { id: String(Date.now()), label: '', surface: '', thickness: '', has_foil: p.has_foil, has_mesh: p.has_mesh, has_duramint: true },
                                                        ],
                                                    }));
                                                }}
                                                className="w-full border border-dashed border-[#cbd1d9] hover:border-[#eeb900] hover:bg-[#fffaf0] bg-white rounded-[10px] py-2.5 px-3 text-[13.5px] font-bold text-[#586474] hover:text-[#171b28] transition-colors cursor-pointer"
                                            >
                                                + {t('calculator.add_surface', 'Ajouter une autre surface')}
                                            </button>
                                        </div>

                                        {/* Chape Options — All 3 on 1 clean row on desktop (with adjustable partial m² <= totalChapeSurface) */}
                                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-0.5">
                                            {[
                                                { key: 'has_foil', surfKey: 'foil_surface', label: t('calculator.foil', 'Film plastique'), Icon: Layers },
                                                { key: 'has_mesh', surfKey: 'mesh_surface', label: t('calculator.mesh_full', 'Treillis métallique'), Icon: Grid3x3 },
                                            ].map(opt => {
                                                const checked = Boolean(formData[opt.key]);
                                                const OptIcon = opt.Icon;
                                                return (
                                                    <div
                                                        key={opt.key}
                                                        className={`flex items-center justify-between gap-1.5 px-2.5 py-2 rounded-[9px] border text-[12.5px] transition-colors min-w-0 ${
                                                            checked ? 'bg-[#fffaf0] border-[#eeb900] text-[#171b28] font-semibold' : 'bg-white border-[#e5e7eb] text-[#3e4959] hover:border-[#eeb900]/70'
                                                        }`}
                                                    >
                                                        <label className="flex items-center gap-1.5 cursor-pointer flex-1 min-w-0">
                                                            <input
                                                                type="checkbox"
                                                                checked={checked}
                                                                onChange={e => {
                                                                    const nextChecked = e.target.checked;
                                                                    setFormData(p => {
                                                                        const tot = sumAreas(p.surfaces);
                                                                        return {
                                                                            ...p,
                                                                            [opt.key]: nextChecked,
                                                                            [opt.surfKey]: nextChecked ? (tot > 0 ? String(Number(tot.toFixed(2))) : '') : '',
                                                                            surfaces: p.surfaces.map(s => ({ ...s, [opt.key]: nextChecked })),
                                                                        };
                                                                    });
                                                                }}
                                                                className="w-4 h-4 accent-[#eeb900] shrink-0"
                                                            />
                                                            <OptIcon className={`w-3.5 h-3.5 shrink-0 ${checked ? 'text-[#c99700]' : 'text-[#8a94a2]'}`} />
                                                            <span className="truncate">{opt.label}</span>
                                                        </label>
                                                        {checked && (
                                                            <div className="flex items-center gap-1 shrink-0">
                                                                <input
                                                                    type="number"
                                                                    min="0"
                                                                    max={totalChapeSurface || undefined}
                                                                    step="0.5"
                                                                    value={formData[opt.surfKey]}
                                                                    onChange={e => {
                                                                        let v = e.target.value;
                                                                        if (v !== '' && totalChapeSurface > 0 && parseFloat(v) > totalChapeSurface) {
                                                                            v = String(Number(totalChapeSurface.toFixed(2)));
                                                                        }
                                                                        if (v !== '' && parseFloat(v) < 0) v = '0';
                                                                        setFormData(p => ({ ...p, [opt.surfKey]: v }));
                                                                    }}
                                                                    placeholder={totalChapeSurface > 0 ? String(Number(totalChapeSurface.toFixed(2))) : 'm²'}
                                                                    aria-label={`${opt.label} (m²)`}
                                                                    title={`Max ${totalChapeSurface || 0} m²`}
                                                                    className="w-[58px] h-7 px-1.5 text-base sm:text-[12.5px] font-bold text-right bg-white border border-[#e5c54d] rounded-[7px] text-[#171b28] focus:outline-none focus:ring-2 focus:ring-[#eeb900]/40 focus:border-[#eeb900] tabular-nums"
                                                                />
                                                                <span className="text-[10.5px] font-bold text-[#737b88]">m²</span>
                                                            </div>
                                                        )}
                                                    </div>
                                                );
                                            })}

                                            <label className="flex items-center gap-1.5 px-2.5 py-2 rounded-[9px] border border-[#f0cf59] bg-[#fff9e6] text-[12.5px] font-semibold text-[#171b28] cursor-not-allowed min-w-0">
                                                <input
                                                    type="checkbox"
                                                    checked={true}
                                                    disabled
                                                    readOnly
                                                    className="w-4 h-4 accent-[#eeb900] shrink-0"
                                                />
                                                <ShieldCheck className="w-3.5 h-3.5 text-[#c99700] shrink-0" />
                                                <span className="truncate">{t('calculator.fibres_included_label', 'Fibres – toujours inclus')}</span>
                                            </label>
                                        </div>
                                    </section>
                                )}

                                {/* ── CONFIGURATION – ISOLATION ── */}
                                {formData.include_isolation && (
                                    <section className="mt-3 border border-[#e5e7eb] rounded-[14px] p-3 sm:p-4 space-y-3 animate-in fade-in duration-200">
                                        {formData.include_chape && (
                                            <div className="flex items-center justify-between gap-2.5">
                                                <h2 className="text-[17px] sm:text-[18px] font-extrabold text-[#171b28] m-0">
                                                    {t('calculator.config_iso_title', 'Configuration – Isolation')}
                                                </h2>
                                                <span className="inline-flex items-center gap-1 text-[11px] font-bold text-[#8a6900] bg-[#fff5cc] px-2.5 py-1 rounded-[20px] shrink-0">
                                                    <Thermometer className="w-3.5 h-3.5 shrink-0" />
                                                    <span>{t('calculator.isolation_title', 'Isolation')}</span>
                                                </span>
                                            </div>
                                        )}

                                        {/* When Isolation-only (no Chape), still let client pick Nouvelle construction vs Rénovation for 21% vs 6% VAT */}
                                        {!formData.include_chape && renderProjectTypeSelector()}

                                        {/* Type d'isolation — PUR vs EPS liquide (Photo Cards) */}
                                        <div>
                                            <label className={`block text-[11px] font-extrabold uppercase tracking-[0.055em] mb-2 ${errorField === 'iso_type' ? 'text-[#b42318]' : 'text-[#6d7889]'}`}>
                                                {t('calculator.isolation_choose', "Type d'isolation")} *
                                            </label>
                                            <div className="grid grid-cols-2 gap-2.5 sm:gap-3">
                                                {/* PUR */}
                                                <label
                                                    className={`relative flex flex-col items-center text-center rounded-[14px] cursor-pointer transition-all min-w-0 select-none ${
                                                        formData.iso_type === 'pur'
                                                            ? 'border-2 border-[#eeb900] bg-[#fffaf0] p-2.5 sm:p-3'
                                                            : 'border-[1.5px] border-[#e5e7eb] bg-white hover:border-[#eeb900] p-[10.5px] sm:p-[12.5px]'
                                                    }`}
                                                >
                                                    <input
                                                        type="radio"
                                                        name="isoType"
                                                        value="pur"
                                                        checked={formData.iso_type === 'pur'}
                                                        onChange={() => {
                                                            setError('');
                                                            setErrorField('');
                                                            setFormData(p => ({
                                                                ...p,
                                                                iso_type: 'pur',
                                                                isolations: p.isolations.map(item => ({
                                                                    ...item,
                                                                    thickness: parseFloat(item.thickness) > 20 ? '20' : item.thickness,
                                                                })),
                                                            }));
                                                        }}
                                                        className="sr-only"
                                                    />
                                                    <span
                                                        className={`absolute top-2.5 right-2.5 w-[21px] h-[21px] rounded-[6px] border-[1.5px] flex items-center justify-center transition-colors ${
                                                            formData.iso_type === 'pur'
                                                                ? 'bg-[#eeb900] border-[#eeb900] text-[#171b28]'
                                                                : 'bg-white/90 border-[#b8c1cc] text-transparent'
                                                        }`}
                                                    >
                                                        <Check className="w-3.5 h-3.5 stroke-[3]" />
                                                    </span>
                                                    <img
                                                        src={PHOTOS.pur}
                                                        alt={t('calculator.pur_card_title', 'Isolation PUR')}
                                                        className="w-full h-[96px] sm:h-[120px] object-cover object-center rounded-[9px] mb-2"
                                                    />
                                                    <strong className="block text-[14.5px] sm:text-[16px] font-extrabold text-[#171b28] leading-tight">
                                                        {t('calculator.pur_card_title', 'Isolation PUR')}
                                                    </strong>
                                                    <small className="block text-[11px] sm:text-[11.5px] text-[#737b88] mt-0.5 leading-snug">
                                                        {t('calculator.pur_card_desc', 'Mousse polyuréthane projetée')}
                                                    </small>
                                                </label>

                                                {/* EPS LIQUIDE */}
                                                <label
                                                    className={`relative flex flex-col items-center text-center rounded-[14px] cursor-pointer transition-all min-w-0 select-none ${
                                                        formData.iso_type === 'eps'
                                                            ? 'border-2 border-[#eeb900] bg-[#fffaf0] p-2.5 sm:p-3'
                                                            : 'border-[1.5px] border-[#e5e7eb] bg-white hover:border-[#eeb900] p-[10.5px] sm:p-[12.5px]'
                                                    }`}
                                                >
                                                    <input
                                                        type="radio"
                                                        name="isoType"
                                                        value="eps"
                                                        checked={formData.iso_type === 'eps'}
                                                        onChange={() => {
                                                            setError('');
                                                            setErrorField('');
                                                            setFormData(p => ({ ...p, iso_type: 'eps' }));
                                                        }}
                                                        className="sr-only"
                                                    />
                                                    <span
                                                        className={`absolute top-2.5 right-2.5 w-[21px] h-[21px] rounded-[6px] border-[1.5px] flex items-center justify-center transition-colors ${
                                                            formData.iso_type === 'eps'
                                                                ? 'bg-[#eeb900] border-[#eeb900] text-[#171b28]'
                                                                : 'bg-white/90 border-[#b8c1cc] text-transparent'
                                                        }`}
                                                    >
                                                        <Check className="w-3.5 h-3.5 stroke-[3]" />
                                                    </span>
                                                    <img
                                                        src={PHOTOS.eps}
                                                        alt={t('calculator.eps_liquide_title', 'Isolation EPS liquide')}
                                                        className="w-full h-[96px] sm:h-[120px] object-cover object-center rounded-[9px] mb-2"
                                                    />
                                                    <strong className="block text-[14.5px] sm:text-[16px] font-extrabold text-[#171b28] leading-tight">
                                                        {t('calculator.eps_liquide_title', 'Isolation EPS liquide')}
                                                    </strong>
                                                    <small className="block text-[11px] sm:text-[11.5px] text-[#737b88] mt-0.5 leading-snug">
                                                        {t('calculator.eps_liquide_desc', 'Isolation légère coulée avec billes EPS')}
                                                    </small>
                                                </label>
                                            </div>
                                        </div>

                                        {/* Multiple Isolation Surfaces */}
                                        <div className="space-y-2">
                                            {(formData.isolations || []).map((iso, idx) => (
                                                <div key={iso.id || idx} className="border border-[#edf0f3] rounded-[11px] p-2.5 sm:p-3 bg-white">
                                                    <div className="flex items-center justify-between mb-1.5">
                                                        <span className="font-bold text-[12.5px] text-[#171b28]">
                                                            {t('calculator.surface_n', 'Surface {{n}}', { n: idx + 1 })}
                                                        </span>
                                                        {formData.isolations.length > 1 && (
                                                            <button
                                                                type="button"
                                                                onClick={() => {
                                                                    setFormData(p => {
                                                                        const oldT = sumAreas(p.isolations);
                                                                        const nextIso = p.isolations.filter((_, i) => i !== idx);
                                                                        const newT = sumAreas(nextIso);
                                                                        return {
                                                                            ...p,
                                                                            isolations: nextIso,
                                                                            ...syncOptionSurfaces(p, PUR_OPT_KEYS, oldT, newT),
                                                                        };
                                                                    });
                                                                }}
                                                                className="inline-flex items-center gap-1 bg-[#f6f6f7] hover:bg-rose-50 text-[#69717e] hover:text-rose-600 rounded-[8px] px-2 py-0.5 text-xs font-semibold transition-colors cursor-pointer"
                                                            >
                                                                <Trash2 className="w-3.5 h-3.5" />
                                                                <span>{t('calculator.remove_surface', 'Supprimer')}</span>
                                                            </button>
                                                        )}
                                                    </div>
                                                    <div className="grid grid-cols-2 gap-2.5 sm:gap-3">
                                                        <div className="min-w-0">
                                                            <label className={`block text-[11px] font-extrabold uppercase tracking-[0.055em] mb-1.5 ${errorField === `iso_surface_${idx}` ? 'text-[#b42318]' : 'text-[#6d7889]'}`}>
                                                                {t('calculator.surface', 'Surface (m²)')} *
                                                            </label>
                                                            <input
                                                                type="number"
                                                                min="1"
                                                                step="0.1"
                                                                placeholder="Ex. 120"
                                                                value={iso.surface}
                                                                onChange={e => {
                                                                    const val = e.target.value;
                                                                    setFormData(p => {
                                                                        const oldT = sumAreas(p.isolations);
                                                                        const next = p.isolations.map((item, i) =>
                                                                            i === idx ? { ...item, surface: val } : item
                                                                        );
                                                                        const newT = sumAreas(next);
                                                                        return {
                                                                            ...p,
                                                                            isolations: next,
                                                                            ...syncOptionSurfaces(p, PUR_OPT_KEYS, oldT, newT),
                                                                        };
                                                                    });
                                                                    if (errorField === `iso_surface_${idx}`) { setErrorField(''); setError(''); }
                                                                }}
                                                                className={`w-full min-h-[44px] rounded-[10px] px-3 py-2.5 text-base sm:text-[15px] text-[#171b28] bg-white border focus:outline-none focus:ring-2 focus:ring-[#eeb900]/40 focus:border-[#eeb900] transition-all tabular-nums ${
                                                                    errorField === `iso_surface_${idx}` ? 'border-[#b42318] bg-[#fff1f0]/40' : 'border-[#e5e7eb]'
                                                                }`}
                                                            />
                                                        </div>
                                                        <div className="min-w-0">
                                                            <label className={`block text-[11px] font-extrabold uppercase tracking-[0.055em] mb-1.5 ${errorField === `iso_thickness_${idx}` ? 'text-[#b42318]' : 'text-[#6d7889]'}`}>
                                                                {t('calculator.thickness', 'Épaisseur (cm)')} *
                                                                {formData.iso_type === 'pur' && (
                                                                    <span className="ml-1 normal-case font-semibold text-[#8a6900]">(max 20 cm)</span>
                                                                )}
                                                            </label>
                                                            <input
                                                                type="number"
                                                                min="1"
                                                                max={formData.iso_type === 'pur' ? 20 : undefined}
                                                                step="0.5"
                                                                placeholder="Ex. 8"
                                                                value={iso.thickness}
                                                                onChange={e => {
                                                                    let rawVal = e.target.value;
                                                                    const parsed = parseFloat(rawVal);
                                                                    if (formData.iso_type === 'pur' && !isNaN(parsed) && parsed > 20) {
                                                                        rawVal = '20';
                                                                        setErrorField(`iso_thickness_${idx}`);
                                                                        setError(t('errors.pur_max_thickness', "L'épaisseur maximale pour l'isolation PUR est de 20 cm."));
                                                                    } else if (errorField === `iso_thickness_${idx}`) {
                                                                        setErrorField('');
                                                                        setError('');
                                                                    }
                                                                    const next = formData.isolations.map((item, i) =>
                                                                        i === idx ? { ...item, thickness: rawVal } : item
                                                                    );
                                                                    setFormData(p => ({ ...p, isolations: next }));
                                                                }}
                                                                className={`w-full min-h-[44px] rounded-[10px] px-3 py-2.5 text-base sm:text-[15px] text-[#171b28] bg-white border focus:outline-none focus:ring-2 focus:ring-[#eeb900]/40 focus:border-[#eeb900] transition-all tabular-nums ${
                                                                    errorField === `iso_thickness_${idx}` ? 'border-[#b42318] bg-[#fff1f0]/40' : 'border-[#e5e7eb]'
                                                                }`}
                                                            />
                                                        </div>
                                                    </div>
                                                </div>
                                            ))}

                                            <button
                                                type="button"
                                                onClick={() => {
                                                    setFormData(p => ({
                                                        ...p,
                                                        isolations: [...p.isolations, { id: `iso-${Date.now()}`, surface: '', thickness: '' }],
                                                    }));
                                                }}
                                                className="w-full border border-dashed border-[#cbd1d9] hover:border-[#eeb900] hover:bg-[#fffaf0] bg-white rounded-[10px] py-2.5 px-3 text-[13.5px] font-bold text-[#586474] hover:text-[#171b28] transition-colors cursor-pointer"
                                            >
                                                + {t('calculator.add_surface', 'Ajouter une autre surface')}
                                            </button>
                                        </div>

                                        {/* PUR Options — shown for PUR (with adjustable partial m² <= totalIsoSurface; hidden for EPS liquide) */}
                                        {formData.iso_type !== 'eps' && (
                                            <div className="pt-1">
                                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                                    {[
                                                        { key: 'isolation_pur_aspiration', surfKey: 'pur_aspiration_surface', label: t('calculator.pur_aspiration', 'Aspiration'), mandatory: config?.pricing?.is_pur_aspiration_mandatory, Icon: Wind },
                                                        { key: 'isolation_pur_niveller', surfKey: 'pur_niveller_surface', label: t('calculator.pur_niveller', 'Nivellement au laser'), mandatory: config?.pricing?.is_pur_niveller_mandatory, Icon: Ruler },
                                                        { key: 'isolation_pur_poncage', surfKey: 'pur_poncage_surface', label: t('calculator.pur_poncage', 'Ponçage de la mousse'), mandatory: config?.pricing?.is_pur_poncage_mandatory, Icon: Paintbrush },
                                                        { key: 'isolation_pur_protection', surfKey: 'pur_protection_surface', label: t('calculator.pur_protection', 'Protection au-dessus 1M'), mandatory: config?.pricing?.is_pur_protection_mandatory, Icon: Shield },
                                                    ].map(opt => {
                                                        const checked = Boolean(opt.mandatory || formData[opt.key]);
                                                        const PurIcon = opt.Icon;
                                                        return (
                                                            <div
                                                                key={opt.key}
                                                                className={`flex items-center justify-between gap-2 p-2.5 rounded-[9px] border text-[13px] transition-colors ${
                                                                    opt.mandatory
                                                                        ? 'bg-[#fff9e6] border-[#f0cf59] text-[#171b28] font-semibold'
                                                                        : checked
                                                                            ? 'bg-[#fffaf0] border-[#eeb900] text-[#171b28] font-semibold'
                                                                            : 'bg-white border-[#e5e7eb] text-[#3e4959] hover:border-[#eeb900]/70'
                                                                }`}
                                                            >
                                                                <label className={`flex items-center gap-2 flex-1 min-w-0 ${opt.mandatory ? 'cursor-not-allowed' : 'cursor-pointer'}`}>
                                                                    <input
                                                                        type="checkbox"
                                                                        checked={checked}
                                                                        disabled={Boolean(opt.mandatory)}
                                                                        onChange={e => {
                                                                            if (!opt.mandatory) {
                                                                                const nextChecked = e.target.checked;
                                                                                setFormData(p => {
                                                                                    const tot = sumAreas(p.isolations);
                                                                                    return {
                                                                                        ...p,
                                                                                        [opt.key]: nextChecked,
                                                                                        [opt.surfKey]: nextChecked ? (tot > 0 ? String(Number(tot.toFixed(2))) : '') : '',
                                                                                    };
                                                                                });
                                                                            }
                                                                        }}
                                                                        className="w-4 h-4 accent-[#eeb900] shrink-0"
                                                                    />
                                                                    <PurIcon className={`w-3.5 h-3.5 shrink-0 ${checked ? 'text-[#c99700]' : 'text-[#8a94a2]'}`} />
                                                                    <span className="min-w-0 leading-snug">
                                                                        {opt.label}
                                                                        {opt.mandatory && (
                                                                            <span className="ml-1 text-[11px] font-bold text-[#8a6900]">
                                                                                ({t('calculator.always_included', 'Toujours inclus')})
                                                                            </span>
                                                                        )}
                                                                    </span>
                                                                </label>
                                                                {checked && !opt.mandatory && (
                                                                    <div className="flex items-center gap-1 shrink-0">
                                                                        <input
                                                                            type="number"
                                                                            min="0"
                                                                            max={totalIsoSurface || undefined}
                                                                            step="0.5"
                                                                            value={formData[opt.surfKey]}
                                                                            onChange={e => {
                                                                                let v = e.target.value;
                                                                                if (v !== '' && totalIsoSurface > 0 && parseFloat(v) > totalIsoSurface) {
                                                                                    v = String(Number(totalIsoSurface.toFixed(2)));
                                                                                }
                                                                                if (v !== '' && parseFloat(v) < 0) v = '0';
                                                                                setFormData(p => ({ ...p, [opt.surfKey]: v }));
                                                                            }}
                                                                            placeholder={totalIsoSurface > 0 ? String(Number(totalIsoSurface.toFixed(2))) : 'm²'}
                                                                            aria-label={`${opt.label} (m²)`}
                                                                            title={`Max ${totalIsoSurface || 0} m²`}
                                                                            className="w-[70px] h-8 px-2 text-base sm:text-[13px] font-bold text-right bg-white border border-[#e5c54d] rounded-[8px] text-[#171b28] focus:outline-none focus:ring-2 focus:ring-[#eeb900]/40 focus:border-[#eeb900] tabular-nums"
                                                                        />
                                                                        <span className="text-[11px] font-bold text-[#737b88]">m²</span>
                                                                    </div>
                                                                )}
                                                            </div>
                                                        );
                                                    })}
                                                </div>
                                                <p className="text-[12px] text-[#8a94a2] mt-2.5">
                                                    {t('calculator.iso_poncage_note', 'Le ponçage peut être nécessaire selon le système de chauffage et les conditions du chantier.')}
                                                </p>
                                            </div>
                                        )}
                                    </section>
                                )}

                                {error && (
                                    <div className="mt-4 px-3.5 py-2.5 rounded-[9px] bg-[#fff1f0] border border-[#ffd1ce] text-[#b42318] text-[13px] font-medium">
                                        {error}
                                    </div>
                                )}

                                <div className="mt-6 flex items-center justify-between gap-3">
                                    <button
                                        type="button"
                                        onClick={() => { setError(''); setErrorField(''); setStep1Phase('select'); }}
                                        className="px-5 py-3 rounded-[28px] bg-[#f0f2f4] hover:bg-[#e5e8eb] text-[#485363] text-[14px] font-extrabold transition-colors inline-flex items-center justify-center gap-1.5 cursor-pointer"
                                    >
                                        <ChevronLeft className="w-4 h-4 stroke-[2.5]" />
                                        <span>{t('calculator.back', 'Retour')}</span>
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => {
                                            if (validateStep1()) setStep(2);
                                        }}
                                        className="flex-1 sm:flex-none min-w-[155px] px-6 py-3 rounded-[28px] bg-[#eeb900] hover:bg-[#d5a500] text-[#171b28] text-[14px] font-extrabold transition-colors inline-flex items-center justify-center gap-1.5 cursor-pointer"
                                    >
                                        <span>{t('calculator.continue', 'Continuer')}</span>
                                        <ChevronRight className="w-4 h-4 stroke-[2.5]" />
                                    </button>
                                </div>
                            </div>
                        )}

                        {/* ═════════════════════════════════════════════════════════════ */}
                        {/* ÉTAPE 2 — ADRESSE DU CHANTIER                                 */}
                        {/* ═════════════════════════════════════════════════════════════ */}
                        {step === 2 && (
                            <div className="animate-in fade-in duration-200">
                                <p className="text-[11px] font-extrabold uppercase tracking-[0.1em] text-[#7a8494] mb-2">
                                    {t('calculator.eyebrow_step2', 'Étape 2 · Adresse')}
                                </p>
                                <h1 className="text-[22px] sm:text-[27px] font-extrabold leading-[1.2] tracking-[-0.03em] text-[#171b28] mb-2">
                                    {t('calculator.site_address', 'Adresse du chantier')}
                                </h1>
                                <p className="text-[14px] sm:text-[15px] text-[#737b88] mb-5">
                                    {t('calculator.addressSub', "Veuillez saisir l'adresse complète du chantier.")}
                                </p>

                                <div className="space-y-3">
                                    <label className="block text-[11px] font-extrabold uppercase tracking-[0.055em] text-[#6d7889]">
                                        {t('workorders.site_address', 'Adresse complète du chantier')} *
                                    </label>
                                    <AddressAutocomplete
                                        value={formData.site_address}
                                        onChange={(val) => {
                                            setFormData(p => ({ ...p, site_address: val }));
                                            if (errorField === 'site_address') { setErrorField(''); setError(''); }
                                        }}
                                        onSelect={(addrObj) => {
                                            setFormData(p => ({ ...p, site_address: addrObj.address }));
                                            if (errorField === 'site_address') { setErrorField(''); setError(''); }
                                        }}
                                        placeholder={t('workorders.site_address', 'Adresse complète du chantier')}
                                        className={`w-full min-h-[46px] rounded-[10px] px-3.5 py-2.5 text-base sm:text-[15px] text-[#171b28] bg-white border focus:outline-none focus:ring-2 focus:ring-[#eeb900]/40 focus:border-[#eeb900] transition-all ${
                                            errorField === 'site_address' ? 'border-[#b42318] bg-[#fff1f0]/40' : 'border-[#e5e7eb]'
                                        }`}
                                        required
                                    />
                                </div>

                                <div className="mt-4 px-3.5 py-3 rounded-[11px] bg-[#f7f8fa] text-[#626d7a] text-[13px]">
                                    {t('calculator.address_info_note', 'L’adresse nous permet de localiser le chantier et de préparer votre devis.')}
                                </div>

                                {error && (
                                    <div className="mt-4 px-3.5 py-2.5 rounded-[9px] bg-[#fff1f0] border border-[#ffd1ce] text-[#b42318] text-[13px] font-medium">
                                        {error}
                                    </div>
                                )}

                                <div className="mt-6 flex flex-col-reverse sm:flex-row sm:items-center sm:justify-between gap-3">
                                    <button
                                        type="button"
                                        onClick={() => { setError(''); setStep1Phase('config'); setStep(1); }}
                                        className="w-full sm:w-auto min-w-[140px] px-6 py-3 rounded-[28px] bg-[#f0f2f4] hover:bg-[#e5e8eb] text-[#485363] text-[14px] font-extrabold transition-colors inline-flex items-center justify-center gap-1.5 cursor-pointer"
                                    >
                                        <ChevronLeft className="w-4 h-4 stroke-[2.5]" />
                                        <span>{t('calculator.back', 'Retour')}</span>
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => {
                                            if (!formData.site_address?.trim()) {
                                                setErrorField('site_address');
                                                setError(t('errors.address_required', "L'adresse du chantier est obligatoire."));
                                                return;
                                            }
                                            setError('');
                                            setStep(3);
                                        }}
                                        className="w-full sm:w-auto min-w-[155px] px-6 py-3 rounded-[28px] bg-[#eeb900] hover:bg-[#d5a500] text-[#171b28] text-[14px] font-extrabold transition-colors inline-flex items-center justify-center gap-1.5 cursor-pointer"
                                    >
                                        <span>{t('calculator.continue', 'Continuer')}</span>
                                        <ChevronRight className="w-4 h-4 stroke-[2.5]" />
                                    </button>
                                </div>
                            </div>
                        )}

                        {/* ═════════════════════════════════════════════════════════════ */}
                        {/* ÉTAPE 3 — DATE D'INTERVENTION                                 */}
                        {/* ═════════════════════════════════════════════════════════════ */}
                        {step === 3 && (
                            <div className="animate-in fade-in duration-200">
                                <p className="text-[11px] font-extrabold uppercase tracking-[0.1em] text-[#7a8494] mb-2">
                                    {t('calculator.eyebrow_step3', 'Étape 3 · Date')}
                                </p>
                                <h1 className="text-[22px] sm:text-[27px] font-extrabold leading-[1.2] tracking-[-0.03em] text-[#171b28] mb-2">
                                    {t('calculator.desired_date_title', "Date proposée d'intervention (à confirmer)")}
                                </h1>
                                <p className="text-[14px] sm:text-[15px] text-[#737b88] mb-5">
                                    {t('calculator.dateSub', 'Sélectionnez une date souhaitée ou passez cette étape.')}
                                </p>

                                {renderCalendar()}

                                {formData.approximate_date && (
                                    <div className="mt-4 flex items-center gap-2 p-3 bg-[#effaf5] border border-[#bde8cf] rounded-[11px] text-[13.5px] text-[#18724c] font-semibold">
                                        <CheckCircle2 className="w-4 h-4 shrink-0" />
                                        <span className="capitalize">
                                            {new Date(formData.approximate_date + 'T12:00:00').toLocaleDateString(i18n.language, {
                                                weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
                                            })}
                                        </span>
                                        <button
                                            type="button"
                                            onClick={() => setFormData(p => ({ ...p, approximate_date: '' }))}
                                            className="ml-auto text-[#18724c] hover:underline text-xs font-bold cursor-pointer"
                                        >
                                            {t('calculator.changeDate', 'Changer')}
                                        </button>
                                    </div>
                                )}

                                <div className="mt-4 px-3.5 py-3 rounded-[11px] bg-[#f7f8fa] text-[#626d7a] text-[13px]">
                                    {t('calculator.date_info_note', 'La date choisie est une préférence et ne constitue pas une confirmation de rendez-vous.')}
                                </div>

                                <div className="mt-6 flex flex-col-reverse sm:flex-row sm:items-center sm:justify-between gap-3">
                                    <button
                                        type="button"
                                        onClick={() => { setError(''); setStep(2); }}
                                        className="w-full sm:w-auto min-w-[140px] px-6 py-3 rounded-[28px] bg-[#f0f2f4] hover:bg-[#e5e8eb] text-[#485363] text-[14px] font-extrabold transition-colors inline-flex items-center justify-center gap-1.5 cursor-pointer"
                                    >
                                        <ChevronLeft className="w-4 h-4 stroke-[2.5]" />
                                        <span>{t('calculator.back', 'Retour')}</span>
                                    </button>
                                    <div className="flex flex-col-reverse sm:flex-row gap-2.5 w-full sm:w-auto">
                                        {!formData.approximate_date && (
                                            <button
                                                type="button"
                                                onClick={() => { setError(''); setStep(4); }}
                                                className="w-full sm:w-auto px-5 py-3 rounded-[28px] bg-[#f0f2f4] hover:bg-[#e5e8eb] text-[#485363] text-[14px] font-extrabold transition-colors cursor-pointer"
                                            >
                                                {t('calculator.skip', 'Passer cette étape')}
                                            </button>
                                        )}
                                        <button
                                            type="button"
                                            onClick={() => { setError(''); setStep(4); }}
                                            className="w-full sm:w-auto min-w-[155px] px-6 py-3 rounded-[28px] bg-[#eeb900] hover:bg-[#d5a500] text-[#171b28] text-[14px] font-extrabold transition-colors inline-flex items-center justify-center gap-1.5 cursor-pointer"
                                        >
                                            <span>{t('calculator.continue', 'Continuer')}</span>
                                            <ChevronRight className="w-4 h-4 stroke-[2.5]" />
                                        </button>
                                    </div>
                                </div>
                            </div>
                        )}

                        {/* ═════════════════════════════════════════════════════════════ */}
                        {/* ÉTAPE 4 — VOS COORDONNÉES                                     */}
                        {/* ═════════════════════════════════════════════════════════════ */}
                        {step === 4 && (
                            <div className="animate-in fade-in duration-200">
                                <p className="text-[11px] font-extrabold uppercase tracking-[0.1em] text-[#7a8494] mb-2">
                                    {t('calculator.eyebrow_step4', 'Étape 4 · Contact')}
                                </p>
                                <h1 className="text-[22px] sm:text-[27px] font-extrabold leading-[1.2] tracking-[-0.03em] text-[#171b28] mb-2">
                                    {t('clients.client_details', 'Vos coordonnées')}
                                </h1>
                                <p className="text-[14px] sm:text-[15px] text-[#737b88] mb-4">
                                    {t('calculator.contactSub', 'Particulier ou entreprise — indiquez vos informations.')}
                                </p>

                                {/* Particulier / Entreprise Segmented Control */}
                                <div role="tablist" className="flex bg-[#f0f2f4] rounded-[28px] p-1 gap-1 mb-4">
                                    <button
                                        type="button"
                                        role="tab"
                                        aria-selected={formData.client_type === 'fizica'}
                                        onClick={() => setFormData(p => ({ ...p, client_type: 'fizica' }))}
                                        className={`flex-1 py-2.5 px-3 rounded-[24px] text-[13.5px] font-bold transition-all cursor-pointer ${
                                            formData.client_type === 'fizica'
                                                ? 'bg-white text-[#171b28] shadow-[0_1px_5px_rgba(0,0,0,0.08)]'
                                                : 'text-[#626d7a] hover:text-[#171b28]'
                                        }`}
                                    >
                                        {t('clients.type_physical', 'Particulier')}
                                    </button>
                                    <button
                                        type="button"
                                        role="tab"
                                        aria-selected={formData.client_type === 'juridica'}
                                        onClick={() => setFormData(p => ({ ...p, client_type: 'juridica' }))}
                                        className={`flex-1 py-2.5 px-3 rounded-[24px] text-[13.5px] font-bold transition-all cursor-pointer ${
                                            formData.client_type === 'juridica'
                                                ? 'bg-white text-[#171b28] shadow-[0_1px_5px_rgba(0,0,0,0.08)]'
                                                : 'text-[#626d7a] hover:text-[#171b28]'
                                        }`}
                                    >
                                        {t('clients.type_legal', 'Entreprise')}
                                    </button>
                                </div>

                                <div className="space-y-3.5">
                                    {/* Entreprise VAT + BCE Lookup */}
                                    {formData.client_type === 'juridica' && (
                                        <div className="p-4 rounded-[14px] bg-[#f7f8fa] border border-[#e5e7eb] space-y-3">
                                            <div>
                                                <label className="block text-[11px] font-extrabold uppercase tracking-[0.055em] text-[#6d7889] mb-1.5">
                                                    {t('clients.cui', 'Numéro de TVA')}{' '}
                                                    <span className="normal-case font-normal text-[#8a94a2]">({t('common.optional', 'optionnel')})</span>
                                                </label>
                                                <div className="flex gap-2">
                                                    <input
                                                        type="text"
                                                        value={formData.client_company_vat}
                                                        onChange={e => {
                                                            setFormData(p => ({ ...p, client_company_vat: e.target.value }));
                                                            setViesLookupNotice('');
                                                            if (errorField === 'client_company_vat') { setErrorField(''); setError(''); }
                                                        }}
                                                        onBlur={handleViesSearch}
                                                        placeholder="BE0123456789"
                                                        className="flex-1 min-w-0 min-h-[44px] rounded-[10px] px-3 py-2.5 text-base sm:text-[15px] text-[#171b28] bg-white border border-[#e5e7eb] focus:outline-none focus:ring-2 focus:ring-[#eeb900]/40 focus:border-[#eeb900]"
                                                    />
                                                    <button
                                                        type="button"
                                                        onClick={handleViesSearch}
                                                        disabled={isSearchingVies}
                                                        aria-label={t('clients.vies_hint', 'Rechercher BCE')}
                                                        className="w-12 min-h-[44px] rounded-[10px] bg-[#171b28] hover:bg-[#2a3145] text-white flex items-center justify-center disabled:opacity-50 transition-colors cursor-pointer shrink-0"
                                                    >
                                                        {isSearchingVies ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
                                                    </button>
                                                </div>
                                                {viesLookupNotice ? (
                                                    <p className="text-xs text-[#8a6900] font-medium mt-1.5">{viesLookupNotice}</p>
                                                ) : (
                                                    <p className="text-xs text-[#8a94a2] mt-1.5">
                                                        {t('clients.vies_hint', 'Entrez le numéro pour remplir automatiquement via la BCE.')}
                                                    </p>
                                                )}
                                            </div>
                                            <div>
                                                <label className="block text-[11px] font-extrabold uppercase tracking-[0.055em] text-[#6d7889] mb-1.5">
                                                    {t('clients.company_name', "Nom de l'entreprise")} *
                                                </label>
                                                <input
                                                    type="text"
                                                    required
                                                    value={formData.client_company_name}
                                                    onChange={e => setFormData(p => ({ ...p, client_company_name: e.target.value }))}
                                                    placeholder={t('clients.company_name', "Nom de l'entreprise")}
                                                    className="w-full min-h-[44px] rounded-[10px] px-3 py-2.5 text-base sm:text-[15px] text-[#171b28] bg-white border border-[#e5e7eb] focus:outline-none focus:ring-2 focus:ring-[#eeb900]/40 focus:border-[#eeb900]"
                                                />
                                            </div>
                                        </div>
                                    )}

                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                                        <div className="min-w-0">
                                            <label className="block text-[11px] font-extrabold uppercase tracking-[0.055em] text-[#6d7889] mb-1.5">
                                                {t('clients.first_name', 'Prénom')} *
                                            </label>
                                            <input
                                                type="text"
                                                required
                                                autoComplete="given-name"
                                                value={formData.client_first_name}
                                                onChange={e => setFormData(p => ({ ...p, client_first_name: e.target.value }))}
                                                placeholder={t('clients.first_name', 'Prénom')}
                                                className="w-full min-h-[44px] rounded-[10px] px-3 py-2.5 text-base sm:text-[15px] text-[#171b28] bg-white border border-[#e5e7eb] focus:outline-none focus:ring-2 focus:ring-[#eeb900]/40 focus:border-[#eeb900]"
                                            />
                                        </div>
                                        <div className="min-w-0">
                                            <label className="block text-[11px] font-extrabold uppercase tracking-[0.055em] text-[#6d7889] mb-1.5">
                                                {t('clients.last_name', 'Nom')} *
                                            </label>
                                            <input
                                                type="text"
                                                required
                                                autoComplete="family-name"
                                                value={formData.client_last_name}
                                                onChange={e => setFormData(p => ({ ...p, client_last_name: e.target.value }))}
                                                placeholder={t('clients.last_name', 'Nom')}
                                                className="w-full min-h-[44px] rounded-[10px] px-3 py-2.5 text-base sm:text-[15px] text-[#171b28] bg-white border border-[#e5e7eb] focus:outline-none focus:ring-2 focus:ring-[#eeb900]/40 focus:border-[#eeb900]"
                                            />
                                        </div>
                                    </div>

                                    <div>
                                        <label className="block text-[11px] font-extrabold uppercase tracking-[0.055em] text-[#6d7889] mb-1.5">
                                            {t('clients.phone', 'Téléphone')} *
                                        </label>
                                        <input
                                            type="tel"
                                            required
                                            autoComplete="tel"
                                            placeholder="+32 ..."
                                            value={formData.client_phone}
                                            onChange={e => setFormData(p => ({ ...p, client_phone: e.target.value }))}
                                            className="w-full min-h-[44px] rounded-[10px] px-3 py-2.5 text-base sm:text-[15px] text-[#171b28] bg-white border border-[#e5e7eb] focus:outline-none focus:ring-2 focus:ring-[#eeb900]/40 focus:border-[#eeb900]"
                                        />
                                    </div>

                                    <div>
                                        <label className="block text-[11px] font-extrabold uppercase tracking-[0.055em] text-[#6d7889] mb-1.5">
                                            {t('clients.email', 'Email')} *
                                        </label>
                                        <input
                                            type="email"
                                            required
                                            autoComplete="email"
                                            placeholder="nom@exemple.com"
                                            value={formData.client_email}
                                            onChange={e => setFormData(p => ({ ...p, client_email: e.target.value }))}
                                            pattern="[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}"
                                            title={t('clients.email_invalid', 'Veuillez entrer une adresse email valide (ex: contact@domaine.com)')}
                                            className="w-full min-h-[44px] rounded-[10px] px-3 py-2.5 text-base sm:text-[15px] text-[#171b28] bg-white border border-[#e5e7eb] focus:outline-none focus:ring-2 focus:ring-[#eeb900]/40 focus:border-[#eeb900]"
                                        />
                                    </div>

                                    <div>
                                        <label className="block text-[11px] font-extrabold uppercase tracking-[0.055em] text-[#6d7889] mb-1.5">
                                            {t('clients.billing_address', 'Adresse de facturation')}{' '}
                                            <span className="normal-case font-normal text-[#8a94a2]">({t('common.optional', 'optionnel')})</span>
                                        </label>
                                        <input
                                            type="text"
                                            value={formData.client_address}
                                            onChange={e => setFormData(p => ({ ...p, client_address: e.target.value }))}
                                            className="w-full min-h-[44px] rounded-[10px] px-3 py-2.5 text-base sm:text-[15px] text-[#171b28] bg-white border border-[#e5e7eb] focus:outline-none focus:ring-2 focus:ring-[#eeb900]/40 focus:border-[#eeb900]"
                                        />
                                    </div>
                                </div>

                                {error && (
                                    <div className="mt-4 px-3.5 py-2.5 rounded-[9px] bg-[#fff1f0] border border-[#ffd1ce] text-[#b42318] text-[13px] font-medium">
                                        {error}
                                    </div>
                                )}

                                <div className="mt-6 flex flex-col-reverse sm:flex-row sm:items-center sm:justify-between gap-3">
                                    <button
                                        type="button"
                                        onClick={() => { setError(''); setStep(3); }}
                                        className="w-full sm:w-auto min-w-[140px] px-6 py-3 rounded-[28px] bg-[#f0f2f4] hover:bg-[#e5e8eb] text-[#485363] text-[14px] font-extrabold transition-colors inline-flex items-center justify-center gap-1.5 cursor-pointer"
                                    >
                                        <ChevronLeft className="w-4 h-4 stroke-[2.5]" />
                                        <span>{t('calculator.back', 'Retour')}</span>
                                    </button>
                                    <button
                                        type="button"
                                        onClick={(e) => {
                                            setError('');
                                            const formEl = e.currentTarget.closest('form');
                                            if (formEl && !formEl.checkValidity()) {
                                                formEl.reportValidity();
                                                return;
                                            }
                                            setStep(5);
                                        }}
                                        className="w-full sm:w-auto min-w-[155px] px-6 py-3 rounded-[28px] bg-[#eeb900] hover:bg-[#d5a500] text-[#171b28] text-[14px] font-extrabold transition-colors inline-flex items-center justify-center gap-1.5 cursor-pointer"
                                    >
                                        <span>{t('calculator.continue', 'Continuer')}</span>
                                        <ChevronRight className="w-4 h-4 stroke-[2.5]" />
                                    </button>
                                </div>
                            </div>
                        )}

                        {/* ═════════════════════════════════════════════════════════════ */}
                        {/* ÉTAPE 5 — PHOTOS & RÉCAPITULATIF                              */}
                        {/* ═════════════════════════════════════════════════════════════ */}
                        {step === 5 && (
                            <div className="animate-in fade-in duration-200">
                                <p className="text-[11px] font-extrabold uppercase tracking-[0.1em] text-[#7a8494] mb-2">
                                    {t('calculator.eyebrow_step5', 'Étape 5 · Photos et récapitulatif')}
                                </p>
                                <h1 className="text-[22px] sm:text-[27px] font-extrabold leading-[1.2] tracking-[-0.03em] text-[#171b28] mb-2">
                                    {t('calculator.photosTitle', 'Photos du chantier')}
                                </h1>
                                <p className="text-[14px] sm:text-[15px] text-[#737b88] mb-4">
                                    {t('calculator.photosSub', 'Ajoutez des photos pour obtenir un devis encore plus précis.')}
                                </p>

                                {/* Photo tip */}
                                <div className="mb-4 flex items-start gap-2.5 px-3.5 py-2.5 rounded-[11px] bg-[#fff8df] text-[#65541c] text-[12.5px] font-medium">
                                    <Camera className="w-4 h-4 shrink-0 mt-0.5 text-[#b18a00]" />
                                    <span>{t('calculator.photosTip', "Conseil : photographiez l'espace global, le sol existant et tout obstacle potentiel.")}</span>
                                </div>

                                {/* Upload Zone */}
                                <div className="border-[1.5px] border-dashed border-[#cbd1d9] hover:border-[#eeb900] rounded-[13px] p-6 text-center bg-[#fafbfc] hover:bg-[#fffaf0]/40 transition-colors cursor-pointer relative">
                                    <input
                                        type="file"
                                        multiple
                                        accept="image/*"
                                        onChange={e => {
                                            if (e.target.files?.length) {
                                                setPhotos(prev => [...prev, ...Array.from(e.target.files)]);
                                            }
                                        }}
                                        className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                                    />
                                    <div className="flex flex-col items-center gap-2 text-[#586474] pointer-events-none">
                                        <div className="w-12 h-12 rounded-full bg-[#fff5cc] text-[#8a6900] flex items-center justify-center">
                                            <Camera className="w-6 h-6" />
                                        </div>
                                        <span className="font-extrabold text-[14px] text-[#171b28]">
                                            {t('calculator.photosClick', 'Cliquez pour sélectionner des photos')}
                                        </span>
                                        <span className="text-[12px] text-[#8a94a2]">
                                            {t('calculator.photosDrag', 'ou glissez-déposez ici')}
                                        </span>
                                    </div>
                                </div>

                                {photos.length > 0 && (
                                    <div className="flex flex-wrap gap-2.5 mt-3.5">
                                        {photos.map((p, i) => (
                                            <div key={i} className="relative group w-[88px] h-[75px] rounded-[8px] overflow-hidden border border-[#e5e7eb] bg-[#f6f7f8] flex items-center justify-center">
                                                {p.type?.startsWith('image/') ? (
                                                    <img src={URL.createObjectURL(p)} alt={p.name} className="w-full h-full object-cover" />
                                                ) : (
                                                    <FileText className="w-6 h-6 text-[#8a94a2]" />
                                                )}
                                                <button
                                                    type="button"
                                                    onClick={e => {
                                                        e.preventDefault();
                                                        e.stopPropagation();
                                                        setPhotos(prev => prev.filter((_, idx) => idx !== i));
                                                    }}
                                                    aria-label={t('calculator.remove_surface', 'Supprimer')}
                                                    className="absolute top-1 right-1 w-6 h-6 rounded-full bg-[#171b28]/75 hover:bg-rose-600 text-white flex items-center justify-center transition-colors cursor-pointer"
                                                >
                                                    <Trash2 className="w-3.5 h-3.5" />
                                                </button>
                                            </div>
                                        ))}
                                    </div>
                                )}

                                {/* Live Récapitulatif */}
                                <div className="mt-4 bg-[#fafafa] border border-[#e5e7eb] rounded-[12px] p-4 space-y-1.5 text-[13px] text-[#596474]">
                                    <h3 className="text-[15px] font-extrabold text-[#171b28] mb-2">
                                        {t('calculator.summary_title', 'Récapitulatif de votre demande')}
                                    </h3>

                                    {formData.include_chape && (
                                        <>
                                            <p className="m-0">
                                                <b className="text-[#171b28]">{t('calculator.summary_chape', 'Chape')} :</b>{' '}
                                                <span className="tabular-nums">
                                                    {formData.surfaces
                                                        .filter(s => parseFloat(s.surface) > 0)
                                                        .map(s => `${s.surface} m² · ${s.thickness} cm`)
                                                        .join('; ')}
                                                </span>
                                                {' · '}
                                                {formData.work_type === 'repair'
                                                    ? t('calculator.renovation', 'Rénovation')
                                                    : t('calculator.newBuild', 'Nouvelle construction')}
                                            </p>
                                            <p className="m-0">
                                                <b className="text-[#171b28]">{t('calculator.summary_chape_opts', 'Options chape')} :</b>{' '}
                                                {chapeOptionsSummary}
                                            </p>
                                        </>
                                    )}

                                    {formData.include_isolation && (
                                        <>
                                            <p className="m-0">
                                                <b className="text-[#171b28]">{t('calculator.summary_iso', 'Isolation')} :</b>{' '}
                                                {formData.iso_type === 'eps'
                                                    ? t('calculator.eps_liquide_title', 'Isolation EPS liquide')
                                                    : t('calculator.pur_card_title', 'Isolation PUR')}
                                                {' – '}
                                                <span className="tabular-nums">
                                                    {formData.isolations
                                                        .filter(iso => parseFloat(iso.surface) > 0)
                                                        .map(iso => `${iso.surface} m² · ${iso.thickness} cm`)
                                                        .join('; ')}
                                                </span>
                                            </p>
                                            {formData.iso_type === 'pur' && (
                                                <p className="m-0">
                                                    <b className="text-[#171b28]">{t('calculator.summary_iso_opts', 'Options isolation')} :</b>{' '}
                                                    {isoOptionsSummary || t('calculator.summary_none', 'Aucune')}
                                                </p>
                                            )}
                                        </>
                                    )}

                                    <p className="m-0">
                                        <b className="text-[#171b28]">{t('calculator.summary_site', 'Chantier')} :</b>{' '}
                                        {formData.site_address}
                                    </p>
                                    <p className="m-0">
                                        <b className="text-[#171b28]">{t('calculator.summary_date', 'Date souhaitée')} :</b>{' '}
                                        {formData.approximate_date
                                            ? new Date(formData.approximate_date + 'T12:00:00').toLocaleDateString(i18n.language, { day: '2-digit', month: '2-digit', year: 'numeric' })
                                            : t('calculator.summary_date_none', 'Non précisée')}
                                    </p>
                                    <p className="m-0">
                                        <b className="text-[#171b28]">{t('calculator.summary_contact', 'Contact')} :</b>{' '}
                                        {formData.client_type === 'juridica'
                                            ? `${formData.client_company_name || t('clients.type_legal', 'Entreprise')} (${formData.client_first_name} ${formData.client_last_name})`
                                            : `${formData.client_first_name} ${formData.client_last_name}`}
                                        {formData.client_phone ? `, ${formData.client_phone}` : ''}
                                        {formData.client_email ? `, ${formData.client_email}` : ''}
                                    </p>
                                </div>

                                {error && (
                                    <div className="mt-4 px-3.5 py-2.5 rounded-[9px] bg-[#fff1f0] border border-[#ffd1ce] text-[#b42318] text-[13px] font-medium">
                                        {error}
                                    </div>
                                )}

                                <div className="mt-6 flex flex-col-reverse sm:flex-row sm:items-center sm:justify-between gap-3">
                                    <button
                                        type="button"
                                        onClick={() => { setError(''); setStep(4); }}
                                        className="w-full sm:w-auto min-w-[140px] px-6 py-3 rounded-[28px] bg-[#f0f2f4] hover:bg-[#e5e8eb] text-[#485363] text-[14px] font-extrabold transition-colors inline-flex items-center justify-center gap-1.5 cursor-pointer"
                                    >
                                        <ChevronLeft className="w-4 h-4 stroke-[2.5]" />
                                        <span>{t('calculator.back', 'Retour')}</span>
                                    </button>
                                    <button
                                        type="submit"
                                        disabled={submitting}
                                        className="w-full sm:w-auto min-w-[185px] px-7 py-3 rounded-[28px] bg-[#eeb900] hover:bg-[#d5a500] disabled:opacity-60 text-[#171b28] text-[14px] font-extrabold transition-colors inline-flex items-center justify-center gap-2 shadow-[0_6px_18px_rgba(238,185,0,0.35)] cursor-pointer"
                                    >
                                        {submitting ? (
                                            <Loader2 className="w-5 h-5 animate-spin" />
                                        ) : (
                                            <>
                                                <span>
                                                    {photos.length > 0
                                                        ? `${t('calculator.get_quote', 'Recevoir le devis')} (${photos.length})`
                                                        : t('calculator.get_quote', 'Recevoir le devis')}
                                                </span>
                                                <ChevronRight className="w-4 h-4 stroke-[2.5]" />
                                            </>
                                        )}
                                    </button>
                                </div>

                                <div className="mt-4 flex justify-center">
                                    <div className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[#8a94a2] bg-[#f7f8fa] px-3 py-1.5 rounded-full border border-[#edf0f3]">
                                        <ShieldCheck className="w-3.5 h-3.5" />
                                        <span>{t('calculator.secureData', 'Données sécurisées et confidentielles.')}</span>
                                    </div>
                                </div>
                            </div>
                        )}
                    </form>
                </div>
            </main>
        </div>
    );
}
