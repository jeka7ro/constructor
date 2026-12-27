import React, { useEffect, useState } from 'react'
import { ShieldCheck, Building2, KeyRound, Search, CheckCircle2, AlertCircle, Copy, Check, Loader2, Globe } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import api from '../lib/api'
import { useUIStore } from '../store/uiStore'

const PROVIDER_OPTIONS = [
    {
        value: 'billtobox_email',
        label: 'Billtobox / Banqup (Email UBL 2.1)',
        hint: 'Envoi UBL 2.1 + PDF vers votre adresse d’import Billtobox (actif immédiatement).',
    },
    {
        value: 'scrada',
        label: 'Scrada API (Belgique — REST)',
        hint: 'Access Point Peppol belge (~0,20 €/facture). Nécessite API Key, Mot de passe API & Company ID.',
    },
    {
        value: 'peppobox',
        label: 'Peppobox API (Belgique — REST)',
        hint: 'Abonnement annuel fixe avec REST API. Nécessite Bearer API Key.',
    },
    {
        value: 'billit',
        label: 'Billit API (Belgique — REST)',
        hint: 'Plateforme comptable belge + Access Point Peppol. Nécessite ApiKey & PartyID.',
    },
    {
        value: 'storecove',
        label: 'Storecove API (Multi-pays UE)',
        hint: 'Access Point SaaS multi-pays. Nécessite API Key & Legal Entity ID.',
    },
    {
        value: 'unifiedpost_api',
        label: 'Unifiedpost / Banqup (API Directe)',
        hint: 'Connexion directe API partenaire Unifiedpost / Billtobox.',
    },
]

export default function PeppolSettingsPanel() {
    const { t } = useTranslation()
    const { showToast } = useUIStore()

    const [loading, setLoading] = useState(true)
    const [saving, setSaving] = useState(false)
    const [copiedWebhook, setCopiedWebhook] = useState(false)
    const [cfg, setCfg] = useState({
        provider: 'billtobox_email',
        environment: 'sandbox',
        supplier_name: '',
        supplier_vat: '',
        supplier_street: '',
        supplier_postal_code: '',
        supplier_city: '',
        supplier_country: 'BE',
        supplier_iban: '',
        supplier_bic: '',
        supplier_email: '',
        payment_terms_days: 30,
        api_key: '',
        api_secret: '',
        company_id: '',
        billtobox_email: '',
        billtobox_subject: '',
        webhook_secret: '',
        webhook_path: '',
    })

    const [testVat, setTestVat] = useState('BE0755686913')
    const [lookupLoading, setLookupLoading] = useState(false)
    const [lookupResult, setLookupResult] = useState(null)

    useEffect(() => {
        let active = true
        const load = async () => {
            try {
                const res = await api.get('/admin/peppol/settings')
                if (active && res?.data) {
                    setCfg(prev => ({ ...prev, ...res.data }))
                }
            } catch (err) {
                console.error('Failed to load Peppol settings:', err)
            } finally {
                if (active) setLoading(false)
            }
        }
        load()
        return () => { active = false }
    }, [])

    const handleSave = async () => {
        try {
            setSaving(true)
            const res = await api.put('/admin/peppol/settings', {
                provider: cfg.provider,
                environment: cfg.environment,
                supplier_name: cfg.supplier_name,
                supplier_vat: cfg.supplier_vat,
                supplier_street: cfg.supplier_street,
                supplier_postal_code: cfg.supplier_postal_code,
                supplier_city: cfg.supplier_city,
                supplier_country: cfg.supplier_country,
                supplier_iban: cfg.supplier_iban,
                supplier_bic: cfg.supplier_bic,
                supplier_email: cfg.supplier_email,
                payment_terms_days: cfg.payment_terms_days,
                api_key: cfg.api_key,
                api_secret: cfg.api_secret,
                company_id: cfg.company_id,
                billtobox_email: cfg.billtobox_email,
                billtobox_subject: cfg.billtobox_subject,
            })
            if (res?.data) {
                setCfg(prev => ({ ...prev, ...res.data }))
            }
            showToast(t('peppol.settings_saved', 'Configuration Peppol enregistrée avec succès !'), 'success')
        } catch (err) {
            showToast(err?.response?.data?.detail || t('common.error', 'Erreur lors de la sauvegarde'), 'error')
        } finally {
            setSaving(false)
        }
    }

    const handleLookupTest = async () => {
        const clean = (testVat || '').trim()
        if (clean.length < 4) return
        try {
            setLookupLoading(true)
            setLookupResult(null)
            const res = await api.get('/admin/peppol/lookup', { params: { vat: clean, refresh: true } })
            setLookupResult(res?.data || null)
        } catch (err) {
            showToast(err?.response?.data?.detail || t('peppol.lookup_error', 'Erreur lors de la vérification Peppol'), 'error')
        } finally {
            setLookupLoading(false)
        }
    }

    const activeProviderMeta = PROVIDER_OPTIONS.find(p => p.value === cfg.provider) || PROVIDER_OPTIONS[0]
    const apiBase = (import.meta.env.VITE_API_URL || window.location.origin).replace(/\/api\/?$/, '')
    const fullWebhookUrl = cfg.webhook_path
        ? `${apiBase}${cfg.webhook_path}${cfg.webhook_secret ? `?token=${cfg.webhook_secret}` : ''}`
        : ''

    if (loading) {
        return (
            <div className="flex items-center justify-center py-12 text-slate-500 gap-2">
                <Loader2 className="w-5 h-5 animate-spin" />
                <span className="text-sm font-medium">{t('common.loading', 'Chargement...')}</span>
            </div>
        )
    }

    return (
        <div className="space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                    <h2 className="text-xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
                        <ShieldCheck className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
                        <span>{t('peppol.settings_title', 'Facturation Électronique Peppol BIS 3.0 (Belgique)')}</span>
                    </h2>
                    <p className="text-[13px] text-slate-500 dark:text-slate-400 mt-0.5">
                        {t('peppol.settings_subtitle', 'Standard UBL 2.1 / EN 16931 obligatoire B2B. Configurez vos coordonnées fiscales et connectez votre Access Point dès que disponible.')}
                    </p>
                </div>
                <button
                    type="button"
                    disabled={saving}
                    onClick={handleSave}
                    className="px-5 py-2.5 rounded-xl bg-[color:var(--tenant-bg)] text-[color:var(--tenant-accent-fg,#ffffff)] text-[13.5px] font-bold shadow-xs hover:opacity-90 transition-opacity cursor-pointer whitespace-nowrap disabled:opacity-60 inline-flex items-center justify-center gap-2 shrink-0"
                >
                    {saving && <Loader2 className="w-4 h-4 animate-spin" />}
                    <span>{saving ? t('common.saving', 'Enregistrement...') : t('common.save', 'Enregistrer')}</span>
                </button>
            </div>

            {/* Card 1: Supplier Fiscal Identity & IBAN */}
            <div className="rounded-[20px] border border-slate-200/90 dark:border-slate-700/80 bg-slate-50/80 dark:bg-slate-800/60 p-5 space-y-4">
                <div className="flex items-center gap-2.5">
                    <div className="w-9 h-9 rounded-2xl bg-sky-500/15 text-sky-600 dark:text-sky-400 flex items-center justify-center shrink-0">
                        <Building2 className="w-4.5 h-4.5" />
                    </div>
                    <div>
                        <h3 className="text-[15px] font-bold text-slate-900 dark:text-white">
                            {t('peppol.supplier_section_title', 'Identité fiscale & IBAN (Émetteur Peppol)')}
                        </h3>
                        <p className="text-[12px] text-slate-500 dark:text-slate-400">
                            {t('peppol.supplier_section_desc', 'Ces données sont intégrées dans chaque fichier XML UBL 2.1 (schéma belge 0208).')}
                        </p>
                    </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                    <div>
                        <label className="block text-[12px] font-bold text-slate-700 dark:text-slate-300 mb-1">
                            {t('peppol.supplier_name', 'Raison sociale')}
                        </label>
                        <input
                            type="text"
                            value={cfg.supplier_name}
                            onChange={e => setCfg({ ...cfg, supplier_name: e.target.value })}
                            placeholder="DAVIDE CHAPE SRL"
                            className="w-full px-3.5 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[14px] text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[color:var(--tenant-bg)]"
                        />
                    </div>
                    <div>
                        <label className="block text-[12px] font-bold text-slate-700 dark:text-slate-300 mb-1">
                            {t('peppol.supplier_vat', 'Numéro de TVA / BCE')}
                        </label>
                        <input
                            type="text"
                            value={cfg.supplier_vat}
                            onChange={e => setCfg({ ...cfg, supplier_vat: e.target.value })}
                            placeholder="BE0785292895"
                            className="w-full px-3.5 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[14px] font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[color:var(--tenant-bg)]"
                        />
                    </div>
                    <div className="md:col-span-2 grid grid-cols-1 sm:grid-cols-12 gap-3">
                        <div className="sm:col-span-6">
                            <label className="block text-[12px] font-bold text-slate-700 dark:text-slate-300 mb-1">
                                {t('peppol.supplier_street', 'Rue & numéro')}
                            </label>
                            <input
                                type="text"
                                value={cfg.supplier_street}
                                onChange={e => setCfg({ ...cfg, supplier_street: e.target.value })}
                                placeholder="Gemeentehuisstraat 27/5"
                                className="w-full px-3.5 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[14px] text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[color:var(--tenant-bg)]"
                            />
                        </div>
                        <div className="sm:col-span-2">
                            <label className="block text-[12px] font-bold text-slate-700 dark:text-slate-300 mb-1">
                                {t('peppol.supplier_zip', 'Code postal')}
                            </label>
                            <input
                                type="text"
                                value={cfg.supplier_postal_code}
                                onChange={e => setCfg({ ...cfg, supplier_postal_code: e.target.value })}
                                placeholder="1740"
                                className="w-full px-3.5 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[14px] tabular-nums text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[color:var(--tenant-bg)]"
                            />
                        </div>
                        <div className="sm:col-span-3">
                            <label className="block text-[12px] font-bold text-slate-700 dark:text-slate-300 mb-1">
                                {t('peppol.supplier_city', 'Ville')}
                            </label>
                            <input
                                type="text"
                                value={cfg.supplier_city}
                                onChange={e => setCfg({ ...cfg, supplier_city: e.target.value })}
                                placeholder="Ternat"
                                className="w-full px-3.5 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[14px] text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[color:var(--tenant-bg)]"
                            />
                        </div>
                        <div className="sm:col-span-1">
                            <label className="block text-[12px] font-bold text-slate-700 dark:text-slate-300 mb-1">
                                {t('peppol.supplier_country', 'Pays')}
                            </label>
                            <input
                                type="text"
                                maxLength={2}
                                value={cfg.supplier_country}
                                onChange={e => setCfg({ ...cfg, supplier_country: e.target.value.toUpperCase() })}
                                placeholder="BE"
                                className="w-full px-2.5 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[14px] text-center uppercase text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[color:var(--tenant-bg)]"
                            />
                        </div>
                    </div>
                    <div>
                        <label className="block text-[12px] font-bold text-slate-700 dark:text-slate-300 mb-1">
                            {t('peppol.supplier_iban', 'IBAN (virement SEPA)')}
                        </label>
                        <input
                            type="text"
                            value={cfg.supplier_iban}
                            onChange={e => setCfg({ ...cfg, supplier_iban: e.target.value })}
                            placeholder="BE68 5390 0754 7034"
                            className="w-full px-3.5 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[14px] font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[color:var(--tenant-bg)]"
                        />
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                        <div>
                            <label className="block text-[12px] font-bold text-slate-700 dark:text-slate-300 mb-1">
                                {t('peppol.supplier_bic', 'BIC (optionnel)')}
                            </label>
                            <input
                                type="text"
                                value={cfg.supplier_bic}
                                onChange={e => setCfg({ ...cfg, supplier_bic: e.target.value })}
                                placeholder="GEBABEBB"
                                className="w-full px-3.5 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[14px] font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[color:var(--tenant-bg)]"
                            />
                        </div>
                        <div>
                            <label className="block text-[12px] font-bold text-slate-700 dark:text-slate-300 mb-1">
                                {t('peppol.payment_terms', 'Échéance (jours)')}
                            </label>
                            <input
                                type="number"
                                min={0}
                                max={365}
                                value={cfg.payment_terms_days}
                                onChange={e => setCfg({ ...cfg, payment_terms_days: e.target.value })}
                                className="w-full px-3.5 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[14px] tabular-nums text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[color:var(--tenant-bg)]"
                            />
                        </div>
                    </div>
                </div>
            </div>

            {/* Card 2: Access Point Provider (Plug & Play) */}
            <div className="rounded-[20px] border border-slate-200/90 dark:border-slate-700/80 bg-slate-50/80 dark:bg-slate-800/60 p-5 space-y-4">
                <div className="flex items-center gap-2.5">
                    <div className="w-9 h-9 rounded-2xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                        <KeyRound className="w-4.5 h-4.5" />
                    </div>
                    <div>
                        <h3 className="text-[15px] font-bold text-slate-900 dark:text-white">
                            {t('peppol.provider_section_title', 'Point d’Accès Peppol (Access Point)')}
                        </h3>
                        <p className="text-[12px] text-slate-500 dark:text-slate-400">
                            {activeProviderMeta.hint}
                        </p>
                    </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                    <div>
                        <label className="block text-[12px] font-bold text-slate-700 dark:text-slate-300 mb-1">
                            {t('peppol.provider_label', 'Fournisseur Access Point')}
                        </label>
                        <select
                            value={cfg.provider}
                            onChange={e => setCfg({ ...cfg, provider: e.target.value })}
                            className="w-full px-3.5 py-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[14px] font-semibold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[color:var(--tenant-bg)]"
                        >
                            {PROVIDER_OPTIONS.map(opt => (
                                <option key={opt.value} value={opt.value}>{opt.label}</option>
                            ))}
                        </select>
                    </div>
                    <div>
                        <label className="block text-[12px] font-bold text-slate-700 dark:text-slate-300 mb-1">
                            {t('peppol.environment_label', 'Environnement')}
                        </label>
                        <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700">
                            {[
                                { id: 'sandbox', label: t('peppol.env_sandbox', 'Sandbox (Test)') },
                                { id: 'production', label: t('peppol.env_production', 'Production') },
                            ].map(env => (
                                <button
                                    key={env.id}
                                    type="button"
                                    onClick={() => setCfg({ ...cfg, environment: env.id })}
                                    className={`py-1.5 rounded-lg text-[12.5px] font-bold transition-all cursor-pointer ${
                                        cfg.environment === env.id
                                            ? 'bg-[color:var(--tenant-bg)] text-[color:var(--tenant-accent-fg,#ffffff)] shadow-xs'
                                            : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                                    }`}
                                >
                                    {env.label}
                                </button>
                            ))}
                        </div>
                    </div>

                    {cfg.provider === 'billtobox_email' ? (
                        <>
                            <div>
                                <label className="block text-[12px] font-bold text-slate-700 dark:text-slate-300 mb-1">
                                    {t('peppol.billtobox_email', 'Adresse email d’import Billtobox')}
                                </label>
                                <input
                                    type="email"
                                    value={cfg.billtobox_email}
                                    onChange={e => setCfg({ ...cfg, billtobox_email: e.target.value })}
                                    placeholder="10277046@out.billtobox.be"
                                    className="w-full px-3.5 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[14px] text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[color:var(--tenant-bg)]"
                                />
                            </div>
                            <div>
                                <label className="block text-[12px] font-bold text-slate-700 dark:text-slate-300 mb-1">
                                    {t('peppol.billtobox_subject', 'Objet / Clé Billtobox')}
                                </label>
                                <input
                                    type="text"
                                    value={cfg.billtobox_subject}
                                    onChange={e => setCfg({ ...cfg, billtobox_subject: e.target.value })}
                                    className="w-full px-3.5 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[14px] font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[color:var(--tenant-bg)]"
                                />
                            </div>
                        </>
                    ) : (
                        <>
                            <div>
                                <label className="block text-[12px] font-bold text-slate-700 dark:text-slate-300 mb-1">
                                    {t('peppol.api_key', 'Clé API (API Key / Bearer Token)')}
                                </label>
                                <input
                                    type="password"
                                    value={cfg.api_key}
                                    onChange={e => setCfg({ ...cfg, api_key: e.target.value })}
                                    placeholder="••••••••"
                                    className="w-full px-3.5 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[14px] font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[color:var(--tenant-bg)]"
                                />
                            </div>
                            <div>
                                <label className="block text-[12px] font-bold text-slate-700 dark:text-slate-300 mb-1">
                                    {t('peppol.company_id', 'Company ID / Party ID / Legal Entity ID')}
                                </label>
                                <input
                                    type="text"
                                    value={cfg.company_id}
                                    onChange={e => setCfg({ ...cfg, company_id: e.target.value })}
                                    placeholder="ID société chez le fournisseur"
                                    className="w-full px-3.5 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[14px] font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[color:var(--tenant-bg)]"
                                />
                            </div>
                            {cfg.provider === 'scrada' && (
                                <div className="md:col-span-2">
                                    <label className="block text-[12px] font-bold text-slate-700 dark:text-slate-300 mb-1">
                                        {t('peppol.api_secret', 'Mot de passe API (X-PASSWORD Scrada)')}
                                    </label>
                                    <input
                                        type="password"
                                        value={cfg.api_secret}
                                        onChange={e => setCfg({ ...cfg, api_secret: e.target.value })}
                                        placeholder="••••••••"
                                        className="w-full px-3.5 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[14px] font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[color:var(--tenant-bg)]"
                                    />
                                </div>
                            )}
                            {fullWebhookUrl && (
                                <div className="md:col-span-2 pt-2 border-t border-slate-200/80 dark:border-slate-700/70">
                                    <label className="block text-[11.5px] font-bold text-slate-600 dark:text-slate-400 mb-1">
                                        {t('peppol.webhook_url_label', 'URL Webhook de retour de statut (à copier dans votre Access Point)')}
                                    </label>
                                    <div className="flex items-center gap-2">
                                        <input
                                            type="text"
                                            readOnly
                                            value={fullWebhookUrl}
                                            className="flex-1 min-w-0 px-3 py-1.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[12px] font-mono text-slate-600 dark:text-slate-300"
                                        />
                                        <button
                                            type="button"
                                            onClick={() => {
                                                navigator.clipboard?.writeText(fullWebhookUrl)
                                                setCopiedWebhook(true)
                                                setTimeout(() => setCopiedWebhook(false), 2000)
                                                showToast(t('peppol.webhook_copied', 'URL Webhook copiée !'), 'success')
                                            }}
                                            className="px-3 py-1.5 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[12px] font-bold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 cursor-pointer shrink-0"
                                        >
                                            {copiedWebhook ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                                            <span>{copiedWebhook ? t('common.copied', 'Copié') : t('common.copy', 'Copier')}</span>
                                        </button>
                                    </div>
                                </div>
                            )}
                        </>
                    )}
                </div>
            </div>

            {/* Card 3: Free Live Peppol Directory Tester */}
            <div className="rounded-[20px] border border-slate-200/90 dark:border-slate-700/80 bg-slate-50/80 dark:bg-slate-800/60 p-5 space-y-3">
                <div className="flex items-center gap-2.5">
                    <div className="w-9 h-9 rounded-2xl bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0">
                        <Globe className="w-4.5 h-4.5" />
                    </div>
                    <div>
                        <h3 className="text-[15px] font-bold text-slate-900 dark:text-white">
                            {t('peppol.directory_test_title', 'Test gratuit — Annuaire officiel Peppol (directory.peppol.eu)')}
                        </h3>
                        <p className="text-[12px] text-slate-500 dark:text-slate-400">
                            {t('peppol.directory_test_desc', 'Vérifiez instantanément si un client belge est déjà actif sur le réseau Peppol.')}
                        </p>
                    </div>
                </div>
                <div className="flex flex-col sm:flex-row gap-2">
                    <input
                        type="text"
                        value={testVat}
                        onChange={e => setTestVat(e.target.value)}
                        onKeyDown={e => e.key === 'Enter' && handleLookupTest()}
                        placeholder="BE0755686913"
                        className="flex-1 min-w-0 px-3.5 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[14px] font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[color:var(--tenant-bg)]"
                    />
                    <button
                        type="button"
                        disabled={lookupLoading}
                        onClick={handleLookupTest}
                        className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-[13px] font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap disabled:opacity-60"
                    >
                        {lookupLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
                        <span>{t('peppol.check_directory_btn', 'Vérifier sur Peppol')}</span>
                    </button>
                </div>
                {lookupResult && (
                    <div className={`p-3 rounded-xl border text-[13px] flex items-start gap-2.5 ${
                        lookupResult.registered
                            ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-900 dark:text-emerald-200'
                            : 'bg-amber-500/10 border-amber-500/30 text-amber-900 dark:text-amber-200'
                    }`}>
                        {lookupResult.registered ? (
                            <CheckCircle2 className="w-4.5 h-4.5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                        ) : (
                            <AlertCircle className="w-4.5 h-4.5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                        )}
                        <div className="min-w-0">
                            <p className="font-bold">
                                {lookupResult.registered
                                    ? `${t('peppol.registered_yes', 'Inscrit sur Peppol')} — ${lookupResult.participant_id}`
                                    : `${t('peppol.registered_no', 'Non trouvé dans l’annuaire Peppol')} (${lookupResult.participant_id || testVat})`}
                            </p>
                            {lookupResult.name && (
                                <p className="text-[12px] opacity-85 mt-0.5">{lookupResult.name} ({lookupResult.country})</p>
                            )}
                            {lookupResult.error && (
                                <p className="text-[12px] opacity-85 mt-0.5">{lookupResult.error}</p>
                            )}
                        </div>
                    </div>
                )}
            </div>
        </div>
    )
}
