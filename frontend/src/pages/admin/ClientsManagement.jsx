import { useState, useEffect, useMemo } from 'react'
import { useNavigate } from 'react-router-dom'
import { Building, Plus, Search, MapPin, Phone, Mail, Edit2, Trash2, Check, X, FileText, Briefcase, Loader2, RotateCw, Star, Eye, GitMerge, AlertTriangle } from 'lucide-react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import DataTable from '../../components/DataTable'
import ClientDuplicatesModal from '../../components/ClientDuplicatesModal'
import MiniMapSelector from '../../components/MiniMapSelector'
import AddressAutocomplete from '../../components/AddressAutocomplete'
import { reverseGeocode } from '../../lib/geocode'
import api from '../../lib/api'
import { useUIStore } from '../../store/uiStore'
import { useTenantStore } from '../../store/tenantStore'

export default function ClientsManagement() {
    const { t } = useTranslation()
    const { tenant } = useTenantStore()
    const navigate = useNavigate()
    const showToast = useUIStore(state => state.showToast)
    const [clients, setClients] = useState([])
    const [loading, setLoading] = useState(true)
    const [searchQuery, setSearchQuery] = useState('')
    
    // Modal states
    const [showModal, setShowModal] = useState(false)
    const [editingClient, setEditingClient] = useState(null)
    const [isSubmitting, setIsSubmitting] = useState(false)
    const [detecting, setDetecting] = useState(false)
    const [isSearchingVies, setIsSearchingVies] = useState(false)

    const handleViesSearch = async () => {
        if (!formData.cui) return;
        setIsSearchingVies(true);
        try {
            const vatClean = formData.cui.replace(/[^A-Za-z0-9]/g, '');
            let country = formData.country;
            let vatNum = vatClean;
            
            if (vatClean.length > 2 && isNaN(vatClean.charAt(0))) {
                country = vatClean.substring(0, 2).toUpperCase();
                vatNum = vatClean.substring(2);
            }

            const res = await api.get(`/admin/clients/vies/${country}/${vatNum}`);
            if (res.data && res.data.valid) {
                setFormData(p => ({
                    ...p,
                    name: res.data.name || p.name,
                    address: res.data.address || p.address,
                    cui: country + vatNum,
                    country: country
                }));
            }
        } catch (error) {
            console.error('VIES Error:', error);
            showToast(t('clients.vies_error', "L'entreprise n'a pas été trouvée ou le service VIES est indisponible. Vérifiez le numéro de TVA."), 'error');
        } finally {
            setIsSearchingVies(false);
        }
    }

    const [isSearchingKbo, setIsSearchingKbo] = useState(false)

    const handleKboSearch = async () => {
        if (!formData.cui) return;
        setIsSearchingKbo(true);
        try {
            const vatClean = formData.cui.replace(/[^A-Za-z0-9]/g, '');
            let vatNum = vatClean;
            
            if (vatClean.length > 2 && isNaN(vatClean.charAt(0))) {
                vatNum = vatClean.substring(2);
            }

            const res = await api.get(`/admin/clients/kbo/${vatNum}`);
            if (res.data && res.data.valid) {
                setFormData(p => ({
                    ...p,
                    name: res.data.name || p.name,
                    address: res.data.address || p.address,
                    cui: vatNum, // Keep it without country code or with, as you prefer
                    country: 'BE' // KBO is always BE
                }));
            }
        } catch (error) {
            console.error('KBO Error:', error);
            showToast(t('clients.kbo_error', "L'entreprise n'a pas été trouvée dans la BCE ou le service est indisponible. Vérifiez le numéro d'entreprise."), 'error');
        } finally {
            setIsSearchingKbo(false);
        }
    }
    const [formData, setFormData] = useState({
        client_type: 'juridica',
        country: 'RO',
        name: '',
        first_name: '',
        last_name: '',
        cui: '',
        reg_com: '',
        address: '',
        latitude: '',
        longitude: '',
        contact_person: '',
        phone: '',
        email: '',
        preferred_language: 'ro',
        bank_name: '',
        iban: '',
        swift: ''
    })

    const [deleteModal, setDeleteModal] = useState({ show: false, id: null, name: '' })
    const [showBankDetails, setShowBankDetails] = useState(false)

    // Duplicates & Merge state
    const [showDuplicatesModal, setShowDuplicatesModal] = useState(false)
    const [manualMergeIds, setManualMergeIds] = useState(null)
    const [duplicateExactCount, setDuplicateExactCount] = useState(0)
    const [selectedClientIds, setSelectedClientIds] = useState([])
    const [similarMatches, setSimilarMatches] = useState([])

    const fetchDuplicateCount = async () => {
        try {
            const res = await api.get('/admin/clients/duplicates')
            setDuplicateExactCount(res.data?.total_exact_groups || 0)
        } catch {
            // Non-blocking badge refresh
        }
    }

    useEffect(() => {
        fetchClients()
        fetchDuplicateCount()
    }, [])

    // Debounced anti-duplicate check inside Add/Edit Client modal
    useEffect(() => {
        if (!showModal) {
            setSimilarMatches([])
            return
        }
        const fullName = formData.client_type === 'fizica'
            ? `${formData.first_name || ''} ${formData.last_name || ''}`.trim()
            : (formData.name || '').trim()
        const hasQuery = fullName.length >= 3 || (formData.phone || '').trim().length >= 8 || (formData.email || '').includes('@') || (formData.cui || '').trim().length >= 6
        if (!hasQuery) {
            setSimilarMatches([])
            return
        }
        let cancelled = false
        const timer = setTimeout(async () => {
            try {
                const params = new URLSearchParams()
                if (fullName) params.set('name', fullName)
                if (formData.phone) params.set('phone', formData.phone)
                if (formData.email) params.set('email', formData.email)
                if (formData.cui) params.set('cui', formData.cui)
                if (editingClient?.id) params.set('exclude_id', editingClient.id)
                const res = await api.get(`/admin/clients/check-similar?${params.toString()}`)
                if (!cancelled) {
                    setSimilarMatches(res.data?.matches || [])
                }
            } catch {
                if (!cancelled) setSimilarMatches([])
            }
        }, 320)
        return () => {
            cancelled = true
            clearTimeout(timer)
        }
    }, [showModal, formData.client_type, formData.name, formData.first_name, formData.last_name, formData.phone, formData.email, formData.cui, editingClient?.id])

    const fetchClients = async () => {
        setLoading(true)
        try {
            const res = await api.get('/admin/clients')
            setClients(res.data)
        } catch (error) {
            console.error('Failed to load clients', error)
        } finally {
            setLoading(false)
        }
    }

    const filteredClients = clients.filter(c => 
        (c.name || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
        (c.cui || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
        (c.contact_person || '').toLowerCase().includes(searchQuery.toLowerCase())
    )

    const handleOpenModal = (client = null) => {
        if (client) {
            setEditingClient(client)
            let firstName = ''
            let lastName = ''
            if (client.client_type === 'fizica') {
                const parts = (client.name || '').split(' ')
                lastName = parts.pop() || ''
                firstName = parts.join(' ') || ''
            }
            setFormData({
                client_type: client.client_type || 'juridica',
                country: client.country || 'RO',
                name: client.client_type === 'juridica' ? (client.name || '') : '',
                first_name: firstName,
                last_name: lastName,
                cui: client.cui || '',
                reg_com: client.reg_com || '',
                address: client.address || '',
                latitude: client.latitude || '',
                longitude: client.longitude || '',
                contact_person: client.contact_person || '',
                phone: client.phone || '',
                email: client.email || '',
                preferred_language: client.preferred_language || 'ro',
                bank_name: client.bank_name || '',
                iban: client.iban || '',
                swift: client.swift || ''
            })
        } else {
            setEditingClient(null)
            setFormData({
                client_type: 'juridica',
                country: 'RO',
                name: '',
                first_name: '',
                last_name: '',
                cui: '',
                reg_com: '',
                address: '',
                latitude: '',
                longitude: '',
                contact_person: '',
                phone: '',
                email: '',
                preferred_language: 'ro',
                bank_name: '',
                iban: '',
                swift: ''
            })
        }
        setShowBankDetails(!!(client?.bank_name || client?.iban || client?.swift))
        setShowModal(true)
    }

    const handleDetectGPS = () => {
        setDetecting(true)
        if (!navigator.geolocation) {
            showToast(t('clients.gps_not_supported', "La géolocalisation n'est pas supportée par ce navigateur."), 'error')
            setDetecting(false)
            return
        }

        const gpsTimeout = setTimeout(() => {
            setDetecting(false)
            showToast(t('clients.gps_timeout', "Le délai d'attente a expiré. Vérifiez les autorisations GPS."), 'error')
        }, 8000)

        navigator.geolocation.getCurrentPosition(
            async pos => {
                clearTimeout(gpsTimeout);
                const lat = pos.coords.latitude.toFixed(6)
                const lon = pos.coords.longitude.toFixed(6)
                setFormData(p => ({ ...p, latitude: lat, longitude: lon }))
                try {
                    const address = await reverseGeocode(lat, lon)
                    if (address) {
                        setFormData(p => ({ ...p, address }))
                    }
                } catch {}
                setDetecting(false)
            },
            (err) => {
                clearTimeout(gpsTimeout)
                setDetecting(false)
                showToast(t('clients.gps_error', 'Erreur de détection GPS: ') + err.message, 'error')
            },
            { enableHighAccuracy: true, timeout: 8000 }
        )
    }

    const handleCloseModal = () => {
        setShowModal(false)
        setEditingClient(null)
    }

    const handleSubmit = async (e) => {
        e.preventDefault()
        if (isSubmitting) return;
        setIsSubmitting(true)
        
        const payload = { ...formData }
        
        if (payload.client_type === 'fizica') {
            payload.name = `${payload.first_name} ${payload.last_name}`.trim()
            payload.cui = null
            payload.reg_com = null
            payload.bank_name = null
            payload.iban = null
            payload.swift = null
        }
        delete payload.first_name
        delete payload.last_name

        Object.keys(payload).forEach(key => {
            if (payload[key] === '') {
                payload[key] = null
            }
        })

        try {
            if (editingClient) {
                await api.put(`/admin/clients/${editingClient.id}`, payload)
            } else {
                await api.post('/admin/clients', payload)
            }
            fetchClients()
            fetchDuplicateCount()
            handleCloseModal()
            showToast(t('common.saved_successfully', 'Client enregistré avec succès!'), 'success')
        } catch (error) {
            console.error('Failed to save client', error)
            const detail = error.response?.data?.detail
            if (Array.isArray(detail)) {
                showToast(detail.map(d => `${d.loc[d.loc.length - 1]}: ${d.msg}`).join(', '), 'error')
            } else {
                showToast(detail || t('clients.save_error', "Erreur lors de l'enregistrement du client."), 'error')
            }
        } finally {
            setIsSubmitting(false)
        }
    }

    const handleDelete = async () => {
        if (!deleteModal.id) return
        try {
            await api.delete(`/admin/clients/${deleteModal.id}`)
            fetchClients()
            fetchDuplicateCount()
            setDeleteModal({ show: false, id: null, name: '' })
            showToast(t('common.deleted_successfully', 'Client supprimé avec succès!'), 'success')
        } catch (error) {
            console.error('Failed to delete client', error)
            const detail = error.response?.data?.detail
            showToast(detail || t('clients.delete_error', 'Erreur lors de la suppression du client.'), 'error')
            setDeleteModal({ show: false, id: null, name: '' })
        }
    }

    const handleToggleFavorite = async (client) => {
        try {
            setClients(prev => prev.map(c => 
                c.id === client.id ? { ...c, is_favorite: !c.is_favorite } : c
            ))
            await api.put(`/admin/clients/${client.id}`, {
                is_favorite: !client.is_favorite
            })
        } catch (error) {
            console.error('Failed to toggle favorite', error)
            fetchClients()
        }
    }

    const toggleSelectClient = (clientId) => {
        setSelectedClientIds(prev =>
            prev.includes(clientId) ? prev.filter(id => id !== clientId) : [...prev, clientId]
        )
    }

    const handleAfterMerge = async () => {
        setSelectedClientIds([])
        await Promise.all([fetchClients(), fetchDuplicateCount()])
    }

    const clientColumns = useMemo(() => [
        {
            key: 'select',
            label: '',
            className: 'w-[34px] text-center',
            render: (client) => (
                client.is_active ? (
                    <input
                        type="checkbox"
                        checked={selectedClientIds.includes(client.id)}
                        onChange={() => toggleSelectClient(client.id)}
                        onClick={(e) => e.stopPropagation()}
                        className="w-4 h-4 rounded accent-[color:var(--tenant-bg)] cursor-pointer align-middle"
                        aria-label={t('clients.select_for_merge', 'Sélectionner pour fusion')}
                    />
                ) : null
            )
        },
        {
            key: 'name',
            label: t('clients.col_client', 'Client'),
            sortable: true,
            className: 'w-[24%]',
            sortValue: (row) => (row.name || '').toLowerCase(),
            render: (client) => (
                <div className="flex items-center gap-2.5 min-w-0">
                    <div className="hidden lg:flex w-7 h-7 rounded-full bg-indigo-50 dark:bg-indigo-900/30 items-center justify-center shrink-0">
                        <Building className="w-3.5 h-3.5 text-indigo-500" />
                    </div>
                    <span className="font-bold text-slate-900 dark:text-white truncate block" title={client.name}>
                        {client.name}
                    </span>
                </div>
            )
        },
        {
            key: 'cui',
            label: t('clients.col_cui', 'TVA / BCE'),
            sortable: true,
            className: 'w-[15%]',
            sortValue: (row) => (row.cui || row.reg_com || '').toLowerCase(),
            render: (client) => {
                if (!client.cui && !client.reg_com) {
                    return <span className="text-slate-400">—</span>
                }
                return (
                    <div className="flex flex-col min-w-0">
                        {client.cui && (
                            <span className="text-slate-700 dark:text-slate-300 font-medium truncate" title={client.cui}>
                                {client.cui}
                            </span>
                        )}
                        {client.reg_com && (
                            <span className="text-xs text-slate-500 truncate" title={client.reg_com}>
                                {client.reg_com}
                            </span>
                        )}
                    </div>
                )
            }
        },
        {
            key: 'phone',
            label: t('clients.col_contact_info', 'Contact / Tél. / Email'),
            sortable: true,
            className: 'w-[23%]',
            sortValue: (row) => (row.contact_person || row.phone || row.email || '').toLowerCase(),
            render: (client) => {
                if (!client.contact_person && !client.phone && !client.email) {
                    return <span className="text-slate-400">—</span>
                }
                return (
                    <div className="flex flex-col min-w-0 leading-snug">
                        {client.contact_person && (
                            <span className="text-slate-900 dark:text-slate-100 font-semibold text-[13px] truncate" title={client.contact_person}>
                                {client.contact_person}
                            </span>
                        )}
                        {client.phone && (
                            <span className="text-slate-700 dark:text-slate-300 text-[13px] tabular-nums truncate" title={client.phone}>
                                {client.phone}
                            </span>
                        )}
                        {client.email && (
                            <span className="text-xs text-slate-500 truncate" title={client.email}>
                                {client.email}
                            </span>
                        )}
                    </div>
                )
            }
        },
        {
            key: 'created_at',
            label: t('clients.col_created_at', 'Date création'),
            sortable: true,
            className: 'w-[115px] whitespace-nowrap',
            sortValue: (row) => (row.created_at ? new Date(row.created_at).getTime() : 0),
            render: (client) => {
                if (!client.created_at) {
                    return <span className="text-slate-400">—</span>
                }
                const d = new Date(client.created_at)
                if (Number.isNaN(d.getTime())) {
                    return <span className="text-slate-400">—</span>
                }
                const pad = (n) => String(n).padStart(2, '0')
                const shortDate = `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()}`
                const fullTitle = `${shortDate} ${pad(d.getHours())}:${pad(d.getMinutes())}`
                return (
                    <span
                        className="text-xs font-medium text-slate-600 dark:text-slate-400 tabular-nums whitespace-nowrap"
                        title={fullTitle}
                    >
                        {shortDate}
                    </span>
                )
            }
        },
        {
            key: 'is_active',
            label: t('common.col_status', 'Statut'),
            sortable: true,
            className: 'w-[80px]',
            sortValue: (row) => (row.is_active ? 1 : 0),
            render: (client) => (
                <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold whitespace-nowrap ${
                    client.is_active 
                        ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400'
                        : 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400'
                }`}>
                    {client.is_active ? t('common.active', 'Actif') : t('common.inactive', 'Inactif')}
                </span>
            )
        },
        {
            key: 'actions',
            label: t('common.col_actions', 'Actions'),
            align: 'right',
            className: 'w-[144px] xl:w-[160px] whitespace-nowrap',
            render: (client) => (
                <div className="flex justify-end items-center gap-1 xl:gap-1.5 opacity-85 group-hover:opacity-100 transition-opacity">
                    {client.is_active && (
                        <>
                            <button
                                onClick={(e) => { e.stopPropagation(); handleToggleFavorite(client); }}
                                className={`flex items-center justify-center w-7 h-7 xl:w-8 xl:h-8 rounded-full border transition-colors cursor-pointer shrink-0 ${
                                    client.is_favorite 
                                        ? 'border-amber-400 bg-amber-50 dark:bg-amber-900/30 text-amber-500' 
                                        : 'border-slate-200 dark:border-slate-700 text-slate-400 hover:text-amber-500 hover:bg-amber-50 dark:hover:bg-slate-800'
                                }`}
                                title={client.is_favorite ? t('clients.remove_favorite', 'Retirer des favoris') : t('clients.add_favorite', 'Ajouter aux favoris')}
                            >
                                <Star className="w-3.5 h-3.5 xl:w-4 xl:h-4" fill={client.is_favorite ? "currentColor" : "none"} />
                            </button>
                            <button
                                onClick={(e) => { e.stopPropagation(); navigate(`/admin/clients/${client.id}`); }}
                                className="flex items-center justify-center w-7 h-7 xl:w-8 xl:h-8 rounded-full border border-slate-200 dark:border-slate-700 text-slate-400 hover:text-blue-600 hover:bg-blue-50 dark:hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
                                title={t('common.view', 'Voir le profil')}
                            >
                                <Eye className="w-3.5 h-3.5 xl:w-4 xl:h-4" />
                            </button>
                            <button
                                onClick={(e) => { e.stopPropagation(); handleOpenModal(client); }}
                                className="flex items-center justify-center w-7 h-7 xl:w-8 xl:h-8 rounded-full border border-slate-200 dark:border-slate-700 text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 dark:hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
                                title={t('common.edit', 'Modifier')}
                            >
                                <Edit2 className="w-3.5 h-3.5 xl:w-4 xl:h-4" />
                            </button>
                            <button
                                onClick={(e) => { e.stopPropagation(); setDeleteModal({ show: true, id: client.id, name: client.name }); }}
                                className="flex items-center justify-center w-7 h-7 xl:w-8 xl:h-8 rounded-full border border-slate-200 dark:border-slate-700 text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
                                title={t('common.delete', 'Supprimer')}
                            >
                                <Trash2 className="w-3.5 h-3.5 xl:w-4 xl:h-4" />
                            </button>
                        </>
                    )}
                </div>
            )
        }
    ], [t, navigate, selectedClientIds])

    return (
        <div className="space-y-4 w-full">
            {/* Header */}
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                    <div className="flex items-center gap-2.5 flex-wrap">
                        <h1 className="text-[26px] font-black text-slate-900 dark:text-white tracking-tight">
                            {t('nav.clients', 'Clients')}
                        </h1>
                        <span className="px-3 py-1 rounded-full text-[13.5px] font-extrabold bg-sky-500/15 text-[color:var(--tenant-bg)] border border-sky-500/25 tabular-nums">
                            {filteredClients.length}
                        </span>
                    </div>
                    <p className="text-[14px] font-medium text-slate-500 mt-0.5">{t('clients.subtitle', 'Gestion de la base de données clients et partenaires')}</p>
                </div>
                <div className="flex items-center gap-2.5 flex-wrap sm:flex-nowrap w-full sm:w-auto">
                    <div className="relative group flex items-center flex-1 sm:w-[300px] lg:w-[360px]">
                        <div className="absolute left-3.5 text-slate-400 group-focus-within:text-[color:var(--tenant-bg)] transition-colors pointer-events-none">
                            <Search className="w-4 h-4" />
                        </div>
                        <input
                            type="text"
                            placeholder={t('clients.search_placeholder', 'Rechercher un client...')}
                            value={searchQuery}
                            onChange={(e) => setSearchQuery(e.target.value)}
                            className="w-full h-10 pl-10 pr-16 bg-white dark:bg-slate-900 text-[14px] font-medium text-slate-900 dark:text-slate-100 border border-slate-200/90 dark:border-slate-700 rounded-full focus:border-[color:var(--tenant-bg)] focus:ring-2 focus:ring-sky-500/20 outline-none transition-all shadow-2xs"
                        />
                        {searchQuery && (
                            <div className="absolute right-1.5 flex items-center gap-1 bg-[color:var(--tenant-bg)] px-2 py-0.5 rounded-full shadow-sm">
                                <span className="text-[11px] font-bold text-white tabular-nums">
                                    {filteredClients.length}/{clients.length}
                                </span>
                                <button
                                    onClick={() => setSearchQuery('')}
                                    className="p-0.5 hover:opacity-80 rounded-full transition-colors cursor-pointer"
                                >
                                    <X className="w-3 h-3 text-white" />
                                </button>
                            </div>
                        )}
                    </div>
                    <button
                        type="button"
                        onClick={() => { setManualMergeIds(null); setShowDuplicatesModal(true); }}
                        className="flex items-center gap-1.5 px-3.5 h-10 rounded-full bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200/90 dark:border-slate-700 text-[13.5px] font-bold shadow-2xs transition-all whitespace-nowrap cursor-pointer shrink-0"
                        title={t('clients.merge_modal_title', 'Doublons & Fusion des clients')}
                    >
                        <GitMerge className="w-4 h-4 text-[color:var(--tenant-bg)]" />
                        <span>{t('clients.duplicates_btn', 'Doublons')}</span>
                        {duplicateExactCount > 0 && (
                            <span className="px-1.5 py-0.5 rounded-full text-[11px] font-extrabold bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/25 tabular-nums">
                                {duplicateExactCount}
                            </span>
                        )}
                    </button>
                    {selectedClientIds.length >= 2 && (
                        <div className="flex items-center gap-1 shrink-0">
                            <button
                                type="button"
                                onClick={() => { setManualMergeIds(selectedClientIds); setShowDuplicatesModal(true); }}
                                className="flex items-center gap-1.5 px-3.5 h-10 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white text-[13.5px] font-extrabold shadow-xs transition-all whitespace-nowrap cursor-pointer"
                            >
                                <GitMerge className="w-4 h-4" />
                                {t('clients.merge_selected_btn', 'Fusionner')} ({selectedClientIds.length})
                            </button>
                            <button
                                type="button"
                                onClick={() => setSelectedClientIds([])}
                                className="w-8 h-8 rounded-full border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-400 hover:text-slate-700 flex items-center justify-center cursor-pointer"
                                title={t('common.clear', 'Effacer la sélection')}
                            >
                                <X className="w-3.5 h-3.5" />
                            </button>
                        </div>
                    )}
                    <button
                        onClick={() => handleOpenModal()}
                        className="flex items-center gap-1.5 px-5 h-10 rounded-full bg-[color:var(--tenant-bg)] hover:opacity-95 text-white text-[14px] font-extrabold shadow-xs transition-all whitespace-nowrap cursor-pointer shrink-0"
                    >
                        <Plus className="w-4 h-4 stroke-[2.5]" />
                        {t('clients.add_btn', 'Nouveau Client')}
                    </button>
                </div>
            </div>

            {/* Main Content Wrapper */}
            <div className="bg-white dark:bg-slate-900 rounded-[20px] shadow-[0_4px_16px_-4px_rgba(15,23,42,0.06)] border border-slate-200/90 dark:border-slate-800 overflow-hidden flex flex-col">
                {/* Standard DataTable with Column Sorting & Rows-per-Page Pagination */}
                <DataTable
                    columns={clientColumns}
                    data={filteredClients}
                    loading={loading}
                    compact
                    tableClassName="table-fixed"
                    defaultPageSize={25}
                    pageSizeOptions={[10, 25, 50, 100, 99999]}
                    defaultSortKey="name"
                    defaultSortDir="asc"
                    storageKey="clients_table"
                    emptyText={searchQuery ? t('clients.no_results', 'Aucun client ne correspond à votre recherche.') : t('clients.no_clients', 'Aucun client trouvé.')}
                    rowClassName={(client) => !client.is_active ? 'opacity-60 bg-red-50/30 dark:bg-red-900/10' : ''}
                    onRowClick={(client) => navigate(`/admin/clients/${client.id}`)}
                    mobileCard={(client) => (
                        <div className={`mx-3 my-1.5 p-3.5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 shadow-2xs flex flex-col gap-2 ${!client.is_active ? 'opacity-60' : ''}`}>
                            <div className="flex items-center justify-between gap-2">
                                <div className="flex items-center gap-2.5 min-w-0">
                                    <div className="w-8 h-8 rounded-full bg-indigo-50 dark:bg-indigo-900/30 flex items-center justify-center shrink-0">
                                        <Building className="w-4 h-4 text-indigo-500" />
                                    </div>
                                    <div className="min-w-0">
                                        <div className="font-bold text-slate-900 dark:text-white truncate">{client.name}</div>
                                        {(client.cui || client.reg_com) && (
                                            <div className="text-xs text-slate-500 truncate">{client.cui || client.reg_com}</div>
                                        )}
                                    </div>
                                </div>
                                <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold shrink-0 ${
                                    client.is_active
                                        ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400'
                                        : 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400'
                                }`}>
                                    {client.is_active ? t('common.active', 'Actif') : t('common.inactive', 'Inactif')}
                                </span>
                            </div>
                            {(client.phone || client.email) && (
                                <div className="text-xs text-slate-600 dark:text-slate-400 flex flex-wrap gap-x-3 gap-y-1">
                                    {client.phone && <span>{client.phone}</span>}
                                    {client.email && <span className="truncate">{client.email}</span>}
                                </div>
                            )}
                            {client.is_active && (
                                <div className="flex justify-end items-center gap-2 pt-1 border-t border-slate-100 dark:border-slate-800">
                                    <button
                                        onClick={(e) => { e.stopPropagation(); handleToggleFavorite(client); }}
                                        className={`w-8 h-8 rounded-full border flex items-center justify-center ${client.is_favorite ? 'border-amber-400 bg-amber-50 text-amber-500' : 'border-slate-200 text-slate-400'}`}
                                        title={client.is_favorite ? t('clients.remove_favorite', 'Retirer des favoris') : t('clients.add_favorite', 'Ajouter aux favoris')}
                                    >
                                        <Star className="w-4 h-4" fill={client.is_favorite ? 'currentColor' : 'none'} />
                                    </button>
                                    <button
                                        onClick={(e) => { e.stopPropagation(); navigate(`/admin/clients/${client.id}`); }}
                                        className="w-8 h-8 rounded-full border border-slate-200 text-slate-400 flex items-center justify-center"
                                        title={t('common.view', 'Voir le profil')}
                                    >
                                        <Eye className="w-4 h-4" />
                                    </button>
                                    <button
                                        onClick={(e) => { e.stopPropagation(); handleOpenModal(client); }}
                                        className="w-8 h-8 rounded-full border border-slate-200 text-slate-400 flex items-center justify-center"
                                        title={t('common.edit', 'Modifier')}
                                    >
                                        <Edit2 className="w-4 h-4" />
                                    </button>
                                    <button
                                        onClick={(e) => { e.stopPropagation(); setDeleteModal({ show: true, id: client.id, name: client.name }); }}
                                        className="w-8 h-8 rounded-full border border-slate-200 text-slate-400 flex items-center justify-center"
                                        title={t('common.delete', 'Supprimer')}
                                    >
                                        <Trash2 className="w-4 h-4" />
                                    </button>
                                </div>
                            )}
                        </div>
                    )}
                />
            </div>

            {/* Modal Add/Edit — Apple HIG Sheet */}
            {showModal && createPortal(
                <div className="fixed inset-0 bg-slate-950/45 backdrop-blur-md z-[99999] flex items-center justify-center p-4 animate-in fade-in duration-200" onClick={handleCloseModal}>
                    <div className="bg-white dark:bg-slate-900 rounded-[24px] w-full max-w-lg backdrop-blur-3xl saturate-150 border-[1.5px] border-slate-300/95 dark:border-slate-600/85 ring-1 ring-slate-900/10 dark:ring-white/10 shadow-[0_28px_64px_-12px_rgba(15,23,42,0.38),0_8px_24px_-4px_rgba(15,23,42,0.18),inset_0_1px_0_rgba(255,255,255,0.95)] flex flex-col max-h-[90vh] overflow-hidden transform scale-100 opacity-100 transition-all" onClick={e => e.stopPropagation()}>
                        <div className="px-6 py-4 bg-[#F2F4F8] dark:bg-slate-900 border-b border-slate-200/90 dark:border-slate-800 flex items-center justify-between shrink-0">
                            <h2 className="text-[17px] font-bold tracking-tight text-slate-900 dark:text-white flex items-center gap-2.5">
                                <span className="w-8 h-8 rounded-full bg-sky-500/15 border border-sky-500/25 flex items-center justify-center text-sky-600 dark:text-sky-400">
                                    <Briefcase className="w-4 h-4" />
                                </span>
                                {editingClient ? t('clients.modal_edit_title', 'Modifier Client') : t('clients.modal_add_title', 'Ajouter Nouveau Client')}
                            </h2>
                            <button type="button" onClick={handleCloseModal} className="w-8 h-8 rounded-full bg-white hover:bg-slate-100 dark:bg-slate-800 dark:hover:bg-slate-700 border border-slate-300/80 dark:border-slate-700 text-slate-500 flex items-center justify-center transition-colors cursor-pointer">
                                <X className="w-4 h-4" />
                            </button>
                        </div>
                        
                        <div className="p-6 bg-slate-50/50 dark:bg-slate-900/50 overflow-y-auto">
                            {similarMatches.length > 0 && (
                                <div className="mb-4 p-3 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-300/80 dark:border-amber-700/60">
                                    <div className="flex items-center gap-2 text-xs font-extrabold text-amber-800 dark:text-amber-300 mb-2">
                                        <AlertTriangle className="w-4 h-4 shrink-0" />
                                        <span>{t('clients.similar_warning_title', 'Client(s) similaire(s) déjà existant(s) dans la base :')}</span>
                                    </div>
                                    <div className="space-y-1.5">
                                        {similarMatches.slice(0, 3).map(match => (
                                            <div key={match.id} className="flex items-center justify-between gap-2 bg-white/80 dark:bg-slate-900/70 px-3 py-1.5 rounded-xl border border-amber-200/80 dark:border-amber-800/50">
                                                <div className="min-w-0">
                                                    <div className="text-xs font-bold text-slate-900 dark:text-white truncate">
                                                        {match.name}
                                                        <span className="ml-1.5 font-normal text-slate-500">({match.work_orders_count} {t('clients.merge_orders_short', 'devis')})</span>
                                                    </div>
                                                    <div className="text-[11px] text-slate-500 truncate">
                                                        {[match.cui, match.phone, match.email].filter(Boolean).join(' · ') || t('clients.merge_no_contact', 'Sans contact')}
                                                    </div>
                                                </div>
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        const fullClient = clients.find(c => c.id === match.id)
                                                        if (fullClient) {
                                                            handleOpenModal(fullClient)
                                                        } else {
                                                            handleCloseModal()
                                                            navigate(`/admin/clients/${match.id}`)
                                                        }
                                                    }}
                                                    className="px-2.5 py-1 rounded-full bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-bold whitespace-nowrap cursor-pointer shrink-0"
                                                >
                                                    {t('clients.use_existing_btn', 'Ouvrir')}
                                                </button>
                                            </div>
                                        ))}
                                    </div>
                                </div>
                            )}
                            <form onSubmit={handleSubmit} className="space-y-4">
                                {/* Toggle Fizica/Juridica */}
                                <div className="flex gap-2 mb-4 bg-slate-100 dark:bg-slate-800 p-1 rounded-full">
                                    <button type="button" onClick={() => setFormData({...formData, client_type: 'juridica'})}
                                        className={`flex-1 px-4 h-8 rounded-full text-xs font-bold transition-all ${formData.client_type === 'juridica' ? 'bg-indigo-600 text-white shadow-sm' : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'}`}>
                                        {t('clients.legal_entity', 'Personne Morale')}
                                    </button>
                                    <button type="button" onClick={() => setFormData({...formData, client_type: 'fizica'})}
                                        className={`flex-1 px-4 h-8 rounded-full text-xs font-bold transition-all ${formData.client_type === 'fizica' ? 'bg-indigo-600 text-white shadow-sm' : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'}`}>
                                        {t('clients.individual', 'Personne Physique')}
                                    </button>
                                </div>

                                {formData.client_type === 'juridica' ? (
                                    <>
                                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                                            <div className="sm:col-span-2">
                                                <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1 ml-1">{t('clients.company_name', 'Nom de la Société')} *</label>
                                                <input
                                                    type="text" required
                                                    className="w-full px-4 h-10 text-sm rounded-full border border-slate-200 dark:border-slate-700 focus:ring-2 focus:ring-indigo-500 bg-white dark:bg-slate-900 text-slate-900 dark:text-white outline-none transition-all shadow-sm"
                                                    value={formData.name} onChange={e => setFormData({...formData, name: e.target.value})}
                                                />
                                            </div>
                                            <div>
                                                <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1 ml-1">{t('clients.country', 'Pays')}</label>
                                                <select
                                                    className="w-full px-4 h-10 text-sm rounded-full border border-slate-200 dark:border-slate-700 focus:ring-2 focus:ring-indigo-500 bg-white dark:bg-slate-900 text-slate-900 dark:text-white outline-none transition-all shadow-sm"
                                                    value={formData.country} onChange={e => setFormData({...formData, country: e.target.value})}
                                                >
                                                    <option value="RO">România</option>
                                                    <option value="FR">France</option>
                                                    <option value="BE">Belgique</option>
                                                    <option value="NL">Nederland</option>
                                                    <option value="DE">Deutschland</option>
                                                    <option value="IT">Italia</option>
                                                    <option value="ES">España</option>
                                                    <option value="GB">United Kingdom</option>
                                                </select>
                                            </div>
                                        </div>
                                        <div className="grid grid-cols-2 gap-4">
                                            <div>
                                                <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1 ml-1">
                                                    {formData.country === 'RO' ? 'CUI' : 'VAT Number (TVA)'}
                                                </label>
                                                <div className="relative flex items-center">
                                                    <input 
                                                        type="text" 
                                                        className="w-full pl-4 pr-20 h-10 text-sm rounded-full border border-slate-200 dark:border-slate-700 focus:ring-2 focus:ring-indigo-500 bg-white dark:bg-slate-900 text-slate-900 dark:text-white outline-none transition-all shadow-sm" 
                                                        value={formData.cui} 
                                                        onChange={e => setFormData({...formData, cui: e.target.value})}
                                                        onKeyDown={e => {
                                                            if (e.key === 'Enter') {
                                                                e.preventDefault();
                                                                if (formData.country === 'BE') handleKboSearch();
                                                                else handleViesSearch();
                                                            }
                                                        }}
                                                    />
                                                    <div className="absolute right-1 top-1 bottom-1 flex gap-1">
                                                        <button 
                                                            type="button"
                                                            onClick={handleViesSearch}
                                                            disabled={isSearchingVies || !formData.cui}
                                                            className="w-8 flex items-center justify-center rounded-full bg-slate-100 dark:bg-slate-800 text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 dark:hover:bg-indigo-900/30 transition-colors disabled:opacity-50"
                                                            title={t('clients.search_vies', 'Rechercher entreprise dans VIES')}
                                                        >
                                                            {isSearchingVies ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
                                                        </button>
                                                        {formData.country === 'BE' && (
                                                            <button 
                                                                type="button"
                                                                onClick={handleKboSearch}
                                                                disabled={isSearchingKbo || !formData.cui}
                                                                className="w-8 flex items-center justify-center rounded-full bg-amber-50 text-amber-600 hover:text-amber-700 hover:bg-amber-100 transition-colors disabled:opacity-50 font-bold text-[9px]"
                                                                title={t('clients.search_kbo', 'Rechercher dans BCE (Belgique)')}
                                                            >
                                                                {isSearchingKbo ? <Loader2 className="w-4 h-4 animate-spin" /> : "KBO"}
                                                            </button>
                                                        )}
                                                    </div>
                                                </div>
                                            </div>
                                            <div>
                                                <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1 ml-1">
                                                    {formData.country === 'RO' ? t('clients.reg_com', "N° d'entreprise") : 'Registration Number'}
                                                </label>
                                                <input type="text" className="w-full px-4 h-10 text-sm rounded-full border border-slate-200 dark:border-slate-700 focus:ring-2 focus:ring-indigo-500 bg-white dark:bg-slate-900 text-slate-900 dark:text-white outline-none transition-all shadow-sm" value={formData.reg_com} onChange={e => setFormData({...formData, reg_com: e.target.value})} />
                                            </div>
                                        </div>
                                        <div>
                                            <label className="flex items-center gap-2 cursor-pointer mb-3">
                                                <input type="checkbox" checked={showBankDetails} onChange={e => setShowBankDetails(e.target.checked)} className="w-4 h-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500" />
                                                <span className="text-sm font-medium text-slate-700 dark:text-slate-300">{t('clients.add_bank_details', 'Ajouter détails bancaires (Banque, IBAN, SWIFT)')}</span>
                                            </label>
                                            
                                            {showBankDetails && (
                                                <div className="space-y-4">
                                                    <div>
                                                        <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1 ml-1">{t('clients.bank_name', 'Nom de la Banque')}</label>
                                                        <input type="text" className="w-full px-4 h-10 text-sm rounded-full border border-slate-200 dark:border-slate-700 focus:ring-2 focus:ring-indigo-500 bg-white dark:bg-slate-900 text-slate-900 dark:text-white outline-none transition-all shadow-sm" value={formData.bank_name} onChange={e => setFormData({...formData, bank_name: e.target.value})} />
                                                    </div>
                                                    <div className="grid grid-cols-2 gap-4">
                                                        <div>
                                                            <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1 ml-1">IBAN</label>
                                                            <input type="text" className="w-full px-4 h-10 text-sm rounded-full border border-slate-200 dark:border-slate-700 focus:ring-2 focus:ring-indigo-500 bg-white dark:bg-slate-900 text-slate-900 dark:text-white outline-none transition-all shadow-sm" value={formData.iban} onChange={e => setFormData({...formData, iban: e.target.value})} />
                                                        </div>
                                                        <div>
                                                            <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1 ml-1">SWIFT</label>
                                                            <input type="text" className="w-full px-4 h-10 text-sm rounded-full border border-slate-200 dark:border-slate-700 focus:ring-2 focus:ring-indigo-500 bg-white dark:bg-slate-900 text-slate-900 dark:text-white outline-none transition-all shadow-sm" value={formData.swift} onChange={e => setFormData({...formData, swift: e.target.value})} />
                                                        </div>
                                                    </div>
                                                </div>
                                            )}
                                        </div>
                                    </>
                                ) : (
                                    <div className="grid grid-cols-2 gap-4">
                                        <div>
                                            <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1 ml-1">{t('clients.last_name', 'Nom')} *</label>
                                            <input type="text" required className="w-full px-4 h-10 text-sm rounded-full border border-slate-200 dark:border-slate-700 focus:ring-2 focus:ring-indigo-500 bg-white dark:bg-slate-900 text-slate-900 dark:text-white outline-none transition-all shadow-sm" value={formData.last_name} onChange={e => setFormData({...formData, last_name: e.target.value})} />
                                        </div>
                                        <div>
                                            <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1 ml-1">{t('clients.first_name', 'Prénom')} *</label>
                                            <input type="text" required className="w-full px-4 h-10 text-sm rounded-full border border-slate-200 dark:border-slate-700 focus:ring-2 focus:ring-indigo-500 bg-white dark:bg-slate-900 text-slate-900 dark:text-white outline-none transition-all shadow-sm" value={formData.first_name} onChange={e => setFormData({...formData, first_name: e.target.value})} />
                                        </div>
                                    </div>
                                )}

                                <div className="md:col-span-2">
                                    <label className="block text-xs font-bold text-slate-600 dark:text-slate-400 mb-1.5 uppercase tracking-wider">{t('clients.address_label', 'Adresse (Siège / Domicile)')}</label>
                                    <AddressAutocomplete 
                                        value={formData.address} 
                                        onChange={(addr, lat, lon) => {
                                            setFormData(p => ({
                                                ...p, 
                                                address: addr,
                                                ...(lat && lon ? { latitude: lat, longitude: lon } : {})
                                            }))
                                        }} 
                                        className="w-full px-4 h-10 text-sm rounded-full border border-slate-200 dark:border-slate-700 focus:ring-2 focus:ring-indigo-500 bg-white dark:bg-slate-900 text-slate-900 dark:text-white outline-none transition-all shadow-sm"
                                    />
                                </div>

                                <div className="bg-slate-50 dark:bg-slate-800/50 rounded-2xl border border-slate-200 dark:border-slate-700 overflow-hidden">
                                    <div className="flex items-center justify-between bg-slate-100 dark:bg-slate-800 p-3 border-b border-slate-200 dark:border-slate-700">
                                        <span className="text-xs font-bold text-slate-700 dark:text-slate-300 tracking-wider">
                                            {t('clients.gps_coords', 'COORDONNÉES GPS')}
                                        </span>
                                        <button type="button" onClick={handleDetectGPS} disabled={detecting}
                                            className="flex items-center gap-1.5 text-xs font-bold text-indigo-600 hover:text-indigo-700 disabled:opacity-50 transition-colors">
                                            <RotateCw className={`w-3.5 h-3.5 ${detecting ? 'animate-spin' : ''}`} />
                                            {detecting ? t('clients.detecting', 'Détection...') : t('clients.detect_auto', 'Détecter auto')}
                                        </button>
                                    </div>
                                    <div className="p-3">
                                        <MiniMapSelector latitude={formData.latitude} longitude={formData.longitude} onLocationChange={(lat, lon) => setFormData({...formData, latitude: lat, longitude: lon})} />
                                        <div className="grid grid-cols-2 gap-3 mt-3">
                                            <div>
                                                <label className="block text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-1 ml-1">{t('clients.latitude', 'Latitude')}</label>
                                                <input type="text" readOnly className="w-full px-3 py-2 text-xs bg-slate-100/50 text-slate-500 rounded-xl border border-slate-200 outline-none" value={formData.latitude || ''} placeholder={t('clients.latitude', 'Latitude')} />
                                            </div>
                                            <div>
                                                <label className="block text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-1 ml-1">{t('clients.longitude', 'Longitude')}</label>
                                                <input type="text" readOnly className="w-full px-3 py-2 text-xs bg-slate-100/50 text-slate-500 rounded-xl border border-slate-200 outline-none" value={formData.longitude || ''} placeholder={t('clients.longitude', 'Longitude')} />
                                            </div>
                                        </div>
                                    </div>
                                </div>

                                {formData.client_type === 'juridica' && (
                                    <div>
                                        <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1 ml-1">{t('clients.contact_person', 'Personne de Contact')}</label>
                                        <input
                                            type="text"
                                            className="w-full px-4 h-10 text-sm rounded-full border border-slate-200 dark:border-slate-700 focus:ring-2 focus:ring-indigo-500 bg-white dark:bg-slate-900 text-slate-900 dark:text-white outline-none transition-all shadow-sm"
                                            value={formData.contact_person}
                                            onChange={e => setFormData({...formData, contact_person: e.target.value})}
                                        />
                                    </div>
                                )}

                                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                                    <div>
                                        <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1 ml-1">{t('clients.phone', 'Téléphone')}</label>
                                        <input
                                            type="text"
                                            className="w-full px-4 h-10 text-sm rounded-full border border-slate-200 dark:border-slate-700 focus:ring-2 focus:ring-indigo-500 bg-white dark:bg-slate-900 text-slate-900 dark:text-white outline-none transition-all shadow-sm"
                                            value={formData.phone}
                                            onChange={e => setFormData({...formData, phone: e.target.value})}
                                        />
                                    </div>
                                    <div>
                                        <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1 ml-1">{t('clients.email', 'Email')}</label>
                                        <input
                                            type="email"
                                            className="w-full px-4 h-10 text-sm rounded-full border border-slate-200 dark:border-slate-700 focus:ring-2 focus:ring-indigo-500 bg-white dark:bg-slate-900 text-slate-900 dark:text-white outline-none transition-all shadow-sm"
                                            value={formData.email}
                                            onChange={e => setFormData({...formData, email: e.target.value})}
                                        />
                                    </div>
                                    <div>
                                        <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1 ml-1">{t('clients.preferred_lang', 'Langue Préférée')}</label>
                                        <select
                                            className="w-full px-4 h-10 text-sm rounded-full border border-slate-200 dark:border-slate-700 focus:ring-2 focus:ring-indigo-500 bg-white dark:bg-slate-900 text-slate-900 dark:text-white outline-none transition-all shadow-sm"
                                            value={formData.preferred_language}
                                            onChange={e => setFormData({...formData, preferred_language: e.target.value})}
                                        >
                                            <option value="ro">Română</option>
                                            <option value="en">English</option>
                                            <option value="fr">Français</option>
                                            <option value="de">Deutsch</option>
                                            <option value="nl">Nederlands</option>
                                            <option value="ru">Русский</option>
                                        </select>
                                    </div>
                                </div>

                                <div className="pt-2 flex justify-end gap-3 mt-6">
                                    <button
                                        type="button"
                                        onClick={handleCloseModal}
                                        className="px-5 h-10 rounded-full text-sm font-bold text-slate-700 dark:text-slate-300 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors"
                                    >
                                        {t('common.cancel', 'Annuler')}
                                    </button>
                                    <button
                                        type="submit"
                                        disabled={isSubmitting}
                                        className="px-5 h-10 rounded-full text-sm font-bold text-white shadow-sm shadow-indigo-600/20 transition-all flex items-center gap-2 disabled:opacity-70 disabled:cursor-not-allowed hover:brightness-110"
                                        style={{ backgroundColor: tenant?.primary_color || '#4f46e5' }}
                                    >
                                        {isSubmitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
                                        {t('common.save', 'Enregistrer')}
                                    </button>
                                </div>
                            </form>
                        </div>
                    </div>
                </div>
            , document.body)}

            {/* Modal Delete — Apple HIG Alert */}
            {deleteModal.show && createPortal(
                <div className="fixed inset-0 bg-slate-950/45 backdrop-blur-md z-[100000] flex items-center justify-center p-4 animate-in fade-in duration-200" onClick={() => setDeleteModal({ show: false, id: null, name: '' })}>
                    <div className="w-full max-w-[360px] rounded-[24px] bg-[#F2F4F8] dark:bg-slate-900 text-slate-900 dark:text-white backdrop-blur-3xl saturate-150 border-[1.5px] border-slate-300/95 dark:border-slate-600/85 ring-1 ring-slate-900/10 dark:ring-white/10 shadow-[0_28px_64px_-12px_rgba(15,23,42,0.38),0_8px_24px_-4px_rgba(15,23,42,0.18),inset_0_1px_0_rgba(255,255,255,0.95)] p-3.5 overflow-hidden text-center" onClick={e => e.stopPropagation()}>
                        <div className="rounded-[16px] bg-white dark:bg-slate-800/90 border border-slate-200/90 dark:border-slate-700/85 shadow-[0_1px_2px_rgba(15,23,42,0.05)] p-5">
                            <div className="w-12 h-12 rounded-full bg-rose-500/15 dark:bg-rose-500/20 border border-rose-500/25 flex items-center justify-center mx-auto mb-3.5">
                                <Trash2 className="w-6 h-6 text-rose-600 dark:text-rose-400" />
                            </div>
                            <h3 className="text-[17px] font-bold tracking-tight text-slate-900 dark:text-white leading-snug">{t('clients.delete_title', 'Supprimer le Client')}</h3>
                            <p className="text-slate-500 dark:text-slate-400 text-[13.5px] mt-1.5 leading-relaxed">
                                {t('clients.delete_confirm', 'Êtes-vous sûr de vouloir supprimer le client')} <span className="font-semibold text-slate-800 dark:text-slate-200">{deleteModal.name}</span> ?
                            </p>
                        </div>
                        <div className="flex gap-2.5 mt-3">
                            <button
                                type="button"
                                onClick={() => setDeleteModal({ show: false, id: null, name: '' })}
                                className="flex-1 h-10 px-4 rounded-[14px] text-[13.5px] font-semibold text-slate-700 dark:text-slate-200 bg-white hover:bg-slate-100 dark:bg-slate-800 dark:hover:bg-slate-700 border border-slate-300/90 dark:border-slate-600/80 transition-all cursor-pointer"
                            >
                                {t('common.cancel', 'Annuler')}
                            </button>
                            <button
                                type="button"
                                onClick={handleDelete}
                                className="flex-1 h-10 px-4 rounded-[14px] text-[13.5px] font-semibold text-white bg-rose-600 hover:bg-rose-700 shadow-sm shadow-rose-600/20 transition-all cursor-pointer"
                            >
                                {t('common.delete', 'Supprimer')}
                            </button>
                        </div>
                    </div>
                </div>
            , document.body)}

            {/* Duplicates & Safe Merge Modal */}
            <ClientDuplicatesModal
                isOpen={showDuplicatesModal}
                onClose={() => { setShowDuplicatesModal(false); setManualMergeIds(null); }}
                onClientsChanged={handleAfterMerge}
                manualClientIds={manualMergeIds}
            />
        </div>
    )
}
