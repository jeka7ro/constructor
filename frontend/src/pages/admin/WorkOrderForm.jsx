import { getPrice } from "../../utils/pricingEngine";
import { useState, useEffect, useRef, useMemo } from 'react'
import { useNavigate, useParams, useSearchParams, useLocation } from 'react-router-dom'
import {
    ChevronLeft, Plus, Trash2, ClipboardList, Check,
    User, MapPin, Calendar, FileText, Loader2,
    Users, Truck, Image, X, Clock, Save, Send, Banknote, Info, Edit2, Paperclip, ImageIcon, Download, AlertTriangle
} from 'lucide-react'
import api from '../../lib/api'
import { useTranslation } from 'react-i18next'
import MiniMapSelector from '../../components/MiniMapSelector'
import SearchableSelect from '../../components/SearchableSelect'
import { reverseGeocode, geocodeAddress } from '../../lib/geocode'
import AddressAutocomplete from '../../components/AddressAutocomplete'
import DocumentPreviewModal from '../../components/DocumentPreviewModal'
import { evaluateTeamDaySchedule, estimateSingleOrderDuration, DEFAULT_TRUCK_SCHEDULE } from '../../utils/workDurationEstimator'

const API_BASE = import.meta.env.VITE_API_URL?.replace('/api', '') ?? ''

const VOLUME_UNITS = ['m²', 'm³', 'm liniar', 'buc', 'ore', 'kg', 'tone', 'saci', 'pal', 'set']

const EMPTY_FORM = {
    title: '',
    status: 'scheduled',
    // Client
    client_mode: 'existing',
    client_id: '',
    client_name: '',
    client_email: '',
    client_phone: '',
    client_language: 'fr',
    client_type: 'fizica',
    client_country: 'RO',
    client_contact_person: '',
    client_address: '',
    client_company_reg_number: '',
    client_company_vat: '',
    client_company_bank: '',
    client_company_iban: '',
    client_company_swift: '',
    // Locatie
    site_mode: 'existing',
    site_id: '',
    site_address: '',
    site_latitude: '',
    site_longitude: '',
    site_geofence_radius: 100,
    // Planificare
    start_date: '',
    start_time: '07:00',
    deadline_date: '',
    // Cantitati
    vat_enabled: false,
    vat_type: '21',
    volumes: [{ label: '', quantity: '', unit: 'm²', thickness: '', has_foil: false, has_mesh: false, has_fiber: false }],
    prices: { base: 12.5, extra: 1.25, foil: 1.2, mesh: 2.5, fiber: 2.0 },
    documents: [],
    // Materiale
    materials: [{ name: '', quantity: '', unit: '' }],
    // Echipa + vehicul
    assigned_team_id: '',
    assigned_vehicle_id: '',
    // Pret
    estimated_amount: '',
    estimated_currency: 'EUR',
    // Acces
    access_notes: '',
}

function Section({ children, zIndex }) {
    return (
        <div style={{ zIndex, position: zIndex ? 'relative' : 'static' }} className="space-y-3">
            {children}
        </div>
    )
}

function Field({ label, required, children }) {
    return (
        <div>
            <label className="block text-xs font-bold text-slate-600 dark:text-slate-400 mb-1.5 uppercase tracking-wider">
                {label}{required && <span className="text-red-500 ml-0.5">*</span>}
            </label>
            {children}
        </div>
    )
}

const INPUT = "w-full px-3 h-9 text-sm rounded-xl border border-slate-200 dark:border-slate-700 focus:ring-2 focus:ring-blue-500 bg-white dark:bg-slate-900 text-slate-900 dark:text-white outline-none transition-all shadow-sm"
const SELECT = "w-full px-3 h-9 text-sm rounded-xl border border-slate-200 dark:border-slate-700 focus:ring-2 focus:ring-blue-500 bg-white dark:bg-slate-900 text-slate-900 dark:text-white outline-none transition-all shadow-sm"

export default function WorkOrderForm() {
    const navigate = useNavigate()
    const { id } = useParams()
    const location = useLocation()
    const [searchParams] = useSearchParams()
    const { t } = useTranslation()
    const isEdit = Boolean(id)
    const fileRef = useRef()

    const [form, setForm] = useState(() => {
        let initial = EMPTY_FORM;
        if (!isEdit) {
            try {
                const saved = localStorage.getItem('work_order_draft_new');
                if (saved) initial = JSON.parse(saved);
            } catch (e) {}
        }
        if (!initial.prices) {
            initial.prices = { base: 12.5, extra: 1.25, foil: 1.2, mesh: 2.5, fiber: '' };
        }
        return initial;
    })
    const [clients, setClients] = useState([])
    const [sites, setSites] = useState([])
    const [teams, setTeams] = useState([])
    const [vehicles, setVehicles] = useState([])
    const [activities, setActivities] = useState([])
    const [warehouseItems, setWarehouseItems] = useState([])
    const [pricingSettings, setPricingSettings] = useState(null)
    const [saving, setSaving] = useState(false)
    const [sending, setSending] = useState(false)
    const [detecting, setDetecting] = useState(false)
    const [error, setError] = useState(null)
    const [previewDocs, setPreviewDocs] = useState(null)
    const [existingPhotos, setExistingPhotos] = useState([]) // from backend
    const [instructionPhotos, setInstructionPhotos] = useState([]) // { file, preview }
    const [currentStep, setCurrentStep] = useState(1)
    const [savedId, setSavedId] = useState(null)
    const [showBankDetails, setShowBankDetails] = useState(false)
    const [showFullClient, setShowFullClient] = useState(!isEdit);
    const [showFullSite, setShowFullSite] = useState(!isEdit);
    const [showAccess, setShowAccess] = useState(false);

    useEffect(() => {
        if (!isEdit) {
            setShowFullClient(true);
            setShowFullSite(true);
        }
    }, [isEdit]);

    const set = (key, val) => setForm(p => ({ ...p, [key]: val }))
    // Auto-calculate logic removed

    useEffect(() => {
        if (!isEdit) {
            localStorage.setItem('work_order_draft_new', JSON.stringify(form));
        }
    }, [form, isEdit]);

    useEffect(() => {
        const fetchClientPricing = async () => {
            if (!form.client_id) return;
            try {
                const res = await api.get(`/admin/pricing-settings?client_id=${form.client_id}`);
                setPricingSettings(res.data);
            } catch (error) {
                console.error("Failed to fetch client pricing settings", error);
            }
        };
        // We only want to refetch if we actually have a client
        fetchClientPricing();
    }, [form.client_id]);

    // Fetch existing orders for the selected date only (tiny slim payload) + configurable truck hours & live Flespi avg speed
    const [sameDayOrders, setSameDayOrders] = useState([]);
    const [truckSchedule, setTruckSchedule] = useState(DEFAULT_TRUCK_SCHEDULE);
    useEffect(() => {
        let cancelled = false;
        api.get('/admin/gps-presence-settings')
            .then(res => {
                if (!cancelled && res?.data) {
                    setTruckSchedule({
                        startTime: res.data.truck_work_start_time || DEFAULT_TRUCK_SCHEDULE.startTime,
                        endTime: res.data.truck_work_end_time || DEFAULT_TRUCK_SCHEDULE.endTime,
                        avgTruckSpeedKmh: res.data.avg_truck_speed_kmh || DEFAULT_TRUCK_SCHEDULE.avgTruckSpeedKmh,
                        speedByTeamId: res.data.speed_by_team_id || {},
                        workFactorByTeamId: res.data.work_factor_by_team_id || {},
                        teamSqmPerHour: res.data.team_sqm_per_hour || {},
                    });
                }
            })
            .catch(() => {});
        return () => { cancelled = true; };
    }, []);
    useEffect(() => {
        const dayStr = (form.start_date || '').split('T')[0];
        if (!dayStr || dayStr.length < 10) {
            setSameDayOrders([]);
            return;
        }
        let cancelled = false;
        api.get(`/admin/work-orders?slim=true&start_date=${encodeURIComponent(dayStr)}&end_date=${encodeURIComponent(dayStr)}`)
            .then(res => {
                if (!cancelled) {
                    setSameDayOrders(Array.isArray(res.data) ? res.data : []);
                }
            })
            .catch(() => {
                if (!cancelled) setSameDayOrders([]);
            });
        return () => { cancelled = true; };
    }, [form.start_date]);

    const liveDurationAnalysis = useMemo(() => {
        const selectedExistingSite = form.site_mode === 'existing' && form.site_id
            ? sites.find(s => String(s.id) === String(form.site_id))
            : null;
        const candidateLat = form.site_mode === 'existing'
            ? (selectedExistingSite?.latitude ?? form.site_latitude)
            : form.site_latitude;
        const candidateLng = form.site_mode === 'existing'
            ? (selectedExistingSite?.longitude ?? form.site_longitude)
            : form.site_longitude;

        const candidateAddress = form.site_mode === 'existing'
            ? (selectedExistingSite?.address || form.site_address || '')
            : (form.site_address || '');

        const candidate = {
            id: isEdit ? id : '__new_order__',
            volumes: form.volumes,
            site_address: candidateAddress,
            site_latitude: candidateLat,
            site_longitude: candidateLng,
            start_date: form.start_date,
            start_time: form.start_time || truckSchedule.startTime,
            assigned_team_id: form.assigned_team_id,
            status: form.status || 'planning',
            __isUnsaved: true,
        };

        const single = estimateSingleOrderDuration(candidate, { schedule: truckSchedule });
        let teamDay = null;
        if (form.assigned_team_id && form.start_date) {
            const teamOrders = sameDayOrders.filter(o =>
                String(o.assigned_team_id) === String(form.assigned_team_id) &&
                (!isEdit || String(o.id) !== String(id))
            );
            teamDay = evaluateTeamDaySchedule(teamOrders, { candidateOrder: candidate, schedule: truckSchedule });
        }
        return { single, teamDay };
    }, [form.volumes, form.site_mode, form.site_id, form.site_address, form.site_latitude, form.site_longitude, form.start_date, form.start_time, form.assigned_team_id, form.status, sites, sameDayOrders, isEdit, id, truckSchedule]);

    useEffect(() => {
        const load = async () => {
            try {
                const [cRes, sRes, tRes, vRes, aRes, wRes, pRes] = await Promise.all([
                    api.get('/admin/clients'),
                    api.get('/admin/sites/'),
                    api.get('/admin/teams/'),
                    api.get('/admin/vehicles').catch(() => ({ data: [] })),
                    api.get('/activities/?is_active=true').catch(() => ({ data: [] })),
                    api.get('/warehouse/items').catch(() => ({ data: [] })),
                    api.get('/admin/pricing-settings').catch(() => ({ data: null }))
                ])
                setClients(Array.isArray(cRes.data) ? cRes.data : (cRes.data?.items || []))
                const sd = sRes.data
                setSites(Array.isArray(sd) ? sd : (sd?.items || sd?.sites || []))
                setTeams(tRes.data?.teams || tRes.data || [])
                setVehicles(Array.isArray(vRes.data) ? vRes.data : (vRes.data?.items || []))
                
                const acts = aRes.data?.activities || (Array.isArray(aRes.data) ? aRes.data.flatMap(c => c.activities || []) : [])
                setActivities(acts)
                
                setWarehouseItems(Array.isArray(wRes.data) ? wRes.data : (wRes.data?.items || []))
                
                const pSet = pRes?.data;
                if (pSet) setPricingSettings(pSet);

                if (!isEdit) {
                    const today = new Date();
                    const tomorrow = new Date(today);
                    tomorrow.setDate(tomorrow.getDate() + 1);
                    const getStr = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
                    const paramDate = searchParams.get('date');
                    const paramTime = searchParams.get('time');
                    const initialDate = paramDate || today.start_date || getStr(today);
                    
                    setForm(prev => {
                        const hasDraftVolumes = prev.volumes && (prev.volumes.length > 1 || prev.volumes[0].label !== '' || prev.volumes[0].quantity !== '');
                        return {
                            ...prev,
                            start_date: initialDate,
                            start_time: paramTime || prev.start_time || '07:00',
                            deadline_date: prev.deadline_date || initialDate,
                            volumes: !hasDraftVolumes && acts.length === 1 ? [{ label: acts[0].name, quantity: '', unit: 'm²', thickness: '' }] : prev.volumes,
                            prices: pSet ? {
                                base: prev.prices?.base !== 12.5 ? prev.prices.base : pSet.base_price_sqm,
                                extra: prev.prices?.extra !== 1.25 ? prev.prices.extra : pSet.extra_thickness_price_per_cm,
                                foil: prev.prices?.foil !== 1.2 ? prev.prices.foil : pSet.plastic_foil_price_sqm,
                                mesh: prev.prices?.mesh !== 2.5 ? prev.prices.mesh : pSet.metal_mesh_price_sqm,
                                fiber: prev.prices?.fiber
                            } : prev.prices
                        };
                    })

                    // Auto-detect actual location only if we don't already have one in the draft
                    if ("geolocation" in navigator && (!form.site_latitude || form.site_mode !== 'new')) {
                        navigator.geolocation.getCurrentPosition(async (pos) => {
                            const lat = pos.coords.latitude.toFixed(6)
                            const lon = pos.coords.longitude.toFixed(6)
                            setForm(p => ({ ...p, site_latitude: lat, site_longitude: lon }))
                            
                            try {
                                const address = await reverseGeocode(lat, lon)
                                if (address) {
                                    setForm(p => ({ ...p, site_address: address }))
                                }
                            } catch {}
                        }, () => {}, { enableHighAccuracy: true, timeout: 10000 })
                    }
                }
            } catch {}

            if (isEdit) {
                try {
                    const res = await api.get(`/admin/work-orders/${id}`)
                    const wo = res.data
                    setForm(prev => ({
                        ...prev,
                        title: wo.title ?? '',
                        status: wo.status || 'scheduled',
                        access_notes: wo.access_notes ?? '',
                        start_date: wo.start_date ?? '',
                        start_time: wo.start_time || '07:00',
                        deadline_date: wo.deadline_date ?? '',
                        client_mode: wo.client_id ? 'existing' : 'new',
                        client_id: wo.client_id ?? '',
                        client_name: wo.client_name ?? '',
                        client_email: wo.client_email ?? '',
                        client_phone: wo.client_phone ?? '',
                        client_language: (wo.client_language && wo.client_language !== 'ro') ? wo.client_language : 'fr',
                        site_mode: wo.site_id ? 'existing' : 'new',
                        site_id: wo.site_id ?? '',
                        site_address: wo.site_address ?? '',
                        site_latitude: wo.site_latitude ?? '',
                        site_longitude: wo.site_longitude ?? '',
                        site_geofence_radius: wo.site_geofence_radius || 100,
                        assigned_team_id: wo.assigned_team_id ?? '',
                        assigned_vehicle_id: wo.assigned_vehicle_id ?? '',
                        estimated_price: wo.estimated_price ?? '',
                        prices: wo.prices || { base: 12.5, extra: 1.25, foil: 1.2, mesh: 2.5, fiber: 2.0 },
                        volumes: wo.volumes?.length ? wo.volumes : [{ label: 'Montaj sapa', quantity: '', unit: 'm²', thickness: '' }],
                        materials: wo.materials?.length ? wo.materials : [{ name: '', quantity: '', unit: '' }],
                        documents: wo.documents || []
                    }))
                    setExistingPhotos(wo.photos || [])
                    
                    if (wo.estimated_price) {
                        const match = wo.estimated_price.match(/^([\d.,]+)\s*([a-zA-Z]+)?$/)
                        if (match) {
                            setForm(p => ({ ...p, estimated_amount: match[1], estimated_currency: match[2] || 'EUR' }))
                        } else {
                            setForm(p => ({ ...p, estimated_amount: wo.estimated_price, estimated_currency: 'EUR' }))
                        }
                    }

                    setSavedId(wo.id)
                    
                    // Auto-geocode if address exists but no coordinates
                    if (wo.site_address && !wo.site_latitude && !wo.site_longitude) {
                        try {
                            const coords = await geocodeAddress(wo.site_address);
                            if (coords && coords.lat && coords.lon) {
                                setForm(p => ({ ...p, site_latitude: parseFloat(coords.lat).toFixed(6), site_longitude: parseFloat(coords.lon).toFixed(6) }))
                            }
                        } catch {}
                    }
                } catch {}
            }
        }
        load()
    }, [id])

    const addRow = (field, empty) => setForm(p => ({ ...p, [field]: [...p[field], empty] }))
    const removeRow = (field, idx) => setForm(p => ({ ...p, [field]: p[field].filter((_, i) => i !== idx) }))
    const updateRow = (field, idx, key, val) => setForm(p => ({
        ...p,
        [field]: p[field].map((row, i) => i === idx ? { ...row, [key]: val } : row)
    }))

    const handleDetectGPS = () => {
        setDetecting(true)
        if (!navigator.geolocation) {
            showToast(t('work_order_form.gps_not_supported', "La géolocalisation n'est pas supportée par le navigateur."), 'error');
            setDetecting(false);
            return;
        }

        const gpsTimeout = setTimeout(() => {
            setDetecting(false);
            showToast(t('work_order_form.gps_timeout', "Le délai a expiré. Vérifiez si le navigateur a la permission d'accéder à la localisation (GPS)."), 'error');
        }, 8000);

        navigator.geolocation.getCurrentPosition(
            async pos => {
                clearTimeout(gpsTimeout);
                const lat = pos.coords.latitude.toFixed(6)
                const lon = pos.coords.longitude.toFixed(6)
                setForm(p => ({ ...p, site_latitude: lat, site_longitude: lon }))
                // Reverse geocoding — populeaza adresa automat
                try {
                    const address = await reverseGeocode(lat, lon)
                    if (address) {
                        setForm(p => ({ ...p, site_address: address }))
                    }
                } catch {}
                setDetecting(false)
            },
            (err) => {
                clearTimeout(gpsTimeout);
                setDetecting(false);
                showToast(t('work_order_form.gps_error', 'Erreur de détection GPS : ') + err.message + t('work_order_form.gps_error_check', " Veuillez vérifier si vous avez autorisé l'accès à la localisation."), 'error');
            },
            { enableHighAccuracy: true, timeout: 8000 }
        )
    }

    const handlePhotoAdd = (e) => {
        const files = Array.from(e.target.files || [])
        const newPhotos = files.map(f => ({ file: f, preview: URL.createObjectURL(f) }))
        setInstructionPhotos(p => [...p, ...newPhotos])
        e.target.value = ''
    }

    const removePhoto = (idx) => {
        setInstructionPhotos(p => {
            URL.revokeObjectURL(p[idx].preview)
            return p.filter((_, i) => i !== idx)
        })
    }

    const deleteExistingPhoto = (photoId) => {
        useUIStore.getState().openDialog({
            type: 'danger',
            title: t('common.delete', 'Supprimer'),
            message: t('common.confirm_delete', 'Êtes-vous sûr de vouloir supprimer cette photo ?'),
            confirmText: t('common.delete', 'Supprimer'),
            onConfirm: async () => {
                try {
                    await api.delete(`/admin/work-orders/${id}/photos/${photoId}`)
                    setExistingPhotos(p => p.filter(x => x.id !== photoId))
                    showToast(t('common.deleted', 'Photo supprimée'), 'success')
                } catch {
                    showToast(t('common.error', 'Erreur lors de la suppression de la photo'), 'error')
                }
            }
        })
    }

    const buildPayload = () => {
        return {
            title: form.title?.trim() || null,
            status: form.status || 'scheduled',
            is_quote: true,
        access_notes: form.access_notes,
        start_date: form.start_date || null,
        start_time: form.start_time || null,
        deadline_date: form.deadline_date || null,
        client_id: form.client_mode === 'existing' ? form.client_id || null : null,
        client_name: form.client_name,
        client_email: form.client_email,
        client_phone: form.client_phone,
        client_language: form.client_language || 'fr',
        site_id: form.site_mode === 'existing' ? form.site_id || null : null,
        site_address: form.site_mode === 'new' ? form.site_address : null,
        site_latitude: form.site_mode === 'new' ? (form.site_latitude || null) : null,
        site_longitude: form.site_mode === 'new' ? (form.site_longitude || null) : null,
        site_geofence_radius: form.site_mode === 'new' ? (parseInt(form.site_geofence_radius) || 100) : null,
        assigned_team_id: form.assigned_team_id || null,
        assigned_vehicle_id: form.assigned_vehicle_id || null,
        volumes: form.volumes.filter(v => v.label && parseFloat(v.quantity) > 0).map(v => {
            const lblNorm = (v.label || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
            const isPur = /isolation\s*pur/i.test(lblNorm);
            const isEps = /isolation\s*eps/i.test(lblNorm);
            const optSurf = (val, maxS) => {
                const n = parseFloat(val);
                if (isNaN(n) || n <= 0) return null;
                return maxS > 0 ? Math.min(maxS, n) : n;
            };
            const q = parseFloat(v.quantity) || 0;
            if (isPur) {
                const clampedThick = v.thickness !== '' && v.thickness !== null && v.thickness !== undefined
                    ? String(Math.min(20, Math.max(0, parseFloat(v.thickness) || 0)))
                    : v.thickness;
                return {
                    ...v,
                    unit: 'm²',
                    thickness: clampedThick,
                    pur_aspiration_surface: v.pur_aspiration ? optSurf(v.pur_aspiration_surface, q) : null,
                    pur_niveller_surface: v.pur_niveller ? optSurf(v.pur_niveller_surface, q) : null,
                    pur_poncage_surface: v.pur_poncage ? optSurf(v.pur_poncage_surface, q) : null,
                    pur_protection_surface: v.pur_protection ? optSurf(v.pur_protection_surface, q) : null,
                };
            }
            if (isEps) {
                const s = parseFloat(v.quantity) || 0;
                const tVal = parseFloat(v.thickness) || 0;
                const volM3 = s > 0 && tVal > 0 ? Number(((s * tVal) / 100).toFixed(2)) : (parseFloat(v.volume_m3) || 0);
                return { ...v, unit: 'm³', eps_surface: s, volume_m3: volM3 };
            }
            return {
                ...v,
                foil_surface: v.has_foil ? optSurf(v.foil_surface, q) : null,
                mesh_surface: v.has_mesh ? optSurf(v.mesh_surface, q) : null,
                fiber_surface: (v.has_fiber || v.has_duramint) ? optSurf(v.fiber_surface, q) : null,
            };
        }),
        materials: form.materials.filter(m => m.name),
        prices: form.prices,
    }
}

    const uploadInstructionPhotos = async (woId) => {
        for (const p of instructionPhotos) {
            const fd = new FormData()
            fd.append('file', p.file)
            fd.append('photo_type', 'instruction')
            try { await api.post(`/admin/work-orders/${woId}/photos`, fd) } catch {}
        }
    }

    const handleSave = async (andSend = false) => {
        setError(null)
        andSend ? setSending(true) : setSaving(true)
        try {
            let woId = savedId || id
            if (woId) {
                await api.put(`/admin/work-orders/${woId}`, buildPayload())
            } else {
                const res = await api.post('/admin/work-orders', buildPayload())
                if (res.data) {
                    if (!isEdit) {
                        localStorage.removeItem('work_order_draft_new');
                    }
                    setSavedId(res.data.id)
                    woId = res.data.id
                }
            }
            if (instructionPhotos.length) await uploadInstructionPhotos(woId)
            if (andSend) await api.post(`/admin/work-orders/${woId}/send`)
            navigate(location.state?.from || '/admin/work-orders')
        } catch (e) {
            setError(e.response?.data?.detail || t('common.save_error', 'Erreur lors de la sauvegarde.'))
        } finally {
            setSaving(false); setSending(false)
        }
    }
    const handleAcceptSand = (sandKg) => {
        setForm(p => {
            const mats = [...p.materials];
            const existingIndex = mats.findIndex(m => m.name?.toLowerCase().includes('nisip'));
            if (existingIndex >= 0) {
                mats[existingIndex] = { ...mats[existingIndex], quantity: sandKg, unit: 'kg' };
            } else {
                const last = mats[mats.length - 1];
                if (last && !last.name && !last.quantity) {
                    mats[mats.length - 1] = { name: 'Nisip', quantity: sandKg, unit: 'kg' };
                } else {
                    mats.push({ name: 'Nisip', quantity: sandKg, unit: 'kg' });
                }
            }
            return { ...p, materials: mats };
        });
    };

    
    const handleNext = () => {
        setError(null)
        if (currentStep === 1) {
            if (form.client_mode === 'new') {
                if (!form.client_name?.trim()) return setError(t('work_order_form.error_new_client_name', 'Entrez le nom du nouveau client.'))
            } else {
                if (!form.client_id) return setError(t('work_order_form.error_select_client', 'Sélectionnez un client.'))
            }
            if (form.site_mode === 'new') {
                // site_address is optional
            } else {
                if (!form.site_id) return setError(t('work_order_form.error_select_site', 'Sélectionnez un emplacement.'))
            }
        }
        if (currentStep === 2) {
            if (!form.start_date) return setError(t('work_order_form.error_start_date', 'Choisissez la date de début.'))
        }

        if (currentStep < 3) {
            setCurrentStep(s => s + 1)
            window.scrollTo({ top: 0, behavior: 'smooth' })
        }
    }

    const selectedClient = clients.find(c => c.id === form.client_id)
    const selectedSite = sites.find(s => s.id === form.site_id)

    // Calculation variables for render
    let autoNet = 0;
    let autoBase = 0;
    let autoExtra = 0;
    let autoFoil = 0;
    let autoMesh = 0;
    let autoFiber = 0;
    let isAutoRender = false;
    let surfaceForAuto = 0;
    let extraThickForAuto = 0;
    let autoExtraCharge = 0;
    let appliedThresholdLabel = '';

    form.volumes.forEach(vol => {
        const surface = parseFloat(vol.quantity) || 0;
        const labelSafe = (vol.label ?? '').toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
        if (labelSafe.includes('sapa') || labelSafe.includes('chape')) {
            surfaceForAuto += surface;
        }
    });

    form.volumes.forEach(vol => {
        const surface = parseFloat(vol.quantity) || 0;
        const thickness = parseFloat(vol.thickness) || 0;
        const labelSafe = (vol.label ?? '').toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
        if (labelSafe.includes('sapa') || labelSafe.includes('chape')) {
            isAutoRender = true;
            const standardThick = pricingSettings?.standard_thickness_cm ?? 5;
            const extraThickness = Math.max(0, thickness - standardThick);
            extraThickForAuto += extraThickness;
            autoBase += (getPrice(form.prices?.base, surfaceForAuto <= 200 ? pricingSettings?.base_price_sqm : pricingSettings?.base_price_sqm_large, 12.5) * surfaceForAuto);
            const extraPrice = getPrice(form.prices?.extra, surfaceForAuto <= (pricingSettings?.extra_thickness_large_threshold_sqm ?? 200) ? pricingSettings?.extra_thickness_price_per_cm : pricingSettings?.extra_thickness_price_per_cm_large, 1.25);
            autoExtra += extraThickness * extraPrice * surfaceForAuto;
            autoFoil += vol.has_foil ? getPrice(form.prices?.foil, pricingSettings?.plastic_foil_price_sqm, 1.2) * surfaceForAuto : 0;
            autoMesh += vol.has_mesh ? getPrice(form.prices?.mesh, pricingSettings?.metal_mesh_price_sqm, 2.5) * surfaceForAuto : 0;
            
            const fiberPrice = getPrice(form.prices?.fiber, surfaceForAuto <= (pricingSettings?.fiber_large_threshold_sqm ?? 200) ? pricingSettings?.fiber_price_sqm : pricingSettings?.fiber_price_sqm_large, surfaceForAuto <= 200 ? 2.5 : 2.0);
            autoFiber += vol.has_fiber ? fiberPrice * surfaceForAuto : 0;
        }
    });

    if (pricingSettings?.surface_thresholds?.length && surfaceForAuto > 0) {
        const matching = pricingSettings.surface_thresholds.find(t => surfaceForAuto >= t.min_sqm && surfaceForAuto <= t.max_sqm);
        if (matching) {
            autoExtraCharge = parseFloat(matching.extra_charge) || 0;
            appliedThresholdLabel = t('work_order_form.extra_charge_surface', 'Taxe supplémentaire surface ({{min}}-{{max}}m²)', { min: matching.min_sqm, max: matching.max_sqm });
        }
    }

    autoNet = autoBase + autoExtra + autoFoil + autoMesh + autoFiber + autoExtraCharge;
    let autoVat = 0;
    let totalGross = autoNet;
    const clientForRender = clients.find(c => c.id === form.client_id);
    if (isAutoRender && clientForRender?.client_type === 'fizica') {
        autoVat = autoNet * 0.21;
        totalGross = autoNet + autoVat;
    }

    return (
        <div className="p-4 sm:p-6 lg:p-8 space-y-6 max-w-5xl">
            {/* Header */}
            <div className="flex items-center justify-between gap-3 mb-4 flex-wrap sm:flex-nowrap w-full max-w-6xl xl:max-w-7xl">
                <div className="flex items-center gap-3 min-w-0">
                    <button
                        onClick={() => navigate(location.state?.from || '/admin/work-orders')}
                        className="w-9 h-9 flex items-center justify-center rounded-full hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors shrink-0"
                    >
                        <ChevronLeft className="w-5 h-5 text-slate-500" />
                    </button>
                    <div className="w-9 h-9 bg-blue-600 rounded-xl flex items-center justify-center shadow shadow-blue-500/30 shrink-0">
                        <ClipboardList className="w-5 h-5 text-white" />
                    </div>
                    <div className="flex-1 min-w-0">
                        <div className="flex items-baseline gap-3 flex-wrap">
                            <h1 className="text-lg font-black text-slate-900 dark:text-white leading-tight whitespace-nowrap">
                                {isEdit ? t('work_order_form.title_edit', 'Modifier la Commande') : t('work_order_form.title_new', 'Nouvelle Commande')}
                            </h1>
                            <p className="text-sm text-slate-400 truncate hidden md:block">
                                {isEdit ? t('work_order_form.subtitle_edit', 'Modifier les détails de la commande') : t('work_order_form.subtitle_new', 'Créer une nouvelle commande')}
                            </p>
                        </div>
                    </div>
                </div>

                <div className="flex items-center gap-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 p-1 rounded-full shadow-sm shrink-0">
                    <span className="text-xs font-bold text-slate-500 uppercase tracking-wider pl-3 hidden sm:inline-block">{t('common.status', 'Statut :')}</span>
                    <select value={form.status || 'scheduled'} onChange={e => setForm(p => ({ ...p, status: e.target.value }))} 
                        className="bg-slate-50 dark:bg-slate-800 border-none text-sm font-bold text-slate-800 dark:text-white rounded-full focus:ring-0 cursor-pointer h-9 px-3 outline-none hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors">
                        <option value="draft">{t('work_order_form.status_draft', 'Brouillon')}</option>
                        <option value="scheduled">{t('work_order_form.status_scheduled', 'Planifiée')}</option>
                        <option value="in_progress">{t('work_order_form.status_in_progress', 'En Cours')}</option>
                        <option value="completed">{t('work_order_form.status_completed', 'Terminée (Fermée)')}</option>
                        <option value="cancelled">{t('work_order_form.status_cancelled', 'Annulée')}</option>
                    </select>
                </div>
            </div>

            {error && (
                <div className="p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 text-red-600 dark:text-red-400 rounded-2xl text-sm font-semibold mb-4 w-full max-w-6xl xl:max-w-7xl">
                    {error}
                </div>
            )}


            <div className="w-full max-w-6xl xl:max-w-7xl">

                <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-5 animate-in fade-in slide-in-from-bottom-4 duration-500">
                    <Section icon={FileText} title={t('work_order_form.general_details', 'Détails Généraux')} zIndex={80}>
                        <div className="space-y-0">

                            {/* ===== COMPACT INLINE VIEW / EDIT ===== */}
                            {isEdit && !showFullClient && !showFullSite ? (
                                /* VIEW MODE — two tight rows, click to edit */
                                <div className="space-y-1">
                                    {/* Row 1 — Client */}
                                    <div
                                        onClick={() => setShowFullClient(true)}
                                        className="flex items-center gap-3 px-3 py-2.5 rounded-xl hover:bg-slate-50 dark:hover:bg-slate-800/50 cursor-pointer group transition-colors"
                                    >
                                        <div className="w-8 h-8 rounded-full bg-blue-100 dark:bg-blue-900/30 flex items-center justify-center shrink-0">
                                            <span className="text-blue-600 dark:text-blue-400 font-bold text-sm">{form.client_name ? form.client_name.charAt(0).toUpperCase() : '?'}</span>
                                        </div>
                                        <div className="flex items-center gap-3 flex-wrap flex-1 min-w-0">
                                            <span className="font-semibold text-sm text-slate-800 dark:text-slate-200">{form.client_name || <span className="text-slate-400 italic">— client —</span>}</span>
                                            {form.client_phone && <span className="text-xs text-slate-500">{form.client_phone}</span>}
                                            {form.client_email && <span className="text-xs text-slate-500">{form.client_email}</span>}
                                            {form.client_language && <span className="text-xs bg-slate-100 dark:bg-slate-700 px-2 py-0.5 rounded-full">{form.client_language === 'fr' ? '' : form.client_language === 'en' ? '' : form.client_language === 'nl' ? '' : form.client_language === 'de' ? '' : form.client_language === 'ru' ? '' : ''} {form.client_language?.toUpperCase()}</span>}
                                        </div>
                                        <span className="text-xs text-slate-300 group-hover:text-blue-500 transition-colors shrink-0 flex items-center gap-1"><Edit2 className="w-3 h-3" /> {t('common.edit', 'Modifier')}</span>
                                    </div>

                                    {/* Divider */}
                                    <div className="h-px bg-slate-100 dark:bg-slate-800 mx-3" />

                                    {/* Row 2 — Location */}
                                    <div
                                        onClick={() => setShowFullSite(true)}
                                        className="flex items-center gap-3 px-3 py-2.5 rounded-xl hover:bg-slate-50 dark:hover:bg-slate-800/50 cursor-pointer group transition-colors"
                                    >
                                        <MapPin className="w-5 h-5 text-emerald-500 shrink-0" />
                                        <div className="flex items-center gap-2 flex-1 min-w-0">
                                            {form.site_mode === 'existing' && selectedSite ? (
                                                <span className="text-sm text-slate-700 dark:text-slate-300 truncate">{selectedSite.address}</span>
                                            ) : form.site_address ? (
                                                <span className="text-sm text-slate-700 dark:text-slate-300 truncate">{form.site_address}</span>
                                            ) : (
                                                <span className="text-sm text-slate-400 italic">— {t('work_order_form.no_location', 'adresse non définie')} —</span>
                                            )}
                                            {(form.site_latitude && form.site_longitude) && (
                                                <span className="text-xs text-slate-400 shrink-0">{parseFloat(form.site_latitude).toFixed(4)}, {parseFloat(form.site_longitude).toFixed(4)}</span>
                                            )}
                                        </div>
                                        <span className="text-xs text-slate-300 group-hover:text-emerald-500 transition-colors shrink-0 flex items-center gap-1"><Edit2 className="w-3 h-3" /> {t('common.edit', 'Modifier')}</span>
                                    </div>
                                </div>
                            ) : (
                                /* EDIT MODE — compact inline fields */
                                <div className="space-y-3 p-1">

                                    {/* === CLIENT EDIT === */}
                                    <div className="space-y-2">
                                        {/* Toggle row */}
                                        <div className="flex items-center gap-2 flex-wrap">
                                            <User className="w-4 h-4 text-blue-500 shrink-0" />
                                            <div className="flex gap-0.5 bg-slate-100 dark:bg-slate-800 p-0.5 rounded-full">
                                                {[['existing', t('common.existing', 'Existant')], ['new', t('common.new', 'Nouveau')]].map(([m, label]) => (
                                                    <button key={m} type="button" onClick={() => set('client_mode', m)}
                                                        className={`px-3 h-6 rounded-full text-xs font-bold transition-all ${form.client_mode === m ? 'bg-white dark:bg-slate-700 shadow-sm text-blue-600 dark:text-blue-400' : 'text-slate-500 hover:text-slate-700'}`}>
                                                        {label}
                                                    </button>
                                                ))}
                                            </div>
                                            {form.client_mode === 'new' && (
                                                <div className="flex gap-0.5 bg-slate-100 dark:bg-slate-800 p-0.5 rounded-full">
                                                    {[['fizica', t('work_order_form.company_type_physical', 'Particulier')], ['juridica', t('work_order_form.company_type_juridical', 'Entreprise')]].map(([m, label]) => (
                                                        <button key={m} type="button" onClick={() => set('client_type', m)}
                                                            className={`px-3 h-6 rounded-full text-xs font-bold transition-all ${form.client_type === m ? 'bg-white dark:bg-slate-700 shadow-sm text-blue-600 dark:text-blue-400' : 'text-slate-500 hover:text-slate-700'}`}>
                                                            {label}
                                                        </button>
                                                    ))}
                                                </div>
                                            )}
                                            {isEdit && (
                                                <button type="button" onClick={() => { setShowFullClient(false); setShowFullSite(false); }}
                                                    className="ml-auto flex items-center gap-1 text-xs text-slate-400 hover:text-slate-600 dark:hover:text-slate-300 transition-colors">
                                                    <X className="w-3.5 h-3.5" /> {t('common.cancel', 'Fermer')}
                                                </button>
                                            )}
                                        </div>

                                        {/* Fields row */}
                                        {form.client_mode === 'existing' ? (
                                            <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 items-end">
                                                <div className="sm:col-span-3">
                                                    <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block mb-1">{t('work_order_form.select_client', 'Client')}</label>
                                                    <select value={form.client_id} onChange={e => {
                                                        const cl = clients.find(c => c.id === e.target.value)
                                                        setForm(p => ({
                                                            ...p,
                                                            client_id: e.target.value,
                                                            client_name: cl?.name ?? '',
                                                            client_email: cl?.email ?? '',
                                                            client_phone: cl?.phone ?? '',
                                                            client_language: (cl?.preferred_language && cl.preferred_language !== 'ro') ? cl.preferred_language : 'fr',
                                                        }))
                                                    }} className={SELECT}>
                                                        <option value="">— {t('work_order_form.select_client', 'Choisir client')} —</option>
                                                        {clients.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                                                    </select>
                                                </div>
                                                <div>
                                                    <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block mb-1">{t('work_order_form.language', 'Langue')}</label>
                                                    <select value={form.client_language} onChange={e => set('client_language', e.target.value)} className={SELECT}>
                                                        <option value="ro">RO</option>
                                                        <option value="en">EN</option>
                                                        <option value="fr">FR</option>
                                                        <option value="de">DE</option>
                                                        <option value="nl">NL</option>
                                                        <option value="ru">RU</option>
                                                    </select>
                                                </div>
                                                {selectedClient && (
                                                    <div className="sm:col-span-4 flex gap-4 text-xs text-slate-500 px-1">
                                                        {selectedClient.phone && <span>{selectedClient.phone}</span>}
                                                        {selectedClient.email && <span>{selectedClient.email}</span>}
                                                    </div>
                                                )}
                                            </div>
                                        ) : (
                                            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 items-end">
                                                <div className="sm:col-span-2">
                                                    <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block mb-1">{t('work_order_form.full_name', 'Nom')} *</label>
                                                    <input type="text" value={form.client_name} onChange={e => set('client_name', e.target.value)} className={INPUT} placeholder="Popescu Ion" />
                                                </div>
                                                <div>
                                                    <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block mb-1">{t('common.phone', 'Tél')}</label>
                                                    <input type="text" value={form.client_phone} onChange={e => set('client_phone', e.target.value)} className={INPUT} />
                                                </div>
                                                <div>
                                                    <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block mb-1">{t('common.email', 'Email')}</label>
                                                    <input type="email" value={form.client_email} onChange={e => set('client_email', e.target.value)} className={INPUT} />
                                                </div>
                                                <div>
                                                    <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block mb-1">{t('work_order_form.language', 'Langue')}</label>
                                                    <select value={form.client_language} onChange={e => set('client_language', e.target.value)} className={SELECT}>
                                                        <option value="ro">RO</option>
                                                        <option value="en">EN</option>
                                                        <option value="fr">FR</option>
                                                        <option value="de">DE</option>
                                                        <option value="nl">NL</option>
                                                        <option value="ru">RU</option>
                                                    </select>
                                                </div>
                                            </div>
                                        )}
                                    </div>

                                    {/* === LOCATION EDIT === */}
                                    <div className="border-t border-slate-100 dark:border-slate-800 pt-3">
                                        <div className="flex items-center gap-2 mb-2">
                                            <MapPin className="w-4 h-4 text-emerald-500 shrink-0" />
                                            <span className="text-xs font-bold text-slate-500 uppercase tracking-wider">{t('work_order_form.site_location', 'Lieu du Chantier')}</span>
                                            <div className="flex gap-0.5 bg-slate-100 dark:bg-slate-800 p-0.5 rounded-full ml-2">
                                                {[['existing', t('common.existing', 'Sauvegardé')], ['new', t('common.new', 'Nouvelle adresse')]].map(([m, label]) => (
                                                    <button key={m} type="button" onClick={() => set('site_mode', m)}
                                                        className={`px-3 h-6 rounded-full text-xs font-bold transition-all ${form.site_mode === m ? 'bg-white dark:bg-slate-700 shadow-sm text-emerald-600 dark:text-emerald-400' : 'text-slate-500 hover:text-slate-700'}`}>
                                                        {label}
                                                    </button>
                                                ))}
                                            </div>
                                        </div>

                                        {form.site_mode === 'existing' ? (
                                            <select value={form.site_id} onChange={e => set('site_id', e.target.value)} className={SELECT}>
                                                <option value="">— {t('work_order_form.select_location', 'Choisir chantier')} —</option>
                                                {sites.map(s => <option key={s.id} value={s.id}>{s.address}</option>)}
                                            </select>
                                        ) : (
                                            <div className="space-y-2">
                                                <AddressAutocomplete
                                                    value={form.site_address}
                                                    onChange={(val, lat, lon) => setForm(p => ({
                                                        ...p,
                                                        site_address: val,
                                                        site_latitude: lat !== undefined ? lat : (val !== p.site_address ? '' : p.site_latitude),
                                                        site_longitude: lon !== undefined ? lon : (val !== p.site_address ? '' : p.site_longitude),
                                                    }))}
                                                    onSelect={({ address, lat, lon }) => setForm(p => ({ ...p, site_address: address, site_latitude: lat, site_longitude: lon }))}
                                                    placeholder={t('work_order_form.address_placeholder', 'Chercher une adresse...')}
                                                    className={INPUT}
                                                />
                                                {form.site_latitude && form.site_longitude && (
                                                    <div className="flex items-center gap-2 text-xs text-slate-400 px-1">
                                                        <MapPin className="w-3 h-3 text-emerald-500" />
                                                        <span>{parseFloat(form.site_latitude).toFixed(5)}, {parseFloat(form.site_longitude).toFixed(5)}</span>
                                                        <button type="button" onClick={handleDetectGPS} disabled={detecting}
                                                            className="ml-auto flex items-center gap-1 px-2 h-6 bg-blue-50 hover:bg-blue-100 text-blue-600 rounded-full text-xs font-bold transition-colors disabled:opacity-60">
                                                            {detecting ? <Loader2 className="w-3 h-3 animate-spin" /> : <MapPin className="w-3 h-3" />}
                                                            {detecting ? t('work_order_form.detecting', 'Détection...') : t('work_order_form.detect_auto', 'GPS auto')}
                                                        </button>
                                                    </div>
                                                )}
                                                {!form.site_latitude && (
                                                    <button type="button" onClick={handleDetectGPS} disabled={detecting}
                                                        className="flex items-center gap-1 px-3 h-7 bg-blue-50 hover:bg-blue-100 text-blue-600 rounded-full text-xs font-bold transition-colors disabled:opacity-60">
                                                        {detecting ? <Loader2 className="w-3 h-3 animate-spin" /> : <MapPin className="w-3 h-3" />}
                                                        {detecting ? t('work_order_form.detecting', 'Détection...') : t('work_order_form.detect_auto', 'Détecter GPS auto')}
                                                    </button>
                                                )}
                                            </div>
                                        )}
                                    </div>

                                </div>
                            )}

                        </div>
                    </Section>

            {/* 4. Planificare + Echipa */}
            <Section icon={Calendar} title={t('work_order_form.planning_and_team', 'Planification & Équipe')} zIndex={50}>
                <div className="flex flex-col xl:flex-row gap-6 md:gap-8">
                    <div className="space-y-4">
                        <div className="flex items-center gap-2 mb-2"><Clock className="w-4 h-4 text-orange-500" /><h3 className="text-sm font-bold text-slate-700 dark:text-slate-300">{t('work_order_form.planning', 'Planification')}</h3></div>
                        <div className="grid grid-cols-2 gap-2 items-end">
                            <Field label={t('work_order_form.start_date', 'Date de Début')} required>
                        <input type="date" value={form.start_date}
                            onChange={e => set('start_date', e.target.value)}
                            className={INPUT} />
                    </Field>
                    <Field label={t('work_order_form.start_time', 'Heure de Début')}>
                        <input type="time" value={form.start_time}
                            onChange={e => set('start_time', e.target.value)}
                            className={INPUT} />
                    </Field>
                        </div>
                        <div className="mt-3">
                            <label className={`flex items-center gap-3 cursor-pointer p-2.5 rounded-xl border transition-colors ${form.send_notification ? 'bg-blue-50 border-blue-200 dark:bg-blue-900/20 dark:border-blue-800/50' : 'bg-slate-50 border-transparent hover:border-slate-200 dark:bg-slate-800/50 dark:hover:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'}`}>
                                <input 
                                    type="checkbox" 
                                    checked={form.send_notification || false}
                                    onChange={e => set('send_notification', e.target.checked)}
                                    className="w-4 h-4 rounded text-blue-600 focus:ring-blue-500 border-slate-300 dark:border-slate-600 dark:bg-slate-700 cursor-pointer" 
                                />
                                <div className="flex flex-col">
                                    <span className={`text-sm font-semibold leading-tight ${form.send_notification ? 'text-blue-900 dark:text-blue-100' : 'text-slate-700 dark:text-slate-300'}`}>{t('planning.send_notification', 'Envoyer une notification au client')}</span>
                                    <span className={`text-[10px] leading-tight mt-0.5 ${form.send_notification ? 'text-blue-700 dark:text-blue-300' : 'text-slate-500 dark:text-slate-400'}`}>{t('planning.notification_desc', 'Email et WhatsApp avec les détails du rendez-vous')}</span>
                                </div>
                            </label>
                        </div>
                    </div>
                    <div className="md:hidden h-px w-full bg-slate-100 dark:bg-slate-800 my-2"></div>
                    <div className="space-y-4">
                        <div className="flex items-center gap-2 mb-2"><Users className="w-4 h-4 text-blue-500" /><h3 className="text-sm font-bold text-slate-700 dark:text-slate-300">{t('work_order_form.team_vehicle', 'Équipe et Véhicule')}</h3></div>
                        <div className="grid grid-cols-2 gap-2 items-end">
                            <Field label={t('work_order_form.team_leader', "Chef d'équipe / Responsable")}>
                        <SearchableSelect
                            value={form.assigned_team_id}
                            onChange={teamId => {
                                set('assigned_team_id', teamId);
                                if (teamId) {
                                    const selectedTeam = teams.find(t => t.id === teamId);
                                    if (selectedTeam && selectedTeam.team_leader_id) {
                                        const autoVehicle = vehicles.find(v => v.user_ids?.includes(selectedTeam.team_leader_id));
                                        if (autoVehicle) {
                                            set('assigned_vehicle_id', autoVehicle.id);
                                        }
                                    }
                                } else {
                                    set('assigned_vehicle_id', '');
                                }
                            }}
                            options={teams.map(team => ({
                                value: team.id,
                                label: team.team_leader_name && team.team_leader_name !== 'N/A' ? team.team_leader_name : team.name,
                                subLabel: team.team_leader_name && team.team_leader_name !== 'N/A' && team.name !== team.team_leader_name ? `${t('common.team', 'Équipe')}: ${team.name}` : undefined
                            }))}
                            placeholder={`— ${t('work_order_form.no_assignment', 'Sans affectation')} —`}
                        />
                    </Field>
                    <Field label={t('work_order_form.vehicle_truck', 'Véhicule / Camion')}>
                        <SearchableSelect
                            value={form.assigned_vehicle_id}
                            onChange={val => set('assigned_vehicle_id', val)}
                            options={vehicles.map(v => ({
                                value: v.id,
                                label: `${v.plate_number || t('work_order_form.no_plate', 'Sans immat.')} ${v.brand ? `— ${v.brand}` : ''}`,
                                subLabel: v.name
                            }))}
                            placeholder={`— ${t('work_order_form.no_vehicle', 'Sans véhicule')} —`}
                        />
                    </Field>
                        </div>
                    </div>
                </div>

                {/* Live Calibrated Duration & Configurable Truck Operating Window */}
                {liveDurationAnalysis.single.workMinutes > 0 && (() => {
                    const { single, teamDay } = liveDurationAnalysis;
                    const isOver = Boolean(teamDay ? teamDay.exceedsLegalWindow : single.exceedsLegalWindow);
                    const selectedTeamObj = form.assigned_team_id ? teams.find(tm => String(tm.id) === String(form.assigned_team_id)) : null;
                    const teamLabel = selectedTeamObj?.team_leader_name && selectedTeamObj.team_leader_name !== 'N/A'
                        ? selectedTeamObj.team_leader_name
                        : (selectedTeamObj?.name || '');
                    return (
                        <div className={`mt-4 rounded-2xl border p-4 transition-colors ${
                            isOver
                                ? 'bg-rose-50/90 dark:bg-rose-950/30 border-rose-300 dark:border-rose-700/70'
                                : 'bg-slate-50/90 dark:bg-slate-800/60 border-slate-200/90 dark:border-slate-700/80'
                        }`}>
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex items-center gap-2 min-w-0">
                                    {isOver ? (
                                        <AlertTriangle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
                                    ) : (
                                        <Clock className="w-4 h-4 text-[color:var(--tenant-bg,#2563eb)] shrink-0" />
                                    )}
                                    <span className={`text-[13px] font-extrabold ${isOver ? 'text-rose-900 dark:text-rose-200' : 'text-slate-900 dark:text-white'}`}>
                                        {t('planning.est_duration_card_title', 'Durée estimée (travail + trajet)')}
                                    </span>
                                    {single.isTeamCalibrated && (
                                        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25 whitespace-nowrap">
                                            {t('planning.est_team_gps_badge', 'Calibré GPS équipe')}
                                        </span>
                                    )}
                                </div>
                                <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[12px] font-black tabular-nums whitespace-nowrap ${
                                    isOver
                                        ? 'bg-rose-600 text-white'
                                        : 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white border border-slate-200 dark:border-slate-700'
                                }`}>
                                    ~{single.formattedTotal}
                                </span>
                            </div>

                            <div className="grid grid-cols-3 gap-2 mt-3 text-[12px] tabular-nums">
                                <div className="rounded-xl bg-white/90 dark:bg-slate-900/70 border border-slate-200/70 dark:border-slate-700/60 px-3 py-2">
                                    <div className="text-[10.5px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                                        {t('planning.est_work_label', 'Travail')}
                                    </div>
                                    <div className="font-extrabold text-slate-900 dark:text-white mt-0.5">
                                        {single.formattedWork}
                                    </div>
                                    <div className="text-[10.5px] text-slate-500 dark:text-slate-400">
                                        {single.surfaceM2} m² · {single.avgThicknessCm} cm{single.teamSqmPerHour ? ` · ${single.teamSqmPerHour} m²/h` : ''}
                                    </div>
                                </div>
                                <div className="rounded-xl bg-white/90 dark:bg-slate-900/70 border border-slate-200/70 dark:border-slate-700/60 px-3 py-2">
                                    <div className="text-[10.5px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                                        {t('planning.est_drive_label', 'Trajet')}
                                    </div>
                                    <div className="font-extrabold text-slate-900 dark:text-white mt-0.5">
                                        {single.driveMinutes > 0 ? single.formattedDrive : '—'}
                                    </div>
                                    <div className="text-[10.5px] text-slate-500 dark:text-slate-400">
                                        {single.roundTripKm > 0
                                            ? `${single.roundTripKm} km · ${t(`planning.road_${single.roadProfile || 'village'}`, single.roadProfile === 'city' ? 'Ville' : single.roadProfile === 'highway_city' ? 'Autoroute + Ville' : single.roadProfile === 'highway_village' ? 'Autoroute' : 'Régional / Village')}`
                                            : t('planning.est_add_address_km', 'Saisir adresse')}
                                    </div>
                                </div>
                                <div className="rounded-xl bg-white/90 dark:bg-slate-900/70 border border-slate-200/70 dark:border-slate-700/60 px-3 py-2">
                                    <div className="text-[10.5px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                                        {t('planning.est_window_label', 'Plage camions')}
                                    </div>
                                    <div className={`font-extrabold mt-0.5 ${isOver ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-600 dark:text-emerald-400'}`}>
                                        {single.startTime} – {single.endTime}
                                    </div>
                                    <div className="text-[10.5px] text-slate-500 dark:text-slate-400">
                                        {teamDay ? `→ ~${teamDay.estimatedEndClock}` : `${single.formattedMaxWindow} max`}
                                    </div>
                                </div>
                            </div>

                            {teamDay && (
                                <div className="mt-3 pt-3 border-t border-slate-200/80 dark:border-slate-700/70 space-y-2">
                                    <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] tabular-nums">
                                        <span className={`font-bold ${isOver ? 'text-rose-900 dark:text-rose-200' : 'text-slate-700 dark:text-slate-200'}`}>
                                            {t('planning.est_team_day', 'Journée équipe')}{teamLabel ? ` (${teamLabel})` : ''} · {teamDay.jobCount} {teamDay.jobCount === 1 ? t('planning.job_singular', 'chantier') : t('planning.job_plural', 'chantiers')}
                                        </span>
                                        <span className={`font-black ${isOver ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-700 dark:text-emerald-400'}`}>
                                            {teamDay.formattedTotal} / {teamDay.formattedMaxWindow} · {teamDay.startTime} → ~{teamDay.estimatedEndClock}
                                        </span>
                                    </div>
                                    <div className="w-full h-2 rounded-full bg-slate-200/90 dark:bg-slate-700 overflow-hidden">
                                        <div
                                            className={`h-full rounded-full transition-all duration-300 ${isOver ? 'bg-rose-600' : teamDay.fillPercent >= 85 ? 'bg-amber-500' : 'bg-emerald-500'}`}
                                            style={{ width: `${teamDay.fillPercent}%` }}
                                        />
                                    </div>
                                    {isOver && (
                                        <p className="text-[12px] font-bold text-rose-700 dark:text-rose-300 leading-snug">
                                            ⚠️ {t('planning.legal_window_exceeded_title_dyn', 'Dépassement horaire camions')} ({teamDay.windowLabel}) : +{teamDay.formattedOvertime} {t('planning.legal_window_exceeded_advice_dyn', 'au-delà de')} {teamDay.endTime}. {t('planning.legal_window_exceeded_hint', 'Envisagez une autre équipe ou une autre date.')}
                                        </p>
                                    )}
                                </div>
                            )}
                        </div>
                    );
                })()}
            </Section>

            {/* 5. Volume + Materiale */}
            <Section icon={FileText} title={t('work_order_form.volumes_works', 'Quantités Estimées')} zIndex={30}>
                {/* Volumes */}
                <div className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-bold text-slate-600 dark:text-slate-400 uppercase tracking-wider">{t('work_order_form.volumes_works', 'Travaux / Volumes')}</span>
                        <div className="flex flex-wrap items-center gap-1.5">
                            <button type="button" onClick={() => addRow('volumes', { label: 'Chape', quantity: '', unit: 'm²', thickness: '', has_foil: false, has_mesh: false, has_fiber: false, has_duramint: true })}
                                className="flex items-center gap-1 px-3 h-7 rounded-full text-xs font-bold bg-blue-50 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400 hover:bg-blue-100 transition-colors cursor-pointer">
                                <Plus className="w-3 h-3" /> {t('common.add', 'Ajouter')}
                            </button>
                            <button type="button" onClick={() => {
                                const newRow = { label: 'Isolation PUR', quantity: '', unit: 'm²', thickness: '10', pur_aspiration: false, pur_niveller: false, pur_poncage: false, pur_protection: false, pur_aspiration_surface: '', pur_niveller_surface: '', pur_poncage_surface: '', pur_protection_surface: '' };
                                setForm(p => {
                                    const isSingleUntouchedEmpty = p.volumes.length === 1 && !(parseFloat(p.volumes[0]?.quantity) > 0);
                                    return { ...p, volumes: isSingleUntouchedEmpty ? [newRow] : [...p.volumes, newRow] };
                                });
                            }}
                                className="flex items-center gap-1 px-3 h-7 rounded-full text-xs font-bold bg-[color-mix(in_srgb,var(--tenant-accent)_12%,transparent)] text-[var(--tenant-accent)] hover:bg-[color-mix(in_srgb,var(--tenant-accent)_20%,transparent)] transition-colors cursor-pointer">
                                <Plus className="w-3 h-3" /> Isolation PUR
                            </button>
                            <button type="button" onClick={() => {
                                const newRow = { label: 'Isolation EPS', quantity: '', unit: 'm³', thickness: '8', eps_surface: '', volume_m3: '' };
                                setForm(p => {
                                    const isSingleUntouchedEmpty = p.volumes.length === 1 && !(parseFloat(p.volumes[0]?.quantity) > 0);
                                    return { ...p, volumes: isSingleUntouchedEmpty ? [newRow] : [...p.volumes, newRow] };
                                });
                            }}
                                className="flex items-center gap-1 px-3 h-7 rounded-full text-xs font-bold bg-[color-mix(in_srgb,var(--tenant-accent)_12%,transparent)] text-[var(--tenant-accent)] hover:bg-[color-mix(in_srgb,var(--tenant-accent)_20%,transparent)] transition-colors cursor-pointer">
                                <Plus className="w-3 h-3" /> Isolation EPS
                            </button>
                        </div>
                    </div>
                    {form.volumes.map((vol, i) => {
                        const lblNorm = (vol.label || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
                        const isPurRow = /isolation\s*pur/i.test(lblNorm);
                        const isEpsRow = /isolation\s*eps/i.test(lblNorm);
                        const isChapeRow = !isPurRow && !isEpsRow && (/sapa|chape/i.test(lblNorm));
                        const surface = parseFloat(vol.quantity) || 0;
                        const thickness = parseFloat(vol.thickness) || 0;
                        const sandKg = isChapeRow ? surface * thickness * 16 : 0;
                        const epsM3 = isEpsRow && surface > 0 && thickness > 0 ? ((surface * thickness) / 100).toFixed(2) : null;
                        const activityOptions = [
                            ...['Chape', 'Isolation PUR', 'Isolation EPS']
                                .filter(std => !activities.some(a => a.name?.toLowerCase() === std.toLowerCase()))
                                .map(std => ({ value: std, label: std })),
                            ...activities.map(act => ({ value: act.name, label: act.name }))
                        ];
                        
                        return (
                        <div key={i} className="flex flex-col gap-2 p-3 bg-slate-50 dark:bg-slate-800/50 rounded-xl border border-slate-100 dark:border-slate-800">
                            <div className="flex flex-wrap sm:flex-nowrap gap-2 items-center">
                                <SearchableSelect 
                                    value={vol.label} 
                                    onChange={val => {
                                        updateRow('volumes', i, 'label', val);
                                        const nextNorm = (val || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
                                        if (/isolation\s*eps/i.test(nextNorm)) updateRow('volumes', i, 'unit', 'm³');
                                        else if (/isolation\s*pur/i.test(nextNorm)) updateRow('volumes', i, 'unit', 'm²');
                                    }}
                                    options={activityOptions}
                                    placeholder={t('work_order_form.select_activity', "Choisir l'activité...")}
                                    className="flex-1 min-w-[150px]"
                                />
                                <div className="flex flex-wrap sm:flex-nowrap gap-2 w-full sm:w-auto">
                                    <div className="flex gap-2 flex-1 sm:flex-none">
                                        <input value={vol.quantity} onChange={e => {
                                            const val = e.target.value;
                                            updateRow('volumes', i, 'quantity', val);
                                            if (isEpsRow) {
                                                updateRow('volumes', i, 'eps_surface', val);
                                                const sVal = parseFloat(val) || 0;
                                                const tVal = parseFloat(vol.thickness) || 0;
                                                updateRow('volumes', i, 'volume_m3', sVal > 0 && tVal > 0 ? Number(((sVal * tVal) / 100).toFixed(2)) : '');
                                            }
                                        }}
                                            placeholder={isPurRow || isEpsRow ? 'm²' : t('common.quantity_short', 'Qté.')} type="number" min="0"
                                            className="w-full sm:w-20 px-3 h-10 text-sm rounded-full border border-slate-200 dark:border-slate-700 focus:ring-2 focus:ring-blue-500 bg-white dark:bg-slate-900 dark:text-white outline-none shadow-sm" />
                                        <select value={vol.unit} onChange={e => updateRow('volumes', i, 'unit', e.target.value)}
                                            className="w-20 px-2 h-10 text-sm rounded-full border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 dark:text-white outline-none shadow-sm shrink-0">
                                            {VOLUME_UNITS.map(u => <option key={u} value={u}>{u}</option>)}
                                        </select>
                                    </div>
                                    <div className="flex gap-2 w-full sm:w-auto">
                                        <input value={vol.thickness} onChange={e => {
                                            let val = e.target.value;
                                            if (isPurRow && val !== '' && parseFloat(val) > 20) val = '20';
                                            updateRow('volumes', i, 'thickness', val);
                                            if (isEpsRow) {
                                                const sVal = parseFloat(vol.quantity) || 0;
                                                const tVal = parseFloat(val) || 0;
                                                updateRow('volumes', i, 'volume_m3', sVal > 0 && tVal > 0 ? Number(((sVal * tVal) / 100).toFixed(2)) : '');
                                            }
                                        }}
                                            placeholder={isPurRow ? 'cm (max 20)' : t('dashboard.quick_create.thickness', 'Épaisseur (cm)')} type="number" step="any" min="0" max={isPurRow ? 20 : undefined}
                                            className="flex-1 sm:w-32 px-3 h-10 text-sm rounded-full border border-slate-200 dark:border-slate-700 focus:ring-2 focus:ring-blue-500 bg-white dark:bg-slate-900 dark:text-white outline-none shadow-sm" />
                                        
                                        {form.volumes.length > 1 && (
                                            <button type="button" onClick={() => removeRow('volumes', i)}
                                                className="w-10 h-10 flex items-center justify-center rounded-full hover:bg-red-50 dark:hover:bg-red-900/30 text-slate-400 hover:text-red-500 transition-colors shrink-0">
                                                <Trash2 className="w-4 h-4" />
                                            </button>
                                        )}
                                    </div>
                                </div>
                            </div>
                            {isChapeRow && (
                                <div className="flex flex-wrap gap-3 mt-2 px-1">
                                    {[
                                        { key: 'has_foil',     surfKey: 'foil_surface',  label: t('dashboard.quick_create.include_foil', 'Inclure film plastique (1,2 EUR/m²)') },
                                        { key: 'has_mesh',     surfKey: 'mesh_surface',  label: t('dashboard.quick_create.include_mesh', 'Inclure treillis métallique (2,50 EUR/m²)') },
                                        { key: 'has_fiber',    surfKey: 'fiber_surface', label: t('dashboard.quick_create.include_fiber', 'Inclure Fibres') },
                                        { key: 'has_duramint', surfKey: 'fiber_surface', label: t('dashboard.quick_create.include_duramint', 'Include Duramint') },
                                    ].map(({ key, surfKey, label }) => {
                                        const checked = !!vol[key];
                                        const maxS = parseFloat(vol.quantity) || 0;
                                        const showSurfInput = checked && !(key === 'has_duramint' && vol.has_fiber);
                                        return (
                                            <div key={key} className="inline-flex items-center gap-2">
                                                <label className="flex items-center gap-2 text-xs font-medium text-slate-600 dark:text-zinc-300 cursor-pointer">
                                                    <input
                                                        type="checkbox"
                                                        checked={checked}
                                                        onChange={e => {
                                                            const next = e.target.checked;
                                                            updateRow('volumes', i, key, next);
                                                            if (next && (!vol[surfKey] || vol[surfKey] === '') && maxS > 0) updateRow('volumes', i, surfKey, String(maxS));
                                                            if (!next && !(surfKey === 'fiber_surface' && (key === 'has_fiber' ? vol.has_duramint : vol.has_fiber))) updateRow('volumes', i, surfKey, '');
                                                        }}
                                                        className="rounded border-slate-300 accent-[var(--tenant-accent)] w-4 h-4"
                                                    />
                                                    {label}
                                                </label>
                                                {showSurfInput && (
                                                    <span className="inline-flex items-center gap-1">
                                                        <input
                                                            type="number" min="0" max={maxS || undefined} step="0.5"
                                                            value={vol[surfKey] ?? ''}
                                                            onChange={e => {
                                                                let val = e.target.value;
                                                                if (val !== '' && maxS > 0 && parseFloat(val) > maxS) val = String(maxS);
                                                                if (val !== '' && parseFloat(val) < 0) val = '0';
                                                                updateRow('volumes', i, surfKey, val);
                                                            }}
                                                            placeholder={maxS > 0 ? String(maxS) : 'm²'}
                                                            title={`Surface pour ${label} (max ${maxS || 0} m²)`}
                                                            className="w-16 px-2 py-0.5 text-xs font-bold text-right rounded-lg border border-[color-mix(in_srgb,var(--tenant-accent)_35%,transparent)] bg-white dark:bg-zinc-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[var(--tenant-accent)] tabular-nums"
                                                        />
                                                        <span className="text-[10.5px] font-bold text-slate-400">m²</span>
                                                    </span>
                                                )}
                                            </div>
                                        );
                                    })}
                                </div>
                            )}

                            {isPurRow && (
                                <div className="flex flex-wrap gap-3 mt-1 px-1">
                                    {[
                                        { key: 'pur_aspiration', surfKey: 'pur_aspiration_surface', label: t('materials.pur_aspiration', 'Nettoyage / Aspiration') },
                                        { key: 'pur_niveller',   surfKey: 'pur_niveller_surface',   label: t('materials.pur_niveller', 'Nivellement au laser') },
                                        { key: 'pur_poncage',    surfKey: 'pur_poncage_surface',    label: t('materials.pur_poncage', 'Rabotage / Ponçage') },
                                        { key: 'pur_protection', surfKey: 'pur_protection_surface', label: t('materials.pur_protection', 'Protection > 1m') },
                                    ].map(({ key, surfKey, label }) => {
                                        const checked = !!vol[key];
                                        const maxS = parseFloat(vol.quantity) || 0;
                                        return (
                                            <div key={key} className="inline-flex items-center gap-2">
                                                <label className="flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-zinc-200 cursor-pointer">
                                                    <input
                                                        type="checkbox"
                                                        checked={checked}
                                                        onChange={e => {
                                                            const next = e.target.checked;
                                                            updateRow('volumes', i, key, next);
                                                            if (next && (!vol[surfKey] || vol[surfKey] === '') && maxS > 0) updateRow('volumes', i, surfKey, String(maxS));
                                                            if (!next) updateRow('volumes', i, surfKey, '');
                                                        }}
                                                        className="rounded border-slate-300 accent-[var(--tenant-accent)] w-4 h-4"
                                                    />
                                                    {label}
                                                </label>
                                                {checked && (
                                                    <span className="inline-flex items-center gap-1">
                                                        <input
                                                            type="number" min="0" max={maxS || undefined} step="0.5"
                                                            value={vol[surfKey] ?? ''}
                                                            onChange={e => {
                                                                let val = e.target.value;
                                                                if (val !== '' && maxS > 0 && parseFloat(val) > maxS) val = String(maxS);
                                                                if (val !== '' && parseFloat(val) < 0) val = '0';
                                                                updateRow('volumes', i, surfKey, val);
                                                            }}
                                                            placeholder={maxS > 0 ? String(maxS) : 'm²'}
                                                            title={`Surface pour ${label} (max ${maxS || 0} m²)`}
                                                            className="w-16 px-2 py-0.5 text-xs font-bold text-right rounded-lg border border-[color-mix(in_srgb,var(--tenant-accent)_35%,transparent)] bg-white dark:bg-zinc-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[var(--tenant-accent)] tabular-nums"
                                                        />
                                                        <span className="text-[10.5px] font-bold text-slate-400">m²</span>
                                                    </span>
                                                )}
                                            </div>
                                        );
                                    })}
                                </div>
                            )}

                            {epsM3 && (
                                <div className="text-xs font-semibold text-[var(--tenant-accent)] bg-[color-mix(in_srgb,var(--tenant-accent)_10%,transparent)] py-1.5 px-3 rounded-xl w-fit tabular-nums">
                                    Volume EPS estimé : {epsM3} m³ ({surface} m² × {thickness} cm)
                                </div>
                            )}

                            {sandKg > 0 && (
                                <div className="flex flex-wrap items-center gap-2 mt-1 sm:ml-auto w-full sm:w-auto">
                                    <div className="text-xs font-semibold text-blue-600 dark:text-blue-400 bg-blue-50/50 dark:bg-blue-900/20 py-1.5 px-3 rounded-xl">
                                        {t('work_order_form.sand_estimate', 'Besoin estimé en sable : {{kg}} kg ({{tons}} tonnes)', { kg: sandKg.toLocaleString('ro-RO'), tons: (sandKg / 1000).toLocaleString('ro-RO') })}
                                    </div>
                                    <button 
                                        type="button"
                                        onClick={() => handleAcceptSand(sandKg)}
                                        className="flex items-center gap-1 text-xs font-bold bg-blue-600 text-white px-3 py-1.5 rounded-xl shadow-sm hover:bg-blue-700 transition-colors"
                                    >
                                        <Plus className="w-3 h-3" /> {t('work_order_form.add_to_materials', 'Ajouter aux Matériaux')}
                                    </button>
                                </div>
                            )}
                        </div>
                    )})}
                </div>

                <div className="border-t border-slate-100 dark:border-slate-800 pt-4 space-y-2">
                    <div className="flex items-center justify-between">
                        <span className="text-xs font-bold text-slate-600 dark:text-slate-400 uppercase tracking-wider">{t('work_order_form.materials_needed', 'Matériaux Nécessaires')}</span>
                        <button onClick={() => addRow('materials', { name: '', quantity: '', unit: '' })}
                            className="flex items-center gap-1 px-3 h-7 rounded-full text-xs font-bold bg-blue-50 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400 hover:bg-blue-100 transition-colors">
                            <Plus className="w-3 h-3" /> {t('common.add', 'Ajouter')}
                        </button>
                    </div>
                    {form.materials.map((mat, i) => (
                        <div key={i} className="flex gap-2 items-center">
                            <SearchableSelect 
                                value={mat.name} 
                                onChange={val => {
                                    updateRow('materials', i, 'name', val)
                                    const selectedItem = warehouseItems.find(item => item.name === val)
                                    if (selectedItem?.unit) {
                                        updateRow('materials', i, 'unit', selectedItem.unit)
                                    }
                                }}
                                options={warehouseItems.map(item => ({ value: item.name, label: item.name }))}
                                placeholder={t('work_order_form.select_material', 'Choisir le matériau...')}
                                className="flex-1"
                            />
                            <input type="number" min="0" placeholder={t('common.quantity_short', 'Qté.')} value={mat.quantity} onChange={e => updateRow('materials', i, 'quantity', e.target.value ? parseFloat(e.target.value) : '')}
                                className="w-20 px-3 h-10 text-sm rounded-full border border-slate-200 dark:border-slate-700 focus:ring-2 focus:ring-blue-500 bg-white dark:bg-slate-900 dark:text-white outline-none shadow-sm" />
                            <input type="text" placeholder={t('common.unit_short', 'Unité')} value={mat.unit} onChange={e => updateRow('materials', i, 'unit', e.target.value)}
                                className="w-16 px-3 h-10 text-sm rounded-full border border-slate-200 dark:border-slate-700 focus:ring-2 focus:ring-blue-500 bg-white dark:bg-slate-900 dark:text-white outline-none shadow-sm" />
                            {form.materials.length > 1 && (
                                <button onClick={() => removeRow('materials', i)}
                                    className="w-10 h-10 flex items-center justify-center rounded-full hover:bg-red-50 text-slate-400 hover:text-red-500 transition-colors">
                                    <Trash2 className="w-4 h-4" />
                                </button>
                            )}
                        </div>
                    ))}
                </div>
            </Section>

            {/* Instructions Accès — flat collapsible */}
            <div className="border-t border-slate-100 dark:border-slate-700 pt-4">
                <button type="button" onClick={() => setShowAccess(v => !v)}
                    className="flex items-center gap-2 text-xs font-bold text-slate-500 uppercase tracking-widest hover:text-blue-600 transition-colors mb-2">
                    <Image className="w-3.5 h-3.5" />
                    Instructions d&apos;accès
                    {(form.access_notes || instructionPhotos.length > 0) && (
                        <span className="normal-case font-normal text-blue-500 ml-1">
                            {[form.access_notes ? 'notes' : null, instructionPhotos.length > 0 ? `${instructionPhotos.length} ` : null].filter(Boolean).join('  ')}
                        </span>
                    )}
                    <span className="ml-1">{showAccess ? '▲' : '▼'}</span>
                </button>
                {showAccess && (
                    <div className="space-y-3">
                        <textarea
                            value={form.access_notes}
                            onChange={e => set('access_notes', e.target.value)}
                            placeholder="Code entrée: 1234&#10;Étage 3, appartement gauche&#10;Sonner à l'interphone"
                            rows={3}
                            className="w-full px-3 py-2 text-sm rounded-xl border border-slate-200 dark:border-slate-700 focus:ring-2 focus:ring-blue-500 bg-white dark:bg-slate-900 text-slate-900 dark:text-white outline-none transition-all resize-none"
                        />
                        <div className="flex items-center justify-between">
                            <span className="text-xs font-bold text-slate-400 uppercase tracking-wider">Photos ({existingPhotos.length + instructionPhotos.length})</span>
                            <button type="button" onClick={() => fileRef.current?.click()}
                                className="flex items-center gap-1 px-3 h-7 rounded-full text-xs font-bold bg-slate-100 text-slate-600 hover:bg-slate-200 transition-colors">
                                <Plus className="w-3 h-3" /> Ajouter photo
                            </button>
                            <input ref={fileRef} type="file" accept="image/*" multiple className="hidden" onChange={handlePhotoAdd} />
                        </div>
                        {(existingPhotos.length > 0 || instructionPhotos.length > 0) && (
                            <div className="grid grid-cols-4 sm:grid-cols-6 gap-2">
                                {existingPhotos.map(p => (
                                    <div key={p.id} className="relative aspect-square rounded-lg overflow-hidden border border-slate-200 group">
                                        <img src={p.url || p.file_path} alt="" className="w-full h-full object-cover" />
                                    </div>
                                ))}
                                {instructionPhotos.map((p, i) => (
                                    <div key={i} className="relative aspect-square rounded-lg overflow-hidden border border-slate-200 group">
                                        <img src={p.preview} alt="" className="w-full h-full object-cover" />
                                        <button onClick={() => removePhoto(i)}
                                            className="absolute top-0.5 right-0.5 w-5 h-5 bg-black/60 hover:bg-black/80 text-white rounded-full flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
                                            <X className="w-3 h-3" />
                                        </button>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>
                )}
            </div>

            {/* 7. Prix Estimé */}
            <Section icon={Banknote} title={t('work_order_form.estimated_price_title', 'Prix ​​Estimé (Facture Proforma)')} zIndex={10}>
                <div className="flex flex-col gap-4">
                    {isAutoRender && (
                        <div className="bg-slate-50 dark:bg-slate-900/50 rounded-xl p-5 border border-slate-200 dark:border-slate-700 w-full mt-2">
                            <p className="text-xs font-extrabold text-indigo-600 dark:text-indigo-400 uppercase tracking-wider mb-4">{t('work_order_form.cost_calculation_admin', 'Calcul du coût (Visible uniquement par l\'admin)')}</p>
                            <div className="space-y-2.5 text-sm">
                                <div className="flex justify-between items-center text-slate-600 dark:text-slate-400">
                                    <span className="font-medium">{t('work_order_form.base_screed', 'Chape de base')} (≤5cm)</span>
                                    <span className="text-right whitespace-nowrap flex items-center gap-2 justify-end">{surfaceForAuto} m² × <input type="number" step="0.1" value={form.prices?.base ?? ''} onChange={e => setForm(p => ({...p, prices: {...p.prices, base: e.target.value}}))} className="w-16 px-1 h-6 text-xs rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-center" /> = <b className="text-slate-800 dark:text-slate-200 ml-1">{autoBase.toFixed(2)}&nbsp;EUR</b></span>
                                </div>
                                {autoExtra > 0 && (
                                    <div className="flex justify-between items-center text-slate-600 dark:text-slate-400">
                                        <span className="font-medium">{t('work_order_form.extra_thickness', 'Épaisseur supplémentaire')} ({extraThickForAuto} cm)</span>
                                        <span className="text-right whitespace-nowrap flex items-center gap-2 justify-end">{surfaceForAuto} m² × {extraThickForAuto} cm × <input type="number" step="0.1" value={form.prices?.extra ?? ''} onChange={e => setForm(p => ({...p, prices: {...p.prices, extra: e.target.value}}))} className="w-16 px-1 h-6 text-xs rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-center" /> = <b className="text-slate-800 dark:text-slate-200 ml-1">{autoExtra.toFixed(2)}&nbsp;EUR</b></span>
                                    </div>
                                )}
                                {autoFoil > 0 && (
                                    <div className="flex justify-between items-center text-slate-600 dark:text-slate-400">
                                        <span className="font-medium">{t('work_order_form.plastic_foil', 'Film plastique')}</span>
                                        <span className="text-right whitespace-nowrap flex items-center gap-2 justify-end">{surfaceForAuto} m² × <input type="number" step="0.1" value={form.prices?.foil ?? ''} onChange={e => setForm(p => ({...p, prices: {...p.prices, foil: e.target.value}}))} className="w-16 px-1 h-6 text-xs rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-center" /> = <b className="text-slate-800 dark:text-slate-200 ml-1">{autoFoil.toFixed(2)}&nbsp;EUR</b></span>
                                    </div>
                                )}
                                {autoMesh > 0 && (
                                    <div className="flex justify-between items-center text-slate-600 dark:text-slate-400">
                                        <span className="font-medium">{t('work_order_form.metal_mesh', 'Treillis métallique')}</span>
                                        <span className="text-right whitespace-nowrap flex items-center gap-2 justify-end">{surfaceForAuto} m² × <input type="number" step="0.1" value={form.prices?.mesh ?? ''} onChange={e => setForm(p => ({...p, prices: {...p.prices, mesh: e.target.value}}))} className="w-16 px-1 h-6 text-xs rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-center" /> = <b className="text-slate-800 dark:text-slate-200 ml-1">{autoMesh.toFixed(2)}&nbsp;EUR</b></span>
                                    </div>
                                )}
                                {autoFiber > 0 && (
                                    <div className="flex justify-between items-center text-slate-600 dark:text-slate-400">
                                        <span className="font-medium">{t('work_order_form.duramint', 'Duramint (Fibre)')}</span>
                                        <span className="text-right whitespace-nowrap flex items-center gap-2 justify-end">{surfaceForAuto} m² × <input type="number" step="0.1" value={form.prices?.fiber ?? ''} onChange={e => setForm(p => ({...p, prices: {...p.prices, fiber: e.target.value}}))} placeholder={(surfaceForAuto <= (pricingSettings?.fiber_large_threshold_sqm ?? 200) ? (pricingSettings?.fiber_price_sqm ?? 2.5) : (pricingSettings?.fiber_price_sqm_large ?? 2.0)).toFixed(1)} className="w-16 px-1 h-6 text-xs rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-center" /> = <b className="text-slate-800 dark:text-slate-200 ml-1">{autoFiber.toFixed(2)}&nbsp;EUR</b></span>
                                    </div>
                                )}
                                {autoExtraCharge > 0 && (
                                    <div className="flex justify-between items-center text-slate-600 dark:text-slate-400">
                                        <span className="font-medium">{appliedThresholdLabel}</span>
                                        <span className="text-right whitespace-nowrap flex items-center gap-2 justify-end"><b className="text-slate-800 dark:text-slate-200 ml-1">{autoExtraCharge.toFixed(2)}&nbsp;EUR</b></span>
                                    </div>
                                )}
                                <div className="h-px bg-slate-200 dark:bg-slate-700 my-3"></div>
                                <div className="flex justify-between items-center font-bold text-slate-800 dark:text-slate-200">
                                    <span>{t('work_order_form.total_net', 'Total Net')}:</span>
                                    <span>{autoNet.toFixed(2)}&nbsp;EUR</span>
                                </div>
                                {clientForRender?.client_type === 'fizica' ? (
                                    <div className="flex justify-between items-center font-bold text-amber-600 dark:text-amber-500 mt-1.5">
                                        <span>{t('work_order_form.vat_physical', 'TVA (21% Particulier)')}:</span>
                                        <span>{autoVat.toFixed(2)}&nbsp;EUR</span>
                                    </div>
                                ) : (
                                    <div className="flex justify-between items-center text-slate-500 text-xs mt-1.5">
                                        <span>{t('work_order_form.vat_juridical', 'TVA: 0% (Entreprise)')}</span>
                                        <span>0.00&nbsp;EUR</span>
                                    </div>
                                )}
                                <div className="h-px bg-slate-200 dark:bg-slate-700 my-3"></div>
                                <div className="flex justify-between items-center text-base font-black text-blue-600 dark:text-blue-400">
                                    <span>{t('work_order_form.total_gross', 'MONTANT TOTAL')}:</span>
                                    <div className="flex items-center gap-3">
                                        <span>{totalGross.toFixed(2)}&nbsp;EUR</span>
                                    </div>
                                </div>
                            </div>
                        </div>
                    )}
                </div>
            </Section>
            </div>

            {/* Fisiere Client */}
            {(form.documents && form.documents.length > 0) && (
                <div className="mt-8 bg-white dark:bg-slate-800 rounded-2xl shadow-sm border border-slate-200 dark:border-slate-700/50 p-6 w-full max-w-6xl xl:max-w-7xl">
                    <h3 className="font-bold text-lg text-slate-800 dark:text-slate-100 flex items-center gap-2 mb-4">
                        <Paperclip className="w-5 h-5 text-blue-500" />
                        {t('work_order_form.client_documents', 'Documents téléchargés par le client')}
                    </h3>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                        {form.documents.map((doc, idx) => {
                            const isImg = doc.content_type?.startsWith('image/');
                            const Icon = isImg ? ImageIcon : FileText;
                            return (
                                <button
                                    key={doc.id || idx}
                                    type="button"
                                    onClick={() => setPreviewDocs({docs: form.documents, index: idx})}
                                    className="flex items-center gap-3 p-3 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700/50 transition-colors text-left"
                                >
                                    <div className="w-10 h-10 rounded-xl bg-blue-50 dark:bg-blue-900/20 flex items-center justify-center shrink-0">
                                        <Icon className="w-5 h-5 text-blue-600 dark:text-blue-400" />
                                    </div>
                                    <div className="min-w-0 flex-1">
                                        <div className="flex items-center gap-2">
                                            <p className="text-sm font-semibold text-slate-800 dark:text-slate-200 truncate" title={doc.filename}>{doc.filename}</p>
                                        </div>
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
            )}

            {/* Actions Bottom */}
            <div className="mt-8 flex items-center justify-between pt-6 border-t border-slate-200 dark:border-slate-800 w-full max-w-6xl xl:max-w-7xl">
                <button
                    onClick={() => navigate(-1)}
                    className="px-6 h-11 rounded-full text-sm font-bold text-slate-700 dark:text-slate-300 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors"
                >
                    {t('common.cancel', 'Annuler')}
                </button>
                
                <div className="flex gap-3">
                    <button
                        onClick={() => handleSave(false)}
                        disabled={saving}
                        className="flex items-center justify-center gap-2 px-8 h-11 rounded-full border border-transparent bg-emerald-600 text-white text-sm font-bold hover:bg-emerald-700 transition-all disabled:opacity-50 shadow-sm"
                    >
                        {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                        {t('common.save', 'Enregistrer')}
                    </button>
                </div>
            </div>
        </div>

            {previewDocs && (
                <DocumentPreviewModal
                    documents={previewDocs.docs}
                    initialIndex={previewDocs.index}
                    onClose={() => setPreviewDocs(null)}
                />
            )}
        </div>
    )
}
