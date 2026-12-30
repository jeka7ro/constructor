import { useState, useEffect, useCallback } from 'react'
import { createPortal } from 'react-dom'
import { useAdminStore } from '../../store/adminStore'
import { useUIStore } from '../../store/uiStore'
import { useTranslation } from 'react-i18next'
import apiClient from '../../lib/api'
import DataTable from '../../components/DataTable'
import {
    Users, Plus, Search, Trash2, Edit3, Building2,
    Loader2, UserPlus, X, Check, ChevronDown, Shield, Truck, MessageSquare, RefreshCw
} from 'lucide-react'

export default function TeamsManagement() {
    const { t } = useTranslation()
    const { token } = useAdminStore()
    const { openDialog } = useUIStore()
    const [teams, setTeams] = useState([])
    const [loading, setLoading] = useState(true)
    const [users, setUsers] = useState([])
    const [sites, setSites] = useState([])
    const [vehicles, setVehicles] = useState([])
    const [waGroups, setWaGroups] = useState([])
    const [waGroupsLoading, setWaGroupsLoading] = useState(false)
    
    // Create / Edit form
    const [showModal, setShowModal] = useState(false)
    const [showWorkersList, setShowWorkersList] = useState(false)
    const [editingTeamId, setEditingTeamId] = useState(null)
    const [newName, setNewName] = useState('')
    const [newLeader, setNewLeader] = useState('')
    const [newSite, setNewSite] = useState('')
    const [newColor, setNewColor] = useState('#94a3b8')
    const [newRobawsEmail, setNewRobawsEmail] = useState('')
    const [newRobawsPassword, setNewRobawsPassword] = useState('')
    const [newWhatsappGroupId, setNewWhatsappGroupId] = useState('')
    const [newDefaultVehicleId, setNewDefaultVehicleId] = useState('')
    const [newMembers, setNewMembers] = useState([])
    const [searchQ, setSearchQ] = useState('')
    const [globalSearch, setGlobalSearch] = useState('')
    const [saving, setSaving] = useState(false)
    const [expandedTeam, setExpandedTeam] = useState(null)

    const api = useCallback(async (url, opts = {}) => {
        const method = (opts.method || 'GET').toLowerCase()
        let data = undefined
        if (opts.body !== undefined) {
            data = typeof opts.body === 'string' ? JSON.parse(opts.body) : opts.body
        }
        try {
            const res = await apiClient({
                url,
                method,
                data,
                headers: opts.headers,
            })
            return res.data
        } catch (err) {
            const detail = err?.response?.data?.detail
            throw new Error(typeof detail === 'string' ? detail : (err?.message || 'Eroare'))
        }
    }, [])

    const fetchTeams = useCallback(async () => {
        try {
            setLoading(true)
            const data = await api('/admin/teams/')
            setTeams(data.teams || [])
        } catch (e) { console.error(e) }
        finally { setLoading(false) }
    }, [api])

    const fetchUsers = useCallback(async () => {
        try {
            const data = await api('/admin/teams/available-users')
            setUsers(data.users || [])
        } catch (e) { console.error(e) }
    }, [api])

    const fetchSites = useCallback(async () => {
        try {
            const data = await api('/admin/sites/')
            setSites(data.sites || [])
        } catch (e) { console.error(e) }
    }, [api])

    const fetchVehicles = useCallback(async () => {
        try {
            const data = await api('/admin/vehicles?page_size=1000')
            setVehicles(Array.isArray(data?.vehicles) ? data.vehicles : (Array.isArray(data) ? data : []))
        } catch (e) { console.error(e) }
    }, [api])

    const fetchWaGroups = useCallback(async () => {
        setWaGroupsLoading(true)
        try {
            const data = await api('/admin/teams/whatsapp-groups')
            setWaGroups(Array.isArray(data?.groups) ? data.groups : [])
        } catch (e) {
            console.error(e)
        } finally {
            setWaGroupsLoading(false)
        }
    }, [api])

    useEffect(() => {
        if (showModal && waGroups.length === 0) {
            fetchWaGroups()
        }
    }, [showModal, waGroups.length, fetchWaGroups])

    useEffect(() => {
        fetchTeams()
        fetchUsers()
        fetchSites()
        fetchVehicles()
    }, [fetchTeams, fetchUsers, fetchSites, fetchVehicles])

    const handleSave = async () => {
        if (!newName.trim() || !newLeader) return
        setSaving(true)
        try {
            const payload = { 
                name: newName, 
                team_leader_id: newLeader, 
                site_id: newSite || null, 
                color: newColor, 
                robaws_email: newRobawsEmail || null,
                robaws_password: newRobawsPassword || null,
                whatsapp_group_id: newWhatsappGroupId.trim() || null,
                default_vehicle_id: newDefaultVehicleId || null,
                member_ids: newMembers 
            }
            if (editingTeamId) {
                await api(`/admin/teams/${editingTeamId}`, { method: 'PUT', body: JSON.stringify(payload) })
            } else {
                await api('/admin/teams/', { method: 'POST', body: JSON.stringify(payload) })
            }
            setShowModal(false)
            setEditingTeamId(null)
            setNewName('')
            setNewLeader('')
            setNewSite('')
            setNewColor('#94a3b8')
            setNewRobawsEmail('')
            setNewRobawsPassword('')
            setNewWhatsappGroupId('')
            setNewDefaultVehicleId('')
            setNewMembers([])
            setShowWorkersList(false)
            fetchTeams()
        } catch (e) {
            openDialog({ type: 'danger', title: t('common.error', 'Eroare'), message: e.message || t('teams.save_error', 'A apărut o eroare la salvarea echipei'), confirmText: t('common.ok', 'OK'), cancelText: null })
        } finally { setSaving(false) }
    }

    const handleUpdate = async (teamId, data) => {
        try {
            await api(`/admin/teams/${teamId}`, { method: 'PATCH', body: JSON.stringify(data) })
            fetchTeams()
        } catch (e) { console.error(e) }
    }

    const openEditModal = (team) => {
        setEditingTeamId(team.id)
        setNewName(team.name || '')
        setNewLeader(team.team_leader_id || '')
        setNewSite(team.site_id || '')
        setNewColor(team.color || '#94a3b8')
        setNewRobawsEmail(team.robaws_email || '')
        setNewRobawsPassword(team.robaws_password || '')
        setNewWhatsappGroupId(team.whatsapp_group_id || '')
        setNewDefaultVehicleId(team.default_vehicle_id || team.vehicle_id || '')
        setNewMembers(team.members?.map(m => m.user_id) || [])
        setShowWorkersList(false)
        setShowModal(true)
    }

    const handleDelete = async (teamId) => {
        openDialog({
            type: 'danger',
            title: t('teams.delete.title'),
            message: t('teams.delete.message'),
            confirmText: t('common.delete'),
            onConfirm: async () => {
                try {
                    await api(`/admin/teams/${teamId}`, { method: 'DELETE' })
                    fetchTeams()
                } catch (e) { console.error(e) }
            }
        })
    }

    const handleSetMembers = async (teamId, memberIds) => {
        try {
            await api(`/admin/teams/${teamId}/members`, {
                method: 'PUT',
                body: JSON.stringify(memberIds)
            })
            fetchTeams()
        } catch (e) { console.error(e) }
    }

    const leaders = users // Allow any employee to be a team leader
    const workers = users.filter(u => {
        if (searchQ) {
            const q = searchQ.toLowerCase()
            return u.full_name.toLowerCase().includes(q) || u.employee_code.toLowerCase().includes(q)
        }
        return true
    })

    const columns = [
        {
            key: 'name', label: t('teams.team_name'), sortable: true,
            render: (team) => (
                <div className="flex items-center gap-3 min-w-0">
                    <div 
                        className="w-8 h-8 rounded-full flex items-center justify-center border shadow-sm shrink-0"
                        style={{ backgroundColor: team.color || '#94a3b8', borderColor: team.color || '#94a3b8' }}
                    >
                        <Users className="w-4 h-4 text-white drop-shadow-md" />
                    </div>
                    <div className="min-w-0">
                        <span className="font-bold text-slate-900 dark:text-white block truncate">{team.name}</span>
                        {(team.vehicle_name || team.whatsapp_group_id) && (
                            <div className="flex items-center gap-1.5 flex-wrap mt-0.5">
                                {team.vehicle_name && (
                                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200/80 dark:border-slate-700 tabular-nums whitespace-nowrap">
                                        <Truck className="w-2.5 h-2.5 shrink-0" />
                                        {team.vehicle_name}
                                        {Number(team.sand_capacity_tons) > 0 ? ` · ${Number(team.sand_capacity_tons)} T` : ''}
                                    </span>
                                )}
                                {team.whatsapp_group_id && (
                                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-300 border border-emerald-200/80 dark:border-emerald-700/60 whitespace-nowrap" title={team.whatsapp_group_id}>
                                        <MessageSquare className="w-2.5 h-2.5 shrink-0" />
                                        {t('teams.whatsapp_connected', 'WhatsApp actif')}
                                    </span>
                                )}
                            </div>
                        )}
                    </div>
                </div>
            )
        },
        {
            key: 'team_leader_name', label: t('teams.team_leader_label'), sortable: true,
            render: (team) => (
                <div className="flex items-center gap-1.5 text-slate-700 dark:text-slate-300">
                    <Shield className="w-3.5 h-3.5 text-slate-400" />
                    <span>{team.team_leader_name}</span>
                </div>
            )
        },
        {
            key: 'site_name', label: t('teams.site', 'Șantier'), sortable: true,
            render: (team) => (
                team.site_name ? (
                    <div className="flex items-center gap-1.5 text-slate-700 dark:text-slate-300">
                        <Building2 className="w-3.5 h-3.5 text-slate-400" />
                        <span>{team.site_name}</span>
                    </div>
                ) : <span className="text-slate-400">—</span>
            )
        },
        {
            key: 'member_count', label: t('teams.members'), sortable: true,
            render: (team) => (
                <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                    {team.member_count}
                </span>
            )
        },
        {
            key: 'actions', label: t('common.actions'),
            render: (team) => (
                <div className="flex items-center gap-2">
                    <button onClick={(e) => { e.stopPropagation(); openEditModal(team) }} className="p-1.5 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-400 rounded-full transition-colors">
                        <Edit3 className="w-4 h-4" />
                    </button>
                    <button onClick={(e) => { e.stopPropagation(); handleDelete(team.id) }} className="p-1.5 hover:bg-red-50 dark:hover:bg-red-900/20 text-red-400 hover:text-red-600 dark:hover:text-red-400 rounded-full transition-colors">
                        <Trash2 className="w-4 h-4" />
                    </button>
                </div>
            )
        }
    ]

    const filteredTeams = teams.filter(t => !globalSearch || t.name.toLowerCase().includes(globalSearch.toLowerCase()) || (t.team_leader_name && t.team_leader_name.toLowerCase().includes(globalSearch.toLowerCase())))

    return (
        <div className="w-full space-y-5">
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
                <div>
                    <div className="flex items-center gap-3">
                        <h1 className="text-[28px] font-black text-slate-900 dark:text-white tracking-tight leading-none">
                            {t('teams.title', 'Équipes')}
                        </h1>
                    </div>
                    <p className="text-[15.5px] font-medium text-slate-500 dark:text-slate-400 mt-1">
                        {t('teams.subtitle', 'Gestion des équipes de chantier et chefs d\'équipe')}
                    </p>
                </div>
                <button
                    onClick={() => { 
                        setEditingTeamId(null); 
                        setNewName(''); 
                        setNewLeader(''); 
                        setNewSite(''); 
                        setNewColor('#94a3b8'); 
                        setNewRobawsEmail('');
                        setNewRobawsPassword('');
                        setNewWhatsappGroupId('');
                        setNewDefaultVehicleId('');
                        setNewMembers([]); 
                        setShowModal(true) 
                    }}
                    className="flex items-center gap-2 px-5 h-10 rounded-full bg-[color:var(--tenant-bg)] hover:brightness-95 text-white text-[15px] font-bold shadow-sm transition-all whitespace-nowrap cursor-pointer"
                >
                    <Plus className="w-4 h-4 stroke-[2.5]" />
                    {t('teams.new_team')}
                </button>
            </div>

            <div className="bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 shadow-[0_4px_16px_-4px_rgba(15,23,42,0.06)] overflow-hidden rounded-[24px]">
                <div className="px-6 py-4 flex flex-col sm:flex-row items-center justify-between gap-4 border-b border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900">
                    <div className="flex items-center gap-3">
                        <div className="w-9 h-9 rounded-xl bg-blue-500/10 border border-blue-500/20 flex items-center justify-center text-[color:var(--tenant-bg)]">
                            <Users className="w-5 h-5" />
                        </div>
                        <span className="text-[19px] font-extrabold text-slate-900 dark:text-white tracking-tight">
                            {t('teams.title', 'Équipes')}
                        </span>
                        <span className="px-3 py-1 rounded-full text-[14.5px] font-extrabold bg-blue-500/10 text-[color:var(--tenant-bg)] border border-blue-500/20 tabular-nums">
                            {filteredTeams.length}
                        </span>
                    </div>
                    <div className="relative group flex items-center w-full sm:w-auto">
                        <div className="absolute left-3.5 text-slate-400 group-focus-within:text-blue-500 transition-colors">
                            <Search className="w-4 h-4" />
                        </div>
                        <input
                            type="text"
                            value={globalSearch}
                            onChange={e => setGlobalSearch(e.target.value)}
                            placeholder={t('teams.search_placeholder', 'Rechercher une équipe...')}
                            className="w-full sm:w-72 md:w-80 h-10 pl-10 pr-[72px] bg-slate-50 dark:bg-slate-900 text-[15px] font-medium text-slate-800 dark:text-slate-200 border border-slate-200/90 dark:border-slate-700 rounded-full focus:border-blue-500 focus:ring-4 focus:ring-blue-500/10 outline-none transition-all"
                        />
                        {globalSearch && (
                            <div className="absolute right-1.5 flex items-center gap-1 bg-[color:var(--tenant-bg)] px-2.5 py-1 rounded-full shadow-sm">
                                <span className="text-[11px] font-bold text-white tabular-nums">
                                    {filteredTeams.length}/{teams.length}
                                </span>
                                <button onClick={() => setGlobalSearch('')} className="p-0.5 hover:brightness-90 rounded-full transition-colors ml-0.5">
                                    <X className="w-3 h-3 text-white/80 hover:text-white" />
                                </button>
                            </div>
                        )}
                    </div>
                </div>

                <DataTable columns={columns} data={filteredTeams} loading={loading} />
            </div>

            {/* Create / Edit Modal — Apple HIG System Sheet */}
            {showModal && createPortal(
                <div className="fixed inset-0 bg-slate-950/45 backdrop-blur-md z-[99999] flex items-center justify-center p-4">
                    <div className="bg-white dark:bg-slate-900 backdrop-blur-3xl saturate-150 rounded-[24px] max-w-lg w-full shadow-[0_28px_64px_-12px_rgba(15,23,42,0.38),0_8px_24px_-4px_rgba(15,23,42,0.18),inset_0_1px_0_rgba(255,255,255,0.95)] border-[1.5px] border-slate-300/95 dark:border-slate-600/85 ring-1 ring-slate-900/10 max-h-[90vh] flex flex-col overflow-hidden">
                        <div className="flex items-center justify-between px-6 py-4 bg-[#F2F4F8] dark:bg-slate-800/80 border-b border-slate-200/85 dark:border-slate-800 shrink-0">
                            <h2 className="text-[17px] font-black text-slate-900 dark:text-white tracking-tight flex items-center gap-2.5">
                                <div className="w-8 h-8 rounded-full bg-blue-100/90 text-blue-600 border border-blue-200/80 flex items-center justify-center shadow-2xs">
                                    <Users className="w-4 h-4" />
                                </div>
                                {editingTeamId ? t('teams.edit_team', 'Modifier l\'équipe') : t('teams.new_team', 'Nouvelle équipe')}
                            </h2>
                            <button onClick={() => setShowModal(false)} className="w-8 h-8 rounded-full bg-white hover:bg-slate-100 border border-slate-300/80 flex items-center justify-center text-slate-500 shadow-2xs">
                                <X className="w-4 h-4" />
                            </button>
                        </div>

                        <div className="p-6 space-y-4 overflow-y-auto">
                            <div>
                                <label className="block text-sm font-semibold text-slate-700 mb-1">{t('teams.team_name')}</label>
                                <input
                                    type="text" value={newName} onChange={e => setNewName(e.target.value)}
                                    placeholder={t('teams.placeholders.name')}
                                    className="w-full px-5 py-3 border border-slate-200 rounded-full focus:border-blue-400 focus:ring-4 focus:ring-blue-500/10 outline-none"
                                />
                            </div>

                            <div>
                                <label className="block text-sm font-semibold text-slate-700 mb-1">{t('teams.team_leader_label')}</label>
                                <select
                                    value={newLeader} onChange={e => setNewLeader(e.target.value)}
                                    className="w-full px-5 py-3 border border-slate-200 rounded-full focus:border-blue-400 focus:ring-4 focus:ring-blue-500/10 outline-none appearance-none bg-white"
                                >
                                    <option value="">{t('teams.choose_leader')}</option>
                                    {leaders.map(u => (
                                        <option key={u.id} value={u.id}>{u.full_name} ({u.role_name})</option>
                                    ))}
                                </select>
                            </div>

                            <div>
                                <label className="block text-sm font-semibold text-slate-700 mb-1">{t('teams.site_optional', 'Șantier (Opțional)')}</label>
                                <select
                                    value={newSite} onChange={e => setNewSite(e.target.value)}
                                    className="w-full px-5 py-3 border border-slate-200 rounded-full focus:border-blue-400 focus:ring-4 focus:ring-blue-500/10 outline-none appearance-none bg-white"
                                >
                                    <option value="">{t('teams.no_site', 'Fără șantier alocat')}</option>
                                    {sites.map(s => (
                                        <option key={s.id} value={s.id}>{s.name}</option>
                                    ))}
                                </select>
                            </div>

                            <div>
                                <label className="block text-sm font-semibold text-slate-700 dark:text-slate-300 mb-1">{t('teams.default_vehicle', 'Camion par défaut (calcul sable & GPS)')}</label>
                                <select
                                    value={newDefaultVehicleId} onChange={e => setNewDefaultVehicleId(e.target.value)}
                                    className="w-full px-5 py-3 border border-slate-200 dark:border-slate-700 rounded-full focus:border-blue-400 focus:ring-4 focus:ring-blue-500/10 outline-none appearance-none bg-white dark:bg-slate-800 text-slate-900 dark:text-white text-sm"
                                >
                                    <option value="">{t('teams.no_default_vehicle', 'Détection automatique via chauffeur')}</option>
                                    {vehicles.map(v => (
                                        <option key={v.id} value={v.id}>
                                            {v.name}{v.plate_number && v.plate_number !== 'NN' ? ` (${v.plate_number})` : ''}{Number(v.sand_capacity_tons) > 0 ? ` — ${Number(v.sand_capacity_tons)} T` : ''}
                                        </option>
                                    ))}
                                </select>
                            </div>

                            <div>
                                <div className="flex items-center justify-between mb-1">
                                    <label className="block text-sm font-semibold text-slate-700 dark:text-slate-300">
                                        {t('teams.whatsapp_group_id', 'ID Groupe WhatsApp équipe (mesures & Bremat)')}
                                    </label>
                                    <button
                                        type="button"
                                        onClick={fetchWaGroups}
                                        disabled={waGroupsLoading}
                                        className="inline-flex items-center gap-1 text-[11px] font-bold text-[color:var(--tenant-bg)] hover:underline cursor-pointer disabled:opacity-50"
                                        title={t('teams.whatsapp_refresh_groups', 'Actualiser les groupes WhatsApp')}
                                    >
                                        <RefreshCw className={`w-3 h-3 ${waGroupsLoading ? 'animate-spin' : ''}`} />
                                        <span>{t('teams.whatsapp_refresh_groups', 'Actualiser')}</span>
                                    </button>
                                </div>
                                {waGroups.length > 0 && (
                                    <select
                                        value={waGroups.some(g => g.id === newWhatsappGroupId) ? newWhatsappGroupId : ''}
                                        onChange={e => {
                                            if (e.target.value) setNewWhatsappGroupId(e.target.value)
                                        }}
                                        className="w-full mb-2 px-5 py-2.5 border border-slate-200 dark:border-slate-700 rounded-full focus:border-blue-400 focus:ring-4 focus:ring-blue-500/10 outline-none appearance-none bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white text-sm font-semibold"
                                    >
                                        <option value="">{t('teams.whatsapp_select_group', 'Choisir un groupe WhatsApp connecté...')}</option>
                                        {waGroups.map(g => (
                                            <option key={g.id} value={g.id}>{g.name} ({g.id})</option>
                                        ))}
                                    </select>
                                )}
                                <input
                                    type="text" value={newWhatsappGroupId} onChange={e => setNewWhatsappGroupId(e.target.value)}
                                    placeholder={t('teams.whatsapp_group_placeholder', 'Ex: 120363042198765432@g.us')}
                                    className="w-full px-5 py-3 border border-slate-200 dark:border-slate-700 rounded-full bg-white dark:bg-slate-800 text-slate-900 dark:text-white text-sm focus:border-blue-400 focus:ring-4 focus:ring-blue-500/10 outline-none font-mono"
                                />
                                <p className="text-[11px] text-slate-400 mt-1 px-2">
                                    {t('teams.whatsapp_group_hint', 'Permet de lire automatiquement les mesures du matin et les photos Bremat envoyées sur le groupe.')}
                                </p>
                            </div>

                            <div>
                                <label className="block text-sm font-semibold text-slate-700 mb-1">{t('teams.calendar_color', 'Culoare Alocată pe Calendar')}</label>
                                <div className="flex items-center gap-3">
                                    <input
                                        type="color" value={newColor} onChange={e => setNewColor(e.target.value)}
                                        className="w-12 h-12 p-1 border border-slate-200 rounded-full cursor-pointer bg-white"
                                    />
                                    <span className="text-sm text-slate-500 uppercase font-bold">{newColor}</span>
                                </div>
                            </div>



                            <div>
                                <label className="block text-sm font-semibold text-slate-700 mb-2">{t('teams.members')} ({newMembers.length})</label>
                                
                                {/* Selected members as chips */}
                                {newMembers.length > 0 && (
                                    <div className="flex flex-wrap gap-2 mb-3">
                                        {newMembers.map(id => {
                                            const u = users.find(user => user.id === id);
                                            if (!u) return null;
                                            return (
                                                <div key={id} className="flex items-center gap-1.5 bg-blue-50 text-blue-700 px-3 py-1.5 rounded-full text-xs font-bold border border-blue-200">
                                                    <span>{u.full_name}</span>
                                                    <button onClick={() => setNewMembers(prev => prev.filter(mid => mid !== id))} className="text-blue-400 hover:text-blue-600 transition-colors">
                                                        <X className="w-3.5 h-3.5" />
                                                    </button>
                                                </div>
                                            );
                                        })}
                                    </div>
                                )}

                                <div className="relative">
                                    <Search className="absolute left-4 top-3.5 w-4 h-4 text-slate-400" />
                                    <input
                                        type="text" placeholder={t('teams.search_worker')} value={searchQ}
                                        onFocus={() => setShowWorkersList(true)}
                                        onChange={e => { setSearchQ(e.target.value); setShowWorkersList(true); }}
                                        className="w-full pl-11 pr-10 py-3 border border-slate-200 rounded-full text-sm focus:border-blue-400 focus:ring-4 focus:ring-blue-500/10 outline-none"
                                    />
                                    {showWorkersList ? (
                                        <button onClick={() => setShowWorkersList(false)} className="absolute right-3 top-3 p-0.5 bg-slate-100 hover:bg-slate-200 rounded-full transition-colors">
                                            <X className="w-4 h-4 text-slate-500" />
                                        </button>
                                    ) : (
                                        <button onClick={() => setShowWorkersList(true)} className="absolute right-3 top-3 p-0.5 hover:bg-slate-100 rounded-full transition-colors">
                                            <ChevronDown className="w-4 h-4 text-slate-400" />
                                        </button>
                                    )}

                                    {/* Dropdown list */}
                                    {showWorkersList && (
                                        <div className="absolute top-full left-0 right-0 mt-2 z-50 border border-slate-200 rounded-2xl max-h-60 overflow-y-auto divide-y divide-slate-100 bg-white shadow-xl">
                                            {users.filter(u => u.id !== newLeader).length === 0 ? (
                                                <div className="p-4 text-center text-sm text-slate-500">{t('teams.no_workers', 'Niciun muncitor disponibil.')}</div>
                                            ) : (
                                                users.filter(u => u.id !== newLeader).map(u => {
                                                    if (searchQ && !u.full_name.toLowerCase().includes(searchQ.toLowerCase())) return null
                                                    const isSel = newMembers.includes(u.id)
                                                    return (
                                                        <label key={u.id} className={`flex items-center gap-3 p-3 cursor-pointer hover:bg-slate-50 transition-colors ${isSel ? 'bg-blue-50/50' : ''}`}>
                                                            <input type="checkbox" checked={isSel} onChange={e => {
                                                                if (e.target.checked) setNewMembers(prev => [...prev, u.id])
                                                                else setNewMembers(prev => prev.filter(id => id !== u.id))
                                                            }} className="hidden" />
                                                            <div className={`w-5 h-5 rounded border flex items-center justify-center flex-shrink-0 ${isSel ? 'bg-blue-600 border-blue-600' : 'border-slate-300 bg-white'}`}>
                                                                {isSel && <Check className="w-3.5 h-3.5 text-white" />}
                                                            </div>
                                                            <div>
                                                                <p className="text-sm font-semibold text-slate-900">{u.full_name}</p>
                                                                <p className="text-[11px] text-slate-500">{u.role_name} • {u.employee_code}</p>
                                                            </div>
                                                        </label>
                                                    )
                                                })
                                            )}
                                        </div>
                                    )}
                                </div>
                            </div>
                        </div>

                        <div className="px-6 py-4 bg-[#F2F4F8] dark:bg-slate-800/80 border-t border-slate-200/85 flex justify-end gap-3 shrink-0">
                            <button onClick={() => setShowModal(false)} className="h-[42px] px-5 bg-white border border-slate-300/90 text-slate-700 font-bold text-[14px] hover:bg-slate-50 rounded-[13px] shadow-2xs transition-all active:scale-[0.98]">
                                {t('common.cancel', 'Annuler')}
                            </button>
                            <button onClick={handleSave} disabled={saving} className="h-[42px] px-7 bg-[color:var(--tenant-bg)] text-[color:var(--tenant-accent-fg,#ffffff)] font-bold text-[14px] rounded-[13px] shadow-sm hover:brightness-95 transition-all active:scale-[0.98] disabled:opacity-50 flex items-center justify-center min-w-[140px] cursor-pointer">
                                {saving ? <Loader2 className="w-4 h-4 animate-spin mx-auto" /> : (editingTeamId ? t('common.save', 'Enregistrer') : t('teams.create', 'Créer'))}
                            </button>
                        </div>
                    </div>
                </div>,
                document.body
            )}
        </div>
    )
}
