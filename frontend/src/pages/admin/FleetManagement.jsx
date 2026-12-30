import { useState, useEffect, useCallback } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import api from '../../lib/api'
import DataTable from '../../components/DataTable'
import ConfirmModal from '../../components/ConfirmModal'
import { Loader2, X, Plus, Edit2, Trash2, Building2, Users, CalendarClock, UploadCloud, FileText, Check as CheckIcon, BarChart2, Download, Paperclip, ExternalLink, Search, Car, Truck } from 'lucide-react'
import { useTenantStore } from '../../store/tenantStore'

const getSafeDocs = (vehicleOrDocs) => {
    if (!vehicleOrDocs) return [];
    const raw = (typeof vehicleOrDocs === 'object' && vehicleOrDocs !== null && 'documents' in vehicleOrDocs)
        ? vehicleOrDocs.documents
        : vehicleOrDocs;
    if (Array.isArray(raw)) return raw;
    if (typeof raw === 'string') {
        try {
            const parsed = JSON.parse(raw);
            return Array.isArray(parsed) ? parsed : [];
        } catch {
            return [];
        }
    }
    return [];
};

const VEHICLE_TYPES = ['car', 'van', 'truck', 'excavator', 'grader', 'compactor', 'pile_driver', 'concrete_mixer', 'tractor_trailer', 'forklift', 'telehandler', 'cherry_picker', 'crane_truck', 'crane', 'pickup_4x4', 'mobile_workshop', 'generator', 'other']
const VEHICLE_STATUSES = ['active', 'service', 'inactive']

const STATUS_COLORS = {
    active: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-900/30 dark:text-emerald-400 dark:border-emerald-800',
    service: 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-900/30 dark:text-amber-400 dark:border-amber-800',
    inactive: 'bg-slate-100 text-slate-500 border-slate-200 dark:bg-slate-700 dark:text-slate-400 dark:border-slate-600',
}

export default function FleetManagement() {
    const { t } = useTranslation()
    const { tenant } = useTenantStore()
    const [vehicles, setVehicles] = useState([])
    const [sites, setSites] = useState([])
    const [users, setUsers] = useState([])
    const [categories, setCategories] = useState([])
    const [loading, setLoading] = useState(true)
    const [error, setError] = useState(null)
    const [success, setSuccess] = useState(null)
    const [confirmModal, setConfirmModal] = useState({ isOpen: false, title: '', message: '', action: null })


    // Modal state
    const [showModal, setShowModal] = useState(false)
    const [modalError, setModalError] = useState(null)
    const [editingVehicle, setEditingVehicle] = useState(null)
    const [activeTab, setActiveTab] = useState('info') // 'info' | 'sites' | 'drivers'
    const [saving, setSaving] = useState(false)

    // Form state
    const [form, setForm] = useState({
        name: '', plate_number: '', chassis_number: '', type: 'van', year: new Date().getFullYear(), status: 'active', sand_capacity_tons: '', daily_fixed_cost_eur: '', notes: ''
    })
    const [selectedSiteIds, setSelectedSiteIds] = useState([])
    const [selectedUserIds, setSelectedUserIds] = useState([])
    const [siteSearch, setSiteSearch] = useState('')
    const [userSearch, setUserSearch] = useState('')
    const [mainTab, setMainTab] = useState('cars') // 'cars' | 'equipment' | 'report' | 'categories'
    const CAR_TYPES = ['car', 'van', 'pickup_4x4', 'truck'] // Fallback legacy types
    const [showLogModal, setShowLogModal] = useState(false)
    const [logEquipment, setLogEquipment] = useState(null)
    const [logForm, setLogForm] = useState({ date: new Date().toISOString().split('T')[0], site_id: '', operator_id: '', is_used: true, refueled: false, refuel_liters: '', notes: '' })
    
    // Document upload modal
    const [showDocModal, setShowDocModal] = useState(false)
    const [editingDocId, setEditingDocId] = useState(null)
    const [docFile, setDocFile] = useState(null)
    const [docForm, setDocForm] = useState({ name: '', expiry_date: '' })
    const [uploadingDoc, setUploadingDoc] = useState(false)
    const [searchQuery, setSearchQuery] = useState('')
    const [catSearchQuery, setCatSearchQuery] = useState('')
    const [filterSiteId, setFilterSiteId] = useState('')

    // Fleet report
    const [reportData, setReportData] = useState([])
    const [reportLoading, setReportLoading] = useState(false)
    const [reportDateFrom, setReportDateFrom] = useState(() => {
        const d = new Date(); d.setDate(1); return d.toISOString().split('T')[0]
    })
    const [reportDateTo, setReportDateTo] = useState(() => new Date().toISOString().split('T')[0])

    // Categories
    const [showCatModal, setShowCatModal] = useState(false)
    const [editingCat, setEditingCat] = useState(null)
    const [catForm, setCatForm] = useState({ name: '', group: 'equipment', icon: 'tractor' })
    const [savingCat, setSavingCat] = useState(false)

    const fetchReport = useCallback(async () => {
        setReportLoading(true)
        try {
            const res = await api.get('/admin/vehicles/fleet-report', { params: { date_from: reportDateFrom, date_to: reportDateTo } })
            setReportData(res.data || [])
        } catch (e) {
            console.error(e)
        } finally {
            setReportLoading(false)
        }
    }, [reportDateFrom, reportDateTo])

    const filteredVehicles = vehicles.filter(v => {
        const cat = categories.find(c => c.name === v.type);
        const group = cat ? cat.group : (CAR_TYPES.includes(v.type) ? 'car' : 'equipment');
        return mainTab === 'cars' ? group === 'car' : group === 'equipment';
    }).filter(v => 
        !searchQuery || 
        v.name.toLowerCase().includes(searchQuery.toLowerCase()) || 
        (v.plate_number && v.plate_number.toLowerCase().includes(searchQuery.toLowerCase())) ||
        (v.chassis_number && v.chassis_number.toLowerCase().includes(searchQuery.toLowerCase()))
    ).filter(v => !filterSiteId || (v.site_ids && v.site_ids.includes(filterSiteId)))

    const filteredSites = sites.filter(s => (s.name || '').toLowerCase().includes(siteSearch.toLowerCase()) || (s.county || '').toLowerCase().includes(siteSearch.toLowerCase()))
    
    // Filter users dynamically based on selected sites
    const validUserIds = new Set();
    if (selectedSiteIds.length > 0) {
        selectedSiteIds.forEach(siteId => {
            const site = sites.find(s => s.id === siteId);
            if (site && site.assigned_worker_ids) {
                site.assigned_worker_ids.forEach(id => validUserIds.add(id));
            }
        });
    }
    
    const filteredUsers = users.filter(u => {
        // Must be in the valid user set if any sites are selected
        if (selectedSiteIds.length > 0 && !validUserIds.has(u.id)) return false;
        
        return `${u.first_name} ${u.last_name} ${u.employee_code}`.toLowerCase().includes(userSearch.toLowerCase());
    })

    const filteredCategories = categories.filter(c =>
        c.name.toLowerCase().includes(catSearchQuery.toLowerCase())
    )
    const [deleteTarget, setDeleteTarget] = useState(null)
    const [previewDoc, setPreviewDoc] = useState(null)

    const fetchAll = useCallback(async () => {
        setLoading(true)
        try {
            const [vRes, sRes, uRes, cRes] = await Promise.all([
                api.get('/admin/vehicles', { params: { page_size: 1000 } }),
                api.get('/admin/sites/', { params: { page_size: 1000 } }),
                api.get('/admin/users/', { params: { is_active: true, page_size: 1000 } }),
                api.get('/admin/fleet-categories')
            ])
            setVehicles(Array.isArray(vRes.data?.vehicles) ? vRes.data.vehicles : (Array.isArray(vRes.data) ? vRes.data : []))
            setSites(Array.isArray(sRes.data?.sites) ? sRes.data.sites : (Array.isArray(sRes.data) ? sRes.data : []))
            setUsers(Array.isArray(uRes.data?.users) ? uRes.data.users : (Array.isArray(uRes.data) ? uRes.data : []))
            setCategories(cRes.data || [])
            setError(null)
        } catch (e) {
            setError(t('fleet.errors.load'))
        } finally {
            setLoading(false)
        }
    }, [])

    useEffect(() => { fetchAll() }, [fetchAll])

    useEffect(() => {
        if (mainTab === 'report') {
            fetchReport()
        }
    }, [mainTab, reportDateFrom, reportDateTo, fetchReport])

    const openAdd = () => {
        setEditingVehicle(null)
        setForm({ name: '', plate_number: '', chassis_number: '', imei: '', flespi_device_id: '', type: mainTab === 'cars' ? 'van' : 'excavator', year: new Date().getFullYear(), status: 'active', sand_capacity_tons: '', daily_fixed_cost_eur: '', notes: '' })
        setSelectedSiteIds([])
        setSelectedUserIds([])
        setActiveTab('info')
        setShowModal(true)
    }

    const openEdit = (v, initialTab = 'info') => {
        setEditingVehicle(v)
        setForm({ name: v.name, plate_number: v.plate_number || '', chassis_number: v.chassis_number || '', imei: v.imei || '', flespi_device_id: v.flespi_device_id || '', type: v.type || 'van', year: v.year || new Date().getFullYear(), status: v.status || 'active', sand_capacity_tons: v.sand_capacity_tons ?? '', daily_fixed_cost_eur: v.daily_fixed_cost_eur ?? '', notes: v.notes || '' })
        setSelectedSiteIds((v.site_ids || []))
        setSelectedUserIds((v.user_ids || []))
        setActiveTab(initialTab)
        setShowModal(true)
    }

    const handleSave = async () => {
        if (!form.name.trim()) return
        setSaving(true)
        try {
            const parsedFlespi = form.flespi_device_id ? parseInt(form.flespi_device_id, 10) : null;
            const parsedYear = form.year ? parseInt(form.year, 10) : null;
            const parsedSandCap = form.sand_capacity_tons !== '' && form.sand_capacity_tons !== null && form.sand_capacity_tons !== undefined
                ? parseFloat(String(form.sand_capacity_tons).replace(',', '.'))
                : null;
            const parsedDailyCost = form.daily_fixed_cost_eur !== '' && form.daily_fixed_cost_eur !== null && form.daily_fixed_cost_eur !== undefined
                ? parseFloat(String(form.daily_fixed_cost_eur).replace(',', '.'))
                : null;
            
            const payload = { 
                ...form, 
                site_ids: selectedSiteIds, 
                user_ids: selectedUserIds,
                flespi_device_id: isNaN(parsedFlespi) ? null : parsedFlespi,
                year: isNaN(parsedYear) ? null : parsedYear,
                sand_capacity_tons: (parsedSandCap !== null && !isNaN(parsedSandCap) && parsedSandCap > 0) ? parsedSandCap : null,
                daily_fixed_cost_eur: (parsedDailyCost !== null && !isNaN(parsedDailyCost) && parsedDailyCost > 0) ? parsedDailyCost : null,
                imei: form.imei?.trim() || null,
                plate_number: form.plate_number?.trim() || null,
                chassis_number: form.chassis_number?.trim() || null
            }
            if (editingVehicle) {
                await api.put(`/admin/vehicles/${editingVehicle.id}`, payload)
            } else {
                await api.post('/admin/vehicles', payload)
            }
            setShowModal(false)
            setModalError(null)
            fetchAll()
        } catch (e) {
            console.error("Save Vehicle Error:", e);
            setModalError(e?.response?.data?.detail || t('fleet.errors.save', 'Erreur lors de la sauvegarde'));
        } finally {
            setSaving(false)
        }
    }

    const handleDelete = async () => {
        if (!deleteTarget) return
        try {
            await api.delete(`/admin/vehicles/${deleteTarget.id}`)
            setDeleteTarget(null)
            fetchAll()
        } catch { setError(t('fleet.errors.delete', 'Erreur lors de la suppression')) }
    }

    const handleSaveCat = async () => {
        if (!catForm.name.trim()) return
        setSavingCat(true)
        try {
            if (editingCat) {
                await api.put(`/admin/fleet-categories/${editingCat.id}`, catForm)
            } else {
                await api.post('/admin/fleet-categories', catForm)
            }
            setShowCatModal(false)
            setSuccess(t('fleet.cat_saved', 'Catégorie enregistrée avec succès!'))
            setTimeout(() => setSuccess(null), 3000)
            fetchAll()
        } catch (e) {
            setError(e.response?.data?.detail || t('fleet.errors.cat_save', "Erreur d'enregistrement de la catégorie"))
        } finally {
            setSavingCat(false)
        }
    }

    const handleDeleteCat = (id) => {
        setConfirmModal({
            isOpen: true,
            title: t('common.delete_confirm', 'Confirmation de suppression'),
            message: t('fleet.del_cat_confirm', 'Voulez-vous vraiment supprimer cette catégorie ?'),
            action: async () => {
                try {
                    await api.delete(`/admin/fleet-categories/${id}`)
                    setSuccess(t('fleet.cat_deleted', 'Catégorie supprimée avec succès!'))
                    setTimeout(() => setSuccess(null), 3000)
                    fetchAll()
                } catch (e) {
                    setError(e.response?.data?.detail || t('fleet.cat_del_error', 'Erreur lors de la suppression'))
                }
            }
        })
    }

    const toggleId = (id, list, setList) => {
        setList(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id])
    }

    const handleSaveLog = async () => {
        try {
            await api.post(`/admin/vehicles/equipment-logs`, {
                vehicle_id: logEquipment.id,
                site_id: logForm.site_id || null,
                operator_id: logForm.operator_id || null,
                date: logForm.date,
                is_used: logForm.is_used,
                refueled: logForm.refueled,
                refuel_liters: logForm.refueled ? parseFloat(logForm.refuel_liters || 0) : 0,
                notes: logForm.notes
            })
            setShowLogModal(false)
            setLogEquipment(null)
            fetchAll()
        } catch (e) {
            setError(t('fleet.errors.log_save', 'Erreur de sauvegarde de pointage machine: ') + (e.response?.data?.detail || e.message))
        }
    }

    const handleUploadDoc = async () => {
        if (!docFile || !editingVehicle) return
        setUploadingDoc(true)
        const fd = new FormData()
        fd.append('file', docFile)
        if (docForm.name) fd.append('custom_name', docForm.name)
        if (docForm.expiry_date) fd.append('expiry_date', docForm.expiry_date)

        try {
            const res = await api.post(`/admin/vehicles/${editingVehicle.id}/upload-document`, fd, { headers: { 'Content-Type': 'multipart/form-data'} })
            setEditingVehicle(res.data)
            fetchAll()
            setShowDocModal(false)
            setDocFile(null)
            setDocForm({ name: '', expiry_date: '' })
            setSuccess(t('fleet.doc_uploaded', 'Document téléchargé avec succès!'))
            setTimeout(() => setSuccess(null), 3500)
        } catch (err) {
            setError(t('fleet.errors.doc_upload', 'Erreur de téléchargement du document: ') + (err.response?.data?.detail || err.message))
        } finally {
            setUploadingDoc(false)
        }
    }

    const handleSaveDocEdit = async () => {
        if (!editingVehicle || !editingDocId) return;
        setUploadingDoc(true);
        try {
            const currentDocs = getSafeDocs(editingVehicle);
            const updatedDocs = currentDocs.map(d => {
                if (d.id === editingDocId) {
                    return { ...d, name: docForm.name, expiry_date: docForm.expiry_date || null };
                }
                return d;
            });
            const res = await api.put(`/admin/vehicles/${editingVehicle.id}`, { documents: updatedDocs });
            setEditingVehicle(res.data);
            fetchAll();
            setShowDocModal(false);
            setEditingDocId(null);
            setDocForm({ name: '', expiry_date: '' });
            setSuccess(t('fleet.doc_updated', 'Document mis à jour avec succès!'));
            setTimeout(() => setSuccess(null), 3000);
        } catch (e) {
            setError(t('fleet.errors.doc_update', 'Erreur de mise à jour du document : ') + (typeof e.response?.data?.detail === 'string' ? e.response.data.detail : t('common.invalid_data', 'Données invalides')));
        } finally {
            setUploadingDoc(false);
        }
    };

    const handleDeleteDoc = (docId) => {
        setConfirmModal({
            isOpen: true,
            title: t('common.delete_confirm', 'Confirmation de suppression'),
            message: t('fleet.del_doc_confirm', 'Voulez-vous vraiment supprimer ce document ?'),
            action: async () => {
                try {
                    const currentDocs = getSafeDocs(editingVehicle);
                    const updatedDocs = currentDocs.filter(d => d.id !== docId);
                    const res = await api.put(`/admin/vehicles/${editingVehicle.id}`, { documents: updatedDocs });
                    setEditingVehicle(res.data);
                    fetchAll();
                    setSuccess(t('fleet.doc_deleted', 'Document supprimé avec succès!'));
                    setTimeout(() => setSuccess(null), 3000);
                } catch (e) {
                    setError(t('fleet.doc_del_error', 'Erreur de suppression du document : ') + (typeof e.response?.data?.detail === 'string' ? e.response.data.detail : ''));
                }
            }
        });
    };

    const columns = [
        {
            key: 'name', label: t('common.name'), sortable: true,
            render: (v) => (
                <div>
                    <div className="flex items-center gap-1.5 flex-wrap">
                        <p className="font-semibold text-slate-800 dark:text-slate-100">{v.name}</p>
                        {Number(v.sand_capacity_tons) > 0 && (
                            <span className="inline-flex items-center px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 text-amber-800 border border-amber-200 dark:bg-amber-900/30 dark:text-amber-300 dark:border-amber-700/60 tabular-nums whitespace-nowrap">
                                {Number(v.sand_capacity_tons)} T
                            </span>
                        )}
                    </div>
                    <div className="flex items-center gap-1.5 mt-0.5 w-full max-w-[220px]">
                        {v.plate_number && <p className="text-[11px] font-semibold text-slate-500 shrink-0">{v.plate_number}</p>}
                        {v.chassis_number && <p className="text-[11px] font-semibold text-slate-400 truncate flex-1 min-w-0" title={v.chassis_number}>SN: {v.chassis_number}</p>}
                    </div>
                </div>
            )
        },
        {
            key: 'type', label: t('fleet.type'), sortable: true,
            render: (v) => (
                <div className="flex flex-col gap-1.5 items-start">
                    <span className="text-slate-700 dark:text-slate-200 font-medium text-sm">{t(`fleet.types.${v.type}`, v.type)}</span>
                    <span className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-semibold border ${STATUS_COLORS[v.status] || STATUS_COLORS.inactive}`}>
                        {t(`fleet.statuses.${v.status}`)}
                    </span>
                </div>
            )
        },
        { key: 'year', label: t('fleet.year'), sortable: true },
        ...(tenant?.has_sites ? [{
            key: 'site_ids', label: t('fleet.allocated_sites', 'Chantiers alloués'),
            render: (v) => {
                const vehicleSites = (v.site_ids || []).map(id => sites.find(s => s.id === id)).filter(Boolean)
                if (vehicleSites.length === 0) return <span className="text-slate-300 dark:text-slate-600">—</span>
                if (vehicleSites.length === 1) return <button onClick={() => navigate('/admin/sites', { state: { openSiteId: vehicleSites[0].id } })} className="text-blue-600 dark:text-blue-400 hover:underline text-sm font-medium text-left">{vehicleSites[0].name}</button>
                return (
                    <div className="flex flex-col gap-0.5">
                        <button onClick={() => navigate('/admin/sites', { state: { openSiteId: vehicleSites[0].id } })} className="text-blue-600 dark:text-blue-400 hover:underline text-sm font-medium text-left">{vehicleSites[0].name}</button>
                        <span className="text-xs text-slate-400">+{vehicleSites.length - 1} {t('fleet.other_sites', 'autres chantiers')}</span>
                    </div>
                )
            }
        }] : [{
            key: 'imei', label: 'IMEI GPS',
            render: (v) => v.imei ? <span className="text-sm tabular-nums font-medium text-slate-700 dark:text-slate-300">{v.imei}</span> : <span className="text-slate-300 dark:text-slate-600">—</span>
        }]),
        {
            key: 'user_ids', label: t('fleet.drivers', 'Chauffeurs'),
            render: (v) => {
                const count = v.user_ids?.length || 0
                if (count === 0) return <span className="text-slate-500 dark:text-slate-400 text-sm">—</span>
                
                const uList = v.user_ids.map(id => users.find(u => u.id === id)).filter(Boolean)
                if (uList.length === 0) return <span className="text-slate-500 dark:text-slate-400 text-sm">—</span>
                
                if (uList.length === 1) {
                    const u = uList[0]
                    return (
                        <div 
                            className="flex items-center gap-2 cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/50 p-1 -ml-1 rounded transition-colors"
                            onClick={(e) => { e.stopPropagation(); navigate(`/admin/employees/${u.id}`); }}
                        >
                            {u.avatar_path ? (
                                <img src={u.avatar_path.startsWith('http') ? u.avatar_path : `${import.meta.env.VITE_API_URL?.replace('/api', '') || ''}${u.avatar_path}`} alt="" className="w-6 h-6 rounded-full object-cover ring-1 ring-slate-200 dark:ring-slate-700" onError={e => { e.target.style.display = 'none' }} />
                            ) : (
                                <div className="w-6 h-6 rounded-full bg-blue-100 dark:bg-blue-900/30 flex items-center justify-center text-[10px] font-bold text-blue-600 dark:text-blue-400 ring-1 ring-blue-200 dark:ring-blue-800">
                                    {u.first_name?.charAt(0)}{u.last_name?.charAt(0)}
                                </div>
                            )}
                            <span className="text-blue-600 dark:text-blue-400 hover:underline text-sm font-medium">{`${u.first_name} ${u.last_name}`}</span>
                        </div>
                    )
                }

                return (
                    <div className="flex items-center gap-2">
                        <div className="flex -space-x-2">
                            {uList.slice(0, 3).map((u, i) => (
                                u.avatar_path ? (
                                    <img key={i} src={u.avatar_path.startsWith('http') ? u.avatar_path : `${import.meta.env.VITE_API_URL?.replace('/api', '') || ''}${u.avatar_path}`} alt="" className="w-6 h-6 rounded-full object-cover ring-2 ring-white dark:ring-slate-900 relative" style={{ zIndex: 3 - i }} onError={e => { e.target.style.display = 'none' }} />
                                ) : (
                                    <div key={i} className="w-6 h-6 rounded-full bg-blue-100 dark:bg-blue-900/30 flex items-center justify-center text-[10px] font-bold text-blue-600 dark:text-blue-400 ring-2 ring-white dark:ring-slate-900 relative" style={{ zIndex: 3 - i }}>
                                        {u.first_name?.charAt(0)}{u.last_name?.charAt(0)}
                                    </div>
                                )
                            ))}
                        </div>
                        <span className="text-slate-500 dark:text-slate-400 text-xs font-medium">({count})</span>
                    </div>
                )
            }
        },
        {
            key: 'docs', label: t('common.documents', 'Documents'),
            render: (v) => {
                const docs = getSafeDocs(v);
                const docsCount = docs.length;
                if (docsCount === 0) return <span className="text-slate-300 dark:text-slate-600">—</span>;
                
                let closestDoc = null;
                let daysLeft = null;
                const now = new Date();
                
                docs.forEach(doc => {
                    if (doc.expiry_date) {
                        const exp = new Date(doc.expiry_date);
                        const diffTime = exp - now;
                        const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
                        
                        if (closestDoc === null || diffDays < daysLeft) {
                            closestDoc = doc;
                            daysLeft = diffDays;
                        }
                    }
                });

                let displayDoc = closestDoc || docs[0];

                return (
                    <button 
                        onClick={(e) => { 
                            e.stopPropagation(); 
                            if (docsCount === 1) {
                                setPreviewDoc({url: docs[0].url, name: docs[0].name})
                            } else {
                                openEdit(v, 'documents'); 
                            }
                        }} 
                        className="flex flex-col items-start gap-1 p-1.5 hover:bg-slate-50 dark:hover:bg-slate-800/50 rounded-lg transition-colors text-left w-full max-w-[180px] -ml-1.5"
                        title={docsCount > 1 ? t('fleet.view_all_docs', 'Voir tous les {{count}} documents', { count: docsCount }) : t('fleet.view_doc', 'Voir le document')}
                    >
                        <div className="flex items-center gap-1.5 w-full">
                            <div className="p-1 bg-blue-50 dark:bg-blue-900/20 text-blue-600 dark:text-blue-400 rounded shrink-0">
                                <Paperclip className="w-3.5 h-3.5" />
                            </div>
                            <span className="text-xs font-semibold text-slate-700 dark:text-slate-300 truncate">
                                {displayDoc.name || t('fleet.attached_doc', 'Document atașat')}
                            </span>
                            {docsCount > 1 && (
                                <span className="text-[9px] font-bold bg-slate-200 dark:bg-slate-700 text-slate-600 dark:text-slate-300 px-1.5 py-0.5 rounded-full ml-auto shrink-0">
                                    +{docsCount - 1}
                                </span>
                            )}
                        </div>
                        
                        {displayDoc.expiry_date && daysLeft !== null && (
                            <div className="flex items-center gap-1.5 mt-0.5 pl-[26px]">
                                <span className="text-[10px] text-slate-500 dark:text-slate-400 font-medium whitespace-nowrap">
                                    {new Date(displayDoc.expiry_date).toLocaleDateString('ro-RO', {day: '2-digit', month: '2-digit', year: 'numeric'})}
                                </span>
                                <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded whitespace-nowrap ${daysLeft < 0 ? 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400' : daysLeft <= 30 ? 'bg-orange-100 text-orange-700 dark:bg-orange-900/30 dark:text-orange-400' : 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400'}`}>
                                    {daysLeft < 0 ? t('common.expired', 'Expiré') : `${daysLeft} ${t('common.days', 'jours')}`}
                                </span>
                            </div>
                        )}
                    </button>
                )
            }
        },
        {
            key: '_actions', label: t('common.actions'),
            render: (v) => (
                <div className="flex items-center justify-end gap-1">
                    {!CAR_TYPES.includes(v.type) && (
                        <button onClick={() => { setLogEquipment(v); setShowLogModal(true); setLogForm({ date: new Date().toISOString().split('T')[0], site_id: v.site_ids?.[0] || '', operator_id: v.user_ids?.[0] || '', is_used: true, refueled: false, refuel_liters: '', notes: '' }) }} className="p-1.5 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-full transition-colors text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-400" title={t('fleet.daily_timesheet', 'Pointage quotidien')}>
                            <CalendarClock className="w-4 h-4" />
                        </button>
                    )}
                    <button onClick={() => openEdit(v)} title={t('common.edit')} className="p-1.5 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-full transition-colors text-slate-400 hover:text-blue-600 dark:hover:text-blue-400">
                        <Edit2 className="w-4 h-4" />
                    </button>
                    <button onClick={() => setDeleteTarget(v)} title={t('common.delete')} className="p-1.5 hover:bg-red-100 dark:hover:bg-red-900/30 rounded-full transition-colors text-slate-400 hover:text-red-600 dark:hover:text-red-400">
                        <Trash2 className="w-4 h-4" />
                    </button>
                </div>
            )
        },
    ]

    const categoryColumns = [
        {
            key: 'name', label: t('common.name_uppercase', 'NOM'),
            render: (c) => (
                <div className="flex items-center gap-3">
                    <div className="w-8 h-8 rounded-lg bg-blue-50 dark:bg-blue-900/20 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0">
                        <Car className="w-4 h-4" />
                    </div>
                    <span className="font-bold text-slate-900 dark:text-white">{c.name}</span>
                </div>
            )
        },
        {
            key: 'group', label: t('common.group_uppercase', 'GROUPE'),
            render: (c) => (
                <span className="text-sm font-medium text-slate-600 dark:text-slate-400">
                    {c.group === 'car' ? t('fleet.car_fleet', 'Véhicule (Flotte)') : t('fleet.equipment', 'Engin / Équipement')}
                </span>
            )
        },
        {
            key: '_actions', label: t('common.actions'),
            render: (c) => (
                <div className="flex items-center justify-end gap-1">
                    <button onClick={() => { setEditingCat(c); setCatForm({ name: c.name, group: c.group, icon: c.icon || 'tractor' }); setShowCatModal(true); }} className="p-1.5 text-slate-400 hover:text-blue-600 dark:hover:text-blue-400 transition-colors">
                        <Edit2 className="w-4 h-4" />
                    </button>
                    <button onClick={() => handleDeleteCat(c.id)} className="p-1.5 text-slate-400 hover:text-red-600 dark:hover:text-red-400 transition-colors">
                        <Trash2 className="w-4 h-4" />
                    </button>
                </div>
            )
        }
    ]

    return (
        <div className="w-full space-y-5">
            {/* Page Title & Tabs */}
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                <div>
                    <div className="flex items-center gap-3">
                        <h1 className="text-[28px] font-black text-slate-900 dark:text-white tracking-tight leading-none">
                            {t('fleet.title', 'Gestion de la flotte')}
                        </h1>
                    </div>
                    <p className="text-[15.5px] font-medium text-slate-500 dark:text-slate-400 mt-1">
                        {t('fleet.subtitle', 'Véhicules, équipements et rapports de consommation')}
                    </p>
                </div>

                {/* Main Tabs */}
                <div className="inline-flex flex-wrap items-center gap-1.5 p-1 bg-slate-100/90 dark:bg-slate-800 rounded-full border border-slate-200/80 dark:border-slate-700 overflow-x-auto max-w-full">
                    <button
                        onClick={() => setMainTab('cars')}
                        className={`h-9.5 px-4 rounded-full text-[15px] font-bold transition-all flex items-center gap-2 whitespace-nowrap cursor-pointer ${mainTab === 'cars' ? 'bg-[color:var(--tenant-bg)] text-white shadow-sm' : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'}`}
                    >
                        {t('fleet.tab_cars', 'Voitures (Flotte)')}
                    </button>
                    <button
                        onClick={() => setMainTab('equipment')}
                        className={`h-9.5 px-4 rounded-full text-[15px] font-bold transition-all flex items-center gap-2 whitespace-nowrap cursor-pointer ${mainTab === 'equipment' ? 'bg-[color:var(--tenant-bg)] text-white shadow-sm' : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'}`}
                    >
                        {t('fleet.tab_equipment', 'Équipements')}
                    </button>
                    <button
                        onClick={() => { setMainTab('report'); fetchReport(); }}
                        className={`h-9.5 px-4 rounded-full text-[15px] font-bold transition-all flex items-center gap-2 whitespace-nowrap cursor-pointer ${mainTab === 'report' ? 'bg-[color:var(--tenant-bg)] text-white shadow-sm' : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'}`}
                    >
                        <BarChart2 className="w-4 h-4" />
                        {t('fleet.tab_report', 'Rapport de consommation')}
                    </button>
                    <button
                        onClick={() => setMainTab('categories')}
                        className={`h-9.5 px-4 rounded-full text-[15px] font-bold transition-all flex items-center gap-2 whitespace-nowrap cursor-pointer ${mainTab === 'categories' ? 'bg-[color:var(--tenant-bg)] text-white shadow-sm' : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'}`}
                    >
                        {t('fleet.tab_categories', 'Catégories / Types')}
                    </button>
                </div>
            </div>


            {error && (
                <div className="mb-4 p-4 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-xl text-red-700 dark:text-red-400 text-sm flex justify-between items-center">
                    <span>{error}</span>
                    <button onClick={() => setError(null)}><X className="w-4 h-4 opacity-70 hover:opacity-100" /></button>
                </div>
            )}

            {success && (
                <div className="mb-4 p-4 bg-emerald-50 dark:bg-emerald-900/20 border border-emerald-200 dark:border-emerald-800 rounded-xl text-emerald-700 dark:text-emerald-400 text-sm flex justify-between items-center shadow-sm">
                    <span className="flex items-center gap-2"><CheckIcon className="w-5 h-5" /> {success}</span>
                    <button onClick={() => setSuccess(null)}><X className="w-4 h-4 opacity-70 hover:opacity-100" /></button>
                </div>
            )}

            {mainTab === 'categories' && (
                <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-sm overflow-hidden rounded-3xl">
                    <div className="p-4 sm:p-5 flex flex-col sm:flex-row items-center justify-between gap-4 border-b border-slate-200 dark:border-slate-700/50 bg-white dark:bg-slate-900">
                        <div className="flex items-center gap-3 w-full sm:w-auto">
                            <div className="relative w-full sm:w-64">
                                <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                                <input
                                    type="text"
                                    placeholder={t('fleet.search_cat', 'Rechercher catégorie...')}
                                    value={catSearchQuery}
                                    onChange={(e) => setCatSearchQuery(e.target.value)}
                                    className="w-full pl-9 pr-4 h-10 border border-slate-200 dark:border-slate-700 rounded-full text-sm outline-none focus:border-blue-400 dark:focus:border-blue-500 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white shadow-inner"
                                />
                            </div>
                        </div>

                        <button
                            onClick={() => { setEditingCat(null); setCatForm({ name: '', group: 'equipment', icon: 'tractor' }); setShowCatModal(true); }}
                            className="px-5 h-10 bg-blue-600 text-white rounded-full text-sm font-bold hover:bg-blue-700 hover:shadow-md hover:-translate-y-0.5 active:translate-y-0 transition-all flex items-center gap-2 whitespace-nowrap"
                        >
                            <Plus className="w-4 h-4" />
                            {t('fleet.add_category', 'Ajouter une catégorie')}
                        </button>
                    </div>

                    <DataTable
                        columns={categoryColumns}
                        data={filteredCategories}
                        loading={loading}
                        defaultPageSize={25}
                    />
                </div>
            )}

            {mainTab !== 'report' && mainTab !== 'categories' && (
                <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-sm overflow-hidden rounded-3xl">
                    <div className="p-4 sm:p-5 flex flex-col sm:flex-row items-center justify-between gap-4 border-b border-slate-200 dark:border-slate-700/50 bg-white dark:bg-slate-900">
                        <div className="flex items-center gap-3 w-full sm:w-auto">
                            {tenant?.has_sites && (
                                <select
                                    value={filterSiteId}
                                    onChange={e => setFilterSiteId(e.target.value)}
                                    className="h-10 px-3 bg-slate-50 dark:bg-slate-900 text-sm text-slate-800 dark:text-slate-200 border border-slate-200 dark:border-slate-700 rounded-xl focus:border-blue-500 focus:ring-4 focus:ring-blue-500/10 outline-none transition-all"
                                >
                                    <option value="">{t('fleet.all_sites', 'Tous les chantiers')}</option>
                                    {sites.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                                </select>
                            )}
                            <div className="relative group flex items-center w-full sm:w-auto">
                                <div className="absolute left-3.5 text-slate-400 group-focus-within:text-blue-500 transition-colors">
                                    <Search className="w-4 h-4" />
                                </div>
                                <input
                                    type="text"
                                    value={searchQuery}
                                    onChange={(e) => setSearchQuery(e.target.value)}
                                    placeholder={t('fleet.search_vehicle')}
                                    className="w-full sm:w-64 md:w-80 h-10 pl-10 pr-[72px] bg-slate-50 dark:bg-slate-900 text-sm text-slate-800 dark:text-slate-200 border border-slate-200 dark:border-slate-700 rounded-xl focus:border-blue-500 focus:ring-4 focus:ring-blue-500/10 outline-none transition-all"
                                />
                            {searchQuery && (
                                <div className="absolute right-1.5 flex items-center gap-1 bg-indigo-600 px-2 py-1 rounded-full shadow-sm">
                                    <span className="text-[10px] font-bold text-white">
                                        {filteredVehicles.length}/{vehicles.length}
                                    </span>
                                    <button
                                        onClick={() => setSearchQuery('')}
                                        className="p-0.5 hover:bg-indigo-700 rounded-full transition-colors ml-0.5 cursor-pointer"
                                    >
                                        <X className="w-3 h-3 text-white/80 hover:text-white" />
                                    </button>
                                </div>
                            )}
                            </div>
                        </div>

                        <button
                            onClick={openAdd}
                            className="px-5 h-10 bg-blue-600 text-white rounded-full text-sm font-bold hover:bg-blue-700 hover:shadow-md hover:-translate-y-0.5 active:translate-y-0 transition-all flex items-center gap-2 whitespace-nowrap"
                        >
                            <Plus className="w-4 h-4" />
                            {t('fleet.add_vehicle')}
                        </button>
                    </div>

                    <DataTable
                        columns={columns}
                        data={filteredVehicles}
                        loading={loading}
                        defaultPageSize={25}
                    />
                </div>
            )}

            {/* Fleet Report Tab */}
            {mainTab === 'report' && (
                <div className="space-y-4">
                    {/* Filters */}
                    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl p-4 flex flex-wrap items-end gap-4">
                        <div>
                            <label className="block text-xs font-semibold text-slate-500 mb-1">{t('common.from', 'De')}</label>
                            <input type="date" value={reportDateFrom} onChange={e => setReportDateFrom(e.target.value)} className="px-3 py-2 border border-slate-200 rounded-xl text-sm outline-none focus:border-blue-400" />
                        </div>
                        <div>
                            <label className="block text-xs font-semibold text-slate-500 mb-1">{t('fleet.until', 'Jusqu\'au')}</label>
                            <input type="date" value={reportDateTo} onChange={e => setReportDateTo(e.target.value)} className="px-3 py-2 border border-slate-200 rounded-xl text-sm outline-none focus:border-blue-400" />
                        </div>
                        {reportLoading && (
                            <div className="flex items-center gap-2 mb-2 ml-2 text-slate-500">
                                <Loader2 className="w-4 h-4 animate-spin" />
                                <span className="text-sm">{t('common.loading', 'Mise à jour...')}</span>
                            </div>
                        )}
                    </div>

                    {/* Report Table */}
                    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-3xl overflow-hidden shadow-sm">
                        <table className="w-full text-sm">
                            <thead className="bg-slate-50 dark:bg-slate-800 border-b border-slate-200 dark:border-slate-700">
                                <tr>
                                    <th className="text-left px-4 py-3 font-semibold text-slate-600 dark:text-slate-300">{t('fleet.vehicle_machine', 'Véhicule / Engin')}</th>
                                    <th className="text-left px-4 py-3 font-semibold text-slate-600 dark:text-slate-300">{t('fleet.plate_number', 'Plaque d\'immatriculation')}</th>
                                    <th className="text-left px-4 py-3 font-semibold text-slate-600 dark:text-slate-300">{t('fleet.type', 'Type')}</th>
                                    <th className="text-center px-4 py-3 font-semibold text-slate-600 dark:text-slate-300">{t('fleet.days_worked', 'Jours travaillés')}</th>
                                    <th className="text-center px-4 py-3 font-semibold text-slate-600 dark:text-slate-300">{t('fleet.active_km', 'KM Actifs')}</th>
                                    <th className="text-center px-4 py-3 font-semibold text-slate-600 dark:text-slate-300">{t('common.status', 'Statut')}</th>
                                    <th className="text-center px-4 py-3 font-semibold text-slate-600 dark:text-slate-300">{t('fleet.fuel_liters', 'Carburant (L)')}</th>
                                    <th className="text-center px-4 py-3 font-semibold text-slate-600 dark:text-slate-300">{t('fleet.refuel_events', 'Pleins')}</th>
                                    <th className="text-left px-4 py-3 font-semibold text-slate-600 dark:text-slate-300">{t('fleet.last_operator', 'Dernier opérateur')}</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                                {reportLoading ? (
                                    <tr><td colSpan={8} className="text-center py-10"><Loader2 className="w-6 h-6 animate-spin mx-auto text-slate-400" /></td></tr>
                                ) : reportData.length === 0 ? (
                                    <tr><td colSpan={8} className="text-center py-10 text-slate-400 text-sm">{t('fleet.no_logs', 'Aucun enregistrement dans cette période. Générez le rapport ci-dessus.')}</td></tr>
                                ) : reportData.map(r => (
                                    <tr key={r.vehicle_id} className="hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors">
                                        <td className="px-4 py-3 font-semibold text-slate-800 dark:text-white">{r.vehicle_name}</td>
                                        <td className="px-4 py-3 text-slate-600 dark:text-slate-300">{r.registration}</td>
                                        <td className="px-4 py-3 text-slate-500">{r.type}</td>
                                        <td className="px-4 py-3 text-center">
                                            <span className="inline-block bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400 px-2.5 py-0.5 rounded-full font-bold text-xs">{r.days_used}</span>
                                        </td>
                                        <td className="px-4 py-3 text-center">
                                            <span className="inline-block bg-slate-100 text-slate-500 px-2.5 py-0.5 rounded-full text-xs">{r.days_idle}</span>
                                        </td>
                                        <td className="px-4 py-3 text-center font-bold text-violet-600 dark:text-violet-400">{r.total_fuel_liters > 0 ? `${r.total_fuel_liters} L` : '—'}</td>
                                        <td className="px-4 py-3 text-center text-slate-600">{r.refuel_events || '—'}</td>
                                        <td className="px-4 py-3 text-slate-600 dark:text-slate-300">{r.last_operator || '—'}</td>
                                    </tr>
                                ))}
                            </tbody>
                            {reportData.length > 0 && (
                                <tfoot className="bg-slate-50 dark:bg-slate-800 border-t border-slate-200 dark:border-slate-700">
                                    <tr>
                                        <td colSpan={3} className="px-4 py-3 font-bold text-slate-700 dark:text-slate-200">{t('common.total', 'TOTAL')}</td>
                                        <td className="px-4 py-3 text-center font-bold text-emerald-700">{reportData.reduce((s, r) => s + r.days_used, 0)}</td>
                                        <td className="px-4 py-3 text-center font-bold text-slate-500">{reportData.reduce((s, r) => s + r.days_idle, 0)}</td>
                                        <td className="px-4 py-3 text-center font-bold text-violet-700">{reportData.reduce((s, r) => s + r.total_fuel_liters, 0).toFixed(1)} L</td>
                                        <td className="px-4 py-3 text-center font-bold">{reportData.reduce((s, r) => s + r.refuel_events, 0)}</td>
                                        <td />
                                    </tr>
                                </tfoot>
                            )}
                        </table>
                    </div>
                </div>
            )}

            {/* Add / Edit Modal — Apple HIG System Sheet */}
            {showModal && createPortal(
                <div className="fixed inset-0 bg-slate-950/45 backdrop-blur-md z-[99999] flex items-center justify-center p-4">
                    <div className="bg-white dark:bg-slate-900 backdrop-blur-3xl saturate-150 rounded-[24px] w-full max-w-2xl shadow-[0_28px_64px_-12px_rgba(15,23,42,0.38),0_8px_24px_-4px_rgba(15,23,42,0.18),inset_0_1px_0_rgba(255,255,255,0.95)] overflow-hidden border-[1.5px] border-slate-300/95 dark:border-slate-600/85 ring-1 ring-slate-900/10 dark:ring-white/10" onClick={e => e.stopPropagation()}>
                        {/* Modal Header */}
                        <div className="px-6 py-4 flex justify-between items-center border-b border-slate-200/85 dark:border-slate-800 bg-[#F2F4F8] dark:bg-slate-800/80">
                            <div className="flex items-center gap-3">
                                <div className="w-8 h-8 bg-blue-100/90 dark:bg-blue-900/30 border border-blue-200/80 rounded-full flex items-center justify-center shadow-2xs">
                                    <Car className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                                </div>
                                <div>
                                    <h2 className="text-[17px] font-black text-slate-900 dark:text-white tracking-tight">
                                        {editingVehicle ? t('fleet.edit_vehicle', 'Modifier le véhicule') : t('fleet.new_vehicle', 'Nouveau Véhicule')}
                                    </h2>
                                    {editingVehicle && <p className="text-xs font-medium text-slate-500 mt-0.5">{editingVehicle.name} · {editingVehicle.plate_number}</p>}
                                </div>
                            </div>
                            <button onClick={() => setShowModal(false)} className="w-8 h-8 rounded-full bg-white hover:bg-slate-100 dark:bg-slate-700 border border-slate-300/80 dark:border-slate-600 flex items-center justify-center transition-colors text-slate-500 shadow-2xs">
                                <X className="w-4 h-4" />
                            </button>
                        </div>

                        {/* Tabs — pill style */}
                        <div className="flex gap-1.5 px-6 pt-4 pb-2">
                            {[
                                { key: 'info', label: t('fleet.tabs.info', 'Informations') },
                                ...(tenant?.has_sites ? [{ key: 'sites', label: t('fleet.tabs.sites', 'Affectations Chantiers') }] : []),
                                { key: 'drivers', label: t('fleet.tabs.drivers', 'Chauffeurs / Opérateurs') },
                                ...(editingVehicle ? [{ key: 'documents', label: t('fleet.tabs.documents', 'Documents') }] : [])
                            ].map(tab => (
                                <button
                                    key={tab.key}
                                    onClick={() => setActiveTab(tab.key)}
                                    className={`px-4 py-2 rounded-full text-sm font-semibold transition-all ${
                                        activeTab === tab.key
                                            ? 'bg-blue-600 text-white shadow-sm'
                                            : 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 hover:bg-slate-200 dark:hover:bg-slate-700'
                                    }`}
                                >
                                    {tab.label}
                                </button>
                            ))}
                        </div>

                        <div className="p-6 max-h-[60vh] overflow-y-auto">
                            {/* Info Tab */}
                            {activeTab === 'info' && (
                                <div className="space-y-4">
                                    <div>
                                        <label className="block text-sm font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                                            {t('common.name')} <span className="text-red-500">*</span>
                                        </label>
                                        <input
                                            value={form.name}
                                            onChange={e => setForm(f => ({ ...f, name: e.target.value }))}
                                            placeholder={t('fleet.placeholders.name')}
                                            className="w-full px-3 py-2.5 border border-slate-200 dark:border-slate-600 rounded-xl bg-white dark:bg-slate-800 text-slate-900 dark:text-white text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-400"
                                        />
                                    </div>
                                    <div className="grid grid-cols-2 gap-4">
                                        <div>
                                            <label className="block text-sm font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                                                {t('fleet.plate_number')}
                                            </label>
                                            <input
                                                value={form.plate_number}
                                                onChange={e => setForm(f => ({ ...f, plate_number: e.target.value.toUpperCase() }))}
                                                placeholder={t('fleet.placeholders.plate')}
                                                className="w-full px-3 py-2.5 border border-slate-200 dark:border-slate-600 rounded-xl bg-white dark:bg-slate-800 text-slate-900 dark:text-white text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-400"
                                            />
                                        </div>
                                        <div>
                                            <label className="block text-sm font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                                                {t('fleet.chassis', 'Numéro de châssis')}
                                            </label>
                                            <input
                                                value={form.chassis_number}
                                                onChange={e => setForm(f => ({ ...f, chassis_number: e.target.value.toUpperCase() }))}
                                                placeholder={t('fleet.placeholders.chassis', 'Numéro d\'identification')}
                                                className="w-full px-3 py-2.5 border border-slate-200 dark:border-slate-600 rounded-xl bg-white dark:bg-slate-800 text-slate-900 dark:text-white text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-400"
                                            />
                                        </div>
                                    </div>
                                    <div className="grid grid-cols-3 gap-3">
                                        <div>
                                            <label className="block text-sm font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                                                {t('fleet.year')}
                                            </label>
                                            <input
                                                type="number"
                                                value={form.year}
                                                onChange={e => setForm(f => ({ ...f, year: e.target.value }))}
                                                min="1990" max={new Date().getFullYear() + 1}
                                                className="w-full px-3 py-2.5 border border-slate-200 dark:border-slate-600 rounded-xl bg-white dark:bg-slate-800 text-slate-900 dark:text-white text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-400"
                                            />
                                        </div>
                                        <div>
                                            <label className="block text-sm font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                                                {t('fleet.sand_capacity_tons', 'Capacité sable (tonnes)')}
                                            </label>
                                            <input
                                                type="number"
                                                step="0.5"
                                                min="0"
                                                max="100"
                                                value={form.sand_capacity_tons}
                                                onChange={e => setForm(f => ({ ...f, sand_capacity_tons: e.target.value }))}
                                                placeholder={t('fleet.sand_capacity_placeholder', 'Ex: 18')}
                                                className="w-full px-3 py-2.5 border border-slate-200 dark:border-slate-600 rounded-xl bg-white dark:bg-slate-800 text-slate-900 dark:text-white text-sm tabular-nums focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-400"
                                            />
                                        </div>
                                        <div>
                                            <label className="block text-sm font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                                                {t('fleet.daily_fixed_cost_eur', 'Coût fixe / jour (€)')}
                                            </label>
                                            <input
                                                type="number"
                                                step="50"
                                                min="0"
                                                max="10000"
                                                value={form.daily_fixed_cost_eur}
                                                onChange={e => setForm(f => ({ ...f, daily_fixed_cost_eur: e.target.value }))}
                                                placeholder={t('fleet.daily_fixed_cost_placeholder', 'Ex: 1200')}
                                                className="w-full px-3 py-2.5 border border-slate-200 dark:border-slate-600 rounded-xl bg-white dark:bg-slate-800 text-slate-900 dark:text-white text-sm tabular-nums focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-400"
                                            />
                                        </div>
                                    </div>
                                    <div className="bg-slate-50 dark:bg-slate-800/50 p-4 rounded-xl border border-slate-100 dark:border-slate-800 space-y-4">
                                        <h3 className="text-xs font-bold text-slate-500 uppercase tracking-wider">{t('fleet.gps_integration', 'Intégration GPS (Optionnel)')}</h3>
                                        <div className="grid grid-cols-2 gap-4">
                                            <div>
                                                <label className="block text-sm font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                                                    {t('fleet.imei_tracker', 'IMEI Tracker GPS')}
                                                </label>
                                                <input
                                                    value={form.imei || ''}
                                                    onChange={e => setForm(f => ({ ...f, imei: e.target.value }))}
                                                    placeholder={t('fleet.imei_placeholder', "15 chiffres de l'appareil")}
                                                    className="w-full px-3 py-2.5 border border-slate-200 dark:border-slate-600 rounded-xl bg-white dark:bg-slate-800 text-slate-900 dark:text-white text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-400"
                                                />
                                            </div>
                                            <div>
                                                <label className="block text-sm font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                                                    {t('fleet.flespi_id', 'ID Appareil Flespi')}
                                                </label>
                                                <input
                                                    value={form.flespi_device_id || ''}
                                                    onChange={e => setForm(f => ({ ...f, flespi_device_id: e.target.value ? parseInt(e.target.value) : '' }))}
                                                    placeholder={t('fleet.flespi_id_placeholder', 'ID créé dans Flespi')}
                                                    type="number"
                                                    className="w-full px-3 py-2.5 border border-slate-200 dark:border-slate-600 rounded-xl bg-white dark:bg-slate-800 text-slate-900 dark:text-white text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-400"
                                                />
                                            </div>
                                        </div>
                                    </div>
                                    <div className="grid grid-cols-2 gap-4">
                                        <div>
                                            <label className="block text-sm font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                                                {t('fleet.type')}
                                            </label>
                                            <select
                                                value={form.type}
                                                onChange={e => setForm(f => ({ ...f, type: e.target.value }))}
                                                className="w-full px-3 py-2.5 border border-slate-200 dark:border-slate-600 rounded-xl bg-white dark:bg-slate-800 text-slate-900 dark:text-white text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-400"
                                            >
                                                {(() => {
                                                    // Afișează TOATE categoriile din DB, indiferent de grup
                                                    if (categories.length > 0) {
                                                        return categories.map(cat => ({ name: cat.name, label: cat.name }));
                                                    }
                                                    // Fallback la tipuri hardcodate
                                                    return VEHICLE_TYPES.filter(vt => mainTab === 'cars' ? CAR_TYPES.includes(vt) : !CAR_TYPES.includes(vt)).map(vt => ({ name: vt, label: t(`fleet.types.${vt}`) }));
                                                })().map(cat => (
                                                    <option key={cat.name} value={cat.name}>{cat.label}</option>
                                                ))}
                                            </select>
                                        </div>
                                        <div>
                                            <label className="block text-sm font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                                                {t('fleet.status')}
                                            </label>
                                            <select
                                                value={form.status}
                                                onChange={e => setForm(f => ({ ...f, status: e.target.value }))}
                                                className="w-full px-3 py-2.5 border border-slate-200 dark:border-slate-600 rounded-xl bg-white dark:bg-slate-800 text-slate-900 dark:text-white text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-400"
                                            >
                                                {VEHICLE_STATUSES.map(vs => (
                                                    <option key={vs} value={vs}>{t(`fleet.statuses.${vs}`)}</option>
                                                ))}
                                            </select>
                                        </div>
                                    </div>
                                    <div>
                                        <label className="block text-sm font-semibold text-slate-700 dark:text-slate-300 mb-1.5">{t('fleet_modal.notes')}</label>
                                        <textarea
                                            value={form.notes}
                                            onChange={e => setForm(f => ({ ...f, notes: e.target.value }))}
                                            rows={3}
                                            placeholder={t('fleet.placeholders.notes')}
                                            className="w-full px-3 py-2.5 border border-slate-200 dark:border-slate-600 rounded-xl bg-white dark:bg-slate-800 text-slate-900 dark:text-white text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-400 resize-none"
                                        />
                                    </div>
                                </div>
                            )}

                            {/* Sites Tab */}
                            {activeTab === 'sites' && (
                                <div className="space-y-2">
                                    <div className="mb-3">
                                        <p className="text-sm text-slate-500 dark:text-slate-400 mb-2">
                                            {t('fleet.sites_desc')}
                                        </p>
                                        <label className="flex items-center gap-2 cursor-pointer w-fit">
                                            <input
                                                type="checkbox"
                                                checked={filteredSites.length > 0 && filteredSites.every(s => selectedSiteIds.includes(s.id))}
                                                onChange={(e) => {
                                                    const allIds = filteredSites.map(s => s.id);
                                                    if (e.target.checked) {
                                                        setSelectedSiteIds([...new Set([...selectedSiteIds, ...allIds])]);
                                                    } else {
                                                        setSelectedSiteIds(selectedSiteIds.filter(id => !allIds.includes(id)));
                                                    }
                                                }}
                                                className="w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                                            />
                                            <span className="text-xs font-bold text-blue-600 dark:text-blue-400">{t('common.select_all', 'Tout sélectionner')}</span>
                                        </label>
                                    </div>
                                    <div className="relative mb-4">
                                        <input type="text" placeholder={t('fleet.search_site', 'Rechercher chantier...')} value={siteSearch} onChange={e => setSiteSearch(e.target.value)} className="w-full px-4 py-2 border border-slate-200 dark:border-slate-700 rounded-xl bg-slate-50 dark:bg-slate-800 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/30" />
                                    </div>
                                    {filteredSites.length === 0 ? (
                                        <p className="text-sm text-slate-400 text-center py-8">{t('common.no_data')}</p>
                                    ) : (
                                        filteredSites.map(s => (
                                            <label key={s.id} className={`flex items-center gap-3 p-3 rounded-xl border cursor-pointer transition-colors ${selectedSiteIds.includes(s.id) ? 'border-blue-400 bg-blue-50 dark:bg-blue-900/20 dark:border-blue-600' : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'}`}>
                                                <input
                                                    type="checkbox"
                                                    checked={selectedSiteIds.includes(s.id)}
                                                    onChange={() => toggleId(s.id, selectedSiteIds, setSelectedSiteIds)}
                                                    className="w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                                                />
                                                <div className="flex-1 flex items-center justify-between">
                                                    <div>
                                                        <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">{s.name}</p>
                                                        {s.county && <p className="text-xs text-slate-400">{s.county}</p>}
                                                    </div>
                                                    <div className="text-xs text-slate-500 font-medium bg-white dark:bg-slate-800 px-2 py-1 rounded-md border border-slate-200 dark:border-slate-700 whitespace-nowrap">
                                                        <span className="text-blue-600 dark:text-blue-400 font-bold">{s.assigned_workers || 0}</span> {t('common.workers', 'Travailleurs')}
                                                    </div>
                                                </div>
                                            </label>
                                        ))
                                    )}
                                </div>
                            )}

                            {/* Drivers Tab */}
                            {activeTab === 'drivers' && (
                                <div className="space-y-2">
                                    <div className="mb-3">
                                        <p className="text-sm text-slate-500 dark:text-slate-400 mb-2">
                                            {t('fleet.drivers_desc')}
                                        </p>
                                        <label className="flex items-center gap-2 cursor-pointer w-fit">
                                            <input
                                                type="checkbox"
                                                checked={filteredUsers.length > 0 && filteredUsers.every(u => selectedUserIds.includes(u.id))}
                                                onChange={(e) => {
                                                    const allIds = filteredUsers.map(u => u.id);
                                                    if (e.target.checked) {
                                                        setSelectedUserIds([...new Set([...selectedUserIds, ...allIds])]);
                                                    } else {
                                                        setSelectedUserIds(selectedUserIds.filter(id => !allIds.includes(id)));
                                                    }
                                                }}
                                                className="w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                                            />
                                            <span className="text-xs font-bold text-blue-600 dark:text-blue-400">{t('common.select_all', 'Tout sélectionner')}</span>
                                        </label>
                                    </div>
                                    <div className="relative mb-4">
                                        <input type="text" placeholder={t('fleet.search_driver', 'Rechercher chauffeur/opérateur...')} value={userSearch} onChange={e => setUserSearch(e.target.value)} className="w-full px-4 py-2 border border-slate-200 dark:border-slate-700 rounded-xl bg-slate-50 dark:bg-slate-800 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/30" />
                                    </div>
                                    {filteredUsers.length === 0 ? (
                                        <p className="text-sm text-slate-400 text-center py-8">{t('common.no_data')}</p>
                                    ) : (
                                        filteredUsers.map(u => (
                                            <label key={u.id} className={`flex items-center gap-3 p-3 rounded-xl border cursor-pointer transition-colors ${selectedUserIds.includes(u.id) ? 'border-blue-400 bg-blue-50 dark:bg-blue-900/20 dark:border-blue-600' : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'}`}>
                                                <input
                                                    type="checkbox"
                                                    checked={selectedUserIds.includes(u.id)}
                                                    onChange={() => toggleId(u.id, selectedUserIds, setSelectedUserIds)}
                                                    className="w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                                                />
                                                <div>
                                                    <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">{u.last_name} {u.first_name}</p>
                                                    <p className="text-xs text-slate-400 tabular-nums">{u.employee_code} · {u.role_name}</p>
                                                </div>
                                            </label>
                                        ))
                                    )}
                                </div>
                            )}

                            {/* Documents Tab */}
                            {activeTab === 'documents' && editingVehicle && (
                                <div className="space-y-4">
                                    <div className="flex justify-between items-center bg-slate-50 p-4 rounded-xl border border-slate-200">
                                        <div>
                                            <h3 className="text-sm font-bold text-slate-800">{t('fleet.vehicle_docs', 'Documents du véhicule')}</h3>
                                            <p className="text-xs text-slate-500">{t('fleet.add_docs_desc', 'Ajouter carte grise, reçus, assurances.')}</p>
                                        </div>
                                        <button onClick={() => setShowDocModal(true)} className="flex items-center gap-2 px-4 py-2 bg-white border border-slate-300 rounded-full text-sm font-semibold text-slate-700 hover:bg-slate-50 shadow-sm">
                                            <UploadCloud className="w-4 h-4 text-blue-500" />
                                            {t('fleet.add_doc', 'Ajouter un document')}
                                        </button>
                                    </div>
                                    {(() => {
                                        const docs = getSafeDocs(editingVehicle);
                                        return docs.length > 0 ? (
                                            <div className="space-y-2">
                                                {docs.map(doc => {
                                                    const isExpired = doc.expiry_date && new Date(doc.expiry_date) < new Date();
                                                    const isExpiringSoon = !isExpired && doc.expiry_date && (new Date(doc.expiry_date) < new Date(Date.now() + 30 * 24 * 60 * 60 * 1000));
                                                    return (
                                                    <div key={doc.id || doc.url} className={`flex justify-between items-center p-3 border rounded-xl hover:bg-slate-50 transition-colors ${
                                                        isExpired ? 'border-red-300 bg-red-50/50' : isExpiringSoon ? 'border-orange-300 bg-orange-50/50' : 'border-slate-200'
                                                    }`}>
                                                        <div className="flex items-center gap-3">
                                                            <FileText className={`w-5 h-5 ${isExpired ? 'text-red-500' : isExpiringSoon ? 'text-orange-500' : 'text-blue-500'}`} />
                                                            <div>
                                                                <div className="flex items-center gap-2">
                                                                    <button type="button" onClick={() => setPreviewDoc({url: doc.url, name: doc.name})} className="text-sm font-medium text-slate-800 hover:text-blue-600 hover:underline">
                                                                        {doc.name}
                                                                    </button>
                                                                    {isExpired && <span className="text-[10px] font-bold text-red-600 bg-red-100 px-1.5 py-0.5 rounded uppercase">{t('fleet.expired', 'Expiré')}</span>}
                                                                    {isExpiringSoon && <span className="text-[10px] font-bold text-orange-600 bg-orange-100 px-1.5 py-0.5 rounded uppercase">{t('fleet.expiring_soon', 'Expire bientôt')}</span>}
                                                                </div>
                                                                <div className="text-xs text-slate-500">
                                                                    {t('fleet.added', 'Ajouté:')} {doc.uploaded_at}
                                                                    {doc.expiry_date && <span className="ml-2 font-medium">| {t('fleet.expires_at', 'Expire le:')} {doc.expiry_date}</span>}
                                                                </div>
                                                            </div>
                                                        </div>
                                                        <div>
                                                            <button type="button" onClick={() => { setEditingDocId(doc.id); setDocForm({ name: doc.name || '', expiry_date: doc.expiry_date || '' }); setShowDocModal(true); }} className="p-2 hover:bg-blue-100 rounded-full text-slate-400 hover:text-blue-600 transition-colors" title={t('common.edit', 'Éditer')}>
                                                                <Edit2 className="w-4 h-4" />
                                                            </button>
                                                            <button type="button" onClick={() => window.open(doc.url, "_blank")} title={t('common.open_new_tab', 'Ouvrir dans un nouvel onglet')} className="p-2 hover:bg-white rounded-full text-slate-400 hover:text-blue-600 transition-colors">
                                                                <ExternalLink className="w-4 h-4" />
                                                            </button>
                                                            <button type="button" onClick={() => handleDeleteDoc(doc.id)} className="p-2 hover:bg-red-100 rounded-full text-slate-400 hover:text-red-600 transition-colors" title={t('common.delete', 'Supprimer')}>
                                                                <Trash2 className="w-4 h-4" />
                                                            </button>
                                                        </div>
                                                    </div>
                                                )})}
                                            </div>
                                        ) : (
                                            <div className="text-center py-6 text-sm text-slate-400">{t('fleet.no_docs', 'Aucun document chargé.')}</div>
                                        );
                                    })()}
                                </div>
                            )}
                        </div>

                        {/* Footer */}
                        {modalError && (
                            <div className="mx-6 mb-2 px-4 py-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg text-sm text-red-700 dark:text-red-400 font-semibold">
                                {modalError}
                            </div>
                        )}
                        <div className="flex items-center justify-end gap-3 px-6 py-4 border-t border-slate-200 dark:border-slate-700">
                            <button
                                onClick={() => { setShowModal(false); setModalError(null); }}
                                className="px-5 py-2.5 text-sm font-semibold rounded-lg border-2 border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors"
                            >
                                {t('common.cancel', 'Annuler')}
                            </button>
                            <button
                                onClick={handleSave}
                                disabled={saving || !form.name.trim()}
                                className="flex items-center gap-2 px-5 py-2.5 bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold rounded-lg transition-colors disabled:opacity-50"
                            >
                                {saving && <Loader2 className="w-4 h-4 animate-spin" />}
                                {t('common.save', 'Enregistrer')}
                            </button>
                        </div>
                    </div>
                </div>, document.body
            )}

            {/* Delete Confirm Modal — Apple HIG Alert */}
            {deleteTarget && createPortal(
                <div className="fixed inset-0 bg-slate-950/45 backdrop-blur-md z-[99999] flex items-center justify-center p-4" onClick={() => setDeleteTarget(null)}>
                    <div className="bg-[#F2F4F8] dark:bg-slate-900 backdrop-blur-3xl saturate-150 rounded-[24px] max-w-md w-full shadow-[0_28px_64px_-12px_rgba(15,23,42,0.38),0_8px_24px_-4px_rgba(15,23,42,0.18),inset_0_1px_0_rgba(255,255,255,0.95)] border-[1.5px] border-slate-300/95 dark:border-slate-600/85 ring-1 ring-slate-900/10 p-5" onClick={e => e.stopPropagation()}>
                        <div className="rounded-[16px] bg-white dark:bg-slate-800/90 border border-slate-200/90 dark:border-slate-700/85 p-5 shadow-xs mb-4">
                            <h2 className="text-[17px] font-black text-slate-900 dark:text-white tracking-tight mb-2">{t('common.delete_confirm', 'Confirmer la suppression')}</h2>
                            <p className="text-slate-600 dark:text-slate-400 text-[13.5px] font-medium leading-relaxed">
                                {t('fleet.delete_confirm_msg', 'Voulez-vous vraiment supprimer')} <strong className="text-slate-900 dark:text-white">{deleteTarget.name}</strong> ? {t('common.cannot_be_undone', 'Cette action est irréversible.')}
                            </p>
                        </div>
                        <div className="flex justify-end gap-2.5">
                            <button onClick={() => setDeleteTarget(null)} className="flex-1 h-[44px] px-5 text-[14px] font-bold rounded-[13px] bg-white dark:bg-slate-800 border border-slate-300/90 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 shadow-2xs transition-all active:scale-[0.98]">
                                {t('common.cancel', 'Annuler')}
                            </button>
                            <button onClick={() => handleDelete(deleteTarget.id)} className="flex-1 h-[44px] px-5 bg-red-600 hover:bg-red-700 text-white text-[14px] font-bold rounded-[13px] transition-all shadow-[0_8px_18px_-4px_rgba(220,38,38,0.45)] active:scale-[0.98]">
                                {t('common.delete', 'Supprimer')}
                            </button>
                        </div>
                    </div>
                </div>,
                document.body
            )}

            {/* Document Preview Modal */}
            {previewDoc && createPortal(
                <div className="fixed inset-0 bg-slate-950/55 backdrop-blur-md z-[99999] flex items-center justify-center p-4 md:p-8" onClick={() => setPreviewDoc(null)}>
                    <div className="bg-white dark:bg-slate-900 backdrop-blur-3xl saturate-150 w-full max-w-5xl h-[85vh] rounded-[24px] flex flex-col shadow-[0_28px_64px_-12px_rgba(15,23,42,0.45)] overflow-hidden border-[1.5px] border-slate-300/95 dark:border-slate-600/85 ring-1 ring-slate-900/10" onClick={e => e.stopPropagation()}>
                        <div className="flex justify-between items-center px-6 py-4 border-b border-slate-200/85 dark:border-slate-700 bg-[#F2F4F8] dark:bg-slate-800">
                            <h3 className="font-black text-slate-900 dark:text-slate-100 text-[16px] tracking-tight flex items-center gap-2.5">
                                <div className="w-8 h-8 rounded-full bg-blue-100/90 text-blue-600 border border-blue-200/80 flex items-center justify-center shadow-2xs">
                                    <FileText className="w-4 h-4"/>
                                </div>
                                {previewDoc.name}
                            </h3>
                            <div className="flex items-center gap-2">
                                <button onClick={() => window.open(previewDoc.url, '_blank')} className="w-8 h-8 bg-white hover:bg-slate-100 dark:bg-slate-700 border border-slate-300/80 rounded-full flex items-center justify-center text-slate-500 hover:text-blue-600 transition-colors shadow-2xs" title={t('common.open_new_tab', 'Ouvrir dans un nouvel onglet')}>
                                    <ExternalLink className="w-4 h-4" />
                                </button>
                                <button onClick={() => setPreviewDoc(null)} className="w-8 h-8 bg-white hover:bg-slate-100 dark:bg-slate-700 border border-slate-300/80 rounded-full flex items-center justify-center text-slate-500 hover:text-red-500 transition-colors shadow-2xs" title={t('common.close', 'Fermer')}>
                                    <X className="w-4 h-4" />
                                </button>
                            </div>
                        </div>
                        <div className="flex-1 bg-slate-100 dark:bg-slate-950 p-2 md:p-4">
                            <iframe src={previewDoc.url} className="w-full h-full bg-white rounded-xl border border-slate-200 dark:border-slate-800 shadow-inner block" title="Document Preview" />
                        </div>
                    </div>
                </div>,
                document.body
            )}

            {/* Daily Log Modal for Equipment */}
            {showLogModal && logEquipment && createPortal(
                <div className="fixed inset-0 bg-slate-950/45 backdrop-blur-md z-[99999] flex items-center justify-center p-4">
                    <div className="bg-white dark:bg-slate-900 backdrop-blur-3xl saturate-150 rounded-[24px] w-full max-w-md shadow-[0_28px_64px_-12px_rgba(15,23,42,0.38),0_8px_24px_-4px_rgba(15,23,42,0.18),inset_0_1px_0_rgba(255,255,255,0.95)] border-[1.5px] border-slate-300/95 dark:border-slate-600/85 ring-1 ring-slate-900/10 overflow-hidden" onClick={e => e.stopPropagation()}>
                        <div className="px-6 py-4 bg-[#F2F4F8] dark:bg-slate-800/80 border-b border-slate-200/85 dark:border-slate-800 flex items-center justify-between">
                            <h2 className="text-[16px] font-black text-slate-900 dark:text-white tracking-tight">{t('fleet.log_daily_equipment', 'Pointage équipement')}: {logEquipment.name}</h2>
                            <button onClick={() => setShowLogModal(false)} className="w-8 h-8 rounded-full bg-white hover:bg-slate-100 border border-slate-300/80 flex items-center justify-center text-slate-500 shadow-2xs">
                                <X className="w-4 h-4" />
                            </button>
                        </div>
                        
                        <div className="p-6 space-y-4">
                            <div>
                                <label className="block text-sm font-semibold text-slate-700 dark:text-slate-300 mb-1.5">{t('common.date', 'Date')}</label>
                                <input type="date" value={logForm.date} onChange={e => setLogForm(f => ({ ...f, date: e.target.value }))} className="w-full px-3.5 py-2 border border-slate-200/90 rounded-[13px] text-sm outline-none focus:border-blue-400" />
                            </div>
                            
                            <div>
                                <label className="block text-sm font-semibold text-slate-700 dark:text-slate-300 mb-1.5">{t('fleet.project_site', 'Chantier')}</label>
                                <select value={logForm.site_id} onChange={e => setLogForm(f => ({ ...f, site_id: e.target.value }))} className="w-full px-3.5 py-2 border border-slate-200/90 rounded-[13px] text-sm outline-none focus:border-blue-400">
                                    <option value="">-- {t('common.not_selected', 'Non sélectionné')} --</option>
                                    {sites.filter(s => (logEquipment.site_ids || []).includes(s.id)).map(s => (
                                        <option key={s.id} value={s.id}>{s.name}</option>
                                    ))}
                                </select>
                                <div className="text-[11px] text-slate-400 mt-1">{t('fleet.site_allocation_tip')}</div>
                            </div>

                            <div>
                                <label className="block text-sm font-semibold text-slate-700 dark:text-slate-300 mb-1.5">{t('fleet.operator', 'Opérateur')}</label>
                                <select value={logForm.operator_id} onChange={e => setLogForm(f => ({ ...f, operator_id: e.target.value }))} className="w-full px-3.5 py-2 border border-slate-200/90 rounded-[13px] text-sm outline-none focus:border-blue-400">
                                    <option value="">-- {t('common.not_selected', 'Non sélectionné')} --</option>
                                    {users.filter(u => (logEquipment.user_ids || []).includes(u.id)).map(u => (
                                        <option key={u.id} value={u.id}>{u.last_name} {u.first_name}</option>
                                    ))}
                                </select>
                            </div>

                            <label className="flex items-center gap-3 p-3 bg-slate-50 border border-slate-200/90 rounded-[13px] cursor-pointer">
                                <input type="checkbox" checked={logForm.is_used} onChange={e => setLogForm(f => ({ ...f, is_used: e.target.checked }))} className="w-5 h-5 text-blue-600 rounded" />
                                <span className="text-sm font-semibold text-slate-800">{t('fleet.equipment_used', 'Équipement utilisé')}</span>
                            </label>

                            <div className="flex gap-4 p-3 bg-slate-50 border border-slate-200/90 rounded-[13px] overflow-hidden">
                                <label className="flex items-center gap-3 cursor-pointer shrink-0">
                                    <input type="checkbox" checked={logForm.refueled} onChange={e => setLogForm(f => ({ ...f, refueled: e.target.checked }))} className="w-5 h-5 text-emerald-600 rounded" />
                                    <span className="text-sm font-semibold text-slate-800">{t('fleet.refueled', 'Ravitaillé')} ?</span>
                                </label>
                                {logForm.refueled && (
                                    <div className="flex-1 flex gap-2 items-center">
                                        <input type="number" min="0" step="0.1" value={logForm.refuel_liters} onChange={e => setLogForm(f => ({ ...f, refuel_liters: e.target.value }))} placeholder="0" className="w-full px-3 py-1.5 border border-slate-300 rounded-full text-sm" />
                                        <span className="text-xs font-bold text-slate-500">{t('fleet.liters', 'L')}</span>
                                    </div>
                                )}
                            </div>

                            <div>
                                <label className="block text-sm font-semibold text-slate-700 dark:text-slate-300 mb-1.5">{t('common.notes', 'Notes')}</label>
                                <textarea value={logForm.notes} onChange={e => setLogForm(f => ({ ...f, notes: e.target.value }))} placeholder={t('common.notes_placeholder', 'Observations...')} rows={2} className="w-full px-3.5 py-2 border border-slate-200/90 rounded-[13px] text-sm outline-none focus:border-blue-400 resize-none"></textarea>
                            </div>
                        </div>

                        <div className="px-6 py-4 bg-[#F2F4F8] dark:bg-slate-800/80 border-t border-slate-200/85 flex justify-end gap-3">
                            <button onClick={() => setShowLogModal(false)} className="h-[42px] px-5 text-[14px] font-bold rounded-[13px] bg-white border border-slate-300/90 text-slate-700 hover:bg-slate-50 shadow-2xs transition-all active:scale-[0.98]">
                                {t('common.cancel', 'Annuler')}
                            </button>
                            <button onClick={handleSaveLog} className="h-[42px] px-5 text-[14px] font-bold rounded-[13px] bg-blue-600 hover:bg-blue-700 text-white shadow-[0_8px_18px_-4px_rgba(37,99,235,0.45)] transition-all active:scale-[0.98]">
                                {t('fleet.save_log', 'Enregistrer')}
                            </button>
                        </div>
                    </div>
                </div>, document.body
            )}

            {/* Document Upload Modal */}
            {showDocModal && createPortal(
                <div className="fixed inset-0 bg-slate-950/45 backdrop-blur-md z-[99999] flex items-center justify-center p-4">
                    <div className="bg-white dark:bg-slate-900 backdrop-blur-3xl saturate-150 rounded-[24px] w-full max-w-md shadow-[0_28px_64px_-12px_rgba(15,23,42,0.38),0_8px_24px_-4px_rgba(15,23,42,0.18),inset_0_1px_0_rgba(255,255,255,0.95)] border-[1.5px] border-slate-300/95 dark:border-slate-600/85 ring-1 ring-slate-900/10 overflow-hidden" onClick={e => e.stopPropagation()}>
                        <div className="flex items-center justify-between px-6 py-4 bg-[#F2F4F8] dark:bg-slate-800/80 border-b border-slate-200/85">
                            <h2 className="text-[16px] font-black text-slate-900 dark:text-white tracking-tight">{editingDocId ? t('fleet.edit_doc', 'Modifier le document') : t('fleet.add_doc', 'Ajouter un document')}</h2>
                            <button onClick={() => { setShowDocModal(false); setEditingDocId(null); setDocForm({ name: '', expiry_date: '' }); }} className="w-8 h-8 rounded-full bg-white hover:bg-slate-100 border border-slate-300/80 flex items-center justify-center text-slate-500 shadow-2xs"><X className="w-4 h-4" /></button>
                        </div>
                        
                        <div className="p-6 space-y-4">
                            {!editingDocId && (
                                <div>
                                    <label className="block text-sm font-semibold text-slate-700 dark:text-slate-300 mb-1.5">{t('fleet.choose_file', 'Choisir un fichier')} *</label>
                                    <div className="relative group cursor-pointer">
                                        <input 
                                            type="file" 
                                            accept=".pdf,image/*" 
                                            onChange={(e) => setDocFile(e.target.files[0])} 
                                            className="absolute inset-0 w-full h-full opacity-0 cursor-pointer z-10" 
                                        />
                                        <div className={`flex flex-col items-center justify-center p-6 border-2 border-dashed rounded-[16px] transition-colors ${docFile ? 'border-blue-400 bg-blue-50 dark:bg-blue-900/20' : 'border-slate-300 dark:border-slate-600 bg-slate-50 dark:bg-slate-800 group-hover:bg-slate-100 dark:group-hover:bg-slate-700'}`}>
                                            <UploadCloud className={`w-8 h-8 mb-2 ${docFile ? 'text-blue-500' : 'text-slate-400'}`} />
                                            <p className={`text-sm font-semibold text-center ${docFile ? 'text-blue-700 dark:text-blue-400' : 'text-slate-600 dark:text-slate-400'}`}>
                                                {docFile ? docFile.name : t('fleet.choose_file_desc', 'Cliquez ou glissez un fichier ici')}
                                            </p>
                                            {!docFile && <p className="text-xs text-slate-400 mt-1">{t('fleet.file_types_limit', 'PDF ou image')}</p>}
                                        </div>
                                    </div>
                                </div>
                            )}

                            <div>
                                <label className="block text-sm font-semibold text-slate-700 dark:text-slate-300 mb-1.5">{t('fleet.doc_name_optional', 'Nom du document')}</label>
                                <input type="text" value={docForm.name} onChange={e => setDocForm(f => ({ ...f, name: e.target.value }))} placeholder={t('fleet.doc_name_placeholder')} className="w-full px-3.5 py-2 border border-slate-200/90 rounded-[13px] text-sm outline-none focus:border-blue-400" />
                                <p className="text-[11px] text-slate-400 mt-1">{t('fleet.doc_name_tip')}</p>
                            </div>

                            <div>
                                <label className="block text-sm font-semibold text-slate-700 dark:text-slate-300 mb-1.5">{t('fleet.expiry_date_optional', 'Date d\'expiration')}</label>
                                <input type="date" value={docForm.expiry_date} onChange={e => setDocForm(f => ({ ...f, expiry_date: e.target.value }))} className="w-full px-3.5 py-2 border border-slate-200/90 rounded-[13px] text-sm outline-none focus:border-blue-400" />
                                <p className="text-[11px] text-slate-400 mt-1">{t('fleet.expiry_alert_tip')}</p>
                            </div>
                        </div>

                        <div className="px-6 py-4 bg-[#F2F4F8] dark:bg-slate-800/80 border-t border-slate-200/85 flex justify-end gap-3">
                            <button onClick={() => { setShowDocModal(false); setEditingDocId(null); setDocForm({ name: '', expiry_date: '' }); }} className="h-[42px] px-5 text-[14px] font-bold rounded-[13px] bg-white border border-slate-300/90 text-slate-700 hover:bg-slate-50 shadow-2xs transition-all active:scale-[0.98]">
                                {t('common.cancel', 'Annuler')}
                            </button>
                            <button onClick={editingDocId ? handleSaveDocEdit : handleUploadDoc} disabled={uploadingDoc || (!editingDocId && !docFile)} className="flex items-center gap-2 h-[42px] px-5 text-[14px] font-bold rounded-[13px] bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white shadow-[0_8px_18px_-4px_rgba(37,99,235,0.45)] transition-all active:scale-[0.98]">
                                {uploadingDoc && <Loader2 className="w-4 h-4 animate-spin" />}
                                {editingDocId ? t('common.save_changes', 'Enregistrer') : t('common.save', 'Enregistrer')}
                            </button>
                        </div>
                    </div>
                </div>, document.body
            )}

            {/* Category Add / Edit Modal */}
            {showCatModal && createPortal(
                <div className="fixed inset-0 bg-slate-950/45 backdrop-blur-md z-[99999] flex items-center justify-center p-4">
                    <div className="bg-white dark:bg-slate-900 backdrop-blur-3xl saturate-150 rounded-[24px] w-full max-w-md shadow-[0_28px_64px_-12px_rgba(15,23,42,0.38),0_8px_24px_-4px_rgba(15,23,42,0.18),inset_0_1px_0_rgba(255,255,255,0.95)] overflow-hidden border-[1.5px] border-slate-300/95 dark:border-slate-600/85 ring-1 ring-slate-900/10" onClick={e => e.stopPropagation()}>
                        <div className="px-6 py-4 flex justify-between items-center border-b border-slate-200/85 dark:border-slate-800 bg-[#F2F4F8] dark:bg-slate-800/80">
                            <h2 className="text-[16px] font-black text-slate-900 dark:text-white tracking-tight">{editingCat ? t('fleet.edit_category', 'Modifier la catégorie') : t('fleet.add_category', 'Nouvelle catégorie')}</h2>
                            <button onClick={() => setShowCatModal(false)} className="w-8 h-8 rounded-full bg-white hover:bg-slate-100 dark:bg-slate-700 border border-slate-300/80 flex items-center justify-center text-slate-500 shadow-2xs"><X className="w-4 h-4" /></button>
                        </div>
                        <div className="p-6 space-y-4">
                            <div>
                                <label className="block text-sm font-semibold text-slate-700 dark:text-slate-300 mb-1.5">{t('fleet.category_name', 'Nom de la catégorie')} <span className="text-red-500">*</span></label>
                                <input value={catForm.name} onChange={e => setCatForm(f => ({...f, name: e.target.value}))} placeholder={t('fleet.category_name_placeholder', 'Ex: Grue')} className="w-full px-3.5 py-2.5 border border-slate-200/90 dark:border-slate-600 rounded-[13px] bg-white dark:bg-slate-800 text-slate-900 dark:text-white text-sm focus:outline-none focus:border-blue-400" />
                            </div>
                            <div>
                                <label className="block text-sm font-semibold text-slate-700 dark:text-slate-300 mb-1.5">{t('fleet.group', 'Groupe')}</label>
                                <select value={catForm.group} onChange={e => setCatForm(f => ({...f, group: e.target.value}))} className="w-full px-3.5 py-2.5 border border-slate-200/90 dark:border-slate-600 rounded-[13px] bg-white dark:bg-slate-800 text-slate-900 dark:text-white text-sm focus:outline-none focus:border-blue-400">
                                    <option value="equipment">{t('fleet.equipment', 'Équipement / Engin')}</option>
                                    <option value="car">{t('fleet.car', 'Voiture')}</option>
                                </select>
                            </div>
                        </div>
                        <div className="px-6 py-4 bg-[#F2F4F8] dark:bg-slate-800/80 border-t border-slate-200/85 flex justify-end gap-3">
                            <button onClick={() => setShowCatModal(false)} className="h-[42px] px-5 text-[14px] font-bold rounded-[13px] bg-white dark:bg-slate-800 border border-slate-300/90 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 shadow-2xs transition-all active:scale-[0.98]">{t('common.cancel', 'Annuler')}</button>
                            <button onClick={handleSaveCat} disabled={savingCat} className="flex items-center gap-2 h-[42px] px-5 text-[14px] font-bold rounded-[13px] bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white shadow-[0_8px_18px_-4px_rgba(37,99,235,0.45)] transition-all active:scale-[0.98]">
                                {savingCat && <Loader2 className="w-4 h-4 animate-spin" />} {t('common.save', 'Enregistrer')}
                            </button>
                        </div>
                    </div>
                </div>, document.body
            )}

            <ConfirmModal
                isOpen={confirmModal.isOpen}
                onClose={() => setConfirmModal(prev => ({ ...prev, isOpen: false }))}
                onConfirm={confirmModal.action || (() => {})}
                title={confirmModal.title}
                message={confirmModal.message}
                confirmText={t('common.delete', 'Supprimer')}
                cancelText={t('common.cancel', 'Annuler')}
                type="danger"
            />
        </div>
    )
}
